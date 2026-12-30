# Spec checklist

What the specs ask of a player, and what OpenPlayerJS does. Checked on 30 December 2026 at commit `d514a283`,
with the fixes that came right after it.

- **Tested**: a test in this repo covers it.
- **Works**: seen working in Chromium or read in the code, but no test covers it.
- **Broken**: the player does not do what the spec says.
- **Not supported**: left out, because the spec makes it optional or on purpose.
- **Unknown**: not settled.

"Run by hand" means a throwaway test on Chromium, not kept in the repo.

| Spec | Rules | Tested | Works | Broken | Not supported | Unknown |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VMAP 1.0 | 19 | 16 | 0 | 1 | 2 | 0 |
| VAST 4.3 | 71 | 52 | 0 | 5 | 12 | 2 |
| HTML media (WHATWG) | 37 | 32 | 0 | 0 | 5 | 0 |
| YouTube IFrame API and player parameters | 28 | 18 | 1 | 0 | 9 | 0 |
| **Total** | 155 | 118 | 1 | 6 | 28 | 2 |

Some rows group several related rules, so the counts are a guide, not a score. Rules for ad servers, for server-side ad
insertion and for browsers themselves are left out.

Specs: [VMAP 1.0](https://iabtechlab.com/standards/video-multiple-ad-playlist-vmap/),
[VAST 4.3](https://iabtechlab.com/standards/vast/), [HTML media elements](https://html.spec.whatwg.org/multipage/media.html),
[YouTube IFrame API](https://developers.google.com/youtube/iframe_api_reference) and
[player parameters](https://developers.google.com/youtube/player_parameters).

## VMAP 1.0

| Rule | Section | Status | Evidence |
| --- | --- | --- | --- |
| Breaks at a time, a percentage and the end each play once | 2.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "offsets in time, percent and at the end each play their break once" |
| A break at `start` plays before any content | 2.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a break at start plays before any of the content" |
| Position offsets (`#1`) may be ignored; they are skipped, not played as pre-rolls | 2.3.1 | Tested | [ads.vmapSchedule.test.ts](../packages/ads/__tests__/ads.vmapSchedule.test.ts): "a break at an ad position (#n) is skipped, not played as a pre-roll" |
| A linear and a non-linear break at the same time both play | 2.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a linear and a non-linear break at the same time both play" |
| `linear,nonlinear`: falls back to a non-linear ad when there is no linear one | 2.4 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a break for linear,nonlinear takes a non-linear ad when there is no linear one" |
| Only the ad types of `breakType` are accepted | 2.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a VMAP break for non-linear ads does not play a linear one (201)" |
| `display` breaks (companions on their own) | 2.4 | Not supported | Reported as error 1003 |
| `repeatAfter` | 2.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "repeatAfter plays the break again after that much content" |
| `allowMultipleAds="false"` | 2.3.2 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "allowMultipleAds="false" plays one ad of a pod" |
| `followRedirects="false"` | 2.3.2 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "followRedirects="false" does not follow a wrapper" |
| Ads inside the VMAP (`VASTAdData`) | 2.3.2 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "ads inside the VMAP play" |
| `CustomAdData` and proprietary templates | 2.3.2 | Not supported | Reported as error 1005. A proprietary `AdTagURI` is tried as VAST |
| `breakStart` before the ads, `breakEnd` after them | 2.3.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "breakStart comes before the ads of a break, and breakEnd after them" |
| Non-linear breaks: `breakEnd` after the ad | 2.3.3 | **Broken** | `breakEnd` is sent as soon as the overlay is put up, before its impression. Run by hand |
| A break without an ad source is still tracked | 2.3.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a break without an ad source is still reported" |
| `error` when the ads of a break fail, for each failure | 2.3.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "the error of one ad of a pod is reported, though the others play" |
| Error macros | 2.5 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "[ERROR_CODE] and [ERROR_MESSAGE] are replaced" |
| Codes 1003 and 1005 for a break type or template the player does not support | 2.5 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "1003: a break type the player does not support" |
| An empty VMAP leaves the content alone | 2.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an empty VMAP leaves the content alone" |

## VAST 4.3

| Rule | Section | Status | Evidence |
| --- | --- | --- | --- |
| Older VAST versions play | 3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a VAST 2.0 ad plays" |
| Impressions of the ad and all wrappers are sent together | 2.3.4 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "every wrapper around an ad is sent its trackers" |
| `about:blank` impressions are ignored | 3.4.4 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an impression of about:blank is ignored" |
| A response with several stand-alone ads plays the next one, tracked, when the first is empty | 2.3.5 / 3.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "the next stand-alone ad plays, and is tracked, when the first has none to offer" |
| Only one of several stand-alone ads plays | 3.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "only one of several stand-alone ads plays" |
| An ad pod plays in sequence | 3.3.1 | Tested | [ads-formats.spec.ts](../e2e/ads-formats.spec.ts): "an ad pod plays its ads in sequence" |
| A stand-alone ad replaces a pod ad that fails | 3.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a stand-alone ad stands in for one of the pod that cannot be played" |
| The same with VAST given as text instead of a URL | 3.3.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a stand-alone ad beside a pod is left out too when the VAST is given as text" |
| Wrapper limit, error 302 | 2.3.5.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "302: wrappers without end" |
| Wrapper that fails or times out, error 301 | 2.3.6.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "301: the tag of a wrapper is not available" |
| No ad, error 303, once | 2.3.6.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "303: a response without an ad is reported once, and requested once" |
| Errors go to every wrapper | 2.3.5.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an ad that cannot be displayed is an error of each wrapper around it too" |
| `followAdditionalWrappers="false"` | 3.19 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "followAdditionalWrappers="false" allows no wrapper after the next" |
| Wrapper `allowMultipleAds` (default `false`) | 3.19 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a pod behind a wrapper with [] plays 0 ads" |
| `fallbackOnNoAd="false"`: goes on to the next ad of the pod | 3.19 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "fallbackOnNoAd="false" on a wrapper of a pod that gives no ad" |
| `fallbackOnNoAd="true"`: a stand-alone ad stands in | 3.19 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "fallbackOnNoAd="true" on a wrapper of a pod that gives no ad" |
| Click-through closest to the ad wins; all levels are tracked | 2.3.5.2 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "the click-through and the icon closest to the ad win" |
| Companion closest to the ad wins | 2.3.5.2 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "the companion of the ad is shown rather than that of its wrapper" |
| `CustomClick` | 3.10.3 | Not supported | No use of it in `packages/ads/src` |
| No supported media file, error 403 | 2.3.6.3 | Tested | [ads-vast-tracking.spec.ts](../e2e/ads-vast-tracking.spec.ts): "a VPAID-only ad reports error 403 and is passed over for the next ad of the pod" |
| Media file that cannot play, error 405 | 2.3.6.3 | Tested | [ads-vast-tracking.spec.ts](../e2e/ads-vast-tracking.spec.ts): "an ad video that cannot play reports error 405, and the content plays" |
| A missing media file is 401 | 2.3.6.3 | Not supported | Sent as 405: the browser does not say which of the two it was |
| Media file timeout, error 402 | 2.3.6.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "402: a media file that does not load in time" |
| An `InteractiveCreativeFile` that cannot run is error 409; the video plays | 2.4.3 | **Broken** | The video plays, but no error is sent, for a missing SIMID file or an unknown framework. Run by hand |
| SIMID creatives run with the video | 3.9.3 | Tested | [ads-delivery.spec.ts](../e2e/ads-delivery.spec.ts): "a creative can pause, resume and click through the ad" |
| SIMID creatives can extend the ad | 3.9.3 | Tested | [ads-simid-duration.spec.ts](../e2e/ads-simid-duration.spec.ts): "the extender creative keeps the ad up past its media, then the ad ends" |
| `interactiveStart` | 3.14.1 | Not supported | Never sent. VAST leaves the timing to the SIMID spec |
| VPAID | 2.4.3 | Not supported | On purpose: IAB has deprecated it |
| Closed captions of the ad | 3.9.4 | Tested | [ads-formats.spec.ts](../e2e/ads-formats.spec.ts): "ad captions are attached to the ad video" |
| `loaded`, before the impression | 3.14.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "loaded is sent, before the impression" |
| `start`, quartiles and `complete`, once each | 3.14.1 | Tested | [ads-formats.spec.ts](../e2e/ads-formats.spec.ts): "a VAST pre-roll sends each tracker once, then content plays" |
| `progress`, in time and percent | 3.14.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "progress is sent once at each offset, in time and percent" |
| `pause`, `resume`, `mute`, `unmute` | 3.14.1 | Tested | [ads-formats.spec.ts](../e2e/ads-formats.spec.ts): "pause, resume and mute during an ad are tracked" |
| `mute` only when the viewer did it | 3.14.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an ad the browser only starts without sound reports no mute" |
| `skip` and skip offsets | 3.8 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a skip offset in percent unlocks the skip button there" |
| `playerExpand`, `playerCollapse` | 3.14.1 | Tested | [ads-vast-tracking.spec.ts](../e2e/ads-vast-tracking.spec.ts): "entering and leaving fullscreen are tracked, in VAST 2/3 and VAST 4 terms" |
| `rewind` | 3.14.1 | Not supported | The viewer cannot move within an ad |
| `closeLinear`, `notUsed`, `otherAdInteraction` | 3.14.1 | Not supported | Never sent; the last two are optional |
| Macros in tracking URLs | 6 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "are replaced in tracking URLs" |
| Macros the player has no value for become `-1` | 6.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a macro the player has no value for becomes -1" |
| Macros in ad tag URLs | 6.1 | **Broken** | Only `[CACHEBUSTING]` and `[TIMESTAMP]` are replaced; `[PAGEURL]`, `[VASTVERSIONS]`, `[BREAKPOSITION]` go out as written. Run by hand |
| Which macros a player must fill in | 6 | Unknown | The list is on a separate IAB page that was not checked |
| Icons show with the ad and are tracked | 2.3.7 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an icon (AdChoices) is shown over the ad, and reported" |
| Icons are not requested early | 2.3.7.2 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "the image of an icon is not requested before it is due" |
| Icons of different programs do not overlap | 2.3.7.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "icons of different programs in the same corner do not overlap" |
| Of icons of one program, the closest to the ad shows | 2.3.7.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "the click-through and the icon closest to the ad win" |
| Icon clicks | 3.11.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an icon opens its page and tracks its click, which is no click on the ad" |
| Icon duration | 3.11.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an icon is gone after its duration" |
| `IconClickFallbackImages` | 3.11.6 | Not supported | Recommended, for platforms without HTML. Not read |
| Non-linear ads, for their suggested duration | 3.12 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a non-linear ad stays for its suggested duration, over content that plays on" |
| Non-linear clicks | 3.12.2 | Tested | [ads-formats.spec.ts](../e2e/ads-formats.spec.ts): "a non-linear ad overlays playing content and tracks its click" |
| `close` | 3.14.1 | Tested | [ads-vast-tracking.spec.ts](../e2e/ads-vast-tracking.spec.ts): "the close button removes the overlay, tracks close and leaves the content playing" |
| Non-linear errors 502 and 503 | 2.3.6.3 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "503: a non-linear ad in no supported format" |
| Non-linear ads that expand over the content | 3.12.1 | Tested | [ads-simid-nonlinear.spec.ts](../e2e/ads-simid-nonlinear.spec.ts): "expanding pauses the content and covers the video; collapsing resumes it" |
| `adExpand`, `adCollapse` | 3.14.1 | **Broken** | Sent under the VAST 3 names `expand` and `collapse`, and as `playerExpand`, which is wrong here. From the code (`setExpand()` of vast-client), not run |
| `overlayViewDuration` | 3.14.1 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "overlayViewDuration says how long an overlay was up" |
| `acceptInvitation`, `minimize` | 3.14.1 | Not supported | Never sent |
| Scaling and expanded sizes of non-linear ads | 3.12.1 | Not supported | `scalable`, `maintainAspectRatio`, `expandedWidth` and `expandedHeight` are not read |
| Companions show with the ad, are tracked and clickable | 3.13 | Tested | [ads-formats.spec.ts](../e2e/ads-formats.spec.ts): "a companion banner shows beside a linear ad and tracks its click" |
| Companions go with their ad | 3.13 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "a companion is taken down with its ad" |
| `required="all"` and `"none"` | 3.13 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "required="all": an ad whose companion cannot be shown is an error, and does not play" |
| Companion `AltText` | 3.13.2 | **Broken** | The image has no `alt`. Run by hand |
| Errors 601, 603, 604 of companions | 2.3.6.3 | **Broken** | Never sent; only 602 is. From the code |
| `renderingMode="end-card"` | 3.13.1 | Not supported | Shown beside the ad like any other. VAST leaves supported modes to the player |
| `adSlotId`, best-fitting companion size | 3.13.1 | Not supported | Not read |
| Verification scripts run through OMID | 3.17 | Tested | [ads-omid.spec.ts](../e2e/ads-omid.spec.ts): "an ad is reported to the SDK from session start to finish" |
| A script that is not run is reported, reason 2, for the ad and its wrappers | 3.17.4 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "VAST — a verification script that is not run is reported, with reason 2" |
| Reasons 1 (refused) and 3 (failed to load) | 3.17.4 | Unknown | The player only sends reason 2. Whether the OMID SDK sends reason 3 itself was not checked |
| OMID for non-linear ads | 3.17 | Not supported | Reported as not run: covered by `ads-iab.spec.ts` |
| `ViewableImpression` | 3.5 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an ad on screen is reported as Viewable" |
| `BlockedAdCategories`, error 205 | 3.19.2 | Tested | [ads-iab.spec.ts](../e2e/ads-iab.spec.ts): "an ad of a category its wrapper blocks does not play (205)" |

## HTML media (WHATWG)

What the browser does without the player, such as decoding and buffering, is left out.

| Rule | Section | Status | Evidence |
| --- | --- | --- | --- |
| `<source>`: a `media` query that does not match is passed over | 4.8.8 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a <source> whose media query does not match is passed over" |
| `<source>`: an unsupported type is passed over | 4.8.11.5 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a <source> of a type the browser cannot play is passed over without a request" |
| A `<source>` added late is used by `play()` | 4.8.11.5 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a <source> added after the player is used by play()" |
| Files without extension or type play | 4.8.11.5 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a file without an extension or a type attribute plays" |
| `blob:` URLs | 4.8.11.2 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a blob: URL plays" |
| `srcObject` | 4.8.11.2 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a MediaStream in srcObject plays" |
| Next source when one fails; `error` when all do | 4.8.11.5 | Tested | [source-fallback.spec.ts](../e2e/source-fallback.spec.ts): "error event fires when all sources fail" |
| `preload="none"` requests nothing | 4.8.11.5 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "preload="none" requests nothing until playback, and has no duration" |
| Media fragments (`#t=`) of files | 4.8.11.5 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a media fragment starts and pauses the playback at its times" |
| Media fragments of HLS: start | 4.8.11.5 | Tested | [media-hls.spec.ts](../e2e/media-hls.spec.ts): "a media fragment starts a stream at its time, as it does a file" |
| Media fragments of HLS: end | 4.8.11.5 | Tested | [media-hls.spec.ts](../e2e/media-hls.spec.ts): "a media fragment pauses a stream once at its end, as it does a file" |
| `poster`, `crossorigin` | 4.8.8 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "poster and crossorigin are kept" |
| `loop` | 4.8.11.8 | Tested | [usage-sources.spec.ts](../e2e/usage-sources.spec.ts): "HLS loop" |
| `autoplay`, and `pause()` calling it off | 4.8.11.8 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a pause() while the file loads calls autoplay off" |
| `play()` is rejected when blocked | 4.8.11.8 | Tested | [core.player.play.test.ts](../packages/core/__tests__/core.player.play.test.ts): "rejects when the browser blocks playback" |
| `play()` is rejected when nothing can play | 4.8.11.8 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "play() is rejected for a file that cannot be played" |
| `play()` is rejected with `AbortError` when `pause()` or a new source interrupts it | 4.8.11.8 | Not supported | On purpose, it resolves: `core.player.play.test.ts`, "does not reject when a pause or a new source interrupts it" |
| `play()` at the end starts over | 4.8.11.8 | Tested | [media-hls.spec.ts](../e2e/media-hls.spec.ts): "a seek past the end ends the stream, and play starts it over" |
| Events once each, in order | 4.8.11.16 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "the player reports what the element does, once and in the same order" |
| `loadeddata`, `canplay`, `canplaythrough`, `progress`, `suspend`, `emptied`, `resize` on the player | 4.8.11.16 | Not supported | Only on the element. Run by hand |
| `duration`, and `Infinity` for live | 4.8.11.6 | Tested | [media-hls.spec.ts](../e2e/media-hls.spec.ts): "an EVENT playlist is live until EXT-X-ENDLIST, then has a duration and an end" |
| Seeks past either end stop there | 4.8.11.9 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a seek past either end stops at that end" |
| A seek while paused stays paused | 4.8.11.9 | Tested | [media-hls.spec.ts](../e2e/media-hls.spec.ts): "a seek while paused shows the new position, and stays paused" |
| A position set before the media loads is used | 4.8.11.6 | Tested | [usage-sources.spec.ts](../e2e/usage-sources.spec.ts): "preload none with a start time" |
| `fastSeek()`, `getStartDate()`, audio and video track lists | 4.8.11.6 | Not supported | Only on the element |
| `playbackRate`, and speeds the browser refuses | 4.8.11.8 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "a speed the browser refuses leaves the speed as it is" |
| Speed 0 holds the picture without pausing | 4.8.11.8 | Tested | [media-hls.spec.ts](../e2e/media-hls.spec.ts): "speed 0 holds a stream without pausing it" |
| `defaultPlaybackRate` | 4.8.11.8 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "defaultPlaybackRate is the speed a file starts at" |
| `muted` attribute | 4.8.11.13 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "the muted attribute starts the player muted, and unmuting works" |
| A volume outside 0 to 1 throws | 4.8.11.13 | Not supported | On purpose, it is brought into range (`clamp01` in core) |
| Values that are not numbers | 4.8.11.6 | Tested | [core.player.htmlConformance.test.ts](../packages/core/__tests__/core.player.htmlConformance.test.ts): "a position, volume or speed that is not a number is ignored" |
| Media removed from the page pauses, and the player says so | 4.8.11.8 | Tested | [media-hls.spec.ts](../e2e/media-hls.spec.ts): "a stream removed from the page pauses, and the player says so" |
| Captions: `default` track shows | 4.8.11.11 | Tested | [captions.spec.ts](../e2e/captions.spec.ts): "captions are active by default (aria-pressed="true") when track has "default" attribute" |
| Captions: choosing a track, or none | 4.8.11.11 | Tested | [captions.spec.ts](../e2e/captions.spec.ts): "Captions submenu lists available tracks and Off option" |
| Description, chapter and metadata tracks are not shown as captions | 4.8.11.11 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "tracks of descriptions, chapters and metadata are not shown as captions" |
| A menu for descriptions and chapters | 4.8.11.11 | Not supported | Left to the page |
| The element can be used directly | 4.8.11 | Tested | [media-html.spec.ts](../e2e/media-html.spec.ts): "what the page does to the element directly shows in the player" |

## YouTube IFrame API and player parameters

The tests use a stand-in for the API. Rows marked † were also checked on the real YouTube player.

| Rule | Section | Status | Evidence |
| --- | --- | --- | --- |
| Video URLs, `youtu.be`, embeds, Shorts and IDs | Loading | Tested | [youtube.engine.test.ts](../packages/youtube/__tests__/youtube.engine.test.ts): "parses /shorts/ path" |
| `playVideo`, `pauseVideo` and their states | Playback | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "buffering in the middle is `waiting` then `playing`, not another `play`" |
| Replay after the end † | Playback | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "no pause is reported, and play() waits for playback" |
| `seekTo` while paused | Playback | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "a seek while paused stays paused" |
| `seekTo` from the end stays paused † | Playback | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "a seek back from the end stays paused there, and play goes on from it" |
| `stopVideo` | Playback | Not supported | The player is destroyed when the source changes |
| `setVolume` (0 to 100), `mute`, `unMute` | Volume | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "mute and volume are separate, and reach YouTube on its 0 to 100 scale" |
| `setPlaybackRate`, and the speed YouTube chose instead † | Speed | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "a speed that is not available gives the one YouTube chose" |
| `getAvailablePlaybackRates` | Speed | Not supported | The menu may offer speeds the video does not have; the real one is then shown |
| `setSize` | Size | Not supported | The iframe fills the player by CSS |
| A player of at least 200 by 200 px | Requirements | Not supported | Left to the page; not checked or warned about |
| Playlists, `list`, `listType`, `playlist` | Lists | Not supported | Such URLs are left to the next source |
| Previous, next, shuffle | Lists | Not supported | No playlists |
| `getVideoLoadedFraction` | Status | Not supported | The progress bar shows no buffered part |
| `onError` 2, 5, 100, 101, 150 | Events | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "error ${code} is reported, and the player offers to play again" |
| `onError` 153 | Events | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "error 153, sent when YouTube cannot identify the page, is reported" |
| `onAutoplayBlocked` † | Events | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "play() is rejected when the browser blocks it, as with a file" |
| `onPlaybackRateChange` | Events | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "the speed chosen before the video is ready is applied" |
| `onPlaybackQualityChange` and quality functions | Events | Not supported | YouTube no longer lets the page choose |
| Live videos | Status | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "a live stream is live" |
| `start` and `t` | Parameters | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "starts at its time" |
| `end` † | Parameters | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "end: an embed link stops at its end time, counted from the start of the video" |
| `loop` attribute † | Parameters | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "a video with the loop attribute starts over at its end" |
| `hl`, `cc_lang_pref` in a link | Parameters | Tested | [youtube.lifecycle.test.ts](../packages/youtube/__tests__/youtube.lifecycle.test.ts): "asks for interface language es and captions in fr" |
| `loop=1`, `autoplay` in a link | Parameters | Not supported | Use the `loop` and `autoplay` attributes of the `<video>` element |
| `origin` is sent † | Parameters | Works | YouTube's API adds it itself, so the stand-in cannot test it. Run by hand |
| Privacy-enhanced host | Parameters | Tested | [youtube-api.spec.ts](../e2e/youtube-api.spec.ts): "noCookie uses the privacy-enhanced host" |
| Captions: list, choose, turn off | Undocumented | Tested | [youtube.lifecycle.test.ts](../packages/youtube/__tests__/youtube.lifecycle.test.ts): "can each be selected, and the choice is remembered" |
