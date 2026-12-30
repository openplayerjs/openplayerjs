import type { Core } from '@openplayerjs/core';
import { EVENT_OPTIONS, getOverlayManager, isAudio, isMobile } from '@openplayerjs/core';
import { canAutoplayWithSound } from './autoplay';
import { resolveUIConfig } from './configuration';
import { createControlGrid, type AddControlPayload, type AddElementPayload, type Control } from './control';
import { bindCenterOverlay } from './events';
import { createCenterOverlayDom } from './overlay';
import { isActivePlaying } from './playback';

let srId = 0;

function labelElement(host: HTMLElement, text: string): void {
  const existing = host.querySelector(':scope > span.op-player__sr-only') as HTMLSpanElement | null;
  const span = existing ?? document.createElement('span');
  if (!existing) {
    srId += 1;
    span.className = 'op-player__sr-only';
    span.id = `op-player-sr-el-${srId}`;
    host.insertBefore(span, host.firstChild);
    host.setAttribute('aria-labelledby', span.id);
    host.removeAttribute('aria-label');
  }
  span.textContent = text;
}

function maybeAutoplayUnmute(core: Core, wrapper: HTMLDivElement) {
  const media = core.media;
  const wantsAutoplay = !!media.autoplay;
  if (!wantsAutoplay && !core.canAutoplay && !core.canAutoplayMuted) return;
  if (core.canAutoplay && !core.canAutoplayMuted) return;

  let calledOff = false;
  const offPause = core.events.on('cmd:pause', () => (calledOff = true));
  queueMicrotask(async () => {
    offPause();
    // The page paused the player right after creating it.
    if (calledOff) return;
    try {
      const { muted, volume } = core;
      const restoreVolume = volume > 0 ? volume : 1;

      core.muted = true;
      core.volume = 0;
      const restoreSound = () => {
        core.muted = muted;
        core.volume = volume;
      };
      // Muted first, as finding out takes a while. A page that has found out already set `canAutoplayMuted`.
      const soundAllowed = muted || core.canAutoplayMuted ? false : canAutoplayWithSound();
      try {
        await core.play();
      } catch {
        // Nothing plays: the viewer has to press play, and that comes with sound.
        restoreSound();
        return;
      }
      const withSound = await soundAllowed;
      // Unmuted meanwhile by the viewer or the page.
      if (!core.muted) return;
      if (withSound) {
        restoreSound();
        return;
      }

      const labels = resolveUIConfig(core).labels;
      const action = isMobile() ? labels.tap : labels.click;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'op-player__unmute';
      btn.textContent = action;
      btn.tabIndex = 0;

      const cleanup = () => {
        try {
          offMuted?.();
        } catch {
          // ignore
        }
        try {
          btn.remove();
        } catch {
          // ignore
        }
      };

      const offMuted = core.events.on('volumechange', () => {
        if (!core.muted) cleanup();
      });

      btn.addEventListener(
        'click',
        () => {
          // Treat explicit unmute as a user interaction so ad plugins can lift forced mute.
          if (!core.userInteracted) {
            core.userInteracted = true;
            core.emit('player:interacted');
          }
          core.muted = false;
          core.volume = restoreVolume;
          core.play().catch(() => undefined);
          cleanup();
        },
        EVENT_OPTIONS
      );

      wrapper.insertBefore(btn, wrapper.firstChild);
      core.events.on('player:destroy', cleanup);
    } catch {
      // ignore autoplay failures
    }
  });
}

/** A CSS size; numbers are pixels, also as strings. */
function cssSize(size: string | number): string {
  return typeof size === 'number' || /^\d+(\.\d+)?$/.test(size) ? `${size}px` : size;
}

/** Each on its own: a control that throws must not leave the listeners of the others behind. */
function destroyControls(controls: Control[]): void {
  for (const control of controls) {
    try {
      control.destroy?.();
    } catch {
      // ignore
    }
  }
}

/** Returns a function that undoes what the UI changes on the media element. */
function rememberMedia(media: HTMLMediaElement): () => void {
  const { controls } = media;
  const tabIndex = media.getAttribute('tabindex');
  const hadClass = media.classList.contains('op-player__media');
  return () => {
    media.controls = controls;
    if (tabIndex === null) media.removeAttribute('tabindex');
    else media.setAttribute('tabindex', tabIndex);
    if (!hadClass) media.classList.remove('op-player__media');
  };
}

export type PlayerUIContext = {
  wrapper: HTMLDivElement;
  mediaContainer: HTMLDivElement;
  controlsRoot: HTMLDivElement;
  placeholder: Comment;
  grid?: ReturnType<typeof createControlGrid>;
};

export function createUI(
  core: Core,
  media: HTMLMediaElement,
  controls: Control[],
  options: { alwaysVisible?: boolean } = {}
) {
  const alwaysVisible = options.alwaysVisible === true;
  const ui = resolveUIConfig(core);
  const restoreMedia = rememberMedia(media);
  media.tabIndex = -1;
  const tmpMedia = media;
  const isMediaAudio = isAudio(tmpMedia);

  if (!tmpMedia.classList.contains('op-player__media')) tmpMedia.classList.add('op-player__media');

  const placeholder = document.createComment('op-player-placeholder');
  const parent = tmpMedia.parentNode;
  if (parent) parent.insertBefore(placeholder, tmpMedia);

  const wrapper = document.createElement('div');
  wrapper.className = `op-player op-player__keyboard--inactive ${isMediaAudio ? 'op-player__audio' : 'op-player__video'}`;
  wrapper.setAttribute('role', 'region');
  wrapper.tabIndex = 0;

  let style = '';
  if (ui.width) {
    style += `width: ${cssSize(ui.width)} !important;`;
  }
  if (ui.height) {
    style += `height: ${cssSize(ui.height)} !important;`;
  }

  if (style) {
    wrapper.setAttribute('style', style);
  }

  media.controls = false;

  media.replaceWith(wrapper);

  labelElement(wrapper, ui.labels.container);

  const mediaContainer = document.createElement('div');
  mediaContainer.className = 'op-media';
  mediaContainer.tabIndex = 0;
  mediaContainer.setAttribute('role', 'group');
  mediaContainer.appendChild(tmpMedia);

  labelElement(mediaContainer, ui.labels.media);

  const mainControls = document.createElement('div');
  mainControls.className = 'op-media__main';

  let overlay: ReturnType<typeof createCenterOverlayDom> | undefined;
  if (!isMediaAudio) {
    mediaContainer.appendChild(mainControls);

    overlay = createCenterOverlayDom(core);
    mediaContainer.appendChild(overlay.button);
    mediaContainer.appendChild(overlay.loader);
  }
  const teardownCenterOverlay = bindCenterOverlay(core, wrapper, overlay);
  const controlsRoot = document.createElement('div');
  controlsRoot.className = 'op-controls';
  controlsRoot.setAttribute('aria-hidden', 'false');
  controlsRoot.inert = false;
  if (isMediaAudio) {
    const grid = createControlGrid(controlsRoot);

    wrapper.appendChild(mediaContainer);
    wrapper.appendChild(controlsRoot);

    const createdControls: Control[] = [];

    controls.forEach((control) => {
      const el = control.create(core);
      el.dataset.controlId = control.id;
      grid.place(control.placement, el);
      createdControls.push(control);
    });

    const ctx: PlayerUIContext = { wrapper, mediaContainer, controlsRoot, placeholder, grid };

    const offDestroy = core.events.on('player:destroy', () => {
      destroyControls(createdControls);
      restoreMedia();
      try {
        wrapper.replaceWith(media);
      } catch {
        // ignore
      }
      try {
        placeholder.remove();
      } catch {
        // ignore
      }
      try {
        teardownCenterOverlay();
        offAddElement();
        offAddControl();
        offDestroy();
      } catch {
        // ignore
      }
    });

    const offAddElement = core.events.on('ui:addElement', (payload?: AddElementPayload) => {
      if (!payload?.el) return;
      const placement = payload.placement || { v: 'bottom', h: 'right' };
      ctx.grid?.place(placement, payload.el);
    });

    const offAddControl = core.events.on('ui:addControl', (payload?: AddControlPayload) => {
      const control = payload?.control;
      if (!control) return;
      const el = control.create(core);
      el.dataset.controlId = control.id;
      ctx.grid?.place(control.placement, el);
      payload.el = el;

      createdControls.push(control);
    });

    maybeAutoplayUnmute(core, wrapper);
    return ctx;
  }

  const mobile = isMobile();
  const POINTER_SHOW_MS = 3000;
  const KEYBOARD_SHOW_MS = 6500;
  let hideTimer: number | undefined;
  let lastInteraction: 'pointer' | 'keyboard' = 'pointer';
  let menuOpen = false;
  /** The control that had focus when the bar hid; Tab returns to it, so focus moves on from where it was. */
  let parkedFocus: HTMLElement | null = null;

  const controlsHaveFocus = (): boolean => controlsRoot.contains(document.activeElement);

  const showControls = (): void => {
    wrapper.classList.remove('op-controls--hidden');
    mediaContainer.classList.remove('op-media--controls-hidden');
    if (hideTimer) window.clearTimeout(hideTimer);
    controlsRoot.setAttribute('aria-hidden', 'false');
    controlsRoot.inert = false;
    core.events.emit('ui:controls:show');
  };

  // The media on screen: during a linear ad that is the ad video, while the content sits paused under it.
  const activePausedOrEnded = (): boolean => !isActivePlaying(core);

  const hideControls = (): void => {
    if (activePausedOrEnded()) return;
    // A focused control would keep the bar over the video (and over an ad) indefinitely. Hiding makes the
    // bar inert, which drops focus to the page, so park it on the wrapper where keys still reach the player.
    if (controlsHaveFocus()) {
      parkedFocus = document.activeElement as HTMLElement;
      wrapper.focus({ preventScroll: true });
    }
    wrapper.classList.add('op-controls--hidden');
    mediaContainer.classList.add('op-media--controls-hidden');
    controlsRoot.setAttribute('aria-hidden', 'true');
    controlsRoot.inert = true;
    core.events.emit('ui:controls:hide');
  };

  const scheduleHide = (ms?: number): void => {
    if (alwaysVisible) return;
    if (menuOpen) return;
    if (activePausedOrEnded()) return;
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => hideControls(), ms ?? POINTER_SHOW_MS);
  };

  const onControlsHover = (): void => {
    lastInteraction = 'pointer';
    showControls();
    scheduleHide(POINTER_SHOW_MS);
  };

  // Track all video-path DOM listeners so they can be removed on destroy.
  const domUnsubs: (() => void)[] = [];
  const trackListener = (
    target: EventTarget,
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) => {
    target.addEventListener(type, handler, options);
    domUnsubs.push(() => target.removeEventListener(type, handler, options));
  };

  const onControlsFocusIn = () => {
    parkedFocus = null;
    lastInteraction = 'keyboard';
    showControls();
    scheduleHide(KEYBOARD_SHOW_MS);
  };
  const onControlsFocusOut = () => {
    // queueMicrotask defers the focus check until after the focusin on the new
    // element fires (focus moves synchronously within the same task), avoiding
    // the stale-activeElement issue without leaving an uncancellable timer.
    queueMicrotask(() => {
      if (!controlsHaveFocus()) scheduleHide(lastInteraction === 'keyboard' ? KEYBOARD_SHOW_MS : POINTER_SHOW_MS);
    });
  };
  trackListener(controlsRoot, 'focusin', onControlsFocusIn);
  trackListener(controlsRoot, 'focusout', onControlsFocusOut);

  const isFocusInMediaArea = (): boolean => {
    const active = document.activeElement;
    if (!active) return false;
    return wrapper.contains(active) && !controlsRoot.contains(active);
  };

  const onWrapperFocusIn = () => {
    if (isFocusInMediaArea()) {
      showControls();
      if (hideTimer) window.clearTimeout(hideTimer);
    }
  };
  const onWrapperFocusOut = () => {
    queueMicrotask(() => {
      if (!wrapper.contains(document.activeElement) && !controlsHaveFocus()) {
        parkedFocus = null;
        scheduleHide();
      }
    });
  };
  const onWrapperKeyDown = (e: Event) => {
    lastInteraction = 'keyboard';
    // Tab after the bar hid: show it and put focus back on the control, before the browser moves focus,
    // so Tab/Shift+Tab land on the control next to it.
    const parked = parkedFocus;
    if (
      (e as KeyboardEvent).key === 'Tab' &&
      parked &&
      document.activeElement === wrapper &&
      controlsRoot.contains(parked)
    ) {
      showControls();
      parked.focus({ preventScroll: true });
      return;
    }
    if (isFocusInMediaArea()) {
      showControls();
      if (hideTimer) window.clearTimeout(hideTimer);
    } else if (controlsHaveFocus()) {
      showControls();
      scheduleHide(KEYBOARD_SHOW_MS);
    }
  };
  trackListener(wrapper, 'focusin', onWrapperFocusIn, EVENT_OPTIONS);
  trackListener(wrapper, 'focusout', onWrapperFocusOut, EVENT_OPTIONS);
  trackListener(wrapper, 'keydown', onWrapperKeyDown, EVENT_OPTIONS);

  if (mobile) {
    const onWrapperPointerDown = () => {
      lastInteraction = 'pointer';
      showControls();
      scheduleHide(POINTER_SHOW_MS);
    };
    trackListener(wrapper, 'pointerdown', onWrapperPointerDown, EVENT_OPTIONS);
  } else {
    const onControlsPointerLeave = () => scheduleHide(POINTER_SHOW_MS);
    trackListener(wrapper, 'pointermove', onControlsHover, EVENT_OPTIONS);
    trackListener(wrapper, 'pointerenter', onControlsHover, EVENT_OPTIONS);
    trackListener(controlsRoot, 'pointerenter', onControlsHover, EVENT_OPTIONS);
    trackListener(controlsRoot, 'pointermove', onControlsHover, EVENT_OPTIONS);
    trackListener(controlsRoot, 'pointerleave', onControlsPointerLeave, EVENT_OPTIONS);
  }

  const grid = createControlGrid(controlsRoot, mainControls);

  wrapper.appendChild(mediaContainer);
  wrapper.appendChild(controlsRoot);

  const createdControls: Control[] = [];

  controls.forEach((control) => {
    const el = control.create(core);
    el.dataset.controlId = control.id;
    grid.place(control.placement, el);
    createdControls.push(control);
  });

  const ctx: PlayerUIContext = { wrapper, mediaContainer, controlsRoot, placeholder, grid };

  maybeAutoplayUnmute(core, wrapper);

  // Pressing on a control and releasing over the video, as when dragging a slider, clicks what holds both.
  let pressedOnControls = false;
  trackListener(
    wrapper,
    'pointerdown',
    (e: Event) => (pressedOnControls = controlsRoot.contains(e.target as Node | null)),
    { capture: true, passive: true }
  );

  const onWrapperClick = async (e: Event) => {
    const startedOnControls = pressedOnControls;
    pressedOnControls = false;
    if (startedOnControls) return;

    // Linear overlays (e.g. full-screen ads with their own video) own click handling.
    // Non-linear ads (no fullscreenVideoEl) run alongside the content, so we allow pause.
    if (getOverlayManager(core).active?.fullscreenVideoEl) return;

    const target = e.target as Element | null;
    // Clicks inside the controls bar must not toggle playback.
    if (target && controlsRoot.contains(target)) return;
    // Clicks on interactive elements (buttons, links) are handled by those elements.
    if (target && target !== wrapper && target.closest('button, [role="button"], a')) return;

    if (isActivePlaying(core)) {
      overlay?.flashPause(350);
      core.pause();
    } else {
      await core.play().catch(() => undefined);
    }
  };
  trackListener(wrapper, 'click', onWrapperClick, EVENT_OPTIONS);

  // Does nothing unless the content plays already.
  scheduleHide(POINTER_SHOW_MS);
  const offPlaying = core.events.on('playing', () => scheduleHide(POINTER_SHOW_MS));
  const offPause = core.events.on('pause', () => showControls());
  const offEnded = core.events.on('ended', () => showControls());
  // The new source starts paused, without a `pause`.
  const offSourceSet = core.events.on('source:set', () => showControls());
  const offError = core.events.on('error', () => {
    if (core.state.current === 'error' && !isActivePlaying(core)) showControls();
  });

  const offMenuOpen = core.events.on('ui:menu:open', () => {
    menuOpen = true;
    if (hideTimer) window.clearTimeout(hideTimer);
  });
  const offMenuClose = core.events.on('ui:menu:close', () => {
    menuOpen = false;
    scheduleHide();
  });

  const offDestroy = core.events.on('player:destroy', () => {
    destroyControls(createdControls);
    restoreMedia();
    try {
      wrapper.replaceWith(media);
    } catch {
      // ignore
    }
    try {
      placeholder.remove();
    } catch {
      // ignore
    }
    try {
      domUnsubs.forEach((u) => u());
      teardownCenterOverlay();
      offPlaying?.();
      offPause?.();
      offEnded?.();
      offSourceSet?.();
      offError?.();
      offMenuOpen?.();
      offMenuClose?.();
      offAddElement?.();
      offAddControl?.();
      offDestroy();
    } catch {
      // ignore
    }
  });

  const offAddElement = core.events.on('ui:addElement', (payload?: AddElementPayload) => {
    if (!payload?.el) return;
    const placement = payload.placement || { v: 'bottom', h: 'right' };
    ctx.grid?.place(placement, payload.el);
  });

  const offAddControl = core.events.on('ui:addControl', (payload?: AddControlPayload) => {
    const control = payload?.control;
    if (!control) return;
    const el = control.create(core);
    el.dataset.controlId = control.id;
    ctx.grid?.place(control.placement, el);
    payload.el = el;

    createdControls.push(control);
  });

  return ctx;
}
