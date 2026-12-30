/** @jest-environment jsdom */

import { Core } from '../src/core';
import { readMediaSources } from '../src/core/utils';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const video = (markup = '<source src="https://example.com/a.mp4" type="video/mp4">') => {
  document.body.innerHTML = `<video>${markup}</video>`;
  return document.querySelector('video')!;
};
const setStream = (media: HTMLVideoElement, stream: unknown = {}) =>
  Object.defineProperty(media, 'srcObject', { value: stream, configurable: true, writable: true });

describe('<source media>', () => {
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  const media = () =>
    video(`<source src="https://example.com/narrow.mp4" media="(max-width: 1px)">
      <source src="https://example.com/wide.mp4">`);
  const names = () => readMediaSources(media()).map(({ src }) => src.split('/').pop());
  const answer = (matches: boolean) => {
    window.matchMedia = jest.fn(() => ({ matches })) as unknown as typeof window.matchMedia;
  };

  test('a source whose query does not match is passed over', () => {
    answer(false);
    expect(names()).toEqual(['wide.mp4']);
    expect(window.matchMedia).toHaveBeenCalledTimes(1);
  });

  test('one that matches, or cannot be asked about, stays', () => {
    expect(names()).toEqual(['narrow.mp4', 'wide.mp4']);
    answer(true);
    expect(names()).toEqual(['narrow.mp4', 'wide.mp4']);
  });
});

describe('Values the media does not take', () => {
  test('a position, volume or speed that is not a number is ignored', () => {
    const core = new Core(video(), { plugins: [] });
    core.currentTime = 2;
    core.volume = 0.5;
    core.playbackRate = 1.5;
    const commands = jest.fn();
    core.on('cmd:seek', commands);
    core.on('cmd:setVolume', commands);
    core.on('cmd:setRate', commands);
    core.currentTime = NaN;
    core.currentTime = Infinity;
    core.volume = NaN;
    core.playbackRate = NaN;
    expect([core.currentTime, core.volume, core.playbackRate]).toEqual([2, 0.5, 1.5]);
    expect(commands).not.toHaveBeenCalled();
  });

  test('a speed the browser refuses leaves the speed as it is', async () => {
    const media = video();
    let rate = 1;
    Object.defineProperty(media, 'playbackRate', {
      configurable: true,
      get: () => rate,
      set: (v: number) => {
        if (v > 16) throw new DOMException('out of range', 'NotSupportedError');
        rate = v;
      },
    });
    const core = new Core(media, { plugins: [] });
    await flush();
    core.playbackRate = 1000;
    expect(core.playbackRate).toBe(1);
    core.playbackRate = 2;
    expect(core.playbackRate).toBe(2);
  });
});

describe('A stream in srcObject', () => {
  test('plays with the native engine, and wins over the markup', async () => {
    const media = video();
    const { srcObject } = setStream(media);
    const core = new Core(media, { plugins: [] });
    await flush();
    expect(media.getAttribute('src')).toBeNull();
    expect(media.querySelector('source')).not.toBeNull();
    const play = jest.spyOn(media, 'play').mockResolvedValue(undefined);
    const playing = core.play();
    media.dispatchEvent(new Event('loadedmetadata'));
    await playing;
    expect(play).toHaveBeenCalledTimes(1);
    expect(media.srcObject).toBe(srcObject);
  });

  test('is found when it is set after the player was created', async () => {
    const media = video('');
    const core = new Core(media, { plugins: [] });
    await flush();
    expect(core.state.current).toBe('idle');
    setStream(media);
    const playing = core.play();
    media.dispatchEvent(new Event('loadedmetadata'));
    await expect(playing).resolves.toBeUndefined();
  });

  test('gives way to a `src` set on the player', async () => {
    const media = video('');
    setStream(media);
    const core = new Core(media, { plugins: [] });
    await flush();
    core.src = 'https://example.com/b.mp4';
    await flush();
    expect(media.srcObject).toBeNull();
    expect(media.getAttribute('src')).toBe('https://example.com/b.mp4');
  });
});
