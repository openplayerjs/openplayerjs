'use strict';
/**
 * Runs scripts/audit-fix.cjs in a throwaway repo, with fake `pnpm` and `npm` commands that behave as they do in CI:
 * `pnpm install` refuses to change the lockfile unless told otherwise.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { delimiter, join } = require('node:path');

const WORKSPACE = 'packages:\n  - packages/*\n\noverrides:\n  defu: 6.1.7\n';
const advisory = (module_name, version, patched_versions, path) => ({
  id: module_name,
  module_name,
  severity: 'high',
  patched_versions,
  findings: [{ version, paths: [path] }],
});
const LIB = advisory('lib', '1.0.0', '>=1.0.1', '.>tool>lib');
const PNPM = advisory('pnpm', '12.4.1', '>=12.10.0', 'packageManagerDependencies>pnpm');

const FAKE_PNPM = `#!/usr/bin/env node
const { existsSync, readFileSync, writeFileSync } = require('fs');
const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'install') {
  if (existsSync('cooldown')) { console.log('ERR_PNPM_NO_MATURE_MATCHING_VERSION'); process.exit(1); }
  if (!args.includes('--no-frozen-lockfile')) { console.log('ERR_PNPM_LOCKFILE_CONFIG_MISMATCH'); process.exit(1); }
  writeFileSync('pnpm-lock.yaml', 'updated');
} else {
  const fixed = readFileSync('pnpm-lock.yaml', 'utf8') === 'updated';
  const advisories = JSON.parse(readFileSync('advisories.json', 'utf8')).filter(a => !fixed || a.module_name !== 'lib');
  console.log(JSON.stringify({ advisories }));
  process.exit(advisories.length ? 1 : 0);
}
`;

function run(t, advisories, { cooldown = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-fix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = name => join(dir, name);
  for (const d of ['bin', 'packages', 'scripts']) mkdirSync(file(d));
  cpSync(join(__dirname, '..', 'audit-fix.cjs'), file('scripts/audit-fix.cjs'));
  writeFileSync(file('pnpm-workspace.yaml'), WORKSPACE);
  writeFileSync(file('pnpm-lock.yaml'), 'original');
  writeFileSync(file('advisories.json'), JSON.stringify(advisories));
  if (cooldown) writeFileSync(file('cooldown'), '');
  writeFileSync(file('bin/pnpm'), FAKE_PNPM, { mode: 0o755 });
  const versions = JSON.stringify(['1.0.0', '1.0.1', '12.4.1', '12.10.0']);
  writeFileSync(file('bin/npm'), `#!/usr/bin/env node\nconsole.log('${versions}');\n`, { mode: 0o755 });
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init');
  git('add', 'pnpm-workspace.yaml', 'pnpm-lock.yaml');

  const { status, stderr } = spawnSync(process.execPath, [file('scripts/audit-fix.cjs')], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      CI: 'true',
      PATH: file('bin') + delimiter + process.env.PATH,
      AUDIT_FIX_SUMMARY_PATH: file('summary.json'),
    },
  });
  assert.ok(existsSync(file('summary.json')), stderr);
  return {
    status,
    summary: JSON.parse(readFileSync(file('summary.json'), 'utf8')),
    workspace: readFileSync(file('pnpm-workspace.yaml'), 'utf8'),
    lockfile: readFileSync(file('pnpm-lock.yaml'), 'utf8'),
  };
}

test('in CI the install may update the lockfile, so the fix goes through', t => {
  const { status, summary, workspace, lockfile } = run(t, [LIB]);
  assert.equal(status, 0);
  assert.deepEqual(summary.fixed.map(f => f.pkgName), ['lib']);
  assert.match(workspace, /'lib@>=1\.0\.0 <1\.0\.1': 1\.0\.1/);
  assert.equal(lockfile, 'updated');
});

test('pnpm itself is left to a human, while the rest is still fixed', t => {
  const { status, summary, workspace } = run(t, [LIB, PNPM]);
  assert.equal(status, 1);
  assert.deepEqual(summary.fixed.map(f => f.pkgName), ['lib']);
  assert.deepEqual(summary.skipped.map(s => s.pkgName), ['pnpm']);
  assert.match(summary.skipped[0].reason, /packageManager/);
  assert.doesNotMatch(workspace, /pnpm@/);
});

test('a failed install is undone, and the report names the pnpm error', t => {
  const { status, summary, workspace, lockfile } = run(t, [LIB], { cooldown: true });
  assert.equal(status, 1);
  assert.deepEqual(summary.fixed, []);
  assert.match(summary.skipped[0].reason, /ERR_PNPM_NO_MATURE_MATCHING_VERSION/);
  assert.equal(workspace, WORKSPACE);
  assert.equal(lockfile, 'original');
});
