# @openplayerjs/youtube — AI context

## Role
YouTube playback engine. Embeds the YouTube IFrame Player API, maps its state to `IframeMediaSurface`, and registers as a `media-engine` plugin with `priority = 100` (overrides HLS and DefaultMediaEngine for YouTube URLs).

## Key files
- `src/youtube.ts` — `YouTubeMediaEngine` extends `BaseMediaEngine`
- `src/youtubeAdapter.ts` — `YouTubeIframeAdapter` implements `IframeMediaAdapter`

## URL matching
`canPlay()` matches:
- `https://www.youtube.com/watch?v=…`, `/embed/…`, `/shorts/…`, `/live/…`, `/v/…` (also `youtube-nocookie.com`)
- `https://youtu.be/…`
- Bare 11-character video IDs (letters, digits, `-`, `_`)
- Any `src` with `type="video/youtube"`

YouTube URLs without a video ID (channels, playlists, also `/embed/videoseries` and `/embed/live_stream`) are refused, so that the next source is tried. `extractVideoId()` returns nothing but valid IDs: `YT.Player` throws on others.

`extractStart()` reads where the link starts (`t`, or `start` in embed URLs) into `playerVars.start`. A position set on the player replaces it. `extractLanguages()` passes on `hl` and `cc_lang_pref`.

Playlists play only with the `playlist` option (`extractPlaylist()`), so that `watch?v=…&list=…` keeps playing one video by default.

## Attach lifecycle
1. Create `YouTubeIframeAdapter(videoId, options)` — defers YT API script load to first attach
2. Wrap in `new IframeMediaSurface(adapter)`
3. `ctx.setSurface(surface)` — swap the active surface on `Core`
4. `bindSurfaceEvents(surface, ctx.events)` — bridge state events to EventBus
5. `bindCommands(ctx)` — subscribe to `cmd:play`, `cmd:pause`, `cmd:seek`, etc.
6. Hide native `<video>` element (`ctx.media.style.display = 'none'`)
7. `surface.mount(ctx.container)` — inject `<iframe>` into DOM. Keep it last: the engine may be detached while it is awaited.

`attach()` emits its failures as `error`, which also triggers `sourceFallback`, and does not reject: core reports a rejection as `error` too.

## Detach lifecycle
1. `unbindCommands()`
2. `unbindSurfaceEvents()`
3. `surface.destroy()` — removes iframe from DOM
4. Restore the inline styles the page had on the `<video>` element and the container
5. `ctx.resetSurface()` — restore `HtmlMediaSurface`

## YouTubeIframeAdapter internals
- YT IFrame API script is loaded once per page (module-level `apiLoadPromise`). It has two parts: `iframe_api` inserts `www-widgetapi.js`, which defines `YT.Player`. If either fails, or `YT.Player` is not there after 15 s (stalled request, or a script of the page that failed earlier), both tags, the promise and `YT.loading` are reset so that the next mount retries.
- The iframe has the same 15 s to become ready before `error` is emitted. The YT player is kept, so a late one still works. After either failure the next `play()` loads everything again.
- `core.isLive` is set on `playing` from `getVideoData()` (undocumented). YouTube reports it as `false` before that, and gives live streams a finite duration.
- `destroy()` may run while the API loads: `mount()` checks `destroyed` after awaiting it.
- The YT player has no playback methods before `onReady`; go through `readyPlayer`. `IframeMediaSurface` re-sends what was set earlier
- `YT.Player` creation is deferred until `onYouTubeIframeAPIReady` fires, or `YT.Player` is found: the page may replace that global callback
- **Volume**: YT API uses 0–100; adapter normalises to/from 0–1 at all boundaries
- **State mapping**: `YT.PlayerState.PLAYING → 'playing'`, `PAUSED → 'paused'`, `ENDED → 'ended'`, `BUFFERING → 'buffering'`, `CUED → 'idle'`
- Captions: calls `setOption('captions', 'track', <track>)` when the `CaptionTrackProvider` registered by the engine gets `setTrack()`
- YouTube lists the caption tracks only once playback starts, so the engine looks for them on `ready` and again on `playing`. It does so without subscribers: the stored preference and the iframe height do not depend on a captions control
- Caption track ids are the language code (stored preferences rely on it), or the `vss_id` for further tracks in the same language. `setOption` gets YouTube's whole track object: by language alone it takes the first match
- YouTube's default caption track is listed first: the captions button turns on the first one when the viewer has chosen none
- `loop` on the `<video>` is read at each end: the surface then starts over without `ended`. `playerVars.loop` only works with a playlist
- On a seek from the end YouTube reports `PAUSED` before it plays again (seen on the real player). The adapter keeps that to itself (`restarting`), or it would be a `pause` nobody asked for and settle `play()` early
- Playlists (seen on the real player): YouTube goes to the next video without `ENDED`, and says `PAUSED` first when it is sent to one (hidden by `restarting`). `playerVars.playlist` replaces the video of the link instead of following it, so it includes that video.
- Shuffling (seen on the real player): the video goes on, but its index changes, and `getPlaylist()` and `getPlaylistIndex()` answer with the old order until the next state change. Tell videos apart by ID, never by index; until the order is known (`isOrderKnown()`) next and previous are left to YouTube.
- `getAvailablePlaybackRates()` lists steps of 0.25, but the speeds between them work too. The speed menu therefore filters by range.
- `playVideoAt()` of the engine only selects the video; `core.play()` then goes there, so that an ad before the content still comes first. `YT.playVideoAt()` would start it at once
- `play()` after the end seeks to 0 first, unless the position was changed. YouTube only pauses otherwise
- Auto-generated captions (`kind: 'asr'`) may be on by default but are missing from `tracklist`, even next to other tracks; they are taken from the active `track`
- `play()` returns a promise that waits for YouTube: it resolves on `playing`, and rejects with `NotAllowedError` on `onAutoplayBlocked`. A pause, an error, the end and `destroy()` resolve it, so it never stays pending because of them. `unstarted` does not: YouTube sends it during a normal start. `playVideo()` itself is still called synchronously
- `end` in an embed URL goes to `playerVars.end`. YouTube's `ENDED` there is sent on as the `ended` event, since the surface ignores an `ended` _state_ that is far from the duration
- YouTube's behavior around seeking is evened out in core's `IframeMediaSurface`: a seek while paused gives no `waiting` or second `pause`, a seek back from the end stays paused, and a speed set while paused is read back (YouTube refuses some without an error)
- `onAutoplayBlocked` is reported as `paused`. Otherwise the player stays in `waiting`, e.g. on iOS when loading outlasts the tap

## Testing patterns
- Tests use `window.YT = { Player: jest.fn(…) }` to fake the YT API global
- The `YoutubeIframeAdapter` must be constructable without a real DOM iframe
- Use `new StubAdapter()` pattern (implements `IframeMediaAdapter`) to test engine lifecycle in isolation
- Tests live in `packages/youtube/__tests__/`; `youtube.lifecycle.test.ts` has a `FakePlayer` that behaves like the real one before `onReady`
- Package is excluded from global coverage thresholds (collect coverage is disabled for this package)

## Known limitations
- `duration` is only available after the YT API fires `onReady` and the video is cued. Returns `NaN` before that.
- `seekTo()` requires the player to be in a cued or playing state; seeking on a fresh embed may be a no-op until `onReady`.
- `getPlaybackQuality()` / `setPlaybackQuality()` are not surfaced through `MediaSurface` (YT-specific API).
