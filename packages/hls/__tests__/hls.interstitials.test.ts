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
      constructor(config: Record<string, unknown>) {
        lastConfig = config;
      }
      on = jest.fn((event: string, handler: Handler) => handlers.set(event, handler));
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

function makeCtx() {
  const media = document.createElement('video');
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

function setup() {
  const engine = new HlsMediaEngine({ enableInterstitialPlayback: true });
  const signals: HlsInterstitialSignal[] = [];
  engine.onInterstitial = (s) => signals.push(s);
  engine.attach(makeCtx());
  return { engine, signals };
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
    fire('hlsInterstitialEnded', { event: makeEvent() });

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
    expect(s).toMatchObject({ type: 'asset:start', id: 'ad-1', index: 1, assetCount: 2, uri: 'b.m3u8' });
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
});
