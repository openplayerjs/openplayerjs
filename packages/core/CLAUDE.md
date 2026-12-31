# @openplayerjs/core — AI context

## Role
The foundational runtime. No runtime dependencies. Every other package peer-depends on this one.

## Key files
- `src/core/index.ts` — `Core` class: engine resolution, play/pause, state, plugins, surfaces
- `src/core/events.ts` — `EventBus` + `PlayerEventPayloadMap` (all typed events live here)
- `src/core/plugin.ts` — `PlayerPlugin` type, `PluginRegistry`, `PluginContext`
- `src/core/state.ts` — `StateManager<PlaybackState>`
- `src/core/lease.ts` — `Lease` (capability exclusion for ads/cast etc.)
- `src/core/overlay.ts` — `OverlayManager`, stored in `WeakMap<object, OverlayManager>`
- `src/core/surface.ts` — `MediaSurface` interface, `HtmlMediaSurface`, `bridgeSurfaceEvents`
- `src/core/dispose.ts` — `DisposableStore` (LIFO cleanup)
- `src/engines/base.ts` — `BaseMediaEngine` abstract class
- `src/engines/html5.ts` — `DefaultMediaEngine` (native HTML5, priority 0)
- `src/engines/iframe.ts` — `IframeMediaSurface` + adapter types

## Critical rules
- **Never** add runtime dependencies to this package.
- **Core is agnostic of every other package.** `PlayerEventPayloadMap` declares ONLY kernel events (lifecycle, commands, HTML5 media, tracks). Never add `hls:*`, `ads:*`, `ui:*`, or any package-specific keys here — those live in the owning package's `src/events.ts` augmentation (see "Adding a new event").
- **`LOADING_EVENTS`** (`loadeddata`, `canplay`, `progress`, …) are passed on from media elements for the page to listen to. Nothing in the player may depend on them: iframe surfaces do not send them.
- **`cmd:startLoad`** must stay in `PlayerEventPayloadMap` — it is emitted by `Core.load()` and handled by both `DefaultMediaEngine` and `HlsMediaEngine`.
- **`cmd:play` is emitted synchronously** in `Core.play()` before any `await`. This preserves the browser user-gesture activation context for autoplay. Engines must call `surface.play()` in their `cmd:play` handler immediately.
- **`StateManager` has no guard rail** — all transition calls succeed. Do not add transitions that skip states (e.g. idle → ended).
- **`MediaSurface.buffered` and `playbackRates` are optional**: UI reads them from the surface, never from `core.media`, which has nothing behind an iframe engine. Missing `playbackRates` means any speed.
- **`IframeMediaSurface` polling** pauses automatically when the adapter reports `paused` or `ended` state, and resumes on `playing`. Do not start polling manually outside of `onAdapterReady`.
- **`IframeMediaSurface` before `ready`**: volume, mute, rate and position set earlier are kept in `pending`, because adapters may drop them. The first three are re-sent on `ready` and not read back (providers answer with stale values). The position is sent on the first `playing`, also one set after `ready`: YouTube starts playing when a cued video is sought.
- **`IframeMediaSurface` keeps seeks within the duration**: YouTube starts a video over that is sought past its end. **`play` is emitted only when it was paused**, not each time a provider reports `playing` after buffering.
- **A `srcObject`** (stream) is played by `Core`'s own `DefaultMediaEngine`, without a `MediaSource`: it wins over markup, and a `src` set on the player clears it.
- **Setters ignore values that are not numbers**, and `cmd:setRate` answers a speed the browser refuses with `ratechange`, so that `playbackRate` is what the media really has.
- **`readMediaSources()` skips a `<source>` whose `media` query does not match**, as browsers do; once, when the sources are read.
- **`IframeMediaSurface` pauses the adapter at the end.** A `paused` that follows is not forwarded, unless `play()` has been called since, or the player would go from `ended` to `paused`.
- **`cmd:play` is emitted on every `play()`**, even while loading. Never dedupe it behind a pending promise: with `preload="none"`, a blocked first call would leave the player unable to start.
- **`Core.play()` rejects when the browser blocks it.** The engine's `cmd:play` handler leaves the outcome in `src/core/play-result.ts`, which `play()` takes right after the emit. Only `NotAllowedError` and what the surface throws are passed on: native `play()` also rejects when a pause, a new source or a fallback interrupts it.
- **`waiting` and `pause` while `loading` do not change the state**: browsers send them for a `play()` before the metadata, and `whenReady()` would resolve early.
- **Plugin and listener errors are contained**: `EventBus.emit()`, `setup()` and `onEvent()` pass them to `reportFailure()`. Never rely on an exception leaving `emit()`.
- **`onEvent()` hears everything on the bus**, through the `afterEmit` callback that `Core` gives its `EventBus`. Emitting with `core.emit()` or `events.emit()` makes no difference.
- **`startTime` is for the first source an engine gets**, from the markup or set as `src`. Sources after that start at 0.
- **An empty `src`** unloads the source and emits `source:set` with `''`. Before anything has been loaded or set it does nothing, so that the markup still loads.
- **`pause()` always counts.** While loading it must reach the engine, to call off a pending `play()`. When `idle` no engine is there yet, and it turns the element's `autoplay` off, as with native media.
- **The page's `autoplay` attribute** is turned off (`takeAutoplay()`) when core starts playback itself, and `destroy()` puts it back for the next player on the element. It calls `media.pause()` first, or the browser would start the element by itself.
- **The last `play()` or `pause()` before media has loaded decides whether it starts**, as HTML has it. `IframeMediaSurface.paused` therefore follows `play()` at once (`playPending`), before the provider plays. A plugin that keeps the media paused while it loads something (ads) says what will happen with `setPlaybackHold()` (`src/core/playback-hold.ts`).
- **`playRequested`** carries playback over to the next source in `tryNextSource()`. `cmd:play` sets it; a pause, `ended` or a new `src` clears it.
- **`load()` throws** when no engine can play the sources. Call `loadOrFail()` where nobody awaits the result, so that it surfaces as `error`.
- **An `attach()` that throws or rejects** is reported as `error` by `Core.load()`, unless the source has changed since.
- **Leaving a source** (`src` setter, `tryNextSource()`) goes through `releaseSource()`, which also unloads the native element. Never `pause()` it instead: the `pause` event arrives later and would reach the new engine. `destroy()` leaves the element's source alone, and puts the player's sources back as `<source>` when the engine left the element empty (HLS, iframes): the page may create a player on it again.
- **Giving back the playback lease** syncs volume, mute, rate and position to the surface, but does not seek when it is already there: Firefox would report the end of ended content a second time.
- **A speed set while another owner has the playback lease** is not read back from the surface, which still has the old one, or a volume change would drop it.
- **`isLive` from an infinite duration ends with a finite one** (a live event that is over). One set by the engine is the engine's to clear: hls.js and YouTube report finite durations for live streams.
- **`DefaultMediaEngine` emits `texttrack:listchange`** for tracks the browser adds or removes: with native HLS they come after `loadedmetadata`.
- **`readyPromise`** answers for the current load only. A pending one is kept across sources; a settled one is replaced by the next load, and by an `error` after a successful load. `destroy()` rejects it.
- **`seeked`** restores the state from before `seeking`, unless something newer was reported meanwhile: WebKit and iframe engines send no `playing` after a seek. `seeking` while loading is ignored, or a start position would make `whenReady()` resolve early.
- **WebKit sometimes sends no `seeked` when `loop` starts the media over.** The clock moving on ends the seek then; without that, the loader stays over the playing video.
- **A `loadstart` never replaces `error`**: the one of the media element can arrive after an engine has failed. `load()` goes through `idle` when it retries.
- **`play()` after a media error loads the source again** when `media.error` is set, in the same task (user gesture). HLS network failures leave `media.error` empty and are the engine's to retry.
- **Media that plays when the player is created goes on playing**: attaching an engine reloads the element, so `load()` emits `cmd:play` afterwards, unless the caller has asked for something else or another source was set.
- **A `pause` never replaces `error`**: Chromium sends it after the `error` of a source that `play()` was waiting for.
- **`determineAutoplaySupport()`** probes a separate element with silent audio when the native one has no source. `play()` on it would stay pending. The same goes for `preload="none"` before the metadata, which it must not wait for.
- **`OverlayManager`** is stored in a `WeakMap` (`_overlayManagers`). Do not store it as a property on `Core`.

## Adding a new event
- **Kernel event** (emitted by core itself): add an entry to the `PlayerEventPayloadMap` **interface** in `src/core/events.ts`. It is re-exported from `src/index.ts`.
- **Package-specific event** (hls/ads/youtube/player): do NOT touch core. Add it to that package's `src/events.ts`, which augments the interface via declaration merging:
  ```ts
  declare module '@openplayerjs/core' {
    interface PlayerEventPayloadMap { 'my:event': MyPayload; }
  }
  ```
  and is side-effect-imported from the package's `index.ts` (`import './events';`).
- Never emit untyped string events on the shared `EventBus`.

### Why `PlayerEventPayloadMap` is an `interface`
It is the single sanctioned exception to the repo's `type`-over-`interface` rule (with an inline `eslint-disable`). A `type` alias cannot be merged across module boundaries; an `interface` can, which is what lets packages contribute their own events without core knowing about them. The ad events (`ads:*`) that used to live here were moved out to `packages/ads/src/events.ts`. (The HLS engine had a few events here too — they were removed entirely once it turned out nothing consumed them; HLS now drives the player through standard core events only.)

## `DisposableStore` supports `using` (TS 5.2+)
`DisposableStore` implements `[Symbol.dispose]()` as an alias for `dispose()`. You can write:
```ts
using store = new DisposableStore();
```
The store is automatically disposed when the block exits.

## `IframeMediaAdapter.on/off` use `NonNullable`
Optional events in `IframeMediaAdapterEvents` (e.g. `timeupdate?`) use `NonNullable<IframeMediaAdapterEvents[E]>` in the `on/off` signature. This eliminates `as any` casts when registering callbacks for optional events.

## Adding a new engine
1. Extend `BaseMediaEngine`.
2. Set `priority` higher than `DefaultMediaEngine` (0) to override it for your sources.
3. Call `bindSurfaceEvents` + `bindCommands` in `attach()`.
4. Call `unbindCommands` + `unbindSurfaceEvents` in `detach()`.
5. For iframe engines: `ctx.setSurface(surface)` in `attach()`, `ctx.resetSurface()` in `detach()`.
