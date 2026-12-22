'use strict';
/**
 * Shared Rollup helpers used by every package's own rollup.config.cjs.
 * Require from a package with:  const { ... } = require('../../rollup.shared.cjs');
 */

const resolve    = require('@rollup/plugin-node-resolve');
const commonjs   = require('@rollup/plugin-commonjs');
const typescript = require('@rollup/plugin-typescript');
const terser     = require('@rollup/plugin-terser');
const fs         = require('node:fs');
const path       = require('node:path');

// Absolute path to the root tsconfig used for bundle compilation.
// Resolved relative to THIS file so it is correct regardless of CWD.
const rootTsconfig = path.join(__dirname, 'tsconfig.rollup.json');

const treeshake = {
  moduleSideEffects: false,
  propertyReadSideEffects: false,
};

const NODE_MODULES = `${path.sep}node_modules${path.sep}`;
const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt))?$/i;

/** Nearest package.json that has a `name`, walking up from a bundled module file. */
function owningPackage(id, cache) {
  let dir = path.dirname(id);
  while (dir !== path.dirname(dir)) {
    if (cache.has(dir)) return cache.get(dir);
    const pj = path.join(dir, 'package.json');
    if (fs.existsSync(pj)) {
      const meta = JSON.parse(fs.readFileSync(pj, 'utf8'));
      if (meta.name) {
        const pkg = { dir, name: meta.name, version: meta.version, license: meta.license };
        cache.set(dir, pkg);
        return pkg;
      }
    }
    dir = path.dirname(dir);
  }
  return null;
}

/**
 * Third-party code inlined into a bundle (hls.js in the hls UMD build, for
 * example) is redistributed, and its license (Apache-2.0, MIT, …) requires the
 * notice to travel with it. Minification strips the original headers, so this
 * emits `<bundle>.LICENSE.txt` next to any output that inlines node_modules
 * code, and prepends a preserved `/*!` pointer comment to that bundle.
 */
function thirdPartyLicenses() {
  const cache = new Map();
  const packagesIn = (modules) => {
    const found = new Map();
    for (const [rawId, info] of Object.entries(modules)) {
      if (rawId.startsWith('\0') || !info.renderedLength) continue;
      const id = rawId.split('?')[0];
      if (!id.includes(NODE_MODULES)) continue;
      const pkg = owningPackage(id, cache);
      if (pkg) found.set(pkg.name, pkg);
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  };

  return {
    name: 'third-party-licenses',
    banner(chunk) {
      if (!packagesIn(chunk.modules).length) return '';
      return `/*! For license information please see ${chunk.fileName}.LICENSE.txt */`;
    },
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        const pkgs = packagesIn(chunk.modules);
        if (!pkgs.length) continue;
        const sections = pkgs.map((pkg) => {
          const licenseFile = fs.readdirSync(pkg.dir).find((f) => LICENSE_FILE.test(f));
          const text = licenseFile
            ? fs.readFileSync(path.join(pkg.dir, licenseFile), 'utf8').trim()
            : `License: ${pkg.license || 'UNKNOWN'} (no license file shipped by the package)`;
          return `${pkg.name}@${pkg.version} — ${pkg.license || 'UNKNOWN'}\n${'-'.repeat(72)}\n${text}`;
        });
        this.emitFile({
          type: 'asset',
          fileName: `${chunk.fileName}.LICENSE.txt`,
          source: `Third-party software bundled in ${chunk.fileName}\n\n${sections.join('\n\n')}\n`,
        });
      }
    },
  };
}

/**
 * Replaces `__PACKAGE_VERSION__` in a package's code with its version (as a string literal), so the build
 * reports the version it was published as. Source runs (Jest) leave it undeclared.
 */
function packageVersion(version) {
  const literal = JSON.stringify(String(version));
  return {
    name: 'package-version',
    transform(code) {
      if (!code.includes('__PACKAGE_VERSION__')) return null;
      return { code: code.replace(/\b__PACKAGE_VERSION__\b/g, literal), map: null };
    },
  };
}

function plugins(minify = false) {
  const base = [
    resolve({ browser: true, extensions: ['.cjs', '.mjs', '.js', '.ts', '.json'] }),
    typescript({ tsconfig: rootTsconfig }),
    commonjs(),
    thirdPartyLicenses(),
  ];
  return minify ? [...base, terser()] : base;
}

const sharedPlugins         = () => plugins(false);
const sharedPluginsMinified = () => plugins(true);

/** Core externals shared by all non-core packages. */
const CORE_EXTERNAL = ['@openplayerjs/core'];
const CORE_GLOBALS  = { '@openplayerjs/core': 'OpenPlayerJS' };

module.exports = { treeshake, sharedPlugins, sharedPluginsMinified, packageVersion, CORE_EXTERNAL, CORE_GLOBALS };
