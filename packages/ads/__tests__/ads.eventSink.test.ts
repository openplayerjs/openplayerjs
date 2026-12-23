/** @jest-environment jsdom */

/** `eventSink` and event payloads for client-side ads, and where CSAI options are read from. */

import type { AdLifecycleEvent, ScteSource } from '../src/types';
import { adVideo, flush, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { trackerInstances, vastGetMock } from './mocks/vast-client';

function nn<T>(v: T | null | undefined): T {
  if (v == null) throw new Error('Expected value to be non-null');
  return v;
}

beforeEach(() => {
  vastGetMock.mockReset();
  trackerInstances.length = 0;
});

afterEach(() => {
  document.body.innerHTML = '';
});

async function startAd(creative: Record<string, unknown> = {}) {
  vastGetMock.mockResolvedValueOnce(linearVast(undefined, creative));
  const sink = jest.fn<void, [AdLifecycleEvent]>();
  const t = setupAds({ csai: { breaks: [], eventSink: sink } });
  void t.plugin.playAds('https://ads.test/tag');
  await flush();
  const ad = nn(adVideo());
  Object.defineProperty(ad, 'duration', { value: 10, configurable: true });
  ad.dispatchEvent(new Event('playing'));
  return { ...t, ad, sink, types: () => sink.mock.calls.map(([e]) => e.type) };
}

describe('eventSink', () => {
  test('receives the lifecycle of a client-side ad', async () => {
    const t = await startAd();
    t.ad.currentTime = 10;
    t.ad.dispatchEvent(new Event('timeupdate'));
    await t.endAd();

    expect(t.types()).toEqual(['request', 'impression', 'quartile', 'quartile', 'quartile', 'quartile', 'complete']);
    expect(t.sink.mock.calls[0][0]).toMatchObject({
      breakId: 'manual',
      metadata: { url: 'https://ads.test/tag' },
    });
    expect(t.sink.mock.calls[2][0]).toMatchObject({
      breakId: 'manual',
      adId: 'linear-ad',
      elapsedSec: 10,
      metadata: { quartile: 25 },
    });
  });

  test('a skipped ad is a skip, not a complete', async () => {
    const t = await startAd();
    t.plugin.requestSkip('api');
    await flush();
    expect(t.types()).toEqual(['request', 'impression', 'skip']);
  });

  test('a failed ad is an error, not a complete', async () => {
    const t = await startAd();
    t.ad.dispatchEvent(new Event('error'));
    await flush();
    expect(t.types()).toEqual(['request', 'impression', 'error']);
  });

  test('a sink that throws does not stop the ad', async () => {
    vastGetMock.mockResolvedValueOnce(nonLinearVast());
    const t = setupAds({
      breaks: [],
      eventSink: () => {
        throw new Error('analytics down');
      },
    });
    await expect(t.plugin.playAds('https://ads.test/tag')).resolves.toBe(true);
  });
});

describe('ad event payloads', () => {
  test('ads:clickthrough carries the URL string', async () => {
    jest.spyOn(window, 'open').mockReturnValue(null);
    const t = await startAd({ videoClickThroughURLTemplate: { id: 'c', url: 'https://advertiser.test/' } });
    t.ad.dispatchEvent(new MouseEvent('click', { cancelable: true }));
    expect(t.payloads('ads:clickthrough')).toEqual([
      { break: { id: 'manual', kind: 'manual' }, url: 'https://advertiser.test/' },
    ]);
  });

  test('media that fails to play emits ads:error', async () => {
    const t = await startAd();
    t.ad.dispatchEvent(new Event('error'));
    await flush();
    expect(t.payloads('ads:error')).toEqual([{ reason: 'media_error', message: 'Ad media failed' }]);
  });

  test('media events after a skip are not reported while the SIMID creative unloads', async () => {
    const t = await startAd({
      skipDelay: 0,
      interactiveCreativeFile: { apiFramework: 'SIMID', type: 'text/html', fileURL: 'https://creative.test/s.html' },
    });
    const source = nn(document.querySelector('iframe')).contentWindow;
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'createSession', sessionId: 's', messageId: 0 }, source })
    );
    t.plugin.requestSkip('button');
    t.clear();
    for (const type of ['timeupdate', 'pause']) t.ad.dispatchEvent(new Event(type));

    const tracker = trackerInstances[trackerInstances.length - 1];
    expect(tracker.skip).toHaveBeenCalledTimes(1);
    expect(tracker.complete).not.toHaveBeenCalled();
    expect(tracker.track).not.toHaveBeenCalled();
    expect(t.names()).toEqual([]);
  });
});

describe('CSAI options inside `hybrid`', () => {
  const required = { scteSource: {}, resolveScteUrl: () => null };
  const resolved = (plugin: unknown) =>
    (plugin as { csai: { cfg: { labels: { skip?: string }; resumeContent: boolean } } }).csai.cfg;

  test('are used, over the csai and top-level ones', () => {
    const { plugin } = setupAds({
      adDelivery: 'hybrid',
      labels: { skip: 'top' },
      csai: { labels: { skip: 'csai' }, resumeContent: false },
      hybrid: {
        ...required,
        labels: { skip: 'hybrid' },
        breaks: [{ at: 'preroll', source: { type: 'VAST', src: 'https://ads.test/p' } }],
      },
    });
    expect(plugin.resolvedBreaks).toHaveLength(1);
    expect(resolved(plugin)).toMatchObject({ labels: { skip: 'hybrid' }, resumeContent: false });
  });

  test('are ignored when another delivery mode is chosen', () => {
    const { plugin } = setupAds({ adDelivery: 'csai', hybrid: { ...required, labels: { skip: 'hybrid' } } });
    expect(resolved(plugin).labels.skip).toBeUndefined();
  });
});

test('a resolveScteUrl that fails is an error of its own cue, not of the break before it', async () => {
  const sink = jest.fn<void, [AdLifecycleEvent]>();
  const scteSource: ScteSource = {};
  const resolveScteUrl = jest
    .fn<Promise<string>, []>()
    .mockResolvedValueOnce('https://ads.test/ok')
    .mockRejectedValueOnce(new Error('decision service down'));
  vastGetMock.mockResolvedValue(linearVast());
  const t = setupAds({ adDelivery: 'hybrid', hybrid: { scteSource, resolveScteUrl, eventSink: sink } });
  scteSource.onCue?.({ id: 'a', scte35Out: '' });
  await flush();
  await t.endAd();
  sink.mockClear();

  scteSource.onCue?.({ id: 'b', scte35Out: '' });
  await flush();
  expect(t.payloads('ads:error')).toEqual([expect.objectContaining({ message: 'decision service down' })]);
  expect(sink.mock.calls.map(([e]) => e)).toEqual([
    expect.objectContaining({
      type: 'error',
      breakId: 'b',
      metadata: expect.objectContaining({ message: 'decision service down' }),
    }),
  ]);
});

test('an ad started from the ads:error of a failed cue is reported under its own break', async () => {
  const sink = jest.fn<void, [AdLifecycleEvent]>();
  const scteSource: ScteSource = {};
  const resolveScteUrl = () => Promise.reject(new Error('decision service down'));
  vastGetMock.mockResolvedValue(linearVast());
  const t = setupAds({ adDelivery: 'hybrid', hybrid: { scteSource, resolveScteUrl, eventSink: sink } });
  t.bus.on('ads:error', () => void t.plugin.playAds('https://ads.test/house'));
  scteSource.onCue?.({ id: 'cue', scte35Out: '' });
  await flush();
  expect(await t.endAd()).toBe(true);

  const entries = sink.mock.calls.map(([e]) => `${e.type}:${e.breakId}`);
  expect(entries).toEqual(['error:cue', 'request:manual', 'complete:manual']);
});
