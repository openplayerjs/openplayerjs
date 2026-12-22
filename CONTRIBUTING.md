# Contributing guidelines

We appreciate the time you are spending to contribute to this project!

---

## Before you start

### Environment requirements

- **pnpm 10+** — this repo uses `pnpm workspaces`; npm and yarn are not supported
- **Node 26** — `.nvmrc` holds the exact version CI uses (`nvm use` / `fnm use` pick it up)

Install dependencies from the repo root:

```bash
pnpm install
```

To watch all packages and rebuild on change during development:

```bash
pnpm run watch
```

---

## Checklist before opening a pull request

Run both of these locally — they mirror exactly what CI checks:

```bash
pnpm lint   # ESLint + stylelint
pnpm test   # Jest with coverage thresholds
```

A PR will not be merged if either command fails.

---

## Tests

1. **Every change must pass all existing tests.** New features and bug fixes must include new tests.
2. Coverage thresholds are enforced by Jest and will fail CI if not met:

   | Metric     | Minimum |
   | ---------- | ------- |
   | Lines      | 85%     |
   | Functions  | 85%     |
   | Statements | 85%     |
   | Branches   | 67%     |

3. Test files live in `packages/*/__tests__/`, never inside `src/`.
4. Name test files using the pattern `[package].[feature-scope].test.ts`
   (e.g. `ads.scheduling.test.ts`, `player.controls.progress.branches.test.ts`).
5. Every test file must open with the jsdom environment directive:
   ```ts
   /** @jest-environment jsdom */
   ```
6. Reset the DOM between tests:
   ```ts
   beforeEach(() => {
     document.body.innerHTML = '';
   });
   ```
7. Use `jest.useFakeTimers()` / `jest.useRealTimers()` for any time-dependent logic.
8. Build small factory helpers (`makeCtx()`, `makeMedia()`) instead of large `beforeEach` blocks — it keeps tests readable and composable.
9. Mocks for `@dailymotion/vast-client` and `@dailymotion/vmap` are shared in
   `packages/ads/__tests__/mocks/` — use those files; do not create inline module mocks
   for these dependencies.

---

## TypeScript

- `strict: true` is on globally — no implicit `any`, no loose null checks.
- Use **`type` aliases**, not `interface` — ESLint's `consistent-type-definitions` rule enforces this.
- Use **`import type`** for type-only imports — `consistent-type-imports` is an error.
- Prefix unused parameters and variables with `_` to silence the unused-vars rule
  (e.g. `_err`, `_unused`). Unused private class members must be removed entirely.
- Do not use deprecated APIs — `@typescript-eslint/no-deprecated` is set to error.

### New packages

All workspace packages must live under `packages/` and their `name` in `package.json` must use
the `@openplayerjs/` scope:

```json
{ "name": "@openplayerjs/my-package" }
```

CI enforces this on every PR that touches a `packages/*/package.json` file and will fail if the
prefix is wrong.

#### Required scripts

Every package **must** expose these scripts in its `package.json` so that Turbo's task pipeline
and per-package release tooling work correctly:

```json
{
  "scripts": {
    "test": "jest --passWithNoTests --config ../../jest.config.cjs",
    "release": "dotenv -o -- release-it --config .release-it.cjs"
  }
}
```

#### Turbo pipeline

The monorepo uses [Turbo](https://turbo.build) to run tasks in dependency order. `turbo.json`
at the repo root defines the tasks, among them `build`, `test` and `lint`. Turbo resolves
the order from each package's `peerDependencies` / workspace references — no manual ordering
is needed.

| Task | Dependency rule |
| --- | --- |
| `build` | `dependsOn: ["^build"]` — upstream packages build first |
| `test` | `dependsOn: ["^build"]` — needs compiled deps |
| `lint` | no deps — runs in parallel |

To run a task across all packages: `turbo run <task>` (e.g. `turbo run build`).

#### Per-package versioning and release

Copy `packages/hls/.release-it.cjs` into the new package and replace the package name. Then add the package
to `PACKAGES` in `scripts/changelog-config.cjs`, and to `BUNDLED_DEPS` there if its bundles include
third-party code.

Releases run from the repo root, on an up-to-date `master` with no uncommitted changes. The script refuses anything
else; only the dry run works on other branches.

| Command | What it does |
| --- | --- |
| `pnpm run release:dry-run` | Prints the versions, the reason for each, and the changelog |
| `pnpm run release` | Commits, tags and pushes each package; CI publishes it to npm |
| `pnpm run release:minor` / `release:major` | The same, with the bump you choose |

What gets released:

- **Core changed:** every package, at one version.
- **Core did not change:** only the packages whose published output changed, each at its own version.

Published output means `src/`, the package's Rollup and TypeScript config, the published fields of its
`package.json`, and third-party code built into its bundles (such as `hls.js`). Tests, docs, devDependencies
and release config wait for the next release. Shared build files such as `rollup.shared.cjs` do not trigger one
either: the script lists them, and `pnpm run release --include core` (or any package) releases them.

If a release fails part-way, fix the cause and run it again. It continues at the same versions.

A release ends by waiting up to ten minutes for CI to publish every version to npm. If one is missing, the script
fails and links to the Publish runs: use "Re-run failed jobs" there. Running the release again repeats the check.

---

### Cross-package imports

Always use the workspace path aliases, never relative paths across packages:

```ts
// correct
import { Core } from '@openplayerjs/core';

// wrong
import { Core } from '../../core/src/index';
```

The aliases are defined in `tsconfig.json` and resolved at build time by the Rollup
`workspaceAlias()` plugin.

---

## Code style

Prettier and ESLint are configured to enforce consistent style. Do not bypass ESLint rules —
any suppression (`// eslint-disable`) must be justified in a code comment.

Key rules to be aware of:

| Rule                                | What it means                                                               |
| ----------------------------------- | --------------------------------------------------------------------------- |
| `consistent-type-definitions`       | Use `type`, not `interface`                                                 |
| `consistent-type-imports`           | Use `import type` for type-only imports                                     |
| `no-unused-private-class-members`   | Remove dead private members                                                 |
| `import/no-cycle`                   | Circular dependencies between packages are not allowed                      |
| `import/no-extraneous-dependencies` | Only declared `dependencies` / `peerDependencies` may be imported in `src/` |
| `no-console`                        | Wrap `console.*` calls in a debug guard (e.g. `if (cfg.debug)`)             |

Prettier settings in brief: single quotes, semicolons, trailing commas (ES5), 120-character print width, LF line endings.

### CSS

- All styles go in `packages/player/src/style.css` — the `dist/` file is generated.
- Properties must be in **alphabetical order** (stylelint enforces this).
- Use short hex values (`#fff` not `#ffffff`) and unitless zero (`0` not `0px`).
- Class names follow the `op-` prefix BEM pattern (e.g. `.op-controls__progress--played`).

---

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/). The changelog is generated
from commit messages, so the type and scope both matter.

### Type

| Prefix      | Changelog section                       |
| ----------- | --------------------------------------- |
| `feat:`     | Features                                |
| `fix:`      | Bug Fixes                               |
| `perf:`     | Performance Improvements                |
| `refactor:` | Refactoring                             |
| `chore:`    | Chores                                  |
| `docs:`     | Documentation                           |
| `test:`     | Tests                                   |
| `build:`    | Build System                            |
| `ci:`       | CI                                      |
| `revert:`   | Reverts                                 |

### Scope (required)

**A scope is mandatory.** Commits without a scope are rejected by `commitlint`. The valid
scopes are:

| Scope       | Where it appears in the changelog             |
| ----------- | --------------------------------------------- |
| `core`      | `@openplayerjs/core` section                  |
| `player`    | `@openplayerjs/player` section                |
| `hls`       | `@openplayerjs/hls` section                   |
| `ads`       | `@openplayerjs/ads` section                   |
| `youtube`   | `@openplayerjs/youtube` section               |
| `deps`      | General — dependency updates                  |
| `ci`        | General — CI/CD pipeline changes              |
| `release`   | General — release tooling and scripts         |
| `docs`      | General — documentation                       |
| `repo`      | General — repository-wide changes             |
| `changelog` | General — manual changelog corrections        |

Package scopes decide which sections of the root `CHANGELOG.md` list the commit; `fix(core,ads): …` appears
under both. The other scopes appear under **General**, except a dependency update that changes what a package
publishes, which appears under that package. Routine dependency updates are summarized in one line.

Example: `fix(ads): correct VMAP parsing for non-linear breaks`

> **Why this matters for releases:** the version bump and the changelog both come from these commits. `feat`
> gives a minor version. `!` after the scope, or a `BREAKING CHANGE:` line in the body, gives a major one.
> When you squash a pull request, keep GitHub's default body: each `* type(scope): …` line in it becomes its
> own changelog entry.

### Git hooks (automatic enforcement)

After running `pnpm install`, [husky](https://typicode.github.io/husky/) installs two hooks
automatically:

| Hook          | What it does                                                          |
| ------------- | --------------------------------------------------------------------- |
| `pre-commit`  | lint-staged on staged files: Prettier, ESLint, and the Jest tests related to them (`--findRelatedTests`); stylelint for CSS |
| `commit-msg`  | Runs commitlint to validate the commit message format                 |

The commit will be aborted locally if either check fails, so you get feedback before pushing.
CI runs the same checks as a safety net — it will also reject commits that bypass local hooks
(`git commit -n` skips hooks; avoid it).

---

## Build

```bash
pnpm run build        # full build: types + bundles + CSS
pnpm run build:types  # TypeScript declarations only
pnpm run build:bundles # Rollup ESM + UMD bundles
pnpm run build:css    # PostCSS → dist/openplayer.css
```

**ESM packages** (`core`, `player`, `hls`, `ads`) keep `@openplayerjs/core` as an external
peer dependency — do not import it in a way that would cause it to be bundled into ESM output.

**UMD builds** for `hls` and `ads` also keep core external; only the player UMD bundles
everything for standalone CDN use.

---

Thanks again for contributing!
