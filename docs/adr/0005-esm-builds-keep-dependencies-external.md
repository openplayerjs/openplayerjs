# ADR-0005: ESM builds keep dependencies external; UMD builds bundle them with license notices

- Status: Accepted
- Date: 2026-12-17

## Context
The hls ESM build inlined all of hls.js (1.5 MB raw / 351 KB gzip), even though hls.js is a
peer dependency. The ads ESM build inlined `@dailymotion/vast-client`, `vmap` and
`@xmldom/xmldom`. That caused three problems:
- npm consumers shipped two copies of hls.js.
- The peer range had no effect.
- A security fix in any of these libraries couldn't reach consumers without a new release.

Separately, the minified UMD builds redistributed Apache-2.0 and MIT code with no license
notice.

## Decision
- ESM builds (`dist/index.js`) keep every dependency external, alongside `@openplayerjs/core`.
- UMD builds (`dist/openplayer*.js`) stay self-contained for CDN use. The
  `thirdPartyLicenses()` Rollup plugin (`rollup.shared.cjs`) writes `<bundle>.LICENSE.txt` for
  any bundle that inlines `node_modules` code, and prepends a preserved `/*!` pointer comment.
- The hls.js peer range is `^1.7.0`, the line the engine is tested against.

## Consequences
hls ESM: 2.8 KB gzip; ads ESM: 36 KB gzip. Example import maps must map the externals
(`hls.js`, `@dailymotion/*`). `.size-limit.json` budgets fail the build if a dependency is
inlined again.
