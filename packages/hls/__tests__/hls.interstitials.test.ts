/** @jest-environment jsdom */
/**
 * HlsMediaEngine.onInterstitial: hls.js 1.7's INTERSTITIAL_* events, mapped to the engine's signals.
 */

import { Core, EventBus, HtmlMediaSurface } from '@openplayerjs/core';
import type { MediaEngineContext, MediaSurface } from '@openplayerjs/core';
import type { HlsInterstitialSignal } from '../src/hls';
import { HlsMediaEngine } from '../src/hls';

type Handler = (event: string, data: unknown) => void;

const handlers = new Map<string, Handler>();
let withInterstitialEvents = true;
let lastConfig: Record<string, unknown> | undefined;
let lastHls:
  { attachMedia: jest.Mock; startLoad: jest.Mock; stopLoad: jest.Mock; interstitialsManager: unknown } | undefined;

jest.mock('hls.js', () => {
  const base: Record<string, string> = {
    MEDIA_ATTACHED: 'MEDIA_ATTACHED',
    MANIFEST_PARSED: 'MANIFEST_PARSED',
    LEVEL_UPDATED: 'LEVEL_UPDATED',
    LEVEL_LOADED: 'LEVEL_LOADED',
    SUBTITLE_TRACKS_UPDATED: 'SUBTITLE_TRACKS_UPDATED',
    ERROR: 'ERROR',
  };
  const interstitial: Record<string, string> = {
    INTERSTITIALS_UPDATED: 'hlsInterstitialsUpdated',
    INTERSTITIAL_STARTED: 'hlsInterstitialStarted',
    INTERSTITIAL_ASSET_STARTED: 'hlsInterstitialAssetStarted',
    INTERSTITIAL_ASSET_ENDED: 'hlsInterstitialAssetEnded',
    INTERSTITIAL_ASSET_ERROR: 'hlsInterstitialAssetError',
    INTERSTITIAL_ENDED: 'hlsInterstitialEnded',
  };
  return {
    __esModule: true,
    default: class HlsMock {
      static isSupported() {
        return true;
      }
      static get Events() {
        return withInterstitialEvents ? { ...base, ...interstitial } : base;
      }
      static ErrorDetails: Record<string, string> = {
        ASSET_LIST_LOAD_ERROR: 'assetListLoadError',
        ASSET_LIST_LOAD_TIMEOUT: 'assetListLoadTimeout',
        ASSET_LIST_PARSING_ERROR: 'assetListParsingError',
        MEDIA_SOURCE_REQUIRES_RESET: 'mediaSourceRequiresReset',
      };
      static ErrorTypes: Record<string, string> = { MEDIA_ERROR: 'mediaError' };
      constructor(config: Record<string, unknown>) {
        lastConfig = config;
        lastHls = this as unknown as typeof lastHls;
      }
      startPosition = 0;
      interstitialsManager: unknown = null;
      on = jest.fn((event: string, handler: Handler) => {
        const prev = handlers.get(event);
        handlers.set(event, (e, d) => {
          prev?.(e, d);
          handler(e, d);
        });
      });
      off = jest.fn();
      loadSource = jest.fn();
      attachMedia = jest.fn();
      detachMedia = jest.fn();
      destroy = jest.fn();
      startLoad = jest.fn();
      stopLoad = jest.fn();
    },
  };
});

function makeCtx(preload = 'auto') {
  const media = document.createElement('video');
  media.preload = preload as HTMLMediaElement['preload'];
  document.body.appendChild(media);
  const surface = new HtmlMediaSurface(media);
  return {
    media,
    container: media.parentElement ?? media,
    events: new EventBus(),
    core: new Core(media, { plugins: [] }),
    surface,
    setSurface: (s: MediaSurface) => s,
    resetSurface: () => surface,
    activeSource: { src: 'https://example.com/vod.m3u8', type: 'application/x-mpegURL' },
  } as unknown as MediaEngineContext;
}

const fire = (event: string, data: unknown) => handlers.get(event)?.(event, data);

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    identifier: 'ad-1',
    startTime: 30,
    duration: 15,
    assetList: [{ uri: 'a.m3u8' }, { uri: 'b.m3u8' }],
    restrictions: { skip: true, jump: false },
    ...overrides,
  };
}

function setup(preload?: string) {
  const engine = new HlsMediaEngine({ enableInterstitialPlayback: true });
  const signals: HlsInterstitialSignal[] = [];
  engine.onInterstitial = (s) => signals.push(s);
  const ctx = makeCtx(preload);
  engine.attach(ctx);
  return { engine, signals, ctx, media: ctx.media };
}

beforeEach(() => {
  document.body.innerHTML = '';
  handlers.clear();
  withInterstitialEvents = true;
});

describe('HlsMediaEngine — HLS Interstitials', () => {
  test('interstitial playback stays off unless the engine config turns it on', () => {
    new HlsMediaEngine().attach(makeCtx());
    expect(lastConfig?.enableInterstitialPlayback).toBe(false);
    new HlsMediaEngine({ enableInterstitialPlayback: true }).attach(makeCtx());
    expect(lastConfig?.enableInterstitialPlayback).toBe(true);
  });

  test('start and end carry the date range id, position, duration and X-RESTRICT', () => {
    const { signals } = setup();
    fire('hlsInterstitialStarted', { event: makeEvent() });
    fire('hlsInterstitialStarted', { event: makeEvent({ identifier: 'ad-2', duration: NaN, assetList: undefined }) });
    fire('hlsInterstitialEnded', { event: makeEvent(), schedule: [], scheduleIndex: 0 });

    expect(signals).toEqual([
      {
        type: 'start',
        id: 'ad-1',
        startTime: 30,
        duration: 15,
        assetCount: 2,
        restrictions: { skip: true, jump: false },
      },
      {
        type: 'start',
        id: 'ad-2',
        startTime: 30,
        duration: 0,
        assetCount: 0,
        restrictions: { skip: true, jump: false },
      },
      { type: 'end', id: 'ad-1' },
    ]);
  });

  test('assets report their index, uri and live progress from the asset player', () => {
    const { signals } = setup();
    const player = { currentTime: 2, duration: 10 };
    const data = {
      event: makeEvent(),
      asset: { uri: 'b.m3u8', startOffset: 5, duration: 10 },
      assetListIndex: 1,
      player,
    };
    fire('hlsInterstitialAssetStarted', data);

    const s = signals[0] as Extract<HlsInterstitialSignal, { type: 'asset:start' }>;
    expect(s).toMatchObject({
      type: 'asset:start',
      id: 'ad-1',
      index: 1,
      assetCount: 2,
      uri: 'b.m3u8',
    });
    expect(s.progress()).toEqual({ currentTime: 2, duration: 10, breakTime: 7, breakDuration: 15 });
    player.currentTime = 6;
    expect(s.progress().currentTime).toBe(6);

    // Unknown asset player duration falls back to the asset's; NaN reads as 0.
    fire('hlsInterstitialAssetEnded', {
      ...data,
      player: { currentTime: 10, duration: NaN },
      event: makeEvent({ duration: Infinity }),
    });
    expect(signals[1]).toEqual({
      type: 'asset:end',
      id: 'ad-1',
      index: 1,
      progress: { currentTime: 10, duration: 10, breakTime: 15, breakDuration: 0 },
    });
  });

  test('an asset error is reported only once hls.js gives up on the asset', async () => {
    const { signals } = setup();
    const retried = { uri: 'a.m3u8' };
    fire('hlsInterstitialAssetError', { event: makeEvent(), asset: retried, assetListIndex: 0, fatal: false });
    const failed: { uri: string; error?: Error } = { uri: 'b.m3u8' };
    fire('hlsInterstitialAssetError', { event: makeEvent(), asset: failed, assetListIndex: 1, fatal: false });
    failed.error = new Error('Asset player error');
    fire('hlsInterstitialAssetError', { event: null, asset: null, assetListIndex: -1, fatal: false });
    await Promise.resolve();

    expect(signals).toEqual([{ type: 'asset:error', id: 'ad-1', index: 1, message: 'Asset player error' }]);
  });

  test('an asset error from a detached source is dropped', async () => {
    const { engine, signals } = setup();
    const failed: { uri: string; error?: Error } = { uri: 'b.m3u8' };
    fire('hlsInterstitialAssetError', { event: makeEvent(), asset: failed, assetListIndex: 1 });
    failed.error = new Error('x');
    engine.detach();
    await Promise.resolve();
    expect(signals).toEqual([]);
  });

  test('without onInterstitial the events are ignored', () => {
    const engine = new HlsMediaEngine({ enableInterstitialPlayback: true });
    engine.attach(makeCtx());
    expect(() => fire('hlsInterstitialStarted', { event: makeEvent() })).not.toThrow();
  });

  test('hls.js builds without interstitial events bind nothing', () => {
    withInterstitialEvents = false;
    setup();
    expect([...handlers.keys()].some((k) => k.startsWith('hlsInterstitial'))).toBe(false);
  });

  test('a failed asset is reported before the break hls.js ends in the same task', () => {
    const { signals } = setup();
    const event = makeEvent();
    const failed: { uri: string; error?: Error } = { uri: 'a.m3u8' };
    fire('hlsInterstitialStarted', { event });
    fire('hlsInterstitialAssetError', { event, asset: failed, assetListIndex: 0 });
    failed.error = new Error('gone');
    fire('hlsInterstitialEnded', { event, schedule: [{ event }, {}], scheduleIndex: 1 });
    expect(signals.map((s) => s.type)).toEqual(['start', 'asset:error', 'end']);
  });

  test('a failed X-ASSET-LIST is reported; other errors about interstitials are not', () => {
    const { signals } = setup();
    const error = new Error('404');
    fire('ERROR', { details: 'assetListLoadError', fatal: false, interstitial: makeEvent(), error });
    fire('ERROR', { details: 'bufferStalledError', fatal: false, interstitial: makeEvent(), error });
    fire('ERROR', { details: 'fragLoadError', fatal: false, error });
    expect(signals).toEqual([{ type: 'asset:error', id: 'ad-1', index: -1, message: '404' }]);
  });

  test('a failed X-ASSET-LIST is reported once, before the break hls.js already ended', () => {
    const { signals } = setup();
    const event = makeEvent({ assetList: [], error: new Error('404') });
    fire('hlsInterstitialStarted', { event });
    fire('hlsInterstitialEnded', { event, schedule: [{}], scheduleIndex: 0 });
    fire('ERROR', { details: 'assetListLoadError', fatal: false, interstitial: event, error: new Error('404') });
    expect(signals.map((s) => s.type)).toEqual(['start', 'asset:error', 'end']);
  });

  test('a break whose only asset failed is not reported as a failed list as well', () => {
    const { signals } = setup();
    const error = new Error('404');
    const event = makeEvent({ error });
    fire('hlsInterstitialStarted', { event });
    fire('hlsInterstitialAssetError', { event, asset: { uri: 'a.m3u8', error }, assetListIndex: 0 });
    // hls.js empties the list of a break it gives up on.
    fire('hlsInterstitialEnded', { event: Object.assign(event, { assetList: [] }), schedule: [{}], scheduleIndex: 0 });
    expect(signals.map((s) => s.type)).toEqual(['start', 'asset:error', 'end']);
  });

  test('ads play on their own unless the integrator asks hls.js to append them in place', () => {
    setup();
    expect(lastConfig?.interstitialAppendInPlace).toBe(false);
    new HlsMediaEngine({ enableInterstitialPlayback: true, interstitialAppendInPlace: true }).attach(makeCtx());
    expect(lastConfig?.interstitialAppendInPlace).toBe(true);
  });

  describe('seeking during an ad', () => {
    const inAd = (appendInPlace = false) => {
      const t = setup();
      const event = makeEvent({ appendInPlace });
      const seeks: number[] = [];
      let position = 4;
      let refuse = false;
      const primary = {
        get currentTime() {
          return position;
        },
        // hls.js ends the ad in the setter, unless X-RESTRICT forbids leaving it.
        set currentTime(time: number) {
          seeks.push(time);
          if (refuse) return;
          position = time;
          fire('hlsInterstitialEnded', { event, schedule: [{ event }, {}], scheduleIndex: 1 });
        },
      };
      if (lastHls) lastHls.interstitialsManager = { schedule: [{ event }, {}], playingItem: { event }, primary };
      fire('hlsInterstitialStarted', { event });
      fire('hlsInterstitialAssetStarted', { event, asset: { uri: 'a.m3u8' }, assetListIndex: 0, player: {} });
      return { ...t, seeks, setRefuse: () => (refuse = true) };
    };

    test('moves the content, not the ad, and marks the break as skipped', () => {
      const t = inAd();
      t.ctx.events.emit('cmd:seek', 10);
      expect(t.seeks).toEqual([10]);
      expect(t.media.currentTime).toBe(0);
      expect(t.signals.at(-1)).toEqual({ type: 'end', id: 'ad-1', skipped: true });

      t.ctx.events.emit('cmd:seek', 11);
      expect(t.media.currentTime).toBe(11);
    });

    test('refused by X-RESTRICT, the player goes back to the content position', () => {
      const t = inAd();
      t.setRefuse();
      const set = jest.fn((time: number) => t.ctx.events.emit('cmd:seek', time));
      Object.defineProperty(t.ctx.core, 'currentTime', { set, get: () => 0, configurable: true });
      t.ctx.events.emit('cmd:seek', 10);
      expect(set.mock.calls).toEqual([[4]]);
      expect(t.seeks).toEqual([10]);
      expect(t.media.currentTime).toBe(0);
    });

    test('an ad appended in place shares the content clock, so the seek is an ordinary one', () => {
      const t = inAd(true);
      t.ctx.events.emit('cmd:seek', 10);
      expect(t.seeks).toEqual([]);
      expect(t.media.currentTime).toBe(10);
    });
  });

  test('an ad creative never plays interstitials of its own', () => {
    const { engine } = setup();
    engine.attachMedia(document.createElement('video'), 'ad.m3u8')();
    expect(lastConfig?.enableInterstitialPlayback).toBe(false);
  });

  test('a deferred load (preload="none") starts from the position hls.js planned its schedule for', () => {
    const { ctx } = setup('none');
    ctx.events.emit('cmd:startLoad');
    expect(lastHls?.startLoad).toHaveBeenCalledWith(0);
  });

  describe('while an asset has the <video> to itself', () => {
    const play = (appendInPlace: boolean, preload?: string) => {
      const t = setup(preload);
      const event = makeEvent({ appendInPlace });
      const schedule = [{ event }, {}];
      const seen: string[] = [];
      for (const e of ['ended', 'timeupdate', 'durationchange', 'pause', 'playing'] as const) {
        t.ctx.events.on(e, () => seen.push(e));
      }
      fire('hlsInterstitialStarted', { event, schedule, scheduleIndex: 0 });
      fire('hlsInterstitialAssetStarted', { event, asset: { uri: 'a.m3u8' }, assetListIndex: 0, player: {} });
      const dom = (...names: string[]) => names.forEach((n) => t.media.dispatchEvent(new Event(n)));
      return { ...t, event, schedule, seen, dom };
    };

    test('its clock and end stay off the player bus; play state does not', () => {
      const t = play(false);
      t.dom('durationchange', 'timeupdate', 'playing', 'pause');
      Object.defineProperty(t.media, 'ended', { value: true, configurable: true });
      t.dom('pause', 'ended');
      expect(t.seen).toEqual(['playing', 'pause']);

      Object.defineProperty(t.media, 'ended', { value: false, configurable: true });
      fire('hlsInterstitialEnded', { event: t.event, schedule: t.schedule, scheduleIndex: 1 });
      t.dom('timeupdate', 'ended');
      expect(t.seen.slice(2)).toEqual(['timeupdate', 'ended']);
    });

    test('a media error of the ad fails the asset, not the content', () => {
      const t = setup();
      const errors = jest.fn();
      t.ctx.events.on('error', errors);
      const event = makeEvent({ appendInPlace: false });
      const trigger = jest.fn();
      const start = (player: unknown) =>
        fire('hlsInterstitialAssetStarted', { event, asset: { uri: 'a.m3u8' }, assetListIndex: 0, player });
      start({ hls: { trigger } });
      Object.defineProperty(t.media, 'error', { value: { code: 3, message: 'bad frame' }, configurable: true });
      t.media.dispatchEvent(new Event('error'));
      expect(trigger).toHaveBeenCalledWith(
        'ERROR',
        expect.objectContaining({ type: 'mediaError', details: 'mediaSourceRequiresReset', fatal: true })
      );
      expect((trigger.mock.calls[0][1] as { error: Error }).error.message).toContain('bad frame');
      expect(errors).not.toHaveBeenCalled();

      // With its asset player gone, nothing else would report it.
      start({ hls: null });
      t.media.dispatchEvent(new Event('error'));
      expect(errors).toHaveBeenCalledTimes(1);
    });

    test('an asset appended in place shares the content clock, so everything passes', () => {
      const t = play(true);
      t.dom('timeupdate', 'ended');
      expect(t.seen).toEqual(['timeupdate', 'ended']);
    });

    test('the pause at its end does not stop a deferred load', () => {
      const t = play(false, 'none');
      t.dom('pause');
      expect(lastHls?.stopLoad).not.toHaveBeenCalled();
    });
  });

  describe('post-roll', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['queueMicrotask'] }));
    afterEach(() => jest.useRealTimers());

    const setupPostroll = (state: Record<string, unknown> = {}) => {
      const t = setup();
      const event = makeEvent({ appendInPlace: false, hasPlayed: false, ...state });
      const schedule = [{}, { event }];
      if (lastHls) lastHls.interstitialsManager = { schedule };
      const ended = jest.fn();
      t.ctx.events.on('ended', ended);
      const run = () => {
        fire('hlsInterstitialAssetStarted', { event, asset: { uri: 'a.m3u8' }, assetListIndex: 0, player: {} });
        Object.assign(event, { hasPlayed: true });
        fire('hlsInterstitialEnded', { event, schedule, scheduleIndex: -1 });
      };
      return { ...t, event, ended, run };
    };

    test('the content ends once, after the post-roll, when hls.js has put it back', async () => {
      const t = setupPostroll();
      const play = jest.spyOn(t.media, 'play').mockResolvedValue();
      t.media.dispatchEvent(new Event('ended'));
      expect(t.ended).not.toHaveBeenCalled();
      t.run();
      await Promise.resolve();
      expect(play).toHaveBeenCalled();
      expect(t.ended).not.toHaveBeenCalled();

      Object.defineProperty(t.media, 'duration', { value: 12, configurable: true });
      t.media.dispatchEvent(new Event('durationchange'));
      jest.runAllTimers();
      expect(t.ended).toHaveBeenCalledTimes(1);
    });

    test('the end is reported even if the content never comes back, but not for a detached source', () => {
      const t = setupPostroll();
      t.run();
      jest.runAllTimers();
      expect(t.ended).toHaveBeenCalledTimes(1);

      const u = setupPostroll();
      u.run();
      u.engine.detach();
      jest.runAllTimers();
      expect(u.ended).not.toHaveBeenCalled();
    });

    test('a post-roll whose asset list fails after the content ended does not keep the end back', async () => {
      const t = setupPostroll();
      t.media.dispatchEvent(new Event('ended'));
      const error = new Error('404');
      Object.assign(t.event, { error });
      fire('ERROR', { details: 'assetListLoadError', fatal: false, interstitial: t.event, error });
      await Promise.resolve();
      jest.runAllTimers();
      expect(t.ended).toHaveBeenCalledTimes(1);
    });

    describe('playing again after it', () => {
      const setupEnded = async (playing: boolean) => {
        const t = setupPostroll({ restrictions: { skip: true, jump: true } });
        const primary = { currentTime: 12 };
        const manager = {
          schedule: [{}, { event: t.event }],
          playingItem: playing ? { event: t.event } : null,
          primary,
        };
        if (lastHls) lastHls.interstitialsManager = manager;
        t.run();
        await Promise.resolve();
        Object.defineProperty(t.media, 'duration', { value: 12, configurable: true });
        t.media.dispatchEvent(new Event('durationchange'));
        expect(t.media.currentTime).toBe(12);
        return { ...t, primary };
      };

      test.each([
        [undefined, 0],
        [7, 7],
      ])('hands hls.js the position (seek to %p)', async (seek, expected) => {
        const t = await setupEnded(true);
        if (seek !== undefined) t.media.currentTime = seek;
        t.media.dispatchEvent(new Event('play'));
        expect(t.media.currentTime).toBe(expected);
        expect(t.primary.currentTime).toBe(expected);
        // Due again at the end, with its restrictions intact.
        expect(t.event).toMatchObject({ hasPlayed: false, restrictions: { skip: true, jump: true } });
      });

      test('re-attaches and loads the content when hls.js dropped the post-roll (CUE="ONCE")', async () => {
        const t = await setupEnded(false);
        expect(lastHls?.attachMedia).toHaveBeenLastCalledWith(t.media);
        t.media.dispatchEvent(new Event('play'));
        expect(lastHls?.startLoad).toHaveBeenLastCalledWith(0);
      });
    });

    test('going back into the content drops the held end', async () => {
      const t = setupPostroll();
      t.media.dispatchEvent(new Event('ended'));
      t.media.dispatchEvent(new Event('playing'));
      const event = makeEvent({ identifier: 'mid' });
      fire('hlsInterstitialEnded', { event, schedule: [{ event }, {}], scheduleIndex: 1 });
      await Promise.resolve();
      jest.runAllTimers();
      expect(t.ended).not.toHaveBeenCalled();
    });

    test.each([{ hasPlayed: true }, { error: new Error('x') }])(
      'a finished or failed one holds nothing: %p',
      (state) => {
        const t = setupPostroll(state);
        t.media.dispatchEvent(new Event('ended'));
        expect(t.ended).toHaveBeenCalledTimes(1);
      }
    );
  });

  test('preload="none": the content put back after an ad is not taken for a media error recovery', () => {
    const { ctx, media } = setup('none');
    const event = makeEvent({ appendInPlace: false });
    fire('MEDIA_ATTACHED', {});
    fire('hlsInterstitialAssetStarted', { event, asset: { uri: 'a.m3u8' }, assetListIndex: 0, player: {} });
    Object.defineProperty(media, 'readyState', { value: 4, configurable: true });
    media.currentTime = 3;
    media.dispatchEvent(new Event('timeupdate'));
    fire('hlsInterstitialEnded', { event, schedule: [{ event }, {}], scheduleIndex: 1 });
    Object.defineProperty(media, 'readyState', { value: 0, configurable: true });
    fire('MEDIA_ATTACHED', {});
    expect(lastHls?.startLoad).not.toHaveBeenCalled();
    ctx.media.remove();
  });

  test('an interstitial at the live edge does not end a live stream', () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    const { ctx } = setup();
    ctx.core.isLive = true;
    const ended = jest.fn();
    ctx.events.on('ended', ended);
    const event = makeEvent({ appendInPlace: false });
    fire('hlsInterstitialAssetStarted', { event, asset: { uri: 'a.m3u8' }, assetListIndex: 0, player: {} });
    fire('hlsInterstitialEnded', { event, schedule: [{}, { event }], scheduleIndex: -1 });
    jest.runAllTimers();
    expect(ended).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  test('a content item hls.js keeps up to date itself is left alone', () => {
    setup();
    const b = makeEvent({ identifier: 'b' });
    const playingItem = Object.freeze({ start: 4, end: 12, previousEvent: null, nextEvent: b });
    if (lastHls) lastHls.interstitialsManager = { playingItem };
    expect(() => fire('hlsInterstitialsUpdated', { schedule: [playingItem] })).not.toThrow();
    if (lastHls) lastHls.interstitialsManager = null;
    expect(() => fire('hlsInterstitialsUpdated', { schedule: [] })).not.toThrow();
  });

  test('the content item hls.js holds is realigned when the interstitial after it is dropped', () => {
    setup();
    const a = makeEvent({ identifier: 'a' });
    const b = makeEvent({ identifier: 'b' });
    const playingItem = { start: 4, end: 8, previousEvent: a, nextEvent: b };
    if (lastHls) lastHls.interstitialsManager = { playingItem };

    fire('hlsInterstitialsUpdated', {
      schedule: [{ event: a }, { start: 4, end: 8.1, previousEvent: a }, { event: b }],
    });
    expect(playingItem.end).toBe(8);

    fire('hlsInterstitialsUpdated', {
      schedule: [
        { start: 0, end: 4, previousEvent: null, nextEvent: a },
        { event: a },
        { start: 4, end: 12, previousEvent: a, nextEvent: null },
      ],
    });
    expect(playingItem).toEqual({ start: 4, end: 12, previousEvent: a, nextEvent: null });
  });
});
