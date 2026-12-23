/** @jest-environment jsdom */

/**
 * SSAI client-side beaconing (`ssai.tracking`): beacons from the stitcher's tracking metadata fire
 * as playback crosses them, with the strategy's seek rules.
 */

import type { Core, Lease, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, StateManager } from '@openplayerjs/core';

import { SsaiAdStrategy } from '../src/strategies/ssai';
import type { SsaiAvail, SsaiAvailList, SsaiTrackingConfig, SsaiTrackingEvent } from '../src/types';

type FakeMedia = EventTarget & { currentTime: number; src: string; currentSrc: string; textTracks: unknown };

const SRC = 'https://example.com/vod.m3u8';
const EVENTS = ['impression', 'start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete'] as const;

function events(prefix: string, names: readonly SsaiTrackingEvent['event'][] = EVENTS): SsaiTrackingEvent[] {
  return names.map((event) => ({ event, beaconUrls: [`https://t.test/${prefix}/${event}`] }));
}

/** Avail `id` at `start`: two ads of 16 s each, plus break-level beacons. */
function avail(id: string, start: number): SsaiAvail {
  return {
    id,
    startTime: start,
    duration: 32,
    trackingEvents: events(id, ['breakStart', 'breakEnd']),
    ads: [
      { id: 'a', startTime: start, duration: 16, trackingEvents: events(`${id}/a`) },
      { id: 'b', startTime: start + 16, duration: 16, trackingEvents: events(`${id}/b`) },
    ],
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn(() => Promise.resolve({ ok: true, json: async () => ({ avails: [] }) }));
  (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
});

afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as unknown as { fetch?: unknown }).fetch;
});

function setup(tracking?: SsaiTrackingConfig, src = SRC) {
  const textTracks = Object.assign([], {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  const media: FakeMedia = Object.assign(new EventTarget(), { currentTime: 0, src, currentSrc: '', textTracks });
  const bus = new EventBus();
  const dispose = new DisposableStore();
  const ctx: PluginContext = {
    core: { media } as unknown as Core,
    events: bus,
    state: new StateManager('ready'),
    leases: { acquire: () => true, release: () => undefined, owner: () => undefined } as unknown as Lease,
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  const strategy = new SsaiAdStrategy();
  strategy.init(ctx, { ssai: { tracking } });

  /** Plays from the current position to `to`, one timeupdate per second. */
  const play = (to: number) => {
    for (let t = Math.ceil(media.currentTime); t <= to; t++) {
      media.currentTime = t;
      media.dispatchEvent(new Event('timeupdate'));
    }
  };
  const seek = (to: number, timeupdateWhileSeeking = false) => {
    media.dispatchEvent(new Event('seeking'));
    media.currentTime = to;
    if (timeupdateWhileSeeking) media.dispatchEvent(new Event('timeupdate'));
    media.dispatchEvent(new Event('seeked'));
  };
  const beacons = () =>
    fetchMock.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.mode === 'no-cors')
      .map(([url]) => String(url).replace('https://t.test/', ''));
  return { strategy, bus, media, play, seek, beacons };
}

const fromList = (list: SsaiAvailList) => jest.fn(async () => list);

describe('SSAI client-side tracking', () => {
  test('fires every beacon once, in timeline order, as playback crosses it', async () => {
    const fetch = fromList({ avails: [avail('x', 10)] });
    const s = setup({ fetch });
    await flush();
    expect(fetch).toHaveBeenCalledWith({ src: SRC });

    s.play(9);
    expect(s.beacons()).toEqual([]);
    s.play(50);
    expect(s.beacons()).toEqual([
      'x/breakStart',
      'x/a/impression',
      'x/a/start',
      'x/a/firstQuartile',
      'x/a/midpoint',
      'x/a/thirdQuartile',
      'x/a/complete',
      'x/b/impression',
      'x/b/start',
      'x/b/firstQuartile',
      'x/b/midpoint',
      'x/b/thirdQuartile',
      'x/breakEnd',
      'x/b/complete',
    ]);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init).toMatchObject({ mode: 'no-cors', keepalive: true, credentials: 'include' });
  });

  test('a seek inside an ad marks the quartiles it jumped over as passed', async () => {
    const s = setup({ fetch: fromList({ avails: [avail('x', 10)] }) });
    await flush();
    s.play(11);
    s.seek(20); // past firstQuartile (14) and midpoint (18)
    s.play(26);
    expect(s.beacons()).toEqual([
      'x/breakStart',
      'x/a/impression',
      'x/a/start',
      'x/a/thirdQuartile',
      'x/a/complete',
      'x/b/impression',
      'x/b/start',
    ]);
  });

  test('an ad left early by a seek is not complete, even when replayed later', async () => {
    const s = setup({ fetch: fromList({ avails: [avail('x', 10)] }) });
    await flush();
    s.play(15);
    s.seek(2); // backwards, out of the avail
    s.play(60);
    expect(s.beacons()).toEqual(['x/breakStart', 'x/a/impression', 'x/a/start', 'x/a/firstQuartile']);
  });

  test('a seek out of the avail forward fires nothing for it', async () => {
    const s = setup({ fetch: fromList({ avails: [avail('x', 10)] }) });
    await flush();
    s.play(12);
    s.seek(60);
    s.play(62);
    s.seek(0);
    s.play(70);
    expect(s.beacons()).toEqual(['x/breakStart', 'x/a/impression', 'x/a/start']);
  });

  test('an avail already seen does not report again on seek back', async () => {
    const s = setup({ fetch: fromList({ avails: [avail('x', 10)] }) });
    await flush();
    s.play(50);
    const fired = s.beacons().length;
    s.seek(5);
    s.play(50);
    expect(s.beacons()).toHaveLength(fired);
  });

  test('seeking into the middle of an ad fires only what playback then crosses', async () => {
    const s = setup({ fetch: fromList({ avails: [avail('x', 10)] }) });
    await flush();
    s.play(3);
    s.seek(31); // ad b spans 26–42; its impression/start (26) and firstQuartile (30) are passed
    s.play(45);
    expect(s.beacons()).toEqual(['x/b/midpoint', 'x/b/thirdQuartile', 'x/breakEnd', 'x/b/complete']);
  });

  test('timeupdate fired during a seek does not fire the beacons it jumps over', async () => {
    const s = setup({ fetch: fromList({ avails: [avail('x', 10)] }) });
    await flush();
    s.play(2);
    s.seek(45, true);
    s.play(46);
    expect(s.beacons()).toEqual([]);
  });

  test('event startTime overrides the derived time; malformed entries are dropped', async () => {
    const list = {
      avails: [
        {
          id: 'x',
          startTime: 10,
          duration: 10,
          ads: [
            {
              startTime: 10,
              duration: 10,
              trackingEvents: [
                { event: 'impression', beaconUrls: ['https://t.test/late-impression'], startTime: 12 },
                { event: 'progress', beaconUrls: ['https://t.test/custom'], startTime: 15 },
                { event: 'progress', beaconUrls: ['https://t.test/no-time'] },
                { event: 'complete', beaconUrls: 'not-an-array' },
                null,
                { event: 'start', beaconUrls: ['', 'https://t.test/start'] },
              ],
            },
            { startTime: 'nope', duration: 5, trackingEvents: events('bad') },
          ],
        },
        { id: 'y', startTime: null, duration: 5, ads: [] },
        null,
      ],
    } as unknown as SsaiAvailList;
    const s = setup({ fetch: fromList(list) });
    await flush();
    s.play(30);
    expect(s.beacons()).toEqual(['start', 'late-impression', 'custom']);
  });

  test('url: fetches the tracking JSON from a string or a function of the source', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      Promise.resolve(
        init?.mode === 'no-cors'
          ? { ok: true }
          : { ok: true, json: async () => (url.includes('track') ? { avails: [avail('u', 1)] } : {}) }
      )
    );
    const s = setup({ url: ({ src }) => `https://stitcher.test/track?src=${encodeURIComponent(src)}` });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith(`https://stitcher.test/track?src=${encodeURIComponent(SRC)}`);
    s.play(2);
    expect(s.beacons()).toEqual(['u/breakStart', 'u/a/impression', 'u/a/start']);

    fetchMock.mockClear();
    setup({ url: 'https://stitcher.test/track' });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('https://stitcher.test/track');
  });

  test('url: an empty URL, a failed response or a rejected request tracks nothing', async () => {
    const empty = setup({ url: () => '' });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    empty.play(50);
    expect(empty.beacons()).toEqual([]);

    fetchMock.mockResolvedValueOnce({ ok: false });
    const bad = setup({ url: 'https://stitcher.test/track' });
    await flush();
    bad.play(50);
    expect(bad.beacons()).toEqual([]);

    const rejected = setup({ fetch: jest.fn(() => Promise.reject(new Error('down'))) });
    await flush();
    rejected.play(50);
    expect(rejected.beacons()).toEqual([]);
  });

  test('a failed beacon request is swallowed', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) =>
      init?.mode === 'no-cors' ? Promise.reject(new TypeError('blocked')) : Promise.resolve({ ok: true })
    );
    const s = setup({ fetch: fromList({ avails: [avail('x', 1)] }) });
    await flush();
    expect(() => s.play(3)).not.toThrow();
    await flush();
    expect(s.beacons().length).toBeGreaterThan(0);
  });

  test('refreshInterval re-fetches for live and merges without firing twice', async () => {
    jest.useFakeTimers();
    const fetch = jest
      .fn<Promise<SsaiAvailList>, [{ src: string }]>()
      .mockResolvedValueOnce({ avails: [avail('x', 1)] })
      .mockResolvedValue({ avails: [avail('x', 1), avail('y', 40)] });
    const s = setup({ fetch, refreshInterval: 10 });
    await flush();
    s.play(5);
    const before = s.beacons();
    expect(before).toContain('x/a/impression');

    jest.advanceTimersByTime(10_000);
    await flush();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(s.beacons()).toEqual(before);

    s.play(41);
    expect(s.beacons()).toContain('y/a/impression');
    expect(s.beacons().filter((b) => b === 'x/a/impression')).toHaveLength(1);
  });

  test('metadata arriving after playback crossed an avail still fires it (live)', async () => {
    let resolve!: (l: SsaiAvailList) => void;
    const s = setup({ fetch: jest.fn(() => new Promise<SsaiAvailList>((r) => (resolve = r))) });
    s.play(12);
    resolve({ avails: [avail('x', 10)] });
    await flush();
    expect(s.beacons()).toEqual(['x/breakStart', 'x/a/impression', 'x/a/start']);
  });

  test('source:set restarts tracking and ignores the old source’s late response', async () => {
    let resolveOld!: (l: SsaiAvailList) => void;
    const fetch = jest
      .fn<Promise<SsaiAvailList>, [{ src: string }]>()
      .mockImplementationOnce(() => new Promise((r) => (resolveOld = r)))
      .mockResolvedValue({ avails: [avail('new', 1)] });
    const s = setup({ fetch });
    s.bus.emit('source:set', 'https://example.com/other.m3u8');
    expect(fetch).toHaveBeenLastCalledWith({ src: 'https://example.com/other.m3u8' });
    resolveOld({ avails: [avail('old', 1)] });
    await flush();
    s.play(3);
    expect(s.beacons()).toEqual(['new/breakStart', 'new/a/impression', 'new/a/start']);
  });

  test('no source yet: nothing is fetched until source:set', async () => {
    const fetch = fromList({ avails: [] });
    const s = setup({ fetch }, '');
    expect(fetch).not.toHaveBeenCalled();
    s.bus.emit('source:set', '');
    expect(fetch).not.toHaveBeenCalled();
  });

  test('destroy stops the refresh timer', async () => {
    jest.useFakeTimers();
    const fetch = fromList({ avails: [] });
    const s = setup({ fetch, refreshInterval: 5 });
    await flush();
    s.strategy.destroy();
    jest.advanceTimersByTime(30_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('without ssai.tracking nothing is fetched', async () => {
    const s = setup(undefined);
    await flush();
    s.play(50);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

test('a pre-roll at 0 is reported although the first timeupdate comes later', async () => {
  const { media } = setup({ fetch: async () => ({ avails: [avail('pre', 0)] }) });
  await flush();
  media.currentTime = 0.21;
  media.dispatchEvent(new Event('timeupdate'));
  const urls = fetchMock.mock.calls.map(([url]) => url);
  expect(urls).toContain('https://t.test/pre/a/impression');
  expect(urls).toContain('https://t.test/pre/breakStart');
});

test.each([[[30.2]], [[29, 30.2]]])(
  'metadata arriving after seeks to %j made before playback waits for it',
  async (seeks) => {
    let resolve!: (l: SsaiAvailList) => void;
    const s = setup({ fetch: jest.fn(() => new Promise<SsaiAvailList>((r) => (resolve = r))) });
    seeks.forEach((to) => s.seek(to));
    resolve({ avails: [avail('x', 30)] });
    await flush();
    expect(s.beacons()).toEqual([]);

    s.media.dispatchEvent(new Event('playing'));
    s.media.currentTime = 30.4;
    s.media.dispatchEvent(new Event('timeupdate'));
    expect(s.beacons()).toEqual(['x/breakStart', 'x/a/impression', 'x/a/start']);
  }
);
