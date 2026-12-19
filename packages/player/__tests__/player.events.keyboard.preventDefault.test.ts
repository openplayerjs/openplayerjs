/** @jest-environment jsdom */

import { Core } from '@openplayerjs/core';
import { bindCenterOverlay } from '../src/events';
import { createCenterOverlayDom } from '../src/overlay';

// Default actions (Space scrolling the page, Enter activating) and propagation are decided
// while the keydown event is being dispatched, so play/pause keys must cancel it
// synchronously — not after awaiting playback.
describe('ui/events play/pause keys cancel the keydown synchronously', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  function setup(playing: boolean) {
    const v = document.createElement('video');
    v.src = 'https://example.com/video.mp4';
    document.body.appendChild(v);
    Object.defineProperty(v, 'paused', { value: !playing, configurable: true });

    const p = new Core(v, { plugins: [] });
    // play() resolves only after a later macrotask, like a real media.play() would.
    p.play = jest.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 0))) as unknown as Core['play'];
    p.pause = jest.fn() as unknown as Core['pause'];

    const parent = document.createElement('div');
    const wrapper = document.createElement('div');
    wrapper.className = 'op-player';
    wrapper.tabIndex = 0;
    parent.appendChild(wrapper);
    document.body.appendChild(parent);

    const bindings = createCenterOverlayDom(p);
    wrapper.appendChild(bindings.button);
    wrapper.appendChild(bindings.loader);
    bindCenterOverlay(p, wrapper, bindings);
    wrapper.focus();

    const reachedParent = jest.fn();
    parent.addEventListener('keydown', reachedParent);
    return { p, wrapper, reachedParent };
  }

  test.each([' ', 'Spacebar', 'Enter', 'k', 'K'])(
    '%p while paused: default prevented and propagation stopped during dispatch, then plays',
    (key) => {
      const { p, wrapper, reachedParent } = setup(false);
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });

      wrapper.dispatchEvent(e);

      expect(e.defaultPrevented).toBe(true);
      expect(reachedParent).not.toHaveBeenCalled();
      expect(p.play).toHaveBeenCalledTimes(1);
    }
  );

  test('Space while playing: default prevented during dispatch, then pauses', () => {
    const { p, wrapper, reachedParent } = setup(true);
    const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });

    wrapper.dispatchEvent(e);

    expect(e.defaultPrevented).toBe(true);
    expect(reachedParent).not.toHaveBeenCalled();
    expect(p.pause).toHaveBeenCalledTimes(1);
    expect(p.play).not.toHaveBeenCalled();
  });
});
