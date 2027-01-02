# @openplayerjs/ads

> VAST / VMAP / SSAI / Hybrid ad plugin for [OpenPlayerJS](https://openplayerjs.com).

[![npm](https://img.shields.io/npm/v/@openplayerjs/ads?color=blue&logo=npm&label=npm)](https://www.npmjs.com/package/@openplayerjs/ads)
[![npm downloads](https://img.shields.io/npm/dm/@openplayerjs/ads?logo=npm&label=downloads)](https://www.npmjs.com/package/@openplayerjs/ads)
[![License](https://img.shields.io/npm/l/@openplayerjs/ads)](../../LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![JSDelivr](https://data.jsdelivr.com/v1/package/npm/@openplayerjs/ads/badge)](https://www.jsdelivr.com/package/npm/@openplayerjs/ads)

---

This package provides ad insertion for OpenPlayerJS. It supports three delivery modes selectable via `adDelivery`:

| Mode               | Strategy class     | Description                                                                                                  |
| ------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `'csai'` (default) | `CsaiAdStrategy`   | Client-side ad insertion — fetches VAST/VMAP, renders an ad `<video>`                                        |
| `'ssai'`           | `SsaiAdStrategy`   | Server-side ad stitching — ads are baked into the HLS stream; boundaries detected via SCTE-35 TextTrack cues |
| `'hybrid'`         | `HybridAdStrategy` | CSAI triggered by SCTE-35 OUT cues from the HLS engine                                                       |

---

## Installation

```bash
npm install @openplayerjs/ads @openplayerjs/core
```

`@dailymotion/vast-client` and `@dailymotion/vmap` are regular dependencies of this package, so your package manager
installs them with it. The ESM build (`dist/index.js`, what bundlers use) imports them rather than including them, so your
app ships one copy and a fix can be applied with your package manager's overrides without waiting for a new release. The
CDN (UMD) bundle includes them; their MIT notices are in `dist/openplayer-ads.js.LICENSE.txt`.

### Without a bundler (import map)

A page that loads the ESM build directly in the browser must also map both `@dailymotion/*` packages, or it fails with
`Failed to resolve module specifier`. Bundlers need none of this.

```html
<script type="importmap">
  {
    "imports": {
      "@openplayerjs/core": "https://cdn.jsdelivr.net/npm/@openplayerjs/core@latest/dist/index.js",
      "@openplayerjs/ads": "https://cdn.jsdelivr.net/npm/@openplayerjs/ads@latest/dist/index.js",
      "@dailymotion/vast-client": "https://cdn.jsdelivr.net/npm/@dailymotion/vast-client@6/dist/vast-client.min.js",
      "@dailymotion/vmap": "https://cdn.jsdelivr.net/npm/@dailymotion/vmap@3/dist/vmap-js.js"
    }
  }
</script>
```

If the page also uses `@openplayerjs/hls`, map `hls.js` too (see its README). In production, pin exact versions instead of
`@latest`.

### Do I need `@openplayerjs/hls`?

No. This package does not depend on it. VAST and VMAP ads (CSAI) work with any content the browser plays, such as MP4.
Add `@openplayerjs/hls` only when the content itself is HLS (see its README), or when you use SSAI or hybrid delivery:
both read SCTE-35 cues, which come from an HLS stream.

---

## Features

- **VAST 2.0 / 3.0 / 4.x** linear ads
- **VMAP** ad break scheduling (pre-roll, mid-roll, post-roll)
- Non-linear (overlay) ads — static, HTML, iframe or SIMID — shown for the tag's `minSuggestedDuration` (10 s when absent) and never longer than 30 s; the viewer can close static, HTML and iframe overlays
- Companion ads, also in a slot of the page for each `adSlotId`; one that cannot be shown is reported as 601 (wider than its
  slot), 602 (required), 603 (does not load) or 604 (no supported format). Of those of an ad with `required="any"`, only
  the one that fits its place best is shown
- End-cards: a companion with `renderingMode="end-card"` covers the player after its video ad. See [End-cards](#end-cards)
- Non-linear ads with `scalable="true"` grow and shrink with the player, by its width unless the ad says
  `maintainAspectRatio="false"`; others keep their size where it fits
- An `InteractiveCreativeFile` that cannot run is reported as 409, and the video plays without it
- Skip countdown and customisable skip button
- VAST tracking: impression, quartiles, pause/resume, mute/unmute, skip, click-through, fullscreen
  (`fullscreen`/`exitFullscreen` and VAST 4's `playerExpand`/`playerCollapse`), `creativeView` for companions and
  non-linear ads, `close` and `overlayViewDuration` for non-linear ads, `<ViewableImpression>` (half of the ad on
  screen for 2 s, or 1 s for a non-linear ad), and `<Error>` codes 201 (a linear ad for a VMAP break that only takes
  non-linear ones), 205 (a category that a wrapper blocks with `<BlockedAdCategories>`), 403 (no media file the player can play: VPAID,
  JavaScript and Flash files are never loaded), 405 (the ad video failed to play), 301 (a wrapper timed out), 502 (a
  non-linear image did not load) and 503 (no non-linear resource the player can show)
- Waterfall and playlist ad source modes
- VMAP `TrackingEvents` (`breakStart`, `breakEnd`, `error` with `[ERROR_CODE]` and `[ERROR_MESSAGE]`), `repeatAfter`, `allowMultipleAds` and `followRedirects`; a break the player cannot show is reported as 1003 (`display`) or 1005 (`CustomAdData`)
- VAST macros in the URLs of tags, wrappers and VMAP schedules, see [Macros in ad requests](#macros-in-ad-requests)
- Icons of linear ads (AdChoices), with their view and click tracking
- Preload-aware VMAP fetching (respects `preload="none"`)
- **SSAI** — server-side ad stitching via SCTE-35 TextTrack cues
- **Hybrid** — CSAI triggered by SCTE-35 OUT cues from the HLS engine
- **HLS Interstitials** — interstitials that hls.js plays (`EXT-X-DATERANGE` `com.apple.hls.interstitial`) are reported as ad breaks
- **SIMID 1.2** — Secure Interactive Media Interface Definition (interactive overlays)
- **OMID** — Open Measurement Interface Definition (third-party viewability / verification)
- Ad tag targeting, header-bidding hooks and an ad-blocker fallback

---

## Quick start

### CSAI — client-side ad insertion (default)

```ts
import { Core } from '@openplayerjs/core';
import { AdsPlugin } from '@openplayerjs/ads';

const core = new Core(video, {
  plugins: [
    new AdsPlugin({
      // adDelivery: 'csai' is the default — no need to set it explicitly
      breaks: [
        { at: 'preroll', source: { type: 'VAST', src: 'https://example.com/preroll.xml' } },
        { at: 30, source: { type: 'VAST', src: 'https://example.com/midroll.xml' } },
        { at: 'postroll', source: { type: 'VAST', src: 'https://example.com/postroll.xml' } },
      ],
    }),
  ],
});
```

### VMAP (break schedule from server)

```ts
new AdsPlugin({
  sources: [{ type: 'VMAP', src: 'https://example.com/vmap.xml' }],
});
```

### SSAI — server-side ad stitching

SSAI mode reads SCTE-35 splice commands directly from the HLS metadata TextTrack — no VAST requests are
made. Ads are baked into the stitched stream; the plugin tracks break boundaries and fires lifecycle
events. Both ID3/DataCue (`enableID3MetadataCues`) and EXT-X-DATERANGE/VTTCue (`enableDateRangeMetadataCues`)
formats are supported automatically, as are `SCTE35-OUT`, `SCTE35-IN` and `SCTE35-CMD`.

What the plugin understands:

- `splice_insert` OUT/IN, matched by `splice_event_id`, with the break duration when it is signalled.
- `time_signal` with segmentation descriptors: a break opens on an ad start type (break, provider/distributor
  advertisement or placement opportunity, `0x22`–`0x47`) and closes on its end type. Provider and distributor
  advertisement segments (`0x30`–`0x33`) inside a placement opportunity become the break's individual ads.
- Cancels (`splice_event_cancel_indicator`, `segmentation_event_cancel_indicator`): a cancelled break never
  starts, or ends at once without completing.

During a break the player shows the ad label (`labels.advertisement`) and a countdown, and the seek bar is
disabled. The plugin emits `ads:break:start`, `ads:ad:start`, `ads:impression`, `ads:timeupdate`,
`ads:quartile`, `ads:ad:end`, `ads:break:end` and, for a break that played to its end, `ads:allAdsCompleted`.
Seeking out of a break, a cancel or a new source ends it without completing (`eventSink` gets `skip` with
the reason); quartiles skipped over by a seek are not reported, and a break already shown is not reported
again when the viewer seeks back into it.

By default the plugin fires no ad-server beacons in SSAI mode: stitching services report them server-side, or
send them from `eventSink`. For services that expect client-side reporting, set `ssai.tracking` (see
[Client-side beacons](#client-side-beacons-ssaitracking)).

#### Minimal setup

`eventSink` is optional — `ads:break:start`, `ads:break:end`, and `ads:quartile` still fire on the EventBus.

```ts
import { Core } from '@openplayerjs/core';
import { AdsPlugin } from '@openplayerjs/ads';

const core = new Core(video, {
  plugins: [new AdsPlugin({ adDelivery: 'ssai' })],
});
```

#### Full lifecycle tracking via `eventSink`

`eventSink` receives `impression` (break started), `quartile` (25/50/75/100%), `complete` (break played to its
end) and `skip` (ended early by a seek, a cancel or a new source; `metadata.reason` says which).

```ts
import { Core } from '@openplayerjs/core';
import { AdsPlugin, type AdLifecycleEvent } from '@openplayerjs/ads';

const core = new Core(video, {
  plugins: [
    new AdsPlugin({
      adDelivery: 'ssai',
      ssai: {
        eventSink: (event: AdLifecycleEvent) => {
          switch (event.type) {
            case 'impression':
              sendBeacon('/ads/impression', { breakId: event.breakId, src: event.contentSrc });
              break;
            case 'quartile':
              // event.metadata.quartile: 25 | 50 | 75 | 100
              sendBeacon('/ads/quartile', { breakId: event.breakId, q: event.metadata?.quartile });
              break;
            case 'complete':
              sendBeacon('/ads/complete', { breakId: event.breakId });
              break;
            case 'error':
              console.error('SSAI break error', event.breakId, event.metadata);
              break;
          }
        },
      },
    }),
  ],
});
```

#### Listening via EventBus

Use `core.on()` instead of (or alongside) `eventSink` — e.g. to show/hide an "Ad" badge in the UI:

```ts
core.on('ads:break:start', ({ id }) => showAdBadge());
core.on('ads:break:end', ({ id }) => hideAdBadge());
core.on('ads:quartile', ({ breakId, quartile }) => {
  if (quartile === 50) analytics.track('ssai_midpoint', { breakId });
});
```

#### Client-side beacons (`ssai.tracking`)

Stitching services with client-side reporting (MediaTailor's client-side tracking API, Google DAI pod serving
and similar) expect the player to load the session's tracking metadata and fire impression, quartile and
complete beacons as the playhead crosses each ad. Opt in with `ssai.tracking`. The plugin takes one
vendor-neutral shape, `SsaiAvailList`; give either a `url` that returns it as JSON, or a `fetch` that maps your
service's response to it:

```ts
import { AdsPlugin, type SsaiAvailList } from '@openplayerjs/ads';

new AdsPlugin({
  adDelivery: 'ssai',
  ssai: {
    tracking: {
      // Called on each source; resolve the session's tracking URL however your service requires.
      fetch: async ({ src }) => toAvailList(await (await fetch(trackingUrlFor(src))).json()),
      refreshInterval: 10, // live: re-fetch every 10 s (default 0: once per source)
    },
  },
});

// The shape: times are seconds on the media timeline (`video.currentTime`).
const example: SsaiAvailList = {
  avails: [
    {
      id: 'avail-1',
      startTime: 120,
      duration: 30,
      trackingEvents: [{ event: 'breakStart', beaconUrls: ['https://adserver.example/break-start'] }],
      ads: [
        {
          id: 'ad-1',
          startTime: 120,
          duration: 15,
          trackingEvents: [
            { event: 'impression', beaconUrls: ['https://adserver.example/imp?ad=1'] },
            { event: 'firstQuartile', beaconUrls: ['https://adserver.example/q1?ad=1'] },
            { event: 'complete', beaconUrls: ['https://adserver.example/complete?ad=1'] },
          ],
        },
      ],
    },
  ],
};
```

| Option            | Type                                               | Default | Description                                                    |
| ----------------- | -------------------------------------------------- | ------- | -------------------------------------------------------------- |
| `url`             | `string \| (ctx: { src: string }) => string`       | —       | Returns `SsaiAvailList` JSON. `''` skips the request.          |
| `fetch`           | `(ctx: { src: string }) => Promise<SsaiAvailList>` | —       | Loads and maps the metadata yourself. Wins over `url`.         |
| `refreshInterval` | `number` (seconds)                                 | `0`     | Re-fetch period for live streams; `0` fetches once per source. |

How beacons fire:

- Events `impression`, `start`, `firstQuartile`, `midpoint`, `thirdQuartile` and `complete` sit at 0, 25, 50,
  75 and 100% of their ad; `breakStart`/`breakEnd` at the avail's start and end. An event's own `startTime`
  overrides that, so other event names fire only when they carry one.
- Each beacon fires once, when playback crosses its time: a `GET` with `mode: 'no-cors'`, `keepalive` and
  credentials, sent as given (no macro substitution). Failures are ignored.
- Anything a seek jumps over is never fired, impression included. Seeking out of an ad or avail drops the rest
  of it: an ad left early is not complete, and an avail already seen does not report again.
- Metadata that arrives after playback crossed an avail still fires it (live tracking lags the stream). A
  refresh keeps what has fired; `source:set` starts over. A failed or empty response tracks nothing.
- Beacons follow the tracking timeline, not the SCTE-35 cues; the `ads:*` events and `eventSink` are
  unchanged.

#### Parsing raw SCTE-35 data

Use the exported `decodeSplice` helper to inspect splice commands directly in your own TextTrack listener
(e.g. to read custom descriptors or drive logic outside of SSAI mode). It takes an `ArrayBuffer`, a
`Uint8Array`, a `0x`-prefixed hex string (as in `SCTE35-OUT`) or base64:

```ts
import { decodeSplice, type SpliceCommand } from '@openplayerjs/ads';

video.textTracks.addEventListener('addtrack', (e) => {
  const track = e.track;
  if (track?.kind !== 'metadata') return;
  track.mode = 'hidden';
  track.addEventListener('cuechange', () => {
    for (const cue of track.activeCues ?? []) {
      const raw = cue as TextTrackCue;
      // ID3 / DataCue path (enableID3MetadataCues)
      if (raw.data instanceof ArrayBuffer) {
        const cmd: SpliceCommand | null = decodeSplice(raw.data);
        if (cmd?.type === 'splice_insert') {
          console.log('splice_insert out=%s dur=%ss', cmd.outOfNetwork, cmd.durationSecs);
        }
      }
      // EXT-X-DATERANGE path (enableDateRangeMetadataCues): value = { key: 'SCTE35-OUT' | ..., data }
      if (raw.value?.key?.startsWith('SCTE35-')) {
        const cmd = decodeSplice(raw.value.data);
        if (cmd?.type === 'time_signal') console.log('segmentations', cmd.segmentations);
      }
    }
  });
});
```

> **Note:** No CodePen is provided for SSAI — it requires an HLS stream with embedded SCTE-35 markers
> (e.g. from AWS MediaTailor or Mux). No stable public test stream is available.

### Hybrid — CSAI triggered by SCTE-35

Hybrid mode combines CSAI ad rendering with SCTE-35 cue detection. When the HLS engine fires a splice-out
cue, `resolveScteUrl` maps it to a VAST tag URL and the plugin runs a standard CSAI break inline.

The HLS engine reports `EXT-X-DATERANGE` tags with `SCTE35-OUT` and `EXT-X-CUE-OUT` (with its
`EXT-OATCLS-SCTE35` payload when present). Playlists list cues ahead of the playhead, so each cue waits
until the content reaches its `startTime`; one the playhead is already past (a VOD playlist lists them all
at load) is dropped. A cue at the start waits until playback is requested, and for any pre-roll. A cue that comes due while an ad plays waits for it. The break is a `midroll` named
after the cue id, and after the ad the content moves past the break the ad replaced (`plannedDuration`),
as far as the stream is seekable.
`HybridAdStrategy` extends `CsaiAdStrategy`, so every CSAI option (`breaks`, `requestInterceptor`,
`labels`, `omid`, etc.) is available alongside the two required hybrid fields. An option set in several places is
taken from `hybrid`, then `csai`, then the top level.

#### Minimal setup

```ts
import { Core } from '@openplayerjs/core';
import { HlsMediaEngine } from '@openplayerjs/hls';
import { AdsPlugin, type ScteOutCue } from '@openplayerjs/ads';

const hlsEngine = new HlsMediaEngine();

const core = new Core(video, {
  plugins: [
    hlsEngine,
    new AdsPlugin({
      adDelivery: 'hybrid',
      hybrid: {
        scteSource: hlsEngine,
        resolveScteUrl: ({ id, plannedDuration }: ScteOutCue) =>
          `https://ads.example.com/vast?id=${id}&dur=${plannedDuration ?? 30}`,
      },
    }),
  ],
});
```

#### Async URL resolution — call your ad decision server

`resolveScteUrl` may return a `Promise`. Return `null` or `undefined` to skip a cue entirely.

```ts
new AdsPlugin({
  adDelivery: 'hybrid',
  hybrid: {
    scteSource: hlsEngine,
    resolveScteUrl: async ({ id, plannedDuration }: ScteOutCue) => {
      // Skip bumpers shorter than 5 s
      if (plannedDuration != null && plannedDuration < 5) return null;

      const params = new URLSearchParams({ breakId: id, dur: String(plannedDuration ?? 30) });
      const { vastUrl } = await fetch(`/ads/decision?${params}`).then((r) => r.json());
      return vastUrl ?? null; // null → skip this break
    },
  },
});
```

#### Preroll + SCTE-triggered midrolls

Add static `breaks` to schedule a CSAI preroll before the stream starts, while SCTE-35 cues drive
midrolls during playback:

```ts
new AdsPlugin({
  adDelivery: 'hybrid',
  hybrid: {
    scteSource: hlsEngine,
    resolveScteUrl: ({ id, plannedDuration }: ScteOutCue) =>
      `https://ads.example.com/vast?id=${id}&dur=${plannedDuration ?? 30}`,
    breaks: [{ at: 'preroll', source: { type: 'VAST', src: 'https://ads.example.com/preroll.xml' } }],
  },
});
```

#### Full configuration — waterfall sources, request interceptor, OMID, UI labels, companions

```ts
import { Core } from '@openplayerjs/core';
import { HlsMediaEngine } from '@openplayerjs/hls';
import { AdsPlugin, type AdLifecycleEvent, type AdTagRequest, type ScteOutCue } from '@openplayerjs/ads';

const hlsEngine = new HlsMediaEngine();

const core = new Core(video, {
  plugins: [
    hlsEngine,
    new AdsPlugin({
      adDelivery: 'hybrid',
      debug: true, // verbose console output

      hybrid: {
        // ── Required ──────────────────────────────────────────────────────────
        scteSource: hlsEngine,
        resolveScteUrl: async ({ id, plannedDuration }: ScteOutCue) => {
          const params = new URLSearchParams({ breakId: id, dur: String(plannedDuration ?? 30) });
          const { vastUrl } = await fetch(`/ads/decision?${params}`).then((r) => r.json());
          return vastUrl ?? null;
        },

        // ── Static breaks (run alongside SCTE-triggered midrolls) ─────────────
        breaks: [
          {
            id: 'bumper-pre', // IDs containing "bumper" are treated as bumpers
            at: 'preroll',
            source: { type: 'VAST', src: 'https://ads.example.com/bumper.xml' },
            once: true, // play only once per page load
          },
          {
            at: 'preroll',
            // Waterfall: try primary ad server, fall back to house ad
            sources: [
              { type: 'VAST', src: 'https://primary-ads.example.com/preroll.xml' },
              { type: 'VAST', src: 'https://house-ads.example.com/preroll.xml' },
            ],
          },
        ],
        adSourcesMode: 'waterfall', // stop at first successful source per break

        // ── Network ───────────────────────────────────────────────────────────
        requestInterceptor: (req: AdTagRequest) => {
          const url = new URL(req.url);
          url.searchParams.set('cust_params', 'env=prod&uid=abc123');
          return { ...req, url: url.toString() };
        },

        // ── UI ────────────────────────────────────────────────────────────────
        mountSelector: '#ad-container',
        companionSelector: '#companion-banner',
        nonLinearSelector: '#nonlinear-overlay',
        labels: {
          skip: 'Skip ad',
          advertisement: 'Advertisement',
          adEnded: 'Ad finished',
          closeAd: 'Close ad', // close button on non-linear overlays
        },
        resumeContent: true, // resume content after every non-postroll break (default)
        breakTolerance: 0.5, // seconds of tolerance for midroll cue matching

        // ── Measurement ───────────────────────────────────────────────────────
        omid: { accessMode: 'limited', contentUrl: 'https://example.com/videos/42' }, // see "OMID — Open Measurement"
        eventSink: (event: AdLifecycleEvent) => {
          fetch('/analytics/ads', { method: 'POST', body: JSON.stringify(event) });
        },
      },
    }),
  ],
});
```

> **Note:** No CodePen is provided for Hybrid — it requires an HLS stream carrying SCTE-35 OUT cues.
> Use the existing [CodePen collection](https://codepen.io/collection/kkwgWj) for CSAI examples.

### HLS Interstitials

HLS Interstitials (`EXT-X-DATERANGE` with `CLASS="com.apple.hls.interstitial"`, `X-ASSET-URI` or
`X-ASSET-LIST`) are ads the stream schedules itself. hls.js plays them, so there is no VAST request and
no separate ad `<video>`. Turn them on in the HLS engine. The ads plugin finds the engine by itself and
reports every interstitial as an ad break, whatever `adDelivery` is:

```ts
import { Core } from '@openplayerjs/core';
import { HlsMediaEngine } from '@openplayerjs/hls';
import { AdsPlugin } from '@openplayerjs/ads';

const core = new Core(video, {
  plugins: [new HlsMediaEngine({ enableInterstitialPlayback: true }), new AdsPlugin({})],
});

core.on('ads:break:start', ({ id, kind }) => console.log(kind, id)); // 'interstitial', the date range ID
```

- Each interstitial is a break: `ads:break:start` / `ads:break:end` with `kind: 'interstitial'`, the date
  range `ID` as `id`, and its position on the content timeline as `at`. `ads:allAdsCompleted` follows a
  break in which at least one ad played.
- Each asset is an ad: `ads:ad:start` / `ads:ad:end` with its `index` in the asset list. `ads:impression`
  fires on the asset's first frame. `ads:quartile` and `ads:timeupdate` come from the asset's own
  playback position.
- An asset hls.js gives up on fires `ads:error` (`reason: 'interstitial'`) and ends that ad. hls.js then
  moves to the next asset or back to the content. An `X-ASSET-LIST` that fails to load fires `ads:error` too,
  often before its break would start. A break whose ads all failed ends without `ads:allAdsCompleted`, and
  `eventSink` receives `skip` (`reason: 'error'`).
- While a break plays, the overlay (`ads-interstitial`) shows the ad label and a countdown, and seeking is
  blocked (`canSeek: false`).
- A seek through the API during an ad moves the content and ends the break as skipped, unless the
  interstitial has `X-RESTRICT="SKIP"`.
- `eventSink` receives `impression`, `quartile`, `complete`, `skip` and `error` entries for these breaks.
- The ads plugin fires no ad-server beacons for interstitials. Report them from `eventSink`.
- Client-side breaks and SCTE-35 cues that come due during an interstitial wait until it ends. A client-side
  post-roll plays after a post-roll interstitial.

---

## UMD / CDN usage

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@openplayerjs/player@latest/dist/openplayer.css" />
<script src="https://cdn.jsdelivr.net/npm/@openplayerjs/player@latest/dist/openplayer.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@openplayerjs/ads@latest/dist/openplayer-ads.js"></script>
<script>
  const player = new OpenPlayerJS('player', {
    ads: {
      breaks: [{ at: 'preroll', source: { type: 'VAST', src: 'https://example.com/vast.xml' } }],
    },
  });
  player.init();
</script>
```

The ads bundle self-registers as `window.OpenPlayerPlugins.ads` and is discovered automatically on `init()`.

---

## Configuration

### `AdsPluginConfig`

| Option       | Type                           | Default  | Description                                                        |
| ------------ | ------------------------------ | -------- | ------------------------------------------------------------------ |
| `adDelivery` | `'csai' \| 'ssai' \| 'hybrid'` | `'csai'` | Selects the delivery strategy                                      |
| `sources`    | `AdsSource \| AdsSource[]`     | —        | Top-level VAST/VMAP/NONLINEAR sources (shorthand for CSAI)         |
| `debug`      | `boolean`                      | `false`  | Enable verbose ads logging                                         |
| `csai`       | `CsaiAdConfig`                 | —        | CSAI-specific options (takes precedence over flat fields)          |
| `ssai`       | `SsaiAdConfig`                 | —        | SSAI-specific options                                              |
| `hybrid`     | `HybridAdConfig`               | —        | Hybrid-specific options (`scteSource` + `resolveScteUrl` required) |

> **Backward compatibility:** All flat CSAI fields (`breaks`, `interceptPlayForPreroll`, `mountEl`, etc.) are still accepted at the top level. The `csai` sub-object takes precedence when both are present.

### `CsaiAdConfig`

All fields are optional. When provided under `csai`, these override the flat equivalents.

| Option                    | Type                                                          | Default                            | Description                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `breaks`                  | `AdsBreakConfig[]`                                            | `[]`                               | Ad breaks to schedule                                                                                                                                                                     |
| `interceptPlayForPreroll` | `boolean`                                                     | auto                               | Intercept the first `play()` to run a preroll. Defaults to `true` when a preroll break or VAST/VMAP source is configured                                                                  |
| `autoPlayOnReady`         | `boolean`                                                     | `false`                            | Play the pre-rolls as soon as the source loads, without waiting for a play gesture. The content plays after them, unless `resumeContent` is `false`                                       |
| `mountEl`                 | `HTMLElement`                                                 | —                                  | Container element for the ad overlay                                                                                                                                                      |
| `mountSelector`           | `string`                                                      | —                                  | CSS selector for the ad overlay container (used when `mountEl` is not provided)                                                                                                           |
| `companionContainer`      | `HTMLElement`                                                 | —                                  | Where companion banners are shown. Companions are only rendered when this or `companionSelector` is set. Without either, an ad whose companions are marked `required="all"` or `"any"` does not play |
| `companionSelector`       | `string`                                                      | —                                  | CSS selector for the companion container (used when `companionContainer` is not provided)                                                                                                 |
| `companionSlots` | `Record<string, HTMLElement \| string>` | — | Where companions with an `adSlotId` go, by that id: elements or CSS selectors. The others go to `companionContainer`. A companion wider than its slot is not shown |
| `nonLinearContainer`      | `HTMLElement`                                                 | —                                  | Where non-linear (overlay) ads are shown                                                                                                                                                  |
| `nonLinearSelector`       | `string`                                                      | —                                  | CSS selector for the non-linear container (used when `nonLinearContainer` is not provided)                                                                                                |
| `allowNativeControls`     | `boolean`                                                     | `false`                            | Show the browser's own controls on the ad video                                                                                                                                           |
| `resumeContent`           | `boolean`                                                     | `true`                             | Resume content playback after a non-postroll break ends. When no ad played, content the viewer started plays either way                                                                   |
| `preferredMediaTypes`     | `string[]`                                                    | `['video/mp4', 'video/webm', ...]` | Ordered list of media MIME types for selecting the ad media file. Types the browser cannot play are passed over; of the rest, the narrowest rendition at least as wide as the player wins |
| `breakTolerance`          | `number`                                                      | `0.25`                             | Seconds of tolerance when matching a midroll cue point to the current time                                                                                                                |
| `adSourcesMode`           | `'waterfall' \| 'playlist'`                                   | `'waterfall'`                      | How multiple sources in a break are handled. See below                                                                                                                                    |
| `omid`                    | `OmidConfig`                                                  | `{}`                               | OMID `accessMode` (`'limited'`, `'full'` opt-in, `'domain'`) and optional `contentUrl`                                                                                                    |
| `labels`                  | `{ skip?, advertisement?, adEnded?, closeAd? }`               | —                                  | Custom text for the skip button, ad labels and the non-linear close button                                                                                                                |
| `requestInterceptor`      | `(req: AdTagRequest) => AdTagRequest \| null \| Promise<...>` | —                                  | Called before every ad tag fetch; return `null` to suppress the request                                                                                                                   |
| `targeting`               | `Record<string, string>`                                      | —                                  | Fills `{KEY}` macros in tag URLs; unmatched entries become query parameters                                                                                                               |
| `userId`                  | `string \| (() => string \| Promise<string>)`                 | —                                  | Fills `{USER_ID}`, else appended as `ppid`                                                                                                                                                |
| `adTagResolver`           | `(ctx: AdTagResolverContext) => string \| Promise<string>`    | —                                  | Returns the tag URL to fetch; `''` skips the request                                                                                                                                      |
| `adBlockerFallback`       | `{ mode: 'skip' \| 'ssai' \| 'custom', breaks? }`             | —                                  | What to do when a VAST or VMAP request is blocked. See [Ad-blocker fallback](#ad-blocker-fallback)                                                                                        |
| `adRequestTimeout`        | `number` (ms)                                                 | `8000`                             | How long to wait for a VAST tag (wrappers included) or VMAP response, and for the ad tag hooks; `ads:error` with `reason: 'timeout'`. `0`: no limit                                       |
| `mediaLoadTimeout`        | `number` (ms)                                                 | `8000`                             | How long an ad's media file may take to load before it is abandoned with VAST error 402. `0`: no limit                                                                                    |
| `seekPastMidrolls`        | `'all' \| 'last'`                                             | `'all'`                            | Mid-rolls the viewer seeks or starts past: play every one, or only the latest (the others are marked played)                                                                              |
| `nonLinearMaxDuration`    | `number` (s)                                                  | `30`                               | Longest a non-linear ad stays up when its tag suggests longer                                                                                                                             |
| `simidMaxExtension`       | `number` (s)                                                  | `30`                               | Longest a SIMID creative can keep a linear ad up after its media ends. `0`: no limit                                                                                                      |
| `endCardDuration`         | `number` (s)                                                  | `10`                               | How long an end-card covers the player after its ad. `Infinity`: until the viewer closes it; `0`: shown beside the ad. See [End-cards](#end-cards)                                        |
| `eventSink`               | `(event: AdLifecycleEvent) => void`                           | —                                  | Receives structured lifecycle events (`request`, `impression`, `quartile`, `complete`, `skip`, `error`)                                                                                   |

### `SsaiAdConfig`

| Option      | Type                                | Description                                                                         |
| ----------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| `eventSink` | `(event: AdLifecycleEvent) => void` | Receives SSAI break lifecycle events                                                |
| `tracking`  | `SsaiTrackingConfig`                | Opt-in client-side ad-server beacons ([details](#client-side-beacons-ssaitracking)) |

The top-level `labels.advertisement` sets the ad label shown during an SSAI break.

### `HybridAdConfig`

Extends `CsaiAdConfig` with two required fields:

| Option           | Type                                                               | Description                                                                                                                        |
| ---------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `scteSource`     | `ScteSource`                                                       | Duck-typed reference to an engine that fires SCTE-35 cues (e.g. `HlsMediaEngine`). Must expose `onCue?: (cue: ScteOutCue) => void` |
| `resolveScteUrl` | `(cue: ScteOutCue) => string \| null \| undefined \| Promise<...>` | Maps a SCTE-35 OUT cue to a VAST tag URL. Return `null` or `undefined` to skip the cue                                             |

### `AdsBreakConfig`

| Field     | Type                                | Description                                                                                                                                                                                       |
| --------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`      | `'preroll' \| 'postroll' \| number` | When to play the break. Numbers are seconds from content start                                                                                                                                    |
| `source`  | `AdsSource`                         | Single VAST/NONLINEAR source. A VMAP document only works in the top-level `sources`                                                                                                               |
| `sources` | `AdsSource[]`                       | Multiple sources (used with `adSourcesMode`)                                                                                                                                                      |
| `id`      | `string`                            | Optional break ID. Breaks whose `id` contains `"bumper"` (case-insensitive) are treated as bumpers                                                                                                |
| `once`    | `boolean`                           | Default `true`: play this break only once per source. `false`: play it again each time the content reaches it: a mid-roll after a seek back, a pre-roll or post-roll when the content is replayed |

### `AdsSource`

```ts
type AdsSource = {
  type: 'VAST' | 'VMAP' | 'NONLINEAR';
  src: string; // URL or inline XML
};
```

### `adSourcesMode` explained

- **`'waterfall'`** (default): A single `AdsBreakConfig` has a `sources` array. The plugin tries each source in order and stops at the first success. An ad whose media fails to play is not a success. Use this for ad tag fallbacks.
- **`'playlist'`**: One `AdsBreakConfig` per source; each plays as a separate sequential break. Use this for pre-defined ad pods.

---

## Public API

### `AdsPlugin` methods

| Method                | Signature                                                    | Description                                                                          |
| --------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `setup`               | `setup(ctx: PluginContext): void`                            | Called by the plugin registry — not for direct use                                   |
| `playAds`             | `playAds(url: string): Promise<boolean>`                     | Trigger a one-off ad break from a VAST URL. Returns `true` if at least one ad played |
| `playAdsFromXml`      | `playAdsFromXml(xml: string): Promise<boolean>`              | Trigger a one-off break from inline VAST XML                                         |
| `requestSkip`         | `requestSkip(reason?: 'button' \| 'close' \| 'api'): void`   | Skip the currently playing ad                                                        |
| `getDueMidrollBreaks` | `getDueMidrollBreaks(t: number): AdsBreakConfig[]`           | Return all midroll breaks at or before `t` seconds                                   |
| `getDueMidrollBreak`  | `getDueMidrollBreak(t: number): AdsBreakConfig \| undefined` | Return the earliest unplayed midroll break at or before `t`                          |
| `destroy`             | `destroy(): void`                                            | Release all subscriptions and DOM state                                              |

### `installAds(Core)` and `extendAds(core, plugin)`

Two helpers expose `core.ads` and `core.playAds()` for UMD / imperative usage:

```ts
import { installAds, extendAds } from '@openplayerjs/ads';
import { Core } from '@openplayerjs/core';

// Adds Core.prototype.ads getter and Core.prototype.playAds() once.
installAds(Core);

// Wires a specific plugin instance to a player instance.
extendAds(core, adsPlugin);

// Now available on the instance:
core.playAds('https://example.com/vast.xml');
core.playAds('<VAST version="3.0">...</VAST>'); // XML is detected automatically
```

### Manual ad playback

```ts
// From a VAST URL:
const played = await adsPlugin.playAds('https://example.com/vast.xml');

// From inline VAST XML:
const played = await adsPlugin.playAdsFromXml('<VAST version="3.0">...</VAST>');

// Skip the current ad programmatically:
adsPlugin.requestSkip('api');
```

---


### Macros in ad requests

The player replaces the [VAST macros](https://interactiveadvertisingbureau.github.io/vast/vast4macros/vast4-macros-latest.html)
(`[PAGEURL]`) in the URLs of ad tags, of the wrappers after them and of VMAP schedules:

| Macro                                                                   | Value                                                                  |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `CACHEBUSTING`, `TIMESTAMP`, `TRANSACTIONID`                             | Made for each request; the wrappers of an ad share its `TRANSACTIONID` |
| `PAGEURL`, `DOMAIN`                                                      | The top-level page, without the fragment of its URL                    |
| `BREAKPOSITION`                                                          | `1` pre-roll, `2` mid-roll, `3` post-roll, `0` others                  |
| `MEDIAPLAYHEAD`, `CONTENTPLAYHEAD`, `CONTENTURI`                         | The content                                                            |
| `PLAYERSIZE`, `MEDIAMIME`, `VASTVERSIONS`, `APIFRAMEWORKS`, `EXTENSIONS` | What the player supports here                                          |
| `OMIDPARTNER`                                                            | When the OMID library is loaded                                        |
| `ADTYPE`, `SERVERSIDE`                                                   | `video`, `0`                                                           |

The others VAST has, such as `DEVICEIP`, `IFA` and `GDPRCONSENT`, become `-1`, "unknown". Fill those in yourself with
`requestInterceptor`. VMAP schedules only get those that do not depend on the player.

## Events

All ad events use the shared EventBus and can be subscribed via `core.on()` regardless of delivery mode (CSAI, SSAI, or Hybrid). There is no separate channel — one API for everything.

> **TypeScript:** the `ads:*` event payloads are not declared in `@openplayerjs/core` (the kernel stays agnostic of ad concerns). Importing `@openplayerjs/ads` augments core's `PlayerEventPayloadMap` via declaration merging, so `core.on('ads:break:start', cb)` is fully typed automatically — no extra setup.

```ts
const adsPlugin = new AdsPlugin({ ... });
const core = new Core(video, { plugins: [adsPlugin] });

core.on('ads:break:start', ({ id, kind, at }) => {
  console.log(`Ad break "${kind}" starting`);
});

core.on('ads:break:end', ({ id }) => {
  console.log('Ad break finished, content resuming');
});

core.on('ads:quartile', ({ breakId, quartile }) => {
  if (quartile === 50) analytics.track('midpoint', { breakId });
});

core.on('ads:error', ({ reason, error }) => {
  console.warn('Ad error:', reason, error);
});
```

> **`adsPlugin.bus`** wraps the same shared EventBus and accepts the same event names. It is available for backward compatibility but `core.on()` is the preferred API.

### `ended` means the content ended

A linear ad does not emit `ended` on the player's event bus, so `core.on('ended', …)` fires only for the content. For the
end of an ad or of its break, use `ads:ad:end` and `ads:break:end`:

```ts
core.on('ads:break:end', ({ kind }) => {
  if (kind === 'postroll') showRecommendations();
});
```

### Pausing while an ad loads

A pause made while an ad loads is kept: the ad starts paused, without an impression, until the viewer plays it. If no ad comes, the content stays paused. Playing again before the ad has loaded takes the pause back, so each click on the play button flips what will happen. `core.pause()` always pauses, however many times it is called.

While a post-roll loads the content has ended, so the play button offers to replay it. `core.pause()` makes the post-roll start paused.

### Event reference

| Event                         | Payload                                                          | When it fires                                                                                                                  |
| ----------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ads:requested`               | `string` (URL or `'[xml]'`)                                      | An ad tag request was sent                                                                                                     |
| `ads:loaded`                  | `{ break: { id, kind }, count }`                                 | VAST/VMAP parsed; ads are ready                                                                                                |
| `ads:break:start`             | `{ id, kind, at? }`                                              | An ad break is starting; content pauses                                                                                        |
| `ads:break:end`               | `{ id, kind, at? }`                                              | An ad break finished; content resumes                                                                                          |
| `ads:ad:start`                | `{ break: { id, kind }, index, sequence? }`                      | An individual ad started                                                                                                       |
| `ads:ad:end`                  | `{ break: { id, kind }, index, sequence? }`                      | An individual ad finished                                                                                                      |
| `ads:impression`              | `{ break: { id, kind }, index?, event? }`                        | First frame of an ad shown (with the VAST impression)                                                                          |
| `ads:quartile`                | `{ breakId, quartile: 0\|25\|50\|75\|100 }`                      | Playback reached 25 / 50 / 75 / 100 % (`0`: first frame, client-side ads only)                                                 |
| `ads:timeupdate`              | `{ break: { id, kind }, currentTime, remainingTime?, duration }` | Ad time updated                                                                                                                |
| `ads:duration`                | `{ break: { id, kind }, duration }`                              | Ad total duration became known                                                                                                 |
| `ads:skip`                    | `{ break: { id, kind } \| null, reason }`                        | Ad was skipped                                                                                                                 |
| `ads:clickthrough`            | `{ break: { id, kind }, url }`                                   | User clicked the ad                                                                                                            |
| `ads:pause`                   | `{ break: { id, kind } }`                                        | Ad was paused                                                                                                                  |
| `ads:resume`                  | `{ break: { id, kind } }`                                        | Paused ad was resumed                                                                                                          |
| `ads:mute`                    | `{ break: { id, kind } }`                                        | Ad was muted                                                                                                                   |
| `ads:unmute`                  | `{ break: { id, kind } }`                                        | Ad was unmuted                                                                                                                 |
| `ads:volumeChange`            | `{ break: { id, kind }, volume, muted }`                         | Volume changed during ad                                                                                                       |
| `ads:allAdsCompleted`         | `{ break: { id, kind } }`                                        | All scheduled breaks have finished                                                                                             |
| `ads:adblocker:ssai_fallback` | `{ break: { id, kind } }`                                        | Client-side ads were blocked; now SSAI                                                                                         |
| `ads:error`                   | `{ reason?, error?, message?, owner? }`                          | Error during request, parse, or playback (`reason`: `'timeout'`, `'media_timeout'`, `'media_error'`, `'required_companion'`, `'vmap_parse_failed'`, …) |

`kind` is `'preroll' | 'midroll' | 'postroll' | 'auto' | 'manual'` for CSAI/Hybrid, `'ssai'` for SSAI, or
`'interstitial'` for HLS Interstitials.

### `AdLifecycleEvent` (structured sink)

For server-side or analytics use, provide `eventSink` in the config:

```ts
new AdsPlugin({
  csai: {
    eventSink: (event) => {
      // event.type: 'request' | 'impression' | 'quartile' | 'complete' | 'skip' | 'error'
      // event.adId, event.breakId, event.contentSrc, event.elapsedSec, event.metadata
      fetch('/analytics', { method: 'POST', body: JSON.stringify(event) });
    },
  },
});
```

For client-side ads, `request` is each ad tag (`metadata.url`), `impression` and `quartile` (25/50/75/100) come once
per ad, `skip` when an ad is skipped, and `error` for each `ads:error`. `complete` comes once per break of linear ads, and only
if none of its ads was skipped or failed.

---

## Ad source modes — waterfall vs playlist

### Waterfall (default)

Try sources in order, stop at the first success:

```ts
new AdsPlugin({
  adSourcesMode: 'waterfall',
  breaks: [
    {
      at: 'preroll',
      sources: [
        { type: 'VAST', src: 'https://primary-ad-server.com/vast.xml' },
        { type: 'VAST', src: 'https://backup-ad-server.com/vast.xml' },
        { type: 'VAST', src: 'https://house-ad.com/vast.xml' },
      ],
    },
  ],
});
```

### Playlist

Play each source as its own sequential break:

```ts
new AdsPlugin({
  adSourcesMode: 'playlist',
  breaks: [
    { at: 'preroll', source: { type: 'VAST', src: 'https://ads.example.com/ad1.xml' } },
    { at: 'preroll', source: { type: 'VAST', src: 'https://ads.example.com/ad2.xml' } },
  ],
});
```

---

## Targeting, header bidding and user ID

Every VAST tag URL passes through `targeting`/`userId`, then `adTagResolver`, then `requestInterceptor`.
The VMAP document request itself does not.

```ts
new AdsPlugin({
  breaks: [{ at: 'preroll', source: { type: 'VAST', src: 'https://ads.example.com/vast?sec={section}' } }],
  targeting: { section: 'sports' },
  userId: () => getPublisherId(),
  adTagResolver: async ({ url, at }) => (await runAuction(url, at)) ?? url,
});
```

## Ad-blocker fallback

`adBlockerFallback` applies when a VAST tag or VMAP request is blocked on the client. A request that fails
at the network level is checked with a `no-cors` request to the same URL: a server that only lacks CORS
headers answers it and gets `ads:error` instead, as does a browser that is offline. HTTP error responses,
VAST parse errors and empty responses still emit `ads:error`. In a waterfall it applies only once the last
source is blocked too; in a group of mid-rolls, `custom` drops the rest of the group.

Some blockers answer ad tags with an empty VAST document instead of blocking them; that looks like an ad
server with no ad (`ads:error`, VAST 303), so the fallback cannot tell it apart.

- `{ mode: 'skip' }` skips the break without an error.
- `{ mode: 'custom', breaks }` replaces the schedule and plays the first of `breaks` immediately. For a
  blocked VMAP request, `breaks` become the schedule.
- `{ mode: 'ssai' }` stops client-side ads, emits `ads:adblocker:ssai_fallback` and watches for SSAI cues.

## `requestInterceptor` — modify or suppress ad tag requests

The returned `url` is requested with the returned `headers`. They go to that tag only, never to the tags of the
wrappers it returns, so a token stays with your ad server. An ad server on another origin has to allow them: the
browser asks it first (a CORS preflight), and it must answer with the names in `Access-Control-Allow-Headers`.
On a redirect to another origin, browsers drop `Authorization` but keep other headers.
The request for a VMAP document does not pass through here, but the tags of its breaks do.

```ts
new AdsPlugin({
  csai: {
    requestInterceptor: async (req) => {
      // Add targeting parameters to every ad request.
      const url = new URL(req.url);
      url.searchParams.set('cust_params', 'section=sports&user_id=abc123');
      return { ...req, url: url.toString() };
    },
  },
});

// Authenticate the request:
new AdsPlugin({
  csai: {
    requestInterceptor: (req) => ({ ...req, headers: { ...req.headers, Authorization: `Bearer ${getAdToken()}` } }),
  },
});

// Return null to suppress a request:
new AdsPlugin({
  csai: {
    requestInterceptor: (req) => {
      if (!hasAdConsent()) return null;
      return req;
    },
  },
});
```

---

## SIMID 1.2 — Interactive Ad Creatives

[SIMID](https://iabtechlab.com/standards/simid/) allows VAST creatives to render interactive overlays in an iframe alongside the ad video.

When a VAST response includes `<InteractiveCreativeFile apiFramework="SIMID">`, the plugin automatically:

1. Mounts the creative URL in a sandboxed `<iframe>` over the ad video.
2. Completes the SIMID 1.2 handshake (`createSession` → `SIMID:Player:init` → `SIMID:Player:startCreative`).
3. Keeps the creative in sync with playback (progress, pause, resume, volume, skip, stop).
4. Handles creative-initiated actions, replying to each one: play, pause, skip, stop, click-through, fullscreen (and leaving it), volume, resize and tracking URLs.

`requestNavigation` is rejected with error 1214, because the player reports `navigationSupport: 'adHandles'` and the creative opens its own landing page; use `clickThru` to have the player open it. A `requestFullscreen` while already in fullscreen, and a `requestExitFullscreen` while not, are rejected. A `fatalError` removes the creative, reports the VAST error and ends the ad, media included. Only messages sent by the creative's own iframe are accepted.

### Changing the ad's duration

The player tells a linear ad's creative `variableDurationAllowed: true`, so the creative may pause and resume the ad,
stop it, and change how long it lasts with `requestChangeAdDuration`. This is how extender and survey creatives keep
the ad on screen after its media ends.

- `duration` is the new length of the whole ad, in seconds. The request is resolved, the countdown shows the new
  length, and `ads:duration` reports it.
- When the media ends before that time, the ad stays up (over the last frame) until the time runs out. The ad then
  ends as usual: the creative is sent `adStopped`, and the break moves on.
- `duration: -2` means the length is unknown. The countdown is replaced by the time elapsed, and the ad stays up after
  its media ends until the creative sends `requestStop`.
- While the ad is held after its media, the media is not replayed. The play button, `core.pause()` and the
  creative's `requestPause` stop the countdown until `core.play()` or `requestPlay`; `ads:pause` and `ads:resume`
  report it. A `requestPlay` for a held ad that is not paused is rejected.
- A pause from the viewer or the page also stops the `simidMaxExtension` limit. A pause from the creative does not,
  so a creative cannot keep the ad up past the limit by pausing itself.
- The skip countdown carries on while the ad is held, so a `skipoffset` past the media's end still unlocks.
- `ads:timeupdate` follows the new duration, and keeps firing while the ad is held. With `-2` it has no
  `remainingTime`, and `duration` is the time the ad has run (at least the media's duration).
- A duration shorter than the media ends the ad when it is reached.
- The ad can outlast its media by `simidMaxExtension` seconds at most (default 30; `0` removes the limit). A longer
  duration is rejected with error 1202, and an ad of unknown length is ended by the player when the limit is reached.
- Any other value is rejected with error 1202.
- The VAST quartiles and `complete` follow the media, not the new duration. A skip, a `requestStop` or a creative
  `fatalError` still ends the ad at any time.

`adStopped` carries the SIMID stop code: `2` when the ad ran its course, `3` when the player ended it at `simidMaxExtension`, `4` after `requestStop`, `5` when a non-linear
ad's time is up, `0` when the ad's media failed. `SIMID_STOP_CODE` exports the values.

### Non-linear SIMID ads

A `<NonLinear apiFramework="SIMID">` whose `<IFrameResource>` is the creative runs over the playing content at the
`<NonLinear>` size, with the same handshake. `SIMID:Player:init` tells it how long it stays (`nonlinearDuration`, the
same 30-second cap) and that it draws its own close control (`closeButtonSupport: 'adHandles'`).

- `expandNonlinear` pauses the content, enlarges the creative to the video's size (no larger than the ad's `expandedWidth` and
  `expandedHeight`, then in the middle) and replies with its position and size. It fires the VAST 4 `adExpand` tracker and the older `expand`, and `adCollapse` and `collapse` later.
- `collapseNonlinear` puts it back and resumes the content if it was playing before (VAST `collapse` tracker). If the viewer resumes the content
  while the ad is expanded, the player collapses it, sending `SIMID:Player:collapseNonlinear` first.
- An expanded ad is not taken down when its time runs out: the time restarts when it collapses.
- In a `nonLinearContainer` / `nonLinearSelector` outside the player, expansion is refused.
- `requestStop` removes the ad after the creative is sent `adStopped`; a non-linear ad cannot be skipped. Clicks fire
  the `<NonLinearClickTracking>` URLs.

No configuration is required — SIMID is detected and managed automatically.

The iframe is sandboxed with `allow-scripts allow-same-origin allow-forms allow-popups`.

### Testing SIMID ads

```ts
new AdsPlugin({
  sources: [
    {
      type: 'VAST',
      src: `https://pubads.g.doubleclick.net/gampad/ads?iu=/21775744923/external/simid&sz=640x480&gdfp_req=1&output=vast&unviewed_position_start=1&env=vp&correlator=${Date.now()}`,
    },
  ],
});
```

---

## End-cards

A companion with `renderingMode="end-card"` covers the player once the video of its ad has ended, and the content waits.
It needs no `companionContainer`. It goes away when the viewer closes it or plays the content, or after
`endCardDuration` seconds (10 by default), and the ad's `closeLinear` trackers are then called. There is none after an ad
that was skipped or failed.

```ts
new AdsPlugin({ breaks, endCardDuration: 5 });
```

`Infinity` leaves it up until the viewer closes it. With `0` an end-card is shown beside the ad, like other companions.

## OMID — Open Measurement

[OMID](https://iabtechlab.com/standards/open-measurement-sdk/) enables third-party viewability and verification measurement.

### Setup

Download the OM SDK for web from [IAB Tech Lab](https://iabtechlab.com/standards/open-measurement-sdk/), host it, and load both of its scripts before the player:

```html
<script src="/omid/omweb-v1.js"></script>
<script src="/omid/omid-session-client-v1.js"></script>
```

The plugin reads `window.OmidSessionClient` at runtime. A script that cannot run is reported to
the vendor's `verificationNotExecuted` tracker (reason 2): when the library is absent or its service does not answer, and
for a resource that is no JavaScript or not made for OMID.

### How it works

Each ad with `<AdVerifications>` gets its own session, registered on the ad video. The verification scripts are handed to the OM SDK, which loads them; the player never adds them to your page. The plugin reports `loaded`, `impression`, `start`, `firstQuartile`, `midpoint`, `thirdQuartile`, `complete`, `pause`, `resume`, `skipped`, `volumeChange`, `bufferStart`/`bufferFinish` (the ad video stalls and recovers), `playerStateChange` (`fullscreen`/`normal`), `adUserInteraction` (`click` on the ad video, or on a SIMID click-through) and a `media` session error when the ad video fails, once the SDK has confirmed the session.

A non-linear ad is measured as a display ad, on its own element: only `loaded` and `impression` are reported, and the session ends when the ad goes away.

When the Session Client is on the page but cannot reach the service script, no session is started.

What the SDK is told about each ad:

| Field                    | Value                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Partner                  | `OpenPlayerJS` and the version of `@openplayerjs/ads` in use. Not an IAB-registered partner name.                                               |
| Creative type            | `audio` when the ad's media file is audio (`audio/*`), `htmlDisplay` for a non-linear ad, otherwise `video`.                                     |
| Impression type          | `beginToRender`.                                                                                                                                |
| Universal Ad ID          | The creative's first `<UniversalAdId>`, when it has a value and a registry.                                                                     |
| Content URL              | `omid.contentUrl`, only when you set it.                                                                                                        |
| `isAutoPlay` (`loaded`)  | `true` when playback started without the viewer (autoplay). Mid-rolls and post-rolls inherit how the content started; a new source starts over. |
| `isSkippable`/`position` | From the VAST `skipoffset` and the break (`preroll`, `midroll`, `postroll`, `standalone` for `playAds()`).                                      |

Custom reference data is not sent.

**Player controls over the ad.** The web OM SDK has no way to declare friendly obstructions (only the native SDKs do), so
anything drawn over the ad video counts against its viewability. The control bar auto-hides about 3 seconds after the ad
starts playing and comes back when the viewer moves the pointer or uses the keyboard, the same as for the content. It
hides even when a control has focus (for example after clicking the bar's play button); Tab brings it back. It stays up
while the ad is paused. The skip button and the ad's own labels stay on screen. Set `alwaysVisible` on the player UI only if you accept that cost.

### Options

```ts
new AdsPlugin({
  csai: {
    omid: {
      accessMode: 'limited', // 'limited' (default) | 'full' | 'domain' (treated as 'limited')
      contentUrl: 'https://example.com/videos/42', // optional
    },
  },
  sources: [{ type: 'VAST', src: '...' }],
});
```

- `contentUrl`: the URL that best represents the content shown with the ad. Not sent unless set. Leave out anything that
  identifies the viewer (query strings with user or session IDs, for example).
- `accessMode` applies to every verification script.
  - `limited` (default) runs them in a sandboxed cross-origin iframe.
  - `domain` is no longer supported by current OM SDK versions, which treat it as `limited`.
  - `full` is opt-in. **Security:** `full` runs every verification script in your page's own context. It can read and
    change the whole page: cookies the page can reach, form fields, the DOM, other scripts' data. Only use it when you
    trust every verification vendor in your ad tags, because the scripts come from the ad response, not from you.

---

## Architecture

`AdsPlugin` is a thin dispatcher. On `setup()` it selects the appropriate strategy:

```
AdsPlugin.setup()
  ├── adDelivery === 'ssai'   → new SsaiAdStrategy()
  ├── adDelivery === 'hybrid' → new HybridAdStrategy()   (extends CsaiAdStrategy)
  └── default ('csai')        → new CsaiAdStrategy()
```

Each strategy implements `AdSessionStrategy`:

```ts
type AdSessionStrategy = {
  readonly mode: AdDeliveryMode;
  init(ctx: PluginContext, config: AdsPluginConfig): void;
  destroy(): void;
  playAds?(url: string): Promise<boolean>;
  getDueMidrollBreaks?(t: number): AdsBreakConfig[];
  getDueMidrollBreak?(t: number): AdsBreakConfig | undefined;
  requestSkip?(reason?: 'button' | 'close' | 'api'): void;
};
```

All public methods on `AdsPlugin` delegate to the active strategy, so you can swap delivery modes without changing call sites.

---

## Dependencies

| Package                    | Type | Required version |
| -------------------------- | ---- | ---------------- |
| `@openplayerjs/core`       | peer | `>=3.0.0`        |
| `@dailymotion/vast-client` | dep  | `6.5.0`          |
| `@dailymotion/vmap`        | dep  | `3.3.3`          |

---

## Compatibility with iframe engines (YouTube, Vimeo, etc.)

`AdsPlugin` is designed for native `<video>`/`<audio>` content. Several gaps exist when used alongside iframe-based engines — ads + YouTube is not a supported combination yet:

- **`media.duration`**: midroll cue-point logic reads the native `<video>` duration directly, which is `NaN` for iframe engines.
- **`media.currentTime`**: preroll guards check native `currentTime`, which is always `0` for iframe engines.
- **`timeupdate` listener**: `bindBreakScheduler()` listens on the native DOM element, which never fires for iframe engines.
- **`play` capture listener**: `bindPrerollInterceptors()` uses a capture-phase listener on the native element that is never triggered for iframe engines.

---

## Code samples

Ready-to-run examples covering preroll, midroll, postroll, waterfall sources, VMAP, SSAI, and non-linear ads are available in the CodePen collection:

CodePen Collection: [https://codepen.io/collection/kkwgWj](https://codepen.io/collection/kkwgWj)

---

## License

MIT — see [LICENSE](../../LICENSE).
