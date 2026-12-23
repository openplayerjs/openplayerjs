/** @jest-environment jsdom */

/** Which breaks play, how often, and whether the content plays after them. */

import type { InterstitialSource } from '../src/types';
import { adVideo, flush, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { vastGetMock } from './mocks/vast-client';

const vast = (path: string) => ({ type: 'VAST' as const, src: `https://ads.test/${path}` });

beforeEach(() => {
  jest.useFakeTimers();
  vastGetMock.mockReset();
  vastGetMock.mockImplementation(async () => linearVast());
});

afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as { fetch?: unknown }).fetch;
  document.body.innerHTML = '';
});

describe('once: false', () => {
  test('a pre-roll plays once per start, and again when the ended content is replayed', async () => {
    const t = setupAds({ breaks: [{ at: 'preroll', once: false, source: vast('p') }] });
    t.bus.emit('cmd:play');
    await flush();
    expect(await t.endAd()).toBe(true);
    expect(adVideo()).toBeNull();

    await t.contentAt(30);
    await t.endContent();
    Object.defineProperty(t.media, 'ended', { value: true, configurable: true });
    t.bus.emit('cmd:play');
    await flush();
    expect(await t.endAd()).toBe(true);
    expect(adVideo()).toBeNull();
  });

  test('a pre-roll plays again when the ended content is rewound and played, as the play button does', async () => {
    const t = setupAds({ breaks: [{ at: 'preroll', once: false, source: vast('p') }] });
    t.bus.emit('cmd:play');
    await flush();
    await t.endAd();
    await t.endContent();
    t.media.currentTime = 0;
    t.bus.emit('cmd:play');
    await flush();
    expect(await t.endAd()).toBe(true);
    expect(adVideo()).toBeNull();
  });

  test('a mid-roll plays once per crossing of its cue point', async () => {
    const t = setupAds({ breaks: [{ at: 5, once: false, source: vast('m') }] });
    await t.contentAt(5);
    expect(await t.endAd()).toBe(true);
    await t.contentAt(6);
    expect(adVideo()).toBeNull();

    await t.contentAt(2); // the viewer seeks back
    expect(adVideo()).toBeNull();
    await t.contentAt(5);
    expect(await t.endAd()).toBe(true);
  });

  test('going back into the ended content re-arms only the breaks still ahead', async () => {
    const t = setupAds({
      breaks: [
        { at: 5, once: false, source: vast('early') },
        { at: 40, once: false, source: vast('late') },
        { at: 'postroll', once: false, source: vast('e') },
      ],
    });
    for (const time of [5, 40]) {
      await t.contentAt(time);
      expect(await t.endAd()).toBe(true);
    }
    await t.endContent();
    expect(await t.endAd()).toBe(true);

    await t.contentAt(20);
    expect(adVideo()).toBeNull();
    await t.contentAt(40);
    expect(await t.endAd()).toBe(true);
    await t.endContent();
    expect(await t.endAd()).toBe(true);
  });

  test('a pre-roll plays again when the ended content is dragged back to the start in steps', async () => {
    const t = setupAds({ breaks: [{ at: 'preroll', once: false, source: vast('p') }] });
    t.bus.emit('cmd:play');
    await flush();
    await t.endAd();
    await t.endContent();
    await t.contentAt(30);
    t.media.currentTime = 0;
    t.bus.emit('cmd:play');
    await flush();
    expect(await t.endAd()).toBe(true);
  });

  test('a post-roll plays once each time the content ends', async () => {
    const t = setupAds({ breaks: [{ at: 'postroll', once: false, source: vast('e') }] });
    await t.endContent();
    expect(await t.endAd()).toBe(true);
    expect(adVideo()).toBeNull();

    await t.contentAt(1);
    await t.endContent();
    expect(await t.endAd()).toBe(true);
    expect(adVideo()).toBeNull();
  });
});

test('an interstitial in the content <video> does not re-arm a once: false mid-roll', async () => {
  const engine: InterstitialSource & { canPlay(): boolean } = { canPlay: () => false };
  const t = setupAds(
    { interceptPlayForPreroll: true, breaks: [{ at: 30, once: false, source: vast('m') }] },
    { getPlugin: () => engine }
  );
  await t.contentAt(30);
  expect(await t.endAd()).toBe(true);
  await t.contentAt(60);

  // The <video> now has the clock of the interstitial's asset.
  engine.onInterstitial?.({
    type: 'start',
    id: 'i',
    startTime: 60,
    duration: 10,
    assetCount: 1,
    restrictions: { skip: false, jump: false },
  });
  t.media.currentTime = 0;
  t.media.dispatchEvent(new Event('play'));
  t.bus.emit('cmd:play');
  await flush();

  // hls.js ends the interstitial, then attaches the content at 0, plays it and seeks to where it was.
  engine.onInterstitial?.({ type: 'end', id: 'i' });
  t.media.dispatchEvent(new Event('play'));
  await t.contentAt(0);
  t.media.currentTime = 60;
  t.media.dispatchEvent(new Event('seeked'));
  await t.contentAt(61);
  expect(adVideo()).toBeNull();
  expect(t.payloads('ads:requested')).toHaveLength(1);

  // A seek back by the viewer counts again.
  await t.contentAt(10);
  await t.contentAt(30);
  expect(await t.endAd()).toBe(true);
});

test.each(['playing', 'ended', 'source:set'])(
  'the content has its clock back after an interstitial on %s',
  async (by) => {
    const engine: InterstitialSource & { canPlay(): boolean } = { canPlay: () => false };
    const t = setupAds({ breaks: [{ at: 5, once: false, source: vast('m') }] }, { getPlugin: () => engine });
    await t.contentAt(60);
    await t.endAd();
    engine.onInterstitial?.({
      type: 'start',
      id: 'i',
      startTime: 60,
      duration: 10,
      assetCount: 1,
      restrictions: { skip: false, jump: false },
    });
    t.media.currentTime = 0;
    engine.onInterstitial?.({ type: 'end', id: 'i' });
    if (by === 'source:set') t.bus.emit('source:set', 'next.m3u8');
    else t.media.dispatchEvent(new Event(by));
    await t.contentAt(1);
    await t.contentAt(5);
    expect(await t.endAd()).toBe(true);
  }
);

test('a break without once: false does not come back when the content is played again', async () => {
  const t = setupAds({ breaks: [{ at: 5, source: vast('m') }] });
  await t.contentAt(5);
  await t.endAd();
  await t.contentAt(2);
  await t.contentAt(5);
  expect(adVideo()).toBeNull();
});

describe('resuming the content', () => {
  test('resumeContent: false holds after an ad the viewer started', async () => {
    const t = setupAds(
      { resumeContent: false, breaks: [{ at: 'preroll', source: vast('p') }] },
      { userInteracted: true }
    );
    t.bus.emit('cmd:play');
    await flush();
    t.clear();
    await t.endAd();
    expect(t.commands()).toEqual(['cmd:pause']);
  });

  test('resumeContent: false still plays the content the viewer asked for when no ad played', async () => {
    vastGetMock.mockRejectedValue(new Error('no ad'));
    const t = setupAds(
      { resumeContent: false, breaks: [{ at: 'preroll', source: vast('p') }] },
      { userInteracted: true }
    );
    t.bus.emit('cmd:play');
    t.clear();
    await flush();
    expect(t.commands()).toEqual(['cmd:play']);
  });

  test('a post-roll does not restart the content after a non-linear pre-roll', async () => {
    vastGetMock.mockReset();
    vastGetMock.mockResolvedValueOnce(nonLinearVast()).mockResolvedValueOnce(linearVast());
    const t = setupAds(
      {
        breaks: [
          { at: 'preroll', source: vast('banner') },
          { at: 'postroll', source: vast('e') },
        ],
      },
      { userInteracted: true }
    );
    t.bus.emit('cmd:play');
    await flush();
    await jest.advanceTimersByTimeAsync(20_000);
    await t.endContent();
    t.clear();
    await t.endAd();
    expect(t.commands()).toEqual(['cmd:pause']);
  });

  test('a non-linear post-roll does not restart the content', async () => {
    vastGetMock.mockResolvedValue(nonLinearVast());
    const t = setupAds({ breaks: [{ at: 'postroll', source: { type: 'NONLINEAR', src: 'https://ads.test/n' } }] });
    await t.endContent();
    expect(t.payloads('ads:impression')).toHaveLength(1);
    expect(t.commands()).toEqual([]);
  });
});

test('a waterfall that starts with a non-linear source does not play its backup after a success', async () => {
  vastGetMock.mockImplementation(async (url: string) => (url.endsWith('/n') ? nonLinearVast() : linearVast()));
  const t = setupAds({ sources: [{ type: 'NONLINEAR', src: 'https://ads.test/n' }, vast('backup')] });
  t.bus.emit('cmd:play');
  await flush();
  expect(t.payloads('ads:requested')).toEqual(['https://ads.test/n']);
});

test('adBlockerFallback: custom replaces the configured pre-rolls still to come', async () => {
  (globalThis as { fetch?: unknown }).fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  vastGetMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/house')) return linearVast();
    throw new Error('Failed to fetch');
  });
  const t = setupAds({
    breaks: [
      { at: 'preroll', source: vast('p1') },
      { at: 'preroll', source: vast('p2') },
    ],
    adBlockerFallback: { mode: 'custom', breaks: [{ at: 'preroll', source: vast('house') }] },
  });
  t.bus.emit('cmd:play');
  await flush();
  await t.endAd();
  expect(t.payloads('ads:requested')).toEqual(['https://ads.test/p1', 'https://ads.test/house']);
});
