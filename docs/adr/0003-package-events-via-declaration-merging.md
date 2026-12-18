# ADR-0003: Package events extend core's event map via declaration merging

- Status: Accepted
- Date: 2026-06

## Context
Every typed event lived in core's `PlayerEventPayloadMap`, including `ads:*` and `hls:*`.
That made core aware of its consumers and broke the one-way dependency direction
(everything depends on core; core depends on nothing).

## Decision
Core declares only kernel events. Each package that owns events ships `src/events.ts` with a
`declare module '@openplayerjs/core' { interface PlayerEventPayloadMap { … } }` augmentation,
side-effect-imported from its `index.ts`. `PlayerEventPayloadMap` is therefore the one
sanctioned `interface`; a `type` alias can't be merged across modules.

## Consequences
Core stays agnostic (`pnpm run lint:cycles` also fails if core imports a sibling). If a package
forgets the side-effect import, consumers lose the event types with no error.
`packages/ads/src/events.ts` is the reference implementation. HLS augments nothing.
