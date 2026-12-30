/** @jest-environment jsdom */

import { getCaptionTrackProvider, type Core } from '@openplayerjs/core';
import type { YouTubeMediaEngine as Engine } from '../src/youtube';

type Opts = {
  videoId: string;
  playerVars: {
    origin?: string;
    list?: string;
    listType?: string;
    playlist?: string;
    start?: number;
    end?: number;
    hl?: string;
    cc_lang_pref?: string;
  };
  events: {
    onReady: () => void;
    onError: (e: { data: number }) => void;
    onStateChange: (e: { data: number }) => void;
    onAutoplayBlocked: () => void;
  };
};
type Track = { languageCode: string; displayName: string; vss_id?: string };

const win = window as unknown as { YT?: { Player?: unknown; loading?: number }; onYouTubeIframeAPIReady?: () => void };
const PREFERENCE_KEY = 'op:yt:caption:track';
const A = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
const B = 'https://www.youtube.com/watch?v=bbbbbbbbbbb';

/** Like the real player: the playback methods exist only once ready, and destroy() puts the replaced element back. */
class FakePlayer {
  static all: FakePlayer[] = [];
  static rejectIds = false;
  tracks: Track[] = [];
  live = false;
  loaded = 0;
  /** Its playlist, and where it is there. */
  list: string[] | null = null;
  index = -1;
  readonly playVideoAt = jest.fn();
  readonly nextVideo = jest.fn();
  readonly previousVideo = jest.fn();
  readonly setShuffle = jest.fn();
  rates = [0.25, 0.5, 1, 2];
  track: (Track & { kind: string }) | undefined;
  readonly iframe = document.createElement('iframe');
  readonly setOption = jest.fn();
  readonly pauseVideo?: jest.Mock;

  constructor(
    private readonly el: HTMLElement,
    readonly opts: Opts
  ) {
    if (FakePlayer.rejectIds) throw new Error('Invalid video id');
    this.iframe.dataset.video = opts.videoId;
    el.replaceWith(this.iframe);
    FakePlayer.all.push(this);
  }

  getIframe() {
    return this.iframe;
  }

  destroy() {
    this.iframe.replaceWith(this.el);
  }

  ready() {
    Object.assign(this, {
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      seekTo: jest.fn(),
      setVolume: jest.fn(),
      getVolume: () => 100,
      mute: jest.fn(),
      unMute: jest.fn(),
      isMuted: () => false,
      setPlaybackRate: jest.fn(),
      getPlaybackRate: () => 1,
      getAvailablePlaybackRates: () => this.rates,
      getVideoLoadedFraction: () => this.loaded,
      getCurrentTime: () => 0,
      getDuration: () => 300,
      getPlaylist: () => this.list,
      getPlaylistIndex: () => this.index,
      getVideoData: () => ({ isLive: this.live }),
      getOption: (_module: string, option: string) => (option === 'tracklist' ? this.tracks : this.track),
    });
    this.opts.events.onReady();
  }

  playing() {
    this.opts.events.onStateChange({ data: 1 });
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const apiScripts = () => document.querySelectorAll<HTMLScriptElement>('script[src*="youtube.com/iframe_api"]');
const apiLoaded = async () => {
  win.YT = { Player: FakePlayer };
  win.onYouTubeIframeAPIReady?.();
  await flush();
};
const iframes = () => [...document.querySelectorAll<HTMLIFrameElement>('iframe')].map((f) => f.dataset.video);

describe('YouTubeMediaEngine lifecycle', () => {
  let YouTubeMediaEngine: typeof Engine;
  // The engine's own copy of core, with which it shares module state.
  let IsolatedCore: typeof Core;
  let container: HTMLElement;
  let core: Core | undefined;

  const makeCore = (config: ConstructorParameters<typeof Core>[1] = {}) => {
    core = new IsolatedCore(container.querySelector('video')!, { plugins: [new YouTubeMediaEngine()], ...config });
    return core;
  };
  const load = async (src: string) => {
    const c = makeCore();
    c.src = src;
    await flush();
    return c;
  };

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    document.head.innerHTML = '';
    document.body.innerHTML = '<div class="op-player op-player__video"><div id="box"><video></video></div></div>';
    container = document.getElementById('box')!;
    localStorage.clear();
    FakePlayer.all = [];
    FakePlayer.rejectIds = false;
    delete win.YT;
    delete win.onYouTubeIframeAPIReady;
    // The API promise is module state.
    await jest.isolateModulesAsync(async () => {
      ({ YouTubeMediaEngine } = await import('../src/youtube'));
      ({ Core: IsolatedCore } = await import('@openplayerjs/core'));
    });
  });

  afterEach(() => {
    core?.destroy();
    core = undefined;
    jest.useRealTimers();
  });

  test('mounts only the last source when it changes while the API loads', async () => {
    const c = await load(A);
    c.src = B;
    await flush();
    await apiLoaded();

    expect(iframes()).toEqual(['bbbbbbbbbbb']);
    expect(c.events.listenerCount('ui:controls:show')).toBe(1);
  });

  test.each([
    ['https://youtu.be/aaaaaaaaaaa?t=90', 90],
    ['https://youtu.be/aaaaaaaaaaa?si=x&t=90s', 90],
    ['https://www.youtube.com/watch?v=aaaaaaaaaaa&t=1h2m3s', 3723],
    ['https://www.youtube.com/watch?v=aaaaaaaaaaa&t=2m', 120],
    ['https://www.youtube.com/embed/aaaaaaaaaaa?start=30', 30],
    ['https://youtu.be/aaaaaaaaaaa?t=0', undefined],
    ['https://youtu.be/aaaaaaaaaaa?t=soon', undefined],
    [A, undefined],
    ['aaaaaaaaaaa', undefined],
  ])('%s starts at %s', async (src, start) => {
    await load(src);
    await apiLoaded();
    expect(FakePlayer.all[0].opts.playerVars.start).toBe(start);
  });

  test.each([
    ['https://www.youtube.com/embed/aaaaaaaaaaa?start=30&end=32', 32],
    ['https://www.youtube.com/embed/aaaaaaaaaaa?start=30&end=20', undefined],
    ['https://youtu.be/aaaaaaaaaaa?t=30', undefined],
  ])('%s ends at %s', async (src, end) => {
    win.YT = { Player: FakePlayer };
    await load(src);
    expect(FakePlayer.all[0].opts.playerVars.end).toBe(end);
  });

  test.each([
    ['https://www.youtube.com/embed/aaaaaaaaaaa?hl=es&cc_lang_pref=fr', 'es', 'fr'],
    ['https://www.youtube.com/embed/aaaaaaaaaaa', undefined, undefined],
    ['aaaaaaaaaaa', undefined, undefined],
  ])('%s asks for interface language %s and captions in %s', async (src, hl, captions) => {
    win.YT = { Player: FakePlayer };
    await load(src);
    const { playerVars } = FakePlayer.all[0].opts;
    expect([playerVars.hl, playerVars.cc_lang_pref]).toEqual([hl, captions]);
  });

  test('the end of the link ends the video, though it is long before its duration', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load('https://www.youtube.com/embed/aaaaaaaaaaa?end=32');
    const player = FakePlayer.all[0] as FakePlayer & { getCurrentTime: unknown };
    player.ready();
    player.playing();
    player.getCurrentTime = () => 10;
    player.opts.events.onStateChange({ data: 0 });
    expect(c.state.current).toBe('playing');
    player.getCurrentTime = () => 32;
    player.opts.events.onStateChange({ data: 0 });
    expect(c.state.current).toBe('ended');
    expect(player.pauseVideo).toHaveBeenCalled();
  });

  describe('play()', () => {
    const played = async () => {
      win.YT = { Player: FakePlayer };
      const c = await load(A);
      const player = FakePlayer.all[0];
      player.ready();
      const outcome = jest.fn();
      const play = () =>
        void c.play().then(
          () => outcome('resolved'),
          (e: Error) => outcome(e.name)
        );
      play();
      await flush();
      expect(outcome).not.toHaveBeenCalled();
      return { c, player, outcome, play, state: (data: number) => player.opts.events.onStateChange({ data }) };
    };

    test('is resolved once the video plays, and at once when it plays already', async () => {
      const { player, outcome, play, state } = await played();
      state(3);
      await flush();
      expect(outcome).not.toHaveBeenCalled();
      player.playing();
      await flush();
      expect(outcome.mock.calls).toEqual([['resolved']]);
      play();
      await flush();
      expect(outcome).toHaveBeenCalledTimes(2);
    });

    test('is rejected when the browser blocks it', async () => {
      const { player, outcome } = await played();
      player.opts.events.onAutoplayBlocked();
      await flush();
      expect(outcome.mock.calls).toEqual([['NotAllowedError']]);
    });

    test.each(['pause', 'error', 'destroy'])('does not wait forever after a %s', async (what) => {
      const { c, player, outcome } = await played();
      if (what === 'pause') c.pause();
      else if (what === 'error') player.opts.events.onError({ data: 150 });
      else c.destroy();
      await flush();
      expect(outcome).toHaveBeenCalledTimes(1);
    });
  });

  test('play() after the end is no pause, though YouTube says it paused before it plays', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    const player = FakePlayer.all[0] as FakePlayer & { getCurrentTime: unknown };
    const state = (data: number) => player.opts.events.onStateChange({ data });
    player.ready();
    player.playing();
    player.getCurrentTime = () => 300;
    state(0);
    const onPause = jest.fn();
    const onPlayed = jest.fn();
    c.on('pause', onPause);
    void c.play().then(onPlayed);
    state(2);
    state(3);
    await flush();
    expect([onPause, onPlayed].map((f) => f.mock.calls.length)).toEqual([0, 0]);
    state(1);
    await flush();
    expect([onPause, onPlayed].map((f) => f.mock.calls.length)).toEqual([0, 1]);
    // From here on a pause is one again.
    state(2);
    expect(onPause).toHaveBeenCalledTimes(1);
  });

  test('`loop` on the media element starts the video over', async () => {
    const c = await load(A);
    await apiLoaded();
    const [player] = FakePlayer.all;
    player.ready();
    player.playing();
    c.media.loop = true;
    const ended = jest.fn();
    c.on('ended', ended);
    Object.assign(player, { getCurrentTime: () => 300 });
    player.opts.events.onStateChange({ data: 0 });
    expect(ended).not.toHaveBeenCalled();
    expect((player as unknown as { seekTo: jest.Mock }).seekTo).toHaveBeenLastCalledWith(0, true);
  });

  test('mounts nothing when destroyed while the API loads', async () => {
    const c = await load(A);
    c.destroy();
    await apiLoaded();

    expect(FakePlayer.all).toHaveLength(0);
  });

  test('leaves nothing in the container after the source changes', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    FakePlayer.all[0].ready();
    const before = container.childElementCount;

    c.src = B;
    await flush();

    expect(container.childElementCount).toBe(before);
  });

  test.each([
    ['the first', () => apiScripts()[0]],
    [
      'the second',
      () => {
        // What iframe_api does when it runs.
        win.YT = { loading: 1 };
        const script = document.createElement('script');
        script.id = 'www-widgetapi-script';
        document.head.prepend(script);
        return script;
      },
    ],
  ])('reports %s API script failing to load, and requests it again for the next source', async (_name, failing) => {
    const c = await load(A);
    const onError = jest.fn();
    c.on('error', onError);

    failing().dispatchEvent(new Event('error'));
    await flush();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(c.state.current).toBe('error');
    expect(document.querySelectorAll('script')).toHaveLength(0);
    expect(win.YT?.loading).toBeFalsy();

    c.src = B;
    await flush();
    expect(apiScripts()).toHaveLength(1);
    await apiLoaded();
    expect(iframes()).toEqual(['bbbbbbbbbbb']);
  });

  test.each([
    ['the API cannot be loaded', `<source src="${A}">`, true],
    ['the source has no video id', '<source src="https://example.com/nope" type="video/youtube">', false],
  ])('falls back to the next source when %s', async (_name, first, failScript) => {
    container.querySelector('video')!.innerHTML = `${first}<source src="https://example.com/x.mp4" type="video/mp4">`;
    const c = makeCore({ sourceFallback: true });
    const onFallback = jest.fn();
    c.on('source:fallback', onFallback);
    await flush();
    if (failScript) apiScripts()[0].dispatchEvent(new Event('error'));
    await flush();

    expect(onFallback).toHaveBeenCalledWith(expect.objectContaining({ next: 'https://example.com/x.mp4' }));
  });

  test('gives up on an API that never answers, and requests it again for the next source', async () => {
    // Also what is left when a script of the page failed before the player existed.
    const stale = document.createElement('script');
    stale.src = 'https://www.youtube.com/iframe_api';
    document.head.append(stale);
    win.YT = { loading: 1 };
    const c = await load(A);

    jest.advanceTimersByTime(14_999);
    await flush();
    expect(c.state.current).toBe('loading');
    jest.advanceTimersByTime(1);
    await flush();
    expect(c.state.current).toBe('error');

    c.src = B;
    await flush();
    expect(apiScripts()).toHaveLength(1);
    expect(apiScripts()[0]).not.toBe(stale);
    expect(win.YT?.loading).toBeFalsy();
    await apiLoaded();
    expect(iframes()).toEqual(['bbbbbbbbbbb']);
  });

  test('uses an API that arrives after it was given up on', async () => {
    const c = await load(A);
    jest.advanceTimersByTime(15_000);
    await flush();
    await apiLoaded();
    expect(iframes()).toEqual([]);

    c.src = B;
    await flush();
    expect(iframes()).toEqual(['bbbbbbbbbbb']);
  });

  test('does not time out once the API has loaded', async () => {
    const c = await load(A);
    await apiLoaded();
    FakePlayer.all[0].ready();
    jest.advanceTimersByTime(60_000);
    await flush();

    expect(c.state.current).toBe('ready');
  });

  test('reports a video whose iframe never becomes ready, and recovers if it is only late', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    const onError = jest.fn();
    c.on('error', onError);

    jest.advanceTimersByTime(14_999);
    expect(onError).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(c.state.current).toBe('error');

    FakePlayer.all[0].ready();
    expect(c.state.current).toBe('ready');
  });

  test.each([
    ['the API', false],
    ['the iframe', true],
  ])('play() loads the video again after %s failed to load', async (_name, apiReady) => {
    if (apiReady) win.YT = { Player: FakePlayer };
    const c = await load(A);
    const children = container.childElementCount;
    jest.advanceTimersByTime(15_000);
    await flush();
    expect(c.state.current).toBe('error');

    const playing = c.play();
    expect(c.state.current).toBe('waiting');
    if (!apiReady) await apiLoaded();
    await flush();
    const player = FakePlayer.all.at(-1)!;
    player.ready();

    expect(iframes()).toEqual(['aaaaaaaaaaa']);
    expect(container.childElementCount).toBe(apiReady ? children : children + 1);
    expect((player as unknown as { playVideo: jest.Mock }).playVideo).toHaveBeenCalledTimes(1);
    player.playing();
    await expect(playing).resolves.toBeUndefined();
  });

  test('reports the error again when loading fails once more, and does not retry by itself', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    const onError = jest.fn();
    c.on('error', onError);
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(FakePlayer.all).toHaveLength(1);

    void c.play();
    await flush();
    jest.advanceTimersByTime(15_000);

    expect(onError).toHaveBeenCalledTimes(2);
    expect(c.state.current).toBe('error');
  });

  test('gives the page its own inline styles back', async () => {
    const video = container.querySelector('video')!;
    video.style.display = 'block';
    container.style.aspectRatio = '4 / 3';
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    c.src = 'https://example.com/x.mp4';

    expect(video.style.display).toBe('block');
    expect(container.style.aspectRatio).toBe('4 / 3');
    expect(container.style.position).toBe('');
  });

  test('knows a live stream by the time it plays, and forgets it with the source', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    const seen: boolean[] = [];
    c.on('playing', () => seen.push(c.isLive));
    FakePlayer.all[0].ready();
    FakePlayer.all[0].live = true;
    FakePlayer.all[0].playing();
    c.src = B;
    await flush();
    FakePlayer.all[1].ready();
    expect(c.isLive).toBe(false);
    FakePlayer.all[1].playing();

    expect(seen).toEqual([true, false]);
  });

  test('falls back to the next source when the iframe never becomes ready', async () => {
    win.YT = { Player: FakePlayer };
    container.querySelector('video')!.innerHTML = `<source src="${A}"><source src="${B}">`;
    const c = makeCore({ sourceFallback: true });
    await flush();
    jest.advanceTimersByTime(15_000);
    await flush();

    expect(iframes()).toEqual(['bbbbbbbbbbb']);
    FakePlayer.all[1].ready();
    expect(c.state.current).toBe('ready');
  });

  test('does not report an iframe that was removed before it became ready', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    const onError = jest.fn();
    c.on('error', onError);
    c.src = B;
    await flush();
    FakePlayer.all[1].ready();
    jest.advanceTimersByTime(60_000);

    expect(onError).not.toHaveBeenCalled();
  });

  test('ignores other scripts failing while the API loads', async () => {
    const c = await load(A);
    const other = document.createElement('script');
    document.head.append(other);
    other.dispatchEvent(new Event('error'));
    await flush();

    expect(c.state.current).toBe('loading');
    await apiLoaded();
    expect(iframes()).toEqual(['aaaaaaaaaaa']);
  });

  test.each(['live', 'v'])('parses /%s/ URLs', async (path) => {
    win.YT = { Player: FakePlayer };
    await load(`https://www.youtube.com/${path}/aaaaaaaaaaa`);

    expect(FakePlayer.all[0].opts.videoId).toBe('aaaaaaaaaaa');
  });

  test('loads the video when the page replaces the API callback', async () => {
    const c = await load(A);
    const onError = jest.fn();
    c.on('error', onError);
    const theirs = jest.fn();
    win.onYouTubeIframeAPIReady = theirs;
    await apiLoaded();
    jest.advanceTimersByTime(1_000);
    await flush();

    expect(theirs).toHaveBeenCalledTimes(1);
    expect(iframes()).toEqual(['aaaaaaaaaaa']);
    FakePlayer.all[0].ready();
    jest.advanceTimersByTime(60_000);
    expect(onError).not.toHaveBeenCalled();
  });

  test('loads the video when the API callback of the page throws', async () => {
    win.onYouTubeIframeAPIReady = () => {
      throw new Error('page bug');
    };
    await load(A);
    win.YT = { Player: FakePlayer };
    expect(() => win.onYouTubeIframeAPIReady!()).toThrow('page bug');
    await flush();

    expect(iframes()).toEqual(['aaaaaaaaaaa']);
  });

  test('stops looking for the API once it has loaded or failed', async () => {
    await load(A);
    const waiting = jest.getTimerCount();
    apiScripts()[0].dispatchEvent(new Event('error'));
    await flush();
    expect(waiting).toBeGreaterThan(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('reports a player that cannot be created once, and again when play() retries', async () => {
    win.YT = { Player: FakePlayer };
    FakePlayer.rejectIds = true;
    const children = container.childElementCount;
    const c = makeCore();
    const onError = jest.fn();
    c.on('error', onError);
    c.src = A;
    await flush();
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(onError.mock.calls).toEqual([[new Error('Invalid video id')]]);
    expect(c.state.current).toBe('error');
    expect(container.childElementCount).toBe(children);

    void c.play().catch(() => undefined);
    await flush();
    expect(onError).toHaveBeenCalledTimes(2);
    expect(c.state.current).toBe('error');

    FakePlayer.rejectIds = false;
    void c.play().catch(() => undefined);
    await flush();
    FakePlayer.all[0].ready();
    expect(c.state.current).toBe('ready');
  });

  test('tells YouTube the origin of the page', async () => {
    win.YT = { Player: FakePlayer };
    await load(A);
    expect(FakePlayer.all[0].opts.playerVars.origin).toBe(window.location.origin);
  });

  test.each([
    'https://www.youtube.com/embed/videoseries?list=PLabc',
    'https://www.youtube.com/embed/live_stream?channel=UCabc',
    'https://www.youtube.com/watch?v=short',
    'https://youtu.be/playlist',
    'live_stream',
  ])('refuses %s, which names no video', (src) => {
    expect(new YouTubeMediaEngine().canPlay({ src })).toBe(false);
  });

  test('what has loaded, and the speeds there are, come from YouTube', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    expect([c.surface.buffered, c.surface.playbackRates]).toEqual([null, []]);
    FakePlayer.all[0].ready();
    expect(c.surface.buffered).toBeNull();
    FakePlayer.all[0].loaded = 0.5;
    const buffered = c.surface.buffered!;
    expect([buffered.length, buffered.start(0), buffered.end(0)]).toEqual([1, 0, 150]);
    expect(c.surface.playbackRates).toEqual([0.25, 0.5, 1, 2]);
  });

  describe('playlists', () => {
    const LIST = 'https://www.youtube.com/playlist?list=PLabc';
    const state = (data: number) => FakePlayer.all[0].opts.events.onStateChange({ data });
    const at = (index: number) => {
      FakePlayer.all[0].index = index;
      state(1);
    };
    const open = async (src: string, playlist = true) => {
      win.YT = { Player: FakePlayer };
      const engine = new YouTubeMediaEngine({ playlist });
      const c = makeCore({ plugins: [engine] });
      const seen: string[] = [];
      for (const name of ['play', 'pause', 'ended'] as const) c.on(name, () => seen.push(name));
      c.src = src;
      await flush();
      return { c, engine, seen, player: FakePlayer.all[0] };
    };
    const playing = async (src = LIST) => {
      const t = await open(src);
      Object.assign(t.player, { list: ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'], index: 0 });
      t.player.ready();
      void t.c.play();
      state(1);
      t.seen.length = 0;
      return t;
    };

    test.each([
      [LIST, undefined, { listType: 'playlist', list: 'PLabc' }],
      ['https://www.youtube.com/embed/videoseries?list=PLabc', undefined, { listType: 'playlist', list: 'PLabc' }],
      [`${A}&list=PLabc`, 'aaaaaaaaaaa', { listType: 'playlist', list: 'PLabc' }],
      [
        'https://www.youtube.com/embed/aaaaaaaaaaa?playlist=bbbbbbbbbbb,nope,ccccccccccc',
        'aaaaaaaaaaa',
        { playlist: 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc' },
      ],
    ])('%s is one with the option', async (src, videoId, playerVars) => {
      expect(new YouTubeMediaEngine({ playlist: true }).canPlay({ src })).toBe(true);
      const { player } = await open(src);
      expect(player.opts.videoId).toBe(videoId);
      expect(player.opts.playerVars).toMatchObject(playerVars);
    });

    test('without the option only the video of the link plays', async () => {
      expect(new YouTubeMediaEngine().canPlay({ src: LIST })).toBe(false);
      const { player, engine } = await open(`${A}&list=PLabc`, false);
      expect(player.opts.playerVars).not.toHaveProperty('list');
      player.ready();
      expect(engine.getPlaylist()).toEqual([]);
      engine.nextVideo();
      expect(player.playVideoAt).not.toHaveBeenCalled();
    });

    test('next, previous and any other video, without a pause nobody asked for', async () => {
      const { engine, player, seen } = await playing();
      expect(engine.getPlaylist()).toHaveLength(3);
      engine.nextVideo();
      expect(player.playVideoAt).toHaveBeenLastCalledWith(1);
      state(2);
      at(1);
      expect(engine.getPlaylistIndex()).toBe(1);
      engine.playVideoAt(2);
      at(2);
      engine.previousVideo();
      expect(player.playVideoAt).toHaveBeenLastCalledWith(1);
      expect(seen).toEqual([]);
    });

    test('there is nothing before the first and after the last, unless it loops', async () => {
      const { c, engine, player } = await playing();
      engine.previousVideo();
      engine.playVideoAt(7);
      expect(player.playVideoAt).not.toHaveBeenCalled();
      c.media.loop = true;
      engine.previousVideo();
      expect(player.playVideoAt).toHaveBeenLastCalledWith(2);
    });

    test('the duration is that of the video it went on to by itself', async () => {
      const { c, player } = await playing();
      Object.assign(player, { getDuration: () => 60 });
      at(1);
      expect(c.duration).toBe(60);
    });

    test('the position is that of the next video at once, also from a paused one', async () => {
      const { c, engine, player } = await playing();
      Object.assign(player, { getCurrentTime: () => 42 });
      jest.advanceTimersByTime(300);
      expect(c.currentTime).toBe(42);
      state(2);
      engine.nextVideo();
      Object.assign(player, { getCurrentTime: () => 0 });
      at(1);
      expect(c.currentTime).toBe(0);
    });

    test('it ends after the last video, and play() starts over with the first', async () => {
      const { c, player, seen } = await playing();
      at(2);
      Object.assign(player, { getCurrentTime: () => 300 });
      state(0);
      expect(seen).toEqual(['ended']);
      void c.play();
      expect(player.playVideoAt).toHaveBeenLastCalledWith(0);
      at(0);
      expect(seen).toEqual(['ended', 'play']);
    });

    test('sent back to 0 at its end, as the replay button does, it starts over with the first too', async () => {
      const { c, engine, player } = await playing();
      at(2);
      Object.assign(player, { getCurrentTime: () => 300 });
      state(0);
      c.currentTime = 0;
      expect(player.playVideoAt).not.toHaveBeenCalled();
      expect(engine.getPlaylistIndex()).toBe(0);
      void c.play();
      expect(player.playVideoAt).toHaveBeenLastCalledWith(0);
    });

    test('with the loop attribute it starts over by itself', async () => {
      const { c, player, seen } = await playing();
      c.media.loop = true;
      at(2);
      state(0);
      expect(player.playVideoAt).toHaveBeenLastCalledWith(0);
      expect(seen).toEqual([]);
    });

    test('shuffled before it is ready, it is once it can be, and so is the next one', async () => {
      const { c, engine, player } = await open(LIST);
      engine.setShuffle(true);
      expect(player.setShuffle).not.toHaveBeenCalled();
      player.ready();
      expect(player.setShuffle.mock.calls).toEqual([[true]]);
      c.src = 'https://www.youtube.com/playlist?list=PLother';
      await flush();
      FakePlayer.all[1].ready();
      expect(FakePlayer.all[1].setShuffle.mock.calls).toEqual([[true]]);
    });

    test('until YouTube tells the shuffled order, next and previous are left to it', async () => {
      const { engine, player } = await playing();
      engine.setShuffle(true);
      engine.previousVideo();
      engine.nextVideo();
      expect(player.previousVideo).toHaveBeenCalledTimes(1);
      expect(player.nextVideo).toHaveBeenCalledTimes(1);
      expect(player.playVideoAt).not.toHaveBeenCalled();
      player.list = ['ccccccccccc', 'aaaaaaaaaaa', 'bbbbbbbbbbb'];
      at(1);
      engine.nextVideo();
      expect(player.playVideoAt).toHaveBeenLastCalledWith(2);
    });

    test('a new place in the order is no new video', async () => {
      const { c, engine, player } = await playing();
      const times = jest.fn();
      engine.setShuffle(true);
      state(2);
      c.on('timeupdate', times);
      player.list = ['ccccccccccc', 'aaaaaaaaaaa', 'bbbbbbbbbbb'];
      at(1);
      expect(times).not.toHaveBeenCalled();
      at(2);
      expect(times).toHaveBeenCalledTimes(1);
    });

    test('without a playlist there is nothing to shuffle', async () => {
      const { engine, player } = await open(A);
      player.ready();
      engine.setShuffle(true);
      expect(player.setShuffle).not.toHaveBeenCalled();
    });

    test('an ad that has the playback is left alone', async () => {
      const { c, engine, player } = await playing();
      c.leases.acquire('playback', 'ads');
      engine.nextVideo();
      expect(player.playVideoAt).not.toHaveBeenCalled();
    });
  });

  test.each([
    ['https://youtu.be/watch?v=aaaaaaaaaaa', ''],
    // What the browser makes of a bare ID, depending on the address of the page.
    ['https://example.com/v/2/aaaaaaaaaaa', 'video/youtube'],
    ['https://example.com/live/events/aaaaaaaaaaa', 'video/youtube'],
    ['https://example.com/aaaaaaaaaaa?v=2', 'video/youtube'],
  ])('finds the video in %s', async (src, type) => {
    win.YT = { Player: FakePlayer };
    container.querySelector('video')!.innerHTML = `<source src="${src}" type="${type}">`;
    makeCore();
    await flush();

    expect(iframes()).toEqual(['aaaaaaaaaaa']);
  });

  test('styles its own iframe when the container holds another one', async () => {
    const foreign = document.createElement('iframe');
    container.prepend(foreign);
    win.YT = { Player: FakePlayer };
    const c = await load(A);

    expect(foreign.style.cssText).toBe('');
    // Already before it is ready: one that fails to load must not take the clicks meant for the player.
    expect(FakePlayer.all[0].iframe.style.position).toBe('absolute');
    expect(FakePlayer.all[0].iframe.style.pointerEvents).toBe('none');

    FakePlayer.all[0].ready();
    expect(c.surface.element).toBe(FakePlayer.all[0].iframe);
  });

  test('pause() before the player is ready calls off play() without throwing', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    void c.play();

    expect(() => c.pause()).not.toThrow();

    FakePlayer.all[0].ready();
    expect((FakePlayer.all[0] as unknown as { playVideo: jest.Mock }).playVideo).not.toHaveBeenCalled();
  });

  test('stops waiting when the browser blocks playback, and plays on the next play()', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    void c.play().catch(() => undefined);
    const player = FakePlayer.all[0];
    player.ready();
    player.opts.events.onStateChange({ data: 3 });
    expect(c.state.current).toBe('waiting');
    player.opts.events.onStateChange({ data: -1 });
    player.opts.events.onAutoplayBlocked();
    expect(c.state.current).toBe('paused');

    void c.play();
    expect((player as unknown as { playVideo: jest.Mock }).playVideo).toHaveBeenCalledTimes(2);
  });

  test('play() starts over after the end, unless the position was changed', async () => {
    win.YT = { Player: FakePlayer };
    const c = await load(A);
    const player = FakePlayer.all[0] as FakePlayer & {
      seekTo: jest.Mock;
      playVideo: jest.Mock;
      getCurrentTime: unknown;
    };
    player.ready();
    player.playing();
    player.getCurrentTime = () => 300;
    player.opts.events.onStateChange({ data: 0 });
    expect(c.state.current).toBe('ended');

    void c.play();
    expect(player.seekTo.mock.calls).toEqual([[0, true]]);
    expect(player.playVideo).toHaveBeenCalledTimes(1);

    player.playing();
    player.opts.events.onStateChange({ data: 0 });
    c.currentTime = 100;
    void c.play();
    expect(player.seekTo).toHaveBeenCalledTimes(2);
    expect(player.seekTo).toHaveBeenLastCalledWith(100, true);
  });

  describe('container size', () => {
    /** Height of the container with the video in it, and once it is hidden. */
    const sized = (withVideo: number, hidden: number) => {
      const video = container.querySelector('video')!;
      Object.defineProperty(container, 'offsetWidth', { value: 800, configurable: true });
      Object.defineProperty(container, 'offsetHeight', {
        get: () => (video.style.display === 'none' ? hidden : withVideo),
        configurable: true,
      });
    };

    test.each([
      ['falls back to 16/9 when only other content is left', 490, 40, '16 / 9'],
      ['keeps the ratio of a container with a height of its own', 300, 300, '800 / 300'],
    ])('%s', async (_name, withVideo, hidden, expected) => {
      sized(withVideo, hidden);
      await load(A);

      expect(container.style.aspectRatio).toBe(expected);
    });
  });

  describe('captions', () => {
    const tracks: Track[] = [
      { languageCode: 'en', displayName: 'English' },
      { languageCode: 'de', displayName: 'German' },
    ];

    const ready = async () => {
      win.YT = { Player: FakePlayer };
      const c = await load(A);
      const player = FakePlayer.all[0];
      player.ready();
      const notify = jest.fn();
      const unsubscribe = getCaptionTrackProvider(c)!.subscribe!(notify);
      return { c, player, notify, unsubscribe };
    };
    const playLate = (player: FakePlayer) => {
      jest.advanceTimersByTime(20_000);
      player.tracks = tracks;
      player.playing();
      jest.advanceTimersByTime(500);
    };

    test.each([
      ['', null, {}],
      ['de', 'de', { languageCode: 'de', displayName: 'German' }],
    ])('applies the stored preference "%s" when playback starts late', async (stored, active, sent) => {
      localStorage.setItem(PREFERENCE_KEY, stored);
      const { c, player, notify } = await ready();
      playLate(player);

      expect(notify).toHaveBeenCalledTimes(1);
      expect(getCaptionTrackProvider(c)!.getActiveTrack()).toBe(active);
      expect(player.setOption).toHaveBeenCalledWith('captions', 'track', sent);
    });

    test("lists YouTube's default track first, even when captions start off", async () => {
      localStorage.setItem(PREFERENCE_KEY, '');
      const { c, player } = await ready();
      player.track = { kind: '', languageCode: 'de', displayName: 'German' };
      playLate(player);

      const provider = getCaptionTrackProvider(c)!;
      expect(provider.getActiveTrack()).toBeNull();
      expect(provider.getTracks().map((t) => t.id)).toEqual(['de', 'en']);
    });

    test('offers auto-generated captions, which YouTube shows without listing them', async () => {
      const { c, player, notify } = await ready();
      player.track = { kind: 'asr', languageCode: 'en', displayName: 'English (auto-generated)' };
      player.playing();
      jest.advanceTimersByTime(500);
      const provider = getCaptionTrackProvider(c)!;
      const listed = [{ id: 'en', label: 'English (auto-generated)', language: 'en' }];

      expect(notify).toHaveBeenCalledTimes(1);
      expect(provider.getTracks()).toEqual(listed);
      expect(provider.getActiveTrack()).toBe('en');

      provider.setTrack(null);
      player.track = undefined;
      expect(provider.getTracks()).toEqual(listed);
      provider.setTrack('en');
      expect(player.setOption).toHaveBeenLastCalledWith('captions', 'track', {
        kind: 'asr',
        languageCode: 'en',
        displayName: 'English (auto-generated)',
      });
    });

    test('waits for the list when the active track is not auto-generated', async () => {
      const { c, player } = await ready();
      player.track = { kind: '', languageCode: 'en', displayName: 'English' };
      player.playing();
      jest.advanceTimersByTime(500);

      expect(getCaptionTrackProvider(c)!.getTracks()).toEqual([]);
    });

    test('does not look for tracks again once they are found', async () => {
      const { player, notify } = await ready();
      playLate(player);
      player.playing();
      jest.advanceTimersByTime(5000);

      expect(notify).toHaveBeenCalledTimes(1);
    });

    test('stops notifying after unsubscribing or changing the source', async () => {
      const { c, player, notify, unsubscribe } = await ready();
      const listeners = c.events.listenerCount('playing');
      const other = jest.fn();
      getCaptionTrackProvider(c)!.subscribe!(other);
      unsubscribe();
      playLate(player);
      expect(other).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();

      c.src = B;
      await flush();
      FakePlayer.all[1].ready();
      getCaptionTrackProvider(c)!.subscribe!(notify);
      FakePlayer.all[1].tracks = tracks;
      c.src = 'https://example.com/x.mp4';
      expect(c.events.listenerCount('playing')).toBe(listeners - 1);
      jest.advanceTimersByTime(5000);
      expect(notify).not.toHaveBeenCalled();
    });

    test('makes room for controls that were on screen before the tracks were found', async () => {
      const { c, player } = await ready();
      playLate(player);
      expect(player.iframe.style.height).toBe('calc(100% - 48px)');

      c.events.emit('ui:controls:hide');
      expect(player.iframe.style.height).toBe('100%');
    });

    describe('without a captions control', () => {
      const readyAlone = async () => {
        win.YT = { Player: FakePlayer };
        const c = await load(A);
        FakePlayer.all[0].ready();
        return { c, player: FakePlayer.all[0] };
      };

      test('applies the stored preference', async () => {
        localStorage.setItem(PREFERENCE_KEY, '');
        const { player } = await readyAlone();
        playLate(player);
        expect(player.setOption).toHaveBeenCalledWith('captions', 'track', {});
      });

      test('makes room for controls of the page', async () => {
        container.parentElement!.className = '';
        const { c, player } = await readyAlone();
        playLate(player);
        expect(player.iframe.style.height).toBe('100%');

        c.events.emit('ui:controls:show');
        expect(player.iframe.style.height).toBe('calc(100% - 48px)');
        c.events.emit('ui:controls:hide');
        expect(player.iframe.style.height).toBe('100%');
      });
    });

    describe('several tracks of one language', () => {
      const same: Track[] = [
        { languageCode: 'en', displayName: 'English', vss_id: '.en' },
        { languageCode: 'en', displayName: 'English - Commentary', vss_id: '.en.x' },
        { languageCode: 'de', displayName: 'German', vss_id: '.de' },
      ];

      test('can each be selected, and the choice is remembered', async () => {
        const { c, player } = await ready();
        player.tracks = same;
        player.playing();
        jest.advanceTimersByTime(500);
        const provider = getCaptionTrackProvider(c)!;
        // The first one keeps the language as its id, which is what was stored before.
        expect(provider.getTracks().map((t) => t.id)).toEqual(['en', '.en.x', 'de']);

        provider.setTrack('.en.x');
        expect(provider.getActiveTrack()).toBe('.en.x');
        expect(player.setOption).toHaveBeenLastCalledWith('captions', 'track', same[1]);

        c.src = B;
        await flush();
        const next = FakePlayer.all[1];
        next.ready();
        next.tracks = same;
        next.playing();
        jest.advanceTimersByTime(500);
        expect(getCaptionTrackProvider(c)!.getActiveTrack()).toBe('.en.x');
        expect(next.setOption).toHaveBeenLastCalledWith('captions', 'track', same[1]);
      });

      test("recognizes which of them is YouTube's default", async () => {
        const { c, player } = await ready();
        player.tracks = same;
        player.track = { ...same[1], kind: '' };
        player.playing();
        jest.advanceTimersByTime(500);

        const provider = getCaptionTrackProvider(c)!;
        expect(provider.getActiveTrack()).toBe('.en.x');
        expect(provider.getTracks()[0].id).toBe('.en.x');
      });
    });

    test.each([
      ['another language', 'es', 'en'],
      ['the same language', 'en', 'a.en'],
    ])('offers auto-generated captions next to a track in %s', async (_name, listed, id) => {
      const { c, player } = await ready();
      const auto = { kind: 'asr', languageCode: 'en', displayName: 'English (auto-generated)', vss_id: 'a.en' };
      player.tracks = [{ languageCode: listed, displayName: 'Manual', vss_id: `.${listed}` }];
      player.track = auto;
      player.playing();
      jest.advanceTimersByTime(500);

      const provider = getCaptionTrackProvider(c)!;
      expect(provider.getActiveTrack()).toBe(id);
      expect(provider.getTracks().map((t) => t.id)).toEqual([id, listed]);

      // YouTube forgets them once another track is on.
      provider.setTrack(listed);
      player.track = { ...player.tracks[0], kind: '' };
      expect(provider.getTracks().map((t) => t.id)).toEqual([id, listed]);
      provider.setTrack(id);
      expect(player.setOption).toHaveBeenLastCalledWith('captions', 'track', auto);
    });

    test('uses the full height when the controls are hidden or there is no player UI', async () => {
      container.parentElement!.classList.add('op-controls--hidden');
      const { player } = await ready();
      playLate(player);
      expect(player.iframe.style.height).toBe('100%');
    });
  });
});
