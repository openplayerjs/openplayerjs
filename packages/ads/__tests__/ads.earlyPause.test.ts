/** @jest-environment jsdom */

/** An ad whose `play()` is still pending can be paused: that is not autoplay being refused. */

import { adVideo, flush, linearVast, setupAds } from './mocks/harness';
import { vastGetMock } from './mocks/vast-client';

type PlayCall = { muted: boolean; reject(error: Error): void };

const named = (name: string) => Object.assign(new Error(name), { name });

async function startAd() {
  vastGetMock.mockReset();
  vastGetMock.mockResolvedValueOnce(linearVast());
  const plays: PlayCall[] = [];
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    return new Promise((_resolve, reject) => plays.push({ muted: this.muted, reject }));
  });
  const t = setupAds({ breaks: [] });
  void t.plugin.playAds('https://ads.test/tag');
  await flush();
  const ad = adVideo();
  if (!ad) throw new Error('no ad video');
  return { ...t, ad, plays };
}

afterEach(() => {
  jest.restoreAllMocks();
  document.body.innerHTML = '';
});

test('an ad paused before it started stays paused and is not muted', async () => {
  const { ad, plays } = await startAd();
  ad.dispatchEvent(new Event('pause'));
  plays[0].reject(named('AbortError'));
  await flush();
  expect(plays).toHaveLength(1);
  expect(ad.muted).toBe(false);
});

test.each([
  ['autoplay is refused', 'NotAllowedError'],
  ['its media is loaded again', 'AbortError'],
])('an ad still starts muted when %s', async (_reason, name) => {
  const { plays } = await startAd();
  plays[0].reject(named(name));
  await flush();
  expect(plays.map((p) => p.muted)).toEqual([false, true]);
});
