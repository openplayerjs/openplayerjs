#!/usr/bin/env node
'use strict';
/**
 * scripts/check-cycles.cjs
 *
 * Import-graph gate for packages/<pkg>/src (run via `pnpm run lint:cycles`):
 *
 *   1. No RUNTIME import cycles between modules. Type-only edges (`import type`,
 *      all-`type` specifier lists) are erased under `verbatimModuleSyntax`, so a
 *      cycle made only of them is reported as info, never as a failure.
 *   2. Package graph is acyclic and core depends on no sibling package (R13).
 *   3. Every @openplayerjs/* import is declared in that package's package.json
 *      (dependencies/peerDependencies), so the source graph matches the manifest.
 *   4. No relative import crosses a package boundary (R7).
 *
 * Unlike eslint `import/no-cycle`, this has no depth limit and separates
 * runtime from type-only edges. Exit code 1 on any violation.
 */

const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');
const SCOPE = '@openplayerjs/';

function listSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(p, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function resolveRelative(from, spec) {
  const base = path.resolve(path.dirname(from), spec.replace(/\.js$/, ''));
  for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Collects import edges of one file: { spec, typeOnly }[] */
function importsOf(file) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
  const edges = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      let typeOnly = false;
      if (clause) {
        const named = clause.namedBindings;
        typeOnly =
          clause.isTypeOnly ||
          (!clause.name && !!named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly));
      }
      edges.push({ spec: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (!!clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly));
      edges.push({ spec: node.moduleSpecifier.text, typeOnly });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      edges.push({ spec: node.arguments[0].text, typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return edges;
}

/** Tarjan's strongly connected components; returns only cyclic components. */
function findCycles(graph) {
  let index = 0;
  const idx = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];
  const strong = (v) => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) || []) {
      if (!graph.has(w)) continue;
      if (!idx.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), idx.get(w)));
      }
    }
    if (low.get(v) === idx.get(v)) {
      const component = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      if (component.length > 1 || (graph.get(v) || new Set()).has(v)) cycles.push(component.sort());
    }
  };
  for (const v of graph.keys()) if (!idx.has(v)) strong(v);
  return cycles;
}

function analyze(root = ROOT) {
  const packagesDir = path.join(root, 'packages');
  const packages = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(packagesDir, d.name, 'src')))
    .map((d) => d.name);

  const manifests = new Map(
    packages.map((p) => {
      const pkg = JSON.parse(fs.readFileSync(path.join(packagesDir, p, 'package.json'), 'utf8'));
      return [p, new Set(Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies }))];
    })
  );

  const rel = (f) => path.relative(packagesDir, f);
  const pkgOf = (f) => rel(f).split(path.sep)[0];
  const allEdges = new Map();
  const runtimeEdges = new Map();
  const packageEdges = new Map(packages.map((p) => [p, new Set()]));
  const errors = [];

  for (const p of packages) {
    for (const file of listSourceFiles(path.join(packagesDir, p, 'src'))) {
      allEdges.set(file, new Set());
      runtimeEdges.set(file, new Set());
      for (const { spec, typeOnly } of importsOf(file)) {
        let target = null;
        if (spec.startsWith('.')) {
          target = resolveRelative(file, spec);
          if (target && pkgOf(target) !== p) errors.push(`R7: relative import crosses packages: ${rel(file)} -> '${spec}'`);
        } else if (spec.startsWith(SCOPE)) {
          const sibling = spec.slice(SCOPE.length).split('/')[0];
          if (sibling !== p && packages.includes(sibling)) {
            packageEdges.get(p).add(sibling);
            if (!manifests.get(p).has(`${SCOPE}${sibling}`)) {
              errors.push(`undeclared dependency: ${rel(file)} imports '${spec}' but ${p}/package.json does not list it`);
            }
            target = resolveRelative(path.join(packagesDir, sibling, 'src', 'x.ts'), './index.js');
          }
        }
        if (!target) continue;
        allEdges.get(file).add(target);
        if (!typeOnly) runtimeEdges.get(file).add(target);
      }
    }
  }

  if (packageEdges.has('core') && packageEdges.get('core').size) {
    errors.push(`R13: core must not depend on sibling packages (found: ${[...packageEdges.get('core')].join(', ')})`);
  }
  for (const cycle of findCycles(packageEdges)) errors.push(`package cycle: ${cycle.join(' <-> ')}`);
  const runtimeCycles = findCycles(runtimeEdges).map((c) => c.map(rel));
  for (const cycle of runtimeCycles) errors.push(`runtime import cycle (${cycle.length} modules): ${cycle.join(', ')}`);

  const runtimeKeys = new Set(runtimeCycles.map((c) => c.join('|')));
  const typeOnlyCycles = findCycles(allEdges)
    .map((c) => c.map(rel))
    .filter((c) => !runtimeKeys.has(c.join('|')));

  return { errors, typeOnlyCycles, fileCount: allEdges.size, packageEdges };
}

module.exports = { analyze, findCycles };

if (require.main === module) {
  const { errors, typeOnlyCycles, fileCount } = analyze();
  for (const cycle of typeOnlyCycles) {
    console.log(`info: type-only cycle (erased at compile time, ${cycle.length} modules): ${cycle.join(', ')}`);
  }
  if (errors.length) {
    for (const e of errors) console.error(`✖ ${e}`);
    process.exit(1);
  }
  console.log(`✔ import graph OK (${fileCount} modules, no runtime or package cycles)`);
}
