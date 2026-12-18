#!/usr/bin/env node
'use strict';
/**
 * scripts/check-packages.cjs
 *
 * Validates what consumers actually install: packs every published package
 * (`pnpm pack`, same as release) and checks each tarball with
 *   - publint                     — package.json `exports`/`types`/`files` correctness
 *   - @arethetypeswrong/cli (attw) — the published .d.ts resolve under `bundler`
 *                                   and `node16`/`nodenext` (ESM-only packages,
 *                                   so the CJS/node10 resolutions are ignored).
 *
 * Requires a fresh `pnpm run build`. Run via `pnpm run check:packages`.
 * Exit code 1 if any package fails either check.
 */

const { execFileSync } = require('child_process');
const { mkdtempSync, readdirSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join, resolve } = require('path');

const ROOT = resolve(__dirname, '..');
const PACKAGES_DIR = join(ROOT, 'packages');
const BIN = join(ROOT, 'node_modules', '.bin');

// Non-JS subpath exports have no type declarations by design.
const ATTW_EXCLUDE = { '@openplayerjs/player': ['./openplayer.css'] };

function run(cmd, args, cwd) {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out };
  } catch (err) {
    return { ok: false, out: `${err.stdout || ''}${err.stderr || ''}` };
  }
}

const packages = readdirSync(PACKAGES_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => join(PACKAGES_DIR, d.name))
  .filter((dir) => {
    try {
      return !JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).private;
    } catch {
      return false;
    }
  });

const dest = mkdtempSync(join(tmpdir(), 'op-check-packages-'));
let failed = 0;

try {
  for (const dir of packages) {
    const { name } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const problems = [];

    const lint = run(join(BIN, 'publint'), ['--strict'], dir);
    if (!lint.ok || /Errors:|Warnings:/.test(lint.out)) problems.push(`publint:\n${lint.out.trim()}`);

    const pack = run('pnpm', ['pack', '--pack-destination', dest], dir);
    const tarball = pack.ok && readdirSync(dest).find((f) => f.endsWith('.tgz') && f.startsWith(name.replace('@', '').replace('/', '-')));
    if (!tarball) {
      problems.push(`pnpm pack failed:\n${pack.out.trim()}`);
    } else {
      const exclude = ATTW_EXCLUDE[name] || [];
      const attwArgs = [join(dest, tarball), '--profile', 'esm-only', '--format', 'ascii'];
      if (exclude.length) attwArgs.push('--exclude-entrypoints', ...exclude);
      const attw = run(join(BIN, 'attw'), attwArgs, ROOT);
      if (!attw.ok) problems.push(`attw:\n${attw.out.trim()}`);
    }

    if (problems.length) {
      failed++;
      console.error(`✖ ${name}\n${problems.map((p) => `  ${p.replace(/\n/g, '\n  ')}`).join('\n')}\n`);
    } else {
      console.log(`✔ ${name}`);
    }
  }
} finally {
  rmSync(dest, { recursive: true, force: true });
}

if (failed) {
  console.error(`\n${failed} package(s) failed publint/attw.`);
  process.exit(1);
}
