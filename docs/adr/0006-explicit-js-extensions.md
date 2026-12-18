# ADR-0006: Relative imports carry explicit `.js` extensions

- Status: Accepted
- Date: 2026-12-17

## Context
TypeScript copies import specifiers into the emitted `.d.ts` files unchanged. The source used
extensionless relative imports (`'./core/plugin'`), which only resolve under
`moduleResolution: bundler`. Consumers on `node16` or `nodenext` got broken types
(arethetypeswrong: "internal resolution error").

## Decision
Relative imports in `packages/*/src` use the runtime file name: `'./plugin.js'`, and
`'./core/index.js'` for a directory. Rollup, `tsc` and the ESLint resolver map `.js` back to
`.ts`. Jest does it through a `moduleNameMapper` entry.

## Consequences
Published types resolve under `bundler`, `node16` and `nodenext`. `pnpm run check:packages`
(attw) fails if an extensionless import slips in. Test files may keep extensionless imports,
since they aren't published.
