/** @jest-environment jsdom */

import { Core } from '@openplayerjs/core';
import { AdsPlugin } from '../src/ads';
import { isNetworkError } from '../src/ad-tag';
import type { AdsPluginConfig, AdTagResolverContext } from '../src/types';
import { vastGetMock } from './mocks/vast-client';

const SRC = 'https://ads.example.com/vast';
const HOUSE = 'https://cdn.example.com/house.xml';
const houseFallback = {
  mode: 'custom' as const,
  breaks: [{ at: 'preroll' as const, source: { type: 'VAST' as const, src: HOUSE } }],
};
const blocked = () => new Error('TypeError: Failed to fetch');

async function flush(n = 60) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

function makePlayer(config: AdsPluginConfig) {
  const video = document.createElement('video');
  // jsdom's TextTrackList has no addEventListener, which the SSAI strategy needs.
  Object.defineProperty(video, 'textTracks', {
    configurable: true,
    value: Object.assign([], { addEventListener: jest.fn(), removeEventListener: jest.fn() }),
  });
  document.body.appendChild(video);
  const plugin = new AdsPlugin(config);
  const core = new Core(video, { plugins: [plugin] });
  const errors: unknown[] = [];
  core.events.on('ads:error', (e) => errors.push(e));
  return { core, plugin, errors };
}

const requested = () => vastGetMock.mock.calls.map((call) => call[0]);

beforeEach(() => {
  vastGetMock.mockReset();
  document.body.innerHTML = '';
  (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(async () => {
    throw new TypeError('Failed to fetch');
  });
});

describe('isNetworkError: vast-client re-wraps the browser fetch error', () => {
  test.each([
    'TypeError: Failed to fetch',
    'TypeError: NetworkError when attempting to fetch resource.',
    'TypeError: Load failed',
  ])('recognizes "%s"', (message) => {
    expect(isNetworkError(new Error(message))).toBe(true);
  });

  test('an HTTP error response is not a network error', () => {
    expect(isNetworkError(new Error('Error: URLHandler: Not Found (404)'))).toBe(false);
  });
});

describe('custom fallback', () => {
  test.each([
    ['midroll', 30],
    ['postroll', 'postroll'],
  ] as const)('plays the house ad when a %s is blocked', async (kind, at) => {
    vastGetMock.mockRejectedValueOnce(blocked()).mockReturnValue(new Promise(() => undefined));
    const { plugin } = makePlayer({ adBlockerFallback: houseFallback });

    void plugin.startBreak({ id: 'main', at, source: { type: 'VAST', src: SRC } }, kind);
    await flush();

    expect(requested()).toEqual([SRC, HOUSE]);
  });

  test('a blocked house ad is reported as an error, not retried', async () => {
    vastGetMock.mockRejectedValue(blocked());
    const { plugin, errors } = makePlayer({ adBlockerFallback: houseFallback });

    void plugin.startBreak({ id: 'main', at: 30, source: { type: 'VAST', src: SRC } }, 'midroll');
    await flush();

    expect(requested()).toEqual([SRC, HOUSE]);
    expect(errors).toHaveLength(1);
  });
});

describe('ssai fallback', () => {
  test('stops requesting client-side ads, including the rest of the schedule', async () => {
    vastGetMock.mockRejectedValue(blocked());
    const { core, plugin } = makePlayer({
      adBlockerFallback: { mode: 'ssai' },
      breaks: [
        { id: 'a', at: 'preroll', source: { type: 'VAST', src: SRC } },
        { id: 'b', at: 'preroll', source: { type: 'VAST', src: `${SRC}?second` } },
      ],
    });
    const fallbacks: unknown[] = [];
    core.events.on('ads:adblocker:ssai_fallback', (e) => fallbacks.push(e));

    core.events.emit('cmd:play');
    await flush();

    expect(requested()).toEqual([SRC]);
    expect(fallbacks).toEqual([{ break: expect.objectContaining({ id: 'a', kind: 'preroll' }) }]);
    await expect(plugin.playAds(SRC)).resolves.toBe(false);
  });
});

describe('ad tag hooks', () => {
  test('a resolver that returns "" skips the break without an error or ad-blocker fallback', async () => {
    const { plugin, errors } = makePlayer({ adTagResolver: () => '', adBlockerFallback: houseFallback });

    await expect(plugin.playAds(SRC)).resolves.toBe(false);

    expect(vastGetMock).not.toHaveBeenCalled();
    expect(errors).toHaveLength(0);
  });

  test('a TypeError thrown by a hook is an error, not a blocked request', async () => {
    const { plugin, errors } = makePlayer({
      adTagResolver: () => Promise.reject(new TypeError('boom')),
      adBlockerFallback: houseFallback,
    });

    await plugin.playAds(SRC);

    expect(vastGetMock).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
  });

  test('the raw XML fallback fetches the rewritten tag, not the original', async () => {
    vastGetMock.mockRejectedValue(new Error('parse failed'));
    const { plugin } = makePlayer({ targeting: { site: 'news' } });

    await plugin.playAds(SRC);

    expect(globalThis.fetch).toHaveBeenCalledWith(`${SRC}?site=news`);
  });

  test('a waterfall source gets the break timing in the resolver context', async () => {
    vastGetMock.mockRejectedValue(new Error('no ads'));
    const contexts: AdTagResolverContext[] = [];
    const { plugin } = makePlayer({
      adTagResolver: (ctx) => {
        contexts.push(ctx);
        return ctx.url;
      },
    });
    const source = { type: 'VAST' as const, src: SRC };

    void plugin.startBreak({ id: 'main', at: 30, sources: [source, source] }, 'midroll');
    await flush();

    expect(contexts.map((c) => c.at)).toEqual([30, 30]);
  });
});
