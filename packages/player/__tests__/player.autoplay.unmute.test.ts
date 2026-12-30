/** @jest-environment jsdom */

import { Core } from '@openplayerjs/core';
import type { Control } from '../src/control';
import createPlayControl from '../src/controls/play';
import { createUI } from '../src/ui';

async function flushMicrotasks() {
  // queueMicrotask + async continuations can take a few turns in Jest/jsdom.
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

describe('UI autoplay unmute affordance', () => {
  test('a pause() right after the player is created calls autoplay off', async () => {
    const v = document.createElement('video');
    v.src = 'https://example.com/video.mp4';
    v.autoplay = true;
    v.play = jest.fn(async () => undefined);
    document.body.appendChild(v);
    const p = new Core(v, { plugins: [] });
    createUI(p, p.media, []);
    p.pause();
    await flushMicrotasks();
    p.events.emit('loadedmetadata');
    await flushMicrotasks();

    expect(v.play).not.toHaveBeenCalled();
    expect(p.muted).toBe(false);
    p.destroy();
    document.body.innerHTML = '';
  });

  test('renders unmute button when autoplay requires muted and custom UI is used', async () => {
    const v = document.createElement('video') as HTMLVideoElement & {
      play: jest.Mock<Promise<void>, []>;
      pause: jest.Mock<void, []>;
    };
    v.src = 'https://example.com/video.mp4';
    v.autoplay = true;
    v.preload = 'auto';
    v.volume = 0.8;
    v.muted = false;
    v.pause = jest.fn();

    // First play attempt rejects, second (muted) resolves.
    v.play = jest
      .fn()
      .mockRejectedValueOnce(new Error('blocked'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);

    // The check for autoplay with sound, on an element of its own, is refused as well.
    const probe = jest
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValue(new DOMException('blocked', 'NotAllowedError'));

    document.body.appendChild(v);
    const p = new Core(v, { plugins: [] });

    const controls = [createPlayControl()].filter(Boolean) as Control[];
    createUI(p, p.media, controls);

    // Simulate engine readiness so autoplay logic can run.
    p.events.emit('loadedmetadata');

    // allow queueMicrotask + awaits to run
    await flushMicrotasks();
    probe.mockRestore();

    const wrapper = document.querySelector('.op-player') as HTMLDivElement;
    expect(wrapper).toBeTruthy();

    const unmute = wrapper.querySelector('.op-player__unmute') as HTMLButtonElement;
    expect(unmute).toBeTruthy();

    // muted autoplay is applied
    expect(p.muted).toBe(true);
    expect(p.volume).toBe(0);

    // clicking unmute restores volume
    unmute.click();

    expect(p.muted).toBe(false);
    expect(p.volume).toBe(0.8);
    expect(wrapper.querySelector('.op-player__unmute')).toBeNull();
  });
});
