# @openplayerjs/ads — AI context

## Role

Ad delivery plugin supporting CSAI (client-side), SSAI (server-side), and Hybrid (CSAI + SCTE-35) modes. Thin dispatcher — `AdsPlugin` delegates all delivery-specific logic to a `AdSessionStrategy`.

## Key files

- `src/ads.ts` — `AdsPlugin` (thin dispatcher, public API, `@internal` delegates for tests)
- `src/strategies/csai.ts` — `CsaiAdStrategy`: VAST/VMAP fetch, ad `<video>` rendering, scheduling
- `src/strategies/ssai.ts` — `SsaiAdStrategy`: SCTE-35 TextTrack cue detection, quartile tracking
- `src/strategies/ssai-tracking.ts` — `SsaiBeaconTracker`: opt-in client-side beacons (`ssai.tracking`)
- `src/strategies/hybrid.ts` — `HybridAdStrategy`: extends CSAI, SCTE bridging handled by AdsPlugin
- `src/schedule.ts` — `AdScheduler`: break schedule, midroll detection, waterfall/playlist logic
- `src/ad-dom.ts` — `AdDomManager`: ad overlay DOM, skip button, non-linear, companions
- `src/types.ts` — all public types + `PluginBus<E>`
- `src/vast-parser.ts` — VAST XML parsing utilities (pure functions)
- `src/interstitial-bridge.ts` — `InterstitialBridge`: reports HLS Interstitials played by hls.js as ad breaks
- `src/events.ts` — declaration-merging augmentation that adds all `ads:*` event payloads to core's `PlayerEventPayloadMap`. Side-effect-imported from `index.ts`. Keep in sync with the `AdsEvent` union in `types.ts`.

## Build output

`@dailymotion/vast-client` and `@dailymotion/vmap` are runtime `dependencies` (exact pins) and stay **external** in the ESM build (`dist/index.js`) so consumers dedupe and can patch them. The UMD build inlines them (plus `@xmldom/xmldom`, reached via vast-client) and ships `openplayer-ads.js.LICENSE.txt`. Example pages' import maps point at the packages' browser ESM files (`dist/vast-client.min.js`, `dist/vmap-js.js`), which import nothing further.

## Critical rules

### Ad tag hooks and ad-blocker fallback

`ad-tag.ts` rewrites VAST tag URLs; it is only awaited when a hook is configured. Only the request stage may trigger `adBlockerFallback`, and vast-client re-wraps fetch's `TypeError` in a plain `Error`, so detection matches each browser's message. A network failure is only a block once `isBlockedRequest()` agrees: offline is not, and a `no-cors` probe that gets an answer means the server lacks CORS headers. The probe is awaited only on that failure path. In a waterfall it waits for the last source; in a mid-roll group, `custom` drops the rest of the group (`startBreakGroup`). `custom` must clear `startingBreak` before starting the house break; `ssai` must finish the break before emitting, because `AdsPlugin` destroys the strategy synchronously. A blocked VMAP request goes through `onVmapError` (awaited inside `loadVmapAndMerge`, so the preroll sees the fallback schedule).

### Timeouts

`adRequestTimeout` races the whole `vastClient.get()` (wrapper chain included) and the VMAP fetch through `withTimeout()`, not vast-client's own `timeout` option: that one throws an uncaught error from inside its timer. The race adds one microtask on the URL path (waterfall tests flush accordingly). A timed-out tag is not fetched again for the raw-XML fallback. The ad tag hooks get the same limit of their own, or a promise that never settles would hold the content for good. `mediaLoadTimeout` fires VAST 402 unless the ad video reaches `loadeddata`/`playing`; autoplay being refused is not a load failure, so such an ad waits for the viewer.

On a timeout, `VastRequest.timedOut()` sends 301 to every wrapper of a chain that has not answered, and empties their `errorURLTemplates`: vast-client would report them again when the request fails in the end.

### One vast-client per request

vast-client keeps the state of a request in the client, so `playBreakFromVast` creates one for each, and `VastRequest` listens to its parser. The response text comes from there: the raw-XML fallbacks must not request a tag a second time (it is counted by the ad server). They still do when the request itself failed.

vast-client sends its `fetchOptions` with wrappers too. `VastRequest.withHeaders()` hands it the headers of `requestInterceptor` in an object that is emptied once the tag has answered: a token must not reach the ad servers of others.

`applyRequestMacros()` replaces the macros of VAST in every ad request (tag, wrapper, VMAP); vast-client only does so in tracking URLs. What depends on the player comes from `requestMacros()`; names VAST has and the player has no value for become `-1`, and anything else in brackets stays as written.

### Which pre-rolls come too late

A pre-roll plays before content that starts further in (a stored position). It is left out only when the content of this source has played (`contentPlayed`) and is past its start.

### Impression timing

The linear VAST impression and `ads:impression` fire on the ad video's first `playing` (IAB/MRC: the first frame), inside `bindTrackerAndTelemetry`, not when the ad is mounted. An ad that errors, times out or never autoplays is not an impression. `loaded` is sent before it.

A non-linear image is an impression once it has loaded (`reportNonLinearShown`). One that fails is 502 and is removed.

`watchViewability()` starts at the impression and reports `<ViewableImpression>` once. It runs only for ads that have the element. SIMID overlays are not measured (`ViewUndetermined`).

### Media file choice

`pickBestMediaFile(files, preferredTypes, env)`: `env.canPlay` (from `mediaFileEnv()`: `canPlayType`, or the HLS engine for `mpegurl`) drops types the browser can't play, so they lead to 403 rather than 405; `env.targetWidth` (player width × devicePixelRatio) picks the narrowest rendition at least that wide. Without `env` it keeps the old order (preferred type, then bitrate).

### resumeContent default

Opt-out: unset means `true`. The default is set during config normalization in `src/strategies/csai.ts` (`merged.resumeContent ?? true`); changing it to `false` means content never resumes after ads. This is tested in `ads.test.ts`.

### cmd:play is synchronous

`cmd:play` is emitted synchronously by `Core.play()` before any `await`. The preroll interceptor must not `await` anything before acquiring the playback lease or pausing content, or it will miss the user-gesture window.

The engine's own `cmd:play` handler can run after the interceptor and start the content anyway, and a viewer can press play again while the pre-roll loads. `contentHeld` keeps the content paused on every `cmd:play` and native `play` until the break resumes it, and must be cleared before that `cmd:play` is emitted: `startingBreak` is still true then. It stays set between waterfall sources, and from a linear ad to the next break of its group. A mid-roll does not hold the content while it loads. A break that is refused the playback lease never reaches `finish()`, so it clears `contentHeld` itself, unless another waterfall source or ad of its group is next.

An ad's `play()` can be pending for a while (WebKit), and a pause then rejects it with `AbortError`. `startAdPlayback()` must not take that for refused autoplay, or it restarts the ad muted.

### VMAP deferral (preload="none")

When `preload="none"`, the VMAP fetch starts **synchronously** at the top of the `cmd:play` handler (not in `rebuildSchedule()`). This ensures `vmapPending = true` is set before the eager-pause check runs.

With `interceptPlayForPreroll: false` there is no such handler, so `bindDeferredVmap()` starts the fetch: mid-rolls and post-rolls need the schedule too. A `source:set` with an empty source also defers it (`scheduler.rebuild(true)`).

### source:set handler

Must call `clearSession()` AND reset: `active=false`, `contentMedia=undefined`, overlay hidden, lease released, overlayManager deactivated, `vmapLoadPromise=null`, `vmapPending=false`, `pendingVmapSrc=undefined`. Missing any of these causes stuck `active=true` state after source switches.

### Work that outlives its ad or source

- `source:set` and `destroy()` call `abandonWork()`: it bumps `sourceGeneration` and settles the playing ad's promise. After every `await` on the break path, compare the generation (`assertCurrent()` in `playBreakFromVast`) and stop without calling `finish()`, which would act on the new source. `AdScheduler`, `ScteBridge` and `SsaiBeaconTracker` keep their own `generation` for the same reason.
- `clearSession()` bumps `sessionGeneration`. A delayed cleanup (`dismissNonLinear`) must check it, or it tears down the ad that replaced its own.
- After an ad's media ended or was skipped (`adVideo !== v`), its listeners report nothing: a skip seeks and pauses the media, and those events arrive while a SIMID creative is unloaded.

### Resuming the content

Whether content resumes is decided by `resumeAfter` alone (`resumeContent`; not after a post-roll, except as under "The end of the content"). `userPlayIntent` only counts in `finishUnplayed()`, when no ad played. A non-linear ad emits `cmd:play` only if ads held the content (`contentHeld`), never after a post-roll: otherwise it would start content the viewer paused. An expanded SIMID one resumes the content on collapse only if it was playing before.

### Pausing while an ad loads

As with a `<video>` that loads (HTML's `play()` and `pause()`), the last of the two before the ad has loaded decides whether it starts. `pausedWhileLoading` holds that, through waterfall sources, the ads of a group, successive pre-rolls and the wait for a VMAP; playing takes it back. The ad is then mounted paused (no `play()`, no impression, no `mediaLoadTimeout` until it is played), and content that no ad preceded stays paused.

- The strategy sends its own `cmd:play`/`cmd:pause` through `command()`, never `events.emit()`, or they are taken for the viewer's.
- While content is held, its `paused` says nothing about the viewer: `setPlaybackHold()` (core) tells the UI whether it is to play.
- The `play` and `pause` events of a `<video>` arrive late. A `play` is stale when the media is paused by then, and a `pause` when it was paused before the request (`pausedBefore`); neither may undo what the viewer did since.
- `pause()` does not toggle; only the button, keys and clicks do.

Locked by `ads.pauseWhileLoading.test.ts` and `e2e/pause-while-loading.spec.ts`.

### The end of the content

`ended` on the shared bus means the content ended. An ad never emits it; one skipped or failed after its first frame emits `pause` (`reportAdStopped()`). `cmd:play` on ended media starts it over, so:

- `finish()` does not play content that has ended. It restores the `ended` state with a transition, not a second event, and before it deactivates the overlay: the play button shows Replay from that state.
- Content that ends while a scheduled break loads or plays sets `endedDuringBreak`; `startBreak()` then plays the post-rolls (`playPostrollsLeft()`), except between the breaks of a group and for a nested house break.
- A post-roll resumes the content in one case: the viewer started it over while the post-roll loaded (`media.paused` is false by then).

Locked by `ads.review.regressions.test.ts` and `e2e/ads-scenarios.spec.ts`.

### Returning to the tab

Browsers pause media in a hidden page, so an ad is played again on `visibilitychange`, unless it was paused on purpose (`pausedOnPurpose`: `cmd:pause`, or the native controls while the page was visible).

### One non-linear per creative

The `<NonLinear>` elements of one creative are alternatives (VAST 3.0): `pickNonLinearItems()` shows the first the player can display. An ad with none to show has not played.

### eventSink

CSAI reports through `reportToSink()`, called by `PluginBus` for every event the strategy emits and before its listeners (one may start another ad), so interstitial events on the shared bus are not reported twice. `complete` needs a break with no skipped or failed ad. `ScteBridge` errors go through `reportCueError()`, never straight to `ctx.events`, or the sink misses them. It does not use `sinkBreak`: an `ads:error` listener may start an ad, which changes it.

### playedBreaks deduplication

`playedBreaks.add(id)` is called after `startBreak()` regardless of success. This prevents infinite retry on VAST error. `startBreak()` resolves to whether an ad played.

Go through `scheduler.markPlayed()`/`isSpent()`, never `playedBreaks` directly: a `once: false` break is held in `playedThisPass` until the playhead is before its cue point again, or the ended content is replayed (`contentPlays()`: the play button rewinds before it plays, so `media.ended` is already false; locked by `e2e/ads-break-repeat.spec.ts`). Otherwise it is due again as soon as it ends. Never give the scheduler the `<video>` clock while `contentClockSuspended()`: it is an interstitial's. `startBreakGroup` drops spent and duplicate breaks first, because only its last break resumes the content.

### `playBreakFromVast` microtask timing

Waterfall mode walks sources on microtask timing, and tests flush a fixed number of microtasks. The method is split into helpers, but every `await` sits where the original inline code had it: the non-linear fallbacks are **synchronous** helpers that return the playback promise (or `null`) for the caller to await, `startPodItem` likewise returns the ad-end promise for the loop to await, and `RawVastDoc.load()` awaits the fetch (raced against `adRequestTimeout`) directly. Don't turn those helpers `async` or add awaits around them: each extra hop delays every later event by a microtask.

### VMAP inline VAST

`<VASTAdData>` holds the VAST document either as child elements or as CDATA. `@dailymotion/vmap` only returns the element form, and `parseVmapFallback` runs whenever it yields fewer breaks than the XML holds, so the fallback must handle both: serialize the element child, else take the text. Locked by `ads.vmapInlineVast.test.ts`.

### VMAP schedule

- `loadVmapAndMerge()` finishes before it returns for an inline document: assign `resolvedBreaks` before calling it, never after.
- `breakType` may list several types, preferred first (VMAP 1.0): `sourceTypeForBreakType()` picks the first playable one.
- A break whose `breakType` lists `nonlinear` without `linear` plays no linear ad (201, `nonLinearOnly` in `VmapRules`). `NONLINEAR` sources of the config still fall back to linear.
- An offset of zero (`00:00:00`, `0%`) is a pre-roll. As a mid-roll it would start after the content's first frames.
- The `error` tracker is sent for each error of a break, when it happens, also when other ads of the break play. `[ERROR_CODE]` is what the ad's own VAST `<Error>` got (403 and 503 have no `ads:error`), or VMAP's own when the response could not be had. A new `reason` of `ads:error` needs its code in `BREAK_ERROR_CODES` (`csai.ts`).
- What a VMAP asks of a break besides its ads (`TrackingEvents`, `repeatAfter`, `allowMultipleAds`, `followRedirects`) is kept beside the break in `vmapRules`, not in `AdsBreakConfig`, which is public. A break object that is copied loses it.
- `breakEnd` of a non-linear break waits for `nonLinearGone`: its ad is up long after `startBreak()` is done. `ads:break:end` does not wait.
- A break without an ad source is in `emptyBreaks`: it sends `breakStart` and `breakEnd` when the content gets there, and emits no `ads:*` event. So is one the player cannot show (`display`: 1003, `CustomAdData`: 1005), with `error` between the two.
- `repeatAfter` adds the next repeat when the break plays (`scheduleRepeat()`), after the playhead: a seek ahead must not make it catch up on all of them.
- `#n` offsets (ad positions) are skipped. Other unrecognised offsets become pre-rolls.
- A `VMAP` source inside a break is skipped with a warning; VMAP only works in the top-level `sources`.

### Overlapping requests

`active` is only set once an ad is on screen, so `playAds()`, an SCTE-35 cue and a scheduled break can load at the same time. `assertCurrent()` in `playBreakFromVast` also throws when another ad took the player meanwhile, and the catch then only reports the error: never pause, clear or `finish()` there. Set `started` with any new way of putting an ad on screen, or its own failure is taken for another ad's.

### What counts as played

A break whose ads all failed before their first frame (`adFailed`) ends through `finishUnplayed()` and returns `false`: the waterfall goes on, `ScteBridge` does not skip content, and `ads:allAdsCompleted` is not emitted. A failed break of a group other than the last leaves the content held.

### Screen reader announcements

One `role="status"` element (`announcer`) serves linear and non-linear ads. It sits beside the overlay, not in it: the overlay is emptied and hidden when an ad ends, which would silence `labels.adEnded`. Every way an ad ends must update it, or it goes on saying there is one.

### waterfall mode

`adSourcesMode = 'waterfall'` — `startBreak()` iterates `break.sources[]`, stops on first success. Intermediate failures use `suppressResumeOnError: true` so content doesn't resume between attempts.

### VAST `<Error>` codes the player owns

vast-client fires 303 (no ads) and parsing/wrapper errors itself. The player fires 405 when the ad `<video>` errors, 402 when it does not load within `mediaLoadTimeout`, 403 (`collectUnplayableLinearAds`, on a throwaway tracker per ad) when an ad's linear media files are all unplayable, 301 for a wrapper that timed out, 502 for a non-linear image that does not load, and 503 when a break has only non-linear ads that the player cannot display. `verificationNotExecuted` gets reason 2 when the page has no OMID service. `pickBestMediaFile` drops VPAID, JavaScript and Flash files, which a `<video>` cannot play. Both are locked by `e2e/ads-vast-tracking.spec.ts`.

### VASTTracker API (vast-client 6.x)

An ad of a pod that fails before its first frame, or has no supported media (403), is replaced in its place by a stand-alone ad of the same response, if there is one (`nextStandAloneAd()`). vast-client leaves those out of the response and resolves them one at a time; `parseVAST()` only does so with `resolveAll: false`.

A response without a pod whose first ad gives none goes on to its next stand-alone ad. vast-client drops failed ads, except those of a pod (`keepFailedAdPod`, marked `hasFailed`): a stand-alone ad stands in unless `fallbackOnNoAd` is `false`. `refuseAds()` takes them out, along with ads of a blocked category (205). After it refused any, the raw-XML fallback must not run: it would play them, or a stand-alone ad, without trackers.

vast-client puts the companions of wrappers before the ad's own, outermost first: `companionCreativeOf()` takes the ad's, then the closest wrapper's.

The player mutes an ad itself when the browser only lets it start that way (`muteForPolicy()`). That is no `mute`: nobody muted the ad. `userInteracted` does not tell, since a browser can refuse sound after a click too.

Icons are requested when they are first due, and moved sideways past others that show at the same place.

Tracker calls use optional chaining, so a misspelled or non-existent method is a silent no-op and the pixel never fires. Use only the real API: `load()`, `trackImpression()`, `setDuration()`/`setProgress()` (these fire `start` and the quartiles), `complete()`, `click()` (ClickTracking from the InLine and every Wrapper), `skip()`, `track('pause'|'resume'|'mute'|'unmute'|'playerExpand'|'playerCollapse')`, `setFullscreen()`, `setExpand()`, `close()` (fires `close` for a non-linear creative, `closeLinear` for a linear one), `error({ ERRORCODE })` (never the deprecated `errorWithCode()`), `trackURLs()`. There is no `trackClick`/`trackComplete`/`trackSkip`/`trackMute`/etc. The active tracker belongs to the linear creative, so companion/non-linear clicks pass their own `*ClickTrackingURLTemplates` to `trackURLs()`, and a companion's `creativeView` passes `companion.trackingEvents.creativeView` (a non-linear ad's `creativeView` comes from its own tracker's `trackImpression()`). `__tests__/mocks/vast-client.ts` must mirror the real surface; never add methods the library doesn't have.

### PluginBus

`PluginBus<E>` is defined in `src/types.ts` (not imported from core — they serve different purposes). `csai.ts` uses it for the `bus: PluginBus<AdsEvent>` property that emits ad lifecycle events.

### Single-channel event model

All ad events (`ads:X`) are emitted on the **shared EventBus** (`ctx.events`) regardless of delivery mode. `PluginBus` in `CsaiAdStrategy` wraps `ctx.events` — it is NOT a separate bus.

- External consumers use `core.on('ads:X', cb)` for any delivery mode.
- `adsPlugin.bus.on('ads:X', cb)` is equivalent (same underlying EventBus); it exists for backward compatibility.
- All 21 `AdsEvent` entries are typed via **declaration merging** in `src/events.ts` (NOT in core). Core stays agnostic of ad events; `src/events.ts` augments core's `PlayerEventPayloadMap` interface and is side-effect-imported from `index.ts`. Never add `ads:*` keys to core directly.

**Payload conventions:**

- Events with a `break` property carry `{ id: string; kind: string }` as the break descriptor.
- `ads:quartile` uses `{ breakId: string; quartile: 0|25|50|75|100 }` (no `break` property) — consistent across CSAI and SSAI; `0` (first frame) is CSAI only.
- SSAI break events use `kind: 'ssai'`; HLS Interstitials use `kind: 'interstitial'`; CSAI uses `'preroll'|'midroll'|'postroll'|'auto'|'manual'`.
- No dot-notation `ads.*` events exist on the shared EventBus.

## Test patterns

- Ads mocks in `__tests__/mocks/vmap.ts` and `vast-client.ts` — shared instances via `moduleNameMapper`
- VAST XML fixtures in `__tests__/fixtures/ads/*.xml`
- Never import `@dailymotion/vast-client` or `@dailymotion/vmap` directly in tests; always use the mock path

## SSAI notes

`SsaiAdStrategy` binds to `media.textTracks` and listens for `cuechange` on metadata tracks. Detection paths in `processCue()`:

1. `DataCue` (ID3 ArrayBuffer via `enableID3MetadataCues`)
2. `VTTCue` with `cue.value = { key: 'SCTE35-OUT'|'SCTE35-IN'|'SCTE35-CMD', data }` (hls.js EXT-X-DATERANGE via `enableDateRangeMetadataCues`)
3. Legacy direct-property path (`cue.scte35Out`/`In`/`Cmd`, `cue.attr['SCTE35-*']`) for older hls.js builds
4. Raw `cue.value` (dash.js / shaka style)

- `decodeSplice` follows ANSI/SCTE 35 §9 byte for byte. Its tests build sections with `__tests__/mocks/scte35.ts` and check the standard's own §14 samples: an earlier decoder and its tests shared a made-up layout, so every real OUT decoded as an IN. Never write section bytes by hand in a test. `0x…` strings are hex (DATERANGE attributes), anything else base64.
- A DATERANGE `SCTE35-OUT` opens a break whatever command it carries (time_signals are common there), unless it decodes to a splice_insert that isn't an OUT.
- Breaks are matched by event id first (splice_event_id / segmentation_event_id), then cue id (`-in` suffix), then segmentation type (end = start + 1). Cancelled event ids are remembered so a later OUT for them is ignored.
- Provider/distributor advertisement segments (0x30–0x33) inside an open break are its ads (`ads:ad:start`/`ads:impression`/`ads:ad:end`); a splice_insert break, or a 0x30 break on its own, is one ad.
- `cuechange` lists every active cue again, so an ad segment is an ad once: `adSegments` (cue id + event id) and the break's `adEvents`.
- Finished break ids are remembered: re-entering a cue (seek back, cue re-activation) is not a new impression. `seeked` outside a break ends it as `skip`; inside, the quartiles jumped over are marked fired without being reported. Progress is ignored between `seeking` and `seeked`: browsers fire `timeupdate` at the target first, which would report skipped quartiles or complete a break the viewer seeked past. A new source drops a seek in progress without a `seeked`, so `source:set` clears that flag.
- An IN cue usually comes before the `timeupdate` at the end of the break, so `returnFrom()` reports the quartiles reached before ending it: 100 only within `COMPLETE_SLACK_S` of the announced end (not on an early return), and none during a seek.
- `source:set` ends open breaks (`skip`, reason `source`) and forgets finished/cancelled ids.
- The overlay (`ads-ssai`, `canSeek: false`, countdown) is what disables the seek bar; it is removed when the last break ends and on `destroy()`.

### Client-side beacons (`ssai.tracking`)

`SsaiBeaconTracker` is created only when `ssai.tracking` is set, so default SSAI makes no requests. It runs on the tracking metadata's own timeline, independent of the cues, and emits no events. Rules (locked by `ads.ssai.tracking.test.ts`):

- Playback is first seen after the playhead moved (Chromium: up to 0.25 s), so `START_SLACK_S` before that point counts as played. Test with a first `timeupdate` above 0. Seeks made before playback only move that point: metadata arriving then fires nothing (`started`).
- A point fires when continuous playback crosses it: from where playback began (load or last `seeked`) up to `currentTime`, so metadata that lands after the crossing (live) still fires.
- `timeupdate` between `seeking` and `seeked` is ignored: browsers fire one at the target before `seeked`, which would fire everything jumped over.
- On `seeked`, points jumped over forward, and the rest of an ad or avail the playhead left (outside `[start - 0.5 s, end)`), are marked done for good.
- Done keys (`availId/adId-or-index/event/i`) survive `refreshInterval` re-fetches; `source:set` clears them and a stale response is dropped by generation.
- Network JSON is validated at the boundary (`toPoints`): non-finite times and non-array `beaconUrls` are dropped. No VAST macro substitution.

## Hybrid notes

`ScteBridge` (`src/scte-bridge.ts`) owns `engine.onCue` for `AdsPlugin`. Engines announce cues when the playlist lists them, so a cue with `startTime` waits for the playhead (checked on content `timeupdate`/`seeked`), one the playhead is past by more than its `plannedDuration` is dropped, and cues due during an ad wait for it. On VOD the playhead is at a cue at 0 as soon as the playlist loads, so no cue with a `startTime` starts before playback was requested (`mayStart()`: a play not taken back by a pause, or content that has played; `autoPlayOnReady` does not wait), nor before a pre-roll that is still due (`awaitsPreroll()`). Locked by `ads.scte.playIntent.test.ts`. The break is played through `playBreakFromVast` as `{ kind: 'midroll', id: cue.id }` (not `playAds`, whose `manual` break kind analytics can't use). After an ad that played, the content seeks to `startTime + plannedDuration`, clamped to the seekable end. The HLS engine supplies `startTime` and also reports `EXT-X-CUE-OUT` from segment `tagList`s (see `packages/hls/CLAUDE.md`).

## HLS Interstitials notes

`InterstitialBridge` (`src/interstitial-bridge.ts`) owns the HLS engine's `onInterstitial` (chaining any earlier callback and restoring it on `destroy()`). It runs in **every** delivery mode, outside the strategy, so the ad-blocker strategy swap leaves it alone. `AdsPlugin.setup()` finds the engine with `ctx.core.getPlugin('hls-engine')`. Plugins listed after the ads plugin are registered later in the same task, so a miss is retried once in a microtask (before `Core`'s queued `maybeAutoLoad`). Don't make that lookup lazy on `source:set` or later: hls.js can start an interstitial (a preroll) as soon as it attaches.

- hls.js plays the ad media in the content `<video>`. There is no lease, no ad `<video>`, no VAST and no beacons. Never re-implement scheduling, X-ASSET-LIST, `X-RESTRICT` or fallback here; it is hls.js's job.
- Break = interstitial (date range `ID`, `kind: 'interstitial'`, `at` = `startTime`); ad = asset (`index`). A `start` for a different id ends the open break as `skip`; `source:set` ends it as `skip` (reason `source`). Only `end` completes it (`ads:allAdsCompleted`, sink `complete`), and only if an ad had its impression; otherwise the sink gets `skip` (reason `error`). `end` with `skipped` (the viewer sought out of it) is a `skip` too.
- Impression on the first `timeupdate`/`playing` where the asset's `progress().currentTime > 0` (first frame), never on `asset:start`. Quartiles 25/50/75 from asset progress. 100 (and any missed ones) only when `asset:end` reports the position within `COMPLETE_SLACK_S` of the duration and the ad had an impression.
- `asset:error` → `ads:error` (`reason: 'interstitial'`, `owner: 'interstitial'`) and ends that ad without completing it. `index` -1 is a failed `X-ASSET-LIST`: reported even when no break is open, and it closes the break if one is waiting for the list, because hls.js does not always end that one.
- While a break is open (`isPlaying()`), the `<video>`'s clock and `ended` may be the ad's. `CsaiAdStrategy` listens to the element directly, so its post-roll check goes through `contentSuspended()`, its scheduler and pre-roll checks through `contentClockSuspended()`, and `ScteBridge` through `isBusy`. Gate any new direct listener the same way. hls.js ends the break _before_ it gives the `<video>` back: the content is attached at 0, fires `play` there, and is then seeked to its position. `hasOwnClock()` covers that gap (locked by `e2e/ads-interstitials.spec.ts`).
- Overlay `ads-interstitial` (`canSeek: false`, countdown over the whole interstitial from `breakTime`/`breakDuration`), removed on break end and `destroy()`.
- `e2e/ads-interstitials.spec.ts` plays `e2e/fixtures/interstitials/primary.m3u8` (generated with ffmpeg, MPEG-TS segments named `.m2ts` so lint-staged leaves them alone: 12 s of content, two interstitials, one by `X-ASSET-URI` with `X-RESTRICT`, one by `X-ASSET-LIST` with two assets) through the real hls.js. `at` carries the MPEG-TS start offset (~0.02 s), so compare it with `toBeCloseTo`. Its ad URLs are root-relative, because hls.js resolves a relative `X-ASSET-URI` against the page, not the playlist (the HLS spec wants absolute ones). `examples/hls-interstitials.html` plays the same playlist from another folder.

## SIMID and OMID

Check behaviour against the IAB sources, not against existing fakes: the SIMID spec (`InteractiveAdvertisingBureau/SIMID`, `index.bs`) and `Open-Measurement-JSClients`. A hand-written fake once mirrored the wrong SDK shape and hid that OMID did nothing.

- The OMID client is `OmidSessionClient.default` (or a version key), never flat. `MediaEvents` carries playback events; `AdEvents` carries `loaded`/`impression`. Events sent before `sessionStart` throw, so `OmidSession` queues them.
- Access mode is the 4th argument of `VerificationScriptResource` (SDK default: full). Never inject verification scripts into the page. The player defaults to `limited`; `full` is passed only when the integrator sets `omid.accessMode: 'full'`. Never make it a default.
- One `OmidSession` per ad, on the ad video (not content), torn down with that ad's session. A non-linear ad gets one of `creativeType: 'display'` on its element (`setSlotElement`, no `MediaEvents`), ended by `watchOverlay()` when the ad goes away.
- `SimidRpcChannel` accepts messages only from the creative iframe's `contentWindow`. Keep it that way: any frame can `postMessage` the page.
- Creative requests get `resolve`/`reject`. An ad with an initialized creative waits up to `SIMID_UNLOAD_TIMEOUT_MS` for the reply to `adStopped`/`adSkipped` before unloading.
- An iframe URL from an ad tag goes through `frameUrl()` (http/https only): the SIMID sandbox needs `allow-same-origin`, so a `javascript:` URL would run as the page.
- Raw-XML fallbacks must be scoped with `findAdElement()`; a pod document holds several ads.
- A `pause` with `video.ended` true is the end of the ad, not a pause.
- A `pause` before the ad's first frame is not reported: the next `playing` is the ad start, so no `resume` would follow.
- A creative `fatalError` also ends the ad's media. `requestNavigation` is rejected (the creative opens its own page, `navigationSupport: 'adHandles'`).
- Linear ads advertise `variableDurationAllowed: true`, which commits the player to honour `requestPause`/`requestPlay`/`requestStop` and `requestChangeAdDuration` (spec: with `false`, compliant creatives send none of them). `SimidSession` rejects a duration that is neither `-2` nor positive with 1202; `CsaiAdStrategy.adDurationChange` holds an accepted one. The ad video's `ended` listener is not `once`: when the media ends inside the new duration, `holdAdAfterMedia()` keeps the ad (creative, last frame, overlay) and `tickAdClock()` runs the countdown on a timer until `endAd()`; `-2` waits for `requestStop`. `simidMaxExtension` (default 30 s, measured from the media's end, never restarted by a new request) keeps a silent creative from blocking the content. While held (`heldAfterMedia`), nothing may call `play()` on the ad video: on ended media it starts over. The media has no events left, so `adElapsedSeconds()` is the ad's time: it drives the skip countdown (`dom.setSkipClock()`) and `ads:timeupdate`. `cmd:pause`/`cmd:play` pause and resume that clock (`pausedAt`). A pause can come when the media has ended but its `ended` event has not fired yet (WebKit): `pauseOnHold` keeps it for `holdAdAfterMedia()`, or it is lost. Paused time does not count towards `simidMaxExtension` (`limitAt`), except when the creative paused itself (`pausedByCreative`), or it could block the content for good. The overlay's `playing` tells the player UI the ad runs although its media ended; VAST/OMID trackers are not told, as their playback events ended with the media. Skip, stop and fatal error call `cancelAdDurationChange()` before they dispatch `ended`, so that `ended` ends the ad. Quartiles and `complete` stay on the media timeline (VAST). `ads:duration` reports the creative's duration; `-2` is never reported.
- `adStopped` carries the spec stop `code` (`SIMID_STOP_CODE`): 2 ad ran its course, 3 `simidMaxExtension` reached, 4 `requestStop`, 5 non-linear time up, 0 media error.
- `e2e/ads-simid-duration.spec.ts` runs IAB's sample extender creative (vendored in `e2e/fixtures/ads/simid`; its README lists the two edits to the protocol script). It asks for the media's duration + 5 s 1.5 s into the ad and never sends `requestStop`, so the player must end the ad itself.
- `e2e/ads-omid.spec.ts` runs IAB's real Session Client (vendored, unmodified, in `e2e/fixtures/ads/omid`) against a stand-in service, so a call the real client rejects fails the test. The real service script is not available; the stand-in cannot prove verification scripts receive the events.
- 409: a missing SIMID file loads like any other in its iframe, so `watchSimidStart()` goes by a creative that never answers. It listens to `ended` in the capture phase: browsers settle promises between two listeners, and the session would be gone.
- SIMID non-linear ads (`<NonLinear apiFramework="SIMID">` + `<IFrameResource>`) get a `SimidSession` on the content media, mounted by `AdDom.mountSimidNonLinear()`. Expanded, the wrap sets `bottom: 0 !important` inline: the player stylesheet lifts `.op-ads__nonlinear` over the controls with `!important`, which otherwise cuts the creative short and changes its size when the controls hide. `dismissNonLinear` restarts the clock while an ad is expanded, and awaits only when it has SIMID creatives to unload (no extra microtask for other non-linears). `requestStop` sends `adStopped` before removing the iframe. Non-linear clicks fire `nonlinearClickTrackingURLTemplates` through `trackURLs()`; `tracker.click()` fires the linear ad's trackers. `adExpand`/`adCollapse` are tracked by name, never with vast-client's `setExpand()`, which sends `playerExpand`.
- vast-client names a non-linear's iframe `iframeResource` (lower-case f); the XML fallback uses `iFrameResource`. Read both.
- `SIMID:Player:resize` carries `videoDimensions`, `creativeDimensions` and `fullscreen` (spec), plus `width`/`height` for older creatives.
- OMID: no session when `adSession.isSupported()` is false (the client found no service script). Every verification that does not run is reported (reason 2): `sortAdVerifications()` picks those OMID can run, and `OmidSession.active` tells whether there is a session. vast-client keeps only the last resource of a `<Verification>`, without its kind, so the responses are read for the rest.
- OMID reports `bufferStart`/`bufferFinish`, `playerStateChange`, `adUserInteraction` and `error` from `bindTrackerAndTelemetry`/`trackSimidClick`.
- The web Session Client has no friendly-obstruction API. Keeping the control bar off a playing ad is the player UI's job: `ui.ts` checks the active media (the ad video) when hiding, not the paused content.
- The partner version comes from `__PACKAGE_VERSION__`, which `packageVersion()` in `rollup.shared.cjs` replaces with `package.json`'s version at build time (Jest sees `dev`). Never hard-code it.
- `Context` takes `(partner, resources, contentUrl, customReferenceData, universalAdId)`. `contentUrl` is sent only from `omid.contentUrl`. `UniversalAdId` throws on empty fields and is missing from older clients, so `universalAdIdFor()` falls back to null. Creative type is `audio` for an `audio/*` media file.
- `isAutoPlay` is `!playbackStartedByUser`, set (`??=`) from `core.userInteracted` on the first content `playing` or the first ad start, whichever is first, and cleared on `source:set`, so mid-rolls inherit how the content started.

## Testing against the real library

`e2e/ads-*.spec.ts` run the built packages with the real `vast-client`; the unit tests use a mock of it, which has hidden shape mismatches before. Add a browser test for any new ad format or tracking path. Ad tags, tracking and creatives are served from `e2e/helpers/ads.ts` and `e2e/fixtures/ads/`.

VAST companions are their own creative beside the linear one, and render only when `companionContainer`, `companionSelector` or a slot in `companionSlots` for its `adSlotId` is set. An ad with `<CompanionAds required="all">` or `"any"` whose companions cannot be shown, also for want of a container, does not play (602): VAST asks for that, so do not relax it. With `required="any"`, one that cannot be shown is no error if another is, and only the best fitting one is shown (`bestFirst()`); the next takes over if its image fails.

End-cards (`renderingMode="end-card"`) are left out of `mountCompanions()` unless `endCardDuration` is `0`. `showEndCard()` runs after the promise of the ad's media, still inside the ad, so the break ends and the content resumes only once the card is gone. It needs `adPlayedOut` (no card after a failure) and no skip. `closeLinear` is sent however it goes, except on a new source or a failed image.

`scalable` non-linear ads are sized by a `ResizeObserver` on the player (`scaleWithPlayer()`), never inside a `nonLinearContainer`. vast-client gives `false` for a missing `maintainAspectRatio` too, so `mayStretch()` looks in the response before an ad loses its proportions.
