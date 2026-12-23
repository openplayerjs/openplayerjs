/** @jest-environment jsdom */

import { Core, getOverlayManager } from '@openplayerjs/core';
import { bindCenterOverlay } from '../src/events';

// Vendor-prefixed fullscreen properties (non-standard, browser-specific)
type VendorElement = HTMLElement & {
  webkitEnterFullscreen?: () => void;
  webkitRequestFullScreen?: () => void;
  mozRequestFullScreen?: () => void;
  msRequestFullscreen?: () => void;
};

function keydown(target: EventTarget, key: string, extra?: Partial<KeyboardEventInit>) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  target.dispatchEvent(e);
  return e;
}

describe('ui/events - bindCenterOverlay', () => {
  test('switches keyboard styling class on pointer vs keyboard events', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 10 });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player op-player__keyboard--inactive';
    document.body.appendChild(wrapper);

    bindCenterOverlay(player, wrapper);

    keydown(window, 'k');
    expect(wrapper.classList.contains('op-player__keyboard--inactive')).toBe(false);

    // JSDOM may not provide PointerEvent; fall back to MouseEvent.
    const PE = globalThis.PointerEvent ?? MouseEvent;
    wrapper.dispatchEvent(new PE('pointerdown', { bubbles: true }));
    expect(wrapper.classList.contains('op-player__keyboard--inactive')).toBe(true);
  });

  test('Space activates focused control button and prevents default', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 10 });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player op-player__keyboard--inactive';
    document.body.appendChild(wrapper);

    const btn = document.createElement('button');
    wrapper.appendChild(btn);
    btn.focus();
    const clickSpy = jest.spyOn(btn, 'click');

    bindCenterOverlay(player, wrapper);

    const e = keydown(wrapper, ' ');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  test('ArrowUp/ArrowDown updates active overlay media when it differs from player.media', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 10 });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    const overlayVideo = document.createElement('video');
    overlayVideo.volume = 0.2;

    // Activate an overlay so bindCenterOverlay can mirror volume/fullscreen actions to it.
    getOverlayManager(player).activate({
      id: 'test-overlay',
      priority: 10,
      mode: 'normal',
      duration: 10,
      value: 0,
      canSeek: true,
      fullscreenVideoEl: overlayVideo,
    });

    bindCenterOverlay(player, wrapper);

    player.volume = 0.5;
    keydown(wrapper, 'ArrowUp');
    expect(player.volume).toBeCloseTo(0.6, 5);
    expect(overlayVideo.volume).toBeCloseTo(0.6, 5);

    keydown(wrapper, 'ArrowDown');
    expect(player.volume).toBeCloseTo(0.5, 5);
    expect(overlayVideo.volume).toBeCloseTo(0.5, 5);
  });

  test('mute toggle preserves/restores last non-zero volume', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 10, startVolume: 0.7 });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    bindCenterOverlay(player, wrapper);

    keydown(wrapper, 'm');
    expect(player.muted).toBe(true);
    expect(player.volume).toBe(0);

    keydown(wrapper, 'm');
    expect(player.muted).toBe(false);
    expect(player.volume).toBeCloseTo(0.7, 5);
  });

  test('fullscreen key uses requestFullscreen when available', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 10 });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    bindCenterOverlay(player, wrapper);

    // Fullscreen is requested on keyTarget (wrapper), not e.target.
    const requestFs = jest.fn();
    (wrapper as unknown as { requestFullscreen: () => void }).requestFullscreen = requestFs;
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));

    expect(requestFs).toHaveBeenCalledTimes(1);
  });

  test('fullscreen key falls back to webkitEnterFullscreen when requestFullscreen is missing', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 10 });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    bindCenterOverlay(player, wrapper);

    // Remove standard requestFullscreen so the webkit fallback branch is taken.
    // Fullscreen is requested on keyTarget (wrapper), not e.target.
    Object.defineProperty(wrapper, 'requestFullscreen', { value: undefined, configurable: true });
    const webkitFn = jest.fn();
    (wrapper as VendorElement).webkitEnterFullscreen = webkitFn;

    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));

    expect(webkitFn).toHaveBeenCalledTimes(1);
  });

  test('End key does not seek when duration is Infinity (branch)', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: Infinity });
    player.currentTime = 12;

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    bindCenterOverlay(player, wrapper);

    keydown(wrapper, 'End');
    expect(player.currentTime).toBe(12);
  });

  test('ArrowLeft/j/J seek backward and ArrowRight/l/L seek forward with finite duration', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 100 });
    Object.defineProperty(player.media, 'duration', { value: 100, configurable: true });
    player.events.emit('durationchange');
    player.currentTime = 50;

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    bindCenterOverlay(player, wrapper);

    // ArrowLeft seeks back by step (5s default)
    keydown(wrapper, 'ArrowLeft');
    expect(player.currentTime).toBe(45);

    // ArrowRight seeks forward
    keydown(wrapper, 'ArrowRight');
    expect(player.currentTime).toBe(50);

    // j seeks back by twice the step
    keydown(wrapper, 'j');
    expect(player.currentTime).toBe(40);

    // l seeks forward by twice the step
    keydown(wrapper, 'l');
    expect(player.currentTime).toBe(50);

    // Same with Shift or Caps Lock
    keydown(wrapper, 'J');
    expect(player.currentTime).toBe(40);

    keydown(wrapper, 'L');
    expect(player.currentTime).toBe(50);

    // Clamps at 0
    player.currentTime = 2;
    keydown(wrapper, 'ArrowLeft');
    expect(player.currentTime).toBe(0);

    // Clamps at duration
    player.currentTime = 98;
    keydown(wrapper, 'ArrowRight');
    expect(player.currentTime).toBe(100);
  });

  test('ArrowLeft/ArrowRight do nothing when duration is Infinity (live branch)', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: Infinity });
    player.currentTime = 30;

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    bindCenterOverlay(player, wrapper);

    keydown(wrapper, 'ArrowLeft');
    expect(player.currentTime).toBe(30);

    keydown(wrapper, 'ArrowRight');
    expect(player.currentTime).toBe(30);
  });

  test('mute/unmute (m) syncs volume to overlay video when fullscreenVideoEl differs from surface', () => {
    document.body.innerHTML = '';
    const media = document.createElement('video');
    document.body.appendChild(media);
    const player = new Core(media, { duration: 10, startVolume: 0.6 });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    document.body.appendChild(wrapper);

    // Use a real video so volume/muted setters work without throwing
    const overlayVideo = document.createElement('video');
    overlayVideo.volume = 0.6;
    getOverlayManager(player).activate({
      id: 'ads-mute',
      priority: 100,
      mode: 'normal',
      duration: 10,
      value: 0,
      canSeek: false,
      fullscreenVideoEl: overlayVideo,
    });

    bindCenterOverlay(player, wrapper);

    // Mute — should sync volume=0 and muted=true to overlayVideo
    keydown(wrapper, 'm');
    expect(player.muted).toBe(true);
    expect(overlayVideo.muted).toBe(true);
    expect(overlayVideo.volume).toBe(0);

    // Unmute — should restore volume and sync
    keydown(wrapper, 'm');
    expect(player.muted).toBe(false);
    expect(overlayVideo.muted).toBe(false);
    expect(overlayVideo.volume).toBeGreaterThan(0);
  });
});
