---
name: audit-fix
description: Resolve a `pnpm audit` (dependency-audit CI job) failure — high/critical CVEs in the dependency tree. Use when asked to fix an audit finding, a CVE, a GHSA advisory, or when the "Dependency audit" GitHub check is red. Covers the deterministic pnpm-workspace.yaml override procedure, what it can't fix, and why the E1 "ask before adding/upgrading a dependency" rule doesn't block this specific case.
---

# Resolving a dependency-audit finding

This procedure is implemented as a script, not just documentation: `scripts/audit-fix.cjs`
does exactly what this page describes, and `.github/workflows/dependency-audit.yml`'s
`audit-fix` job runs it automatically on same-repo PRs when the `audit` job goes red,
pushing the fix onto the PR branch and commenting the result. Run the same script yourself
for a manual fix, a fork PR (which the bot can't push to), or a push-to-master failure
(the bot only acts on PRs) — the procedure and the guardrails are identical either way.

## Why this doesn't need E1 sign-off

Root `CLAUDE.md` E1 lists "adding or upgrading any dependency" as ask-first. This procedure
is exempt from that **only** when both hold:

1. The fix is an entry in `pnpm-workspace.yaml`'s `overrides:` block — never a
   `dependencies`/`devDependencies` edit in any `package.json`.
2. `pnpm install` followed by `pnpm audit --audit-level=high` comes back clean afterward.

That's the same mechanism every existing entry in that block already uses (see the
"Supply-chain security" comment above it) — this skill just makes running it repeatable
instead of ad hoc. Anything that doesn't fit those two constraints (below) still needs a
human, same as any other dependency change.

## Procedure

```sh
pnpm run audit:fix
```

What it does, in order (see `scripts/audit-fix.cjs` for the implementation):

1. Runs `pnpm audit --json`, keeps advisories at `high`/`critical` (matches the
   `--audit-level=high` gate).
2. Groups the vulnerable installed versions (the advisories' `findings`) by major line
   (`0.x` lines count by minor). For each line it resolves the **lowest** published
   version above them that satisfies every relevant `patched_versions`, staying in that
   line when one exists. That is the smallest possible diff, not necessarily the latest
   version.
3. Writes **range-scoped** entries into `pnpm-workspace.yaml`'s `overrides:` block
   (alphabetically, matching its existing convention), for example
   `'minimatch@>=10.0.0 <11.0.8': 11.0.8`. Adjacent ranges with the same target are
   merged, and an existing scoped entry whose range overlaps is widened in place.
4. `pnpm install --no-frozen-lockfile` (in CI a plain install won't update the lockfile), then re-runs `pnpm audit` to confirm the advisory is gone.

### Why overrides are range-scoped, never bare

A bare `pkg: version` override applies to **every** consumer of `pkg`, including ones on
an older major that the advisory doesn't affect and whose API differs. A global
`minimatch: 11.0.10` once handed `serve-handler` (which calls minimatch@3's default export)
a v11 module. As a result `serve` crashed with `minimatch is not a function` and every E2E
run failed. Scoping the key to the vulnerable versions leaves unaffected majors alone.

pnpm matches a `pkg@range` key against each dependent's **requested** range (it applies
when the two intersect), not against the resolved version. So the script writes one entry
per vulnerable installed line. That way a vulnerable 1.x copy and a vulnerable 10.x copy
each get their own pin, and a single `pkg@>=10` key can't leave the 1.x copy behind.

So when writing an override by hand, use the same form: `'pkg@>=A <B': version`, quoted.
If no patched release exists in a consumer's own major, the script moves that line to a
later major and flags it ("crosses a major version") in its output, commit message and PR
comment. Check that the consumers on that line still work, for example by running
`pnpm run test:e2e` if the package is part of the dev server or tooling.

Then run the standard gate before committing:

```sh
pnpm run build && pnpm run test
```

(The audit-fix job in CI skips this — the existing `build`/`coveralls` workflows already
re-run on the commit it pushes. A manual run should still verify locally.)

Commit as `chore(deps): ...` (scope `deps`, R12) — `scripts/audit-fix-report.cjs
--format=commit <summary.json>` renders a ready message from the JSON summary if
`AUDIT_FIX_SUMMARY_PATH` was set when you ran the fix.

## What it refuses to touch, and why

- **A finding whose module is a direct `dependencies` entry of a published package**
  (currently: `@dailymotion/vast-client`, `@dailymotion/vmap` in `packages/ads`). An
  `overrides` entry only fixes *this workspace's* lockfile/audit — it does not change what
  `npm install`ing that published package resolves for a downstream consumer, because
  overrides are a pnpm/root-lockfile-only concept. This needs an actual version bump in
  that package's `package.json`, which changes what ships to consumers — ask first, same as
  any dependency change. Cross-check with `pnpm why <pkg>` to see the real path.
- **pnpm itself** (the finding's path is `packageManagerDependencies>pnpm`). Its version is pinned
  by `packageManager` and `engines.pnpm` in `package.json`, which an override can't change. Ask
  first, then bump both and run `pnpm install --no-frozen-lockfile`.
- **No published version satisfies the patched range yet.** Wait for the fix to ship
  upstream; there's nothing to pin to.
- **The package already has a bare (global) override, or a scoped one it can't parse**
  (anything other than `>=A <B` or `>=A`). Converting a bare entry automatically could drop a pin
  that another, older advisory relies on. Replace it with range-scoped entries by hand,
  checking `pnpm why <pkg>` for which majors are installed, then re-run the script.
- **The resolved version is blocked by `minimumReleaseAge`** (the 5-day supply-chain
  cooldown in `pnpm-workspace.yaml`). This surfaces as a `pnpm install` failure. Do **not**
  add the package to `minimumReleaseAgeExclude` to work around it — that list is a
  deliberate, reviewed exception, not a bypass valve. Wait for the cooldown to pass, or ask
  the user if it's urgent enough to warrant a reviewed exclusion.

Any advisory in one of these buckets stays unfixed by design — the `audit` CI job stays red
until a human resolves it, which is the correct outcome, not a bug in the automation.
