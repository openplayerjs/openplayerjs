'use strict';

const {
  sharedPlugins,
  sharedPluginsMinified,
  packageVersion,
  treeshake,
  CORE_EXTERNAL,
  CORE_GLOBALS,
} = require('../../rollup.shared.cjs');
const { version } = require('./package.json');

module.exports = [
  // ESM library build
  {
    input: 'src/index.ts',
    external: CORE_EXTERNAL,
    treeshake,
    plugins: [...sharedPlugins(), packageVersion(version)],
    output: {
      file: 'dist/index.js',
      format: 'esm',
      sourcemap: true,
      inlineDynamicImports: true,
    },
  },
  // UMD build (core is external, consumed via global)
  {
    input: 'src/umd.ts',
    external: CORE_EXTERNAL,
    treeshake,
    plugins: [...sharedPluginsMinified(), packageVersion(version)],
    output: {
      file: 'dist/openplayer-ads.js',
      format: 'umd',
      name: 'OpenPlayerJSAds',
      sourcemap: true,
      inlineDynamicImports: true,
      globals: CORE_GLOBALS,
    },
  },
];
