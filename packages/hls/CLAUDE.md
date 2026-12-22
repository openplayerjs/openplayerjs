# @openplayerjs/hls — AI context

## Role
HLS streaming engine. Wraps `hls.js` and registers as a `media-engine` plugin with `priority = 50` (overrides `DefaultMediaEngine`'s `priority = 0` for `.m3u8` sources).

## Key files
- `src/hls.ts` — `HlsMediaEngine`

## Build output
`hls.js` is a **peerDependency** (`^1.7.0`) and stays **external** in the ESM build (`dist/index.js`); consumers bring their own copy. Only the UMD build (`dist/openplayer-hls.js`) inlines it, with `openplayer-hls.js.LICENSE.txt` (Apache-2.0 notice) generated next to it. Never drop `'hls.js'` from the ESM `external` list in `rollup.config.cjs`: the build still succeeds, but the ESM file grows to ~1.5 MB and consumers ship hls.js twice. `scripts/__tests__/esm-externals.test.cjs` catches it.

## Event ownership (CRITICAL)
HLS emits **no custom player events** — it drives the player purely through standard core events (`loadedmetadata`, `durationchange` (bridged), `texttrack:listchange`) and forwards the raw hls.js events. It therefore contributes nothing to core's `PlayerEventPayloadMap` (no `src/events.ts` augmentation). If you ever need a genuine HLS-specific player event, create `src/events.ts` with a `declare module '@openplayerjs/core'` augmentation, side-effect-import it from `index.ts`, and emit it from `hls.ts` — never add the key to core directly. See `packages/ads/src/events.ts` for the pattern.

> Three HLS events were removed (Jun 2026) because nothing consumed them: `media:duration` and `playback:metadataready` (zero listeners; duration flows via the native `durationchange` → `core.duration`), and `playback:error` (error handling/recovery is internal to the engine). Don't reintroduce them without a real consumer.

### Timed metadata (ID3) — native, no custom event
ID3 timed metadata is surfaced through the **standard HTML5 `TextTrack` API**, not a custom event. The engine sets `enableID3MetadataCues: true` (+ `renderTextTracksNatively: true`), so hls.js attaches a `kind: 'metadata'` TextTrack to the `<video>` and adds each ID3 frame as a `DataCue`. Consumers set `track.mode = 'hidden'` and listen to the DOM `cuechange` event (`cue.value` = parsed frame, `cue.data` = raw ArrayBuffer) — the same path `SsaiAdStrategy` uses for SCTE-35. These config flags are the contract that makes this work; keep them (locked by `engines.test.ts`). This is why the `playback:metadataready` event was unnecessary.

## Critical rules
- **`MANIFEST_PARSED`** emits `'loadedmetadata'` on the EventBus. This resolves `Core.whenReady()` fast, before the DOM `loadedmetadata` fires. Do not remove this.
- **`LEVEL_LOADED`** keeps `core.isLive` in sync once per level load. **`LEVEL_UPDATED`** also updates `core.isLive` and processes SCTE-35 dateRanges (it fires on every live playlist refresh, so keep its work minimal). Duration is not emitted — it reaches `core.duration` via the native `durationchange` event.
- **`autoStartLoad`** is `ctx.media.autoplay || ctx.media.preload !== 'none'`. When false (preload=none), load is deferred; `cmd:startLoad` triggers `adapter.startLoad()` via `maybeStartLoad()`.
- **Error recovery** (fatal errors only): `MEDIA_ERROR` → `adapter.recoverMediaError()` (throttled to 3 s), then `swapAudioCodec()` + recover, then report. `NETWORK_ERROR` → report, keeping the adapter. Other fatal errors → `adapter.destroy()` and report. "Report" emits core `error` (`reportFailure`), deferred a microtask and dropped if the source was detached; without it the player spins forever and source fallback never runs. Recovery timers reset in `detach()`.
- **`enableInterstitialPlayback: false`** by default; engine config turns it on (`attachMedia()` for ad creatives forces it off, after the `hlsConfig` spread). When on, hls.js plays HLS Interstitials in the content `<video>` and owns X-ASSET-LIST loading, resume offsets, `X-RESTRICT` and the fallback to content when an asset fails.
- **`onInterstitial`** is a nullable callback (like `onCue`) that `AdsPlugin` sets. `bindInterstitials()` (called in `attach()`) maps `INTERSTITIAL_STARTED` / `ASSET_STARTED` / `ASSET_ENDED` / `ASSET_ERROR` / `ENDED` to `HlsInterstitialSignal` (exported). It binds nothing when `Events.INTERSTITIAL_STARTED` is missing (older hls.js, minimal mocks). hls.js forces `fatal: false` on every `INTERSTITIAL_ASSET_ERROR` and marks the asset it gives up on (`asset.error`) right after triggering the event. So `asset:error` is sent a microtask later, or before the next interstitial signal if that comes first (hls.js may end the break in the same task), only when `asset.error` is set and the source is still attached (`session`). A failed `X-ASSET-LIST` arrives on the primary `ERROR` event and is sent as `asset:error` with `index` -1; hls.js may have ended the break by then, so `INTERSTITIAL_ENDED` reports it first when `event.error` is set and there are no assets (unless an asset error was sent: hls.js empties the list of a break it gives up on). A failed playing asset gets no `ASSET_ENDED`; consumers must close it on `asset:error`, on the next `asset:start` or on `end`. `asset:start` carries a `progress()` that reads the asset player live (`currentTime`, `duration`, `startOffset + currentTime`, interstitial `duration`). Interstitial asset errors are non-fatal on the primary `ERROR` event, so the recovery code above never sees them.
- **Interstitials and the player's state** (locked by `hls.interstitials.test.ts` and `e2e/ads-interstitials.spec.ts`): unless appended in place, an asset replaces the content in the `<video>`.
  - `createMediaSurfaceShim()` keeps the ad's clock events and `ended` off the EventBus. Never stop the ad's DOM `ended`: hls.js advances on it.
  - `interstitialAppendInPlace` defaults to `false`: hls.js 1.7.5 freezes on live streams when it appends an ad and the resume point is not at a segment boundary (bare hls.js does too). Before turning it on, test a sliding live playlist without `X-RESUME-OFFSET`.
  - `seekImpl()` hands a seek during an ad to `interstitialsManager.primary`, which ends the ad or refuses (`X-RESTRICT="SKIP"`). A refused seek puts `core.currentTime` back.
  - An interstitial at the live edge can be the last schedule item. It must not end the content while `core.isLive`.
  - Post-roll: the browser may end the content just before hls.js starts it. `holdEnd` holds that `ended`, the post-roll is played (hls.js would leave it paused), and `endContent()` dispatches `ended` once the content is back. hls.js re-attaches it without playing, so the browser never would.
  - Replay after a post-roll: hls.js still counts the post-roll as playing, loads nothing and ignores the element's position (`readyState` 0, so no `seeking` fires either). `leaveEndOnPlay()` hands it the position on the next `play`. With `CUE="ONCE"` hls.js never re-attaches the content, so `endContent()` does.
  - `realignSchedule()` works around hls.js 1.7 replaying the previous interstitial after a failed asset list. It does nothing once hls.js keeps its own item current. Re-check it when upgrading hls.js.
  - With `preload="none"`, `startLoad()` needs the explicit `startPosition`, or hls.js starts its schedule past every interstitial.
- **Frozen clock (WebKit)**: with `play()` before any data (`preload="none"`), hls.js seeks over the gap at the start of the stream, and WebKit can then fire `playing` without starting its clock. Seen in Safari 27 and `WKWebView` when several players start at once; bare hls.js does it too. `watchFrozenClock()` seeks to the same position until the clock moves (`play()` alone does not always help).
- **AirPlay**: hls.js sets `disableRemotePlayback` under `ManagedMediaSource`. `addAirPlaySource` (on `MEDIA_ATTACHED`) adds a native HLS `<source>` and re-enables it, unless the page had disabled it. hls.js replaces source children on each attach, so it must run every time.
- **`onCue`** is a nullable callback set by `AdsPlugin` in hybrid mode. When set, `LEVEL_UPDATED` (`emitScteCues`) fires it for each new `EXT-X-DATERANGE` with `SCTE35-OUT` and each segment whose `tagList` holds `EXT-X-CUE-OUT` (id `cue-out-<sn>`, payload from `EXT-OATCLS-SCTE35`, duration from the tag). Every cue carries `startTime`, its position on the media timeline (`range.startTime` / `frag.start`): cues arrive ahead of the playhead, and the ads plugin waits for it.
- **`onPause`**: if `autoStartLoad` is false, call `adapter.stopLoad()` + reset `startedLoad`. This prevents buffering when the user pauses in preload=none mode.
- **`attachMedia(video, src)`** is a secondary API for attaching a separate hls.js instance to an ad creative video element. The caller owns the returned dispose function.

## SCTE-35 cue IDs
Track seen cue IDs in `this.seenCueIds` (a `Set<string>`) to prevent duplicate `onCue` callbacks for the same dateRange across multiple `LEVEL_UPDATED` events. Clear in `detach()`.

## hls.js event forwarding
All hls.js events are forwarded to the shared EventBus via a generic loop (`for ... of Object.values(HlsClass.Events)`). Specific handlers for lifecycle events are registered separately via `onAdapterEvent`.
