/** @jest-environment jsdom */

import { Core, setPlaybackHold } from '@openplayerjs/core';
import createPlayControl from '../src/controls/play';
import { isActivePlaying, togglePlayback } from '../src/playback';

/** A player whose content waits for an ad, with a plugin that keeps what was asked last. */
function makeHeldCore() {
  const media = document.createElement('video');
  media.src = 'https://example.com/video.mp4';
  document.body.appendChild(media);
  const core = new Core(media, { plugins: [] });
  let playsNext: boolean | undefined = true;
  core.on('cmd:play', () => (playsNext = true));
  core.on('cmd:pause', () => (playsNext = false));
  const release = setPlaybackHold(core, () => playsNext);
  core.play = jest.fn(async () => core.events.emit('cmd:play')) as unknown as Core['play'];
  core.pause = jest.fn(() => core.events.emit('cmd:pause')) as unknown as Core['pause'];
  return { core, release };
}

const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

beforeEach(() => {
  document.body.innerHTML = '';
});

test('each toggle while an ad loads flips whether it plays once loaded', () => {
  const { core } = makeHeldCore();
  const seen = [1, 2, 3, 4].map(() => {
    togglePlayback(core);
    return isActivePlaying(core);
  });
  expect(seen).toEqual([false, true, false, true]);
});

test('the button shows what will happen, not that the content waits', async () => {
  const { core } = makeHeldCore();
  const button = createPlayControl().create(core);
  const showsPause = () => button.classList.contains('op-controls__playpause--pause');
  core.events.emit('play');
  core.events.emit('pause');
  expect(showsPause()).toBe(true);
  button.click();
  await settle();
  expect(showsPause()).toBe(false);
  button.click();
  await settle();
  expect(showsPause()).toBe(true);
});

test('a released hold leaves the state to the media', () => {
  const { core, release } = makeHeldCore();
  release();
  expect(isActivePlaying(core)).toBe(false);
});
