import type { Core } from '@openplayerjs/core';
import { EVENT_OPTIONS, getOverlayManager, getPlaybackHold } from '@openplayerjs/core';
import { resolveUIConfig } from './configuration';
import { exitFullscreen, getFullscreenElement, requestFullscreen } from './fullscreen';
import type { CenterOverlayBindings } from './overlay';
import { isActivePlaying, isAdActive, togglePlayback } from './playback';
import { applyVolume, rememberVolume, toggleMute } from './volume';

const DEFAULT_STEP_S = 5;
const VOLUME_STEP = 0.1;
const RATE_STEP = 0.25;
const MIN_RATE = 0.25;
const MAX_RATE = 2;
/** Media elements do not expose their frame rate. */
const FRAME_S = 1 / 30;

/** Keys the focused element needs for itself: text typed in a field, Enter on a link. */
function belongsToTarget(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  if (!target?.closest) return false;
  if (target.isContentEditable || target.closest('input:not([type="range"]), textarea, select')) return true;
  return e.key === 'Enter' && !!target.closest('a[href]');
}

function isWithin(e: KeyboardEvent, selector: string): boolean {
  return !!(e.target as HTMLElement | null)?.closest?.(selector);
}

export function bindCenterOverlay(core: Core, keyTarget: HTMLElement, bindings?: CenterOverlayBindings): () => void {
  rememberVolume(core, core.volume);

  const onKeyboard = () => {
    if (keyTarget.classList.contains('op-player__keyboard--inactive')) {
      keyTarget.classList.remove('op-player__keyboard--inactive');
    }
  };

  const onPointer = () => {
    if (!keyTarget.classList.contains('op-player__keyboard--inactive')) {
      keyTarget.classList.add('op-player__keyboard--inactive');
    }
  };

  const onTouch = () => {
    if (!keyTarget.classList.contains('op-player__touch-events--supported')) {
      keyTarget.classList.add('op-player__touch-events--supported');
    }
  };

  const onMouse = () => {
    if (keyTarget.classList.contains('op-player__touch-events--supported')) {
      keyTarget.classList.remove('op-player__touch-events--supported');
    }
  };

  keyTarget.addEventListener('click', onPointer, EVENT_OPTIONS);
  keyTarget.addEventListener('pointerdown', onPointer, EVENT_OPTIONS);
  keyTarget.addEventListener('pointerleave', onPointer, EVENT_OPTIONS);
  keyTarget.addEventListener('touchstart', onTouch, EVENT_OPTIONS);
  keyTarget.addEventListener('mousemove', onMouse, EVENT_OPTIONS);

  window.addEventListener('click', onPointer, EVENT_OPTIONS);
  window.addEventListener('pointerdown', onPointer, EVENT_OPTIONS);
  window.addEventListener('keydown', onKeyboard, EVENT_OPTIONS);
  window.addEventListener('touchstart', onTouch, EVENT_OPTIONS);
  window.addEventListener('mousemove', onMouse, EVENT_OPTIONS);

  // A seek asked for during an ad would be applied to the content once the ad ends.
  const seek = (time: number, e: KeyboardEvent) => {
    if (getOverlayManager(core).active?.canSeek === false) return;
    // NaN until the duration is known.
    if (!Number.isFinite(time)) return;
    // These options limit the progress bar only, whether it is used with the pointer or the keyboard.
    if (isWithin(e, '.op-controls__progress')) {
      const { allowRewind, allowSkip } = resolveUIConfig(core);
      if ((time < core.currentTime && !allowRewind) || (time > core.currentTime && !allowSkip)) return;
    }
    core.currentTime = time;
  };

  const seekBy = (delta: number, e: KeyboardEvent) =>
    seek(Math.max(0, Math.min(core.duration, core.currentTime + delta)), e);

  const setVolume = (volume: number) => {
    rememberVolume(core, volume);
    applyVolume(core, volume);
  };

  const stepVolume = (delta: number) => {
    // Turning the volume down must not bring the sound back.
    if (delta < 0 && core.muted) return;
    // Rounded: repeated steps would otherwise end just above 0, neither audible nor muted.
    setVolume(Math.round(Math.max(0, Math.min(1, core.volume + delta)) * 100) / 100);
  };

  const onKeydown = async (e: KeyboardEvent) => {
    const key = e.key;

    onKeyboard();

    // Browser and system shortcuts (Ctrl+F, Alt+Left, Cmd+M...) are not ours.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (belongsToTarget(e)) return;
    // A control has used it, such as the arrows in the settings menu.
    if (e.defaultPrevented) return;

    const cancel = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      (key === ' ' || key === 'Enter' || key === 'Spacebar') &&
      (activeEl.tagName === 'BUTTON' || activeEl.getAttribute('role') === 'button')
    ) {
      if (!e.repeat) activeEl.click();
      cancel();
      return;
    }

    const { step: configuredStep, speed } = resolveUIConfig(core);
    const step = configuredStep > 0 ? configuredStep : DEFAULT_STEP_S;
    const seekable = core.duration !== Infinity;

    switch (key) {
      // Toggle play/pause
      case 'k':
      case 'K':
      case 'Enter':
      case ' ':
      case 'Spacebar': {
        // Cancel before toggling: the browser applies the default action (Space scrolls) and
        // propagation once dispatch returns, so a preventDefault() after an await is too late.
        cancel();
        // A held key repeats, which would play and pause over and over.
        if (e.repeat) return;
        await togglePlayback(core);
        break;
      }
      // End key ends video
      case 'End':
        if (isWithin(e, '.op-controls__volume')) {
          setVolume(1);
          cancel();
          return;
        }
        if (!seekable) return;
        seek(core.duration, e);
        cancel();
        break;
      // Home key resets progress
      case 'Home':
        if (isWithin(e, '.op-controls__volume')) {
          setVolume(0);
          cancel();
          return;
        }
        seek(0, e);
        cancel();
        break;

      case 'ArrowUp':
        stepVolume(VOLUME_STEP);
        cancel();
        break;
      case 'ArrowDown':
        stepVolume(-VOLUME_STEP);
        cancel();
        break;

      // Fullscreen toggle
      case 'f':
      case 'F':
        cancel();
        // A held key repeats, which would go in and out of fullscreen.
        if (e.repeat) return;
        // Use the player wrapper (keyTarget), not e.target which may be a focusable child element.
        if (getFullscreenElement()) exitFullscreen();
        else {
          const adVideo = getOverlayManager(core).active?.fullscreenVideoEl;
          requestFullscreen(keyTarget, adVideo ?? core.media);
        }
        break;

      case 'm':
      case 'M':
        cancel();
        if (!e.repeat) toggleMute(core);
        break;

      // Seek
      case 'ArrowLeft':
      case 'ArrowRight':
        if (isWithin(e, '.op-controls__volume')) {
          stepVolume(key === 'ArrowLeft' ? -VOLUME_STEP : VOLUME_STEP);
          cancel();
          return;
        }
        if (!seekable) return;
        seekBy(key === 'ArrowLeft' ? -step : step, e);
        cancel();
        break;
      case 'J':
      case 'j':
      case 'L':
      case 'l':
        if (!seekable) return;
        seekBy(key.toLowerCase() === 'j' ? -step * 2 : step * 2, e);
        cancel();
        break;

      // Frame by frame, while paused
      case ',':
      case '.':
        if (!seekable || isActivePlaying(core)) return;
        seekBy(key === ',' ? -FRAME_S : FRAME_S, e);
        cancel();
        break;

      // Rate: a rate already outside the limits is not pulled back in by going further.
      case '<':
        if (isAdActive(core)) return;
        core.playbackRate = Math.max(
          core.playbackRate - RATE_STEP,
          Math.min(MIN_RATE, core.playbackRate, ...speed.rates)
        );
        cancel();
        break;
      case '>':
        if (isAdActive(core)) return;
        core.playbackRate = Math.min(
          core.playbackRate + RATE_STEP,
          Math.max(MAX_RATE, core.playbackRate, ...speed.rates)
        );
        cancel();
        break;
      default:
        break;
    }
  };
  keyTarget.addEventListener('keydown', onKeydown, EVENT_OPTIONS);

  const offWaiting = core.events.on('waiting', () => {
    bindings?.showLoader(true);
    bindings?.showButton(false);
  });
  const offSeeking = core.events.on('seeking', () => {
    bindings?.showLoader(true);
    bindings?.showButton(false);
  });
  const offSeeked = core.events.on('seeked', () => {
    bindings?.showLoader(false);
    // After seeking, only show the center button if we are paused.
    // When seeking during playback (common on iOS), keeping the play button visible
    // causes it to linger even after the loader is hidden.
    // The surface, not `core.media`: behind an iframe engine that element never plays.
    bindings?.showButton(core.surface.paused);
  });
  const offPlay = core.events.on('play', () => {
    bindings?.showLoader(false);
    bindings?.showButton(false);
  });
  const offPause = core.events.on('pause', () => {
    // Content paused only until an ad has loaded is about to play.
    const loading = !!getPlaybackHold(core);
    bindings?.showLoader(loading);
    bindings?.showButton(!loading);
  });
  // Held media sends no event for these.
  const showHeld = () =>
    queueMicrotask(() => {
      const held = getPlaybackHold(core);
      if (held === undefined) return;
      bindings?.showLoader(held);
      bindings?.showButton(!held);
    });
  const offCmdPlay = core.events.on('cmd:play', showHeld);
  const offCmdPause = core.events.on('cmd:pause', showHeld);
  const offPlaying = core.events.on('playing', () => {
    bindings?.showLoader(false);
    bindings?.showButton(false);
  });
  const offEnded = core.events.on('ended', () => {
    bindings?.showLoader(false);
    bindings?.showButton(true);
  });
  // The new source starts paused, without a `pause`.
  const offSourceSet = core.events.on('source:set', () => {
    bindings?.showLoader(false);
    bindings?.showButton(true);
  });
  const offError = core.events.on('error', () => {
    // Core handles `error` first: it only reaches this state when there's no source left to try.
    if (core.state.current !== 'error') return;
    bindings?.showLoader(false);
    // Browsers other than Chromium send no `pause` here.
    if (!isActivePlaying(core)) bindings?.showButton(true);
  });
  // The UI may be created over content that plays. Core loads what the page itself was playing again, which stops it.
  let offLoadStart: (() => void) | undefined;
  if (isActivePlaying(core)) {
    bindings?.showButton(false);
    offLoadStart = core.events.on('loadstart', () =>
      queueMicrotask(() => {
        if (!isActivePlaying(core)) bindings?.showButton(true);
      })
    );
  }

  return () => {
    offLoadStart?.();
    keyTarget.removeEventListener('click', onPointer);
    keyTarget.removeEventListener('pointerdown', onPointer);
    keyTarget.removeEventListener('pointerleave', onPointer);
    keyTarget.removeEventListener('keydown', onKeydown);
    keyTarget.removeEventListener('touchstart', onTouch);
    keyTarget.removeEventListener('mousemove', onMouse);
    window.removeEventListener('click', onPointer);
    window.removeEventListener('pointerdown', onPointer);
    window.removeEventListener('keydown', onKeyboard);
    window.removeEventListener('touchstart', onTouch);
    window.removeEventListener('mousemove', onMouse);
    offWaiting();
    offSeeking();
    offSeeked();
    offPlay();
    offPause();
    offCmdPlay();
    offCmdPause();
    offPlaying();
    offEnded();
    offSourceSet();
    offError();
  };
}
