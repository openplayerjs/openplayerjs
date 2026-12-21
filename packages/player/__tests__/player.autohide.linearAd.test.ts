/** @jest-environment jsdom */

import { Core, getOverlayManager, type OverlayState } from '@openplayerjs/core';
import createPlayControl from '../src/controls/play';
import { createUI } from '../src/ui';

// During a linear ad the content sits paused under the ad video. The control bar must still
// auto-hide while the ad plays: kept on screen it covers the ad, which viewability measurement
// (OMID) counts as an obstruction.

function setup() {
  const content = document.createElement('video');
  content.src = 'https://example.com/content.mp4';
  document.body.appendChild(content);
  Object.defineProperty(content, 'paused', { value: true, configurable: true });
  const core = new Core(content, { plugins: [] });
  createUI(core, content, [createPlayControl()]);

  const adVideo = document.createElement('video');
  let adPaused = false;
  Object.defineProperty(adVideo, 'paused', { get: () => adPaused, configurable: true });
  const wrapper = document.querySelector('.op-player') as HTMLDivElement;
  const hidden = () => wrapper.classList.contains('op-controls--hidden');
  const showAd = () =>
    getOverlayManager(core).activate({
      id: 'ads',
      priority: 100,
      mode: 'normal',
      duration: 30,
      value: 0,
      canSeek: false,
      fullscreenVideoEl: adVideo,
    } as OverlayState);
  return { core, hidden, showAd, pauseAd: (p: boolean) => (adPaused = p) };
}

describe('controls over a linear ad', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  test('hide 3 s after the ad starts playing, although the content is paused', () => {
    const { core, hidden, showAd } = setup();
    showAd();

    core.events.emit('pause'); // the content pauses for the ad
    core.events.emit('playing'); // the ad plays
    expect(hidden()).toBe(false);
    jest.advanceTimersByTime(3000);

    expect(hidden()).toBe(true);
  });

  test('stay while the ad is paused', () => {
    const { core, hidden, showAd, pauseAd } = setup();
    showAd();
    pauseAd(true);

    core.events.emit('playing');
    jest.advanceTimersByTime(5000);

    expect(hidden()).toBe(false);
  });

  test('with no ad, a paused content still keeps them up', () => {
    const { core, hidden } = setup();

    core.events.emit('playing');
    jest.advanceTimersByTime(5000);

    expect(hidden()).toBe(false);
  });
});
