/** @jest-environment jsdom */

/** Hybrid: a cue the playhead is already at, as one at 0 of a VOD, waits until playback is requested. */

import type { AdsPluginConfig, ScteOutCue, ScteSource } from '../src/types';
import { adVideo, flush, linearVast, setupAds } from './mocks/harness';
import { vastGetMock } from './mocks/vast-client';

const cueAt = (startTime: number, id = `cue-${startTime}`): ScteOutCue => ({
  id,
  scte35Out: '',
  startTime,
  plannedDuration: 30,
});

function setup(config: AdsPluginConfig = {}) {
  const scteSource: ScteSource = {};
  const t = setupAds({
    adDelivery: 'hybrid',
    hybrid: { scteSource, resolveScteUrl: ({ id }) => `https://ads.test/${id}` },
    ...config,
  });
  const setPaused = (value: boolean) => Object.defineProperty(t.media, 'paused', { configurable: true, value });
  setPaused(true);
  return {
    ...t,
    setPaused,
    announce: async (cue: ScteOutCue) => {
      scteSource.onCue?.(cue);
      await flush();
    },
    requested: () => t.payloads('ads:requested'),
  };
}

beforeEach(() => {
  vastGetMock.mockReset();
  vastGetMock.mockImplementation(async () => linearVast());
});

test.each([0, 0.2])('a cue at %s s is not requested before playback is', async (start) => {
  const t = setup();
  await t.announce(cueAt(start));
  await t.contentAt(0);
  expect(t.requested()).toEqual([]);
  expect(t.commands()).toEqual([]);

  t.bus.emit('cmd:play');
  await flush();
  expect(t.requested()).toEqual([`https://ads.test/cue-${start}`]);
  expect(adVideo()).not.toBeNull();
});

test('a play that came before the cues (autoplay) starts the break when they arrive', async () => {
  const t = setup();
  t.bus.emit('cmd:play');
  await flush();
  await t.announce(cueAt(0));
  expect(t.requested()).toEqual(['https://ads.test/cue-0']);
});

test('a play from the native controls or the page starts the break', async () => {
  const t = setup();
  await t.announce(cueAt(0));
  t.setPaused(false);
  t.media.dispatchEvent(new Event('play'));
  await flush();
  expect(t.requested()).toEqual(['https://ads.test/cue-0']);
});

test('content that plays already when the cues arrive starts the break', async () => {
  const t = setup();
  t.setPaused(false);
  await t.announce(cueAt(0));
  expect(t.requested()).toEqual(['https://ads.test/cue-0']);
});

test.each(['cmd:pause', 'pause'])('a play taken back by `%s` before the cues arrive does not count', async (how) => {
  const t = setup();
  t.bus.emit('cmd:play');
  if (how === 'pause') t.media.dispatchEvent(new Event('pause'));
  else t.bus.emit('cmd:pause');
  await t.announce(cueAt(0));
  expect(t.requested()).toEqual([]);

  t.bus.emit('cmd:play');
  await flush();
  expect(t.requested()).toEqual(['https://ads.test/cue-0']);
});

test('a play of the previous source does not start the cue of the next one', async () => {
  const t = setup();
  t.bus.emit('cmd:play');
  t.media.dispatchEvent(new Event('playing'));
  t.bus.emit('source:set', 'next.m3u8');
  await t.announce(cueAt(0));
  expect(t.requested()).toEqual([]);
});

test('once the content has played, a pause does not hold a cue back', async () => {
  const t = setup();
  t.bus.emit('cmd:play');
  t.media.dispatchEvent(new Event('playing'));
  t.bus.emit('cmd:pause');
  await t.announce(cueAt(60));
  expect(t.requested()).toEqual([]);
  await t.contentAt(60);
  expect(t.requested()).toEqual(['https://ads.test/cue-60']);
});

test('`autoPlayOnReady` does not wait for a play', async () => {
  const t = setup({ autoPlayOnReady: true });
  await t.announce(cueAt(0));
  expect(t.requested()).toEqual(['https://ads.test/cue-0']);
});

test('a pre-roll plays before a cue at 0', async () => {
  const t = setup({ breaks: [{ at: 'preroll', source: { type: 'VAST', src: 'https://ads.test/pre' } }] });
  await t.announce(cueAt(0));
  t.bus.emit('cmd:play');
  await flush();
  expect(t.requested()).toEqual(['https://ads.test/pre']);
  await t.endAd();
  await t.contentAt(0.1);
  expect(t.requested()).toEqual(['https://ads.test/pre', 'https://ads.test/cue-0']);
});

test('a cue at 0 waits for the schedule of a VMAP, and for its pre-roll', async () => {
  let answer: (response: unknown) => void = () => undefined;
  const fetchBefore = global.fetch;
  global.fetch = jest.fn(() => new Promise((resolve) => (answer = resolve))) as unknown as typeof fetch;
  try {
    const t = setup({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }] });
    await t.announce(cueAt(0));
    t.bus.emit('cmd:play');
    await flush();
    expect(t.requested()).toEqual([]);

    const vmap = `<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0">
      <vmap:AdBreak timeOffset="start" breakType="linear" breakId="pre"><vmap:AdSource>
        <vmap:AdTagURI templateType="vast3"><![CDATA[https://ads.test/pre]]></vmap:AdTagURI>
      </vmap:AdSource></vmap:AdBreak></vmap:VMAP>`;
    answer({ ok: true, status: 200, text: async () => vmap });
    await flush();
    expect(t.requested()).toEqual(['https://ads.test/pre']);
  } finally {
    global.fetch = fetchBefore;
  }
});
