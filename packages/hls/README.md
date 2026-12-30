# @openplayerjs/hls

> HLS streaming engine for [OpenPlayerJS](https://openplayerjs.com), powered by [hls.js](https://github.com/video-dev/hls.js).

[![npm](https://img.shields.io/npm/v/@openplayerjs/hls?color=blue&logo=npm&label=npm)](https://www.npmjs.com/package/@openplayerjs/hls)
[![npm downloads](https://img.shields.io/npm/dm/@openplayerjs/hls?logo=npm&label=downloads)](https://www.npmjs.com/package/@openplayerjs/hls)
[![License](https://img.shields.io/npm/l/@openplayerjs/hls)](../../LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![JSDelivr](https://data.jsdelivr.com/v1/package/npm/@openplayerjs/hls/badge)](https://www.jsdelivr.com/package/npm/@openplayerjs/hls)

## Installation

```bash
npm install @openplayerjs/hls @openplayerjs/core hls.js
```

---

## How it works

`HlsMediaEngine` implements the `IEngine` interface. When `player.load()` is called, the player asks each registered engine whether it `canPlay` the current source.

`HlsMediaEngine` can play a source when hls.js supports the browser (`Hls.isSupported()`) and the source is HLS (an HLS MIME type or a `.m3u8` path).

- **Chrome / Firefox / Edge, and Safari with Media Source Extensions** (including `ManagedMediaSource` on iPhone): `HlsMediaEngine` plays it with hls.js.
- **Browsers where hls.js is not supported**: `DefaultMediaEngine` (priority `0`) hands the stream to the browser's native HLS.

`HlsMediaEngine` has a priority of `50`, higher than `DefaultMediaEngine` (`0`), so wherever it can play a source it is chosen over native playback.

---

## ESM usage

```ts
import { Core } from '@openplayerjs/core';
import { HlsMediaEngine } from '@openplayerjs/hls';

const player = new Core(video, {
  plugins: [
    new HlsMediaEngine({
      // Any hls.js config option is accepted here
      // @see https://github.com/video-dev/hls.js/blob/master/docs/API.md#fine-tuning
      maxBufferLength: 60,
      lowLatencyMode: true,
    }),
  ],
  duration: Infinity, // set for live streams if preload="none" is set
});
```

### Without a bundler (import map)

The ESM build imports hls.js instead of including it. A page that loads it directly in the browser must also map `hls.js`,
or it fails with `Failed to resolve module specifier "hls.js"`. Bundlers need none of this.

```html
<script type="importmap">
  {
    "imports": {
      "@openplayerjs/core": "https://cdn.jsdelivr.net/npm/@openplayerjs/core@latest/dist/index.js",
      "@openplayerjs/hls": "https://cdn.jsdelivr.net/npm/@openplayerjs/hls@latest/dist/index.js",
      "hls.js": "https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.mjs"
    }
  }
</script>
```

In production, pin exact versions instead of `@latest`.

---

## UMD / CDN usage

Load the bundles in order — core first, then the HLS add-on:

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@openplayerjs/player@latest/dist/openplayer.css" />
<script src="https://cdn.jsdelivr.net/npm/@openplayerjs/player@latest/dist/openplayer.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@openplayerjs/hls@latest/dist/openplayer-hls.js"></script>
<script>
  const player = new OpenPlayerJS('player');
  player.init();
</script>
```

The HLS bundle self-registers as `window.OpenPlayerPlugins.hls`. The main UMD bundle discovers and activates it automatically on `init()`.

---

## hls.js configuration

Pass any [hls.js configuration option](https://github.com/video-dev/hls.js/blob/master/docs/API.md#fine-tuning) directly to the engine constructor:

```ts
new HlsMediaEngine({
  maxBufferLength: 60,
  enableWorker: true,
  startLevel: -1, // -1 = auto quality selection
});
```

`autoStartLoad` follows the element's `preload` and `autoplay` unless you set it. With `false`, loading starts on play.
A start time in the address (`stream.m3u8#t=90`) works as with a file. `startPosition` wins over it.
With an end too (`#t=90,120`), playback pauses there once.
`autoStartLoad` and `startPosition` apply to the content only, not to HLS ad creatives.

---

## Surface model

`HlsMediaEngine` operates through the standard `MediaSurface` abstraction. All playback operations (play, pause, seek, volume, mute, playback rate) go through `ctx.surface` — never through `ctx.media` directly. `ctx.media` is used only for:

- Attaching hls.js to the element (`adapter.attachMedia(ctx.media)`)
- Reading DOM attributes (`ctx.media.preload`, `ctx.media.autoplay`)
- Registering raw DOM listeners via `addMediaListener(ctx.media, ...)`

This means `HlsMediaEngine` is compatible with the surface pipeline and can coexist correctly with other engine types (e.g. ad injection that swaps the surface temporarily).

---

## Public API

### `getAdapter()`

Returns the underlying hls.js instance when hls.js is active. Use this to access hls.js-specific APIs (quality levels, stats, P2P plugins, etc.):

```ts
import { HlsMediaEngine } from '@openplayerjs/hls';

const engine = player.getPlugin<HlsMediaEngine>('hls-engine');
const hls = engine?.getAdapter();

hls?.on(Hls.Events.ERROR, (_event, data) => {
  if (data.fatal) {
    console.error('Fatal HLS error', data.type, data.details);
  }
});
```

---

## Listening to HLS events via the player

hls.js events are also forwarded through the player event bus, so you can listen without needing a direct reference to the hls.js instance:

```ts
import Hls from 'hls.js';

player.on(Hls.Events.MANIFEST_PARSED, () => {
  console.log('HLS manifest parsed');
});

player.on(Hls.Events.LEVEL_SWITCHED, (data) => {
  console.log('quality level switched to', data?.level);
});
```

> Use `player.on(...)` when you want HLS events to integrate cleanly with other plugins without importing `hls.js` directly.

Beyond forwarding the raw hls.js events, the engine drives the player only through **standard core events** — there are no HLS-specific player events to subscribe to. Readiness fires as `loadedmetadata`, duration/live state reach the player via the native `durationchange` event (read `core.duration` / `core.isLive`), and subtitle-track changes fire as `texttrack:listchange`.

---

## Errors

When hls.js can't recover (network retries exhausted, or a media error that survives both recovery
attempts, decode errors of the `<video>` included), the player emits its `error` event, so source fallback moves on to the next `<source>`.
The raw hls.js details arrive on `hlsError`. After a network error the hls.js instance stays
attached: the next `play()` loads again from where it stopped, and so does the player by itself, once, when it runs out
of buffered content. You can also retry with `getAdapter()?.startLoad()`.

## HLS Interstitials

In-stream interstitials (`EXT-X-DATERANGE` with `CLASS="com.apple.hls.interstitial"`, with an
`X-ASSET-URI` or an `X-ASSET-LIST`) are **off** by default. Turn them on with
`new HlsMediaEngine({ enableInterstitialPlayback: true })`. hls.js then plays each asset in the player's
`<video>`, and it also handles `X-RESUME-OFFSET`, `X-PLAYOUT-LIMIT`, `X-RESTRICT` and `X-SNAP`. If an
asset fails, it moves on to the next asset or back to the content. The setting never applies to ad creatives
played through `attachMedia()`.

With `@openplayerjs/ads` installed, each interstitial is reported as an ad break (`kind: 'interstitial'`)
and the ad overlay blocks seeking while it plays. See the ads README, "HLS Interstitials".

Without the ads plugin, read them from the engine's `onInterstitial` callback. It receives an
`HlsInterstitialSignal` (exported type) for each step: `start`, `asset:start` (with a live `progress()`),
`asset:end`, `asset:error` (an asset hls.js gave up on, or with `index` -1 a whole `X-ASSET-LIST`, which can
come before any `start`) and `end`. The `id` is the date range's `ID`. Only
one callback is kept; the ads plugin uses it when present and calls any callback set before it.

```ts
const engine = new HlsMediaEngine({ enableInterstitialPlayback: true });
engine.onInterstitial = (signal) => console.log(signal.type, signal.id);
```

Each asset plays in the `<video>` on its own, so the `<video>`'s `currentTime`, `duration` and `ended` are the
ad's meanwhile. The player keeps the content's position and duration, and emits `ended` once, when the content
and any post-roll are over. Code that uses the `<video>` element directly still sees the ad's clock and events.

Seeking through the player during an ad moves the content and leaves the ad, unless the interstitial has
`X-RESTRICT="SKIP"`; `end` then carries `skipped: true`. The ads plugin's overlay disables the seek bar.

hls.js can also append an asset to the content's buffer (`interstitialAppendInPlace: true`), for a smoother
switch. It is off here because hls.js 1.7 can freeze a live stream that way.

## AirPlay

Where hls.js has to use `ManagedMediaSource` (iPhone), the engine adds the stream URL as a second,
native `<source>` so AirPlay stays available. The receiver loads that URL directly, so custom
loaders and request headers configured on hls.js do not apply to it.

---

## Reading timed metadata (ID3)

The engine turns on hls.js's native metadata cues (`enableID3MetadataCues`), so **ID3 timed metadata is exposed through the standard HTML5 `TextTrack` API** — there is no custom player event for it. hls.js attaches a `kind: 'metadata'` text track to your `<video>` element and adds each ID3 frame as a cue at its presentation time. Read it with the native `cuechange` event, exactly as you would with Safari's built-in HLS:

```ts
// `video` is the same element you passed to the player.
function bindMetadata(track: TextTrack) {
  // 'hidden' activates cue timing without rendering anything visible.
  track.mode = 'hidden';
  track.addEventListener('cuechange', () => {
    for (const cue of track.activeCues ?? []) {
      // hls.js exposes ID3 frames as a DataCue: `cue.value` holds the parsed
      // frame ({ key, data, info }); `cue.data` holds the raw ArrayBuffer.
      const c = cue as TextTrackCue & { value?: { key?: string; data?: unknown }; data?: ArrayBuffer };
      console.log('ID3 frame at', cue.startTime, c.value?.key, c.value?.data ?? c.data);
    }
  });
}

// Bind tracks that already exist, plus any that arrive as the manifest is parsed.
for (const t of video.textTracks) if (t.kind === 'metadata') bindMetadata(t);
video.textTracks.addEventListener('addtrack', (e) => {
  if (e.track?.kind === 'metadata') bindMetadata(e.track);
});
```

> This is the same native mechanism the SSAI ad strategy uses to read SCTE-35 cues (see `@openplayerjs/ads`). Because it is pure DOM, it has zero coupling to the engine and behaves identically whether HLS plays via hls.js (Chrome/Firefox) or the browser's native HLS (Safari). It replaces the old engine-specific `playback:metadataready` event, which was removed.

---

## Quality / level switching

The core `levels` / `level` API was removed in v3. To build your own quality picker, access the `hls.js` instance directly:

```ts
import { HlsMediaEngine } from '@openplayerjs/hls';

const engine = player.getPlugin<HlsMediaEngine>('hls-engine');
const hls = engine?.getAdapter();

if (hls) {
  // List available levels
  const levels = hls.levels; // array of HLS level objects

  // Switch to a specific level (0-based index, -1 = auto)
  hls.currentLevel = 2;
}
```

You can then use `extendControls` + `addControl` from `@openplayerjs/player` to build a custom quality selector button.

---

## Peer dependencies

| Package              | Required version |
| -------------------- | ---------------- |
| `@openplayerjs/core` | `>=3.0.0`        |
| `hls.js`             | `^1.7.0`         |

---

## Bundle contents & licenses

- **ESM** (`dist/index.js`, what bundlers use): hls.js is **not** included. Your installed copy is imported, so your app
  ships one hls.js and you can update or patch it on your own.
- **UMD** (`dist/openplayer-hls.js`, CDN): includes hls.js for drop-in use. Its Apache-2.0 notice is in
  `dist/openplayer-hls.js.LICENSE.txt`.

---

## Code samples

A wide collection of ready-to-run examples — including adaptive bitrate streaming, live streams, and custom hls.js configuration — is available as a living cookbook in the CodePen collection below.

CodePen Collection: [https://codepen.io/collection/pjwRvL](https://codepen.io/collection/pjwRvL)

---

## License

MIT — see [LICENSE](../../LICENSE).
