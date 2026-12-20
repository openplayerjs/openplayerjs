'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { addExtensions } = require('../add-dts-extensions.cjs');

/** Temporary workspace holding one package's emitted declarations. */
function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dts-ext-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const types = path.join(root, 'packages', 'demo', 'dist', 'types');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(types, name)), { recursive: true });
    fs.writeFileSync(path.join(types, name), content);
  }
  return { root, read: (name) => fs.readFileSync(path.join(types, name), 'utf8') };
}

test('adds .js or /index.js to every form of relative specifier', (t) => {
  const { root, read } = fixture(t, {
    'index.d.ts': [
      "import './events';",
      "import type { A } from './media.surface';",
      "export * from './core';",
      "export type B = import('./media.surface').A;",
      "declare module './core' { interface C {} }",
      '',
    ].join('\n'),
    'events.d.ts': 'export {};\n',
    'media.surface.d.ts': 'export type A = 1;\n',
    'core/index.d.ts': "export type { A } from '../media.surface';\nexport * from '..';\n",
  });

  assert.equal(addExtensions(root), 7);
  assert.equal(
    read('index.d.ts'),
    [
      "import './events.js';",
      "import type { A } from './media.surface.js';",
      "export * from './core/index.js';",
      "export type B = import('./media.surface.js').A;",
      "declare module './core/index.js' { interface C {} }",
      '',
    ].join('\n')
  );
  assert.equal(
    read('core/index.d.ts'),
    "export type { A } from '../media.surface.js';\nexport * from '../index.js';\n"
  );
});

test('leaves package imports, existing extensions and other strings alone, and is idempotent', (t) => {
  const source = [
    "import { Core } from '@openplayerjs/core';",
    "export * from './a.js';",
    "export type Path = './not-an-import';",
    '',
  ].join('\n');
  const { root, read } = fixture(t, { 'index.d.ts': source, 'a.d.ts': 'export {};\n' });

  assert.equal(addExtensions(root), 0);
  assert.equal(addExtensions(root), 0);
  assert.equal(read('index.d.ts'), source);
});

test('fails on a relative specifier that resolves to nothing', (t) => {
  const { root } = fixture(t, { 'index.d.ts': "export * from './missing';\n" });

  assert.throws(() => addExtensions(root), /Cannot resolve '\.\/missing'/);
});
