#!/usr/bin/env node
'use strict';
/**
 * Monorepo release orchestrator.
 *
 * Rules (decided in release-lib.cjs):
 *   • Core changed   → release every package at one version, so consumers always pin one version number
 *                      across the whole family.
 *   • Core unchanged → release only the packages whose published output changed since their last tag,
 *                      each at its own version.
 *   • "Changed" means what consumers install: src/, the package's build config, the published fields of its
 *     package.json, and third-party code built into its bundles. Tests, docs and release config do not count.
 *
 * GitHub Releases: a core release gets one umbrella release tagged `v<version>`. Any other release gets one
 * per package, on its own `@openplayerjs/<pkg>@<version>` tag. The highest version is marked "latest".
 * The npm publish workflow triggers on `@openplayerjs/*@*` tags only, so the `v*` tag never re-triggers it.
 *
 * Each package is pushed on its own: GitHub starts no workflow when more than three tags arrive in one push.
 * If a release fails part-way, run it again. Released packages are skipped, and the rest keep their version.
 *
 * CI publishes to npm after a tag is pushed. Every run ends by checking that npm has the latest version of each
 * package, so running it again with nothing to release repeats that check.
 *
 * Usage:
 *   node scripts/orchestrate-release.cjs [options]
 *
 * Options:
 *   --dry-run               Print the plan and the changelog without writing anything
 *   --increment major|minor|patch
 *                           Override the conventional-commit bump
 *   --include <pkg>[,<pkg>] Also release these packages, e.g. after a change to rollup.shared.cjs
 */

const { execSync, spawnSync } = require('child_process');
const { existsSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { join, resolve } = require('path');
const { tmpdir } = require('os');

const { PACKAGES } = require('./changelog-config.cjs');
const {
  addChangelogEntry,
  generateReleaseNotes,
  maxVersion,
  missingFromNpm,
  openRepo,
  planRelease,
  readChangelogEntry,
  resumeReleaseNotes,
} = require('./release-lib.cjs');

const ROOT = resolve(__dirname, '..');
const CHANGELOG = join(ROOT, 'CHANGELOG.md');
const RELEASE_BRANCH = 'master';
const CURATED_NOTES = join(ROOT, 'RELEASE_NOTES.md');

/** Root files that shape every package's build. They release nothing by themselves; see --include. */
const SHARED_BUILD_FILES = [
  'rollup.shared.cjs', 'tsconfig.base.json', 'tsconfig.build.json', 'tsconfig.rollup.json', 'postcss.config.cjs',
  'scripts/add-dts-extensions.cjs',
];

const repo = openRepo(ROOT);

// ─── CLI args ────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const isDryRun = argv.includes('--dry-run');

function option(name, allowed) {
  const at = argv.indexOf(name);
  if (at === -1) return [];
  const values = (argv[at + 1] ?? '').split(',');
  const unknown = values.filter(v => !allowed.includes(v));
  if (unknown.length) {
    console.error(`Invalid ${name} value: "${unknown.join(',')}". Use ${allowed.join(', ')}.`);
    process.exit(1);
  }
  return values;
}

// ─── Steps ───────────────────────────────────────────────────────────────────

function checkTagAncestry() {
  for (const pkg of PACKAGES) {
    const tag = repo.getLastTag(pkg);
    if (!tag) continue;
    try {
      const tagCommit = execSync(`git rev-list -n 1 "${tag}"`, {
        encoding: 'utf8',
        cwd: ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
      execSync(`git merge-base --is-ancestor "${tagCommit}" HEAD`, {
        cwd: ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      console.warn(
        `\n⚠ WARNING: ${tag} points to a commit that is NOT reachable from HEAD.\n` +
        `  It may have been published from a non-master branch — investigate before releasing.\n`,
      );
    }
  }
}

const currentBranch = () => repo.git('rev-parse', '--abbrev-ref', 'HEAD');

/** A pushed tag publishes whatever it points at, so only reviewed code may be tagged. */
function preflightBranch() {
  const branch = currentBranch();
  if (isDryRun || branch === RELEASE_BRANCH) return;
  console.error(
    `\n✖ Releases run from ${RELEASE_BRANCH}, but this is ${branch}.\n` +
    `  Aborting BEFORE publishing — nothing has been released.\n`,
  );
  process.exit(1);
}

/** Release exactly what is committed: an uncommitted edit is not in the tag that gets published. */
function preflightCleanTree() {
  const dirty = repo.git('status', '--porcelain', '--untracked-files=no');
  if (!dirty) return;
  if (isDryRun) {
    console.warn(`\n⚠ Uncommitted changes are not part of this preview:\n${dirty}\n`);
    return;
  }
  console.error(
    `\n✖ The working tree has uncommitted changes:\n${dirty}\n\n` +
    `  Aborting BEFORE publishing — nothing has been released.\n` +
    `  If a failed release left them, discard them with \`git restore --staged --worktree CHANGELOG.md packages/*/package.json\`.\n`,
  );
  process.exit(1);
}

function preflightPackages() {
  const { status } = spawnSync(process.execPath, [join(__dirname, 'preflight.cjs')], { cwd: ROOT, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}

/** CI builds what is published, but only after the tag is pushed. Find a broken build before that. */
function preflightBuild() {
  if (isDryRun) return;
  const { status } = spawnSync('pnpm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
  if (status === 0) return;
  console.error('\n✖ The build failed. Aborting BEFORE publishing — nothing has been released.\n');
  process.exit(status || 1);
}

function warnSharedBuildChanges() {
  const since = repo.getLastTag('core');
  if (!since) return;
  const files = repo.git('diff', '--name-only', since, 'HEAD', '--', ...SHARED_BUILD_FILES);
  if (!files) return;
  console.warn(
    `\n⚠ Shared build files changed since ${since}:\n${files.replace(/^/gm, '    ')}\n` +
    `  They do not trigger a release. If consumers need the new output now, use --include.\n`,
  );
}

/**
 * Push the tag a rejected push left behind, and say whether there was one. The plan counts it as released, so
 * nothing else would push it.
 * Its GitHub Release follows here, unless other packages of the same core release are still to come.
 */
function pushLeftoverTags() {
  // A preview may run on another branch, which says nothing about what a release from master would push.
  const tags = currentBranch() === RELEASE_BRANCH ? repo.unpushedTags() : [];
  for (const tag of tags) {
    console.log(`\n▸ ${tag} was tagged but not pushed — ${isDryRun ? '[dry-run] would push it first' : 'pushing it now'}.`);
    if (!isDryRun) {
      const { status } = spawnSync('git', ['push', '--atomic', 'origin', `${tag}^{commit}:${upstreamRef()}`, `refs/tags/${tag}`], {
        cwd: ROOT, stdio: 'inherit',
      });
      if (status !== 0) process.exit(status || 1);
    }

    const changelog = readFileSync(CHANGELOG, 'utf8');
    const version = tag.slice(tag.lastIndexOf('@') + 1);
    const own = readChangelogEntry(changelog, { title: tag, tag });
    if (own !== null) {
      createGitHubRelease({ tagName: tag, name: tag, body: own, makeLatest: version === latestVersion() });
    } else if (PACKAGES.every(p => repo.releasedVersion(p) === version)) {
      const body = readChangelogEntry(changelog, { title: version, tag: `v${version}` }) ?? '';
      createGitHubRelease({ tagName: `v${version}`, name: version, body, targetCommitish: repo.git('rev-parse', `${tag}^{commit}`) });
    }
  }
  return tags.length > 0;
}

const upstreamRef = () => repo.git('rev-parse', '--symbolic-full-name', '@{upstream}').replace(/^refs\/remotes\/[^/]+\//, 'refs/heads/');

/** The highest version in the family, counting `planned` releases. */
const latestVersion = (planned = []) =>
  maxVersion([...PACKAGES.map(p => repo.releasedVersion(p) ?? '0.0.0'), ...planned.map(r => r.version)]);

/** After a failed push and a rebase, the tag still names the old commit. Drop it if it never left this machine. */
function dropStaleTag(tag) {
  if (isDryRun || !repo.git('tag', '--list', tag)) return;
  if (repo.git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`)) {
    console.error(`\n✖ ${tag} is already on the remote, but not on this branch. Investigate before releasing.`);
    process.exit(1);
  }
  repo.git('tag', '--delete', tag);
  console.log(`\n▸ Dropped ${tag}, left on an old commit by a failed push.`);
}

function releasePackage({ pkg, version }) {
  dropStaleTag(`@openplayerjs/${pkg}@${version}`);
  const args = [
    'exec', 'dotenv', '-e', '../../.env', '-o', '--',
    'release-it', '--config', '.release-it.cjs', '--ci', version,
    // A preview may run on a branch that was never pushed.
    ...(isDryRun ? ['--dry-run', '--no-git.requireUpstream'] : []),
  ];
  console.log(`\n▸ @openplayerjs/${pkg}@${version}${isDryRun ? ' [dry-run]' : ''}`);
  const manifest = join(ROOT, 'packages', pkg, 'package.json');
  const before = readFileSync(manifest, 'utf8');
  const { status } = spawnSync('pnpm', args, { cwd: join(ROOT, 'packages', pkg), stdio: 'inherit' });
  // release-it bumps package.json even with --dry-run.
  if (isDryRun) writeFileSync(manifest, before, 'utf8');
  if (status === 0) return;
  console.error(
    `\n✖ Release failed for @openplayerjs/${pkg}@${version}.` +
    (isDryRun ? '' : ' Fix the cause and run the release again: it continues from this package.'),
  );
  process.exit(status || 1);
}

/** Stage a changelog entry. release-it's addFiles puts it in the next chore(release) commit. */
function writeChangelog({ title, tag, notes }) {
  if (isDryRun) {
    console.log(`\n── CHANGELOG.md: ${title} ${'─'.repeat(40)}\n\n${notes}\n`);
    return;
  }
  writeFileSync(CHANGELOG, addChangelogEntry(readFileSync(CHANGELOG, 'utf8'), { title, tag, notes }), 'utf8');
  repo.git('add', 'CHANGELOG.md');
  console.log(`\n✔ CHANGELOG.md updated for ${title}.`);
}

/** A hand-written RELEASE_NOTES.md replaces the generated notes of the first entry, once. */
function takeCuratedNotes() {
  if (!existsSync(CURATED_NOTES)) return null;
  const notes = readFileSync(CURATED_NOTES, 'utf8').trim();
  if (!isDryRun) {
    rmSync(CURATED_NOTES);
    repo.git('rm', '--quiet', '--ignore-unmatch', 'RELEASE_NOTES.md');
  }
  return notes || null;
}

/** How many commits the upstream branch has that HEAD lacks, after fetching. */
function commitsBehindUpstream(cwd = ROOT) {
  const git = args => execSync(`git ${args}`, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  git('fetch --quiet');
  return Number(git('rev-list --count "HEAD..@{upstream}"'));
}

/**
 * Refuse to release from a stale branch. release-it only discovers it at `git push`,
 * after committing and tagging — and with several packages, after earlier ones may
 * already have been pushed.
 */
function preflightUpstream() {
  if (isDryRun) return;
  const behind = commitsBehindUpstream();
  if (behind === 0) return;
  console.error(
    `\n✖ This branch is ${behind} commit(s) behind its upstream.\n` +
    `  Aborting BEFORE publishing — nothing has been released.\n` +
    `  Run \`git pull --rebase\`, then release again.\n`,
  );
  process.exit(1);
}

// ─── GitHub Release creation ──────────────────────────────────────────────────

const REPO_SLUG = 'openplayerjs/openplayerjs';
const PUBLISH_RUNS = `https://github.com/${REPO_SLUG}/actions/workflows/publish.yml`;

/**
 * Resolve a GitHub token: prefer an ambient GITHUB_TOKEN, else parse it out of
 * the repo-root .env (the same file release-it reads via dotenv).
 */
function getGithubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    const env = readFileSync(join(ROOT, '.env'), 'utf8');
    const m = env.match(/^\s*GITHUB_TOKEN\s*=\s*(.+?)\s*$/m);
    if (m) return m[1].trim().replace(/^['"]|['"]$/g, '');
  } catch { /* no .env present */ }
  return null;
}

/**
 * Verify the GitHub token BEFORE anything is published.
 *
 * The GitHub Release step deliberately never fails a release (see
 * createGitHubRelease), so a dead token used to surface only as a 401 after the
 * packages were already on npm — unfixable without a version bump. Checking up
 * front turns that into a clean abort.
 *
 * Note the token precedence: an ambient GITHUB_TOKEN shadows the one in .env, so
 * a stale export in a shell profile silently wins over a freshly updated .env.
 * The reported source makes that visible.
 */
function preflightGithubToken() {
  if (isDryRun) return;
  const token = getGithubToken();
  if (!token) {
    console.warn('\n⚠ No GITHUB_TOKEN found (env or .env) — the GitHub Release step will be skipped.\n');
    return;
  }
  const source = process.env.GITHUB_TOKEN ? 'ambient env' : '.env';
  let status = '000';
  try {
    status = execSync(
      `curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $GH_TOKEN" https://api.github.com/user`,
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GH_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'] },
    ).trim();
  } catch {
    // Network failure is not a reason to block a release; the release step logs it.
    console.warn(`\n⚠ Could not reach api.github.com to verify GITHUB_TOKEN (from ${source}) — continuing.\n`);
    return;
  }
  if (status === '200') {
    console.log(`✔ GITHUB_TOKEN (from ${source}) verified.\n`);
    return;
  }
  console.error(
    `\n✖ GITHUB_TOKEN (from ${source}) was rejected by GitHub (HTTP ${status}).\n` +
    `  Aborting BEFORE publishing — nothing has been released.\n` +
    (source === 'ambient env'
      ? `  An ambient GITHUB_TOKEN overrides .env; if you just updated .env, clear the stale\n` +
        `  export (e.g. in ~/.zshenv) or update it there instead.\n`
      : `  Mint a new token with 'repo' scope (or fine-grained Contents: read & write).\n`),
  );
  process.exit(1);
}

/** Current HEAD commit SHA — used as target_commitish for the umbrella tag. */
function headSha() {
  return execSync('git rev-parse HEAD', {
    cwd: ROOT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Create a GitHub Release. `body` is the markdown notes. `tagName` must already
 * exist on the remote UNLESS `targetCommitish` is supplied, in which case GitHub
 * creates the tag at that commit when the release is published.
 *
 * Never throws: a failure here must not fail a release whose packages are
 * already published to npm — it logs and returns false. The token is passed to
 * curl via the environment so it never appears in the command line.
 */
function createGitHubRelease({ tagName, name, body, targetCommitish, makeLatest = true }) {
  if (isDryRun) {
    console.log(`  [dry-run] would create GitHub Release ${tagName} (latest=${makeLatest})`);
    return true;
  }
  const token = getGithubToken();
  if (!token) {
    console.warn(`\n⚠ No GITHUB_TOKEN found (env or .env) — skipping GitHub Release ${tagName}.`);
    return false;
  }

  const payload = {
    tag_name: tagName,
    name: name ?? tagName,
    body: body ?? '',
    make_latest: makeLatest ? 'true' : 'false',
    ...(targetCommitish ? { target_commitish: targetCommitish } : {}),
  };
  const tmp = join(tmpdir(), `op-gh-release-${Date.now()}.json`);
  writeFileSync(tmp, JSON.stringify(payload), 'utf8');

  try {
    const out = execSync(
      `curl -sS -w '\\n%{http_code}' -X POST ` +
      `-H "Authorization: Bearer $GH_TOKEN" ` +
      `-H "Accept: application/vnd.github+json" ` +
      `-H "X-GitHub-Api-Version: 2022-11-28" ` +
      `-H "Content-Type: application/json" ` +
      `https://api.github.com/repos/${REPO_SLUG}/releases ` +
      `--data @${JSON.stringify(tmp)}`,
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GH_TOKEN: token } },
    );
    const nl = out.lastIndexOf('\n');
    const status = Number(out.slice(nl + 1).trim());
    const respBody = out.slice(0, nl);

    if (status >= 200 && status < 300) {
      let url = null;
      try { url = JSON.parse(respBody).html_url; } catch { /* non-JSON body */ }
      console.log(`\n✔ GitHub Release ${tagName} created${url ? `: ${url}` : ''}`);
      return true;
    }
    if (status === 422 && /already_exists/.test(respBody)) {
      console.warn(`\n⚠ GitHub Release ${tagName} already exists — leaving it as-is.`);
      return false;
    }
    console.warn(`\n⚠ GitHub Release ${tagName} not created (HTTP ${status}): ${respBody.slice(0, 300)}`);
    return false;
  } catch (err) {
    console.warn(`\n⚠ GitHub Release ${tagName} failed: ${err.message}`);
    return false;
  } finally {
    rmSync(tmp, { force: true });
  }
}

// ─── npm ─────────────────────────────────────────────────────────────────────

/** Fail unless npm has the last released version of every package. After a push, give CI ten minutes. */
async function confirmPublished({ wait }) {
  const releases = PACKAGES.map(pkg => ({ pkg, version: repo.releasedVersion(pkg) })).filter(r => r.version);
  const names = list => list.map(r => `@openplayerjs/${r.pkg}@${r.version}`).join(', ');
  if (wait) console.log('\nWaiting for CI to publish to npm…');
  let missing;
  try {
    missing = await missingFromNpm(releases, {
      attempts: wait ? 40 : 1,
      onWait: list => console.log(`  not on npm yet: ${names(list)}`),
    });
  } catch (err) {
    console.warn(`\n⚠ Could not check npm (${err.message}). Check the Publish jobs: ${PUBLISH_RUNS}`);
    return;
  }
  if (!missing.length) {
    console.log('\n✔ npm has the latest release of every package.');
    return;
  }
  console.error(
    `\n✖ Released, but not on npm: ${names(missing)}\n` +
    `  Open the Publish run of each tag and use "Re-run failed jobs": ${PUBLISH_RUNS}\n` +
    `  If the job needs a code change, merge it and release again with --include ${missing.map(r => r.pkg).join(',')}.\n` +
    `  Run this command again to repeat the check.\n`,
  );
  if (!isDryRun) process.exitCode = 1;
}

// ─── Main ────────────────────────────────────────────────────────────────────

/** Every package at one version, under one changelog entry and one `v<version>` GitHub Release. */
function releaseFamily({ mode, releases }) {
  const { version } = releases[0];
  const entry = { title: version, tag: `v${version}` };
  let notes;
  if (mode === 'resume') {
    console.log(`Core ${version} is released, but not every package followed. Finishing that release.`);
    const existing = readChangelogEntry(readFileSync(CHANGELOG, 'utf8'), entry);
    notes = resumeReleaseNotes(repo, existing, releases);
    if (notes !== existing) writeChangelog({ ...entry, notes });
  } else {
    notes = takeCuratedNotes() ?? generateReleaseNotes(repo, releases, { coreRelease: true });
    writeChangelog({ ...entry, notes });
  }
  releases.forEach(releasePackage);
  createGitHubRelease({ tagName: entry.tag, name: version, body: notes, targetCommitish: headSha(), makeLatest: true });
}

/** Each package at its own version, with its own changelog entry and GitHub Release. */
function releasePackages({ releases }) {
  const latest = latestVersion(releases);

  // Generated up front: the first release moves the tag that General starts from.
  const entries = releases.map((release, i) => {
    const tag = `@openplayerjs/${release.pkg}@${release.version}`;
    return { release, title: tag, tag, notes: generateReleaseNotes(repo, [release], { general: i === 0 }) };
  });
  entries[0].notes = takeCuratedNotes() ?? entries[0].notes;

  for (const { release, title, tag, notes } of entries) {
    writeChangelog({ title, tag, notes });
    releasePackage(release);
    createGitHubRelease({ tagName: tag, name: title, body: notes, makeLatest: release.version === latest });
  }
}

async function main() {
  const [increment = null] = option('--increment', ['major', 'minor', 'patch']);
  const include = option('--include', PACKAGES);

  preflightBranch();
  preflightPackages();
  preflightCleanTree();
  preflightUpstream();
  preflightGithubToken();
  checkTagAncestry();
  const pushedLeftovers = pushLeftoverTags();

  const plan = planRelease(repo, { increment, include });
  if (plan.mode !== 'core') warnSharedBuildChanges();
  console.log(plan.mode === 'core' ? 'Core changed → releasing every package at one version.\n' : 'Core unchanged.\n');
  for (const pkg of PACKAGES) {
    const version = plan.releases.find(r => r.pkg === pkg)?.version;
    const why = plan.reasons[pkg].join('; ') || (version ? 'follows core' : 'nothing to publish');
    console.log(`  ${pkg.padEnd(8)} ${repo.releasedVersion(pkg) ?? '(new)'} ${version ? `→ ${version}` : '— skipped'}  (${why})`);
  }

  const postponed = include.filter(pkg => !plan.releases.some(r => r.pkg === pkg));
  if (postponed.length) {
    console.warn(
      `\n⚠ --include ${postponed.join(',')} is ignored: this run only finishes the core release that stopped.\n` +
      `  Run the same command again afterwards.`,
    );
  }

  if (!plan.releases.length) {
    console.log('\n✔ Nothing to release.');
    await confirmPublished({ wait: pushedLeftovers });
    return;
  }
  preflightBuild();
  if (plan.mode === 'packages') releasePackages(plan);
  else releaseFamily(plan);
  await confirmPublished({ wait: !isDryRun });
  if (isDryRun) console.log('\n✔ Dry-run complete. Nothing was written.');
}

module.exports = { commitsBehindUpstream };

if (require.main === module) main();
