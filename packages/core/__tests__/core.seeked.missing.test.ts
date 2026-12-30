/** @jest-environment jsdom */

import { Core } from '../src';

function playing() {
  const media = document.createElement('video');
  const core = new Core(media, { plugins: [] });
  let at = 5;
  Object.defineProperty(media, 'currentTime', { get: () => at, set: () => undefined, configurable: true });
  Object.defineProperty(media, 'paused', { value: false, configurable: true });
  Object.defineProperty(media, 'seeking', { value: false, configurable: true });
  const seeked = jest.fn();
  core.on('seeked', seeked);
  core.events.emit('loadedmetadata');
  core.events.emit('playing');
  core.events.emit('seeking');
  const tick = (time: number) => {
    at = time;
    core.events.emit('timeupdate');
  };
  return { core, media, seeked, tick };
}

describe('a seek that the browser never reports as over (WebKit, on loop)', () => {
  test('is over once the clock moves on', () => {
    const { core, seeked, tick } = playing();
    tick(0);
    expect(core.state.current).toBe('seeking');
    tick(0.2);
    expect(seeked).toHaveBeenCalledTimes(1);
    expect(core.state.current).toBe('playing');
    tick(0.4);
    expect(seeked).toHaveBeenCalledTimes(1);
  });

  test('is not over while the browser still seeks', () => {
    const { core, media, seeked, tick } = playing();
    Object.defineProperty(media, 'seeking', { value: true, configurable: true });
    tick(0);
    tick(0.2);
    expect(seeked).not.toHaveBeenCalled();
    expect(core.state.current).toBe('seeking');
  });
});

test('a `loadstart` of the media that arrives after its source failed keeps the error', () => {
  const { core } = playing();
  core.events.emit('error', null);
  core.events.emit('loadstart');
  expect(core.state.current).toBe('error');
});
