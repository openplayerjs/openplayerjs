'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PACKAGES = path.resolve(__dirname, '..', '..', 'packages');

// Rollup inlines anything not listed as external without failing, so a missing `external` entry would
// silently make every bundler user ship a second copy.
for (const dir of fs.readdirSync(PACKAGES)) {
  const configPath = path.join(PACKAGES, dir, 'rollup.config.cjs');
  if (!fs.existsSync(configPath)) continue;

  test(`${dir}: the ESM build keeps every declared dependency external`, () => {
    const { dependencies, peerDependencies } = require(path.join(PACKAGES, dir, 'package.json'));
    const esm = [require(configPath)].flat().filter((build) => build.output.format === 'esm');
    assert.ok(esm.length, 'no ESM build found');
    for (const build of esm) {
      const missing = Object.keys({ ...dependencies, ...peerDependencies }).filter(
        (name) => !(build.external ?? []).includes(name)
      );
      assert.deepEqual(missing, []);
    }
  });
}
