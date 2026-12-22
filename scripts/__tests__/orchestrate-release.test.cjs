'use strict';
/**
 * Release safety checks. A release pushed from a stale branch once left a tag on
 * the remote long enough to start publish.yml, then release-it deleted it.
 * Run with `pnpm run test:scripts`.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { cpSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { commitsBehindUpstream } = require('../orchestrate-release.cjs');

const ROOT = resolve(__dirname, '..', '..');

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();

/** A remote plus a local clone that is one commit behind it, with a release commit of its own. */
function staleClone(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [remote, local, other] = ['remote.git', 'local', 'other'].map(n => join(dir, n));
  git(dir, 'init', '-q', '--bare', '-b', 'master', remote);
  git(dir, 'clone', '-q', remote, local);
  git(local, 'checkout', '-q', '-B', 'master');
  git(local, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(local, 'push', '-q', '-u', 'origin', 'master');
  git(dir, 'clone', '-q', remote, other);
  git(other, 'commit', '-q', '--allow-empty', '-m', 'merged PR');
  git(other, 'push', '-q');
  return { remote, local };
}

test('commitsBehindUpstream fetches and counts what HEAD lacks', t => {
  const { local } = staleClone(t);
  assert.equal(commitsBehindUpstream(local), 1);
  git(local, 'pull', '-q', '--rebase');
  assert.equal(commitsBehindUpstream(local), 0);
});

test('a release refuses to run outside master', t => {
  const { local } = staleClone(t);
  cpSync(join(ROOT, 'scripts'), join(local, 'scripts'), { recursive: true });
  git(local, 'checkout', '-q', '-b', 'feature');
  const run = () => spawnSync(process.execPath, ['scripts/orchestrate-release.cjs'], { cwd: local, encoding: 'utf8' });
  const refused = run();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Releases run from master, but this is feature/);
  git(local, 'checkout', '-q', 'master');
  assert.doesNotMatch(run().stderr, /Releases run from master/);
});

const CONFIGS = ['ads', 'core', 'hls', 'player', 'youtube'].map(p => `packages/${p}`);

for (const dir of CONFIGS) {
  test(`${dir}/.release-it.cjs pushes nothing when the branch is rejected`, t => {
    const { pushArgs } = require(join(ROOT, dir, '.release-it.cjs')).git;
    const { remote, local } = staleClone(t);
    git(local, 'commit', '-q', '--allow-empty', '-m', 'release');
    git(local, 'tag', '-a', 'v1', '-m', 'v1');

    assert.throws(() => git(local, 'push', ...pushArgs));
    assert.equal(git(remote, 'tag'), '');
  });
}
