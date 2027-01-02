# Changelog

## [@openplayerjs/ads@3.8.3](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/ads%403.8.3) (2027-01-02)

_January 2, 2027_

### `@openplayerjs/ads@3.8.3`

#### Bug Fixes

- **[ads]** wait for playback before a hybrid cue at the start of the content ([#797](https://github.com/openplayerjs/openplayerjs/pull/797)) @rafa8626

## [@openplayerjs/ads@3.8.2](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/ads%403.8.2) (2027-01-01)

_January 1, 2027_

### `@openplayerjs/ads@3.8.2`

#### Bug Fixes

- **[ads]** send the headers of requestInterceptor with the ad tag ([#796](https://github.com/openplayerjs/openplayerjs/pull/796)) @rafa8626

## [@openplayerjs/ads@3.8.1](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/ads%403.8.1) (2027-01-01)

_January 1, 2027_

### `@openplayerjs/ads@3.8.1`

#### Bug Fixes

- **[ads]** report the last quartile of an SSAI break that its IN cue ends ([#795](https://github.com/openplayerjs/openplayerjs/pull/795)) @rafa8626

## [@openplayerjs/hls@3.8.1](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/hls%403.8.1) (2027-01-01)

_January 1, 2027_

### `@openplayerjs/hls@3.8.1`

#### Bug Fixes

- **[hls]** keep the SCTE-35 and ID3 cues that hls.js 1.7 loses ([#795](https://github.com/openplayerjs/openplayerjs/pull/795)) @rafa8626

## [3.8.0](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.8.0) (2026-12-31)

_December 31, 2026_

### `@openplayerjs/core@3.8.0`

#### Breaking Changes

- **[core]** report blocked playback, isolate plugin errors and fix early readiness ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - **Breaking:** play() resolves once playback starts instead of when the metadata is known, and rejects with NotAllowedError when the browser blocks it. Errors thrown by listeners and plugins go to window.onerror instead of the caller of emit(), registerPlugin() or the constructor. Setting src to an empty value unloads the media and emits source:set with an empty string.
  - play() rejects when the browser blocks it or the provider throws
  - whenReady() no longer resolves on a waiting or pause before the metadata
  - errors in listeners, setup() and onEvent() no longer interrupt the player
  - onEvent() hears every event on the bus, media events included
  - determineAutoplaySupport() answers with preload="none"
  - iframe engines stay ended when the provider reports the pause sent at the end, and a seek that throws no longer leaves them seeking
  - &lt;source> elements without a URL are skipped
  - an empty src unloads the media
  - destroy() runs once
  - isMobile() recognizes iPads that ask for desktop websites

#### Features

- **[core]** send the loading events of the media element ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[core,player,youtube]** show what YouTube has loaded, offer only its speeds, and shuffle playlists ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[core,player,hls,ads]** keep a pause made while media or an ad loads ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - an ad paused while it loads starts paused, without an impression until it is played; without an ad, the content stays paused
  - a pause before HLS media is attached calls autoplay off
  - iframe engines report `paused` as false right after play(), so a second click while the provider loads pauses
  - setPlaybackHold() and getPlaybackHold() in core tell the UI whether media that a plugin holds is to play

#### Bug Fixes

- **[core]** end isLive with the event, list tracks of native HLS and keep a speed set during an ad ([#793](https://github.com/openplayerjs/openplayerjs/pull/793)) @rafa8626
  - isLive goes back to false when an infinite duration becomes finite, as when a live event played by the browser's own HLS is over
  - the native engine emits texttrack:listchange for tracks that the browser adds or removes, so that subtitles inside a stream bring up the captions button
  - a speed set while an ad has the playback lease is no longer dropped by a volume change
- **[core]** apply startTime to a source set on the player ([#793](https://github.com/openplayerjs/openplayerjs/pull/793)) @rafa8626
- **[core]** follow HTML media rules for sources, values and iframe seeks ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[core,player]** honor an early pause and follow HTML media rules for iframe seeks ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
  - pause() before anything has loaded calls autoplay off, also the muted one of the UI
  - destroy() gives the autoplay attribute back
  - iframe engines: a seek while paused sends no waiting or second pause, a seek back from the end stays paused, and a speed set while paused is read back
- **[core]** retry a failed file on play, keep media playing on takeover and restore sources on destroy ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - play() after a media error loads the source again
  - a &lt;video> that already plays goes on playing when a player is created on it
  - destroy() puts the player's sources back when the engine left the element empty, so that the page can create a player on it again
  - giving back the playback lease no longer seeks when the position is unchanged: Firefox reported the end of ended content twice
  - a loop in WebKit that sends no `seeked` no longer stays seeking
  - a late `loadstart` of the media no longer replaces the error state

### `@openplayerjs/player@3.8.0`

#### Features

- **[core,player,youtube]** show what YouTube has loaded, offer only its speeds, and shuffle playlists ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[core,player,hls,ads]** keep a pause made while media or an ad loads ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - an ad paused while it loads starts paused, without an impression until it is played; without an ad, the content stays paused
  - a pause before HLS media is attached calls autoplay off
  - iframe engines report `paused` as false right after play(), so a second click while the provider loads pauses
  - setPlaybackHold() and getPlaybackHold() in core tell the UI whether media that a plugin holds is to play

#### Bug Fixes

- **[core,player]** honor an early pause and follow HTML media rules for iframe seeks ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
  - pause() before anything has loaded calls autoplay off, also the muted one of the UI
  - destroy() gives the autoplay attribute back
  - iframe engines: a seek while paused sends no waiting or second pause, a seek back from the end stays paused, and a speed set while paused is read back
- **[player]** fix autoplay sound, source changes, keyboard focus and fullscreen events ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - autoplay gets its sound back where the browser allows it, and also when even muted playback is blocked, so that pressing Play is not silent
  - a new or cleared source brings back the center button and the control bar, ends the loader and resets the times
  - starting playback from the center button keeps focus in the player
  - Home and End on the volume slider set the volume instead of seeking
  - arrows, Home and End move through the open settings menu, whose choices are now `menuitemradio`
  - ad progress no longer dispatches `fullscreenchange` on the document, and a page that is itself in fullscreen no longer resizes the player
  - the captions button hides when the caption provider has no tracks
  - a play control added during playback offers to pause
  - a settings control destroyed with its menu open can be used again
  - the progress bar shows for ads over streams that were live from the start
  - numeric strings in `width` and `height` are pixels
  - pause() and addElement() before init() say what went wrong
- **[player]** offer to play after a failure and keep the menu and buttons inside small players ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - the play buttons, controls and loader reflect a source that failed, a player created on media that plays, and content that ended before a post-roll
  - a press on a control that is released over the video no longer toggles playback
  - the settings menu scrolls instead of reaching out of the player, and the volume slider gives way in a narrow one
  - destroy() in fullscreen takes op-fullscreen__on off the page

### `@openplayerjs/hls@3.8.0`

#### Features

- **[core,player,hls,ads]** keep a pause made while media or an ad loads ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - an ad paused while it loads starts paused, without an impression until it is played; without an ad, the content stays paused
  - a pause before HLS media is attached calls autoplay off
  - iframe engines report `paused` as false right after play(), so a second click while the provider loads pauses
  - setPlaybackHold() and getPlaybackHold() in core tell the UI whether media that a plugin holds is to play

#### Bug Fixes

- **[hls]** recover from seeks that WebKit never finishes ([#793](https://github.com/openplayerjs/openplayerjs/pull/793)) @rafa8626
- **[hls]** start at the time of a media fragment in the source ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[hls]** pause a stream at the end of its media fragment ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[hls]** resume after a network failure and play interstitials with preload="none" in WebKit ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - after a fatal network error, play() loads again from where it stopped, and so does the player by itself, once, when it runs out of buffer
  - seek events left over from before the load no longer keep hls.js from starting its interstitial schedule, nor load despite preload="none"
  - live streams are shown as live before they play

#### Tests

- **[hls,youtube]** remove two timing races that fail the WebKit e2e run ([#793](https://github.com/openplayerjs/openplayerjs/pull/793)) @rafa8626

### `@openplayerjs/ads@3.8.0`

#### Breaking Changes

- **[ads]** keep the end of an ad apart from the end of the content ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - **Breaking:** a linear ad no longer emits `ended` on the player's event bus when it finishes or is skipped, so `ended` means that the content ended. Use `ads:ad:end` for the end of an ad and `ads:break:end` for the end of a break. To run something after a post-roll, listen to `ads:break:end` with the kind `postroll`: `ended` now comes only once, before the post-roll. An ad that is skipped or fails after its first frame emits `pause`.
  - after a post-roll the player state is `ended` again
  - content that ends while a mid-roll loads or plays no longer starts over, and still gets its post-roll
  - playAds() on ended content no longer starts it over
  - content replayed while its post-roll loads goes on afterwards
  - an ad the viewer paused stays paused on return to the tab
  - a deferred VMAP loads with interceptPlayForPreroll: false, and clearing the source no longer requests it
  - ad tag hooks that never settle time out after adRequestTimeout
  - the ad-blocker fallback reports whether its ad really played
  - one non-linear ad is shown per creative, and only one the player can display
  - pod ads keep document order when sequence numbers are equal or missing
  - HLS ads are recognised by MIME type when the URL has no .m3u8
  - ad captions are recognised by fileType and by .vtt URLs with a query
  - a percentage skip offset can't be used before the duration is known
  - SSAI breaks are followed again after a source change in the middle of a seek

#### Features

- **[ads]** track stand-alone ads, and support viewability, blocked categories and overlay view time ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
  - a stand-alone ad after an empty one plays with its trackers
  - the companion closest to the ad is shown, not the outermost wrapper's
  - VAST given as text no longer plays the stand-alone ad after the pod
  - a VMAP break for non-linear ads takes no linear one (201)
  - fallbackOnNoAd is followed for the wrappers of a pod
- **[ads]** fill in more request macros, add companion slots, and report what could not run ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
  - Verification scripts OMID cannot run are reported with reason 2: no answer from its service, another framework, or no JavaScript. The script is found beside other resources, and one made for browsers comes first.
  - 409 when an interactive creative never starts, sent once the media has ended.
  - Companion errors 601, 603 and 604, alternative text, and the companionSlots option.
  - expand and collapse of non-linear ads are tracked, and the end of the break waits for them to be gone.
- **[ads]** add end-cards, best-fitting companions, scaling and OMID for non-linear ads ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[core,player,hls,ads]** keep a pause made while media or an ad loads ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
  - an ad paused while it loads starts paused, without an impression until it is played; without an ad, the content stays paused
  - a pause before HLS media is attached calls autoplay off
  - iframe engines report `paused` as false right after play(), so a second click while the provider loads pauses
  - setPlaybackHold() and getPlaybackHold() in core tell the UI whether media that a plugin holds is to play

#### Bug Fixes

- **[ads]** follow VAST 4.3 and VMAP 1.0 for breaks, requests, tracking and icons ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[ads]** follow VAST 4.3 and VMAP 1.0 for errors, stand-alone ads, companions and icons ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
  - VMAP error trackers get [ERROR_CODE] and [ERROR_MESSAGE], also when other ads of the break played
  - VMAP breaks at zero are pre-rolls
  - a stand-alone ad replaces an ad of a pod that failed
  - an ad whose required companions cannot be shown does not play (602)
  - icons are requested when due, and do not overlap
  - verificationNotExecuted is sent for non-linear ads
  - an ad muted by the player itself is not reported as muted
- **[ads]** replace pod ads without supported media and report every error to VMAP ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
  - a stand-alone ad takes the place of an ad of a pod that has no supported media (403)
  - VMAP error trackers are sent for each error of a break, with the code its VAST ad got
- **[ads]** keep a pause made just as a held SIMID ad's media ends ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626

#### Tests

- **[repo,ads]** mute the HLS audio test for CI and cover icon placement and VMAP repeats ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626

### `@openplayerjs/youtube@3.8.0`

#### Features

- **[youtube]** pass on the languages a link asks for ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[youtube]** add playlists behind an option, and tell YouTube the origin of the page ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[core,player,youtube]** show what YouTube has loaded, offer only its speeds, and shuffle playlists ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626

#### Bug Fixes

- **[youtube]** start at the time in the link and support loop ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[youtube]** support the end of embed links and settle play() with what YouTube does ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[youtube]** report no pause when a video plays again after its end ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626

#### Tests

- **[hls,youtube]** remove two timing races that fail the WebKit e2e run ([#793](https://github.com/openplayerjs/openplayerjs/pull/793)) @rafa8626

### General

#### Documentation

- **[repo]** update the spec checklist ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626

#### Chores

- **[deps]** auto-resolve dependency-audit findings ([#793](https://github.com/openplayerjs/openplayerjs/pull/793)) @rafa8626
  - ws 8.23.2 → 8.23.4 (https://github.com/advisories/GHSA-8862-65x6-997w) via 'ws@>=8.0.0 <8.23.4': 8.23.4
  - ws 8.23.2 → 8.23.4 (https://github.com/advisories/GHSA-25qv-j4h4-x525) via 'ws@>=8.0.0 <8.23.4': 8.23.4
- **[deps]** override ws to 8.23.2 to fix two high advisories ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[deps]** 7 development dependency updates ([commits](https://github.com/openplayerjs/openplayerjs/compare/%40openplayerjs%2Fyoutube%403.7.1...59105ae4b05df7221e385738e1147abcf13c935e))

#### Tests

- **[repo]** cover W3C media, IAB ads and YouTube IFrame API behavior in e2e ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[repo]** cover more W3C media, IAB ads and YouTube IFrame API behavior in e2e ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[repo]** cover YouTube replays and unsupported pod ads in e2e ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[repo]** cover the remaining spec rules in e2e and add the spec checklist ([#789](https://github.com/openplayerjs/openplayerjs/pull/789)) @rafa8626
- **[repo]** escape the JSON put into inline scripts of e2e pages ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626
- **[repo]** keep e2e tests independent of audio output, browser captions and slow clicks ([#788](https://github.com/openplayerjs/openplayerjs/pull/788)) @rafa8626

## [3.7.1](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.7.1) (2026-12-24)

_December 24, 2026_

### `@openplayerjs/core@3.7.1`

#### Bug Fixes

- **[core,hls]** fix source switching, playback state after seeks and errors, and readiness ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
  - Unload the native source when the player moves on. It kept playing behind an iframe engine, or when nothing could play the new source, and with preload="none" the same src was never loaded again.
  - Go back to playing or paused after a seek, and ignore seeks while loading, which made whenReady() resolve early for iframe engines with a start time.
  - Keep the error state when Chromium sends `pause` after the `error`.
  - Settle whenReady() and play() for the current load: reject after a late error and on destroy(), and wait for the next source on fallback.
  - Read sources again when there were none before, report an attach() that throws, and survive a detach() that throws.
  - Settle determineAutoplaySupport() behind iframe engines, run one probe at a time, and do not pause playback requested meanwhile.
  - Report one error for several unplayable sources set together, reset the duration with the source, and detect the type of relative URLs.
  - Forward the MediaError of native media events, also through the HLS engine.
  - Handle iframe adapters that reject a seek or a pause, or report the end twice.
- **[core,hls]** end HLS ads that cannot go on, and keep the ad clock off the player ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
  - An HLS ad creative that hls.js gives up on fires `error` on its &lt;video>, so the ads plugin ends it instead of leaving the content paused for good.
  - A media error during an interstitial fails that asset instead of freezing the ad and reporting the content as broken, which made source fallback drop it.
  - volumechange and ratechange no longer overwrite the position and duration of the content with those of an interstitial.
- **[core]** give ogg video and 3gp sources a type browsers accept ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
- **[core]** leave the media alone when destroyed during autoplay detection ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

### `@openplayerjs/player@3.7.1`

#### Bug Fixes

- **[player]** fix keyboard, captions, settings, progress and teardown bugs ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
  - Keyboard: stepping the volume down reaches 0 and mutes, volume down keeps a muted player muted, left and right on the volume slider change the volume, keys on the progress bar respect allowSkip and allowRewind, < and > are ignored during ads, and a held key plays, pauses or mutes once.
  - Progress: ignore the slider until the duration is known, and show what is buffered again. Drop loading styles nothing could trigger.
  - Settings and captions: closing the menu keeps focus in the player, and Off in the menu remembers the track.
  - Teardown: destroy() restores the media element, and a control that throws does not stop the others from cleaning up.
  - Styles: icons are visible in light high-contrast mode, and live streams have no stray time separator.
  - UMD: register config.plugins along with the detected plugins.
- **[player]** keep the speed during HLS interstitials and show the buffer before playback ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

#### Tests

- **[ads,player,hls]** cover the review fixes in real browsers ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

### `@openplayerjs/hls@3.7.1`

#### Bug Fixes

- **[core,hls]** fix source switching, playback state after seeks and errors, and readiness ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
  - Unload the native source when the player moves on. It kept playing behind an iframe engine, or when nothing could play the new source, and with preload="none" the same src was never loaded again.
  - Go back to playing or paused after a seek, and ignore seeks while loading, which made whenReady() resolve early for iframe engines with a start time.
  - Keep the error state when Chromium sends `pause` after the `error`.
  - Settle whenReady() and play() for the current load: reject after a late error and on destroy(), and wait for the next source on fallback.
  - Read sources again when there were none before, report an attach() that throws, and survive a detach() that throws.
  - Settle determineAutoplaySupport() behind iframe engines, run one probe at a time, and do not pause playback requested meanwhile.
  - Report one error for several unplayable sources set together, reset the duration with the source, and detect the type of relative URLs.
  - Forward the MediaError of native media events, also through the HLS engine.
  - Handle iframe adapters that reject a seek or a pause, or report the end twice.
- **[core,hls]** end HLS ads that cannot go on, and keep the ad clock off the player ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
  - An HLS ad creative that hls.js gives up on fires `error` on its &lt;video>, so the ads plugin ends it instead of leaving the content paused for good.
  - A media error during an interstitial fails that asset instead of freezing the ad and reporting the content as broken, which made source fallback drop it.
  - volumechange and ratechange no longer overwrite the position and duration of the content with those of an interstitial.

#### Tests

- **[hls]** expect the error of an undecodable ad only in Chromium ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
- **[hls]** accept both ways Firefox and WebKit treat an undecodable ad ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
- **[ads,player,hls]** cover the review fixes in real browsers ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

### `@openplayerjs/ads@3.7.1`

#### Bug Fixes

- **[ads]** fix lost VMAP breaks, overlapping ads, failed ads counted as played and event reporting ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
  - Keep the breaks of an inline VMAP document, accept `breakType` lists and skip `#n` offsets
  - Resume the content when a blocked VMAP falls back to SSAI
  - Leave a running ad alone when another ad request answers late or fails
  - Do not count an ad whose media failed as played: the waterfall goes on, and an SCTE-35 cue no longer skips content
  - Hold the content when an ad in the middle of a group has no fill
  - Read `eventSink` and `labels` for interstitials from the mode's own config
  - Play every inline-XML break at one cue point
  - Keep the volume working after an ad fails to load
  - Report errors under their own break, and no skip when no ad is on screen
  - Implement `autoPlayOnReady`, and skip VMAP sources inside a break
  - Announce linear ads to screen readers, with the configured labels
  - Fix stale captions after a source change, beacons of repeated SSAI ads and the SIMID skip state
- **[ads]** announce the end of non-linear ads ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

#### Documentation

- **[ads]** say that the rule on importing the VAST libraries is about tests ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

#### Tests

- **[ads,player,hls]** cover the review fixes in real browsers ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

### `@openplayerjs/youtube@3.7.1`

#### Bug Fixes

- **[youtube]** fix same-language captions, video IDs, API loading and captions without a control ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626
  - Give each caption track its own id, and send YouTube the whole track. By language alone it takes the first one, so a second track in the same language could not be selected. Stored preferences stay valid.
  - List auto-generated captions next to other tracks too.
  - Apply the stored caption preference and the iframe height without a captions control, as the README says.
  - Load the video when the page replaces `onYouTubeIframeAPIReady`, or when its own callback throws.
  - Refuse playlist and channel embeds, and skip whatever is not a video ID, so that a bare ID plays on pages below e.g. /v/2/.
  - Report a player that YouTube refuses to create once, and again on retry.

### General

#### Build System

- **[repo]** build core's bundles before the player's ([#783](https://github.com/openplayerjs/openplayerjs/pull/783)) @rafa8626

## [3.7.0](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.7.0) (2026-12-23)

_December 23, 2026_

### `@openplayerjs/core@3.7.0`

#### Bug Fixes

- **[core,youtube]** report failed loads and find captions after a late start ([#778](https://github.com/openplayerjs/openplayerjs/pull/778)) @rafa8626
  - Core reports an engine whose attach() rejects as an error, unless the source has changed since.
  - YouTube: support /live/ URLs, look for caption tracks when playback starts, report an API that cannot be loaded and retry it for the next source, and leave no iframe behind when the source changes before the API has loaded.
- **[core]** fix playback, source loading and iframe state bugs ([#771](https://github.com/openplayerjs/openplayerjs/pull/771)) @rafa8626
  - play() always reaches the engine, so a blocked first call with preload="none" no longer leaves the player unable to start
  - pause() works while loading and calls off an earlier play()
  - determineAutoplaySupport() no longer pauses running playback
  - autoplay and play() carry over to the next source on fallback
  - fallback skips the source that failed, and unplayable ones
  - a src set right after construction wins over the markup
  - sources no engine can play are reported as an error
  - destroy() cancels a queued load
  - a play() pending when src changes settles with the new source
  - volume, mute, rate and position set before ready are applied
  - seeking back after the end clears the ended state
  - ended is accepted when the last poll is stale
  - polling stops when a listener pauses or destroys the surface
  - unsubscribing after destroy() no longer throws
- **[core,hls,ads]** support live interstitials and seeking during an ad ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
  - Play ads on their own by default: hls.js 1.7 freezes live streams when it appends one in place.
  - An interstitial at the live edge no longer ends a live stream.
  - A seek during an ad moves the content and skips the break, or is refused under X-RESTRICT.
  - A failed asset is reported once.
- **[core,ads,player]** let the play button pause an ad held by a SIMID creative ([#765](https://github.com/openplayerjs/openplayerjs/pull/765)) @rafa8626
- **[core,player,hls,ads,youtube]** resolve published types under node16 and nodenext ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626

### `@openplayerjs/player@3.7.0`

#### Features

- **[ads,player]** tell OMID the content URL, Universal Ad ID, audio and autoplay; hide controls over ads ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
  - omid.contentUrl (new, optional) is sent as the context's content URL; nothing is sent unless set.
  - The creative's first &lt;UniversalAdId> is passed to the context when it has a value and a registry.
  - Ads whose media file is audio/* are reported with creative type 'audio'.
  - VastProperties isAutoPlay is true when playback started without the viewer (core.userInteracted); mid-rolls inherit how the content started, a new source starts over. It was always false.
  - omid.accessMode accepts 'full' as an explicit opt-in (README carries the security warning); 'limited' stays the default.
  - The partner version is the ads package version, written in at build time by a small packageVersion() Rollup plugin, instead of a hard-coded '3.0.0'.
  - OmidSession takes an optional 4th argument (OmidSessionOptions); OmidAccessMode, OmidConfig and OmidSessionOptions are exported.
- **[player]** auto-hide the control bar even when a control has focus; Tab brings it back ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626

#### Bug Fixes

- **[player]** keep the caption language when captions are turned off and on ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
- **[player]** hide fullscreen where it cannot work and drop the pressed state on mute ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
  - On iPhone only a video can go fullscreen, so the button did nothing for YouTube
  - "Unmute, pressed" told screen readers two opposite things
- **[player]** drop the pressed state on the play buttons ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
- **[player]** fix keyboard, fullscreen, captions, volume and settings bugs ([#778](https://github.com/openplayerjs/openplayerjs/pull/778)) @rafa8626
  - Keyboard: ignore seeks during ads that cannot be seeked, leave browser shortcuts, text fields and links alone, and add the documented 0-9, comma and period keys. J and L seek by twice the step, as documented.
  - Fullscreen: F toggles, iPhone uses the video's own fullscreen, the width and height options survive, and changes are announced.
  - Captions: turning them back on keeps the language, and the button appears for tracks added after load.
  - Volume: the button, slider and keyboard share the volume to go back to, and the button's label follows its state.
  - Progress: fix the tooltip position and put the thumb back on refused seeks.
  - Settings and time: stop leaking listeners.
  - UMD: controls registered by the page win over built-in ones, and the "center" placement uses the middle row.
- **[player]** unmute with M at the volume the page set ([#778](https://github.com/openplayerjs/openplayerjs/pull/778)) @rafa8626
- **[player]** keep fullscreen steady while F is held down ([#778](https://github.com/openplayerjs/openplayerjs/pull/778)) @rafa8626
- **[player]** stop Firefox from swallowing clicks on the settings menu ([#775](https://github.com/openplayerjs/openplayerjs/pull/775)) @rafa8626
- **[player]** let viewers go back into a video that has ended ([#771](https://github.com/openplayerjs/openplayerjs/pull/771)) @rafa8626
  - the progress bar keeps its range after the end, so it can still seek
  - after a seek back, the play button plays from there instead of restarting from 0
- **[core,ads,player]** let the play button pause an ad held by a SIMID creative ([#765](https://github.com/openplayerjs/openplayerjs/pull/765)) @rafa8626
- **[ads,player]** report VAST errors, fullscreen, creativeView and close ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
  - &lt;Error> 405 when the ad video fails to play (only OMID heard about it), and 403 for an ad whose linear media files are all unplayable. VPAID, JavaScript and Flash media files are no longer loaded into the &lt;video>; an ad with nothing else is passed over with a 403.
  - fullscreen/exitFullscreen and VAST 4 playerExpand/playerCollapse when the player enters or leaves fullscreen during a linear ad.
  - creativeView for companion banners once they are on the page.
  - Non-linear overlays (static, HTML, iframe) get a close button, labelled by the new labels.closeAd (default "Close ad"). It removes the overlay, fires the ad's VAST close tracker, and the break ends once every overlay is closed. SIMID non-linear creatives keep drawing their own.
- **[player]** hide the loader when playback fails ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626
- **[player]** cancel play/pause keydown before awaiting playback ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626
  - Space no longer scrolls the page and Enter/K no longer bubble while toggling playback
- **[core,player,hls,ads,youtube]** resolve published types under node16 and nodenext ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626

#### Chores

- **[deps,player]** drop two redundant devDependencies ([#761](https://github.com/openplayerjs/openplayerjs/pull/761)) @rafa8626
  - @typescript-eslint/eslint-plugin: nothing references it; the typescript-eslint package the ESLint config uses already provides it.
  - @openplayerjs/core in player's devDependencies: it duplicates the peer dependency; pnpm links core into player without it, as it does for hls, ads and youtube.

#### Tests

- **[player]** cover the captions button when there is no track to turn on ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626

### `@openplayerjs/hls@3.7.0`

#### Features

- **[hls,ads]** support HLS Interstitials played by hls.js ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
  - hls: `onInterstitial` callback (like `onCue`) maps hls.js INTERSTITIAL_* events to `HlsInterstitialSignal`; an asset error is reported only once hls.js gives up on the asset (it forces fatal:false on the event).
  - ads: `InterstitialBridge` finds the `hls-engine` plugin in every delivery mode and reports each interstitial as a break (kind 'interstitial') and each asset as an ad: ad start/end, first-frame impression, quartiles, timeupdate, allAdsCompleted, ads:error, eventSink entries, and an overlay that blocks seeking. No new event names.
  - e2e: ads-interstitials.spec.ts plays a generated local HLS fixture through the real hls.js; examples/hls-interstitials.html.

#### Bug Fixes

- **[hls]** fix media error recovery, autoplay, deferred loading and SCTE-35 cues ([#773](https://github.com/openplayerjs/openplayerjs/pull/773)) @rafa8626
  - Resume playback after a media error recovery, which leaves the video paused
  - Recover from decode errors of the video before reporting them
  - Autoplay once per source, and mute only when the browser blocks sound
  - Honor autoStartLoad from the engine config
  - Keep the content's autoStartLoad and startPosition off HLS ad creatives
  - Finish a seek out of the buffer while paused with preload="none"
  - Send one cue for a splice marked with both EXT-X-DATERANGE and EXT-X-CUE-OUT
  - Read DURATION wherever it is in EXT-X-CUE-OUT
  - Accept audio/mpegurl, audio/x-mpegurl and HLS types with parameters
- **[hls]** finish a seek out of the buffer when paused before it is done ([#773](https://github.com/openplayerjs/openplayerjs/pull/773)) @rafa8626
- **[hls]** forward the first hls.js events and keep the position when recovering while paused ([#773](https://github.com/openplayerjs/openplayerjs/pull/773)) @rafa8626
  - Subscribe the event forwarder before loading starts, so the first hlsManifestLoading and hlsMediaAttaching reach the player
  - With preload="none", load the frame at the last position after a media error recovery while paused. The time showed 0 until play
- **[hls,ads]** keep hls.js and @dailymotion/* external in the ESM builds ([#761](https://github.com/openplayerjs/openplayerjs/pull/761)) @rafa8626
  - hls ESM: 1.51 MB -> 11.6 KB (355 KB -> 3.6 KB gzip), imports hls.js
  - ads ESM: 527 KB -> 181 KB (123 KB -> 37 KB gzip), imports both libraries
  - UMD (CDN) bundles, their LICENSE files and dist/types are byte-identical
- **[hls]** start a clock that WebKit leaves frozen after an early play() ([#766](https://github.com/openplayerjs/openplayerjs/pull/766)) @rafa8626
- **[hls,ads]** keep interstitial ads from ending the content and report the ones that fail ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
  - An ad's clock, duration and `ended` no longer reach the player as the content's. The content ends once, after any post-roll.
  - Client-side breaks and SCTE-35 cues wait for an open interstitial.
  - Failed assets and asset lists fire `ads:error`, and a break with no played ad is not completed.
  - A failed asset list no longer makes hls.js replay the previous break.
  - Interstitials play with preload="none".
  - `attachMedia()` never enables interstitials for ad creatives.
- **[hls]** replay the content after a post-roll interstitial ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
- **[core,hls,ads]** support live interstitials and seeking during an ad ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
  - Play ads on their own by default: hls.js 1.7 freezes live streams when it appends one in place.
  - An interstitial at the live edge no longer ends a live stream.
  - A seek during an ad moves the content and skips the break, or is refused under X-RESTRICT.
  - A failed asset is reported once.
- **[ads,hls]** decode real SCTE-35, play hybrid cues on time, and stop CSAI from hanging ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[hls]** report unrecoverable errors to the player ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626
  - A stream that fails to load now emits `error`, so source fallback can run
  - AirPlay stays available under ManagedMediaSource; HLS interstitials are off by default
  - The hls.js peer range is now ^1.7.0 (was >=1.0.0)
- **[core,player,hls,ads,youtube]** resolve published types under node16 and nodenext ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626

#### Documentation

- **[ads,hls]** correct the READMEs against the code ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626

#### Tests

- **[hls,ads,ci]** check that ESM builds keep their dependencies external ([#761](https://github.com/openplayerjs/openplayerjs/pull/761)) @rafa8626

### `@openplayerjs/ads@3.7.0`

#### Features

- **[hls,ads]** support HLS Interstitials played by hls.js ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
  - hls: `onInterstitial` callback (like `onCue`) maps hls.js INTERSTITIAL_* events to `HlsInterstitialSignal`; an asset error is reported only once hls.js gives up on the asset (it forces fatal:false on the event).
  - ads: `InterstitialBridge` finds the `hls-engine` plugin in every delivery mode and reports each interstitial as a break (kind 'interstitial') and each asset as an ad: ad start/end, first-frame impression, quartiles, timeupdate, allAdsCompleted, ads:error, eventSink entries, and an overlay that blocks seeking. No new event names.
  - e2e: ads-interstitials.spec.ts plays a generated local HLS fixture through the real hls.js; examples/hls-interstitials.html.
- **[ads]** support SIMID requestChangeAdDuration ([#763](https://github.com/openplayerjs/openplayerjs/pull/763)) @rafa8626
- **[ads]** limit how long a SIMID creative can hold an ad past its media ([#763](https://github.com/openplayerjs/openplayerjs/pull/763)) @rafa8626
- **[ads]** opt-in client-side beacons for SSAI from the stitcher's tracking metadata ([#762](https://github.com/openplayerjs/openplayerjs/pull/762)) @rafa8626
- **[ads]** add targeting, adTagResolver and adBlockerFallback ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
  - targeting and userId fill macros in VAST tag URLs
  - adTagResolver returns the tag to fetch, e.g. after header bidding
  - adBlockerFallback (skip, ssai, custom) handles tag requests that cannot reach the server, and ssai emits ads:adblocker:ssai_fallback
  - requestInterceptor, which was documented and typed but never called, now runs before every VAST tag request
- **[ads]** support SIMID non-linear ads with expand and collapse ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
  - init announces nonlinearDuration (30-second cap) and closeButtonSupport
  - expandNonlinear pauses the content, enlarges the creative to the video and replies with its dimensions; collapseNonlinear restores it and resumes
  - resuming the content while expanded collapses the ad and sends SIMID:Player:collapseNonlinear first
  - an expanded ad is not taken down when its time runs out
  - expansion is refused in a container outside the player
  - requestStop sends adStopped before removing the iframe; skip is refused
  - clicks fire the NonLinearClickTracking URLs, expand/collapse the VAST trackers
  - non-linear IFrameResources parsed by vast-client (field iframeResource) were never rendered
  - SIMID:Player:resize now carries the spec's videoDimensions, creativeDimensions and fullscreen, keeping width/height for older creatives
- **[ads,player]** tell OMID the content URL, Universal Ad ID, audio and autoplay; hide controls over ads ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
  - omid.contentUrl (new, optional) is sent as the context's content URL; nothing is sent unless set.
  - The creative's first &lt;UniversalAdId> is passed to the context when it has a value and a registry.
  - Ads whose media file is audio/* are reported with creative type 'audio'.
  - VastProperties isAutoPlay is true when playback started without the viewer (core.userInteracted); mid-rolls inherit how the content started, a new source starts over. It was always false.
  - omid.accessMode accepts 'full' as an explicit opt-in (README carries the security warning); 'limited' stays the default.
  - The partner version is the ads package version, written in at build time by a small packageVersion() Rollup plugin, instead of a hard-coded '3.0.0'.
  - OmidSession takes an optional 4th argument (OmidSessionOptions); OmidAccessMode, OmidConfig and OmidSessionOptions are exported.

#### Bug Fixes

- **[ads]** fix repeated mid-rolls, stuck content, early SSAI beacons and missing cue errors ([#781](https://github.com/openplayerjs/openplayerjs/pull/781)) @rafa8626
  - An interstitial playing in the content &lt;video> no longer re-arms `once: false` mid-rolls.
  - Content is no longer held paused after the last ad of a group is refused the playback lease.
  - SSAI beacons wait for playback when the viewer or engine seeks before it starts.
  - `eventSink` receives an `error` entry when `resolveScteUrl` fails.
- **[ads]** keep a failed cue's sink error apart from an ad started by its listener ([#781](https://github.com/openplayerjs/openplayerjs/pull/781)) @rafa8626
- **[ads]** keep mid-rolls from repeating when an interstitial ends, and hold content between grouped ads ([#781](https://github.com/openplayerjs/openplayerjs/pull/781)) @rafa8626
  - hls.js ends an interstitial before it gives the &lt;video> back: the content is attached at 0 and plays there before it is moved to its position. That clock no longer re-arms `once: false` mid-rolls.
  - When an ad in the middle of a group is refused the playback lease, the content stays held for the next.
- **[ads]** fix ad scheduling, source changes, resuming and event reporting ([#772](https://github.com/openplayerjs/openplayerjs/pull/772)) @rafa8626
  - Drop ad requests, VMAP responses and cues that belong to a previous source, and end the break they interrupt
  - Keep a finished non-linear ad from removing the ad that replaced it
  - Resume the content after duplicate breaks at one cue point
  - Play a `once: false` break once each time the content reaches it, not in a loop
  - Honour `resumeContent: false` after an ad the viewer started, and never restart the content after a post-roll
  - Read the CSAI options set inside `hybrid`, and call `eventSink` for client-side ads
  - Emit `ads:error` when ad media fails, and the URL string in `ads:clickthrough`
  - Send SSAI beacons at time 0, and report each SSAI ad once
  - Render iframe companions, and apply `adRequestTimeout` to the raw XML request
  - Leave the content's playback alone when the plugin is destroyed between ads
- **[ads]** keep earlier mid-rolls played when viewers go back into ended content ([#772](https://github.com/openplayerjs/openplayerjs/pull/772)) @rafa8626
- **[ads]** keep the content paused while a pre-roll loads ([#772](https://github.com/openplayerjs/openplayerjs/pull/772)) @rafa8626
- **[ads]** stop non-linear ads from starting content the viewer paused ([#772](https://github.com/openplayerjs/openplayerjs/pull/772)) @rafa8626
- **[ads]** keep an ad paused when the viewer pauses it before it starts ([#772](https://github.com/openplayerjs/openplayerjs/pull/772)) @rafa8626
- **[hls,ads]** keep hls.js and @dailymotion/* external in the ESM builds ([#761](https://github.com/openplayerjs/openplayerjs/pull/761)) @rafa8626
  - hls ESM: 1.51 MB -> 11.6 KB (355 KB -> 3.6 KB gzip), imports hls.js
  - ads ESM: 527 KB -> 181 KB (123 KB -> 37 KB gzip), imports both libraries
  - UMD (CDN) bundles, their LICENSE files and dist/types are byte-identical
- **[hls,ads]** keep interstitial ads from ending the content and report the ones that fail ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
  - An ad's clock, duration and `ended` no longer reach the player as the content's. The content ends once, after any post-roll.
  - Client-side breaks and SCTE-35 cues wait for an open interstitial.
  - Failed assets and asset lists fire `ads:error`, and a break with no played ad is not completed.
  - A failed asset list no longer makes hls.js replay the previous break.
  - Interstitials play with preload="none".
  - `attachMedia()` never enables interstitials for ad creatives.
- **[core,hls,ads]** support live interstitials and seeking during an ad ([#764](https://github.com/openplayerjs/openplayerjs/pull/764)) @rafa8626
  - Play ads on their own by default: hls.js 1.7 freezes live streams when it appends one in place.
  - An interstitial at the live edge no longer ends a live stream.
  - A seek during an ad moves the content and skips the break, or is refused under X-RESTRICT.
  - A failed asset is reported once.
- **[ads]** skip, pause and ads:timeupdate while a SIMID creative holds an ad ([#765](https://github.com/openplayerjs/openplayerjs/pull/765)) @rafa8626
  - A skip offset past the media's end never unlocked. The skip countdown now runs on the ad's clock.
  - Pausing did not stop the countdown. core.pause() and requestPause now freeze it, and core.play() or requestPlay resume it. Paused time does not count towards simidMaxExtension.
  - ads:timeupdate stayed on the media's duration and stopped at its end. It now follows the SIMID duration and keeps firing. With an unknown duration it has no remainingTime.
- **[ads]** load iframes from an ad tag only over http(s) ([#765](https://github.com/openplayerjs/openplayerjs/pull/765)) @rafa8626
- **[ads]** strip svg and mathml from an ad's html resource ([#765](https://github.com/openplayerjs/openplayerjs/pull/765)) @rafa8626
- **[core,ads,player]** let the play button pause an ad held by a SIMID creative ([#765](https://github.com/openplayerjs/openplayerjs/pull/765)) @rafa8626
- **[ads]** do not replay the ad when play is pressed while a SIMID creative holds it ([#763](https://github.com/openplayerjs/openplayerjs/pull/763)) @rafa8626
- **[ads]** make OMID work with the IAB SDK and follow the SIMID spec ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** try every waterfall source before the ad-blocker fallback ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** show the companion banners that ship with a linear ad ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** handle more SIMID requests and report more OMID events ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** take a non-linear ad down after 30 seconds at most ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** skip OMID when the Session Client cannot reach the service ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads,player]** report VAST errors, fullscreen, creativeView and close ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
  - &lt;Error> 405 when the ad video fails to play (only OMID heard about it), and 403 for an ad whose linear media files are all unplayable. VPAID, JavaScript and Flash media files are no longer loaded into the &lt;video>; an ad with nothing else is passed over with a 403.
  - fullscreen/exitFullscreen and VAST 4 playerExpand/playerCollapse when the player enters or leaves fullscreen during a linear ad.
  - creativeView for companion banners once they are on the page.
  - Non-linear overlays (static, HTML, iframe) get a close button, labelled by the new labels.closeAd (default "Close ad"). It removes the overlay, fires the ad's VAST close tracker, and the break ends once every overlay is closed. SIMID non-linear creatives keep drawing their own.
- **[ads,hls]** decode real SCTE-35, play hybrid cues on time, and stop CSAI from hanging ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** ignore SSAI progress between seeking and seeked ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[core,player,hls,ads,youtube]** resolve published types under node16 and nodenext ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626
- **[ads]** keep inline VAST markup in the VMAP fallback parser ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626

#### Refactoring

- **[ads]** split playBreakFromVast into helpers and parse timecodes in one place ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626

#### Documentation

- **[ads]** put the CsaiAdConfig doc comment back on its type ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads,hls]** correct the READMEs against the code ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626

#### Build System

- **[ads,deps]** update @dailymotion/vast-client to 6.5.0 and remove its unused types package ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626

#### Tests

- **[ads]** make the interstitials example play its ads ([#776](https://github.com/openplayerjs/openplayerjs/pull/776)) @rafa8626
- **[ads]** cover the resumeContent default and correct its docs ([#770](https://github.com/openplayerjs/openplayerjs/pull/770)) @rafa8626
- **[hls,ads,ci]** check that ESM builds keep their dependencies external ([#761](https://github.com/openplayerjs/openplayerjs/pull/761)) @rafa8626
- **[ads]** wait for the SIMID creative before driving it ([#767](https://github.com/openplayerjs/openplayerjs/pull/767)) @rafa8626
- **[ads]** cover a skip from ads:timeupdate while an ad is held ([#765](https://github.com/openplayerjs/openplayerjs/pull/765)) @rafa8626
- **[ads]** run IAB's extender creative against SIMID ad duration changes ([#763](https://github.com/openplayerjs/openplayerjs/pull/763)) @rafa8626
- **[ads]** clear CodeQL alerts in the vendored SIMID protocol script ([#763](https://github.com/openplayerjs/openplayerjs/pull/763)) @rafa8626
- **[ads]** cover the SIMID ad duration guards ([#763](https://github.com/openplayerjs/openplayerjs/pull/763)) @rafa8626
- **[ads]** cover SIMID and OMID playback wiring and pin known defects ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** cover the false VAST pause request at the end of an ad ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** add browser tests for ad formats, delivery modes and interaction ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads,repo]** commit the ads browser test fixtures and cover the new SIMID requests ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[ads]** run the player against IAB's real OMID Session Client ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626

### `@openplayerjs/youtube@3.7.0`

#### Bug Fixes

- **[youtube]** fix loading failures, late captions, stale iframes and sizing ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
  - Report an API that is blocked, stalled or slower than 15 s as `error`, so that `sourceFallback` applies, and request it again for the next source.
  - Emit `error` for sources without a video ID instead of rejecting attach(), which core does not await. Refuse channel and playlist URLs in canPlay().
  - Accept /live/&lt;id> and /v/&lt;id> URLs.
  - Look for caption tracks again when playback starts. YouTube does not list them earlier, so the button and the stored preference were lost when playback started more than 5 s after loading.
  - Do not mount a video whose source was replaced or destroyed while the API was loading, and remove the element YouTube leaves behind.
  - Style the player's own iframe when the container holds another one.
  - Do not call player methods before onReady; pause() threw.
  - Keep the container size when it holds other content than the video.
  - Keep captions above controls that are visible from the start.
  - Set the priority to 100, as documented, and export YouTubeIframeAdapter.
  - Correct the caption preference key in the README.
- **[youtube]** report a video whose iframe never becomes ready ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
- **[youtube]** report live streams, retry on play and restore page styles ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
  - Set `core.isLive` when a live stream plays. YouTube gives these a finite duration, so the player showed a clock and a seek bar instead of "Live".
  - Load the video again on play() after the API or the iframe failed to load.
  - Style the iframe when it is created, not when it is ready. One that failed took the clicks meant for the player.
  - Give the video and its container back the inline styles the page had set.
- **[youtube]** offer auto-generated captions and stop waiting when playback is blocked ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
  - List auto-generated captions, which YouTube shows but leaves out of its track list, so viewers can turn them off and on.
  - Go back to paused when the browser blocks playback. On iOS this happens when the video takes too long to load after the tap, and the player kept showing the loading spinner.
- **[youtube]** replay on play() after the end and list the default captions first ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
- **[core,youtube]** report failed loads and find captions after a late start ([#778](https://github.com/openplayerjs/openplayerjs/pull/778)) @rafa8626
  - Core reports an engine whose attach() rejects as an error, unless the source has changed since.
  - YouTube: support /live/ URLs, look for caption tracks when playback starts, report an API that cannot be loaded and retry it for the next source, and leave no iframe behind when the source changes before the API has loaded.
- **[core,player,hls,ads,youtube]** resolve published types under node16 and nodenext ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626

### General

#### Bug Fixes

- **[ci]** let the audit bot update the lockfile, and leave pnpm itself to a human ([#774](https://github.com/openplayerjs/openplayerjs/pull/774)) @rafa8626
  - Install with --no-frozen-lockfile: in CI a plain install refuses to write new overrides to the lockfile, so every automatic fix failed
  - Skip findings about the pnpm version pinned in package.json, which an override cannot change
  - Name the pnpm error in the report when the install fails
  - Post the report when the audit and test-gap bots update their PR comment. They posted the path of its file
- **[release]** release only packages whose published output changed and fix the changelog ([#769](https://github.com/openplayerjs/openplayerjs/pull/769)) @rafa8626
  - Release a package only when its source, build config, published package.json fields or bundled third-party code changed; a core change still releases all
  - Compute each package's bump from its own commits, with the same parser as the changelog, so "!" and BREAKING CHANGE are treated alike
  - List a commit under every package it affects, with full bullets and PR links, and summarize routine dependency updates in one line
  - Tag v* only for core releases, so two releases no longer share a tag
  - Require a clean tree and run preflight and the build before anything is pushed
  - Continue at the same versions when a failed release is run again
  - Remove the root release-it config and the three scripts only it used
- **[release]** release from master only and keep a retried release's notes complete ([#769](https://github.com/openplayerjs/openplayerjs/pull/769)) @rafa8626
  - Refuse to release from any other branch, since a pushed tag publishes whatever it points at
  - Rewrite the sections of the packages still to come when a stopped core release is finished, so commits added in between are listed
- **[release]** confirm that every released version reached npm ([#769](https://github.com/openplayerjs/openplayerjs/pull/769)) @rafa8626
- **[release]** show leftover tags in the dry run and say when --include has to wait ([#769](https://github.com/openplayerjs/openplayerjs/pull/769)) @rafa8626
  - The dry run lists a tag left behind by a rejected push, which a release would push first
  - --include warns when a stopped core release has to be finished first
  - Remove @release-it-plugins/workspaces, which only the deleted root config used

#### Build System

- **[repo]** ship license notices for bundled third-party code, reuse the Turbo cache, tidy hooks ([#755](https://github.com/openplayerjs/openplayerjs/pull/755)) @rafa8626
  - Node version comes from .nvmrc; engines.node allows any Node 26 from 26.3

#### Chores

- **[deps]** bump postcss-selector-parser from 7.1.6 to 7.2.1 ([#779](https://github.com/openplayerjs/openplayerjs/pull/779)) @dependabot[bot]
  - [Release notes](https://github.com/postcss/postcss-selector-parser/releases)
  - [Changelog](https://github.com/postcss/postcss-selector-parser/blob/main/CHANGELOG.md)
  - [Commits](https://github.com/postcss/postcss-selector-parser/compare/7.1.6...7.2.1)
  - dependency-name: postcss-selector-parser dependency-version: 7.2.1 dependency-type: indirect ...
- **[deps]** upgrade pnpm and override vulnerable domutils and es-toolkit ([#773](https://github.com/openplayerjs/openplayerjs/pull/773)) @rafa8626
  - pnpm 12.4.1 -> 12.10.0 (GHSA-jg5c-8mvg-5wph, critical)
  - domutils 3.x -> 4.1.0 (GHSA-42h4-gpjh-8xhf, high). Crosses a major version; only the CSS build uses it
  - es-toolkit -> 1.53.1 (GHSA-mc5p-3gj7-h877, high)
- **[repo]** ignore local Claude settings ([#770](https://github.com/openplayerjs/openplayerjs/pull/770)) @rafa8626
- **[deps]** override parse5 to 8.1.1 for GHSA-wp8c-jm64-5g84 ([#756](https://github.com/openplayerjs/openplayerjs/pull/756)) @rafa8626
- **[deps]** 4 development dependency updates ([commits](https://github.com/openplayerjs/openplayerjs/compare/%40openplayerjs%2Fyoutube%403.6.8...45ea3375a3af6fd2c107c9f41572121be9f0331d))

#### Tests

- **[repo]** play the small local stream in more e2e tests ([#782](https://github.com/openplayerjs/openplayerjs/pull/782)) @rafa8626
- **[release]** cover running a release again after a rejected push ([#769](https://github.com/openplayerjs/openplayerjs/pull/769)) @rafa8626

#### CI

- **[repo]** run WebKit on Intel macOS runners ([#782](https://github.com/openplayerjs/openplayerjs/pull/782)) @rafa8626
- **[repo]** speed up the e2e tests and run WebKit after merging ([#780](https://github.com/openplayerjs/openplayerjs/pull/780)) @rafa8626
  - Run Chromium and Firefox in two weighted shards each, Firefox on Linux
  - Run WebKit only after merging to master: macOS runners can take 10 minutes to start
  - Do not cancel the e2e run of an earlier merge on master
  - Play a small local stream in the core e2e tests: 140 s to 21 s in WebKit
- **[repo]** run the e2e tests in Firefox and WebKit too ([#777](https://github.com/openplayerjs/openplayerjs/pull/777)) @rafa8626
  - WebKit took the interstitial playlist from its cache instead of the test's
  - The SIMID sample creative read `ancestorOrigins`, which is "null" in Firefox
  - Firefox reports 60 px boxes as 59.99998 px
  - The interstitials page recorded the duration before it was known
- **[ci]** shorten E2E runs and drop redundant CI work ([#768](https://github.com/openplayerjs/openplayerjs/pull/768)) @rafa8626
  - run 4 Playwright workers in CI instead of 1
  - install Chromium without --with-deps, whose apt download took over 6 minutes in one run
  - cancel superseded E2E runs
  - skip the postinstall browser download when CI is set
  - remove the Build lint step, which ran nothing: no package has a lint script
  - run Build, ESLint and unit tests on pushes to master only, so PR branches no longer run them twice

## [3.6.8](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.8) (2026-12-17)

_December 17, 2026_

### `@openplayerjs/player@3.6.8`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.8`

### `@openplayerjs/hls@3.6.8`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.8`

### `@openplayerjs/ads@3.6.8`

#### Bug Fixes

- **[ads]** fire VAST tracking pixels via the real VASTTracker 6.x API ([#753](https://github.com/openplayerjs/openplayerjs/pull/753)) @Yevhenii

### `@openplayerjs/youtube@3.6.8`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.8`

### General

#### Bug Fixes

- **[release]** never leave a release tag behind a rejected push ([#752](https://github.com/openplayerjs/openplayerjs/pull/752)) @rafa8626

## [3.6.6](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/ads%403.6.6) (2026-12-14)

_December 14, 2026_

### `@openplayerjs/ads@3.6.6`

#### Chores

- **[deps]** update dependency @types/dailymotion__vast-client to v6.4.1 ([#707](https://github.com/openplayerjs/openplayerjs/pull/707)) @renovate[bot]

### General

#### Bug Fixes

- **[deps]** scope minimatch override to vulnerable range (29b58e4) @rafa8626
- **[repo]** write range-scoped overrides in audit-fix (29b58e4) @rafa8626

#### Chores

- **[deps]** update dependency glob to v14.0.9 ([#746](https://github.com/openplayerjs/openplayerjs/pull/746)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.5 ([#747](https://github.com/openplayerjs/openplayerjs/pull/747)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.3 ([#748](https://github.com/openplayerjs/openplayerjs/pull/748)) @renovate[bot]
- **[deps]** update dependency cross-spawn to v7.1.2 ([#745](https://github.com/openplayerjs/openplayerjs/pull/745)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.17 ([#743](https://github.com/openplayerjs/openplayerjs/pull/743)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.4 ([#744](https://github.com/openplayerjs/openplayerjs/pull/744)) @renovate[bot]
- **[deps]** Fixed CVE-2024-36138 and CVE-2026-140012 vulnerabilities (e5fbbf5) @rafa8626
- **[deps]** update dependency glob to v14.0.7 ([#741](https://github.com/openplayerjs/openplayerjs/pull/741)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.7 ([#742](https://github.com/openplayerjs/openplayerjs/pull/742)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.2 ([#740](https://github.com/openplayerjs/openplayerjs/pull/740)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.19.4 ([#739](https://github.com/openplayerjs/openplayerjs/pull/739)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.65.2 ([#738](https://github.com/openplayerjs/openplayerjs/pull/738)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.16 ([#737](https://github.com/openplayerjs/openplayerjs/pull/737)) @renovate[bot]
- **[deps]** update dependency ws to v8.23.0 ([#735](https://github.com/openplayerjs/openplayerjs/pull/735)) @renovate[bot]
- **[deps]** update eslint ([#736](https://github.com/openplayerjs/openplayerjs/pull/736)) @renovate[bot]
- **[deps]** update dependency turbo to v2.11.13 ([#734](https://github.com/openplayerjs/openplayerjs/pull/734)) @renovate[bot]
- **[deps]** update dependency tslib to v2.9.1 ([#733](https://github.com/openplayerjs/openplayerjs/pull/733)) @renovate[bot]
- **[deps]** update dependency rollup to v4.68.8 ([#731](https://github.com/openplayerjs/openplayerjs/pull/731)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.0 ([#732](https://github.com/openplayerjs/openplayerjs/pull/732)) @renovate[bot]
- **[deps]** update dependency rollup to v4.68.5 ([#730](https://github.com/openplayerjs/openplayerjs/pull/730)) @renovate[bot]
- **[deps]** update dependency prettier to v3.10.1 ([#729](https://github.com/openplayerjs/openplayerjs/pull/729)) @renovate[bot]
- **[deps]** update postcss ([#727](https://github.com/openplayerjs/openplayerjs/pull/727)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.65.1 ([#728](https://github.com/openplayerjs/openplayerjs/pull/728)) @renovate[bot]
- **[deps]** update dependency serve to v14.2.8 ([#725](https://github.com/openplayerjs/openplayerjs/pull/725)) @renovate[bot]
- **[deps]** update dependency undici to v7.30.2 ([#726](https://github.com/openplayerjs/openplayerjs/pull/726)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.6 ([#724](https://github.com/openplayerjs/openplayerjs/pull/724)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.13 ([#723](https://github.com/openplayerjs/openplayerjs/pull/723)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.6 ([#720](https://github.com/openplayerjs/openplayerjs/pull/720)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.4 ([#721](https://github.com/openplayerjs/openplayerjs/pull/721)) @renovate[bot]
- **[deps]** update dependency serve to v14.2.7 ([#722](https://github.com/openplayerjs/openplayerjs/pull/722)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.13 ([#719](https://github.com/openplayerjs/openplayerjs/pull/719)) @renovate[bot]
- **[deps]** update dependency dotenv-cli to v11.1.0 ([#718](https://github.com/openplayerjs/openplayerjs/pull/718)) @renovate[bot]
- **[deps]** update postcss ([#717](https://github.com/openplayerjs/openplayerjs/pull/717)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.4 ([#715](https://github.com/openplayerjs/openplayerjs/pull/715)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.6 ([#716](https://github.com/openplayerjs/openplayerjs/pull/716)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.3 ([#714](https://github.com/openplayerjs/openplayerjs/pull/714)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.5 ([#713](https://github.com/openplayerjs/openplayerjs/pull/713)) @renovate[bot]
- **[deps]** Reverted minimatch addition to avoid errors in workflow (3e50af5) @rafa8626
- **[deps]** Upgraded undici, minimatch and glob to fix various vulnerabilities; ignored GHSA-gcqx-w48m-w2h4 for now (8054f46) @rafa8626
- **[deps]** update dependency serialize-javascript to v7.1.4 ([#711](https://github.com/openplayerjs/openplayerjs/pull/711)) @renovate[bot]
- **[deps]** update rollup ([#712](https://github.com/openplayerjs/openplayerjs/pull/712)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.32 ([#710](https://github.com/openplayerjs/openplayerjs/pull/710)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.5 ([#709](https://github.com/openplayerjs/openplayerjs/pull/709)) @renovate[bot]
- **[deps]** update postcss ([#705](https://github.com/openplayerjs/openplayerjs/pull/705)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.64.1 ([#706](https://github.com/openplayerjs/openplayerjs/pull/706)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.19.2 ([#708](https://github.com/openplayerjs/openplayerjs/pull/708)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.9 ([#703](https://github.com/openplayerjs/openplayerjs/pull/703)) @renovate[bot]
- **[deps]** update dependency ts-jest to v29.4.15 ([#704](https://github.com/openplayerjs/openplayerjs/pull/704)) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-xw65-4hp5-5hc7, GHSA-vc2v-76pw-4v95, GHSA-8r5x-fm3f-whwj and GHSA-p8wg-vrv2-v86f (dea43dc) @rafa8626
- **[deps]** update dependency ip-address to v10.7.4 ([#701](https://github.com/openplayerjs/openplayerjs/pull/701)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.10 ([#702](https://github.com/openplayerjs/openplayerjs/pull/702)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.3 ([#700](https://github.com/openplayerjs/openplayerjs/pull/700)) @renovate[bot]
- **[deps]** update actions/upload-artifact action to v7.0.2 ([#699](https://github.com/openplayerjs/openplayerjs/pull/699)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.2 ([#695](https://github.com/openplayerjs/openplayerjs/pull/695)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.3 ([#696](https://github.com/openplayerjs/openplayerjs/pull/696)) @renovate[bot]
- **[deps]** update dependency nanoid to v3.3.20 ([#697](https://github.com/openplayerjs/openplayerjs/pull/697)) @renovate[bot]
- **[deps]** update postcss ([#698](https://github.com/openplayerjs/openplayerjs/pull/698)) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.4 ([#691](https://github.com/openplayerjs/openplayerjs/pull/691)) @renovate[bot]
- **[deps]** update dependency rollup to v4.63.5 ([#693](https://github.com/openplayerjs/openplayerjs/pull/693)) @renovate[bot]
- **[deps]** update jest ([#694](https://github.com/openplayerjs/openplayerjs/pull/694)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.9 ([#692](https://github.com/openplayerjs/openplayerjs/pull/692)) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-gfhx-hw2g-v5hg and GHSA-c475-qrg2-pj4r; ignored GHSA-vfj7-8cjw-p6xm (4fc0d79) @rafa8626
- **[deps]** update dependency rollup to v4.63.4 ([#690](https://github.com/openplayerjs/openplayerjs/pull/690)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.8 ([#689](https://github.com/openplayerjs/openplayerjs/pull/689)) @renovate[bot]
- **[deps]** update dependency nanoid to v3.3.19 ([#687](https://github.com/openplayerjs/openplayerjs/pull/687)) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.3 ([#688](https://github.com/openplayerjs/openplayerjs/pull/688)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.2 ([#686](https://github.com/openplayerjs/openplayerjs/pull/686)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.6 ([#685](https://github.com/openplayerjs/openplayerjs/pull/685)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.8 ([#683](https://github.com/openplayerjs/openplayerjs/pull/683)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.3 ([#684](https://github.com/openplayerjs/openplayerjs/pull/684)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.12 ([#682](https://github.com/openplayerjs/openplayerjs/pull/682)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.5 ([#681](https://github.com/openplayerjs/openplayerjs/pull/681)) @renovate[bot]
- **[deps]** Upgraded pnpm to v12.4.1 (38f61ac) @rafa8626
- **[deps]** update jest to v30.5.1 (afe90a7) @renovate[bot]
- **[deps]** Added @parcel/watcher in the allowBuilds list (afe90a7) @renovate[bot]
- **[deps]** update eslint ([#678](https://github.com/openplayerjs/openplayerjs/pull/678)) @renovate[bot]
- **[deps]** update dependency rollup to v4.63.1 ([#677](https://github.com/openplayerjs/openplayerjs/pull/677)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.63.0 ([#676](https://github.com/openplayerjs/openplayerjs/pull/676)) @renovate[bot]
- **[deps]** update postcss ([#675](https://github.com/openplayerjs/openplayerjs/pull/675)) @renovate[bot]
- **[deps]** update dependency undici to v7.29.1 ([#674](https://github.com/openplayerjs/openplayerjs/pull/674)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.2 ([#673](https://github.com/openplayerjs/openplayerjs/pull/673)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.7 ([#672](https://github.com/openplayerjs/openplayerjs/pull/672)) @renovate[bot]
- **[deps]** update dependency svgo to v4.1.0 [security] ([#671](https://github.com/openplayerjs/openplayerjs/pull/671)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.0 (93e79f8) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-73wf-gq98-2v4g / GHSA-c83g-rgw3-j3cx (93e79f8) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.1 ([#669](https://github.com/openplayerjs/openplayerjs/pull/669)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.37.9 ([#667](https://github.com/openplayerjs/openplayerjs/pull/667)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.2 ([#666](https://github.com/openplayerjs/openplayerjs/pull/666)) @renovate[bot]

#### Tests

- **[ads]** load example ads from JW Player instead of Google ([#751](https://github.com/openplayerjs/openplayerjs/pull/751)) @rafa8626

## [3.6.7](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.6.7) (2026-12-14)

_December 14, 2026_

### `@openplayerjs/player@3.6.7`

#### Performance Improvements

- **[player]** resolve isMobile() once in ProgressControl instead of per pointer/input event ([#749](https://github.com/openplayerjs/openplayerjs/pull/749)) @rafa8626

### General

#### Bug Fixes

- **[deps]** scope minimatch override to vulnerable range (29b58e4) @rafa8626
- **[repo]** write range-scoped overrides in audit-fix (29b58e4) @rafa8626

#### Chores

- **[deps]** update dependency glob to v14.0.9 ([#746](https://github.com/openplayerjs/openplayerjs/pull/746)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.5 ([#747](https://github.com/openplayerjs/openplayerjs/pull/747)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.3 ([#748](https://github.com/openplayerjs/openplayerjs/pull/748)) @renovate[bot]
- **[deps]** update dependency cross-spawn to v7.1.2 ([#745](https://github.com/openplayerjs/openplayerjs/pull/745)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.17 ([#743](https://github.com/openplayerjs/openplayerjs/pull/743)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.4 ([#744](https://github.com/openplayerjs/openplayerjs/pull/744)) @renovate[bot]
- **[deps]** Fixed CVE-2024-36138 and CVE-2026-140012 vulnerabilities (e5fbbf5) @rafa8626
- **[deps]** update dependency glob to v14.0.7 ([#741](https://github.com/openplayerjs/openplayerjs/pull/741)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.7 ([#742](https://github.com/openplayerjs/openplayerjs/pull/742)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.2 ([#740](https://github.com/openplayerjs/openplayerjs/pull/740)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.19.4 ([#739](https://github.com/openplayerjs/openplayerjs/pull/739)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.65.2 ([#738](https://github.com/openplayerjs/openplayerjs/pull/738)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.16 ([#737](https://github.com/openplayerjs/openplayerjs/pull/737)) @renovate[bot]
- **[deps]** update dependency ws to v8.23.0 ([#735](https://github.com/openplayerjs/openplayerjs/pull/735)) @renovate[bot]
- **[deps]** update eslint ([#736](https://github.com/openplayerjs/openplayerjs/pull/736)) @renovate[bot]
- **[deps]** update dependency turbo to v2.11.13 ([#734](https://github.com/openplayerjs/openplayerjs/pull/734)) @renovate[bot]
- **[deps]** update dependency tslib to v2.9.1 ([#733](https://github.com/openplayerjs/openplayerjs/pull/733)) @renovate[bot]
- **[deps]** update dependency rollup to v4.68.8 ([#731](https://github.com/openplayerjs/openplayerjs/pull/731)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.0 ([#732](https://github.com/openplayerjs/openplayerjs/pull/732)) @renovate[bot]
- **[deps]** update dependency rollup to v4.68.5 ([#730](https://github.com/openplayerjs/openplayerjs/pull/730)) @renovate[bot]
- **[deps]** update dependency prettier to v3.10.1 ([#729](https://github.com/openplayerjs/openplayerjs/pull/729)) @renovate[bot]
- **[deps]** update postcss ([#727](https://github.com/openplayerjs/openplayerjs/pull/727)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.65.1 ([#728](https://github.com/openplayerjs/openplayerjs/pull/728)) @renovate[bot]
- **[deps]** update dependency serve to v14.2.8 ([#725](https://github.com/openplayerjs/openplayerjs/pull/725)) @renovate[bot]
- **[deps]** update dependency undici to v7.30.2 ([#726](https://github.com/openplayerjs/openplayerjs/pull/726)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.6 ([#724](https://github.com/openplayerjs/openplayerjs/pull/724)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.13 ([#723](https://github.com/openplayerjs/openplayerjs/pull/723)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.6 ([#720](https://github.com/openplayerjs/openplayerjs/pull/720)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.4 ([#721](https://github.com/openplayerjs/openplayerjs/pull/721)) @renovate[bot]
- **[deps]** update dependency serve to v14.2.7 ([#722](https://github.com/openplayerjs/openplayerjs/pull/722)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.13 ([#719](https://github.com/openplayerjs/openplayerjs/pull/719)) @renovate[bot]
- **[deps]** update dependency dotenv-cli to v11.1.0 ([#718](https://github.com/openplayerjs/openplayerjs/pull/718)) @renovate[bot]
- **[deps]** update postcss ([#717](https://github.com/openplayerjs/openplayerjs/pull/717)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.4 ([#715](https://github.com/openplayerjs/openplayerjs/pull/715)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.6 ([#716](https://github.com/openplayerjs/openplayerjs/pull/716)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.3 ([#714](https://github.com/openplayerjs/openplayerjs/pull/714)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.5 ([#713](https://github.com/openplayerjs/openplayerjs/pull/713)) @renovate[bot]
- **[deps]** Reverted minimatch addition to avoid errors in workflow (3e50af5) @rafa8626
- **[deps]** Upgraded undici, minimatch and glob to fix various vulnerabilities; ignored GHSA-gcqx-w48m-w2h4 for now (8054f46) @rafa8626
- **[deps]** update dependency serialize-javascript to v7.1.4 ([#711](https://github.com/openplayerjs/openplayerjs/pull/711)) @renovate[bot]
- **[deps]** update rollup ([#712](https://github.com/openplayerjs/openplayerjs/pull/712)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.32 ([#710](https://github.com/openplayerjs/openplayerjs/pull/710)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.5 ([#709](https://github.com/openplayerjs/openplayerjs/pull/709)) @renovate[bot]
- **[deps]** update postcss ([#705](https://github.com/openplayerjs/openplayerjs/pull/705)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.64.1 ([#706](https://github.com/openplayerjs/openplayerjs/pull/706)) @renovate[bot]
- **[deps]** update dependency @types/dailymotion__vast-client to v6.4.1 ([#707](https://github.com/openplayerjs/openplayerjs/pull/707)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.19.2 ([#708](https://github.com/openplayerjs/openplayerjs/pull/708)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.9 ([#703](https://github.com/openplayerjs/openplayerjs/pull/703)) @renovate[bot]
- **[deps]** update dependency ts-jest to v29.4.15 ([#704](https://github.com/openplayerjs/openplayerjs/pull/704)) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-xw65-4hp5-5hc7, GHSA-vc2v-76pw-4v95, GHSA-8r5x-fm3f-whwj and GHSA-p8wg-vrv2-v86f (dea43dc) @rafa8626
- **[deps]** update dependency ip-address to v10.7.4 ([#701](https://github.com/openplayerjs/openplayerjs/pull/701)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.10 ([#702](https://github.com/openplayerjs/openplayerjs/pull/702)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.3 ([#700](https://github.com/openplayerjs/openplayerjs/pull/700)) @renovate[bot]
- **[deps]** update actions/upload-artifact action to v7.0.2 ([#699](https://github.com/openplayerjs/openplayerjs/pull/699)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.2 ([#695](https://github.com/openplayerjs/openplayerjs/pull/695)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.3 ([#696](https://github.com/openplayerjs/openplayerjs/pull/696)) @renovate[bot]
- **[deps]** update dependency nanoid to v3.3.20 ([#697](https://github.com/openplayerjs/openplayerjs/pull/697)) @renovate[bot]
- **[deps]** update postcss ([#698](https://github.com/openplayerjs/openplayerjs/pull/698)) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.4 ([#691](https://github.com/openplayerjs/openplayerjs/pull/691)) @renovate[bot]
- **[deps]** update dependency rollup to v4.63.5 ([#693](https://github.com/openplayerjs/openplayerjs/pull/693)) @renovate[bot]
- **[deps]** update jest ([#694](https://github.com/openplayerjs/openplayerjs/pull/694)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.9 ([#692](https://github.com/openplayerjs/openplayerjs/pull/692)) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-gfhx-hw2g-v5hg and GHSA-c475-qrg2-pj4r; ignored GHSA-vfj7-8cjw-p6xm (4fc0d79) @rafa8626
- **[deps]** update dependency rollup to v4.63.4 ([#690](https://github.com/openplayerjs/openplayerjs/pull/690)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.8 ([#689](https://github.com/openplayerjs/openplayerjs/pull/689)) @renovate[bot]
- **[deps]** update dependency nanoid to v3.3.19 ([#687](https://github.com/openplayerjs/openplayerjs/pull/687)) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.3 ([#688](https://github.com/openplayerjs/openplayerjs/pull/688)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.2 ([#686](https://github.com/openplayerjs/openplayerjs/pull/686)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.6 ([#685](https://github.com/openplayerjs/openplayerjs/pull/685)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.8 ([#683](https://github.com/openplayerjs/openplayerjs/pull/683)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.3 ([#684](https://github.com/openplayerjs/openplayerjs/pull/684)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.12 ([#682](https://github.com/openplayerjs/openplayerjs/pull/682)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.5 ([#681](https://github.com/openplayerjs/openplayerjs/pull/681)) @renovate[bot]
- **[deps]** Upgraded pnpm to v12.4.1 (38f61ac) @rafa8626
- **[deps]** update jest to v30.5.1 (afe90a7) @renovate[bot]
- **[deps]** Added @parcel/watcher in the allowBuilds list (afe90a7) @renovate[bot]
- **[deps]** update eslint ([#678](https://github.com/openplayerjs/openplayerjs/pull/678)) @renovate[bot]
- **[deps]** update dependency rollup to v4.63.1 ([#677](https://github.com/openplayerjs/openplayerjs/pull/677)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.63.0 ([#676](https://github.com/openplayerjs/openplayerjs/pull/676)) @renovate[bot]
- **[deps]** update postcss ([#675](https://github.com/openplayerjs/openplayerjs/pull/675)) @renovate[bot]
- **[deps]** update dependency undici to v7.29.1 ([#674](https://github.com/openplayerjs/openplayerjs/pull/674)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.2 ([#673](https://github.com/openplayerjs/openplayerjs/pull/673)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.7 ([#672](https://github.com/openplayerjs/openplayerjs/pull/672)) @renovate[bot]
- **[deps]** update dependency svgo to v4.1.0 [security] ([#671](https://github.com/openplayerjs/openplayerjs/pull/671)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.0 (93e79f8) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-73wf-gq98-2v4g / GHSA-c83g-rgw3-j3cx (93e79f8) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.1 ([#669](https://github.com/openplayerjs/openplayerjs/pull/669)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.37.9 ([#667](https://github.com/openplayerjs/openplayerjs/pull/667)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.2 ([#666](https://github.com/openplayerjs/openplayerjs/pull/666)) @renovate[bot]

#### Tests

- **[ads]** load example ads from JW Player instead of Google ([#751](https://github.com/openplayerjs/openplayerjs/pull/751)) @rafa8626

## [3.6.6](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.6) (2026-12-14)

_December 14, 2026_

### `@openplayerjs/player@3.6.6`

#### Performance Improvements

- **[player]** resolve isMobile() once in ProgressControl instead of per pointer/input event ([#749](https://github.com/openplayerjs/openplayerjs/pull/749)) @rafa8626

### `@openplayerjs/ads@3.6.6`

#### Chores

- **[deps]** update dependency @types/dailymotion__vast-client to v6.4.1 ([#707](https://github.com/openplayerjs/openplayerjs/pull/707)) @renovate[bot]

### General

#### Bug Fixes

- **[deps]** scope minimatch override to vulnerable range (29b58e4) @rafa8626
- **[repo]** write range-scoped overrides in audit-fix (29b58e4) @rafa8626

#### Chores

- **[deps]** update dependency glob to v14.0.9 ([#746](https://github.com/openplayerjs/openplayerjs/pull/746)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.5 ([#747](https://github.com/openplayerjs/openplayerjs/pull/747)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.3 ([#748](https://github.com/openplayerjs/openplayerjs/pull/748)) @renovate[bot]
- **[deps]** update dependency cross-spawn to v7.1.2 ([#745](https://github.com/openplayerjs/openplayerjs/pull/745)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.17 ([#743](https://github.com/openplayerjs/openplayerjs/pull/743)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.4 ([#744](https://github.com/openplayerjs/openplayerjs/pull/744)) @renovate[bot]
- **[deps]** Fixed CVE-2024-36138 and CVE-2026-140012 vulnerabilities (e5fbbf5) @rafa8626
- **[deps]** update dependency glob to v14.0.7 ([#741](https://github.com/openplayerjs/openplayerjs/pull/741)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.7 ([#742](https://github.com/openplayerjs/openplayerjs/pull/742)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.2 ([#740](https://github.com/openplayerjs/openplayerjs/pull/740)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.19.4 ([#739](https://github.com/openplayerjs/openplayerjs/pull/739)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.65.2 ([#738](https://github.com/openplayerjs/openplayerjs/pull/738)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.16 ([#737](https://github.com/openplayerjs/openplayerjs/pull/737)) @renovate[bot]
- **[deps]** update dependency ws to v8.23.0 ([#735](https://github.com/openplayerjs/openplayerjs/pull/735)) @renovate[bot]
- **[deps]** update eslint ([#736](https://github.com/openplayerjs/openplayerjs/pull/736)) @renovate[bot]
- **[deps]** update dependency turbo to v2.11.13 ([#734](https://github.com/openplayerjs/openplayerjs/pull/734)) @renovate[bot]
- **[deps]** update dependency tslib to v2.9.1 ([#733](https://github.com/openplayerjs/openplayerjs/pull/733)) @renovate[bot]
- **[deps]** update dependency rollup to v4.68.8 ([#731](https://github.com/openplayerjs/openplayerjs/pull/731)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.1.0 ([#732](https://github.com/openplayerjs/openplayerjs/pull/732)) @renovate[bot]
- **[deps]** update dependency rollup to v4.68.5 ([#730](https://github.com/openplayerjs/openplayerjs/pull/730)) @renovate[bot]
- **[deps]** update dependency prettier to v3.10.1 ([#729](https://github.com/openplayerjs/openplayerjs/pull/729)) @renovate[bot]
- **[deps]** update postcss ([#727](https://github.com/openplayerjs/openplayerjs/pull/727)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.65.1 ([#728](https://github.com/openplayerjs/openplayerjs/pull/728)) @renovate[bot]
- **[deps]** update dependency serve to v14.2.8 ([#725](https://github.com/openplayerjs/openplayerjs/pull/725)) @renovate[bot]
- **[deps]** update dependency undici to v7.30.2 ([#726](https://github.com/openplayerjs/openplayerjs/pull/726)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.6 ([#724](https://github.com/openplayerjs/openplayerjs/pull/724)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.13 ([#723](https://github.com/openplayerjs/openplayerjs/pull/723)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.6 ([#720](https://github.com/openplayerjs/openplayerjs/pull/720)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.4 ([#721](https://github.com/openplayerjs/openplayerjs/pull/721)) @renovate[bot]
- **[deps]** update dependency serve to v14.2.7 ([#722](https://github.com/openplayerjs/openplayerjs/pull/722)) @renovate[bot]
- **[deps]** update dependency @babel/core to v7.29.13 ([#719](https://github.com/openplayerjs/openplayerjs/pull/719)) @renovate[bot]
- **[deps]** update dependency dotenv-cli to v11.1.0 ([#718](https://github.com/openplayerjs/openplayerjs/pull/718)) @renovate[bot]
- **[deps]** update postcss ([#717](https://github.com/openplayerjs/openplayerjs/pull/717)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.4 ([#715](https://github.com/openplayerjs/openplayerjs/pull/715)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.6 ([#716](https://github.com/openplayerjs/openplayerjs/pull/716)) @renovate[bot]
- **[deps]** update dependency glob to v14.0.3 ([#714](https://github.com/openplayerjs/openplayerjs/pull/714)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.5 ([#713](https://github.com/openplayerjs/openplayerjs/pull/713)) @renovate[bot]
- **[deps]** Reverted minimatch addition to avoid errors in workflow (3e50af5) @rafa8626
- **[deps]** Upgraded undici, minimatch and glob to fix various vulnerabilities; ignored GHSA-gcqx-w48m-w2h4 for now (8054f46) @rafa8626
- **[deps]** update dependency serialize-javascript to v7.1.4 ([#711](https://github.com/openplayerjs/openplayerjs/pull/711)) @renovate[bot]
- **[deps]** update rollup ([#712](https://github.com/openplayerjs/openplayerjs/pull/712)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.32 ([#710](https://github.com/openplayerjs/openplayerjs/pull/710)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.5 ([#709](https://github.com/openplayerjs/openplayerjs/pull/709)) @renovate[bot]
- **[deps]** update postcss ([#705](https://github.com/openplayerjs/openplayerjs/pull/705)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.64.1 ([#706](https://github.com/openplayerjs/openplayerjs/pull/706)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.19.2 ([#708](https://github.com/openplayerjs/openplayerjs/pull/708)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.9 ([#703](https://github.com/openplayerjs/openplayerjs/pull/703)) @renovate[bot]
- **[deps]** update dependency ts-jest to v29.4.15 ([#704](https://github.com/openplayerjs/openplayerjs/pull/704)) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-xw65-4hp5-5hc7, GHSA-vc2v-76pw-4v95, GHSA-8r5x-fm3f-whwj and GHSA-p8wg-vrv2-v86f (dea43dc) @rafa8626
- **[deps]** update dependency ip-address to v10.7.4 ([#701](https://github.com/openplayerjs/openplayerjs/pull/701)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.10 ([#702](https://github.com/openplayerjs/openplayerjs/pull/702)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.3 ([#700](https://github.com/openplayerjs/openplayerjs/pull/700)) @renovate[bot]
- **[deps]** update actions/upload-artifact action to v7.0.2 ([#699](https://github.com/openplayerjs/openplayerjs/pull/699)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v6.2.2 ([#695](https://github.com/openplayerjs/openplayerjs/pull/695)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.3 ([#696](https://github.com/openplayerjs/openplayerjs/pull/696)) @renovate[bot]
- **[deps]** update dependency nanoid to v3.3.20 ([#697](https://github.com/openplayerjs/openplayerjs/pull/697)) @renovate[bot]
- **[deps]** update postcss ([#698](https://github.com/openplayerjs/openplayerjs/pull/698)) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.4 ([#691](https://github.com/openplayerjs/openplayerjs/pull/691)) @renovate[bot]
- **[deps]** update dependency rollup to v4.63.5 ([#693](https://github.com/openplayerjs/openplayerjs/pull/693)) @renovate[bot]
- **[deps]** update jest ([#694](https://github.com/openplayerjs/openplayerjs/pull/694)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.9 ([#692](https://github.com/openplayerjs/openplayerjs/pull/692)) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-gfhx-hw2g-v5hg and GHSA-c475-qrg2-pj4r; ignored GHSA-vfj7-8cjw-p6xm (4fc0d79) @rafa8626
- **[deps]** update dependency rollup to v4.63.4 ([#690](https://github.com/openplayerjs/openplayerjs/pull/690)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.8 ([#689](https://github.com/openplayerjs/openplayerjs/pull/689)) @renovate[bot]
- **[deps]** update dependency nanoid to v3.3.19 ([#687](https://github.com/openplayerjs/openplayerjs/pull/687)) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.3 ([#688](https://github.com/openplayerjs/openplayerjs/pull/688)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.2 ([#686](https://github.com/openplayerjs/openplayerjs/pull/686)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.6 ([#685](https://github.com/openplayerjs/openplayerjs/pull/685)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.8 ([#683](https://github.com/openplayerjs/openplayerjs/pull/683)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.3 ([#684](https://github.com/openplayerjs/openplayerjs/pull/684)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.12 ([#682](https://github.com/openplayerjs/openplayerjs/pull/682)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.5 ([#681](https://github.com/openplayerjs/openplayerjs/pull/681)) @renovate[bot]
- **[deps]** Upgraded pnpm to v12.4.1 (38f61ac) @rafa8626
- **[deps]** update jest to v30.5.1 (afe90a7) @renovate[bot]
- **[deps]** Added @parcel/watcher in the allowBuilds list (afe90a7) @renovate[bot]
- **[deps]** update eslint ([#678](https://github.com/openplayerjs/openplayerjs/pull/678)) @renovate[bot]
- **[deps]** update dependency rollup to v4.63.1 ([#677](https://github.com/openplayerjs/openplayerjs/pull/677)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.63.0 ([#676](https://github.com/openplayerjs/openplayerjs/pull/676)) @renovate[bot]
- **[deps]** update postcss ([#675](https://github.com/openplayerjs/openplayerjs/pull/675)) @renovate[bot]
- **[deps]** update dependency undici to v7.29.1 ([#674](https://github.com/openplayerjs/openplayerjs/pull/674)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.2 ([#673](https://github.com/openplayerjs/openplayerjs/pull/673)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.7 ([#672](https://github.com/openplayerjs/openplayerjs/pull/672)) @renovate[bot]
- **[deps]** update dependency svgo to v4.1.0 [security] ([#671](https://github.com/openplayerjs/openplayerjs/pull/671)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.7.0 (93e79f8) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-73wf-gq98-2v4g / GHSA-c83g-rgw3-j3cx (93e79f8) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.1 ([#669](https://github.com/openplayerjs/openplayerjs/pull/669)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.37.9 ([#667](https://github.com/openplayerjs/openplayerjs/pull/667)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.2 ([#666](https://github.com/openplayerjs/openplayerjs/pull/666)) @renovate[bot]

## [3.6.5](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.5) (2026-09-08)

_September 8, 2026_

### `@openplayerjs/player@3.6.5`

#### Bug Fixes

- **[player]** Added new media queries to avoid trap hover styles in mobile or hybrid devices (c26c29e) @rafa8626

### General

#### Chores

- **[deps]** update dependency ip-address to v10.7.0 (93e79f8) @renovate[bot]
- **[deps]** Fixed vulnerabilities GHSA-73wf-gq98-2v4g / GHSA-c83g-rgw3-j3cx (93e79f8) @renovate[bot]
- **[deps]** update dependency postcss-preset-env to v11.5.1 ([#669](https://github.com/openplayerjs/openplayerjs/pull/669)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.37.9 ([#667](https://github.com/openplayerjs/openplayerjs/pull/667)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.2 ([#666](https://github.com/openplayerjs/openplayerjs/pull/666)) @renovate[bot]

## [3.6.5](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.5) (2026-09-01)

_September 1, 2026_

### `@openplayerjs/ads@3.6.5`

#### Performance Improvements

- **[ads]** cache derived break id/input across repeated schedule lookups ([#664](https://github.com/openplayerjs/openplayerjs/pull/664)) @rafa8626

### General

#### Chores

- **[deps]** update github/codeql-action action to v4.37.8 ([#663](https://github.com/openplayerjs/openplayerjs/pull/663)) @renovate[bot]
- **[deps]** update dependency turbo to v2.10.12 ([#662](https://github.com/openplayerjs/openplayerjs/pull/662)) @renovate[bot]
- **[deps]** update dependency picomatch to v4.0.7 ([#661](https://github.com/openplayerjs/openplayerjs/pull/661)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.1 ([#660](https://github.com/openplayerjs/openplayerjs/pull/660)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.6 ([#659](https://github.com/openplayerjs/openplayerjs/pull/659)) @renovate[bot]
- **[deps]** update dependency @xmldom/xmldom to v0.9.12 ([#658](https://github.com/openplayerjs/openplayerjs/pull/658)) @renovate[bot]

## [3.6.4](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.4) (2026-08-25)

_August 25, 2026_

### `@openplayerjs/core@3.6.4`

#### Performance Improvements

- **[core]** make Core.emit's plugin notification a single pass ([#657](https://github.com/openplayerjs/openplayerjs/pull/657)) @rafa8626

### `@openplayerjs/player@3.6.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.4`

### `@openplayerjs/hls@3.6.4`

#### Refactoring

- **[hls]** drop dead options param from onAdapterEvent bookkeeping ([#656](https://github.com/openplayerjs/openplayerjs/pull/656)) @rafa8626

### `@openplayerjs/ads@3.6.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.4`

### `@openplayerjs/youtube@3.6.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.4`

### General

#### Chores

- **[deps]** update dependency @xmldom/xmldom to v0.9.11 ([#652](https://github.com/openplayerjs/openplayerjs/pull/652)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.37.7 ([#654](https://github.com/openplayerjs/openplayerjs/pull/654)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.7.0 ([#655](https://github.com/openplayerjs/openplayerjs/pull/655)) @renovate[bot]
- **[deps]** update dependency turbo to v2.10.11 ([#653](https://github.com/openplayerjs/openplayerjs/pull/653)) @renovate[bot]

## [3.6.3](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.3) (2026-08-18)

_August 18, 2026_

### `@openplayerjs/ads@3.6.3`

#### Performance Improvements

- **[ads]** hoist setSafeHTMLFn's blocked-tags Set to module scope ([#651](https://github.com/openplayerjs/openplayerjs/pull/651)) @rafa8626

### General

#### Bug Fixes

- **[ci]** revert overrides edit when audit-fix's pnpm install fails ([#640](https://github.com/openplayerjs/openplayerjs/pull/640)) @rafa8626

#### Chores

- **[deps]** update node.js to v26.7.0 ([#650](https://github.com/openplayerjs/openplayerjs/pull/650)) @renovate[bot]
- **[deps]** update eslint ([#649](https://github.com/openplayerjs/openplayerjs/pull/649)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.5.0 ([#648](https://github.com/openplayerjs/openplayerjs/pull/648)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.37.6 ([#647](https://github.com/openplayerjs/openplayerjs/pull/647)) @renovate[bot]
- **[deps]** update dependency ws to v8.21.3 ([#646](https://github.com/openplayerjs/openplayerjs/pull/646)) @renovate[bot]
- **[deps]** update dependency turbo to v2.10.9 ([#645](https://github.com/openplayerjs/openplayerjs/pull/645)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.26 ([#644](https://github.com/openplayerjs/openplayerjs/pull/644)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.6.18 ([#643](https://github.com/openplayerjs/openplayerjs/pull/643)) @renovate[bot]
- **[deps]** Fixed vulnerability GHSA-2v37-7h3g-55p8 (fce0897) @rafa8626

## [3.6.2](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.2) (2026-08-16)

_August 16, 2026_

### `@openplayerjs/player@3.6.2`

#### Performance Improvements

- **[player]** cache SettingsRegistry.list()'s sorted result ([#642](https://github.com/openplayerjs/openplayerjs/pull/642)) @rafa8626

#### Refactoring

- **[player]** dedupe redundant textTracks reads in CaptionsControl ([#641](https://github.com/openplayerjs/openplayerjs/pull/641)) @rafa8626

### General

#### Bug Fixes

- **[ci]** revert overrides edit when audit-fix's pnpm install fails ([#640](https://github.com/openplayerjs/openplayerjs/pull/640)) @rafa8626

#### Chores

- **[deps]** Fixed vulnerability GHSA-2v37-7h3g-55p8 (fce0897) @rafa8626

## [3.6.2](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/ads%403.6.2) (2026-08-12)

_August 12, 2026_

### `@openplayerjs/ads@3.6.2`

#### Refactoring

- **[ads]** dedupe SCTE35-IN break-id resolution in SsaiAdStrategy ([#639](https://github.com/openplayerjs/openplayerjs/pull/639)) @rafa8626
  - All 44 existing ads.ssai.test.ts tests pass unmodified; two of them
  - Added one new regression test for the third call site (the legacy
  - Full G0 gate green: type-check, lint, build, test (1154 tests,
  - No new as any/@ts-ignore/@ts-expect-error/eslint-disable.
  - dist/types/ diffed master vs. this branch: packages/ads/dist/types/
- **[ads]** avoid redundant getVastInputFromBreak calls in AdScheduler ([#638](https://github.com/openplayerjs/openplayerjs/pull/638)) @rafa8626
  - New regression tests spy on AdScheduler.getVastInputFromBreak and
  - Full G0 gate green: type-check, lint, build, test (1152 tests,
  - No new as any/@ts-ignore/@ts-expect-error/eslint-disable.
  - dist/types/ diffed master vs. this branch: packages/ads/dist/types/
  - Touched files: packages/ads/src/schedule.ts and its __tests__ file

### General

#### Features

- **[ci,repo]** auto-resolve audit findings and flag missing tests on PRs (e370277) @rafa8626
  - scripts/audit-fix.cjs + the `audit-fix` job in dependency-audit.yml: when
  - scripts/test-gap-check.cjs + test-gap-check.yml: diffs each PR against its
- **[repo]** add on-demand optimize skill (no CI wiring) (e370277) @rafa8626

#### Bug Fixes

- **[release]** verify github token before publishing and credit real handles ([#629](https://github.com/openplayerjs/openplayerjs/pull/629)) @rafa8626

#### Chores

- **[deps]** update dependency @playwright/test to v1.62.1 ([#630](https://github.com/openplayerjs/openplayerjs/pull/630)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.25 ([#632](https://github.com/openplayerjs/openplayerjs/pull/632)) @renovate[bot]
- **[deps]** update dependency rollup to v4.62.4 ([#633](https://github.com/openplayerjs/openplayerjs/pull/633)) @renovate[bot]
- **[deps]** bump js-yaml and nanoid overrides for security fixes ([#634](https://github.com/openplayerjs/openplayerjs/pull/634)) @rafa8626
  - js-yaml 4.3.0 -> 4.3.1: patches CVE-2026-59870, quadratic CPU
  - nanoid: pin override to 3.3.17 (was resolving to 3.3.16 via

#### Tests

- **[player]** debounce clickPlay's class check past the ad-intercept flash ([#636](https://github.com/openplayerjs/openplayerjs/pull/636)) @rafa8626

#### CI

- **[ci]** skip unit-test run in Test + Coveralls when no .ts files changed (e370277) @rafa8626
- **[ci]** skip Build and ESLint jobs when the diff can't affect them (e370277) @rafa8626
  - build.yml gates on: *.ts, *.css, tsconfig*.json, rollup.config.mjs,
  - linter.yml gates on the narrower set `pnpm run lint` actually touches:

## [3.6.1](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.6.1) (2026-08-12)

_August 12, 2026_

### `@openplayerjs/player@3.6.1`

#### Performance Improvements

- **[player]** cache root offset in progress tooltip pointermove handler ([#637](https://github.com/openplayerjs/openplayerjs/pull/637)) @rafa8626
  - New regression test spies on root.getBoundingClientRect and asserts
  - Full G0 gate green: type-check, lint, build, test (1150 tests,
  - No new as any/@ts-ignore/@ts-expect-error/eslint-disable.
  - dist/types/ diffed before vs after: controls/progress.d.ts is
  - Touched files: packages/player/src/controls/progress.ts and its

### General

#### Features

- **[ci,repo]** auto-resolve audit findings and flag missing tests on PRs (e370277) @rafa8626
  - scripts/audit-fix.cjs + the `audit-fix` job in dependency-audit.yml: when
  - scripts/test-gap-check.cjs + test-gap-check.yml: diffs each PR against its
- **[repo]** add on-demand optimize skill (no CI wiring) (e370277) @rafa8626

#### Bug Fixes

- **[release]** verify github token before publishing and credit real handles ([#629](https://github.com/openplayerjs/openplayerjs/pull/629)) @rafa8626

#### Chores

- **[deps]** update dependency @playwright/test to v1.62.1 ([#630](https://github.com/openplayerjs/openplayerjs/pull/630)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.25 ([#632](https://github.com/openplayerjs/openplayerjs/pull/632)) @renovate[bot]
- **[deps]** update dependency rollup to v4.62.4 ([#633](https://github.com/openplayerjs/openplayerjs/pull/633)) @renovate[bot]
- **[deps]** bump js-yaml and nanoid overrides for security fixes ([#634](https://github.com/openplayerjs/openplayerjs/pull/634)) @rafa8626
  - js-yaml 4.3.0 -> 4.3.1: patches CVE-2026-59870, quadratic CPU
  - nanoid: pin override to 3.3.17 (was resolving to 3.3.16 via

#### Tests

- **[player]** debounce clickPlay's class check past the ad-intercept flash ([#636](https://github.com/openplayerjs/openplayerjs/pull/636)) @rafa8626

#### CI

- **[ci]** skip unit-test run in Test + Coveralls when no .ts files changed (e370277) @rafa8626
- **[ci]** skip Build and ESLint jobs when the diff can't affect them (e370277) @rafa8626
  - build.yml gates on: *.ts, *.css, tsconfig*.json, rollup.config.mjs,
  - linter.yml gates on the narrower set `pnpm run lint` actually touches:

## [3.6.1](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.6.1) (2026-08-04)

_August 3, 2026_

### `@openplayerjs/ads@3.6.1`

#### Bug Fixes

- **[ads]** recover vmap breaks when the parser library throws (919ec28) @rafa8626
- **[repo]** replace dead example video and de-flake live progress assertion (919ec28) @rafa8626

### General

#### Features

- **[release]** publish a GitHub Release per version from the orchestrator ([#603](https://github.com/openplayerjs/openplayerjs/pull/603)) @rafa8626
  - lockstep / same-version cycles -> a single umbrella release tagged
  - diverged cycles -> one release per package on its existing

#### Bug Fixes

- **[deps]** Added exclusion for package to accept vulnerability (c72393f) @rafa8626
- **[deps]** Fixed vulnerabilities: GHSA-mh99-v99m-4gvg, GHSA-2p49-hgcm-8545 and GHSA-v2hh-gcrm-f6hx (13819d8) @rafa8626
- **[deps]** repair broken pnpm-lock.yaml js-yaml entry (cdb81ce) @rafa8626

#### Documentation

- **[repo]** rewrite CLAUDE.md as operating manual and add AI skills ([#602](https://github.com/openplayerjs/openplayerjs/pull/602)) @rafa8626

#### Chores

- **[deps]** update dependency postcss to v8.5.23 [security] ([#626](https://github.com/openplayerjs/openplayerjs/pull/626)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.6 (5b3cf5b) @renovate[bot]
- **[deps]** Fixed vulnerabilities: GHSA-4cwx-7wf7-3272, GHSA-7p8r-x3mc-p8w7, GHSA-mwp4-54f8-5fhr, GHSA-rgw5-rvv9-x895 (5b3cf5b) @renovate[bot]
- **[deps]** update postcss ([#617](https://github.com/openplayerjs/openplayerjs/pull/617)) @renovate[bot]
- **[deps]** update actions/checkout action to v6.1.0 ([#618](https://github.com/openplayerjs/openplayerjs/pull/618)) @renovate[bot]
- **[deps]** update dependency turbo to v2.10.7 ([#619](https://github.com/openplayerjs/openplayerjs/pull/619)) @renovate[bot]
- **[deps]** update eslint ([#620](https://github.com/openplayerjs/openplayerjs/pull/620)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.37.3 ([#621](https://github.com/openplayerjs/openplayerjs/pull/621)) @renovate[bot]
- **[deps]** update coverallsapp/github-action action to v2.3.8 ([#622](https://github.com/openplayerjs/openplayerjs/pull/622)) @renovate[bot]
- **[deps]** update dependency rollup to v4.62.3 ([#623](https://github.com/openplayerjs/openplayerjs/pull/623)) @renovate[bot]
- **[deps]** update dependency ts-jest to v29.4.12 ([#624](https://github.com/openplayerjs/openplayerjs/pull/624)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.62.0 ([#625](https://github.com/openplayerjs/openplayerjs/pull/625)) @renovate[bot]
- **[deps]** update dependency ws to v8.21.1 ([#613](https://github.com/openplayerjs/openplayerjs/pull/613)) @renovate[bot]
- **[deps]** update actions/setup-node action to v6.5.0 ([#614](https://github.com/openplayerjs/openplayerjs/pull/614)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.5 ([#612](https://github.com/openplayerjs/openplayerjs/pull/612)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.19 ([#611](https://github.com/openplayerjs/openplayerjs/pull/611)) @renovate[bot]
- **[deps]** update dependency prettier to v3.9.4 ([#610](https://github.com/openplayerjs/openplayerjs/pull/610)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.3 ([#609](https://github.com/openplayerjs/openplayerjs/pull/609)) @renovate[bot]
- **[deps]** update github/codeql-action action to v4.36.3 ([#608](https://github.com/openplayerjs/openplayerjs/pull/608)) @renovate[bot]
- **[deps]** update dependency picomatch to v4.0.5 ([#607](https://github.com/openplayerjs/openplayerjs/pull/607)) @renovate[bot]
- **[deps]** update dependency js-yaml to v4.3.0 ([#601](https://github.com/openplayerjs/openplayerjs/pull/601)) @renovate[bot]
- **[deps]** update postcss ([#600](https://github.com/openplayerjs/openplayerjs/pull/600)) @renovate[bot]
- **[deps]** update dependency fast-uri to v3.1.3 ([#599](https://github.com/openplayerjs/openplayerjs/pull/599)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.7 ([#598](https://github.com/openplayerjs/openplayerjs/pull/598)) @renovate[bot]

## [3.6.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.6.0) (2026-07-01)

_July 1, 2026_

### `@openplayerjs/player@3.6.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.0`

### `@openplayerjs/hls@3.6.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.0`

### `@openplayerjs/ads@3.6.0`

#### Refactoring

- **[ads]** centralise constants and split SIMID transport into SimidRpcChannel (c6b238c) @rafa8626
  - Add `constants.ts` with the named thresholds/limits (skip near-end, seek delta,
  - Split the 751-line simid.ts into three files by extracting the module's own code:
  - `simid-protocol.ts` — SIMID 1.2 message constants + wire types.
  - `simid-rpc.ts` — `SimidRpcChannel`: postMessage transport (counter, pending
  - `simid.ts` — `SimidSession extends SimidRpcChannel`: session handshake, media

### `@openplayerjs/youtube@3.6.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.6.0`

### General

#### Bug Fixes

- **[repo]** Removed comments and flag from JSON file (c6b238c) @rafa8626

#### Refactoring

- **[repo]** strict typing, package event hierarchy, and tooling modernization (c6b238c) @rafa8626
  - Remove every `@typescript-eslint/no-explicit-any` in source and test files;
  - `PlayerEventPayloadMap` is now an augmentable `interface` declaring ONLY
  - Moved all `ads:*` events into `packages/ads/src/events.ts`; unified the ad
  - Removed the three HLS events (`media:duration`, `playback:error`,
  - Bump target ES2020 -> ES2022 + explicit `lib` (incl. ESNext.Disposable):

#### Chores

- **[ci]** make Coveralls report-only so small coverage decreases don't block merges (c6b238c) @rafa8626
- **[deps]** update dependency rollup to v4.62.2 ([#596](https://github.com/openplayerjs/openplayerjs/pull/596)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.61.1 ([#595](https://github.com/openplayerjs/openplayerjs/pull/595)) @renovate[bot]
- **[deps]** update node.js to v26.3.1 ([#590](https://github.com/openplayerjs/openplayerjs/pull/590)) @renovate[bot]
- **[deps]** update jest ([#594](https://github.com/openplayerjs/openplayerjs/pull/594)) @renovate[bot]
- **[deps]** update eslint ([#593](https://github.com/openplayerjs/openplayerjs/pull/593)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.13.2 ([#589](https://github.com/openplayerjs/openplayerjs/pull/589)) @renovate[bot]
- **[deps]** update postcss ([#591](https://github.com/openplayerjs/openplayerjs/pull/591)) @renovate[bot]
- **[deps]** update turbo monorepo to v2.9.18 ([#592](https://github.com/openplayerjs/openplayerjs/pull/592)) @renovate[bot]

## [3.5.6](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.5.6) (2026-06-21)

_June 21, 2026_

### `@openplayerjs/core@3.5.6`

#### Bug Fixes

- **[core]** set isLive=true immediately when config.duration is Infinity (3f5e34d) @rafa8626

#### Reverts

- **[core]** remove constructor isLive shortcut for config.duration=Infinity (3f5e34d) @rafa8626

### `@openplayerjs/player@3.5.6`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.6`

### `@openplayerjs/hls@3.5.6`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.6`

### `@openplayerjs/ads@3.5.6`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.6`

### `@openplayerjs/youtube@3.5.6`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.6`

### General

#### Features

- **[core,player]** sourceFallback on by default, isLive from Infinity, showLiveCurrentTime config (3f5e34d) @rafa8626
  - sourceFallback defaults to true so multiple <source> tags fall back
  - Core.load() and the src setter reset isLive to false on each new source;
  - PlayerUIConfig gains showLiveCurrentTime (default false); when true the
  - Unit tests updated: sourceFallback default, isLive lifecycle, showLiveCurrentTime
  - E2E: live.spec verifies isLive flag and both hidden/visible currentTime

## [3.5.5](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.5.5) (2026-06-20)

_June 19, 2026_

### `@openplayerjs/player@3.5.5`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.5`

### `@openplayerjs/hls@3.5.5`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.5`

### `@openplayerjs/ads@3.5.5`

#### Bug Fixes

- **[ads]** normalize ads.error payload to include message string and error object ([#586](https://github.com/openplayerjs/openplayerjs/pull/586)) @rafa8626

### `@openplayerjs/youtube@3.5.5`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.5`

### General

#### Bug Fixes

- **[core,ads,hls,player]** fix zero-seek bug, v() caching, and expand meaningful test coverage ([#587](https://github.com/openplayerjs/openplayerjs/pull/587)) @rafa8626
  - core: fix startTime=0 silently skipped by falsy check (if (this._currentTime) → !== 0)
  - ads/csai: cache v() getter in cmd:play/setVolume/setMuted handlers to prevent stale-ref bugs
  - tests: add startTime=0/30 seek tests, shouldForceMute (autoplay/non-autoplay) paths,
  - CLAUDE.md: update coverage gap note (csai.ts is the remaining weak spot)

#### Documentation

- **[repo]** add local dev, release workflow, ads architecture, and event extension guidance ([#585](https://github.com/openplayerjs/openplayerjs/pull/585)) @rafa8626
  - Add Local Development section with all pnpm scripts (build, watch, test, e2e, lint, type-check)
  - Add Releases section documenting the lockstep vs. independent release rules and all release:* commands
  - Add Ads Plugin Architecture section covering adSourcesMode waterfall/playlist, resumeContent opt-out, VMAP deferral, and source:set reset behavior
  - Clarify PlayerEventPayloadMap file path and how to extend typed events
  - Fix packages/player description to include package name (@openplayerjs/player)

#### Chores

- **[deps]** fix audit vulnerabilities via pnpm overrides (3d11205) @rafa8626

## [3.5.4](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.5.4) (2026-06-19)

_June 19, 2026_

### `@openplayerjs/core@3.5.4`

#### Features

- **[core]** add source fallback with source:fallback event (9c160a8) @rafa8626

### `@openplayerjs/player@3.5.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.4`

### `@openplayerjs/hls@3.5.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.4`

### `@openplayerjs/ads@3.5.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.4`

### `@openplayerjs/youtube@3.5.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.5.4`

### General

#### Bug Fixes

- **[deps]** Upgraded Node version to 26.3.0 (400e370) @renovate[bot]
- **[deps]** Updated lock (9d1e6b3) @renovate[bot]
- **[repo]** Fix lockstep version skipping packages ahead of core (ca9bb1b) @rafa8626

#### Documentation

- **[docs]** fix CDN links to use scoped packages with @latest (2ec8dca) @rafa8626

#### Chores

- **[repo]** suppress Node deprecation warnings in test and e2e scripts (4a17a5e) @rafa8626
- **[deps]** update dependency @types/node to v24.13.1 ([#583](https://github.com/openplayerjs/openplayerjs/pull/583)) @renovate[bot]
- **[deps]** update turbo monorepo to v2.9.17 ([#582](https://github.com/openplayerjs/openplayerjs/pull/582)) @renovate[bot]
- **[deps]** pin dependencies (400e370) @renovate[bot]
- **[deps]** update rollup to v4.61.1 ([#581](https://github.com/openplayerjs/openplayerjs/pull/581)) @renovate[bot]
- **[deps]** update dependency prettier to v3.8.4 ([#580](https://github.com/openplayerjs/openplayerjs/pull/580)) @renovate[bot]
- **[deps]** update rollup (9d1e6b3) @renovate[bot]
- **[deps]** update actions/checkout digest to df4cb1c ([#574](https://github.com/openplayerjs/openplayerjs/pull/574)) @renovate[bot]
- **[deps]** update github/codeql-action digest to 8aad20d ([#575](https://github.com/openplayerjs/openplayerjs/pull/575)) @renovate[bot]
- **[deps]** update dependency turbo to v2.9.15 ([#570](https://github.com/openplayerjs/openplayerjs/pull/570)) @renovate[bot]
- **[deps]** update dependency stylelint to v17.12.0 ([#571](https://github.com/openplayerjs/openplayerjs/pull/571)) @renovate[bot]

#### Tests

- **[repo]** add source-fallback e2e spec with full player UI (7f4915a) @rafa8626

## [3.5.3](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.5.3) (2026-05-27)

_May 26, 2026_

### `@openplayerjs/player@3.5.3`

#### Features

- **[repo]** Added new GitHub Action to publish packages without access tokens (4511cd1) @rafa8626

#### Bug Fixes

- **[player]** Set flag to reset current time and dispatched event in play button when setting source; fixes #567 (9f42e64) @rafa8626
- **[repo]** Fixed release scripts to write CHANGELOG file correctly on each release, even per package (96b6ada) @rafa8626

### General

#### Bug Fixes

- **[repo]** Fix lockstep version skipping packages ahead of core (ca9bb1b) @rafa8626

## [3.4.4](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.4.4) (2026-05-27)

_May 26, 2026_

### `@openplayerjs/core@3.4.4`

#### Bug Fixes

- **[core]** Added conditional to avoid loading source when preload is `none`; fixes #562 (48ed8b1) @rafa8626

### `@openplayerjs/hls@3.4.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.4`

### `@openplayerjs/ads@3.4.4`

#### Bug Fixes

- **[deps]** update dependency @dailymotion/vast-client to v6.4.5 ([#557](https://github.com/openplayerjs/openplayerjs/pull/557)) @renovate[bot]

### `@openplayerjs/youtube@3.4.4`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.4`

### General

#### Features

- **[repo]** Added new GitHub Action to publish packages without access tokens (4511cd1) @rafa8626

#### Bug Fixes

- **[repo]** Fixed release scripts to write CHANGELOG file correctly on each release, even per package (96b6ada) @rafa8626
- **[player]** Set flag to reset current time and dispatched event in play button when setting source; fixes #567 (9f42e64) @rafa8626
- **[player]** Fixed script to add CHANGELOG when releasing a version; added missing command to update stylesheet in player before release (45932b4) @rafa8626
- **[repo]** Fixed orchestrator script to avoid overriding versions (c899f29) @rafa8626

#### Chores

- **[deps]** Upgraded Node to v26.2.0 (87bdf72) @rafa8626
- **[deps]** update eslint ([#566](https://github.com/openplayerjs/openplayerjs/pull/566)) @renovate[bot]
- **[deps]** update postcss ([#565](https://github.com/openplayerjs/openplayerjs/pull/565)) @renovate[bot]
- **[deps]** update dependency rollup to v4.60.4 ([#564](https://github.com/openplayerjs/openplayerjs/pull/564)) @renovate[bot]
- **[deps]** update dependency turbo to v2.9.14 [security] ([#560](https://github.com/openplayerjs/openplayerjs/pull/560)) @renovate[bot]
- **[deps]** update github/codeql-action digest to 7211b7c ([#555](https://github.com/openplayerjs/openplayerjs/pull/555)) @renovate[bot]
- **[deps]** update dependency ip-address to v10.2.0 ([#559](https://github.com/openplayerjs/openplayerjs/pull/559)) @renovate[bot]
- **[deps]** update dependency @playwright/test to v1.60.0 ([#558](https://github.com/openplayerjs/openplayerjs/pull/558)) @renovate[bot]
- **[deps]** update dependency @types/node to v24.12.4 ([#556](https://github.com/openplayerjs/openplayerjs/pull/556)) @renovate[bot]

## [3.5.2](https://github.com/openplayerjs/openplayerjs/compare/@openplayerjs/player@3.5.1...@openplayerjs/player@3.5.2) (2026-05-18)

### Bug Fixes

- **player:** Fixed script to add CHANGELOG when releasing a version; added missing command to update stylesheet in player before release ([45932b4](https://github.com/openplayerjs/openplayerjs/commit/45932b408d7476f9a1090f27a94ead78e067c07c))

## [3.5.1](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.5.1) (2026-05-18)

_May 17, 2026_

### `@openplayerjs/player@3.5.1`

#### Bug Fixes

- **[player]** Fixed script to add CHANGELOG when releasing a version; added missing command to update stylesheet in player before release (45932b4) @rafa8626

### General

#### Bug Fixes

- **[repo]** Fixed orchestrator script to avoid overriding versions (c899f29) @rafa8626

## [3.5.1](https://github.com/openplayerjs/openplayerjs/compare/@openplayerjs/player@3.5.0...@openplayerjs/player@3.5.1) (2026-05-18)

### Bug Fixes

- **docs:** Added missing configuration to update CHANGELOG if individual package is released ([b04d5f7](https://github.com/openplayerjs/openplayerjs/commit/b04d5f7eeb7ab51c66b6767d45343476d0cb59be))
- **player:** Fixed failing unit test; switched DOM by CSS in time delimiter to show it ([3063aec](https://github.com/openplayerjs/openplayerjs/commit/3063aeccad8ec589681dacd439aa4c82a9dc8729))
- **player:** Fixed issue when selecting speed not being checked; added missing config to set speeds manually ([8ae756c](https://github.com/openplayerjs/openplayerjs/commit/8ae756c311766f7b0ff22eeaafe719de54cb6bfe))

## [3.5.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.5.0) (2026-05-18)

_May 17, 2026_

### `@openplayerjs/player@3.5.0`

#### Bug Fixes

- **[player]** Fixed failing unit test; switched DOM by CSS in time delimiter to show it (3063aec) @rafa8626
- **[player]** Fixed issue when selecting speed not being checked; added missing config to set speeds manually (8ae756c) @rafa8626
- **[docs]** Added missing configuration to update CHANGELOG if individual package is released (b04d5f7) @rafa8626

### General

#### Bug Fixes

- **[repo]** Fixed orchestrator script to avoid overriding versions (c899f29) @rafa8626

## [3.5.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.5.0) (2026-05-17)

_May 17, 2026_

### `@openplayerjs/player@3.5.0`

#### Bug Fixes

- **[player]** Added missing `title` attributes for all controls to show tooltips (d30b35e) @rafa8626
- **[player]** Added missing export in UMD to allow for indexed controls (5b2b23b) @rafa8626
- **[docs]** Unified UMD documentation for better readability and added missing capabilities documentation (474a3be) @rafa8626
- **[docs]** Added new migration for UMD player; fixed inconsistencies (00780fb) @rafa8626
- **[docs]** Fixed UMD names; added more documentation for `registerControl` and `addControl` (c4610ca) @rafa8626
- **[docs]** Removed inconsistencies, and enhanced documentation related to `player` UMD wrapper (51566a7) @rafa8626

---

## [3.4.3](https://github.com/openplayerjs/openplayerjs/compare/@openplayerjs/youtube@3.4.2...@openplayerjs/youtube@3.4.3) (2026-05-17)

### Bug Fixes

- **docs:** Added missing configuration to update CHANGELOG if individual package is released ([b04d5f7](https://github.com/openplayerjs/openplayerjs/commit/b04d5f7eeb7ab51c66b6767d45343476d0cb59be))

## [3.4.3](https://github.com/openplayerjs/openplayerjs/compare/@openplayerjs/ads@3.4.2...@openplayerjs/ads@3.4.3) (2026-05-17)

### Bug Fixes

- **docs:** Added missing configuration to update CHANGELOG if individual package is released ([b04d5f7](https://github.com/openplayerjs/openplayerjs/commit/b04d5f7eeb7ab51c66b6767d45343476d0cb59be))

## [3.4.3](https://github.com/openplayerjs/openplayerjs/compare/@openplayerjs/hls@3.4.2...@openplayerjs/hls@3.4.3) (2026-05-17)

### Bug Fixes

- **docs:** Added missing configuration to update CHANGELOG if individual package is released ([b04d5f7](https://github.com/openplayerjs/openplayerjs/commit/b04d5f7eeb7ab51c66b6767d45343476d0cb59be))

## [3.4.3](https://github.com/openplayerjs/openplayerjs/compare/@openplayerjs/core@3.4.2...@openplayerjs/core@3.4.3) (2026-05-17)

### Bug Fixes

- **docs:** Added missing configuration to update CHANGELOG if individual package is released ([b04d5f7](https://github.com/openplayerjs/openplayerjs/commit/b04d5f7eeb7ab51c66b6767d45343476d0cb59be))

## [3.4.3](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.4.3) (2026-05-17)

_May 17, 2026_

### `@openplayerjs/hls@3.4.3`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.3`

### `@openplayerjs/ads@3.4.3`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.3`

### `@openplayerjs/youtube@3.4.3`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.3`

### General

#### Features

- **[repo]** Added new configuration flags for Renovate bot (d61b3d2) @rafa8626

#### Bug Fixes

- **[docs]** Added missing configuration to update CHANGELOG if individual package is released (b04d5f7) @rafa8626
- **[deps]** Added overrides to remove high severity vulnerabilities (ab50e69) @rafa8626
- **[docs]** Removed inconsistencies, and enhanced documentation related to `player` UMD wrapper (51566a7) @rafa8626
- **[repo]** Fixed MIME type in captions example (bffa4fe) @rafa8626
- **[docs]** Fixed CHANGELOG entry for better readability and removed typo for UMD files across project (55a8691) @rafa8626
- **[docs]** Update legacy v2 docs link to point to GitHub (de08983) @rafa8626
- **[docs]** Updated TOC for migration document to remove 404 pages; fixes #538 (33e3c61) @rafa8626
- **[docs]** Set link for labels to remove 404 page. Fixes #530 (0151389) @rafa8626
- **[docs]** Fixed typos in CHANGELOG (939bb3a) @rafa8626
- **[repo]** Updated videos for examples and increased grace period to render ads in tests (e08f4fc) @rafa8626

#### Chores

- **[deps]** update github/codeql-action digest to 68bde55 ([#544](https://github.com/openplayerjs/openplayerjs/pull/544)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.6 ([#545](https://github.com/openplayerjs/openplayerjs/pull/545)) @renovate[bot]
- **[deps]** update dependency node to v24.15.0 ([#548](https://github.com/openplayerjs/openplayerjs/pull/548)) @renovate[bot]
- **[deps]** update dependency rollup to v4.60.3 ([#546](https://github.com/openplayerjs/openplayerjs/pull/546)) @renovate[bot]
- **[deps]** update postcss ([#547](https://github.com/openplayerjs/openplayerjs/pull/547)) @renovate[bot]
- **[deps]** update dependency turbo to v2.9.12 ([#549](https://github.com/openplayerjs/openplayerjs/pull/549)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v5.3.1 ([#543](https://github.com/openplayerjs/openplayerjs/pull/543)) @renovate[bot]
- **[deps]** update commitlint to v20.5.3 ([#542](https://github.com/openplayerjs/openplayerjs/pull/542)) @renovate[bot]
- **[deps]** update github/codeql-action digest to e46ed2c ([#541](https://github.com/openplayerjs/openplayerjs/pull/541)) @renovate[bot]
- **[deps]** update dependency rollup to v4.60.2 ([#536](https://github.com/openplayerjs/openplayerjs/pull/536)) @renovate[bot]
- **[deps]** update postcss ([#537](https://github.com/openplayerjs/openplayerjs/pull/537)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.10 [security] ([#534](https://github.com/openplayerjs/openplayerjs/pull/534)) @renovate[bot]
- **[deps]** update dependency @commitlint/cli to v20.5.2 ([#532](https://github.com/openplayerjs/openplayerjs/pull/532)) @renovate[bot]
- **[deps]** update dependency prettier to v3.8.3 ([#533](https://github.com/openplayerjs/openplayerjs/pull/533)) @renovate[bot]
- **[deps]** update dependency @xmldom/xmldom to v0.9.10 ([#527](https://github.com/openplayerjs/openplayerjs/pull/527)) @renovate[bot]
- **[deps]** update github/codeql-action digest to 95e58e9 ([#526](https://github.com/openplayerjs/openplayerjs/pull/526)) @renovate[bot]
- **[deps]** update actions/setup-node digest to 48b55a0 ([#528](https://github.com/openplayerjs/openplayerjs/pull/528)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.6.16 ([#529](https://github.com/openplayerjs/openplayerjs/pull/529)) @renovate[bot]
- **[deps]** Upgraded basic-ftp package to remove vulnerability (354630e) @rafa8626
- **[deps]** update actions/upload-artifact digest to 043fb46 ([#522](https://github.com/openplayerjs/openplayerjs/pull/522)) @renovate[bot]
- **[deps]** update dependency undici to v7.25.0 ([#525](https://github.com/openplayerjs/openplayerjs/pull/525)) @renovate[bot]
- **[deps]** update dependency defu to v6.1.7 ([#523](https://github.com/openplayerjs/openplayerjs/pull/523)) @renovate[bot]
- **[deps]** update dependency prettier to v3.8.2 ([#524](https://github.com/openplayerjs/openplayerjs/pull/524)) @renovate[bot]
- **[repo]** Removed unnecessary overrides (a6aa8f2) @rafa8626

## [3.5.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.5.0) (2026-05-16)

_May 16, 2026_

### `@openplayerjs/player@3.5.0`

#### Bug Fixes

- **[player]** Added missing export in UMD to allow for indexed controls (5b2b23b) @rafa8626
- **[player]** Added missing `title` attributes for all controls to show tooltips (d30b35e) @rafa8626

#### Documentation

- **[docs]** Unified UMD documentation for better readability and added missing capabilities documentation (474a3be) @rafa8626
- **[docs]** Added new migration for UMD player; fixed inconsistencies (00780fb) @rafa8626
- **[docs]** Fixed UMD names; added more documentation for `registerControl` and `addControl` (c4610ca) @rafa8626
- **[docs]** Removed inconsistencies, and enhanced documentation related to `player` UMD wrapper (51566a7) @rafa8626

---

## [3.4.2](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/player%403.4.2) (2026-05-16)

_May 16, 2026_

### `@openplayerjs/player@3.4.2`

#### Bug Fixes

- **[docs]** Unified UMD documentation for better readability and added missing capabilities documentation (474a3be) @rafa8626
- **[player]** Added missing export in UMD to allow for indexed controls (5b2b23b) @rafa8626
- **[docs]** Added new migration for UMD player; fixed inconsistencies (00780fb) @rafa8626
- **[docs]** Fixed UMD names; added more documentation for `registerControl` and `addControl` (c4610ca) @rafa8626
- **[docs]** Removed inconsistencies, and enhanced documentation related to `player` UMD wrapper (51566a7) @rafa8626
- **[player]** Added missing `title` attributes for all controls to show tooltips (d30b35e) @rafa8626

### General

#### Features

- **[repo]** Added new configuration flags for Renovate bot (d61b3d2) @rafa8626

#### Bug Fixes

- **[deps]** Added overrides to remove high severity vulnerabilities (ab50e69) @rafa8626
- **[repo]** Fixed MIME type in captions example (bffa4fe) @rafa8626
- **[docs]** Fixed CHANGELOG entry for better readability and removed typo for UMD files across project (55a8691) @rafa8626
- **[docs]** Update legacy v2 docs link to point to GitHub (de08983) @rafa8626
- **[docs]** Updated TOC for migration document to remove 404 pages; fixes #538 (33e3c61) @rafa8626
- **[docs]** Set link for labels to remove 404 page. Fixes #530 (0151389) @rafa8626
- **[docs]** Fixed typos in CHANGELOG (939bb3a) @rafa8626
- **[repo]** Updated videos for examples and increased grace period to render ads in tests (e08f4fc) @rafa8626

#### Chores

- **[deps]** update github/codeql-action digest to 68bde55 ([#544](https://github.com/openplayerjs/openplayerjs/pull/544)) @renovate[bot]
- **[deps]** update dependency brace-expansion to v5.0.6 ([#545](https://github.com/openplayerjs/openplayerjs/pull/545)) @renovate[bot]
- **[deps]** update dependency node to v24.15.0 ([#548](https://github.com/openplayerjs/openplayerjs/pull/548)) @renovate[bot]
- **[deps]** update dependency rollup to v4.60.3 ([#546](https://github.com/openplayerjs/openplayerjs/pull/546)) @renovate[bot]
- **[deps]** update postcss ([#547](https://github.com/openplayerjs/openplayerjs/pull/547)) @renovate[bot]
- **[deps]** update dependency turbo to v2.9.12 ([#549](https://github.com/openplayerjs/openplayerjs/pull/549)) @renovate[bot]
- **[deps]** update dependency basic-ftp to v5.3.1 ([#543](https://github.com/openplayerjs/openplayerjs/pull/543)) @renovate[bot]
- **[deps]** update commitlint to v20.5.3 ([#542](https://github.com/openplayerjs/openplayerjs/pull/542)) @renovate[bot]
- **[deps]** update github/codeql-action digest to e46ed2c ([#541](https://github.com/openplayerjs/openplayerjs/pull/541)) @renovate[bot]
- **[deps]** update dependency rollup to v4.60.2 ([#536](https://github.com/openplayerjs/openplayerjs/pull/536)) @renovate[bot]
- **[deps]** update postcss ([#537](https://github.com/openplayerjs/openplayerjs/pull/537)) @renovate[bot]
- **[deps]** update dependency postcss to v8.5.10 [security] ([#534](https://github.com/openplayerjs/openplayerjs/pull/534)) @renovate[bot]
- **[deps]** update dependency @commitlint/cli to v20.5.2 ([#532](https://github.com/openplayerjs/openplayerjs/pull/532)) @renovate[bot]
- **[deps]** update dependency prettier to v3.8.3 ([#533](https://github.com/openplayerjs/openplayerjs/pull/533)) @renovate[bot]
- **[deps]** update dependency @xmldom/xmldom to v0.9.10 ([#527](https://github.com/openplayerjs/openplayerjs/pull/527)) @renovate[bot]
- **[deps]** update github/codeql-action digest to 95e58e9 ([#526](https://github.com/openplayerjs/openplayerjs/pull/526)) @renovate[bot]
- **[deps]** update actions/setup-node digest to 48b55a0 ([#528](https://github.com/openplayerjs/openplayerjs/pull/528)) @renovate[bot]
- **[deps]** update dependency hls.js to v1.6.16 ([#529](https://github.com/openplayerjs/openplayerjs/pull/529)) @renovate[bot]
- **[deps]** Upgraded basic-ftp package to remove vulnerability (354630e) @rafa8626
- **[deps]** update actions/upload-artifact digest to 043fb46 ([#522](https://github.com/openplayerjs/openplayerjs/pull/522)) @renovate[bot]
- **[deps]** update dependency undici to v7.25.0 ([#525](https://github.com/openplayerjs/openplayerjs/pull/525)) @renovate[bot]
- **[deps]** update dependency defu to v6.1.7 ([#523](https://github.com/openplayerjs/openplayerjs/pull/523)) @renovate[bot]
- **[deps]** update dependency prettier to v3.8.2 ([#524](https://github.com/openplayerjs/openplayerjs/pull/524)) @renovate[bot]
- **[repo]** Removed unnecessary overrides (a6aa8f2) @rafa8626

## [3.4.2](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.4.2) (2026-04-07)

_April 7, 2026_

### `@openplayerjs/core@3.4.2`

#### Bug Fixes

- **[core]** align detach() signature with Core's calling convention and fix tsconfig deprecation (8db3f28) @rafa8626
  - BaseMediaEngine.detach() now accepts optional ctx param to match how
  - tsconfig.json: remove deprecated module/moduleResolution overrides;
  - tsconfig.jest.json: add ignoreDeprecations:"5.0" to suppress the
  - CLAUDE.md: add codebase practices, architecture, and test guide

### `@openplayerjs/player@3.4.2`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.2`

### `@openplayerjs/hls@3.4.2`

#### Chores

- **[hls]** Suggested improvements in HLS package (8c4a2a4) @rafa8626
  - Created variable for magic number used to check for errors, renamed private variable and consolidated play behavior across engine to improve readability
  - Renamed function in unit tests for better readability

### `@openplayerjs/ads@3.4.2`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.2`

### `@openplayerjs/youtube@3.4.2`

#### Bug Fixes

- **[youtube]** Renamed constants and expanded comments for better readability (c9614a4) @rafa8626
- **[youtube]** Replaced pseudo type to `video` since `x-video` is considered deprecated (c6ea561) @rafa8626

#### Chores

- **[youtube]** Added constant to replace magic number (e749f16) @rafa8626
- **[youtube]** Renamed variables/methods for better readability (6ba7a74) @rafa8626

### General

#### Bug Fixes

- **[repo]** Moved closed captions to proper position per VAST 4.1 specs (38ace49) @rafa8626
- **[repo]** Fixed typo in YT example and changed source to use YT ID (43d75ce) @rafa8626

#### Chores

- **[repo]** Removed unused import from example (1d3eb96) @rafa8626
- **[repo]** Added new script to share ad unit among examples (4e7941c) @rafa8626
- **[repo]** Fixed inconsistent spacing and added plugin in example file (28c28c6) @rafa8626
- **[repo]** Fixed script to avoid issues related to new lines (8df4459) @rafa8626
- **[repo]** Removed duplicate HLS instantiation and added missing plugin (bd8ae54) @rafa8626
- **[repo]** Added initial e2e tests using Playwright (74373c7) @rafa8626
- **[repo]** release scripts improvements (c0537a7) @rafa8626
  - Fixed orchestrator script by cleaning up regex and fixing logic to handle different package versions and avoid duplicate entries per package
  - Fixed split changelog script by changing slightly regex to avoid matching across line boundaries and using trimStart() method to avoid removing meaningful indentation from nested list items or code blocks
  - Fixed entries in CHANGELOG after changes
- **[docs]** Fixed issues in MIGRATION document adding missing links and correcting typos (8d0210f) @rafa8626
- **[deps]** update dependency @types/node to v24.12.2 ([#518](https://github.com/openplayerjs/openplayerjs/pull/518)) @renovate[bot]
- **[deps]** update dependency cssnano to v7.1.4 ([#519](https://github.com/openplayerjs/openplayerjs/pull/519)) @renovate[bot]
- **[deps]** update dependency ts-jest to v29.4.9 ([#520](https://github.com/openplayerjs/openplayerjs/pull/520)) @renovate[bot]
- **[deps]** Fixed new vulnerability CVE-2026-35209 (aaeed73) @rafa8626

## [3.4.1](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.4.1) (2026-04-02)

_April 2, 2026_

### `@openplayerjs/core@3.4.1`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.1`

### `@openplayerjs/player@3.4.1`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.1`

### `@openplayerjs/hls@3.4.1`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.1`

### `@openplayerjs/ads@3.4.1`

#### Bug Fixes

- **[repo]** Changed Renovate strategy to pin dependencies and pinned all packages versions (e635c12) @rafa8626
- **[deps]** update dependency @dailymotion/vast-client to ^6.4.4 ([#516](https://github.com/openplayerjs/openplayerjs/pull/516)) @renovate[bot]

### `@openplayerjs/youtube@3.4.1`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.1`

### General

#### Bug Fixes

- **[repo]** minor refactor and coverage increase (3750fa6) @rafa8626
  - Added new tsconfig to solve TS issues in unit tests
  - Split logic from core into 2 new utilities to split responsibilities
  - Fixed issue when checking cues for SSAI strategy using streaming engines
  - Added more unit tests based on changes
- **[deps]** Fixed high severity vulnerability related to code injection (b2c0f2f) @rafa8626
- **[repo]** Modified orchestrator script to consider squash merge commits; updated CHANGELOG (a0d1ca6) @rafa8626

#### Chores

- **[repo]** Added new workflow to scan for package vulnerabilities (b822b73) @rafa8626
- **[deps]** Fixed high severity vulnerability (ed16a03) @rafa8626
- **[docs]** Added new badge for OpenSSF Best Practices (1f2ab90) @rafa8626
- **[deps]** update dependency rollup to ^4.60.1 ([#515](https://github.com/openplayerjs/openplayerjs/pull/515)) @renovate[bot]
- **[deps]** update node.js ([#513](https://github.com/openplayerjs/openplayerjs/pull/513)) @renovate[bot]
- **[deps]** update eslint to ^8.57.2 ([#512](https://github.com/openplayerjs/openplayerjs/pull/512)) @renovate[bot]
- **[deps]** update dependency undici to >=7.24.6 ([#511](https://github.com/openplayerjs/openplayerjs/pull/511)) @renovate[bot]
- **[deps]** update dependency turbo to ^2.8.21 ([#510](https://github.com/openplayerjs/openplayerjs/pull/510)) @renovate[bot]
- **[deps]** update dependency stylelint to ^17.6.0 ([#509](https://github.com/openplayerjs/openplayerjs/pull/509)) @renovate[bot]
- **[deps]** update github/codeql-action digest to c10b806 ([#508](https://github.com/openplayerjs/openplayerjs/pull/508)) @renovate[bot]

## [3.4.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.4.0) (2026-03-28)

_March 28, 2026_

### `@openplayerjs/core@3.4.0`

#### Chores

- **[docs]** Fixed wrong packages names in documentation (168724d) @rafa8626

### `@openplayerjs/player@3.4.0`

#### Features

- **[player]** WCAG 2.2 enhancements for controls ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
  - Added wrapper and factory to generate area for screen readers to announce events
  - Integrated announcer factory and aria-live attributes in all controls that have user interactions
  - Added missing label from configurations for Settings control
  - Turned off aria-live on current time related controls to avoid updates on every timeupdate event
  - Added aria-hidden for delimiter in time control to avoid screen reader to read it (more visual element)

#### Bug Fixes

- **[player]** Expanded unit test coverage in player package ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626

### `@openplayerjs/hls@3.4.0`

#### Features

- **[hls]** Enhanced support for metadata tracks in HLS ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
  - Added new HLS.js configuration to support ID3 frames and EXT-X-DATERANGE as metadata TextTrack cues so consumers can detect splice points using `cuechange` event
  - Added new method to generate a separate instance of HLS.js intended to be used for ads that render m3u8 files without interfering with main instance

#### Bug Fixes

- **[hls]** Marked edge cases to avoid decreasing coverage ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626

### `@openplayerjs/ads@3.4.0`

#### Features

- **[ads]** Support for SSAI and hybrid approaches, refactor for CSAI ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
  - Refactor ads configuration to support new server-side ads integration (SSAI) and hybrid (client-side ads integration, or CSAI, triggered by SCTE-35 OUT cues) strategies, leaving `debug` and `sources` untouched for backward compatibility
  - Created new area to contain new SSAI and hybrid strategies for better separation of concerns
  - Moved Ads client-side logic into a new strategy class to keep code readable and have better separation of concerns
  - Updated unit tests after moving logic to new class
  - Updated documentation adding more code snippets and new ways to implement strategies

#### Bug Fixes

- **[ads]** Added new labels configuration for ads and expanded coverage ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
- **[ads]** Added missing `await` to playBreakFromVast call ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
- **[ads]** Removal of deprecated method and SIMID warning ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
  - Removed deprecated method after refactor for CSAI strategy
  - Removed warning for SIMID iframe related to target origin
  - Updated unit tests after fixes
- **[ads]** Marked edge cases to avoid decreasing coverage ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626

### `@openplayerjs/youtube@3.4.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.4.0`

### General

#### Bug Fixes

- **[repo]** Replaced extension for release commands to match new extension in scripts (6017cd8) @rafa8626
- **[docs]** Updated CHANGELOG with proper entries from v3.3.0 and added scope for contributing guidelines (cf6f5dd) @rafa8626
- **[release]** CHANGELOG fixes ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
  - Modified script to add descriptions from commits, and consolidate it for improve CHANGELOG
  - Removed CHANGELOG per package to consolidate all in main one
  - Rewrote CHANGELOG to indicate changes according to new orchestrator changes
- **[repo]** Fixed vulnerabilities and issues in unit tests ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626

#### Chores

- **[deps]** Upgraded lock file (be8bce3) @rafa8626
- **[release]** Adjustments for release workflow ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
  - Increased branch coverage to 85%
  - Added new commands to verify that release is ready and more in sync to what MUI does
  - Removed inline elements from each package's release-it config file to merge everything into main one
  - Minor formatting issues
- **[repo]** File conversion to CommonJS ([#507](https://github.com/openplayerjs/openplayerjs/pull/507)) @rafa8626
  - Converted Rollup configuration files to `.cjs` to make them more portable
  - Converted scripts to `.cjs` to make them more portable
  - Updated scripts in all `package.json` files to adjust to these changes
  - Removed deprecated Rollup configuration file
  - Changed build:css command to be cross-OS compatible

## [3.3.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.3.0) (2026-03-24)

_March 24, 2026_

### `@openplayerjs/core@3.3.0`

#### Bug Fixes

- **[core]** iframe engine polling and ended-state fixes (3b7ccd8) @rafa8626
  - Added equality guards in `applyVolume`, `applyDuration`, and `applyRate` to suppress no-op events during the 250 ms poll tick
  - Consolidated volume/muted reads into a single `applyVolume` call per tick instead of two
  - Suppressed `timeupdate` emission when iframe media is paused or ended
  - Guarded `onAdapterState('ended')` against spurious end events fired by YouTube when seeking within the last ~2 seconds of the video
  - Added `_playIntentAfterEnd` flag so adapter-initiated `playing` transitions after end are suppressed unless the user explicitly called `play()`
  - Suppressed `buffering`/`loading` states after end to prevent loader flicker during YouTube's auto-restart cycle
  - Calls `adapter.pause()` when a genuine ended state is accepted to stop YouTube's automatic replay

### `@openplayerjs/player@3.3.0`

#### Features

- **[player]** WCAG 2.2 enhancements for controls (180a140) @rafa8626
  - Added wrapper and factory to generate a single shared ARIA live region for screen-reader announcements
  - Integrated announcer and `aria-live` attributes across all interactive controls
  - Added missing label from configurations for the Settings control
  - Disabled `aria-live` on current-time controls to prevent announcements on every `timeupdate`
  - Added `aria-hidden` on the time-delimiter element to avoid it being read by screen readers
  - Added unit tests for the enhancements

#### Bug Fixes

- **[player]** shared a11y announcer, event cleanup, and volume control loop fix (d2df296) @rafa8626
  - Refactored announcer to generate a single pair of ARIA live regions instead of one per control
  - Refactored event listeners to return their `off` callback so all are cleaned up on `destroy`
  - Removed unexpected re-entrancy loop in `VolumeControl.syncActiveMedia` caused by interactions between core, ads, and the control itself
  - Fixed `syncActiveMedia` to not write `el.volume` when muted (volume-change path vs. mute-click path)
  - Restored direct overlay-media sync for keyboard `ArrowUp` / `ArrowDown` / `M` handlers
- **[player]** expanded unit test coverage in player package (990690a) @rafa8626

### `@openplayerjs/hls@3.3.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.3.0`

### `@openplayerjs/ads@3.3.0`

#### Bug Fixes

- **[ads]** added new labels configuration for ads and expanded coverage (0ded85c) @rafa8626
- **[deps]** update dependency @dailymotion/vast-client to ^6.4.3 ([#497](https://github.com/openplayerjs/openplayerjs/pull/497)) @renovate[bot]

### `@openplayerjs/youtube@3.3.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.3.0`

### General

#### Bug Fixes

- **[release]** CHANGELOG fixes and script improvements (ac09425) @rafa8626
  - Modified split-changelog script to include commit descriptions in generated notes
  - Removed per-package CHANGELOG files in favour of the consolidated root changelog
- **[release]** added `changelog` as a valid scope (69891eb) @rafa8626

#### Chores

- **[release]** adjustments for release workflow (2935ad8) @rafa8626
  - Increased branch coverage to 85%
  - Added new commands to verify release readiness
  - Removed inline configuration from per-package `.release-it.cjs` files in favour of the root config
- **[deps]** update dependency rollup to ^4.60.0 ([#505](https://github.com/openplayerjs/openplayerjs/pull/505)) @renovate[bot]
- Fixed vulnerability (7facec4) @rafa8626
- **[deps]** update dependency rollup to ^4.59.1 ([#500](https://github.com/openplayerjs/openplayerjs/pull/500)) @renovate[bot]
- **[deps]** update dependency turbo to ^2.8.20 ([#501](https://github.com/openplayerjs/openplayerjs/pull/501)) @renovate[bot]
- **[deps]** update dependency undici to >=7.24.5 ([#502](https://github.com/openplayerjs/openplayerjs/pull/502)) @renovate[bot]
- **[deps]** update github/codeql-action digest to 3869755 ([#499](https://github.com/openplayerjs/openplayerjs/pull/499)) @renovate[bot]
- **[deps]** update dependency eslint to ^10.1.0 ([#503](https://github.com/openplayerjs/openplayerjs/pull/503)) @renovate[bot]
- **[deps]** update dependency stylelint to ^17.5.0 ([#504](https://github.com/openplayerjs/openplayerjs/pull/504)) @renovate[bot]
- **[deps]** update pnpm/action-setup action to v5 ([#498](https://github.com/openplayerjs/openplayerjs/pull/498)) @renovate[bot]

## [3.2.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.2.0) (2026-03-16)

### `@openplayerjs/core@3.2.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/ads@3.2.0`

### `@openplayerjs/player@3.2.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.2.0`

### `@openplayerjs/hls@3.2.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.2.0`

### `@openplayerjs/ads@3.2.0`

#### Features

- SIMID/OMID support ([#495](https://github.com/openplayerjs/openplayerjs/pull/495)) @rafa8626
  - Split ads file for better maintenance and separation of concerns
  - Generated new files to split responsibilities, including skeletons for SIMID and OMID formats
  - Added new HTML elements when parsing XML ads, removed after ad ends
  - Added SIMID creative information when creating a SIMID session
  - Added `case 'resolve':` and `case 'reject':` fallthroughs to the existing `SIMID_CREATIVE` handlers

### `@openplayerjs/youtube@3.2.0` / `3.2.1` / `3.2.2`

#### Version Bump

- Version bumps (`3.2.0` → `3.2.1` → `3.2.2`) to track dependency security patches while core remained at `3.1.x`; no user-facing code changes in the youtube package itself

### General

#### Chores

- **[deps]** update eslint to ^8.57.1 ([#496](https://github.com/openplayerjs/openplayerjs/pull/496)) @renovate[bot]
- **[deps]** update github/codeql-action digest to b1bff81 ([#493](https://github.com/openplayerjs/openplayerjs/pull/493)) @renovate[bot]
- **[deps]** update dependency undici to >=7.24.4 ([#494](https://github.com/openplayerjs/openplayerjs/pull/494)) @renovate[bot]

---

## [3.1.2](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.1.2) (2026-03-15)

### `@openplayerjs/ads@3.1.2`

#### Bug Fixes

- **[deps]** update dependency @dailymotion/vmap to >=3.3.3 ([#486](https://github.com/openplayerjs/openplayerjs/pull/486)) @renovate[bot]

### `@openplayerjs/core@3.1.2`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/ads@3.1.2`

### `@openplayerjs/player@3.1.2`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.2`

### `@openplayerjs/hls@3.1.2`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.2`

### General

#### Bug Fixes

- **[repo]** Updated orchestration file to skip versions if package is already at or above the target (c0bda19) @rafa8626

#### Chores

- **[deps]** initial major upgrade of dependency undici to v7 ([#489](https://github.com/openplayerjs/openplayerjs/pull/489)) @renovate[bot]
- **[deps]** update dependency undici to >=6.24.1 ([#484](https://github.com/openplayerjs/openplayerjs/pull/484)) @renovate[bot]
- **[deps]** update dependency serialize-javascript to >=7.0.4 ([#482](https://github.com/openplayerjs/openplayerjs/pull/482)) @renovate[bot]
- **[deps]** update dependency lint-staged to ^16.4.0 ([#487](https://github.com/openplayerjs/openplayerjs/pull/487)) @renovate[bot]
- **[deps]** update dependency turbo to ^2.8.17 ([#483](https://github.com/openplayerjs/openplayerjs/pull/483)) @renovate[bot]
- **[deps]** update commitlint to ^20.5.0 ([#492](https://github.com/openplayerjs/openplayerjs/pull/492)) @renovate[bot]
- **[deps]** update commitlint to ^20.4.4 ([#478](https://github.com/openplayerjs/openplayerjs/pull/478)) @renovate[bot]
- **[deps]** update dependency flatted to >=3.4.1 ([#481](https://github.com/openplayerjs/openplayerjs/pull/481)) @renovate[bot]
- **[deps]** update dependency @rollup/plugin-commonjs to ^29.0.2 ([#480](https://github.com/openplayerjs/openplayerjs/pull/480)) @renovate[bot]
- **[deps]** update postcss ([#485](https://github.com/openplayerjs/openplayerjs/pull/485)) @renovate[bot]
- **[deps]** update node.js to >=24.14.0 ([#488](https://github.com/openplayerjs/openplayerjs/pull/488)) @renovate[bot]
- **[deps]** update dependency @release-it/conventional-changelog to ^10.0.6 ([#479](https://github.com/openplayerjs/openplayerjs/pull/479)) @renovate[bot]
- **[deps]** update eslint ([#462](https://github.com/openplayerjs/openplayerjs/pull/462)) @renovate[bot]
- **[deps]** update jest to v30 ([#474](https://github.com/openplayerjs/openplayerjs/pull/474)) @renovate[bot]
- **[deps]** update dependency stylelint-order to ^8.1.1 ([#490](https://github.com/openplayerjs/openplayerjs/pull/490)) @renovate[bot]
- **[deps]** update dependency stylelint-order to v8 ([#473](https://github.com/openplayerjs/openplayerjs/pull/473)) @renovate[bot]
- **[deps]** update dependency turbo to ^2.8.15 ([#475](https://github.com/openplayerjs/openplayerjs/pull/475)) @renovate[bot]
- **[deps]** update pnpm to v10.32.1 ([#476](https://github.com/openplayerjs/openplayerjs/pull/476)) @renovate[bot]
- Remove vulnerabilities after upgrades (4b9d158) @rafa8626
- Removed unnecessary overrides (924d755) @rafa8626
- **[deps]** pin dependencies ([#491](https://github.com/openplayerjs/openplayerjs/pull/491)) @renovate[bot]
- Enhancements for release cycle (c5c0eff) @rafa8626
  - Fixed release-it hook to publish to NPM after git push has succeeded
  - Enhanced orchestrator script to generate release notes and append them to CHANGELOG
  - Refactor renovate configuration for better dependency strategy and scheduling

---

## [3.1.1](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.1.1) (2026-03-13)

### `@openplayerjs/core@3.1.1`

#### Bug Fixes

- publishing packages ([#472](https://github.com/openplayerjs/openplayerjs/pull/472)) @rafa8626
  - Disabled per-package `npm` publish to resolve peer-dependency version conflicts
  - Modified orchestration script to populate root CHANGELOG
  - Added v3.1.0 changes in root CHANGELOG

### `@openplayerjs/player@3.1.1`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.1`

### `@openplayerjs/hls@3.1.1`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.1`

### `@openplayerjs/ads@3.1.1`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.1`

### `@openplayerjs/youtube@3.1.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.1`

### General

#### Bug Fixes

- Added missing flag on pre-commit hook invocation during release (7423955) @rafa8626
- Fixed version of YouTube package after incorrect tag (eb1e0a6) @rafa8626

#### Chores

- **[deps]** update dependency @rollup/plugin-terser to v1 ([#470](https://github.com/openplayerjs/openplayerjs/pull/470)) @renovate[bot]
- **[deps]** update dependency @types/jest to v30 ([#471](https://github.com/openplayerjs/openplayerjs/pull/471)) @renovate[bot]
- **[deps]** update commitlint monorepo to v20 ([#469](https://github.com/openplayerjs/openplayerjs/pull/469)) @renovate[bot]

---

## [3.1.0](https://github.com/openplayerjs/openplayerjs/releases/tag/@openplayerjs/core%403.1.0) (2026-03-13)

### `@openplayerjs/core@3.1.0`

#### Refactoring

- surface layer, Renovate integration and ads fixes ([#458](https://github.com/openplayerjs/openplayerjs/pull/458)) @rafa8626
  - Added new surface layer (`HtmlMediaSurface`, `IframeMediaSurface`) in preparation for iframe-based engines (YouTube, etc.) with a unified approach across packages and controls
  - Added new captions layer in core package to support captions across different engines via `CaptionTrackProvider`
  - Added `BaseMediaEngine` lifecycle helpers: `bindSurfaceEvents`, `bindCommands`, `unbindSurfaceEvents`
  - Added missing badges for all packages and main documentation page
  - Added new entries in `.gitignore`

### `@openplayerjs/ads@3.1.0`

#### Bug Fixes

- surface layer, Renovate integration and ads fixes ([#458](https://github.com/openplayerjs/openplayerjs/pull/458)) @rafa8626
  - Fixed multiple ad lifecycle issues following the surface-layer refactor

### `@openplayerjs/player@3.1.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.0`

### `@openplayerjs/hls@3.1.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.0`

### `@openplayerjs/youtube@3.1.0`

#### Version Bump

- Version bump to stay in sync with `@openplayerjs/core@3.1.0`

### General

#### Bug Fixes

- Removed release-it config flags in favor of release notes (bb8cd59) @rafa8626
- Added new commit types for releases (ec6c75f) @rafa8626
- Removing .npmrc not needed (ad5f8fe) @rafa8626
- Added fallback for NPM_TOKEN (7c74c62) @rafa8626
- Changed orchestration file to read .env from package root (6e39215) @rafa8626

#### Chores

- Configure Renovate ([#459](https://github.com/openplayerjs/openplayerjs/pull/459)) @renovate[bot]
- Added permanent `.npmrc` to use `NPM_TOKEN` automatically (5afa092) @rafa8626
- Added YouTube package to the list of supported packages in orchestrator (eb1e0a6) @rafa8626
- **[deps]** update coverallsapp/github-action action to v2.3.6 ([#466](https://github.com/openplayerjs/openplayerjs/pull/466)) @renovate[bot]
- **[deps]** update pnpm to v10.32.0 ([#467](https://github.com/openplayerjs/openplayerjs/pull/467)) @renovate[bot]
- **[config]** migrate config renovate.json ([#463](https://github.com/openplayerjs/openplayerjs/pull/463)) @renovate[bot]

---

## [3.0.2](https://github.com/openplayerjs/openplayerjs/releases/tag/v3.0.2) (2026-03-07)

Initial v3 release of the OpenPlayerJS monorepo under the `@openplayerjs/*` scoped package names.

### Packages published

- `@openplayerjs/core@3.0.2` — `Core`, `EventBus`, `BaseMediaEngine`, plugin system, state manager, overlay manager, `HtmlMediaSurface`
- `@openplayerjs/player@3.0.2` — `createUI()`, `buildControls()`, controls library (play, pause, volume, progress, time, settings, captions, fullscreen), CSS
- `@openplayerjs/hls@3.0.2` — `HlsMediaEngine` wrapping hls.js with MSE support
- `@openplayerjs/ads@3.0.2` — `AdsPlugin` with CSAI/VMAP/waterfall fallback support
- `@openplayerjs/youtube@3.0.0` — Initial `YoutubeMediaEngine` stub
