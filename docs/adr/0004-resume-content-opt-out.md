# ADR-0004: `resumeContent` is opt-out

- Status: Accepted
- Date: recorded 2026-12-17 (decision predates the ADR log)

## Context
An `=== true` check made an unset `resumeContent` behave as `false`, so content never resumed
after an ad break.

## Decision
Check `resumeContent !== false`. Leaving it unset resumes content; only an explicit `false`
disables resuming. Other `xxx !== false` checks in the ads code follow the same opt-out
pattern.

## Consequences
Don't "simplify" these checks to truthiness or `=== true`. `ads.test.ts` locks the default.
