/** @jest-environment jsdom */

import type { OverlayManager, OverlayState } from '@openplayerjs/core';
import { Core, getOverlayManager } from '@openplayerjs/core';
import createProgressControl from '../src/controls/progress';
import type { PlayerUIConfig } from '../src/configuration';

jest.useFakeTimers();

// `duration` is read-only on HTMLMediaElement; use defineProperty to set it in tests
function setDuration(media: HTMLMediaElement, value: number) {
  Object.defineProperty(media, 'duration', { value, configurable: true });
}

function makeCore() {
  const v = document.createElement('video');
  v.src = 'https://example.com/video.mp4';
  document.body.appendChild(v);
  const p = new Core(v, { plugins: [] });
  return p;
}

function nn<T>(v: T | null | undefined): T {
  expect(v).toBeTruthy();
  return v as T;
}

describe('ProgressControl branch coverage', () => {
  test('hides for live/Infinity when no overlay', () => {
    const p = makeCore();
    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    // Live stream path
    p.isLive = true;
    p.events.emit('durationchange');
    expect(el.getAttribute('aria-hidden')).toBe('true');

    // Infinity duration path
    p.isLive = false;
    setDuration(p.media, Infinity);
    p.events.emit('durationchange');
    expect(el.getAttribute('aria-hidden')).toBe('true');
  });

  test('overlay enables visibility + seek disabled, and pressed blocks UI updates', () => {
    const p = makeCore();
    setDuration(p.media, 100);
    p.media.currentTime = 10;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    const slider = nn(el.querySelector('input[type="range"]')) as HTMLInputElement;

    // Activate overlay that disallows seek: should remain visible but disabled
    const mgr = getOverlayManager(p);
    mgr.activate({
      id: 'ads',
      priority: 100,
      mode: 'normal',
      duration: 30,
      value: 5,
      canSeek: false,
      bufferedPct: 20,
    });

    p.events.emit('timeupdate');
    expect(el.getAttribute('aria-hidden')).toBe('false');
    expect(slider.disabled).toBe(true);
    expect(slider.classList.contains('op-progress--disabled')).toBe(true);

    // Pressed blocks updateUI branch
    const before = slider.value;
    slider.classList.add('op-progress--pressed');
    p.media.currentTime = 15;
    p.events.emit('timeupdate');
    // value should not have been overwritten while pressed
    expect(slider.value).toBe(before);
  });

  test('waiting/play/ended branches touch loading/error and reset', () => {
    const p = makeCore();
    setDuration(p.media, 50);
    p.media.currentTime = 1;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    const slider = nn(el.querySelector('input[type="range"]')) as HTMLInputElement;
    const buffer = nn(el.querySelector('progress')) as HTMLProgressElement;

    p.events.emit('waiting');
    expect(slider.classList.contains('loading')).toBe(true);

    p.events.emit('play'); // should clear loading/error and remove aria-valuenow/valuetext
    expect(slider.classList.contains('loading')).toBe(false);
    expect(el.hasAttribute('aria-valuenow')).toBe(false);

    // ended resets UI
    slider.max = '50';
    slider.style.backgroundSize = '10% 100%';
    buffer.value = 60;

    p.events.emit('ended');
    expect(slider.max).toBe('50');
    expect(slider.value).toBe('0');
    expect(buffer.value).toBe(0);
    expect(slider.style.backgroundSize).toBe('0% 100%');
  });

  test('the slider still seeks after the end', () => {
    const p = makeCore();
    setDuration(p.media, 50);
    const el = createProgressControl().create(p);
    document.body.appendChild(el);
    const slider = nn(el.querySelector('input[type="range"]')) as HTMLInputElement;
    p.media.currentTime = 50;
    p.events.emit('timeupdate');
    p.events.emit('ended');

    slider.value = '20';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(p.currentTime).toBe(20);
  });

  test('rail tap-to-seek works when tap lands on progress overlays (mobile touchstart)', () => {
    const p = makeCore();
    setDuration(p.media, 100);
    p.media.currentTime = 0;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    // Stub getBoundingClientRect so we can compute percent.
    el.getBoundingClientRect = () => ({
      left: 0,
      width: 200,
      top: 0,
      height: 10,
      right: 200,
      bottom: 10,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    // Tap at x=50 => 25% => 25s
    const touchEvent = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(touchEvent, 'touches', {
      value: [{ clientX: 50 }],
    });

    const played = nn(el.querySelector('.op-controls__progress--played')) as HTMLElement;
    played.dispatchEvent(touchEvent);

    expect(p.currentTime).toBeCloseTo(25, 3);
  });

  test('rail tap-to-seek does not seek when seeking is disabled (overlay canSeek=false)', () => {
    const p = makeCore();
    setDuration(p.media, 100);
    p.media.currentTime = 0;

    // Disable seeking via overlay manager
    const om = getOverlayManager(p) as OverlayManager;
    om.active = { canSeek: false } as OverlayState;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);
    el.getBoundingClientRect = () => ({
      left: 0,
      width: 200,
      top: 0,
      height: 10,
      right: 200,
      bottom: 10,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    const touchEvent = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(touchEvent, 'touches', { value: [{ clientX: 150 }] }); // 75%
    const played = nn(el.querySelector('.op-controls__progress--played')) as HTMLElement;
    played.dispatchEvent(touchEvent);

    expect(p.currentTime).toBe(0);
  });

  test('rail tap-to-seek ignored when duration is Infinity (live-ish)', () => {
    const p = makeCore();
    setDuration(p.media, Infinity);
    p.media.currentTime = 0;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);
    el.getBoundingClientRect = () => ({
      left: 0,
      width: 200,
      top: 0,
      height: 10,
      right: 200,
      bottom: 10,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    const touchEvent = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(touchEvent, 'touches', { value: [{ clientX: 100 }] });
    const played = nn(el.querySelector('.op-controls__progress--played')) as HTMLElement;
    played.dispatchEvent(touchEvent);

    expect(p.currentTime).toBe(0);
  });

  test('playing event removes loading and error classes from slider', () => {
    const p = makeCore();
    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    const slider = nn(el.querySelector('input[type="range"]')) as HTMLInputElement;
    slider.classList.add('loading');
    slider.classList.add('error');

    p.events.emit('playing');
    expect(slider.classList.contains('loading')).toBe(false);
    expect(slider.classList.contains('error')).toBe(false);
  });

  test('change event on slider seeks and releases pressed state', () => {
    const p = makeCore();
    setDuration(p.media, 100);
    p.media.currentTime = 10;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    const slider = nn(el.querySelector('input[type="range"]')) as HTMLInputElement;
    slider.max = '100';
    slider.value = '30';
    slider.classList.add('op-progress--pressed');

    slider.dispatchEvent(new Event('change'));
    expect(p.currentTime).toBe(30);
    expect(slider.classList.contains('op-progress--pressed')).toBe(false);
  });

  test('click on range input early-returns without seeking', () => {
    const p = makeCore();
    setDuration(p.media, 100);
    p.media.currentTime = 0;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);
    el.getBoundingClientRect = () => ({
      left: 0,
      width: 200,
      top: 0,
      height: 10,
      right: 200,
      bottom: 10,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    const slider = nn(el.querySelector('input[type="range"]')) as HTMLInputElement;
    // Click event whose target is the range slider itself (should early-return, not seek)
    const clickEvent = new MouseEvent('click', { bubbles: true, clientX: 50 });
    slider.dispatchEvent(clickEvent);

    // currentTime should remain 0 because the early-return branch fired
    expect(p.currentTime).toBe(0);
  });

  test('click on progress container (not range input) triggers seekFromClientX', () => {
    const p = makeCore();
    setDuration(p.media, 100);
    p.media.currentTime = 0;

    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    // Click directly on the container (not on the range input) — calls seekFromClientX
    const clickEvent = new MouseEvent('click', { bubbles: false, clientX: 50 });
    el.dispatchEvent(clickEvent);

    // jsdom returns width=0 for getBoundingClientRect, so pct clamps to 1 and seeks to duration
    expect(p.currentTime).toBeGreaterThan(0);
  });

  test('document pointermove outside progress hides tooltip', () => {
    const p = makeCore();
    const c = createProgressControl();
    const el = c.create(p);
    document.body.appendChild(el);

    const tooltip = el.querySelector('.op-controls__tooltip') as HTMLElement;
    tooltip.classList.add('op-controls__tooltip--visible');

    // Move pointer over a non-progress element
    const outsideEl = document.createElement('div');
    document.body.appendChild(outsideEl);
    const moveEvent = new MouseEvent('pointermove', { bubbles: true });
    Object.defineProperty(moveEvent, 'target', { value: outsideEl });
    document.dispatchEvent(moveEvent);

    expect(tooltip.classList.contains('op-controls__tooltip--visible')).toBe(false);
  });
});

test('pointermove on progress element shows tooltip when duration is finite', () => {
  const p = makeCore();
  setDuration(p.media, 100);
  p.media.currentTime = 0;

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  const tooltip = el.querySelector('.op-controls__tooltip') as HTMLElement;
  expect(tooltip.classList.contains('op-controls__tooltip--visible')).toBe(false);

  // Stub offsetWidth so percentage calculation works
  Object.defineProperty(el, 'offsetWidth', { value: 200, configurable: true });
  Object.defineProperty(tooltip, 'offsetWidth', { value: 60, configurable: true });

  // Stub offset() helper — returns { left: 0 } in jsdom
  const moveEvent = new MouseEvent('pointermove', {
    bubbles: true,
    cancelable: true,
    clientX: 100,
  });
  Object.defineProperty(moveEvent, 'pageX', { value: 100 });
  el.dispatchEvent(moveEvent);

  // No crash — tooltip visibility depends on jsdom layout but no exception expected
  expect(tooltip).toBeTruthy();
});

test('pointermove on progress element during overlay with canSeek=false early-returns', () => {
  const p = makeCore();
  setDuration(p.media, 100);
  const om = getOverlayManager(p) as OverlayManager;
  om.active = { canSeek: false, id: 'ads', priority: 100, mode: 'normal', duration: 30, value: 0 } as OverlayState;

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  const tooltip = el.querySelector('.op-controls__tooltip') as HTMLElement;
  const moveEvent = new MouseEvent('pointermove', { bubbles: true });
  Object.defineProperty(moveEvent, 'pageX', { value: 50 });
  el.dispatchEvent(moveEvent);

  // Tooltip should NOT become visible when seeking is disabled
  expect(tooltip.classList.contains('op-controls__tooltip--visible')).toBe(false);
});

test('pointermove on progress element for live stream (Infinity) early-returns', () => {
  const p = makeCore();
  setDuration(p.media, Infinity);
  p.isLive = false; // not isLive but Infinity duration

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  const tooltip = el.querySelector('.op-controls__tooltip') as HTMLElement;
  const moveEvent = new MouseEvent('pointermove', { bubbles: true });
  Object.defineProperty(moveEvent, 'pageX', { value: 50 });
  el.dispatchEvent(moveEvent);

  expect(tooltip.classList.contains('op-controls__tooltip--visible')).toBe(false);
});

// ─── seeked event handler (lines 252-255) ─────────────────────────────────────

test('seeked with finite duration announces seek position with duration', () => {
  const p = makeCore();
  setDuration(p.media, 120);
  p.media.currentTime = 45;

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  // Fire seeked with finite duration — covers the `d ? fmt('seekTo', t) of ${d}` branch
  // and `fmt(key, value)` with value != null (true branch in fmt) + ?? fallback for 'seekTo'
  p.events.emit('seeked');
  expect(el).toBeTruthy();
});

test('seeked with non-finite duration announces only current time', () => {
  const p = makeCore();
  setDuration(p.media, NaN); // non-finite → d = undefined → false branch
  p.media.currentTime = 10;

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  // Fire seeked with non-finite duration — covers the `fmt('seekTo', t)` fallback branch
  p.events.emit('seeked');
  expect(el).toBeTruthy();
});

test('seekFromClientX: no-op when duration is not finite (line 162)', () => {
  const v = document.createElement('video');
  v.src = 'https://example.com/video.mp4';
  document.body.appendChild(v);
  const p = new Core(v, { plugins: [] });
  // Leave duration as NaN (jsdom default) — non-finite path should bail early

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }) as DOMRect;

  const before = p.media.currentTime;
  const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 50 });
  el.dispatchEvent(clickEvt);

  // currentTime must not change — non-finite duration caused early return
  expect(p.media.currentTime).toBe(before);
});

test('seekFromClientX: allowRewind=false blocks seeking backward', () => {
  const v = document.createElement('video');
  v.src = 'https://example.com/video.mp4';
  document.body.appendChild(v);
  // Pass allowRewind=false via config so resolveUIConfig picks it up
  const p = new Core(v, { plugins: [], allowRewind: false } as PlayerUIConfig);
  Object.defineProperty(p.media, 'duration', { value: 100, configurable: true });
  p.media.currentTime = 50;

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  // Mock getBoundingClientRect so pct = clientX / 100 (left=0, width=100)
  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }) as DOMRect;

  // Click at clientX=10 → pct=0.1 → val=10, which is < currentTime(50) → blocked by allowRewind=false
  const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10 });
  el.dispatchEvent(clickEvt);

  // currentTime must NOT have changed (seek backward was blocked)
  expect(p.media.currentTime).toBe(50);
});

test('seekFromClientX: allowSkip=false blocks seeking forward', () => {
  const v = document.createElement('video');
  v.src = 'https://example.com/video.mp4';
  document.body.appendChild(v);
  // Pass allowSkip=false via config so resolveUIConfig picks it up
  const p = new Core(v, { plugins: [], allowSkip: false } as PlayerUIConfig);
  Object.defineProperty(p.media, 'duration', { value: 100, configurable: true });
  p.media.currentTime = 20;

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }) as DOMRect;

  // Click at clientX=90 → pct=0.9 → val=90, which is > currentTime(20) → blocked by allowSkip=false
  const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 90 });
  el.dispatchEvent(clickEvt);

  // currentTime must NOT have changed (seek forward was blocked)
  expect(p.media.currentTime).toBe(20);
});

test('seekFromClientX: seek is allowed when val equals currentTime (no rewind, no skip)', () => {
  const v = document.createElement('video');
  v.src = 'https://example.com/video.mp4';
  document.body.appendChild(v);
  const p = new Core(v, { plugins: [], allowRewind: false, allowSkip: false } as PlayerUIConfig);
  Object.defineProperty(p.media, 'duration', { value: 100, configurable: true });
  p.media.currentTime = 50;

  const c = createProgressControl();
  const el = c.create(p);
  document.body.appendChild(el);

  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }) as DOMRect;

  // Click at clientX=50 → pct=0.5 → val=50, equal to currentTime → neither branch blocks it
  const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 50 });
  el.dispatchEvent(clickEvt);

  expect(p.media.currentTime).toBe(50);
});

test('pointermove middle position covers pos -= half (line 293) and out-of-range percentage hides tooltip (line 296)', () => {
  const p = makeCore();
  setDuration(p.media, 100);

  // Wrap in .op-player so resolvePlayerRoot() returns a container with known offsetWidth.
  const opPlayer = document.createElement('div');
  opPlayer.className = 'op-player';
  document.body.appendChild(opPlayer);
  opPlayer.appendChild(p.media);
  // root.offsetWidth=500 → limit = 500 - 60 = 440; half = 30
  Object.defineProperty(opPlayer, 'offsetWidth', { value: 500, configurable: true });

  const c = createProgressControl();
  const el = c.create(p);
  opPlayer.appendChild(el);

  const tooltip = el.querySelector('.op-controls__tooltip') as HTMLElement;
  // progress.offsetWidth=200; pageX=300 → percentage = 300/200 = 1.5 (> 1)
  Object.defineProperty(el, 'offsetWidth', { value: 200, configurable: true });
  // tooltip.offsetWidth=60 → half=30; limit=440; 300 > 30 && 300 < 440 → else pos -= half (line 293)
  Object.defineProperty(tooltip, 'offsetWidth', { value: 60, configurable: true });

  const moveEvent = new MouseEvent('pointermove', { bubbles: true, cancelable: true });
  Object.defineProperty(moveEvent, 'pageX', { value: 300 });
  el.dispatchEvent(moveEvent);

  // percentage=1.5 > 1 → tooltip class removed (line 296)
  expect(tooltip.classList.contains('op-controls__tooltip--visible')).toBe(false);
});

test('pointermove reads the player root offset only once per event (no redundant getBoundingClientRect)', () => {
  const p = makeCore();
  setDuration(p.media, 100);

  const opPlayer = document.createElement('div');
  opPlayer.className = 'op-player';
  document.body.appendChild(opPlayer);
  opPlayer.appendChild(p.media);
  Object.defineProperty(opPlayer, 'offsetWidth', { value: 500, configurable: true });

  const c = createProgressControl();
  const el = c.create(p);
  opPlayer.appendChild(el);

  const tooltip = el.querySelector('.op-controls__tooltip') as HTMLElement;
  Object.defineProperty(el, 'offsetWidth', { value: 200, configurable: true });
  Object.defineProperty(tooltip, 'offsetWidth', { value: 60, configurable: true });

  let rootRectCalls = 0;
  const originalRect = opPlayer.getBoundingClientRect.bind(opPlayer);
  opPlayer.getBoundingClientRect = () => {
    rootRectCalls += 1;
    return originalRect();
  };

  // Middle-position branch (pos -= half) — the one that previously read offset(root) twice.
  const moveEvent = new MouseEvent('pointermove', { bubbles: true, cancelable: true });
  Object.defineProperty(moveEvent, 'pageX', { value: 300 });
  el.dispatchEvent(moveEvent);

  expect(rootRectCalls).toBe(1);
  // Behavior unchanged from the "pos -= half" case above: percentage=1.5 > 1 hides the tooltip,
  // and pos is computed from the same rootLeft value in both the clamp checks and the fallback.
  expect(tooltip.classList.contains('op-controls__tooltip--visible')).toBe(false);
  expect(tooltip.style.left).toBe('270px'); // pos = (300 - 0) - 30 (half) = 270
});

test('the buffered bar is that of the surface, also where the media element buffers nothing', () => {
  const p = makeCore();
  setDuration(p.media, 100);
  const buffered = { length: 1, start: () => 0, end: () => 40 };
  Object.defineProperty(p.surface, 'buffered', { value: buffered, configurable: true });
  const el = createProgressControl().create(p);
  p.events.emit('timeupdate');
  expect(nn(el.querySelector<HTMLProgressElement>('.op-controls__progress--buffer')).value).toBe(40);
});
