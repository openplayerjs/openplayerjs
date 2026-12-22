'use strict';
/**
 * scripts/release-lib.cjs
 *
 * What to release, by how much, and what the changelog says about it. Reads git only; every write lives in
 * orchestrate-release.cjs. The version bump and the changelog share one commit parser, so they cannot disagree.
 */

const { execFileSync } = require('node:child_process');
const { TYPE_SECTIONS, SECTION_ORDER, PACKAGES, BUNDLED_DEPS, authorCredit } = require('./changelog-config.cjs');

const REPO_URL = 'https://github.com/openplayerjs/openplayerjs';
const CORE_DEPENDENTS = PACKAGES.filter(p => p !== 'core');

// ─── Commit parsing ──────────────────────────────────────────────────────────

const HEADER_RE = /^(\w+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;
const SQUASH_HEADER_RE = /^\* (\w+(?:\([^)]+\))?!?:\s*.+)$/;
const TRAILER_RE = /^(?:[A-Z][\w-]*-by: |-{5,}$)/i;
const BREAKING_RE = /^BREAKING[ -]CHANGE:\s*/;

/** Parse `git log --format=%H%x1f%s%x1f%an%x1f%b%x1e` output. */
function parseLog(raw) {
  return raw
    .split('\x1e')
    .map(record => record.trim())
    .filter(Boolean)
    .map(record => {
      const [hash, subject, author, body = ''] = record.split('\x1f');
      return { hash, subject: subject.trim(), author: author.trim(), body: body.trim() };
    });
}

/** Bullets and BREAKING CHANGE notes of a body, with wrapped lines joined back together. */
function parseBody(lines) {
  const bullets = [];
  const notes = [];
  let open = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || TRAILER_RE.test(line)) {
      open = null;
    } else if (BREAKING_RE.test(line)) {
      open = notes;
      notes.push(line.replace(BREAKING_RE, ''));
    } else if (line.startsWith('- ')) {
      open = bullets;
      bullets.push(line.slice(2));
    } else if (open) {
      open.push(`${open.pop()} ${line}`.trim());
    }
  }
  return { bullets, notes };
}

function parseEntry(commit, subject, bodyLines, outerPr) {
  const match = subject.match(HEADER_RE);
  if (!match) return null;
  const [, type, scope, bang, rest] = match;
  if (!TYPE_SECTIONS[type]) return null;
  if (type === 'chore' && scope === 'release') return null;
  if (scope === 'changelog') return null;
  const { bullets, notes } = parseBody(bodyLines);
  return {
    hash: commit.hash,
    author: commit.author,
    pr: rest.match(/\(#(\d+)\)\s*$/)?.[1] ?? outerPr,
    type,
    scopes: scope ? scope.split(',').map(s => s.trim()) : [],
    breaking: Boolean(bang) || notes.length > 0,
    desc: rest.replace(/\s*\(#\d+\)\s*$/, '').trim(),
    notes,
    bullets,
  };
}

/**
 * The changelog entries of one commit. A squash merge lists its commits in the body as "* type(scope): …";
 * each becomes an entry of its own. The squash title is then only a summary, kept when it alone says the
 * change is breaking.
 */
function commitEntries(commit) {
  const pr = commit.subject.match(/\(#(\d+)\)\s*$/)?.[1];
  const sections = [];
  const preamble = [];
  let current = preamble;
  for (const line of commit.body.split('\n')) {
    const header = line.match(SQUASH_HEADER_RE);
    if (header) {
      current = [];
      sections.push({ subject: header[1], lines: current });
    } else {
      current.push(line);
    }
  }
  const title = parseEntry(commit, commit.subject, sections.length ? preamble : commit.body.split('\n'), pr);
  if (!sections.length) return title ? [title] : [];
  const entries = sections.map(s => parseEntry(commit, s.subject, s.lines, pr)).filter(Boolean);
  if (title && (!entries.length || (title.breaking && !entries.some(e => e.breaking)))) entries.unshift(title);
  return entries;
}

// ─── Versions ────────────────────────────────────────────────────────────────

const BUMPS = ['patch', 'minor', 'major'];

/** The bump a set of entries calls for: breaking → major, feat → minor, anything else → patch. */
function bumpFor(entries) {
  if (entries.some(e => e.breaking)) return 'major';
  return entries.some(e => e.type === 'feat') ? 'minor' : 'patch';
}

const largestBump = bumps => BUMPS[Math.max(0, ...bumps.map(b => BUMPS.indexOf(b)))];

function semverCompare(a, b) {
  const [pa, pb] = [a, b].map(v => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  return 0;
}

const maxVersion = versions => versions.reduce((max, v) => (semverCompare(v, max) > 0 ? v : max));

function semverBump(version, bump) {
  const [major, minor, patch] = version.split('.').map(Number);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

// ─── Repository queries ──────────────────────────────────────────────────────

/** package.json fields that change nothing a consumer installs. */
const UNPUBLISHED_FIELDS = new Set(['version', 'devDependencies', 'scripts']);

/** @param {string} [ignoredVersion] Look at the history as it was before this version was tagged. */
function openRepo(cwd, ignoredVersion) {
  const cache = new Map();
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 28, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  /** Contents of a file at a commit, or '' when it does not exist there. */
  const show = (ref, file) => {
    const key = `${ref}:${file}`;
    if (!cache.has(key)) {
      let text = '';
      try {
        text = git('show', key);
      } catch { /* absent at this ref */ }
      cache.set(key, text);
    }
    return cache.get(key);
  };

  const readVersion = pkg => JSON.parse(show('HEAD', `packages/${pkg}/package.json`)).version;

  const lastTag = (pattern) => {
    try {
      return git('describe', '--tags', '--match', pattern, '--abbrev=0',
        ...(ignoredVersion ? ['--exclude', `@openplayerjs/*@${ignoredVersion}`] : []));
    } catch {
      return null;
    }
  };
  const getLastTag = pkg => lastTag(`@openplayerjs/${pkg}@*`);

  /**
   * The version last released. It comes from the tag, not package.json, so a release that failed after its
   * version commit is retried at the same version instead of skipping one.
   */
  const releasedVersion = (pkg) => {
    const tag = getLastTag(pkg);
    return tag ? tag.slice(tag.lastIndexOf('@') + 1) : null;
  };

  /** Release tags on this branch that the upstream does not have: what a rejected push leaves behind. */
  const unpushedTags = () =>
    git('tag', '--list', '@openplayerjs/*', '--merged', 'HEAD', '--no-merged', '@{upstream}').split('\n').filter(Boolean);

  /**
   * The version of a dependency that `pkg` builds with at a commit. The lockfile may hold others for unrelated
   * tools, so the package's own entry wins; a dependency of a dependency is only in the overall list.
   */
  function lockedVersion(pkg, dep, ref) {
    const lock = show(ref, 'pnpm-lock.yaml');
    const name = `'?${dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'?`;
    const own = lock.match(new RegExp(`^  packages/${pkg}:\\n(?:    .*\\n)*`, 'm'))?.[0] ?? '';
    const direct = own.match(new RegExp(`^      ${name}:\\n        specifier: .*\\n        version: ([^\\s(]+)`, 'm'));
    if (direct) return direct[1];
    const all = lock.matchAll(new RegExp(`^  ${name.slice(0, -2)}@([^:('\\s]+)`, 'gm'));
    return [...new Set([...all].map(m => m[1]))].sort().join(', ');
  }

  function publishedManifest(pkg, ref) {
    const text = show(ref, `packages/${pkg}/package.json`);
    return text ? JSON.parse(text) : {};
  }

  /**
   * Why `pkg` as published differs between two commits; empty when it does not. Tests, docs, devDependencies
   * and release config never reach consumers, so they are no reason to publish a version.
   */
  function shippedChanges(pkg, from, to = 'HEAD') {
    const dir = `packages/${pkg}`;
    const source = [`${dir}/src`, `${dir}/rollup.config.cjs`, `${dir}/tsconfig.json`];
    const files = git('diff', '--name-only', from, to, '--', ...source, `${dir}/package.json`, 'pnpm-lock.yaml')
      .split('\n').filter(Boolean);
    const reasons = [];

    const sources = files.filter(f => f !== `${dir}/package.json` && f !== 'pnpm-lock.yaml');
    if (sources.length) reasons.push(`${sources.length} source/build file(s)`);

    if (files.includes(`${dir}/package.json`)) {
      const [before, after] = [from, to].map(ref => publishedManifest(pkg, ref));
      const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
        f => !UNPUBLISHED_FIELDS.has(f) && JSON.stringify(before[f]) !== JSON.stringify(after[f]),
      );
      if (fields.length) reasons.push(`package.json: ${fields.join(', ')}`);
    }

    if (files.includes('pnpm-lock.yaml')) {
      for (const dep of BUNDLED_DEPS[pkg] ?? []) {
        const [was, now] = [from, to].map(ref => lockedVersion(pkg, dep, ref));
        if (was !== now) reasons.push(`bundled ${dep} ${was || '(none)'} → ${now || '(none)'}`);
      }
    }
    return reasons;
  }

  const commitsSince = ref => parseLog(git('log', ref ? `${ref}..HEAD` : 'HEAD', '--format=%H%x1f%s%x1f%an%x1f%b%x1e'));

  /**
   * The packages an entry belongs to; empty means General. A package scope decides. An entry without one, such
   * as a dependency update, belongs to the packages whose published output its commit changed, unless it
   * shares a squash commit with others and cannot be told apart from them.
   */
  function packagesOf(entry, isOnlyEntry) {
    const scoped = entry.scopes.filter(s => PACKAGES.includes(s));
    if (scoped.length || !isOnlyEntry) return scoped;
    const key = `packages:${entry.hash}`;
    if (!cache.has(key)) {
      let pkgs = [];
      try {
        const parent = git('rev-parse', '--verify', '--quiet', `${entry.hash}^`);
        pkgs = PACKAGES.filter(p => shippedChanges(p, parent, entry.hash).length);
      } catch { /* the first commit has no parent */ }
      cache.set(key, pkgs);
    }
    return cache.get(key);
  }

  function entriesSince(ref) {
    return commitsSince(ref).flatMap((commit) => {
      const entries = commitEntries(commit);
      return entries.map(entry => ({ ...entry, packages: packagesOf(entry, entries.length === 1) }));
    });
  }

  const packageEntries = pkg => entriesSince(getLastTag(pkg)).filter(e => e.packages.includes(pkg));

  /** Entries of no package since the last release of anything, so no two releases repeat them. */
  function generalEntries() {
    const since = lastTag('@openplayerjs/*@*');
    return { since, entries: entriesSince(since).filter(e => !e.packages.length) };
  }

  const before = version => openRepo(cwd, version);

  return { git, before, readVersion, getLastTag, releasedVersion, unpushedTags, shippedChanges, packageEntries, generalEntries };
}

// ─── Release plan ────────────────────────────────────────────────────────────

/**
 * Decide what to release.
 *
 *   core       core's published output changed: every package, at one version.
 *   resume     a core release stopped part-way: the packages still behind core, at core's version.
 *   packages   only the packages whose published output changed, each at its own version.
 *
 * @param {ReturnType<typeof openRepo>} repo
 * @param {{ increment?: string|null, include?: string[] }} [options] `include` releases packages regardless.
 */
function planRelease(repo, { increment = null, include = [] } = {}) {
  const reasons = {};
  for (const pkg of PACKAGES) {
    const tag = repo.getLastTag(pkg);
    reasons[pkg] = tag ? repo.shippedChanges(pkg, tag) : ['first release'];
    if (include.includes(pkg)) reasons[pkg].push('requested with --include');
  }
  const changed = PACKAGES.filter(p => reasons[p].length);
  const released = Object.fromEntries(PACKAGES.map(p => [p, repo.releasedVersion(p)]));
  const bumpOf = pkg => increment ?? bumpFor(repo.packageEntries(pkg));

  if (reasons.core.length) {
    const version = released.core
      ? semverBump(maxVersion(Object.values(released).filter(Boolean)), largestBump(PACKAGES.map(bumpOf)))
      : repo.readVersion('core');
    return { mode: 'core', reasons, releases: PACKAGES.map(pkg => ({ pkg, version })) };
  }

  const behind = CORE_DEPENDENTS.filter(p => released[p] && semverCompare(released[p], released.core) < 0);
  if (behind.length) {
    return { mode: 'resume', reasons, releases: behind.map(pkg => ({ pkg, version: released.core })) };
  }

  return {
    mode: 'packages',
    reasons,
    releases: changed.map(pkg => ({
      pkg,
      version: released[pkg] ? semverBump(released[pkg], bumpOf(pkg)) : repo.readVersion(pkg),
    })),
  };
}

// ─── Release notes ───────────────────────────────────────────────────────────

/** Keep tag names such as <Error> visible: outside code spans, Markdown treats them as HTML. */
const escapeHtml = text => text.replace(/(`[^`]*`)|<(?=[a-z/!])/gi, (_, code) => code ?? '&lt;');

function renderEntry({ hash, author, pr, scopes, desc, notes, bullets }) {
  const scope = scopes.length ? `**[${scopes.join(',')}]** ` : '';
  const ref = pr ? `([#${pr}](${REPO_URL}/pull/${pr}))` : `(${hash.slice(0, 7)})`;
  const details = [...notes.map(n => `**Breaking:** ${n}`), ...bullets].map(b => `\n  - ${escapeHtml(b)}`).join('');
  return `- ${scope}${escapeHtml(desc)} ${ref} ${authorCredit(author)}`.trimEnd() + details;
}

function renderSections(entries) {
  const sections = new Map();
  for (const entry of entries) {
    const name = entry.breaking ? 'Breaking Changes' : TYPE_SECTIONS[entry.type];
    if (!sections.has(name)) sections.set(name, new Set());
    sections.get(name).add(entry.text ?? renderEntry(entry));
  }
  return SECTION_ORDER.filter(name => sections.has(name))
    .map(name => `\n#### ${name}\n\n${[...sections.get(name)].join('\n')}\n`)
    .join('');
}

/** Routine updates of dependencies that no package ships, e.g. Renovate's. */
const isRoutineUpdate = e =>
  e.type === 'chore' && !e.breaking && e.scopes.join() === 'deps' && /^(update|pin) /.test(e.desc);

function collapseUpdates(entries, since) {
  const updates = entries.filter(isRoutineUpdate);
  if (updates.length < 2) return entries;
  const where = since ? ` ([commits](${REPO_URL}/compare/${encodeURIComponent(since)}...${updates[0].hash}))` : '';
  const summary = { type: 'chore', text: `- **[deps]** ${updates.length} development dependency updates${where}` };
  return [...entries.filter(e => !isRoutineUpdate(e)), summary];
}

/**
 * Notes for one changelog entry / GitHub Release.
 * @param {{pkg: string, version: string}[]} releases
 * @param {{ coreRelease?: boolean, general?: boolean, date?: Date }} [options]
 */
function generateReleaseNotes(repo, releases, { coreRelease = false, general = true, date = new Date() } = {}) {
  const day = date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const blocks = [`_${day}_\n`];
  for (const { pkg, version } of releases) {
    let body = renderSections(repo.packageEntries(pkg));
    if (!body) {
      body = coreRelease && pkg !== 'core'
        ? `\n#### Version Bump\n\n- Version bump to stay in sync with \`@openplayerjs/core@${version}\`\n`
        : '\n- Internal changes only\n';
    }
    blocks.push(`### \`@openplayerjs/${pkg}@${version}\`\n${body}`);
  }
  if (general) {
    const { since, entries } = repo.generalEntries();
    const body = renderSections(collapseUpdates(entries, since));
    if (body) blocks.push(`### General\n${body}`);
  }
  return blocks.join('\n').trim();
}

/**
 * Notes for finishing a core release that stopped part-way. Commits made since then ship with the packages still
 * to come, so those sections and General are written again. Released packages keep theirs, and hand-written notes
 * stay as they are.
 */
function resumeReleaseNotes(repo, existing, releases) {
  const { version } = releases[0];
  const sections = notes => notes.split(/^(?=### )/m).map(part => part.trim());
  const headingOf = section => section.split('\n', 1)[0];
  const packageHeading = pkg => `### \`@openplayerjs/${pkg}@${version}\``;

  const family = PACKAGES.map(pkg => ({ pkg, version }));
  const fresh = generateReleaseNotes(repo.before(version), family, { coreRelease: true });
  if (!existing) return fresh;
  const [intro, ...old] = sections(existing);
  if (!old.some(s => headingOf(s) === packageHeading('core'))) return existing;

  const rewritten = new Set(['### General', ...releases.map(r => packageHeading(r.pkg))]);
  const kept = new Map(old.map(s => [headingOf(s), s]));
  const [, ...current] = sections(fresh);
  return [intro, ...current.map(s => (rewritten.has(headingOf(s)) ? s : kept.get(headingOf(s)) ?? s))].join('\n\n');
}

// ─── Changelog file ──────────────────────────────────────────────────────────

const releaseUrl = tag => `${REPO_URL}/releases/tag/${tag.replace(/(.)@/, '$1%40')}`;

function splitChangelog(changelog) {
  return changelog.replace(/^#\s+Changelog\s*/, '').split(/^(?=## )/m).filter(part => part.trim());
}

const heading = (title, tag) => `## [${title}](${releaseUrl(tag)})`;

/** Put an entry on top. One already there for the same tag, left by a failed attempt, is replaced. */
function addChangelogEntry(changelog, { title, tag, notes, date = new Date() }) {
  const start = heading(title, tag);
  const others = splitChangelog(changelog).filter(part => !part.startsWith(start));
  const entry = `${start} (${date.toISOString().slice(0, 10)})\n\n${notes}\n\n`;
  return `# Changelog\n\n${entry}${others.join('')}`;
}

/** The notes of an entry already in the changelog, or null. */
function readChangelogEntry(changelog, { title, tag }) {
  const entry = splitChangelog(changelog).find(part => part.startsWith(heading(title, tag)));
  return entry ? entry.slice(entry.indexOf('\n')).trim() : null;
}

// ─── npm ─────────────────────────────────────────────────────────────────────

/** Whether npm has a version. Throws when the registry gives no clear answer. */
async function isOnNpm({ pkg, version }) {
  const res = await fetch(`https://registry.npmjs.org/@openplayerjs%2f${pkg}/${version}`, {
    headers: { 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status !== 200 && res.status !== 404) throw new Error(`npm registry answered HTTP ${res.status}`);
  return res.status === 200;
}

/**
 * The releases npm still lacks after `attempts` looks. publish.yml publishes them after their tag is pushed, so
 * they take a few minutes to appear, and a failed job shows up only as a version that never does.
 */
async function missingFromNpm(releases, { attempts = 1, delayMs = 15_000, check = isOnNpm, onWait = () => {} } = {}) {
  let missing = releases;
  for (let attempt = 1; ; attempt++) {
    const last = attempt >= attempts;
    const found = await Promise.all(missing.map(release => check(release).catch((err) => {
      if (last) throw err;
      return false;
    })));
    missing = missing.filter((_, i) => !found[i]);
    if (!missing.length || last) return missing;
    onWait(missing);
    await new Promise(done => setTimeout(done, delayMs));
  }
}

module.exports = {
  addChangelogEntry,
  bumpFor,
  commitEntries,
  generateReleaseNotes,
  maxVersion,
  missingFromNpm,
  openRepo,
  parseLog,
  planRelease,
  readChangelogEntry,
  resumeReleaseNotes,
  semverBump,
  semverCompare,
};
