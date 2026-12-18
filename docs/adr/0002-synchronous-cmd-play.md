# ADR-0002: `cmd:play` is emitted synchronously

- Status: Accepted
- Date: recorded 2026-12-17 (decision predates the ADR log)

## Context
Browsers (Safari in particular) only allow unmuted playback inside the user-gesture
activation that triggered it. Any `await`, microtask or timer between the click and
`media.play()` loses that activation, and playback is rejected.

## Decision
`Core.play()` emits `cmd:play` before its first `await`. Engines call `media.play()` directly
in their `cmd:play` handler. The ads preroll interceptor takes the playback lease and pauses
content synchronously in that same handler.

## Consequences
No `await`, `queueMicrotask` or `setTimeout` may be inserted upstream of these emits
(CLAUDE.md R5). Async work (VAST fetches, VMAP loading) starts synchronously and finishes
later.
