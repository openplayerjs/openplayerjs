# ADR-0001: ES2022 build target

- Status: Accepted
- Date: 2026-06

## Context
The packages compiled to ES2020 with no explicit `lib`. That broke `build:types`
(`[Symbol.dispose]` in `core/src/core/dispose.ts` needs `ESNext.Disposable`), and the
down-levelled class fields became `Object.defineProperty(this, …)` blocks (227 across the
dists, about 16% of core's bundle).

## Decision
`tsconfig.base.json` uses `"target": "ES2022"` and
`"lib": ["ES2022", "DOM", "DOM.Iterable", "ESNext.Disposable"]`.

## Consequences
Native class fields and a smaller output (core 60.8 KB → 50.8 KB). Browsers older than the
ES2022 baseline are unsupported, and the README's browser list must match. Do not lower the
target. `erasableSyntaxOnly` can't be enabled, because parameter properties are used throughout.
