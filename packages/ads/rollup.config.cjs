'use strict';

const { sharedPlugins, sharedPluginsMinified, treeshake, CORE_EXTERNAL, CORE_GLOBALS } = require('../../rollup.shared.cjs');

module.exports = [
  // ESM library build
  {
    input: 'src/index.ts',
    // Runtime dependencies stay external in the npm build so consumers dedupe and
    // can patch them (overrides) without a new release. The UMD build bundles them.
    external: [...CORE_EXTERNAL, '@dailymotion/vast-client', '@dailymotion/vmap'],
    treeshake,
    plugins: sharedPlugins(),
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
    plugins: sharedPluginsMinified(),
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
