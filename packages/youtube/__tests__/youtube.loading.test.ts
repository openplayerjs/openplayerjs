/** @jest-environment jsdom */

import type * as CoreLib from '@openplayerjs/core';

type PlayerOptions = {
  videoId: string;
  events: { onReady(): void; onStateChange(e: { data: number }): void };
};

const PLAYING = 1;
const ID = 'dQw4w9WgXcQ';
const win = window as unknown as { YT?: { Player: jest.Mock }; onYouTubeIframeAPIReady?: () => void };

let core: CoreLib.Core;
let lib: typeof CoreLib;
let players: { options: PlayerOptions; tracks: { languageCode: string }[] }[];

/** A `YT.Player` that puts its iframe in the page, as the real one does. */
const fakePlayer = () =>
  jest.fn().mockImplementation((el: HTMLElement, options: PlayerOptions) => {
    const iframe = document.createElement('iframe');
    el.replaceWith(iframe);
    const player = { options, tracks: [] as { languageCode: string }[] };
    players.push(player);
    const noop = ['playVideo', 'pauseVideo', 'seekTo', 'setVolume', 'mute', 'unMute', 'setPlaybackRate', 'setOption'];
    return {
      ...Object.fromEntries(noop.map((name) => [name, jest.fn()])),
      getVolume: () => 100,
      isMuted: () => false,
      getPlaybackRate: () => 1,
      getCurrentTime: () => 0,
      getDuration: () => 300,
      getOption: (_module: string, option: string) => (option === 'tracklist' ? player.tracks : undefined),
      getIframe: () => iframe,
      destroy: () => iframe.remove(),
    };
  });

const script = () => document.querySelector('script[src*="youtube.com/iframe_api"]');
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(async () => {
  // The API is loaded once per module instance.
  jest.resetModules();
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
  document.head.innerHTML = '';
  document.body.innerHTML = '<div><video></video></div>';
  delete win.YT;
  delete win.onYouTubeIframeAPIReady;
  players = [];
  lib = await import('@openplayerjs/core');
  const { YouTubeMediaEngine } = await import('../src/youtube');
  core = new lib.Core(document.querySelector('video')!, { plugins: [new YouTubeMediaEngine()] });
});

afterEach(() => {
  core.destroy();
  jest.useRealTimers();
});

describe('YouTube – loading', () => {
  test('plays /live/ URLs', async () => {
    win.YT = { Player: fakePlayer() };
    core.src = `https://www.youtube.com/live/${ID}?feature=share`;
    await flush();
    expect(players[0].options.videoId).toBe(ID);
  });

  test('a URL without a video is left to the browser, whose failure is reported as an error', async () => {
    const onError = jest.fn();
    core.on('error', onError);
    core.src = 'https://www.youtube.com/feed/library';
    await flush();
    expect(script()).toBeNull();
    core.media.dispatchEvent(new Event('error'));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(core.state.current).toBe('error');
  });

  test('a URL without a video that is declared as YouTube is reported as an error', async () => {
    core.destroy();
    document.body.innerHTML =
      '<div><video><source src="https://www.youtube.com/feed/library" type="video/youtube"></video></div>';
    const { YouTubeMediaEngine } = await import('../src/youtube');
    core = new lib.Core(document.querySelector('video')!, { plugins: [new YouTubeMediaEngine()] });
    const onError = jest.fn();
    core.on('error', onError);
    core.load();
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(core.state.current).toBe('error');
  });

  test('an API that fails to load is reported as an error, and loaded again for the next source', async () => {
    const onError = jest.fn();
    core.on('error', onError);
    core.src = ID;
    await flush();
    const failed = script();
    failed!.dispatchEvent(new Event('error'));
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(core.state.current).toBe('error');
    await expect(core.whenReady()).rejects.toThrow('could not be loaded');

    core.src = ID;
    await flush();
    expect(script()).not.toBeNull();
    expect(script()).not.toBe(failed);
    win.YT = { Player: fakePlayer() };
    win.onYouTubeIframeAPIReady!();
    await flush();
    players[0].options.events.onReady();
    expect(core.state.current).toBe('ready');
  });

  test('leaving YouTube before its API has loaded leaves nothing behind', async () => {
    const listeners = core.events.listenerCount('ui:controls:show');
    core.src = ID;
    await flush();
    core.src = 'https://example.com/video.mp4';
    await flush();

    win.YT = { Player: fakePlayer() };
    win.onYouTubeIframeAPIReady!();
    await flush();
    expect(win.YT.Player).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
    expect(core.events.listenerCount('ui:controls:show')).toBe(listeners);
  });

  test('an API that fails after leaving YouTube is not an error of the new source', async () => {
    const onError = jest.fn();
    core.on('error', onError);
    core.src = ID;
    await flush();
    core.src = 'https://example.com/video.mp4';
    await flush();
    script()!.dispatchEvent(new Event('error'));
    await flush();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('YouTube – caption tracks', () => {
  const setup = async () => {
    win.YT = { Player: fakePlayer() };
    core.src = ID;
    await flush();
    players[0].options.events.onReady();
    await flush();
    const notify = jest.fn();
    const off = lib.getCaptionTrackProvider(core)!.subscribe!(notify);
    // The viewer takes longer to press play than the first search lasts.
    jest.advanceTimersByTime(60_000);
    const play = () => players[0].options.events.onStateChange({ data: PLAYING });
    return { notify, off, play };
  };

  test('are found however late playback starts, once', async () => {
    const { notify, play } = await setup();
    expect(notify).not.toHaveBeenCalled();
    play();
    jest.advanceTimersByTime(1_000);
    players[0].tracks = [{ languageCode: 'en' }];
    jest.advanceTimersByTime(1_000);
    expect(notify).toHaveBeenCalledTimes(1);
    play();
    jest.advanceTimersByTime(10_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  test('are not looked for after unsubscribing', async () => {
    const { notify, off, play } = await setup();
    players[0].tracks = [{ languageCode: 'en' }];
    off();
    play();
    jest.advanceTimersByTime(10_000);
    expect(notify).not.toHaveBeenCalled();
  });
});
