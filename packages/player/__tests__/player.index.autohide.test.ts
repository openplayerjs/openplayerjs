/** @jest-environment jsdom */

import { Core } from '@openplayerjs/core';
import type { Control } from '../src/control';
import createPlayControl from '../src/controls/play';
import createVolumeControl from '../src/controls/volume';
import { createUI } from '../src/ui';

function nn<T>(v: T | null | undefined): T {
  expect(v).toBeTruthy();
  return v as T;
}

function makeCore() {
  const v = document.createElement('video');
  v.src = 'https://example.com/video.mp4';
  document.body.appendChild(v);
  return new Core(v, { plugins: [] });
}

function makeAudioCore() {
  const a = document.createElement('audio');
  a.src = 'https://example.com/audio.mp3';
  document.body.appendChild(a);
  return new Core(a, { plugins: [] });
}

async function flushTimersAndMicrotasks() {
  jest.advanceTimersByTime(0);
  await Promise.resolve();
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('UI createUI + controls autohide', () => {
  beforeAll(() => {
    jest.useFakeTimers();
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test('createUI wraps media and adds focusable media container', () => {
    const p = makeCore();
    const media = p.media;

    const controls = [createPlayControl(), createVolumeControl()].filter(Boolean) as Control[];
    createUI(p, media, controls);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    expect(wrapper).toBeTruthy();
    const mediaContainer = wrapper.querySelector('.op-media') as HTMLDivElement;
    expect(mediaContainer).toBeTruthy();
    expect(mediaContainer.tabIndex).toBe(0);

    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;
    expect(controlsRoot).toBeTruthy();
    expect(controlsRoot.querySelector('.op-controls-layer__top')).toBeTruthy();
    expect(controlsRoot.querySelector('.op-controls-layer__bottom')).toBeTruthy();
  });

  test('pointer move shows controls then hides after 3s and sets hidden class on media container', async () => {
    const p = makeCore();
    const media = p.media;
    // Simulate playing so scheduleHide is active
    Object.defineProperty(media, 'paused', { value: false, configurable: true });
    const pc = nn(createPlayControl());
    createUI(p, media, [pc]);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');

    (document.activeElement as HTMLElement | null)?.blur?.();
    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');

    const outside = document.createElement('button');
    outside.textContent = 'outside';
    document.body.appendChild(outside);
    outside.focus();
    expect(wrapper.contains(document.activeElement)).toBe(false);

    jest.advanceTimersByTime(3100);
    await flushTimersAndMicrotasks();

    await flushTimersAndMicrotasks();
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');
  });

  test('focus inside controls keeps it visible longer and hides after ~6.5s', () => {
    const p = makeCore();
    const media = p.media;
    // Simulate playing so scheduleHide fires
    Object.defineProperty(media, 'paused', { value: false, configurable: true });
    const controls = [createPlayControl(), createVolumeControl()].filter(Boolean) as Control[];
    createUI(p, media, controls);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    const playBtn = controlsRoot.querySelector('.op-controls__playpause') as HTMLButtonElement;
    playBtn.focus();
    controlsRoot.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

    jest.advanceTimersByTime(3000);
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');

    jest.advanceTimersByTime(4000);
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');
  });

  test('when media area is focused and keydown happens, controls remain visible (timer cleared)', async () => {
    const p = makeCore();
    // Simulate playing so the initial pointermove → hide chain works
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    const pc = nn(createPlayControl());
    createUI(p, p.media, [pc]);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const mediaContainer = wrapper.querySelector('.op-media') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));
    jest.advanceTimersByTime(3100);
    await Promise.resolve();
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');

    mediaContainer.focus();
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');

    jest.advanceTimersByTime(7000);
    await Promise.resolve();
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('controls hide even when a control has pointer focus; focus moves to the wrapper', async () => {
    const p = makeCore();
    // Simulate playing so scheduleHide fires
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    const pc = nn(createPlayControl());
    createUI(p, p.media, [pc]);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;
    const playBtn = controlsRoot.querySelector('.op-controls__playpause') as HTMLButtonElement;

    playBtn.focus();
    // pointer interaction sets lastInteraction to 'pointer'
    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));

    jest.advanceTimersByTime(3100);
    await flushTimersAndMicrotasks();

    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');
    expect(wrapper.classList.contains('op-controls--hidden')).toBe(true);
    expect(document.activeElement).toBe(wrapper);
  });

  describe('Tab after the controls hid with a control focused', () => {
    const setup = () => {
      const p = makeCore();
      Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
      const controls = [createPlayControl(), createVolumeControl()].filter(Boolean) as Control[];
      createUI(p, p.media, controls);
      const wrapper = document.querySelector('.op-player') as HTMLDivElement;
      const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;
      const playBtn = controlsRoot.querySelector('.op-controls__playpause') as HTMLButtonElement;
      const tab = (shiftKey = false) => {
        const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
        (document.activeElement ?? wrapper).dispatchEvent(e);
        return e;
      };
      return { wrapper, controlsRoot, playBtn, tab };
    };

    const hideWithFocusOn = async (wrapper: HTMLElement, btn: HTMLElement) => {
      btn.focus();
      wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));
      jest.advanceTimersByTime(3100);
      await flushTimersAndMicrotasks();
    };

    test('shows the controls and puts focus back on that control, without cancelling the Tab', async () => {
      const { wrapper, controlsRoot, playBtn, tab } = setup();
      await hideWithFocusOn(wrapper, playBtn);
      expect(controlsRoot.inert).toBe(true);

      const e = tab();

      expect(e.defaultPrevented).toBe(false); // the browser then moves focus on from the play button
      expect(controlsRoot.inert).toBe(false);
      expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
      expect(wrapper.classList.contains('op-controls--hidden')).toBe(false);
      expect(document.activeElement).toBe(playBtn);
    });

    test('does the same for Shift+Tab', async () => {
      const { wrapper, playBtn, tab } = setup();
      await hideWithFocusOn(wrapper, playBtn);

      tab(true);

      expect(document.activeElement).toBe(playBtn);
    });

    test('the controls hide again after the keyboard delay', async () => {
      const { wrapper, controlsRoot, playBtn, tab } = setup();
      await hideWithFocusOn(wrapper, playBtn);
      tab();

      jest.advanceTimersByTime(6600);
      await flushTimersAndMicrotasks();

      expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');
      expect(document.activeElement).toBe(wrapper);
    });

    test('other keys do not restore focus to the control', async () => {
      const { wrapper, playBtn } = setup();
      await hideWithFocusOn(wrapper, playBtn);

      wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

      expect(document.activeElement).toBe(wrapper);
    });

    test('once focus has left the player, Tab no longer returns to the control', async () => {
      const { wrapper, playBtn } = setup();
      await hideWithFocusOn(wrapper, playBtn);
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();
      await flushTimersAndMicrotasks();

      wrapper.focus();
      wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));

      expect(document.activeElement).toBe(wrapper);
    });

    test('a control focused again (e.g. by click) clears the parked one', async () => {
      const { wrapper, controlsRoot, playBtn } = setup();
      await hideWithFocusOn(wrapper, playBtn);
      const volumeBtn = controlsRoot.querySelector('.op-controls__volume--input') as HTMLElement;
      controlsRoot.inert = false;
      volumeBtn.focus();
      wrapper.focus();

      wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));

      expect(document.activeElement).toBe(wrapper);
    });
  });

  test('keydown while controls have focus keeps controls visible for keyboard duration then hides', async () => {
    const p = makeCore();
    // Simulate playing so scheduleHide fires
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    const controls = [createPlayControl(), createVolumeControl()].filter(Boolean) as Control[];
    createUI(p, p.media, controls);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;
    const playBtn = controlsRoot.querySelector('.op-controls__playpause') as HTMLButtonElement;

    playBtn.focus();
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));

    jest.advanceTimersByTime(3000);
    await flushTimersAndMicrotasks();
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');

    // total > 6500ms keyboard show duration
    jest.advanceTimersByTime(4000);
    await flushTimersAndMicrotasks();
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');
  });

  test('autoplay-unmute button is removed when volumechange reports unmuted', async () => {
    // maybeAutoplayUnmute is only executed for the audio UI.
    const p = makeAudioCore();

    type AutoplayHack = Core & {
      canAutoplay: boolean;
      canAutoplayMuted: boolean;
      play: () => Promise<void>;
    };
    const ph = p as unknown as AutoplayHack;

    // Make maybeAutoplayUnmute deterministic in jsdom by executing the queued microtask immediately.
    const qmSpy = jest.spyOn(globalThis, 'queueMicrotask').mockImplementation((cb) => cb());

    // Force maybeAutoplayUnmute path.
    ph.canAutoplay = false;
    ph.canAutoplayMuted = true;
    p.media.autoplay = true;
    ph.play = jest.fn().mockResolvedValue(undefined);

    const pc = nn(createPlayControl());
    createUI(p, p.media, [pc]);

    await flushMicrotasks();

    expect(document.querySelector('.op-player__unmute')).toBeTruthy();

    p.muted = false;
    p.events.emit('volumechange');
    await Promise.resolve();

    expect(document.querySelector('.op-player__unmute')).toBeFalsy();

    qmSpy.mockRestore();
  });

  // ── New tests for play-state-gated autohide ───────────────────────────────

  test('controls do not hide on pointer interaction when media is paused', async () => {
    const p = makeCore();
    // media.paused defaults to true in jsdom
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));
    jest.advanceTimersByTime(4000);
    await flushTimersAndMicrotasks();

    // scheduleHide returns early when paused — controls must stay visible
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('pause event shows controls and cancels any pending hide timer', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Start a hide timer via pointermove while playing
    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));

    // Media pauses — handler must show controls
    Object.defineProperty(p.media, 'paused', { value: true, configurable: true });
    p.events.emit('pause');

    // Advance past the 3 s timer that was queued before the pause
    jest.advanceTimersByTime(4000);
    await flushTimersAndMicrotasks();

    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('playing event schedules a hide timer', async () => {
    const p = makeCore();
    // Start paused — no timer active yet
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Simulate playback starting; also make the guard pass
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    p.events.emit('playing');

    // Controls are still visible immediately
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');

    // After the POINTER_SHOW_MS (3 s) timeout, controls hide
    jest.advanceTimersByTime(3100);
    await flushTimersAndMicrotasks();

    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');
  });

  test('ended event shows controls even if they were previously hidden', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Hide controls via the playing-event timer
    p.events.emit('playing');
    jest.advanceTimersByTime(3100);
    await flushTimersAndMicrotasks();
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');

    // Media ends — controls must reappear
    Object.defineProperty(p.media, 'paused', { value: true, configurable: true });
    p.events.emit('ended');

    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('alwaysVisible:true prevents controls from auto-hiding during playback', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, [], { alwaysVisible: true });

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Trigger playing — normally this schedules a 3s hide timer
    p.events.emit('playing');
    jest.advanceTimersByTime(10000);
    await flushTimersAndMicrotasks();

    // Controls must remain visible despite the long elapsed time
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('controls do not hide when a pre-set timer fires while media is paused (ad/preroll scenario)', async () => {
    const p = makeCore();
    // Media starts playing — pointer interaction will set the hide timer
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // User hovers → scheduleHide(3000) starts
    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));

    // Ad/preroll starts: content pauses — but no 'pause' event is emitted (preroll intercepts
    // cmd:play before content ever plays, so showControls() is never called to clear the timer)
    Object.defineProperty(p.media, 'paused', { value: true, configurable: true });

    // 3+ seconds pass — the timer fires while content is paused
    jest.advanceTimersByTime(3100);
    await flushTimersAndMicrotasks();

    // hideControls() must abort because media is paused → controls stay visible
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('alwaysVisible:true controls stay visible after pointer move', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, [], { alwaysVisible: true });

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));
    jest.advanceTimersByTime(5000);
    await flushTimersAndMicrotasks();

    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('ui:menu:open clears an active hide timer so controls stay visible', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Schedule a hide timer via playing event
    p.events.emit('playing');
    // Before the 3 s timer fires, open the menu — this must clear the timer
    p.events.emit('ui:menu:open');

    jest.advanceTimersByTime(3200);
    await flushTimersAndMicrotasks();

    // Timer was cleared by ui:menu:open so controls remain visible
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('ui:menu:close sets menuOpen=false and reschedules the hide timer', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    p.events.emit('ui:menu:open');
    p.events.emit('ui:menu:close');

    jest.advanceTimersByTime(3200);
    await flushTimersAndMicrotasks();

    // scheduleHide() was called by ui:menu:close and media is playing → controls hide
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('true');
  });

  test('ui:addElement with el payload places element in the controls grid', () => {
    const p = makeCore();
    createUI(p, p.media, []);

    const customEl = document.createElement('div');
    customEl.id = 'test-custom-el';

    p.events.emit('ui:addElement', { el: customEl, placement: { v: 'bottom', h: 'left' } });

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    expect(wrapper.querySelector('#test-custom-el')).toBeTruthy();
  });

  test('ui:addElement without el payload early-returns without throwing', () => {
    const p = makeCore();
    createUI(p, p.media, []);

    expect(() => p.events.emit('ui:addElement', {})).not.toThrow();
    expect(() => p.events.emit('ui:addElement', undefined)).not.toThrow();
  });

  test('ui:addControl with control payload creates and places the control', () => {
    const p = makeCore();
    createUI(p, p.media, []);

    const pc = createPlayControl();
    const payload: { control: Control; el?: HTMLElement } = { control: pc };
    p.events.emit('ui:addControl', payload);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    expect(wrapper.querySelector('.op-controls__playpause')).toBeTruthy();
    // payload.el is populated by the handler
    expect(payload.el).toBeTruthy();
  });

  test('ui:addControl without control payload early-returns without throwing', () => {
    const p = makeCore();
    createUI(p, p.media, []);

    expect(() => p.events.emit('ui:addControl', {})).not.toThrow();
    expect(() => p.events.emit('ui:addControl', undefined)).not.toThrow();
  });

  test('ui:addElement with el but no placement uses default placement', () => {
    const p = makeCore();
    createUI(p, p.media, []);

    const el = document.createElement('span');
    el.id = 'no-placement-el';
    // emit without placement → hits the `|| { v: 'bottom', h: 'right' }` fallback branch
    p.events.emit('ui:addElement', { el });

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    expect(wrapper.querySelector('#no-placement-el')).toBeTruthy();
  });

  test('scheduleHide is a no-op when menuOpen is true (ui:menu:open guard)', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Open menu — sets menuOpen=true and clears any pending timer
    p.events.emit('ui:menu:open');

    // pointermove calls onControlsHover → scheduleHide; but menuOpen=true → early return
    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));
    jest.advanceTimersByTime(5000);
    await flushTimersAndMicrotasks();

    // Controls must remain visible because scheduleHide returned early
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('wrapper focusin with pending hide timer clears it when focus enters media area', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const mediaContainer = wrapper.querySelector('.op-media') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Start a hide timer via pointermove
    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));
    // Focus inside the media area (not controls) — isFocusInMediaArea() returns true
    mediaContainer.focus();
    wrapper.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

    // The timer should have been cleared; advance past it
    jest.advanceTimersByTime(5000);
    await flushTimersAndMicrotasks();

    // Controls must still be visible (timer was cleared by the focusin handler)
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });

  test('keydown in media area with an active hide timer clears the timer', async () => {
    const p = makeCore();
    Object.defineProperty(p.media, 'paused', { value: false, configurable: true });
    createUI(p, p.media, []);

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    const mediaContainer = wrapper.querySelector('.op-media') as HTMLDivElement;
    const controlsRoot = wrapper.querySelector('.op-controls') as HTMLDivElement;

    // Start a hide timer
    wrapper.dispatchEvent(new Event('pointermove', { bubbles: true }));

    // Focus the media area, then fire keydown — isFocusInMediaArea() true → clears hideTimer
    mediaContainer.focus();
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Space', bubbles: true }));

    // Advance past the original timer duration
    jest.advanceTimersByTime(5000);
    await flushTimersAndMicrotasks();

    // Timer was cleared; controls remain visible
    expect(controlsRoot.getAttribute('aria-hidden')).toBe('false');
  });
});
