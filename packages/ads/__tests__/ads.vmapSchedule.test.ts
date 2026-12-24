/** @jest-environment jsdom */

import type { AdsPlugin } from '../src/ads';
import type { AdsBreakConfig, AdsPluginConfig } from '../src/types';
import { adVideo, flush, linearVast, setupAds } from './mocks/harness';
import { trackerInstances, vastGetMock } from './mocks/vast-client';
import VMAP from './mocks/vmap';

const vmapMock = VMAP as unknown as { __breaks: unknown[] };
const schedule = (plugin: AdsPlugin) => (plugin as unknown as { resolvedBreaks: AdsBreakConfig[] }).resolvedBreaks;

type AdBreak = { offset: string; type?: string; id: string };
const vmap = (...breaks: AdBreak[]) =>
  `<VMAP>${breaks
    .map(
      ({ offset, type = 'linear', id }) =>
        `<AdBreak timeOffset="${offset}" breakType="${type}" breakId="${id}"><AdSource>` +
        `<AdTagURI>https://ads.test/${id}</AdTagURI></AdSource></AdBreak>`
    )
    .join('')}</VMAP>`;

const originalFetch = globalThis.fetch;
const respondWith = (text: string) => {
  globalThis.fetch = jest.fn(async () => ({ ok: true, text: async () => text })) as unknown as typeof fetch;
};

beforeEach(() => {
  vastGetMock.mockReset();
  vmapMock.__breaks = [];
  trackerInstances.length = 0;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('VMAP schedule', () => {
  test('an inline document keeps its breaks when it is parsed right away', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const src = vmap({ offset: 'start', id: 'pre' }, { offset: '00:00:10', id: 'mid' });
    const t = setupAds({ sources: [{ type: 'VMAP', src }] });
    await flush();
    expect(schedule(t.plugin).map((b) => b.at)).toEqual(['preroll', 10]);

    t.bus.emit('cmd:play');
    await flush();
    expect(vastGetMock.mock.calls[0][0]).toBe('https://ads.test/pre');
  });

  test.each([
    ['linear,nonlinear', 'VAST'],
    ['nonlinear, linear', 'NONLINEAR'],
    ['display,linear', 'VAST'],
  ])('a break that allows "%s" is scheduled as %s', async (type, expected) => {
    respondWith(vmap({ offset: '00:00:10', type, id: 'mid' }));
    const t = setupAds({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }] });
    await flush();
    expect(schedule(t.plugin).map((b) => b.source?.type)).toEqual([expected]);
  });

  test('the types are read the same from the library', async () => {
    const adSource = { adTagURI: { uri: 'https://ads.test/x' } };
    vmapMock.__breaks = [
      { breakId: 'a', timeOffset: '00:00:10', breakType: 'linear,nonlinear', adSource },
      { breakId: 'b', timeOffset: '00:00:20', breakType: 'display', adSource },
      { breakId: 'c', timeOffset: '#2', breakType: 'linear', adSource },
    ];
    respondWith('<VMAP/>');
    const t = setupAds({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }] });
    await flush();
    expect(schedule(t.plugin).map((b) => [b.at, b.source?.type])).toEqual([[10, 'VAST']]);
  });

  test('a break at an ad position (#n) is skipped, not played as a pre-roll', async () => {
    respondWith(vmap({ offset: '#2', id: 'second' }, { offset: '00:00:10', id: 'mid' }));
    const t = setupAds({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }] });
    await flush();
    expect(schedule(t.plugin).map((b) => b.at)).toEqual([10]);
  });

  test('a VMAP source in a break is skipped, and the next source of its waterfall plays', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const vmapSource = { type: 'VMAP' as const, src: 'https://ads.test/vmap' };
    const t = setupAds({
      breaks: [
        { id: 'only-vmap', at: 'preroll', source: vmapSource },
        { id: 'waterfall', at: 'preroll', sources: [vmapSource, { type: 'VAST', src: 'https://ads.test/vast' }] },
      ],
    });
    t.bus.emit('cmd:play');
    await flush();
    expect(vastGetMock.mock.calls.map((c) => c[0])).toEqual(['https://ads.test/vast']);
  });
});

describe('blocked VMAP request', () => {
  const blocked = (config: AdsPluginConfig) => {
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    Object.defineProperty(HTMLMediaElement.prototype, 'textTracks', {
      configurable: true,
      get: () => Object.assign([], { addEventListener: () => undefined, removeEventListener: () => undefined }),
    });
    return setupAds({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }], ...config });
  };

  test('the SSAI fallback starts the content the viewer asked for', async () => {
    const t = blocked({ adBlockerFallback: { mode: 'ssai' } });
    t.bus.emit('cmd:play');
    await flush();
    expect(t.payloads('ads:adblocker:ssai_fallback')).toHaveLength(1);
    expect(t.commands()).toEqual(['cmd:play', 'cmd:play']);
  });

  test('the SSAI fallback leaves content nobody played alone', async () => {
    const t = blocked({ adBlockerFallback: { mode: 'ssai' } });
    await flush();
    expect(t.payloads('ads:adblocker:ssai_fallback')).toHaveLength(1);
    expect(t.commands()).toEqual([]);
  });
});

describe('autoPlayOnReady', () => {
  const breaks: AdsBreakConfig[] = [
    { id: 'pre', at: 'preroll', source: { type: 'VAST', src: 'https://ads.test/pre' } },
  ];

  test('plays the pre-roll once the source loads, once per source', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const t = setupAds({ breaks, autoPlayOnReady: true });
    t.bus.emit('loadstart');
    await flush();
    expect(adVideo()).not.toBeNull();
    t.bus.emit('loadstart');
    await t.endAd();
    expect(vastGetMock).toHaveBeenCalledTimes(1);
    expect(t.commands().at(-1)).toBe('cmd:play');

    t.bus.emit('source:set', 'next.mp4');
    t.bus.emit('loadstart');
    await flush();
    expect(vastGetMock).toHaveBeenCalledTimes(2);
  });

  test('waits for the VMAP schedule', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    respondWith(vmap({ offset: 'start', id: 'pre' }));
    const t = setupAds({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }], autoPlayOnReady: true });
    t.bus.emit('loadstart');
    await flush();
    expect(vastGetMock.mock.calls[0]?.[0]).toBe('https://ads.test/pre');
  });

  test('is off by default', async () => {
    const t = setupAds({ breaks });
    t.bus.emit('loadstart');
    await flush();
    expect(vastGetMock).not.toHaveBeenCalled();
  });
});
