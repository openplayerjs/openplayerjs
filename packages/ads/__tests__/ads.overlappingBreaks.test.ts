/** @jest-environment jsdom */

import type { AdLifecycleEvent, AdsBreakConfig, ScteOutCue, ScteSource } from '../src/types';
import { adVideo, flush, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { trackerInstances, vastGetMock } from './mocks/vast-client';

const deferred = () => {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const midroll = (id: string, at = 5): AdsBreakConfig => ({
  id,
  at,
  source: { type: 'VAST', src: `https://ads.test/${id}` },
});
const requests = () => vastGetMock.mock.calls.map((c) => c[0]);
const failMedia = async () => {
  adVideo()?.dispatchEvent(new Event('error'));
  await flush();
};
const recordingSink = () => {
  const entries: AdLifecycleEvent[] = [];
  return { entries, eventSink: (e: AdLifecycleEvent) => void entries.push(e) };
};

beforeEach(() => {
  vastGetMock.mockReset();
  trackerInstances.length = 0;
});

afterEach(() => jest.restoreAllMocks());

describe('two ad requests loading at once', () => {
  const overlap = async () => {
    const first = deferred();
    const late = deferred();
    vastGetMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(late.promise).mockResolvedValue(linearVast());
    const { entries, eventSink } = recordingSink();
    const t = setupAds({ breaks: [midroll('mid'), midroll('later', 50)], eventSink });
    await t.contentAt(5);
    const manual = t.plugin.playAds('https://ads.test/manual');
    await flush();
    first.resolve(linearVast());
    await flush();
    const ad = adVideo();
    expect(ad).not.toBeNull();
    t.clear();
    return { ...t, late, manual, ad, entries };
  };

  test.each([
    ['linear', () => linearVast('https://ads.test/2.mp4')],
    ['non-linear', () => nonLinearVast()],
    ['empty', () => ({ ads: [] })],
  ])('a late %s response leaves the running ad alone', async (_kind, response) => {
    const t = await overlap();
    t.late.resolve(response());

    await expect(t.manual).resolves.toBe(false);
    expect(t.commands()).toEqual([]);
    expect(adVideo()).toBe(t.ad);
    expect(t.payloads('ads:error')).toEqual([{ reason: 'playback lease already owned', owner: 'ads' }]);

    await t.endAd();
    expect(t.payloads('ads:break:end')).toEqual([expect.objectContaining({ id: 'mid' })]);
    expect(t.entries.filter((e) => e.type === 'complete').map((e) => e.breakId)).toEqual(['mid']);
    expect(t.ctx.leases.owner('playback')).toBeUndefined();

    await t.contentAt(50);
    expect(requests()).toContain('https://ads.test/later');
  });

  test('a late request that fails leaves the running ad alone', async () => {
    const t = await overlap();
    t.late.reject(new Error('HTTP 500'));

    await expect(t.manual).resolves.toBe(false);
    expect(t.commands()).toEqual([]);
    expect(adVideo()).toBe(t.ad);
    expect(t.payloads('ads:error')).toHaveLength(1);
    expect(t.entries.filter((e) => e.type === 'error').map((e) => e.breakId)).toEqual(['manual']);
  });

  test('a late response still plays once the first ad has ended', async () => {
    const t = await overlap();
    await t.endAd();
    t.late.resolve(linearVast('https://ads.test/2.mp4'));
    await flush();
    expect(adVideo()?.src).toBe('https://ads.test/2.mp4');
  });
});

test('a non-linear ad that fails to render does not block later ads', async () => {
  vastGetMock.mockResolvedValueOnce(nonLinearVast()).mockResolvedValue(linearVast());
  const t = setupAds({ breaks: [] });
  const dom = (t.plugin as unknown as { csai: { dom: { nonLinearSuggestedDurationSeconds: () => number } } }).csai.dom;
  jest.spyOn(dom, 'nonLinearSuggestedDurationSeconds').mockImplementationOnce(() => {
    throw new Error('broken creative');
  });
  await expect(t.plugin.playAds('https://ads.test/banner')).resolves.toBe(false);

  void t.plugin.playAds('https://ads.test/linear');
  await flush();
  expect(adVideo()).not.toBeNull();
});

describe('an ad whose media fails did not play', () => {
  test('a waterfall requests its next source', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const t = setupAds({
      breaks: [
        {
          id: 'w',
          at: 'preroll',
          sources: [
            { type: 'VAST', src: 'https://ads.test/1' },
            { type: 'VAST', src: 'https://ads.test/2' },
          ],
        },
      ],
    });
    t.bus.emit('cmd:play');
    await flush();
    t.clear();
    await failMedia();

    expect(requests()).toEqual(['https://ads.test/1', 'https://ads.test/2']);
    expect(t.commands()).not.toContain('cmd:play');
    expect(t.payloads('ads:allAdsCompleted')).toEqual([]);

    adVideo()?.dispatchEvent(new Event('playing'));
    await t.endAd();
    expect(t.payloads('ads:allAdsCompleted')).toHaveLength(1);
    expect(t.commands().at(-1)).toBe('cmd:play');
  });

  test('the content resumes when no ad of the break played', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const t = setupAds({ breaks: [midroll('mid')] });
    await t.contentAt(5);
    t.clear();
    await failMedia();
    expect(t.payloads('ads:allAdsCompleted')).toEqual([]);
    expect(t.commands()).toEqual(['cmd:play']);
    expect(t.ctx.leases.owner('playback')).toBeUndefined();
  });

  test('a pod with one ad that played is completed', async () => {
    const [ad] = linearVast().ads;
    vastGetMock.mockResolvedValue({ ads: [1, 2].map((sequence) => ({ ...ad, id: `ad-${sequence}`, sequence })) });
    const t = setupAds({ breaks: [midroll('mid')] });
    await t.contentAt(5);
    adVideo()?.dispatchEvent(new Event('playing'));
    await t.endAd();
    await failMedia();
    expect(t.payloads('ads:allAdsCompleted')).toHaveLength(1);
  });

  test('an SCTE-35 cue does not skip the content under it', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const scteSource: ScteSource = {};
    const t = setupAds({ adDelivery: 'hybrid', hybrid: { scteSource, resolveScteUrl: () => 'https://ads.test/cue' } });
    t.media.dispatchEvent(new Event('playing'));
    t.media.currentTime = 10;
    scteSource.onCue?.({ id: 'cue', scte35Out: '', startTime: 10, plannedDuration: 30 } as ScteOutCue);
    await flush();
    expect(adVideo()).not.toBeNull();
    await failMedia();
    expect(t.media.currentTime).toBe(10);
  });
});

describe('a break of a group without an ad', () => {
  test('leaves the content held for the next one', async () => {
    const third = deferred();
    vastGetMock
      .mockResolvedValueOnce(linearVast())
      .mockResolvedValueOnce({ ads: [] })
      .mockReturnValueOnce(third.promise);
    const t = setupAds({ breaks: [midroll('a'), midroll('b'), midroll('c')] });
    await t.contentAt(5);
    t.clear();
    await t.endAd();
    expect(requests()).toHaveLength(3);
    expect(t.commands()).toEqual([]);

    third.resolve({ ads: [] });
    await flush();
    expect(t.commands()).toEqual(['cmd:play']);
  });
});

describe('eventSink attribution', () => {
  test('an error is reported for its own break when a listener starts another ad', async () => {
    vastGetMock.mockResolvedValueOnce({ ads: [] }).mockResolvedValue(linearVast());
    const { entries, eventSink } = recordingSink();
    const t = setupAds({ breaks: [midroll('mid')], eventSink });
    let house: Promise<boolean> | undefined;
    t.bus.on('ads:error', () => {
      house ??= t.plugin.playAds('https://ads.test/house') as Promise<boolean>;
    });
    await t.contentAt(5);
    expect(entries.map((e) => [e.type, e.breakId])).toContainEqual(['error', 'mid']);

    adVideo()?.dispatchEvent(new Event('playing'));
    await t.endAd();
    await house;
    expect(entries.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(entries.at(-1)).toMatchObject({ type: 'complete', breakId: 'manual' });
  });

  test('requestSkip() without an ad on screen is not a skip', async () => {
    vastGetMock.mockResolvedValue(linearVast());
    const { entries, eventSink } = recordingSink();
    const t = setupAds({ breaks: [midroll('mid')], eventSink });
    await t.contentAt(5);
    adVideo()?.dispatchEvent(new Event('playing'));
    await t.endAd();
    t.plugin.requestSkip();
    expect(t.payloads('ads:skip')).toEqual([]);
    expect(entries.at(-1)?.type).toBe('complete');
  });
});
