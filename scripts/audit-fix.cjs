#!/usr/bin/env node
'use strict';
/**
 * scripts/audit-fix.cjs
 *
 * Deterministic remediation for `pnpm audit` findings. No AI/network calls beyond the
 * npm registry. Used by:
 *   - the `audit-fix` job in .github/workflows/dependency-audit.yml (auto-commits the
 *     fix onto same-repo PR branches)
 *   - the `audit-fix` skill (.claude/skills/audit-fix/SKILL.md), for manual/agentic runs
 *   - `pnpm run audit:fix`, for local use
 *
 * What it does:
 *   1. Runs `pnpm audit --json`, collects advisories at severity high/critical (matches
 *      the `pnpm audit --audit-level=high` gate in dependency-audit.yml).
 *   2. For each vulnerable installed version, resolves the LOWEST published version that
 *      satisfies every advisory's `patched_versions` and stays in the same major line
 *      (`0.x` lines count by minor). Only when no patched version exists in that line
 *      does it fall back to the lowest one in a later line, and it flags that entry as
 *      crossing a major version.
 *   3. Refuses to auto-fix (reports, does not touch the file) any advisory whose module
 *      is itself a direct `dependencies` entry (not `devDependencies`) of a published
 *      package. An `overrides` entry only fixes THIS workspace's own lockfile/audit — it
 *      does not change what `npm install`ing that published package resolves for a
 *      downstream consumer. Those need a real version bump in that package's
 *      package.json, which is left for a human (E1 in CLAUDE.md).
 *   4. Writes RANGE-SCOPED entries into the `overrides:` block of pnpm-workspace.yaml,
 *      e.g. `'minimatch@>=10.0.0 <11.0.8': 11.0.8` — never a bare `minimatch: 11.0.8`.
 *      A bare key forces every consumer onto the pinned version, including ones on an
 *      unaffected older major with an incompatible API. That is how a global
 *      `minimatch: 11.0.10` handed serve-handler (which calls minimatch@3's default
 *      export) a v11 module, so `serve` and every E2E run crashed. Adjacent ranges with
 *      the same target are merged, and an existing entry with an overlapping range is
 *      widened in place. A package that already has a bare entry is left for a human,
 *      since converting it could drop a pin another advisory relies on. The edit is
 *      line-based, so comments and alphabetical order are preserved.
 *   5. Runs `pnpm install --no-frozen-lockfile` (in CI a plain install refuses to write the
 *      new overrides to the lockfile), then re-runs `pnpm audit` to confirm the advisory is gone.
 *      If pnpm's `minimumReleaseAge` supply-chain cooldown blocks the resolved version,
 *      that surfaces as an install failure here — this script does NOT add cooldown
 *      exclusions itself; that policy is a deliberate human decision (see
 *      pnpm-workspace.yaml `minimumReleaseAgeExclude`).
 *
 * Never touches `dependencies`/`devDependencies` in any package.json — only
 * pnpm-workspace.yaml `overrides`, consistent with this repo's existing convention
 * (every current override entry exists for exactly this reason).
 *
 * If AUDIT_FIX_SUMMARY_PATH is set, a JSON summary `{ clean, fixed[], skipped[] }` is
 * always written there (see scripts/audit-fix-report.cjs for turning it into a commit
 * message / PR comment).
 *
 * Exit codes:
 *   0 — clean (nothing to fix) or every high/critical advisory was fixed and verified
 *   1 — one or more advisories could not be safely auto-fixed (details on stderr)
 */

const { execFileSync } = require('child_process');
const { readFileSync, writeFileSync, readdirSync } = require('fs');
const { join, resolve } = require('path');

const ROOT = resolve(__dirname, '..');
const WORKSPACE_YAML = join(ROOT, 'pnpm-workspace.yaml');
const PACKAGES_DIR = join(ROOT, 'packages');
const SEVERITY_GATE = new Set(['high', 'critical']);

function sh(cmd, args) {
  return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function fail(msg) {
  process.stderr.write(`  ✖ ${msg}\n`);
}
function pass(msg) {
  process.stdout.write(`  ✔ ${msg}\n`);
}
function info(msg) {
  process.stdout.write(`  · ${msg}\n`);
}

// ─── pnpm audit ────────────────────────────────────────────────────────────

function runAudit() {
  try {
    return JSON.parse(sh('pnpm', ['audit', '--json']));
  } catch (err) {
    // pnpm audit exits non-zero when vulnerabilities are found; stdout still has the JSON.
    const out = /** @type {any} */ (err).stdout;
    if (out) {
      try {
        return JSON.parse(out);
      } catch {
        // fall through to throw below
      }
    }
    throw new Error(`pnpm audit did not return parseable JSON: ${err.message}`);
  }
}

function highOrCriticalAdvisories(auditResult) {
  return Object.values(auditResult.advisories || {}).filter(a => SEVERITY_GATE.has(a.severity));
}

/** True when the finding is only about the pnpm version pinned in package.json, which `overrides` can't change. */
function isPinnedPackageManager(advisory) {
  const paths = (advisory.findings || []).flatMap(f => f.paths || []);
  return paths.length > 0 && paths.every(p => p.startsWith('packageManagerDependencies>'));
}

// ─── Minimal semver (no prerelease/build metadata support — not needed here) ──

function parseVersion(v) {
  const core = String(v).split(/[-+]/, 1)[0];
  const parts = core.split('.').map(n => parseInt(n, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts;
}
function isPrerelease(v) {
  return /[-+]/.test(String(v));
}
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** One AND-clause of comparators, e.g. ">=4.3.1 <5.0.0". */
function satisfiesClause(version, clause) {
  const comparators = clause.trim().split(/\s+/).filter(Boolean);
  if (comparators.length === 0) return true;
  return comparators.every(comp => {
    const m = comp.match(/^(>=|<=|>|<|=)?(.+)$/);
    if (!m) return true;
    const [, op = '=', target] = m;
    const cmp = compareVersions(version, target);
    switch (op) {
      case '>=':
        return cmp >= 0;
      case '<=':
        return cmp <= 0;
      case '>':
        return cmp > 0;
      case '<':
        return cmp < 0;
      default:
        return cmp === 0;
    }
  });
}

/** Full range, possibly with `||` OR-branches. */
function satisfiesRange(version, range) {
  return String(range)
    .split('||')
    .some(clause => satisfiesClause(version, clause));
}

function listPublishedVersions(pkgName) {
  const out = sh('npm', ['view', pkgName, 'versions', '--json']);
  const versions = JSON.parse(out);
  return (Array.isArray(versions) ? versions : [versions]).filter(v => !isPrerelease(v));
}

// ─── Planning range-scoped overrides (pure — unit-tested) ─────────────────────

/** The semver-compatible line a version belongs to: `M.x` for M ≥ 1, `0.m.x` for 0.x. */
function lineOf(version) {
  const [major, minor] = parseVersion(version);
  return major > 0
    ? { label: `${major}.x`, lo: `${major}.0.0`, hi: `${major + 1}.0.0` }
    : { label: `0.${minor}.x`, lo: `0.${minor}.0`, hi: `0.${minor + 1}.0` };
}

function maxVersion(a, b) {
  return compareVersions(a, b) >= 0 ? a : b;
}

/** `hi: null` is an open upper bound (`>=A`, as written by hand for "this major and up"). */
function selectorOf(entry) {
  return entry.hi === null ? `>=${entry.lo}` : `>=${entry.lo} <${entry.hi}`;
}

function below(version, hi) {
  return hi === null || compareVersions(version, hi) < 0;
}

/**
 * Plans the overrides that fix one package's advisories.
 *
 * Installed vulnerable versions (from each advisory's `findings`) are grouped by line.
 * Each line gets one entry `{ lo, hi, to }`, written as `'pkg@>=lo <hi': to`. pnpm applies
 * such a key to every dependent whose REQUESTED range intersects [lo, hi)
 * (`semver.intersects`, not the resolved version). So a consumer asking for `3.1.5` or
 * `^3.1.2` is left alone, while one asking for `^10.2.2` is moved. A dependent with an
 * unusually wide request (`*`, `>=3`) intersects too and gets moved, exactly as a bare key
 * would move it. `to` is the lowest published version that is above every installed version in
 * the line and satisfies the `patched_versions` of every advisory affecting the line.
 * When the line has such a version, the entry is `[line start, to)` and leaves newer
 * versions of the line alone. Otherwise it covers the whole line and moves it to the
 * lowest qualifying version of a later line (`crossesMajor: true`). Adjacent entries
 * that share a target are merged.
 *
 * @param {Array<{ patched_versions: string, vulnerable_versions?: string, findings?: Array<{ version?: string }> }>} advisories
 * @param {string[]} published non-prerelease versions, any order
 * @returns {{ entries: Array<{ lo: string, hi: string, to: string, from: string[], crossesMajor: boolean }>, unresolved: Array<{ line: string, from: string[] }> }}
 */
function planPackageOverrides(advisories, published) {
  const sorted = [...published].sort(compareVersions);
  const groups = new Map();
  for (const advisory of advisories) {
    for (const finding of advisory.findings || []) {
      const version = finding && finding.version;
      if (!version) continue;
      if (advisory.vulnerable_versions && !satisfiesRange(version, advisory.vulnerable_versions)) continue;
      const line = lineOf(version);
      let group = groups.get(line.label);
      if (!group) {
        group = { line, versions: new Set(), patched: new Set() };
        groups.set(line.label, group);
      }
      group.versions.add(version);
      group.patched.add(advisory.patched_versions);
    }
  }

  const entries = [];
  const unresolved = [];
  for (const { line, versions, patched } of groups.values()) {
    const from = [...versions].sort(compareVersions);
    const highest = from[from.length - 1];
    const qualifies = v => compareVersions(v, highest) > 0 && [...patched].every(r => satisfiesRange(v, r));
    const sameLine = sorted.find(v => compareVersions(v, line.hi) < 0 && qualifies(v));
    if (sameLine) {
      entries.push({ lo: line.lo, hi: sameLine, to: sameLine, from, crossesMajor: false });
      continue;
    }
    const later = sorted.find(v => compareVersions(v, line.hi) >= 0 && qualifies(v));
    if (later) entries.push({ lo: line.lo, hi: line.hi, to: later, from, crossesMajor: true });
    else unresolved.push({ line: line.label, from });
  }

  entries.sort((a, b) => compareVersions(a.lo, b.lo));
  const merged = [];
  for (const entry of entries) {
    const prev = merged[merged.length - 1];
    if (prev && prev.to === entry.to && compareVersions(prev.hi, entry.lo) === 0) {
      prev.hi = entry.hi;
      prev.from = [...prev.from, ...entry.from];
      prev.crossesMajor = prev.crossesMajor || entry.crossesMajor;
    } else {
      merged.push({ ...entry });
    }
  }
  return { entries: merged, unresolved };
}

// ─── pnpm-workspace.yaml overrides — line-based edit (pure — unit-tested) ─────

const ENTRY_RE = /^ {2}(['"]?)([^'":]+)\1:\s*(.+)$/;
const SCOPED_SELECTOR_RE = /^>=(\S+)(?:\s+<(\S+))?$/;

/** Splits an override key into package name and (optional) version selector. */
function parseOverrideKey(key) {
  const at = key.indexOf('@', key.startsWith('@') ? 1 : 0);
  return at === -1 ? { pkg: key, selector: null } : { pkg: key.slice(0, at), selector: key.slice(at + 1) };
}

function formatOverrideLine(key, version) {
  // `@` (scoped packages, selectors) and the comparator characters need YAML quoting.
  const quote = /[@<>=|\s]/.test(key) ? "'" : '';
  return `  ${quote}${key}${quote}: ${version}`;
}

/**
 * Applies planned entries to the text of pnpm-workspace.yaml.
 *
 * @param {string} text
 * @param {Map<string, Array<{ lo: string, hi: string, to: string }>>} planned by package name
 * @returns {{ text: string, conflicts: Map<string, string> }} packages left untouched, with the reason
 */
function applyOverrides(text, planned) {
  const lines = text.split('\n');
  const startIdx = lines.findIndex(l => l.trim() === 'overrides:');
  if (startIdx === -1) throw new Error('pnpm-workspace.yaml has no `overrides:` block');

  let endIdx = startIdx + 1;
  while (endIdx < lines.length && /^ {2}\S/.test(lines[endIdx])) endIdx++;
  let block = lines.slice(startIdx + 1, endIdx);
  const conflicts = new Map();

  for (const [pkg, planEntries] of planned) {
    const existing = [];
    for (let i = 0; i < block.length; i++) {
      const m = block[i].match(ENTRY_RE);
      if (!m) continue;
      const parsed = parseOverrideKey(m[2].trim());
      if (parsed.pkg === pkg) existing.push({ idx: i, key: m[2].trim(), selector: parsed.selector, value: m[3].trim() });
    }

    const bare = existing.find(e => e.selector === null);
    if (bare) {
      conflicts.set(
        pkg,
        `pnpm-workspace.yaml already has a global "${bare.key}: ${bare.value}" override, which pins every version of ${pkg}. Replace it with range-scoped entries by hand; converting it automatically could drop a pin another advisory relies on`,
      );
      continue;
    }

    const scoped = [];
    let unparseable = null;
    for (const e of existing) {
      const m = e.selector.match(SCOPED_SELECTOR_RE);
      if (m) scoped.push({ ...e, lo: m[1], hi: m[2] || null });
      else unparseable = e;
    }
    if (unparseable) {
      conflicts.set(
        pkg,
        `existing override "${unparseable.key}" uses a selector this script can't merge with (only ">=A <B" and ">=A" are supported). Update it by hand`,
      );
      continue;
    }

    const remove = new Set();
    const additions = [];
    for (const planEntry of planEntries) {
      const entry = { ...planEntry };
      for (const e of scoped) {
        if (remove.has(e.idx)) continue;
        const overlaps = below(e.lo, entry.hi) && below(entry.lo, e.hi);
        if (!overlaps) continue;
        entry.lo = compareVersions(e.lo, entry.lo) < 0 ? e.lo : entry.lo;
        entry.hi = e.hi === null || entry.hi === null ? null : maxVersion(e.hi, entry.hi);
        entry.to = maxVersion(e.value, entry.to);
        remove.add(e.idx);
      }
      additions.push(entry);
    }

    block = block.filter((_, i) => !remove.has(i));
    for (const entry of additions) {
      const key = `${pkg}@${selectorOf(entry)}`;
      const newLine = formatOverrideLine(key, entry.to);
      let insertAt = block.findIndex(l => {
        const m = l.match(ENTRY_RE);
        return m ? m[2].trim() > key : false;
      });
      if (insertAt === -1) insertAt = block.length;
      block.splice(insertAt, 0, newLine);
    }
  }

  lines.splice(startIdx + 1, endIdx - (startIdx + 1), ...block);
  return { text: lines.join('\n'), conflicts };
}

// ─── Guard: published-package `dependencies` need a real bump, not an override ────

function directPublishedDependents(pkgName) {
  const hits = [];
  for (const dir of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    let json;
    try {
      json = JSON.parse(readFileSync(join(PACKAGES_DIR, dir.name, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    if (json.dependencies && Object.prototype.hasOwnProperty.call(json.dependencies, pkgName)) {
      hits.push(json.name || dir.name);
    }
  }
  return hits;
}

// ─── Main ──────────────────────────────────────────────────────────────────

function advisoryMeta(advisory) {
  const from = [...new Set((advisory.findings || []).map(f => f && f.version).filter(Boolean))].sort(compareVersions);
  return {
    pkgName: advisory.module_name,
    id: advisory.id,
    title: advisory.title,
    url: advisory.url,
    from: from.join(', ') || undefined,
  };
}

function writeSummary(summary) {
  const summaryPath = process.env.AUDIT_FIX_SUMMARY_PATH;
  if (summaryPath) writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
}

function main() {
  info('Running pnpm audit...');
  const advisories = highOrCriticalAdvisories(runAudit());

  if (advisories.length === 0) {
    pass('No high/critical advisories found — nothing to fix.');
    writeSummary({ clean: true, fixed: [], skipped: [] });
    process.exit(0);
  }

  info(`Found ${advisories.length} high/critical advisor${advisories.length === 1 ? 'y' : 'ies'}.`);

  const fixed = [];
  const skipped = [];
  const byPackage = new Map();

  for (const advisory of advisories) {
    const pkgName = advisory.module_name;
    const patchedRange = advisory.patched_versions;
    const meta = advisoryMeta(advisory);

    if (!pkgName || !patchedRange || patchedRange === '<0.0.0') {
      skipped.push({ ...meta, reason: 'no patched version has been published yet' });
      continue;
    }

    if (isPinnedPackageManager(advisory)) {
      skipped.push({
        ...meta,
        reason: `the package manager itself (patched: ${patchedRange}) — bump \`packageManager\` and \`engines.${pkgName}\` in package.json, an override can't change it`,
      });
      continue;
    }

    const dependents = directPublishedDependents(pkgName);
    if (dependents.length > 0) {
      skipped.push({
        ...meta,
        reason: `direct "dependencies" entry of published package(s) ${dependents.join(', ')} — needs a package.json version bump there, an override alone won't reach downstream consumers`,
      });
      continue;
    }

    if (!byPackage.has(pkgName)) byPackage.set(pkgName, []);
    byPackage.get(pkgName).push(advisory);
  }

  const planned = new Map();
  for (const [pkgName, pkgAdvisories] of byPackage) {
    const { entries, unresolved } = planPackageOverrides(pkgAdvisories, listPublishedVersions(pkgName));
    if (unresolved.length > 0 || entries.length === 0) {
      const lines = unresolved.map(u => `${u.line} (installed ${u.from.join(', ')})`).join('; ');
      for (const a of pkgAdvisories) {
        skipped.push({
          ...advisoryMeta(a),
          reason: entries.length === 0 && unresolved.length === 0
            ? 'no installed version in the audit findings falls in the vulnerable range'
            : `no published version satisfies every patched range for ${lines}`,
        });
      }
      continue;
    }
    planned.set(pkgName, entries);
  }

  const { text, conflicts } = applyOverrides(readFileSync(WORKSPACE_YAML, 'utf8'), planned);
  for (const [pkgName, reason] of conflicts) {
    planned.delete(pkgName);
    for (const a of byPackage.get(pkgName)) skipped.push({ ...advisoryMeta(a), reason });
  }
  for (const [pkgName, entries] of planned) {
    const overrides = entries.map(e => ({ key: `${pkgName}@${selectorOf(e)}`, to: e.to, crossesMajor: e.crossesMajor }));
    const to = [...new Set(entries.map(e => e.to))].join(', ');
    for (const a of byPackage.get(pkgName)) fixed.push({ ...advisoryMeta(a), to, overrides });
  }

  if (planned.size === 0) {
    fail('No advisory could be auto-fixed via pnpm-workspace.yaml overrides:');
    for (const s of skipped) fail(`${s.pkgName}: ${s.reason}`);
    writeSummary({ clean: false, fixed: [], skipped });
    process.exit(1);
  }

  info(`Writing overrides: ${fixed.flatMap(f => f.overrides).map(o => `'${o.key}': ${o.to}`).filter((v, i, a) => a.indexOf(v) === i).join(', ')}`);
  for (const o of fixed.flatMap(f => f.overrides).filter(o => o.crossesMajor)) {
    info(`  ⚠ ${o.key} → ${o.to} crosses a major version (no patched release in the installed line); check its consumers still work`);
  }
  writeFileSync(WORKSPACE_YAML, text);

  info('Reinstalling...');
  try {
    sh('pnpm', ['install', '--no-frozen-lockfile']);
  } catch (err) {
    const output = String(err.stdout || err.message);
    const code = /ERR_PNPM_\w+/.exec(output)?.[0] ?? 'see job log';
    fail(
      `pnpm install failed after applying overrides (${code}). ` +
        'A resolved version may be blocked by ' +
        'the minimumReleaseAge supply-chain cooldown in pnpm-workspace.yaml — that is ' +
        'intentional and must be resolved by a human (do not add a cooldown exclusion to ' +
        'bypass it), not auto-overridden.',
    );
    process.stderr.write(output + '\n');
    // updateOverrides() already wrote pnpm-workspace.yaml above; pnpm may also have
    // partially rewritten pnpm-lock.yaml before failing. Neither edit was verified, so
    // revert both to their committed state — otherwise a summary reporting `fixed: []`
    // (correct: nothing was verified) disagrees with a dirty git tree, the CI job's
    // change-detection step sees the untracked edit and tries to commit it anyway, and
    // the commit message renders empty for zero fixed advisories, aborting `git commit`.
    try {
      sh('git', ['checkout', '--', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']);
    } catch (revertErr) {
      fail(`Also failed to revert pnpm-workspace.yaml/pnpm-lock.yaml: ${revertErr.message}`);
    }
    writeSummary({ clean: false, fixed: [], skipped: [...skipped, ...fixed.map(f => ({ ...f, reason: `pnpm install failed post-override (${code})` }))] });
    process.exit(1);
  }

  info('Re-auditing...');
  const remaining = highOrCriticalAdvisories(runAudit());
  if (remaining.length > 0) {
    fail(`${remaining.length} high/critical advisor${remaining.length === 1 ? 'y' : 'ies'} remain after the fix attempt:`);
    for (const a of remaining) fail(`  ${a.module_name} (${a.id}): ${a.title}`);
    writeSummary({ clean: false, fixed, skipped });
    process.exit(1);
  }

  pass(`Fixed ${fixed.length} advisor${fixed.length === 1 ? 'y' : 'ies'} via pnpm-workspace.yaml overrides:`);
  for (const f of fixed) pass(`  ${f.pkgName} ${f.from ? `${f.from} → ` : '→ '}${f.to}  (${f.url || f.id})`);

  if (skipped.length > 0) {
    info(`${skipped.length} advisor${skipped.length === 1 ? 'y' : 'ies'} left for manual review:`);
    for (const s of skipped) info(`  ${s.pkgName}: ${s.reason}`);
  }

  writeSummary({ clean: false, fixed, skipped });
  process.exit(skipped.length > 0 ? 1 : 0);
}

if (require.main === module) {
  main();
}

module.exports = {
  applyOverrides,
  compareVersions,
  lineOf,
  parseOverrideKey,
  planPackageOverrides,
  satisfiesRange,
};
