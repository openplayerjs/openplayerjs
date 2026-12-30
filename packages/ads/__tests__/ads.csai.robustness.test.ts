/** @jest-environment jsdom */

/**
 * Client-side ads under real-world failure: an ad server that never answers, media that never
 * loads, viewers seeking past mid-rolls, and requests that fail for reasons other than a blocker.
 */

import type { Core, Lease, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, StateManager } from '@openplayerjs/core';

import { isBlockedRequest } from '../src/ad-tag';
import { AdsPlugin } from '../src/ads';
import type { AdsBreakConfig, AdsPluginConfig } from '../src/types';
import { pickBestMediaFile } from '../src/vast-parser';
import { vastGetMock } from './mocks/vast-client';

type Tracker = { error: jest.Mock; trackImpression: jest.Mock };

function makeCtx() {
  const bus = new EventBus();
  const video = document.createElement('video');
  document.body.appendChild(video);
  const dispose = new DisposableStore();
  const ctx: PluginContext = {
    core: { media: video, muted: false, volume: 1, userInteracted: false } as unknown as Core,
    events: bus,
    state: new StateManager('ready'),
    leases: { acquire: () => true, release: () => undefined, owner: () => undefined } as unknown as Lease,
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  return { ctx, bus, video };
}

function setup(config: AdsPluginConfig) {
  const { ctx, bus, video } = makeCtx();
  const plugin = new AdsPlugin({ resumeContent: true, ...config });
  plugin.setup(ctx);
  const errors: { reason?: string }[] = [];
  bus.on('ads:error', (e) => errors.push(e));
  const plays: unknown[] = [];
  bus.on('cmd:play', () => plays.push(true));
  return { ctx, bus, video, plugin, errors, plays };
}

function linearVast() {
  return {
    ads: [
      {
        sequence: 1,
        creatives: [
          {
            type: 'linear',
            mediaFiles: [{ type: 'video/mp4', fileURL: 'https://example.com/ad.mp4', bitrate: 500, width: 640 }],
          },
        ],
      },
    ],
  };
}

async function flush(n = 30) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

const adVideo = () => document.querySelector('video.op-ads__media') as HTMLVideoElement | null;
const tracker = (plugin: AdsPlugin) => (plugin as unknown as { tracker: Tracker }).tracker;

beforeEach(() => {
  document.body.innerHTML = '';
  vastGetMock.mockReset();
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
});

afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as { fetch?: unknown }).fetch;
});

describe('adRequestTimeout', () => {
  test('an ad server that never answers is given up on after 8 s, and the content resumes', async () => {
    vastGetMock.mockReturnValue(new Promise(() => undefined));
    const t = setup({});
    const done = t.plugin.playAds('https://ads.example.com/slow');
    await flush();
    jest.advanceTimersByTime(7999);
    await flush();
    expect(t.errors).toEqual([]);

    jest.advanceTimersByTime(1);
    await expect(done).resolves.toBe(false);
    expect(t.errors).toEqual([expect.objectContaining({ reason: 'timeout' })]);
    expect(t.plays.length).toBeGreaterThan(0);
  });

  test('the limit is configurable, and 0 disables it', async () => {
    vastGetMock.mockReturnValue(new Promise(() => undefined));
    const fast = setup({ adRequestTimeout: 500 });
    void fast.plugin.playAds('https://ads.example.com/slow');
    await flush();
    jest.advanceTimersByTime(500);
    await flush();
    expect(fast.errors).toHaveLength(1);

    const none = setup({ adRequestTimeout: 0 });
    void none.plugin.playAds('https://ads.example.com/slow');
    await flush();
    jest.advanceTimersByTime(600_000);
    await flush();
    expect(none.errors).toEqual([]);
  });

  test('a VMAP request that never answers is given up on too', async () => {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(() => new Promise(() => undefined));
    const t = setup({ sources: [{ type: 'VMAP', src: 'https://ads.example.com/vmap.xml' }], adRequestTimeout: 1000 });
    await flush();
    jest.advanceTimersByTime(1000);
    await flush();
    expect(t.errors).toEqual([expect.objectContaining({ reason: 'vmap_parse_failed' })]);
  });
});

describe('mediaLoadTimeout', () => {
  test('media that never loads is abandoned with VAST error 402', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const t = setup({});
    const done = t.plugin.playAds('https://ads.example.com/vast');
    await flush();
    expect(adVideo()).not.toBeNull();
    const tr = tracker(t.plugin);

    jest.advanceTimersByTime(8000);
    await flush();
    expect(tr.error).toHaveBeenCalledWith({ ERRORCODE: '402' });
    expect(tr.trackImpression).not.toHaveBeenCalled();
    expect(t.errors).toEqual([expect.objectContaining({ reason: 'media_timeout' })]);
    expect(adVideo()).toBeNull();
    // No ad played: a waterfall goes on to its next source.
    await expect(done).resolves.toBe(false);
  });

  test('media that loads in time is not abandoned', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const t = setup({ mediaLoadTimeout: 2000 });
    void t.plugin.playAds('https://ads.example.com/vast');
    await flush();
    adVideo()!.dispatchEvent(new Event('loadeddata'));
    jest.advanceTimersByTime(10_000);
    await flush();
    expect(tracker(t.plugin).error).not.toHaveBeenCalled();
    expect(adVideo()).not.toBeNull();
  });
});

describe('media file choice', () => {
  const files = [
    { type: 'application/x-mpegURL', fileURL: 'https://a/ad.m3u8', bitrate: 9000, width: 1920 },
    { type: 'video/webm', fileURL: 'https://a/ad.webm', bitrate: 3000, width: 1280 },
    { type: 'video/mp4', fileURL: 'https://a/4k.mp4', bitrate: 20000, width: 3840 },
    { type: 'video/mp4', fileURL: 'https://a/720.mp4', bitrate: 2500, width: 1280 },
    { type: 'video/mp4', fileURL: 'https://a/360.mp4', bitrate: 800, width: 640 },
  ];
  const prefs = ['application/x-mpegURL', 'video/webm', 'video/mp4'];

  test('types the player cannot play are passed over for one it can', () => {
    const mp4Only = (type: string) => type === 'video/mp4';
    expect(pickBestMediaFile(files, prefs, { canPlay: mp4Only })?.fileURL).toBe('https://a/4k.mp4');
  });

  test('the narrowest rendition at least as wide as the player wins', () => {
    const mp4Only = (type: string) => type === 'video/mp4';
    expect(pickBestMediaFile(files, prefs, { canPlay: mp4Only, targetWidth: 700 })?.fileURL).toBe('https://a/720.mp4');
    expect(pickBestMediaFile(files, prefs, { canPlay: mp4Only, targetWidth: 5000 })?.fileURL).toBe('https://a/4k.mp4');
  });

  test('nothing playable is no media file (VAST 403)', () => {
    expect(pickBestMediaFile(files, prefs, { canPlay: () => false })).toBeNull();
  });
});

describe('seekPastMidrolls', () => {
  const breaks: AdsBreakConfig[] = [10, 20, 30].map((at) => ({
    id: `m${at}`,
    at,
    source: { type: 'VAST', src: `https://ads.example.com/m${at}` },
  }));

  function seekTo(policy: 'all' | 'last' | undefined) {
    const t = setup({ breaks, seekPastMidrolls: policy, interceptPlayForPreroll: false });
    const started = jest.spyOn(t.plugin, 'startBreak').mockResolvedValue(false);
    Object.defineProperty(t.video, 'currentTime', { configurable: true, value: 35 });
    t.video.dispatchEvent(new Event('timeupdate'));
    return { started, t };
  }

  test("'last' plays only the latest mid-roll the viewer seeked past", () => {
    const { started, t } = seekTo('last');
    expect(started).toHaveBeenCalledTimes(1);
    expect(started.mock.calls[0][0].id).toBe('m30');
    expect([...t.plugin.playedBreaks!]).toEqual(expect.arrayContaining(['m10', 'm20']));
  });

  test("'all' (default) starts with the earliest", () => {
    const { started } = seekTo(undefined);
    expect(started.mock.calls[0][0].id).toBe('m10');
  });
});

describe('ad-blocker detection', () => {
  test('offline is not an ad blocker', async () => {
    jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(isBlockedRequest('https://ads.example.com/vast')).resolves.toBe(false);
    jest.restoreAllMocks();
  });

  test('a server without CORS headers answers the no-cors probe: not blocked', async () => {
    const fetchMock = jest.fn(() => Promise.resolve({ type: 'opaque' }));
    (globalThis as { fetch?: unknown }).fetch = fetchMock;
    await expect(isBlockedRequest('https://ads.example.com/vast')).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://ads.example.com/vast',
      expect.objectContaining({ mode: 'no-cors' })
    );
  });

  test('a probe that fails too is a blocker', async () => {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(isBlockedRequest('https://ads.example.com/vast')).resolves.toBe(true);
  });

  test('a CORS failure reports ads:error instead of running the fallback', async () => {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(() => Promise.resolve({ type: 'opaque' }));
    vastGetMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const t = setup({ adBlockerFallback: { mode: 'skip' } });
    await t.plugin.playAds('https://ads.example.com/vast');
    expect(t.errors).toHaveLength(1);
  });

  test('a blocked VMAP request gets the custom fallback schedule', async () => {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    vastGetMock.mockResolvedValue(linearVast());
    const house = 'https://cdn.example.com/house.xml';
    const t = setup({
      sources: [{ type: 'VMAP', src: 'https://ads.example.com/vmap.xml' }],
      adBlockerFallback: { mode: 'custom', breaks: [{ at: 'preroll', source: { type: 'VAST', src: house } }] },
    });
    t.ctx.events.emit('cmd:play');
    await flush(60);
    expect(vastGetMock).toHaveBeenCalledWith(house, expect.anything());
    expect(t.errors).toEqual([]);
  });

  test('a blocked VMAP request with ssai mode switches to SSAI', async () => {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    const { ctx, bus } = makeCtx();
    Object.defineProperty(ctx.core.media, 'textTracks', {
      configurable: true,
      value: Object.assign([], { addEventListener: jest.fn(), removeEventListener: jest.fn() }),
    });
    const switched: unknown[] = [];
    bus.on('ads:adblocker:ssai_fallback', (e) => switched.push(e));
    new AdsPlugin({
      sources: [{ type: 'VMAP', src: 'https://ads.example.com/vmap.xml' }],
      adBlockerFallback: { mode: 'ssai' },
    }).setup(ctx);
    await flush(60);
    expect(switched).toEqual([{ break: { id: 'vmap', kind: 'vmap' } }]);
  });

  test('custom fallback during a mid-roll group drops the rest of the group and resumes', async () => {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    vastGetMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(linearVast());
    const house = 'https://cdn.example.com/house.xml';
    const t = setup({
      interceptPlayForPreroll: false,
      adBlockerFallback: { mode: 'custom', breaks: [{ at: 'preroll', source: { type: 'VAST', src: house } }] },
    });
    const group: AdsBreakConfig[] = ['a', 'b', 'c'].map((id) => ({
      id,
      at: 30,
      source: { type: 'VAST', src: `https://ads.example.com/${id}` },
    }));
    const done = t.plugin.startBreakGroup(group, 'midroll');
    await flush(60);
    adVideo()?.dispatchEvent(new Event('ended'));
    await flush(60);
    await done;
    expect(vastGetMock.mock.calls.map(([url]) => url)).toEqual(['https://ads.example.com/a', house]);
    expect([...t.plugin.playedBreaks!]).toEqual(expect.arrayContaining(['b', 'c']));
    expect(t.plays.length).toBeGreaterThan(0);
  });
});
