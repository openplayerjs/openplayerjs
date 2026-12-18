# Architecture decision records

Decisions that shape this codebase and would otherwise look like mistakes. Read the relevant
ADR before "fixing" something it covers; supersede an ADR with a new one rather than editing
its decision.

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-es2022-build-target.md) | ES2022 compile target with `ESNext.Disposable` | Accepted |
| [0002](0002-synchronous-cmd-play.md) | `cmd:play` is emitted synchronously, before any `await` | Accepted |
| [0003](0003-package-events-via-declaration-merging.md) | Package events extend core's event map via declaration merging | Accepted |
| [0004](0004-resume-content-opt-out.md) | `resumeContent` is opt-out (`!== false`) | Accepted |
| [0005](0005-esm-builds-keep-dependencies-external.md) | ESM builds keep dependencies external; UMD builds bundle them with license notices | Accepted |
| [0006](0006-explicit-js-extensions.md) | Relative imports carry explicit `.js` extensions | Accepted |

## Template

Copy to `NNNN-short-title.md` (next free number) and add a row above.

```markdown
# ADR-NNNN: <decision, stated as a fact>

- Status: Proposed | Accepted | Superseded by ADR-NNNN
- Date: YYYY-MM-DD

## Context
What forces this decision: the constraint, the bug that happened, the options considered.

## Decision
What we do, precisely enough to check a diff against it.

## Consequences
What gets easier, what gets harder, and what is now forbidden. Name the test or gate that
enforces it, if any.
```
