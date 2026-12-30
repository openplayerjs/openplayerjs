# @openplayerjs/player — AI context

## Role

UI layer: DOM structure, controls, CSS, keyboard/pointer bindings, accessibility. No direct media API calls — everything goes through `@openplayerjs/core`'s `Core` instance.

## Key files

- `src/ui.ts` — `createUI()`: builds wrapper DOM, wires pointer/keyboard/focus events, controls hide/show
- `src/events.ts` — `bindCenterOverlay()`: keyboard shortcuts, center overlay bindings
- `src/controls/` — individual control classes (all extend `BaseControl`)
- `src/controls/base.ts` — `BaseControl`: `DisposableStore`, overlay subscription, `create()` / `destroy()`
- `src/fullscreen.ts`, `src/volume.ts` — fullscreen and volume helpers shared by the controls and the keyboard
- `src/a11y.ts` — `setA11yLabel()`, `getSharedAnnouncer()` (ref-counted live regions)
- `src/configuration.ts` — `resolveUIConfig()`, default labels, `PlayerUIConfig`
- `src/umd.ts` — UMD `Player` class (wraps `Core` + `createUI` for CDN usage)

## Critical rules

- Controls must register all listeners through `this.dispose.addEventListener(...)` or `this.listen(...)`, never bare `addEventListener`. This ensures automatic cleanup on `destroy()`.
- `ui:menu:open` / `ui:menu:close` events pause/resume the controls auto-hide timer. Always emit both as a pair (settings panel does this).
- **Keyboard `'f'` key** requests fullscreen on `keyTarget` (the player wrapper), not `e.target`. `e.target` may be any focused child element.
- **Keyboard handlers cancel the event synchronously.** Call `preventDefault()`/`stopPropagation()` before any `await`: the browser applies the default action (Space scrolls the page) and bubbles the event once dispatch returns. Locked by `player.events.keyboard.preventDefault.test.ts`.
- **Keyboard seeks go through `seek()` in `events.ts`**, which ignores them while the active overlay has `canSeek: false`. Core stores a seek made during an ad and applies it to the content when the ad ends. It does the same with the rate, so `<`, `>` and the Speed menu are off during ads. `isAdActive()` decides that, for HLS interstitials too. `allowSkip`/`allowRewind` limit the progress bar only: `seek()` applies them when the key was pressed on it.
- **Volume and mute go through `src/volume.ts`** (`applyVolume`, `toggleMute`), so the keyboard, the slider and the mute button share the volume that unmuting goes back to. Keyboard steps are rounded: ten steps of 0.1 from 1 end at 1.4e-16, which is silent but not muted.
- **Never dispatch `fullscreenchange`**: the page hears it, on every ad progress update. A page that is itself in fullscreen (`<html>`) does not count as the player's fullscreen.
- **Fullscreen goes through `src/fullscreen.ts`.** The control replaces inline sizes only while in fullscreen and puts them back on exit: they can hold the `width`/`height` options. iPhone only allows fullscreen on `<video>`, so the button is hidden there for content in an iframe (`canFullscreen()`).
- **A button whose label changes with its state has no `aria-pressed`** (play, center play and mute): "Unmute, pressed" says two opposite things. Style them by class: `op-controls__playpause--pause`, `op-controls__mute--muted`.
- **A new `src` fires no `pause`**, so whatever depends on playback resets on `source:set`: center button, loader, control bar, play button. Core resets its times right after that event and, when the source was cleared, nothing follows, so the times repaint in a microtask.
- **Hiding the focused center button moves focus to the wrapper**, not to the page, where the keys no longer reach the player.
- **A control that handles a key cancels it**; the player's own keys then leave it alone (`defaultPrevented`). The open settings menu does this with the arrows, Home and End. On the volume slider, Home and End set the volume.
- **Autoplay starts muted and gets its sound back** if a separate silent element may play with sound (`src/autoplay.ts`). Do not use `core.determineAutoplaySupport()` here: it plays the content, which may be playing muted already or be held by an ad. When even muted playback is blocked, `core.play()` rejects and the sound is restored, or pressing Play would play silently.
- **When no source is left (`error`), the UI offers to play.** Only Chromium sends a `pause` then; Firefox and WebKit keep `paused` false. `isActivePlaying()` knows, so use it rather than `surface.paused`. HLS may still play what it had buffered.
- **While something loads, the UI shows what will happen once it has loaded**, and each toggle flips it. Media may send no event for that, so the play button also follows `cmd:play`/`cmd:pause`, and `isActivePlaying()` asks `getPlaybackHold()` (core) about content that waits for an ad. Its `pause` is not the viewer's.
- **A press on a control that is released over the video is no click on the video**: browsers send that `click` to the wrapper (WebKit also after dragging a slider). `pressedOnControls` in `ui.ts` ignores it.
- **The settings menu never reaches out of a video player**: `fitHeight()` limits it and it scrolls. In a narrow player the volume slider shrinks so that the last buttons stay inside.
- The center loader hides on `error` only when `core.state.current === 'error'` (no source left to try); source fallback keeps it up.
- `onControlsFocusOut` and `onWrapperFocusOut` use `queueMicrotask` (not `setTimeout(fn, 0)`) to check focus after it has settled.
- The `scheduleHide` function is a no-op when `alwaysVisible` is true or a menu is open. When a control has focus, `hideControls` still hides: it parks focus on the wrapper (the bar goes `inert`) and remembers the control in `parkedFocus`; the next Tab on the wrapper shows the bar and refocuses that control before the browser moves focus, so Tab lands on its neighbour. `scheduleHide` and `hideControls` check `getActiveMedia(core)`, not `core.surface`: during a linear ad the content is paused under the ad, and checking it kept the control bar over the ad for its whole length (an obstruction to OMID viewability measurement).
- **After `ended`** the progress bar is shown empty but keeps its `max`, so it can still seek. A seek back into the content turns the play button from Restart into Play.
- **The slider's range means nothing until the duration is known** (the browser's default maximum is 100), so its `input` and `change` are ignored until then.
- **`destroy()` gives the media element back as it was** (`controls`, `tabindex`, class). Anything else the UI changes on it belongs in `rememberMedia()` in `ui.ts`.
- **`.op-menu` must keep an opaque background.** Firefox floats a picture-in-picture toggle over videos and swallows presses in its area unless something fully opaque covers it; `disablepictureinpicture` does not help. Locked by `e2e/captions.spec.ts`.
- **Turning provider captions off remembers the active track**, even one the viewer did not pick, and the button turns it back on if the source has it. Otherwise it falls back to the first track.
- **WebKit ignores a track's `default` attribute** unless the viewer's caption preference allows it. The captions button shows the track's real mode; do not force captions on.
- `getActiveMedia(core)` returns the ad video element when a linear overlay is active, falling back to `core.surface`.
- To know whether something is playing, use `isActivePlaying(core)`: an ad kept up after its media ended (SIMID) reports it in the overlay's `playing`, while its video says `ended`.

## Adding a new control

1. Create a class extending `BaseControl` in `src/controls/`.
2. Implement `id`, `placement`, and `build(): HTMLElement`.
3. Use `this.onPlayer(event, cb)` for player events and `this.listen(target, type, handler)` for DOM events.
4. Export a factory function `createXxxControl(placement?)`.
5. Register the factory in `getControlFactory()` inside `src/umd.ts`.

## UMD interop

`Player.init()` reads `window.OpenPlayerPlugins` before constructing `Core`. Plugin UMD bundles register via `window.OpenPlayerPlugins[name] = { factory, ... }`. All `@openplayerjs/core` exports are attached as static properties on the `Player` constructor for UMD consumers.

## Labels / i18n

All user-visible strings come from `defaultLabels` in `configuration.ts`. Callers may override any key via `config.labels`. The `resolveUIConfig` function merges and normalises these. No hard-coded English strings in control source files.
