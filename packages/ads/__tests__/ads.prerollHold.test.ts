/** @jest-environment jsdom */

/** Ads hold the content back while a pre-roll loads, and resume only content that they paused. */

import { adVideo, flush, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { vastGetMock } from './mocks/vast-client';

const vast = (path: string) => ({ type: 'VAST' as const, src: `https://ads.test/${path}` });

/** A player whose content follows the play and pause commands, as with a media engine. */
function setup(config: Parameters<typeof setupAds>[0]) {
  const t = setupAds(config);
  let playing = false;
  jest.spyOn(t.media, 'pause').mockImplementation(() => {
    playing = false;
  });
  const start = () => {
    if (t.ctx.leases.owner('playback')) return;
    playing = true;
    t.media.dispatchEvent(new Event('play'));
  };
  t.bus.on('cmd:play', start);
  t.bus.on('cmd:pause', () => (playing = false));
  return { ...t, contentPlays: () => playing };
}

function pendingTags() {
  const settle: { resolve(value: unknown): void; reject(error: Error): void }[] = [];
  vastGetMock.mockReset();
  vastGetMock.mockImplementation(() => new Promise((resolve, reject) => settle.push({ resolve, reject })));
  return settle;
}

afterEach(() => {
  document.body.innerHTML = '';
});

test('an engine that plays the content after the ads plugin paused it is held too', async () => {
  pendingTags();
  const t = setup({ breaks: [{ at: 'preroll', source: vast('p') }] });
  t.bus.emit('cmd:play');
  await flush();
  expect(t.contentPlays()).toBe(false);
});

test('a second play while the pre-roll loads leaves the content paused until the ad ends', async () => {
  const tags = pendingTags();
  const t = setup({ breaks: [{ at: 'preroll', source: vast('p') }] });
  t.bus.emit('cmd:play');
  await flush();
  t.bus.emit('cmd:play');
  await flush();
  expect(t.contentPlays()).toBe(false);

  tags[0].resolve(linearVast());
  await flush();
  expect(adVideo()).not.toBeNull();
  await t.endAd();
  expect(t.contentPlays()).toBe(true);
});

test('the content plays when the pre-roll fails after a second play', async () => {
  const tags = pendingTags();
  const t = setup({ breaks: [{ at: 'preroll', sources: [vast('a'), vast('b')] }] });
  t.bus.emit('cmd:play');
  await flush();
  tags[0].reject(new Error('no ad'));
  await flush();
  t.bus.emit('cmd:play');
  expect(t.contentPlays()).toBe(false);
  tags[1].reject(new Error('no ad'));
  await flush();
  expect(t.contentPlays()).toBe(true);
});

test('a non-linear pre-roll releases the content as soon as it shows', async () => {
  const tags = pendingTags();
  const t = setup({ breaks: [{ at: 'preroll', source: vast('banner') }] });
  t.bus.emit('cmd:play');
  await flush();
  t.bus.emit('cmd:play');
  expect(t.contentPlays()).toBe(false);
  tags[0].resolve(nonLinearVast());
  await flush();
  expect(t.contentPlays()).toBe(true);
});

test('a new source is not held for the pre-roll of the old one', async () => {
  pendingTags();
  const t = setup({ breaks: [{ at: 'preroll', source: vast('p') }] });
  t.bus.emit('cmd:play');
  await flush();
  t.bus.emit('source:set', 'next.mp4');
  t.plugin.resolvedBreaks = [];
  t.media.currentTime = 5;
  Object.defineProperty(t.media, 'paused', { value: false, configurable: true });
  t.bus.emit('playing');
  t.bus.emit('cmd:play');
  await flush();
  expect(t.contentPlays()).toBe(true);
});

test('a mid-roll that loads does not hold the content', async () => {
  pendingTags();
  const t = setup({ breaks: [{ at: 5, source: vast('m') }] });
  t.bus.emit('cmd:play');
  await t.contentAt(5);
  t.bus.emit('cmd:play');
  expect(t.contentPlays()).toBe(true);
});

describe('a non-linear ad over the content', () => {
  const nonLinear = (at: number) => ({ at, source: { type: 'NONLINEAR' as const, src: 'https://ads.test/banner' } });

  test('does not start content the viewer paused while a mid-roll was loading', async () => {
    const tags = pendingTags();
    const t = setup({ breaks: [nonLinear(5)] });
    t.bus.emit('cmd:play');
    await t.contentAt(5);
    t.bus.emit('cmd:pause');
    tags[0].resolve(nonLinearVast());
    await flush();
    expect(t.payloads('ads:impression')).toHaveLength(1);
    expect(t.contentPlays()).toBe(false);
  });

  test('sends no play command over content that is playing, nor for playAds()', async () => {
    vastGetMock.mockReset();
    vastGetMock.mockImplementation(async () => nonLinearVast());
    const t = setup({ breaks: [nonLinear(5)] });
    await t.contentAt(5);
    await t.plugin.playAds('https://ads.test/manual');
    await flush();
    expect(t.payloads('ads:impression')).toHaveLength(2);
    expect(t.commands()).toEqual([]);
  });

  test('resumes the content after a linear ad at the same cue point', async () => {
    vastGetMock.mockReset();
    vastGetMock.mockImplementation(async (url: string) => (url.endsWith('banner') ? nonLinearVast() : linearVast()));
    const t = setup({ breaks: [{ at: 5, source: vast('linear') }, nonLinear(5)] });
    t.bus.emit('cmd:play');
    await t.contentAt(5);
    expect(t.contentPlays()).toBe(false);
    await t.endAd();
    expect(t.payloads('ads:impression')).toHaveLength(1);
    expect(t.contentPlays()).toBe(true);
  });
});

test('content is not held any longer when the last ad of a group is refused the playback lease', async () => {
  const tags = pendingTags();
  const t = setup({
    interceptPlayForPreroll: true, // as with a pre-roll in the schedule
    breaks: [
      { id: 'a', at: 5, source: vast('a') },
      { id: 'b', at: 5, source: vast('b') },
    ],
  });
  await t.contentAt(5);
  tags[0].resolve(linearVast());
  await flush();
  await t.endAd();
  expect(tags).toHaveLength(2);

  t.ctx.leases.acquire('playback', 'cast');
  tags[1].resolve(linearVast());
  await flush();
  expect(t.payloads('ads:error')).toEqual([{ reason: 'playback lease already owned', owner: 'cast' }]);

  t.ctx.leases.release('playback', 'cast');
  t.bus.emit('cmd:play');
  await flush();
  expect(t.contentPlays()).toBe(true);
});

test('content stays held for the next ad of a group when one before it is refused the playback lease', async () => {
  const tags = pendingTags();
  const breaks = ['a', 'b', 'c'].map((id) => ({ id, at: 5, source: vast(id) }));
  const t = setup({ interceptPlayForPreroll: true, breaks });
  await t.contentAt(5);
  tags[0].resolve(linearVast());
  await flush();
  await t.endAd();
  t.ctx.leases.acquire('playback', 'cast');
  tags[1].resolve(linearVast());
  await flush();
  t.ctx.leases.release('playback', 'cast');
  expect(tags).toHaveLength(3);
  t.bus.emit('cmd:play');
  await flush();
  expect(t.contentPlays()).toBe(false);

  tags[2].reject(new Error('no ad'));
  await flush();
  expect(t.contentPlays()).toBe(true);
});

test('content stays held between waterfall sources when one is refused the playback lease', async () => {
  const tags = pendingTags();
  const t = setup({ breaks: [{ at: 'preroll', sources: [vast('a'), vast('b')] }] });
  t.bus.emit('cmd:play');
  await flush();
  t.ctx.leases.acquire('playback', 'cast');
  tags[0].resolve(linearVast());
  await flush();
  t.ctx.leases.release('playback', 'cast');
  expect(tags).toHaveLength(2);
  t.bus.emit('cmd:play');
  await flush();
  expect(t.contentPlays()).toBe(false);
});
