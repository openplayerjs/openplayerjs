#!/usr/bin/env node
'use strict';
/**
 * scripts/add-dts-extensions.cjs
 *
 * Runs at the end of `build:types`. tsc copies import specifiers into the emitted .d.ts
 * unchanged, and extensionless relative ones don't resolve for consumers on
 * `moduleResolution: node16/nodenext`. This adds the runtime extension ('./ui' -> './ui.js',
 * './core' -> './core/index.js') to packages/<pkg>/dist/types only; source stays as written.
 * Fails the build on a specifier it cannot resolve.
 */

const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const RELATIVE = /^\.{1,2}(\/|$)/;
const HAS_EXTENSION = /\.(js|json|css)$/;

function declarationFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return declarationFiles(full);
    return entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

/** Every string literal that names a module: import/export from, import('…') types, declare module. */
function moduleSpecifiers(sourceFile) {
  const found = [];
  const visit = (node) => {
    let literal;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) literal = node.moduleSpecifier;
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) literal = node.argument.literal;
    else if (ts.isModuleDeclaration(node)) literal = node.name;
    if (literal && ts.isStringLiteral(literal)) found.push(literal);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function extensionFor(fromFile, specifier) {
  const target = path.resolve(path.dirname(fromFile), specifier);
  if (fs.existsSync(`${target}.d.ts`)) return '.js';
  if (fs.existsSync(path.join(target, 'index.d.ts'))) return '/index.js';
  throw new Error(`Cannot resolve '${specifier}' imported by ${fromFile}`);
}

/** Rewrites one file in place and returns how many specifiers changed. Idempotent. */
function rewriteFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const edits = moduleSpecifiers(sourceFile)
    .filter((lit) => RELATIVE.test(lit.text) && !HAS_EXTENSION.test(lit.text))
    // Insert just before the closing quote.
    .map((lit) => ({ at: lit.getEnd() - 1, suffix: extensionFor(file, lit.text) }))
    .sort((a, b) => b.at - a.at);
  if (!edits.length) return 0;

  let out = text;
  for (const { at, suffix } of edits) out = out.slice(0, at) + suffix + out.slice(at);
  fs.writeFileSync(file, out);
  return edits.length;
}

/** Applies the rewrite to every package's emitted declarations under `root`. */
function addExtensions(root) {
  const packagesDir = path.join(root, 'packages');
  let count = 0;
  for (const pkg of fs.readdirSync(packagesDir)) {
    const types = path.join(packagesDir, pkg, 'dist', 'types');
    if (!fs.existsSync(types)) continue;
    for (const file of declarationFiles(types)) count += rewriteFile(file);
  }
  return count;
}

if (require.main === module) {
  const count = addExtensions(path.resolve(__dirname, '..'));
  console.log(`Added extensions to ${count} import specifiers in dist/types`);
}

module.exports = { addExtensions };
