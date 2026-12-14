'use strict';
/**
 * Unit tests for the pure planning/editing logic in scripts/audit-fix.cjs.
 * Run with `pnpm run test:scripts` (Node's built-in runner; Jest only covers packages/).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyOverrides, lineOf, parseOverrideKey, planPackageOverrides } = require('../audit-fix.cjs');

const MINIMATCH_PUBLISHED = ['3.1.2', '3.1.5', '10.2.4', '10.2.6', '11.0.5', '11.0.7', '11.0.8', '11.0.10'];

const yaml = entries => `packages:\n  - packages/*\n\noverrides:\n${entries.join('\n')}\n\npeerDependencyRules:\n  allowedVersions: {}\n`;

test('lineOf groups by major, and by minor below 1.0.0', () => {
  assert.deepEqual(lineOf('10.2.6'), { label: '10.x', lo: '10.0.0', hi: '11.0.0' });
  assert.deepEqual(lineOf('0.4.2'), { label: '0.4.x', lo: '0.4.0', hi: '0.5.0' });
});

test('parseOverrideKey handles bare, scoped-package and range keys', () => {
  assert.deepEqual(parseOverrideKey('minimatch'), { pkg: 'minimatch', selector: null });
  assert.deepEqual(parseOverrideKey('@babel/core'), { pkg: '@babel/core', selector: null });
  assert.deepEqual(parseOverrideKey('@babel/core@>=7.0.0 <7.29.17'), { pkg: '@babel/core', selector: '>=7.0.0 <7.29.17' });
  assert.deepEqual(parseOverrideKey('minimatch@>=7.0.0 <11.0.8'), { pkg: 'minimatch', selector: '>=7.0.0 <11.0.8' });
});

test('a patched release in the installed line is preferred and leaves other majors untouched', () => {
  const { entries, unresolved } = planPackageOverrides(
    [{ patched_versions: '>=11.0.8', vulnerable_versions: '>=7.4.0 <=11.0.7', findings: [{ version: '11.0.7' }] }],
    MINIMATCH_PUBLISHED,
  );
  assert.deepEqual(unresolved, []);
  assert.deepEqual(entries, [{ lo: '11.0.0', hi: '11.0.8', to: '11.0.8', from: ['11.0.7'], crossesMajor: false }]);
});

test('the minimatch regression: 3.x consumers are never pulled onto v11', () => {
  const { entries } = planPackageOverrides(
    [
      {
        patched_versions: '>=11.0.8',
        vulnerable_versions: '>=7.4.0 <=11.0.7',
        // 3.1.5 is installed (serve-handler) but outside the vulnerable range.
        findings: [{ version: '10.2.6' }, { version: '11.0.7' }, { version: '3.1.5' }],
      },
    ],
    MINIMATCH_PUBLISHED,
  );
  // 10.x has no patched release, so it crosses to 11.0.8; it merges with the 11.x entry.
  assert.deepEqual(entries, [{ lo: '10.0.0', hi: '11.0.8', to: '11.0.8', from: ['10.2.6', '11.0.7'], crossesMajor: true }]);
  for (const e of entries) assert.ok(e.lo !== '3.0.0', 'must not touch the 3.x line');
});

test('a target must satisfy every advisory affecting the line', () => {
  const { entries } = planPackageOverrides(
    [
      { patched_versions: '>=1.2.1', findings: [{ version: '1.2.0' }] },
      { patched_versions: '>=1.4.0', findings: [{ version: '1.2.0' }] },
    ],
    ['1.2.0', '1.2.1', '1.3.0', '1.4.0', '2.0.0'],
  );
  assert.deepEqual(entries, [{ lo: '1.0.0', hi: '1.4.0', to: '1.4.0', from: ['1.2.0'], crossesMajor: false }]);
});

test('disjoint lines with different targets stay separate entries', () => {
  const { entries } = planPackageOverrides(
    [{ patched_versions: '>=3.1.3 <4.0.0 || >=9.0.6', findings: [{ version: '3.1.2' }, { version: '9.0.5' }] }],
    ['3.1.2', '3.1.3', '9.0.5', '9.0.6'],
  );
  assert.deepEqual(
    entries.map(e => [e.lo, e.hi, e.to]),
    [
      ['3.0.0', '3.1.3', '3.1.3'],
      ['9.0.0', '9.0.6', '9.0.6'],
    ],
  );
});

test('a line with no patched release anywhere is reported unresolved', () => {
  const { entries, unresolved } = planPackageOverrides(
    [{ patched_versions: '>=5.0.0', findings: [{ version: '4.0.0' }] }],
    ['4.0.0', '4.1.0'],
  );
  assert.deepEqual(entries, []);
  assert.deepEqual(unresolved, [{ line: '4.x', from: ['4.0.0'] }]);
});

test('applyOverrides writes a quoted, range-scoped key in alphabetical order', () => {
  const { text, conflicts } = applyOverrides(
    yaml(['  js-yaml: 4.3.3', '  nanoid: 3.3.20']),
    new Map([['minimatch', [{ lo: '10.0.0', hi: '11.0.8', to: '11.0.8' }]]]),
  );
  assert.equal(conflicts.size, 0);
  assert.match(text, /overrides:\n {2}js-yaml: 4\.3\.3\n {2}'minimatch@>=10\.0\.0 <11\.0\.8': 11\.0\.8\n {2}nanoid: 3\.3\.20\n/);
  assert.doesNotMatch(text, /^ {2}minimatch:/m);
});

test('applyOverrides widens an overlapping scoped entry instead of adding a second one', () => {
  const { text, conflicts } = applyOverrides(
    yaml(["  'minimatch@>=7.0.0 <11.0.8': 11.0.10"]),
    new Map([['minimatch', [{ lo: '11.0.0', hi: '11.0.9', to: '11.0.9' }]]]),
  );
  assert.equal(conflicts.size, 0);
  assert.equal((text.match(/minimatch@/g) || []).length, 1);
  assert.match(text, / {2}'minimatch@>=7\.0\.0 <11\.0\.9': 11\.0\.10\n/);
});

test('applyOverrides merges into an open-ended ">=A" entry and keeps it open-ended', () => {
  const { text, conflicts } = applyOverrides(
    yaml(["  'minimatch@>=7': 11.0.12"]),
    new Map([['minimatch', [{ lo: '11.0.0', hi: '11.0.14', to: '11.0.14' }]]]),
  );
  assert.equal(conflicts.size, 0);
  assert.equal((text.match(/minimatch@/g) || []).length, 1);
  assert.match(text, / {2}'minimatch@>=7': 11\.0\.14\n/);
});

test('applyOverrides keeps a non-overlapping scoped entry alongside the new one', () => {
  const { text } = applyOverrides(
    yaml(["  'minimatch@>=3.0.0 <3.1.3': 3.1.3"]),
    new Map([['minimatch', [{ lo: '9.0.0', hi: '9.0.6', to: '9.0.6' }]]]),
  );
  assert.match(text, /'minimatch@>=3\.0\.0 <3\.1\.3': 3\.1\.3\n {2}'minimatch@>=9\.0\.0 <9\.0\.6': 9\.0\.6\n/);
});

test('applyOverrides refuses to touch a package with a bare global override', () => {
  const input = yaml(['  minimatch: 11.0.10']);
  const { text, conflicts } = applyOverrides(input, new Map([['minimatch', [{ lo: '11.0.0', hi: '11.0.8', to: '11.0.8' }]]]));
  assert.equal(text, input);
  assert.match(conflicts.get('minimatch'), /global "minimatch: 11\.0\.10" override/);
});

test('applyOverrides refuses a scoped entry it cannot parse', () => {
  const input = yaml(["  'minimatch@^3': 3.1.5"]);
  const { text, conflicts } = applyOverrides(input, new Map([['minimatch', [{ lo: '9.0.0', hi: '9.0.6', to: '9.0.6' }]]]));
  assert.equal(text, input);
  assert.match(conflicts.get('minimatch'), /can't merge/);
});

test('applyOverrides quotes scoped package names and does not confuse them with ranges', () => {
  const { text } = applyOverrides(
    yaml(["  '@babel/core': 7.29.17", '  basic-ftp: 6.2.6']),
    new Map([['@xmldom/xmldom', [{ lo: '0.9.0', hi: '0.9.12', to: '0.9.12' }]]]),
  );
  assert.match(text, / {2}'@babel\/core': 7\.29\.17\n {2}'@xmldom\/xmldom@>=0\.9\.0 <0\.9\.12': 0\.9\.12\n {2}basic-ftp/);
});
