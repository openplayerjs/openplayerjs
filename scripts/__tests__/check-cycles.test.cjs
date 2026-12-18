'use strict';
/**
 * Unit tests for scripts/check-cycles.cjs, using throwaway fixture workspaces.
 * Run with `pnpm run test:scripts`.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { analyze, findCycles } = require('../check-cycles.cjs');

/** files: { 'core/src/a.ts': '...' }, manifests: { core: { peerDependencies: {...} } } */
function fixture(files, manifests = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'op-cycles-'));
  const pkgs = new Set(Object.keys(files).map((f) => f.split('/')[0]));
  for (const p of pkgs) {
    fs.mkdirSync(path.join(root, 'packages', p, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'packages', p, 'package.json'),
      JSON.stringify({ name: `@openplayerjs/${p}`, ...(manifests[p] || {}) })
    );
  }
  for (const [f, src] of Object.entries(files)) {
    const full = path.join(root, 'packages', f);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, src);
  }
  return root;
}

test('findCycles returns only cyclic components', () => {
  const g = new Map([
    ['a', new Set(['b'])],
    ['b', new Set(['a'])],
    ['c', new Set(['a'])],
  ]);
  assert.deepEqual(findCycles(g), [['a', 'b']]);
});

test('a runtime import cycle is an error', () => {
  const root = fixture({
    'core/src/index.ts': "import { b } from './b.js';\nexport const a = 1 + b;\n",
    'core/src/b.ts': "import { a } from './index.js';\nexport const b = a;\n",
  });
  const { errors } = analyze(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /runtime import cycle \(2 modules\)/);
});

test('a cycle made only of type-only edges is info, not an error', () => {
  const root = fixture({
    'core/src/index.ts': "import { b } from './b.js';\nexport class Core { x = b; }\n",
    'core/src/b.ts': "import type { Core } from './index.js';\nexport const b = 1;\nexport type C = Core;\n",
  });
  const { errors, typeOnlyCycles } = analyze(root);
  assert.deepEqual(errors, []);
  assert.equal(typeOnlyCycles.length, 1);
});

test('all-type named specifiers count as type-only', () => {
  const root = fixture({
    'core/src/index.ts': "import { b } from './b.js';\nexport class Core { x = b; }\n",
    'core/src/b.ts': "import { type Core } from './index.js';\nexport const b = 1;\nexport type C = Core;\n",
  });
  assert.deepEqual(analyze(root).errors, []);
});

test('core importing a sibling package violates R13', () => {
  const root = fixture(
    {
      'core/src/index.ts': "import { Ui } from '@openplayerjs/player';\nexport const x = Ui;\n",
      'player/src/index.ts': 'export const Ui = 1;\n',
    },
    { core: { peerDependencies: { '@openplayerjs/player': 'workspace:^' } } }
  );
  const { errors } = analyze(root);
  assert.ok(errors.some((e) => e.startsWith('R13:')), errors.join('\n'));
});

test('an @openplayerjs import missing from package.json is reported', () => {
  const root = fixture({
    'core/src/index.ts': 'export const Core = 1;\n',
    'hls/src/index.ts': "import { Core } from '@openplayerjs/core';\nexport const x = Core;\n",
  });
  const { errors } = analyze(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /undeclared dependency: hls\/src\/index\.ts imports '@openplayerjs\/core'/);
});

test('a relative import across packages violates R7', () => {
  const root = fixture({
    'core/src/index.ts': 'export const Core = 1;\n',
    'hls/src/index.ts': "import { Core } from '../../core/src/index.js';\nexport const x = Core;\n",
  });
  const { errors } = analyze(root);
  assert.ok(errors.some((e) => e.startsWith('R7:')), errors.join('\n'));
});

test('a cycle between packages is reported', () => {
  const dep = (p) => ({ peerDependencies: { [`@openplayerjs/${p}`]: 'workspace:^' } });
  const root = fixture(
    {
      'core/src/index.ts': 'export const Core = 1;\n',
      'ads/src/index.ts': "import { H } from '@openplayerjs/hls';\nexport const A = H;\n",
      'hls/src/index.ts': "import type { A } from '@openplayerjs/ads';\nexport const H = 1;\nexport type X = typeof A;\n",
    },
    { ads: dep('hls'), hls: dep('ads') }
  );
  const { errors } = analyze(root);
  assert.ok(errors.some((e) => e.startsWith('package cycle: ads <-> hls')), errors.join('\n'));
});

test('the real workspace passes', () => {
  assert.deepEqual(analyze().errors, []);
});
