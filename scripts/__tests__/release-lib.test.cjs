'use strict';
/**
 * What gets released, at which version, and what the changelog says. Each test builds a throwaway repo;
 * several repeat the shape of a real release that went wrong. Run with `pnpm run test:scripts`.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { BUNDLED_DEPS, PACKAGES } = require('../changelog-config.cjs');
const {
  addChangelogEntry, commitEntries, generateReleaseNotes, missingFromNpm, openRepo, planRelease, readChangelogEntry,
  resumeReleaseNotes,
} = require('../release-lib.cjs');

const ROOT = resolve(__dirname, '..', '..');

const lockfile = (hls, other = '1.0.0') =>
  `importers:\n\n  .:\n    devDependencies:\n      hls.js:\n        specifier: ${other}\n        version: ${other}\n\n` +
  `  packages/hls:\n    dependencies:\n      hls.js:\n        specifier: ^1.0.0\n        version: ${hls}\n\n` +
  `packages:\n\n  hls.js@${hls}:\n    x: 1\n  hls.js@${other}:\n    x: 1\n`;

/** A repo with every package released at 1.0.0. */
function releasedRepo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'release-lib-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=dev', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  const commit = (message, files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  const manifest = (pkg, version, extra = {}) =>
    ({ [`packages/${pkg}/package.json`]: JSON.stringify({ name: `@openplayerjs/${pkg}`, version, ...extra }) });
  const release = (pkg, version) => {
    commit(`chore(release): @openplayerjs/${pkg}@${version}`, manifest(pkg, version));
    git('tag', '-a', `@openplayerjs/${pkg}@${version}`, '-m', version);
  };
  git('init', '-q', '-b', 'master');
  commit('feat(core): start', {
    'pnpm-lock.yaml': lockfile('1.7.0'),
    ...Object.fromEntries(PACKAGES.map(p => [`packages/${p}/src/index.ts`, '0'])),
  });
  for (const pkg of PACKAGES) release(pkg, '1.0.0');
  return { cwd, commit, manifest, release, repo: () => openRepo(cwd) };
}

const versions = plan => Object.fromEntries(plan.releases.map(r => [r.pkg, r.version]));
const all = version => Object.fromEntries(PACKAGES.map(p => [p, version]));
const entriesOf = (subject, body = '') => commitEntries({ hash: 'a'.repeat(40), author: 'dev', subject, body });

// ─── What to release ─────────────────────────────────────────────────────────

test('release config, tests, docs and devDependencies release nothing (3.6.8 released five packages for one)', t => {
  const { commit, manifest, repo } = releasedRepo(t);
  commit('fix(release): push atomically', Object.fromEntries(PACKAGES.map(p => [`packages/${p}/.release-it.cjs`, '1'])));
  commit('test(core): more', { 'packages/core/__tests__/a.test.ts': '1', 'packages/core/README.md': '1' });
  commit('chore(deps): update dependency types', manifest('ads', '1.0.0', { devDependencies: { types: '2' }, scripts: { x: '1' } }));
  assert.deepEqual(planRelease(repo()).releases, []);
});

test('a core change releases every package at the largest bump any of them needs', t => {
  const { commit, repo } = releasedRepo(t);
  commit('fix(core): a', { 'packages/core/src/index.ts': '1' });
  assert.deepEqual(versions(planRelease(repo())), all('1.0.1'));
  commit('feat(ads): b', { 'packages/ads/src/index.ts': '1' });
  assert.deepEqual(versions(planRelease(repo())), all('1.1.0'));
});

test('a core release starts from the highest version in the family', t => {
  const { commit, release, repo } = releasedRepo(t);
  release('player', '1.4.2');
  commit('fix(core): a', { 'packages/core/src/index.ts': '1' });
  assert.deepEqual(versions(planRelease(repo())), all('1.4.3'));
});

test('without core changes, each changed package gets the bump of its own commits', t => {
  const { commit, repo } = releasedRepo(t);
  commit('feat(ads): a', { 'packages/ads/src/index.ts': '1' });
  commit('fix(hls): b', { 'packages/hls/src/index.ts': '1' });
  assert.deepEqual(versions(planRelease(repo())), { hls: '1.0.1', ads: '1.1.0' });
  assert.deepEqual(versions(planRelease(repo(), { increment: 'major' })), { hls: '2.0.0', ads: '2.0.0' });
  assert.deepEqual(versions(planRelease(repo(), { include: ['youtube'] })), { hls: '1.0.1', ads: '1.1.0', youtube: '1.0.1' });
});

test('published package.json fields release the package', t => {
  const { commit, manifest, repo } = releasedRepo(t);
  commit('fix(player): exports', manifest('player', '1.0.0', { exports: './dist/index.js' }));
  assert.deepEqual(versions(planRelease(repo())), { player: '1.0.1' });
});

test('an update of bundled third-party code releases the package that ships it, and is listed there', t => {
  const { commit, repo } = releasedRepo(t);
  commit('chore(deps): update a tool that also uses hls.js', { 'pnpm-lock.yaml': lockfile('1.7.0', '1.1.0') });
  assert.deepEqual(planRelease(repo()).releases, []);
  commit('chore(deps): update dependency hls.js to v1.7.1 (#5)', { 'pnpm-lock.yaml': lockfile('1.7.1', '1.1.0') });
  const plan = planRelease(repo());
  assert.deepEqual(versions(plan), { hls: '1.0.1' });
  const [hls, general] = generateReleaseNotes(repo(), plan.releases).split('### General');
  assert.match(hls, /update dependency hls\.js to v1\.7\.1 \(\[#5\]/);
  assert.doesNotMatch(general, /v1\.7\.1/);
});

test('a retry reuses the version of a release that failed after its version commit (player 3.6.6 became 3.6.7)', t => {
  const { commit, manifest, repo } = releasedRepo(t);
  commit('fix(player): a', { 'packages/player/src/index.ts': '1' });
  commit('chore(release): @openplayerjs/player@1.0.1', manifest('player', '1.0.1'));
  assert.deepEqual(versions(planRelease(repo())), { player: '1.0.1' });
});

test('a core release that stopped part-way is finished at the same version', t => {
  const { commit, release, repo } = releasedRepo(t);
  commit('feat(core): a', { 'packages/core/src/index.ts': '1' });
  release('core', '1.1.0');
  release('player', '1.1.0');
  const plan = planRelease(repo());
  assert.equal(plan.mode, 'resume');
  assert.deepEqual(versions(plan), { hls: '1.1.0', ads: '1.1.0', youtube: '1.1.0' });
});

test('a tag left behind by a rejected push is found, and pushed ones are not', t => {
  const { cwd, release, repo } = releasedRepo(t);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q', '--bare', 'remote.git');
  git('remote', 'add', 'origin', join(cwd, 'remote.git'));
  git('push', '-q', '-u', 'origin', 'master');
  assert.deepEqual(repo().unpushedTags(), []);
  release('ads', '1.0.1');
  assert.deepEqual(repo().unpushedTags(), ['@openplayerjs/ads@1.0.1']);
});

test('BUNDLED_DEPS lists exactly the third-party code in the built bundles', t => {
  if (!PACKAGES.every(p => existsSync(join(ROOT, 'packages', p, 'dist')))) return t.skip('run `pnpm run build` first');
  for (const pkg of PACKAGES) {
    const dist = join(ROOT, 'packages', pkg, 'dist');
    const found = readdirSync(dist).filter(f => f.endsWith('.LICENSE.txt')).flatMap(f =>
      [...readFileSync(join(dist, f), 'utf8').matchAll(/^(\S+)@\d\S* — .*\n-+$/gm)].map(m => m[1]));
    assert.deepEqual([...new Set(found)].sort(), [...(BUNDLED_DEPS[pkg] ?? [])].sort(), pkg);
  }
});

// ─── Commit parsing ──────────────────────────────────────────────────────────

test('"!" and a BREAKING CHANGE footer both mean breaking', t => {
  const [bang] = entriesOf('feat(core)!: drop x');
  const [footer] = entriesOf('fix(core): y', 'BREAKING CHANGE: z is gone,\nuse w.\n\nCo-Authored-By: A <a@a>');
  assert.equal(bang.breaking, true);
  assert.deepEqual([footer.breaking, footer.notes], [true, ['z is gone, use w.']]);

  const { commit, repo } = releasedRepo(t);
  commit('fix(ads)!: a', { 'packages/ads/src/index.ts': '1' });
  const plan = planRelease(repo());
  assert.deepEqual(versions(plan), { ads: '2.0.0' });
  assert.match(generateReleaseNotes(repo(), plan.releases), /#### Breaking Changes\n\n- \*\*\[ads\]\*\* a/);
});

test('a squash commit becomes one entry per commit, with its PR, every bullet and no cut-off lines', () => {
  const bullets = Array.from({ length: 7 }, (_, i) => `- bullet ${i}\n  wrapped`).join('\n');
  const entries = entriesOf('feat(hls,ads): title (#764)', `* feat(hls): one\n\nIntro.\n\n${bullets}\n\nCo-Authored-By: A <a@a>\n\n* fix(ads): two`);
  assert.deepEqual(entries.map(e => [e.type, e.scopes.join(), e.desc, e.pr]), [['feat', 'hls', 'one', '764'], ['fix', 'ads', 'two', '764']]);
  assert.deepEqual(entries[0].bullets, Array.from({ length: 7 }, (_, i) => `bullet ${i} wrapped`));
});

test('a squash title that alone says the change is breaking is kept', () => {
  assert.deepEqual(entriesOf('feat(ads)!: title (#1)', '* feat(ads): one').map(e => e.breaking), [true, false]);
});

// ─── Notes and changelog ─────────────────────────────────────────────────────

test('a commit for several packages is listed under each of them, core included', t => {
  const { commit, repo } = releasedRepo(t);
  commit('fix(core,ads): shared (#9)', { 'packages/core/src/index.ts': '1', 'packages/ads/src/index.ts': '1' });
  const plan = planRelease(repo());
  const notes = generateReleaseNotes(repo(), plan.releases, { coreRelease: true });
  const section = pkg => notes.split('### `').find(s => s.startsWith(`@openplayerjs/${pkg}@`));
  for (const pkg of ['core', 'ads']) assert.match(section(pkg), /\*\*\[core,ads\]\*\* shared \(\[#9\]/);
  assert.match(section('hls'), /Version bump to stay in sync with `@openplayerjs\/core@1\.0\.1`/);
  assert.doesNotMatch(notes, /### General/);
});

test('routine dependency updates take one line; other General entries stay', t => {
  const { commit, repo } = releasedRepo(t);
  for (const v of ['1', '2', '3']) commit(`chore(deps): update dependency glob to v${v} (#${v})`, { 'package.json': v });
  commit('chore(deps): fixed vulnerability GHSA-x', { 'package.json': '4' });
  commit('fix(ads): a <Error> in `<b>`', { 'packages/ads/src/index.ts': '1' });
  const notes = generateReleaseNotes(repo(), planRelease(repo()).releases);
  assert.match(notes, /3 development dependency updates/);
  assert.doesNotMatch(notes, /glob/);
  assert.match(notes, /GHSA-x/);
  assert.match(notes, /a &lt;Error> in `<b>`/);
});

test('General starts at the last release of any package, so releases do not repeat it', t => {
  const { commit, release, repo } = releasedRepo(t);
  commit('ci(ci): old', { 'ci.yml': '1' });
  commit('fix(player): a', { 'packages/player/src/index.ts': '1' });
  release('player', '1.0.1');
  commit('ci(ci): new', { 'ci.yml': '2' });
  commit('fix(ads): b', { 'packages/ads/src/index.ts': '1' });
  const notes = generateReleaseNotes(repo(), planRelease(repo()).releases);
  assert.match(notes, /new/);
  assert.doesNotMatch(notes, /old/);
});

test('finishing a core release lists what was committed since it stopped, only where it ships', t => {
  const { commit, release, repo } = releasedRepo(t);
  commit('feat(core): a', { 'packages/core/src/index.ts': '1' });
  commit('ci(ci): first', { 'ci.yml': '1' });
  const original = generateReleaseNotes(repo(), planRelease(repo()).releases, { coreRelease: true });
  release('core', '1.1.0');
  release('player', '1.1.0');
  const { releases } = planRelease(repo());
  assert.equal(resumeReleaseNotes(repo(), original, releases), original);
  assert.equal(resumeReleaseNotes(repo(), 'hand-written', releases), 'hand-written');

  commit('fix(player,ads): late', { 'packages/ads/src/index.ts': '1', 'packages/player/src/index.ts': '1' });
  commit('ci(ci): second', { 'ci.yml': '2' });
  const notes = resumeReleaseNotes(repo(), original, planRelease(repo()).releases);
  const section = name => notes.split(/^### /m).find(part => part.startsWith(name));
  assert.match(section('`@openplayerjs/core@1.1.0'), /\*\*\[core\]\*\* a/);
  assert.doesNotMatch(section('`@openplayerjs/player@'), /late/);
  assert.match(section('`@openplayerjs/ads@1.1.0'), /late/);
  assert.match(section('General'), /second[\s\S]*first/);
});

test('a changelog entry goes on top, and a retry replaces it', () => {
  const entry = { title: '@openplayerjs/ads@1.0.1', tag: '@openplayerjs/ads@1.0.1', date: new Date('2026-01-02') };
  const before = '# Changelog\n\n## [1.0.0](x) (2026-01-01)\n\nfirst\n';
  const once = addChangelogEntry(before, { ...entry, notes: 'failed try' });
  const twice = addChangelogEntry(once, { ...entry, notes: 'retry' });
  assert.equal(
    twice,
    '# Changelog\n\n## [@openplayerjs/ads@1.0.1](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/ads%401.0.1) (2026-01-02)\n\nretry\n\n## [1.0.0](x) (2026-01-01)\n\nfirst\n',
  );
  assert.equal(readChangelogEntry(twice, entry), 'retry');
});

// ─── npm ─────────────────────────────────────────────────────────────────────

test('missingFromNpm waits for CI, and reports the versions that never appear', async () => {
  const releases = ['core', 'ads', 'hls'].map(pkg => ({ pkg, version: '1.0.1' }));
  const looks = { core: 0, ads: 0, hls: 0 };
  const check = async ({ pkg }) => {
    looks[pkg]++;
    if (pkg === 'ads' && looks.ads === 1) throw new Error('registry hiccup');
    return pkg === 'core' || (pkg === 'ads' && looks.ads === 3);
  };
  const missing = await missingFromNpm(releases, { attempts: 4, delayMs: 0, check });
  assert.deepEqual(missing.map(r => r.pkg), ['hls']);
  assert.deepEqual(looks, { core: 1, ads: 3, hls: 4 });
});

test('missingFromNpm fails instead of guessing when the registry never answers', async () => {
  const check = async () => { throw new Error('offline'); };
  await assert.rejects(missingFromNpm([{ pkg: 'core', version: '1.0.0' }], { attempts: 2, delayMs: 0, check }), /offline/);
});
