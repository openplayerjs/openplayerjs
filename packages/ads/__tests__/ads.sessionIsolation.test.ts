/** @jest-environment jsdom */

/** Work started for one ad or source must not reach the ad or source that replaced it. */

import type { ScteSource } from '../src/types';
import { adVideo, flush, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { vastGetMock } from './mocks/vast-client';

const vast = (path: string) => ({ type: 'VAST' as const, src: `https://ads.test/${path}` });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  jest.useFakeTimers();
  vastGetMock.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as { fetch?: unknown }).fetch;
  document.body.innerHTML = '';
});

describe('a non-linear ad being replaced', () => {
  test('its cleanup leaves a linear mid-roll playing, and the content resumes after it', async () => {
    vastGetMock.mockResolvedValueOnce(nonLinearVast()).mockResolvedValueOnce(linearVast());
    const t = setupAds({
      breaks: [
        { at: 5, source: { type: 'NONLINEAR', src: 'https://ads.test/banner' } },
        { at: 10, source: vast('linear') },
      ],
    });
    await t.contentAt(5);
    await jest.advanceTimersByTimeAsync(5_000);
    await t.contentAt(10);
    await jest.advanceTimersByTimeAsync(5_000);

    expect(adVideo()).not.toBeNull();
    t.clear();
    await t.endAd();
    expect(t.plugin.active).toBe(false);
    expect(t.commands()).toEqual(['cmd:play']);
  });

  test('its cleanup leaves the pre-roll of a new source playing', async () => {
    vastGetMock.mockResolvedValueOnce(nonLinearVast()).mockResolvedValueOnce(linearVast());
    const t = setupAds({ breaks: [{ at: 'preroll', source: vast('p') }] });
    t.bus.emit('cmd:play');
    await flush();
    t.bus.emit('source:set', 'next.mp4');
    t.bus.emit('cmd:play');
    await flush();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(adVideo()).not.toBeNull();
  });

  test('a second non-linear ad is shown, for its own duration', async () => {
    vastGetMock.mockResolvedValue(nonLinearVast());
    const t = setupAds({ breaks: [] });
    await t.plugin.playAds('https://ads.test/1');
    await jest.advanceTimersByTimeAsync(6_000);
    await t.plugin.playAds('https://ads.test/2');
    await jest.advanceTimersByTimeAsync(6_000);
    expect(document.querySelectorAll('.op-ads__nonlinear-item')).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(document.querySelectorAll('.op-ads__nonlinear-item')).toHaveLength(0);
    expect(t.payloads('ads:ad:end')).toHaveLength(2);
  });
});

describe('a source change', () => {
  test('drops a VAST response that was still pending', async () => {
    const response = deferred<unknown>();
    vastGetMock.mockReturnValueOnce(response.promise);
    const t = setupAds({ breaks: [] });
    const played = t.plugin.playAds('https://ads.test/old');
    await flush();
    t.bus.emit('source:set', 'next.mp4');
    t.clear();
    response.resolve(linearVast());

    await expect(played).resolves.toBe(false);
    expect(adVideo()).toBeNull();
    expect(t.names()).toEqual([]);
  });

  test('does not start the new pre-roll, or the next waterfall source, for the old request', async () => {
    const response = deferred<unknown>();
    vastGetMock.mockReturnValueOnce(response.promise).mockResolvedValue(linearVast());
    const t = setupAds({ breaks: [{ at: 'preroll', sources: [vast('a'), vast('b')] }] });
    t.bus.emit('cmd:play');
    await flush();
    t.bus.emit('source:set', 'next.mp4');
    response.resolve({ ads: [] });
    await flush();
    expect(vastGetMock).toHaveBeenCalledTimes(1);
  });

  test('ends the break of the ad that was playing', async () => {
    vastGetMock.mockResolvedValueOnce(linearVast());
    const t = setupAds({ breaks: [{ at: 5, source: vast('m') }] });
    await t.contentAt(5);
    t.clear();
    t.bus.emit('source:set', 'next.mp4');
    await flush();
    expect(t.names()).toEqual(['source:set', 'ads:ad:end', 'ads:break:end']);
  });

  test('while the VMAP loads, a percentage break plays once and the content resumes', async () => {
    const xml = `<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0">
      <vmap:AdBreak timeOffset="50%" breakType="linear" breakId="mid"><vmap:AdSource>
        <vmap:AdTagURI>https://ads.test/mid</vmap:AdTagURI>
      </vmap:AdSource></vmap:AdBreak></vmap:VMAP>`;
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({ ok: true, text: async () => xml }));
    vastGetMock.mockResolvedValue(linearVast());
    const t = setupAds({ sources: [{ type: 'VMAP', src: 'https://ads.test/vmap' }] });
    t.bus.emit('source:set', 'next.mp4');
    await flush();
    expect(t.plugin.pendingPercentBreaks).toHaveLength(1);

    Object.defineProperty(t.media, 'duration', { value: 100, configurable: true });
    await t.contentAt(50);
    t.clear();
    await t.endAd();
    expect(t.commands()).toEqual(['cmd:play']);
    expect(vastGetMock).toHaveBeenCalledTimes(1);
  });
});

test('the same break listed twice at one cue point plays once and the content resumes', async () => {
  vastGetMock.mockResolvedValue(linearVast());
  const brk = { at: 5, source: vast('m') };
  const t = setupAds({ breaks: [brk, { ...brk }] });
  await t.contentAt(5);
  t.clear();
  await t.endAd();
  expect(t.commands()).toEqual(['cmd:play']);
});

test('the raw XML fallback request gives up after adRequestTimeout', async () => {
  vastGetMock.mockResolvedValueOnce({ ads: [] });
  (globalThis as { fetch?: unknown }).fetch = jest.fn(() => new Promise(() => undefined));
  const t = setupAds({ breaks: [], adRequestTimeout: 1_000 });
  const played = t.plugin.playAds('https://ads.test/empty');
  await jest.advanceTimersByTimeAsync(1_100);
  await expect(played).resolves.toBe(false);
  expect(t.payloads('ads:error')).toHaveLength(1);
});

describe('hybrid cues', () => {
  test('a cue resolved after a source change plays nothing and does not move the content', async () => {
    const url = deferred<string>();
    const scteSource: ScteSource = {};
    const t = setupAds({ adDelivery: 'hybrid', hybrid: { scteSource, resolveScteUrl: () => url.promise } });
    t.media.dispatchEvent(new Event('playing'));
    t.media.currentTime = 10;
    scteSource.onCue?.({ id: 'c', scte35Out: '', startTime: 10 });
    t.bus.emit('source:set', 'next.m3u8');
    t.media.currentTime = 0;
    url.resolve('https://ads.test/old');
    await flush();
    expect(vastGetMock).not.toHaveBeenCalled();
    expect(t.media.currentTime).toBe(0);
  });

  test('a resolveScteUrl that throws is reported, and the next cue still plays', async () => {
    const scteSource: ScteSource = {};
    const resolveScteUrl = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new Error('decision service down'))
      .mockResolvedValueOnce('https://ads.test/ok');
    vastGetMock.mockResolvedValue(linearVast());
    const t = setupAds({ adDelivery: 'hybrid', hybrid: { scteSource, resolveScteUrl } });
    scteSource.onCue?.({ id: 'a', scte35Out: '' });
    await flush();
    expect(t.payloads('ads:error')).toEqual([expect.objectContaining({ message: 'decision service down' })]);
    scteSource.onCue?.({ id: 'b', scte35Out: '' });
    await flush();
    expect(adVideo()).not.toBeNull();
  });
});
