import type { Core } from '@openplayerjs/core';
import { EVENT_OPTIONS } from '@openplayerjs/core';
import { resolveUIConfig } from './configuration.js';
import type { CenterOverlayBindings } from './overlay.js';
import { getActiveMedia, togglePlayback } from './playback.js';

type VendorElement = HTMLElement & {
  mozRequestFullScreen?: () => void;
  webkitRequestFullScreen?: () => void;
  msRequestFullscreen?: () => void;
  webkitEnterFullscreen?: () => void;
};

export function bindCenterOverlay(core: Core, keyTarget: HTMLElement, bindings?: CenterOverlayBindings): () => void {
  let lastNonZeroVolume = core.volume || 1;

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

  const consume = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  // Mirror volume onto the active ad element too, when one is playing over content.
  const setVolume = (volume: number, muted: boolean) => {
    core.volume = volume;
    core.muted = muted;
    try {
      const el = getActiveMedia(core);
      if (el && el !== core.surface) {
        el.volume = volume;
        el.muted = muted;
      }
    } catch {
      /* ignore */
    }
  };

  const stepVolume = (delta: number) => {
    const volume = Math.min(Math.max(core.volume + delta, 0), 1);
    setVolume(volume, !(volume > 0));
    if (volume > 0) lastNonZeroVolume = volume;
  };

  const toggleMute = () => {
    if (!core.muted) {
      if (core.volume > 0) lastNonZeroVolume = core.volume;
      setVolume(0, true);
    } else {
      setVolume(lastNonZeroVolume > 0 ? lastNonZeroVolume : 1, false);
    }
  };

  const requestWrapperFullscreen = () => {
    // Use the player wrapper (keyTarget), not e.target which may be a focusable child element.
    const fsEl = keyTarget as VendorElement;
    if (fsEl.requestFullscreen) void fsEl.requestFullscreen();
    else if (fsEl.mozRequestFullScreen) void fsEl.mozRequestFullScreen();
    else if (fsEl.webkitRequestFullScreen) void fsEl.webkitRequestFullScreen();
    else if (fsEl.msRequestFullscreen) void fsEl.msRequestFullscreen();
    else if (fsEl.webkitEnterFullscreen) void fsEl.webkitEnterFullscreen();
  };

  type KeyAction = (e: KeyboardEvent, step: number) => void | Promise<void>;
  // Cancel before toggling: the browser applies the default action (Space scrolls) and
  // propagation once dispatch returns, so a preventDefault() after an await is too late.
  const togglePlay: KeyAction = (e) => {
    consume(e);
    return togglePlayback(core);
  };
  const seekBack: KeyAction = (e, step) => {
    if (core.duration === Infinity) return;
    core.currentTime = Math.max(0, core.currentTime - step);
    consume(e);
  };
  const seekForward: KeyAction = (e, step) => {
    if (core.duration === Infinity) return;
    core.currentTime = Math.min(core.duration, core.currentTime + step);
    consume(e);
  };

  const keyActions: Record<string, KeyAction> = {
    k: togglePlay,
    K: togglePlay,
    Enter: togglePlay,
    ' ': togglePlay,
    Spacebar: togglePlay,
    End: (e) => {
      if (core.duration === Infinity) return;
      core.currentTime = core.duration;
      consume(e);
    },
    Home: (e) => {
      core.currentTime = 0;
      consume(e);
    },
    ArrowUp: (e) => {
      stepVolume(0.1);
      consume(e);
    },
    ArrowDown: (e) => {
      stepVolume(-0.1);
      consume(e);
    },
    f: (e) => {
      requestWrapperFullscreen();
      consume(e);
    },
    F: (e) => {
      requestWrapperFullscreen();
      consume(e);
    },
    m: (e) => {
      toggleMute();
      consume(e);
    },
    M: (e) => {
      toggleMute();
      consume(e);
    },
    j: seekBack,
    J: seekBack,
    ArrowLeft: seekBack,
    l: seekForward,
    L: seekForward,
    ArrowRight: seekForward,
    '<': (e) => {
      core.playbackRate = Math.max(core.playbackRate - 0.25, 0.25);
      consume(e);
    },
    '>': (e) => {
      core.playbackRate = Math.min(core.playbackRate + 0.25, 2);
      consume(e);
    },
  };

  const onKeydown = (e: KeyboardEvent) => {
    const key = e.key;

    onKeyboard();

    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      (key === ' ' || key === 'Enter' || key === 'Spacebar') &&
      (activeEl.tagName === 'BUTTON' || activeEl.getAttribute('role') === 'button')
    ) {
      activeEl.click();
      consume(e);
      return;
    }

    const conf = resolveUIConfig(core).step;
    const step = conf && conf > 0 ? conf : 5;

    // Own-property lookup only: keys like 'constructor' must not hit Object.prototype.
    const action = Object.hasOwn(keyActions, key) ? keyActions[key] : undefined;
    if (action) void action(e, step);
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
    bindings?.showButton(core.media?.paused ?? false);
  });
  const offPlay = core.events.on('play', () => {
    bindings?.showLoader(false);
    bindings?.showButton(false);
  });
  const offPause = core.events.on('pause', () => {
    bindings?.showLoader(false);
    bindings?.showButton(true);
  });
  const offPlaying = core.events.on('playing', () => {
    bindings?.showLoader(false);
    bindings?.showButton(false);
  });
  const offEnded = core.events.on('ended', () => {
    bindings?.showLoader(false);
    bindings?.showButton(true);
  });

  return () => {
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
    offPlaying();
    offEnded();
  };
}
