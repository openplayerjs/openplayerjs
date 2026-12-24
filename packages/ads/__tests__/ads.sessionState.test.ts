/** @jest-environment jsdom */

import type { AdsPluginConfig, SsaiTrackingConfig } from '../src/types';
import { SsaiBeaconTracker } from '../src/strategies/ssai-tracking';
import { adVideo, flush, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { trackerInstances, vastGetMock, vastParseMock } from './mocks/vast-client';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vastGetMock.mockReset();
  vastParseMock.mockReset();
  trackerInstances.length = 0;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.restoreAllMocks();
});

test('breaks with different inline VAST and no id both play', async () => {
  vastParseMock.mockResolvedValue(linearVast());
  const inline = (id: number) => ({
    at: 'preroll' as const,
    source: { type: 'VAST' as const, src: `<VAST version="3.0"><Ad id="${id}"/></VAST>` },
  });
  const t = setupAds({ breaks: [inline(1), inline(2)] });
  t.bus.emit('cmd:play');
  await flush();
  await t.endAd();
  expect(vastParseMock).toHaveBeenCalledTimes(2);
  const ids = t.payloads('ads:break:start').map((b) => (b as { id: string }).id);
  expect(new Set(ids).size).toBe(2);
});

describe('interstitial options', () => {
  type Interstitial = { onInterstitial?: (event: unknown) => void };
  const eventSink = jest.fn();
  const labels = { advertisement: 'Anuncio' };

  test.each<[string, AdsPluginConfig]>([
    ['the top level', { eventSink, labels }],
    ['csai', { csai: { eventSink, labels } }],
    ['hybrid', { adDelivery: 'hybrid', hybrid: { scteSource: {}, resolveScteUrl: () => null, eventSink, labels } }],
    ['ssai', { adDelivery: 'ssai', ssai: { eventSink }, labels }],
  ])('are read from %s', async (_where, config) => {
    eventSink.mockClear();
    Object.defineProperty(HTMLMediaElement.prototype, 'textTracks', {
      configurable: true,
      get: () => Object.assign([], { addEventListener: () => undefined, removeEventListener: () => undefined }),
    });
    const engine: Interstitial = {};
    const t = setupAds(config, { getPlugin: () => engine });
    await flush();
    engine.onInterstitial?.({ type: 'start', id: 'i', startTime: 0, duration: 5, assetCount: 1, restrictions: {} });
    engine.onInterstitial?.({ type: 'asset:error', id: 'i', index: -1, message: 'failed' });

    expect(eventSink).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', breakId: 'i' }));
    const { interstitialBridge } = t.plugin as unknown as { interstitialBridge: { deps: { label: string } } };
    expect(interstitialBridge.deps.label).toBe('Anuncio');
  });
});

describe('volume after an ad whose media failed', () => {
  test('still follows the player in the next ad', async () => {
    const [ad] = linearVast().ads;
    vastGetMock.mockResolvedValue({ ads: [1, 2].map((sequence) => ({ ...ad, id: `ad-${sequence}`, sequence })) });
    const t = setupAds({ breaks: [] }, { userInteracted: true });
    jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementationOnce(function (this: HTMLMediaElement) {
      this.dispatchEvent(new Event('error'));
      return Promise.reject(Object.assign(new Error('no source'), { name: 'NotSupportedError' }));
    });
    void t.plugin.playAds('https://ads.test/pod');
    await flush();
    expect(adVideo()?.muted).toBe(false);
    t.bus.emit('cmd:setVolume', 0.3);
    expect(adVideo()?.volume).toBeCloseTo(0.3);
  });
});

describe('screen reader announcements', () => {
  const labels = { advertisement: 'Anuncio', adEnded: 'Fin del anuncio' };
  const status = () => document.querySelector('.op-ads__sr-announcer[role="status"]')?.textContent;

  test('linear ads announce their start and end with the labels', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const t = setupAds({ breaks: [], labels });
    void t.plugin.playAds('https://ads.test/linear');
    await flush();
    expect(status()).toBe('Anuncio');
    await t.endAd();
    expect(status()).toBe('Fin del anuncio');

    t.plugin.destroy();
    expect(document.querySelector('.op-ads__sr-announcer')).toBeNull();
  });

  test('non-linear ads use the label too', async () => {
    vastGetMock.mockResolvedValue(nonLinearVast());
    const t = setupAds({ breaks: [], labels });
    void t.plugin.playAds('https://ads.test/banner');
    await flush();
    expect(status()).toBe('Anuncio');
    expect(document.querySelectorAll('.op-ads__sr-announcer')).toHaveLength(1);
  });

  test('non-linear ads announce their end', async () => {
    jest.useFakeTimers();
    try {
      vastGetMock.mockResolvedValue(nonLinearVast());
      const t = setupAds({ labels, nonLinearMaxDuration: 1 });
      void t.plugin.playAds('https://ads.test/nonlinear');
      await jest.advanceTimersByTimeAsync(0);
      expect(status()).toBe('Anuncio');
      await jest.advanceTimersByTimeAsync(2000);
      expect(status()).toBe('Fin del anuncio');
    } finally {
      jest.useRealTimers();
    }
  });

  test('a new source clears the announcement', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const t = setupAds({ breaks: [] });
    void t.plugin.playAds('https://ads.test/linear');
    await flush();
    expect(status()).toBe('Advertisement');
    t.bus.emit('source:set', 'next.mp4');
    expect(status()).toBe('');
  });
});

test('the caption choice of an earlier source is not restored after the next ad', async () => {
  const track = (language: string, mode: string) => ({ kind: 'captions', language, label: language, mode });
  const tracks = [track('en', 'showing'), track('es', 'disabled')];
  Object.defineProperty(HTMLMediaElement.prototype, 'textTracks', { configurable: true, get: () => tracks });
  vastGetMock.mockResolvedValue(linearVast());
  const t = setupAds({ breaks: [] });
  void t.plugin.playAds('https://ads.test/1');
  await flush();

  t.bus.emit('source:set', 'next.mp4');
  tracks[0].mode = 'disabled';
  tracks[1].mode = 'showing';
  await flush();
  void t.plugin.playAds('https://ads.test/2');
  await flush();
  await t.endAd();
  expect(tracks.map((x) => x.mode)).toEqual(['disabled', 'showing']);
});

test('an SSAI ad that runs twice in an avail sends its beacons twice', async () => {
  const request = jest.fn(async () => ({}));
  globalThis.fetch = request as unknown as typeof fetch;
  const ad = (startTime: number) => ({
    id: 'house',
    startTime,
    duration: 10,
    trackingEvents: [{ event: 'impression', beaconUrls: [`https://ads.test/${startTime}`] }],
  });
  const avails = [{ id: 'avail', startTime: 0, duration: 20, ads: [ad(0), ad(10)] }];
  const tracker = new SsaiBeaconTracker({ fetch: async () => ({ avails }) } as unknown as SsaiTrackingConfig);
  tracker.load('content.m3u8');
  await flush();
  for (let i = 0; i < 20; i++) tracker.onTimeUpdate(i + 0.2);
  expect((request.mock.calls as unknown[][]).map((c) => c[0])).toEqual(['https://ads.test/0', 'https://ads.test/10']);
});

test('a SIMID creative is told of a percentage skip offset', async () => {
  vastGetMock.mockResolvedValue(
    linearVast(undefined, {
      skipOffset: '50%',
      interactiveCreativeFile: { apiFramework: 'SIMID', fileURL: 'https://ads.test/simid.html' },
    })
  );
  const t = setupAds({ breaks: [] });
  void t.plugin.playAds('https://ads.test/linear');
  await flush();
  const frame = document.querySelector('iframe')?.contentWindow as Window;
  const post = jest.spyOn(frame, 'postMessage').mockImplementation(() => undefined);
  window.dispatchEvent(
    new MessageEvent('message', { data: { type: 'createSession', sessionId: 's', messageId: 0 }, source: frame })
  );
  type Init = { type: string; args: { environmentData: { skippableState: string } } };
  const messages = (post.mock.calls as unknown[][]).map((c) => c[0] as Init);
  const init = messages.find((m) => m.type.endsWith(':init'));
  expect(init?.args.environmentData.skippableState).toBe('playerHandles');
});
