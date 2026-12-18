#!/usr/bin/env node
'use strict';
/**
 * scripts/api-report.cjs
 *
 * Public-API contract for every published package, via API Extractor. Each package's
 * surface (from dist/types) is rendered to etc/api/<pkg>.api.md, which is committed.
 *
 *   pnpm run api:check   — CI mode: fails if any surface differs from its committed report
 *   pnpm run api:update  — rewrites the reports; commit them with the change that caused it
 *
 * A diff in etc/api/ is the reviewable signal that a change touches public API (CLAUDE.md E1).
 * Requires a fresh `pnpm run build` (reads dist/types).
 */

const { execFileSync } = require('child_process');
const { existsSync, readdirSync } = require('fs');
const { join, resolve } = require('path');

const ROOT = resolve(__dirname, '..');
const BIN = join(ROOT, 'node_modules', '.bin', 'api-extractor');
const update = process.argv.includes('--update');

const packages = readdirSync(join(ROOT, 'packages'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'packages', d.name, 'api-extractor.json')))
  .map((d) => d.name);

let failed = 0;
for (const pkg of packages) {
  const args = ['run', ...(update ? ['--local'] : [])];
  try {
    execFileSync(BIN, args, { cwd: join(ROOT, 'packages', pkg), stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    console.log(`✔ ${pkg}`);
  } catch (err) {
    failed++;
    console.error(`✖ ${pkg}\n${`${err.stdout || ''}${err.stderr || ''}`.trim()}\n`);
  }
}

if (failed) {
  console.error(
    update
      ? `\n${failed} package(s) failed API extraction.`
      : `\n${failed} package(s) changed public API. If intended, run \`pnpm run api:update\` and commit etc/api/.`
  );
  process.exit(1);
}
