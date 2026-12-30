/** @jest-environment jsdom */

/** The last play or pause before an ad has loaded decides whether it starts, as with any media. */

import { getPlaybackHold } from '@openplayerjs/core';
import type { AdsPluginConfig } from '../src/types';
import { adVideo, flush, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { vastGetMock } from './mocks/vast-client';

const vast = (path: string) => ({ type: 'VAST' as const, src: `https://ads.test/${path}` });
type Settle = { resolve(value: unknown): void; reject(error: Error): void };

function pendingTags(): Settle[] {
  const settle: Settle[] = [];
  vastGetMock.mockReset();
  vastGetMock.mockImplementation(() => new Promise((resolve, reject) => settle.push({ resolve, reject })));
  return settle;
}

let plays: jest.SpyInstance;
beforeEach(() => {
  plays = jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  document.body.innerHTML = '';
});

const adPlays = () => plays.mock.contexts.filter((el) => el === adVideo()).length;

/** Starts the content and waits until the ad is requested. */
async function load(when: 'preroll' | 'midroll' | 'postroll', config: AdsPluginConfig = {}) {
  const tags = pendingTags();
  const t = setupAds({ breaks: [{ at: when === 'midroll' ? 5 : when, source: vast('ad') }], ...config });
  if (when !== 'postroll') t.bus.emit('cmd:play');
  await flush();
  if (when === 'midroll') await t.contentAt(5);
  if (when === 'postroll') await t.endContent();
  expect(tags).toHaveLength(1);
  return { ...t, tags };
}
type Loaded = Awaited<ReturnType<typeof load>>;

/** The commands of a play button that is clicked `count` times while something that is to play loads. */
const click = (t: Loaded, count: number) => {
  for (let i = 0; i < count; i++) t.bus.emit(i % 2 ? 'cmd:play' : 'cmd:pause');
};

describe.each(['preroll', 'midroll'] as const)('a %s that loads', (when) => {
  test.each([
    [0, true],
    [1, false],
    [2, true],
    [3, false],
    [4, true],
  ])('and %i clicks: the ad plays at once: %s', async (count, playsAtOnce) => {
    const t = await load(when);
    click(t, count);
    t.tags[0].resolve(linearVast());
    await flush();
    expect(adVideo()).not.toBeNull();
    expect(adPlays()).toBe(playsAtOnce ? 1 : 0);

    if (!playsAtOnce) {
      expect(t.names()).toContain('pause');
      t.bus.emit('cmd:play');
      expect(adPlays()).toBe(1);
    }
    t.clear();
    await t.endAd();
    expect(t.commands()).toEqual(['cmd:play']);
  });

  test.each([
    [1, 'cmd:pause'],
    [2, 'cmd:play'],
  ])('and fails after %i clicks sends the content %s', async (count, command) => {
    const t = await load(when);
    click(t, count);
    t.clear();
    t.tags[0].reject(new Error('no fill'));
    await flush();
    expect(t.commands()).toEqual([command]);
  });

  test('stays paused through every source of a waterfall', async () => {
    const t = await load(when, {
      breaks: [{ at: when === 'midroll' ? 5 : when, sources: [vast('a'), vast('b')] }],
    });
    click(t, 1);
    t.tags[0].reject(new Error('no fill'));
    await flush();
    t.tags[1].resolve(linearVast());
    await flush();
    expect(adVideo()).not.toBeNull();
    expect(adPlays()).toBe(0);
  });

  test('is not paused by a pause for an earlier source', async () => {
    const t = await load(when);
    click(t, 1);
    t.bus.emit('source:set', 'next.mp4');
    t.media.currentTime = 0;
    t.bus.emit('cmd:play');
    await flush();
    if (when === 'midroll') await t.contentAt(5);
    t.tags[1].resolve(linearVast());
    await flush();
    expect(adPlays()).toBe(1);
  });
});

test('a post-roll starts paused after a pause, and plays when asked to', async () => {
  const t = await load('postroll');
  t.bus.emit('cmd:pause');
  t.tags[0].resolve(linearVast());
  await flush();
  expect(adPlays()).toBe(0);
  t.bus.emit('cmd:play');
  expect(adPlays()).toBe(1);
  t.clear();
  await t.endAd();
  expect(t.commands()).toEqual(['cmd:pause']);
  expect(t.ctx.state.current).toBe('ended');
});

test('pause() is a command, not a toggle: twice is still paused', async () => {
  const t = await load('preroll');
  t.bus.emit('cmd:pause');
  t.bus.emit('cmd:pause');
  t.tags[0].resolve(linearVast());
  await flush();
  expect(adPlays()).toBe(0);
});

test('the player is told whether held content is to play', async () => {
  const t = await load('preroll');
  const held = () => getPlaybackHold(t.ctx.core);
  expect(held()).toBe(true);
  click(t, 1);
  expect(held()).toBe(false);
  t.bus.emit('cmd:play');
  expect(held()).toBe(true);
  t.tags[0].resolve(linearVast());
  await flush();
  expect(held()).toBeUndefined();
  t.plugin.destroy();
  expect(held()).toBeUndefined();
});

test('content that plays while a mid-roll loads is not held', async () => {
  const t = await load('midroll');
  expect(getPlaybackHold(t.ctx.core)).toBeUndefined();
});

test('a mid-roll starts paused when the page paused the content itself', async () => {
  jest.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(false);
  const t = await load('midroll');
  t.media.dispatchEvent(new Event('pause'));
  t.tags[0].resolve(linearVast());
  await flush();
  expect(adPlays()).toBe(0);
});

test('a `play` event that arrives after the pause does not take it back', async () => {
  const t = await load('preroll');
  click(t, 3);
  Object.defineProperty(t.media, 'paused', { value: true, configurable: true });
  t.media.dispatchEvent(new Event('play'));
  t.tags[0].resolve(linearVast());
  await flush();
  expect(adPlays()).toBe(0);
});

test('a `pause` event of content that was paused before playAds() does not pause the ad', async () => {
  const tags = pendingTags();
  const t = setupAds({});
  Object.defineProperty(t.media, 'paused', { value: true, configurable: true });
  void t.plugin.playAds('https://ads.test/now');
  t.media.dispatchEvent(new Event('pause'));
  await flush();
  tags[0].resolve(linearVast());
  await flush();
  expect(adPlays()).toBe(1);
});

test('a pause just as the ad starts, before it has media, counts', async () => {
  const t = await load('preroll');
  t.bus.on('ads:ad:start', () => t.bus.emit('cmd:pause'));
  t.tags[0].resolve(linearVast());
  await flush();
  expect(adVideo()).not.toBeNull();
  expect(adPlays()).toBe(0);
});

test('a paused ad is not given up on for not loading, nor played on return to the tab', async () => {
  jest.useFakeTimers();
  const t = await load('preroll', { mediaLoadTimeout: 1000 });
  click(t, 1);
  t.tags[0].resolve(linearVast());
  await flush();
  Object.defineProperty(adVideo(), 'paused', { value: true, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  jest.advanceTimersByTime(5000);
  await flush();
  expect(adVideo()).not.toBeNull();
  expect(adPlays()).toBe(0);
  expect(t.names()).not.toContain('ads:error');

  adVideo()?.dispatchEvent(new Event('play'));
  jest.advanceTimersByTime(1500);
  expect(t.payloads('ads:error')).toEqual([expect.objectContaining({ reason: 'media_timeout' })]);
});

test('a non-linear pre-roll leaves content paused while it loaded as it is', async () => {
  const t = await load('preroll', {
    breaks: [{ at: 'preroll', source: { type: 'NONLINEAR', src: 'https://ads.test/n' } }],
  });
  click(t, 1);
  t.clear();
  t.tags[0].resolve(nonLinearVast());
  await flush();
  expect(t.payloads('ads:impression')).toHaveLength(1);
  expect(t.commands()).not.toContain('cmd:play');
});

test.each([
  [1, 0],
  [2, 1],
])('a VMAP without pre-rolls and %i clicks sends %i play commands', async (count, expected) => {
  const original = globalThis.fetch;
  let answer: () => void = () => undefined;
  globalThis.fetch = jest.fn(
    () =>
      new Promise((resolve) => {
        const body = '<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"/>';
        answer = () => resolve({ ok: true, text: async () => body });
      })
  ) as unknown as typeof fetch;
  const t = setupAds({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }] });
  t.bus.emit('cmd:play');
  expect(getPlaybackHold(t.ctx.core)).toBe(true);
  for (let i = 0; i < count; i++) t.bus.emit(i % 2 ? 'cmd:play' : 'cmd:pause');
  t.clear();
  answer();
  await flush();
  globalThis.fetch = original;
  expect(t.commands().filter((c) => c === 'cmd:play').length > 0).toBe(expected > 0);
});
