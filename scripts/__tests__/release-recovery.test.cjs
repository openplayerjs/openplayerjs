'use strict';
/**
 * Running a release again after a push was rejected. The real orchestrator runs in a throwaway repo with a local
 * remote. Stand-ins replace what would reach outside it: pnpm (the build and release-it), curl (GitHub) and
 * fetch (npm). Run with `pnpm run test:scripts`.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const {
  appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { delimiter, dirname, join, resolve } = require('node:path');
const { PACKAGES } = require('../changelog-config.cjs');

const SCRIPTS = resolve(__dirname, '..');

/** What release-it does with the package configs: bump, commit, tag, then push both or neither. */
const FAKE_PNPM = `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'run') process.exit(0);
const git = (...a) => execFileSync('git', a, { stdio: 'inherit' });
const version = args[args.indexOf('--ci') + 1];
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const tag = manifest.name + '@' + version;
writeFileSync('package.json', JSON.stringify({ ...manifest, version }));
git('add', '.', ':/CHANGELOG.md');
git('commit', '-q', '--allow-empty', '-m', 'chore(release): ' + tag);
git('tag', '-a', tag, '-m', tag);
try { git('push', '-q', '--follow-tags', '--atomic'); } catch { process.exit(1); }
`;

/** Accept the token check, and record the body of every request that creates a release. */
const FAKE_CURL = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const data = process.argv.find(a => a.startsWith('@'));
if (!data) { process.stdout.write('200'); process.exit(0); }
appendFileSync(process.env.GITHUB_LOG, readFileSync(data.slice(1), 'utf8') + '\\n');
process.stdout.write('{}\\n201');
`;

/** A clone of a local remote, on master, with every package released at 1.0.0. */
function project(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [bin, remote, local, githubLog, npm] = ['bin', 'remote.git', 'local', 'github.log', 'npm.cjs'].map(n => join(dir, n));
  mkdirSync(bin);
  for (const [name, source] of [['pnpm', FAKE_PNPM], ['curl', FAKE_CURL]]) {
    writeFileSync(join(bin, name), source);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(npm, 'globalThis.fetch = async () => ({ status: 200 });');

  const env = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    GITHUB_TOKEN: 'fake',
    GITHUB_LOG: githubLog,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    ...Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap(w => [[`GIT_${w}_NAME`, 'dev'], [`GIT_${w}_EMAIL`, 'dev@test']])),
  };
  const git = (...args) =>
    execFileSync('git', args, { cwd: local, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const commit = (message, file) => {
    mkdirSync(dirname(join(local, file)), { recursive: true });
    appendFileSync(join(local, file), 'x\n');
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };

  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', remote], { env });
  execFileSync('git', ['clone', '-q', remote, local], { env, stdio: 'pipe' });
  git('checkout', '-q', '-B', 'master');
  cpSync(SCRIPTS, join(local, 'scripts'), { recursive: true });
  writeFileSync(join(local, 'CHANGELOG.md'), '# Changelog\n');
  for (const pkg of PACKAGES) {
    mkdirSync(join(local, 'packages', pkg), { recursive: true });
    const manifest = { name: `@openplayerjs/${pkg}`, version: '1.0.0', scripts: { test: 'x', release: 'x' } };
    writeFileSync(join(local, 'packages', pkg, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(local, 'packages', pkg, '.release-it.cjs'), '');
  }
  commit('feat(core): start', 'README.md');
  for (const pkg of PACKAGES) git('tag', '-a', `@openplayerjs/${pkg}@1.0.0`, '-m', '1.0.0');
  git('push', '-q', '-u', '--follow-tags', 'origin', 'master');

  const hook = join(remote, 'hooks', 'pre-receive');
  return {
    git,
    commit,
    /** Reject any push that carries a tag of `pkg`, or accept everything again. */
    rejectPushesOf(pkg) {
      rmSync(hook, { force: true });
      if (!pkg) return;
      mkdirSync(join(remote, 'hooks'), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\nwhile read -r _ _ ref; do case $ref in *${pkg}@*) exit 1;; esac; done\n`);
      chmodSync(hook, 0o755);
    },
    release: (...args) => spawnSync(process.execPath, ['--require', npm, 'scripts/orchestrate-release.cjs', ...args], { cwd: local, env, encoding: 'utf8' }),
    changelog: () => readFileSync(join(local, 'CHANGELOG.md'), 'utf8'),
    headings: () => [...readFileSync(join(local, 'CHANGELOG.md'), 'utf8').matchAll(/^## \[([^\]]+)\]/gm)].map(m => m[1]),
    /** The remote's release tags, without those of 1.0.0, each checked to be on the remote's master. */
    remoteTags() {
      git('fetch', '-q', 'origin');
      const tags = git('ls-remote', '--tags', '--refs', 'origin').split('\n').map(l => l.split('refs/tags/')[1]);
      const released = tags.filter(tag => !tag.endsWith('@1.0.0'));
      for (const tag of released) git('merge-base', '--is-ancestor', tag, 'origin/master');
      return released.sort();
    },
    githubReleases: () =>
      (existsSync(githubLog) ? readFileSync(githubLog, 'utf8').trim().split('\n') : []).map(line => JSON.parse(line)),
  };
}

const assertExit = (result, status) => assert.equal(result.status, status, result.stdout + result.stderr);
const familyTags = version => PACKAGES.map(pkg => `@openplayerjs/${pkg}@${version}`).sort();

test('a tag whose push was rejected is pushed by the next run, even when nothing else is left to release', t => {
  const repo = project(t);
  repo.commit('fix(hls): a', 'packages/hls/src/index.ts');
  repo.commit('feat(ads): b', 'packages/ads/src/index.ts');
  repo.git('push', '-q');

  repo.rejectPushesOf('ads');
  assertExit(repo.release(), 1);
  assert.deepEqual(repo.remoteTags(), ['@openplayerjs/hls@1.0.1']);
  assert.deepEqual(repo.githubReleases().map(r => r.tag_name), ['@openplayerjs/hls@1.0.1']);

  repo.rejectPushesOf(null);
  const preview = repo.release('--dry-run');
  assertExit(preview, 0);
  assert.match(preview.stdout, /@openplayerjs\/ads@1\.1\.0 was tagged but not pushed — \[dry-run\] would push it first/);
  assert.deepEqual(repo.remoteTags(), ['@openplayerjs/hls@1.0.1']);
  assert.equal(repo.githubReleases().length, 1);

  assertExit(repo.release(), 0);
  assert.deepEqual(repo.remoteTags(), ['@openplayerjs/ads@1.1.0', '@openplayerjs/hls@1.0.1']);
  assert.deepEqual(repo.headings(), ['@openplayerjs/ads@1.1.0', '@openplayerjs/hls@1.0.1']);
  const [, ads, ...more] = repo.githubReleases();
  assert.deepEqual([ads.tag_name, ads.make_latest, more], ['@openplayerjs/ads@1.1.0', 'true', []]);
  assert.match(ads.body, /\*\*\[ads\]\*\* b/);

  assertExit(repo.release(), 0);
  assert.equal(repo.githubReleases().length, 2);
});

test('after a rejected push and a rebase, the version is kept and its tag moves to the new commit', t => {
  const repo = project(t);
  repo.commit('fix(ads): a', 'packages/ads/src/index.ts');
  repo.git('push', '-q');
  repo.rejectPushesOf('ads');
  assertExit(repo.release(), 1);
  repo.rejectPushesOf(null);

  // Someone else's commit reaches master first.
  repo.git('checkout', '-q', '-b', 'other', 'origin/master');
  repo.commit('fix(ads): merged meanwhile', 'packages/ads/src/other.ts');
  repo.git('push', '-q', 'origin', 'other:master');
  repo.git('checkout', '-q', 'master');
  const stale = repo.release();
  assertExit(stale, 1);
  assert.match(stale.stderr, /behind its upstream/);

  repo.git('pull', '-q', '--rebase');
  assertExit(repo.release(), 0);
  assert.deepEqual(repo.remoteTags(), ['@openplayerjs/ads@1.0.1']);
  assert.deepEqual(repo.headings(), ['@openplayerjs/ads@1.0.1']);
  assert.match(repo.changelog(), /merged meanwhile/);
  assert.deepEqual(repo.githubReleases().map(r => r.tag_name), ['@openplayerjs/ads@1.0.1']);
});

// The first, a middle and the last package released.
for (const pkg of ['core', 'hls', 'youtube']) {
  test(`a core release rejected at ${pkg} is finished at the same version, under one entry and one GitHub Release`, t => {
    const repo = project(t);
    repo.commit('feat(core): a', 'packages/core/src/index.ts');
    repo.git('push', '-q');
    repo.rejectPushesOf(pkg);
    assertExit(repo.release(), 1);
    assert.deepEqual(repo.githubReleases(), []);

    repo.rejectPushesOf(null);
    assertExit(repo.release(), 0);
    assert.deepEqual(repo.remoteTags(), familyTags('1.1.0'));
    assert.deepEqual(repo.headings(), ['1.1.0']);
    const releases = repo.githubReleases();
    assert.deepEqual(releases.map(r => [r.tag_name, r.make_latest]), [['v1.1.0', 'true']]);
    assert.match(releases[0].body, /\*\*\[core\]\*\* a/);
    assert.equal(releases[0].target_commitish, repo.git('rev-parse', 'origin/master'));
  });
}

test('--include says so when it has to wait for a stopped core release', t => {
  const repo = project(t);
  repo.commit('feat(core): a', 'packages/core/src/index.ts');
  repo.git('push', '-q');
  repo.rejectPushesOf('hls');
  assertExit(repo.release(), 1);
  repo.rejectPushesOf(null);

  const resumed = repo.release('--include', 'player,ads');
  assertExit(resumed, 0);
  assert.match(resumed.stderr, /--include player is ignored/);
  assert.deepEqual(repo.remoteTags(), familyTags('1.1.0'));

  const again = repo.release('--include', 'player');
  assertExit(again, 0);
  assert.doesNotMatch(again.stderr, /ignored/);
  assert.ok(repo.remoteTags().includes('@openplayerjs/player@1.1.1'));
});

test('a version already tagged on the remote from another commit is never replaced', t => {
  const repo = project(t);
  repo.git('checkout', '-q', '-b', 'side');
  repo.commit('fix(ads): side', 'packages/ads/src/side.ts');
  repo.git('tag', '-a', '@openplayerjs/ads@1.0.1', '-m', 'side');
  repo.git('push', '-q', 'origin', 'refs/tags/@openplayerjs/ads@1.0.1');
  const side = repo.git('rev-parse', '@openplayerjs/ads@1.0.1');
  repo.git('checkout', '-q', 'master');
  repo.commit('fix(ads): a', 'packages/ads/src/index.ts');
  repo.git('push', '-q');

  const result = repo.release();
  assertExit(result, 1);
  assert.match(result.stderr, /already on the remote, but not on this branch/);
  assert.equal(repo.git('ls-remote', 'origin', 'refs/tags/@openplayerjs/ads@1.0.1').split('\t')[0], side);
});
