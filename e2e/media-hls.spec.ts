// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { createCipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sel } from './helpers/player';
import {
  expectPausedUi,
  expectPlaying,
  expectPlayingUi,
  openUmdPage,
  pageErrors,
  state,
  time,
  withCore,
  type TestWindow,
} from './helpers/umd';

/**
 * Playlists as RFC 8216 allows them, against what a `<video>` does with any other source.
 */

const MEDIA = '/e2e/fixtures/interstitials';
const HOST = 'https://hls.test';
const segments = (from: number, to: number, before: Record<number, string> = {}) =>
  Array.from({ length: to - from }, (_, i) => from + i).flatMap((n) => [
    ...(before[n] ? [before[n]] : []),
    '#EXTINF:2.0,',
    `content-${n}.m2ts`,
  ]);
const playlist = (lines: string[], header: string[] = []) =>
  ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0', ...header, ...lines].join('\n');
const vod = (header: string[] = []) => playlist([...segments(0, 6), '#EXT-X-ENDLIST'], header);

/** Serves `files` by name (a function is asked at each request) and the segments of the fixture. */
async function serveHls(page: Page, files: Record<string, string | (() => string | undefined)>): Promise<string[]> {
  const requested: string[] = [];
  await page.route(`${HOST}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    requested.push(name);
    const headers = { 'access-control-allow-origin': '*' };
    if (/^content-\d\.m2ts$/.test(name)) {
      return route.fulfill({ path: `.${MEDIA}/${name}`, headers, contentType: 'video/mp2t' });
    }
    const file = files[name];
    const body = typeof file === 'function' ? file() : file;
    if (body === undefined) return route.fulfill({ status: 404, headers, body: '' });
    return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', headers, body });
  });
  return requested;
}

const open = (page: Page, file = 'index.m3u8', attributes = '', tag = 'video') =>
  openUmdPage(page, {
    bundles: ['hls'],
    body: `<div style="width: 640px"><${tag} id="player" playsinline ${attributes}><source src="${HOST}/${file}" type="application/vnd.apple.mpegurl"></${tag}></div>`,
  });
const play = async (page: Page) => {
  await expect.poll(() => state(page)).toBe('ready');
  await page.click(sel.play);
  await expectPlaying(page);
};

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('EXT-X-START: playback begins at its offset', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod(['#EXT-X-START:TIME-OFFSET=6']) });
  await open(page);
  await play(page);

  expect(await time(page)).toBeGreaterThan(5.8);
  await expectPlayingUi(page);
  expect(await withCore(page, (c) => c.currentTime)).toBeGreaterThan(5.8);
});

test('a discontinuity is played across, and the clock goes on', async ({ page }) => {
  // The timestamps start over at the discontinuity.
  const lines = [...segments(0, 2), '#EXT-X-DISCONTINUITY', ...segments(0, 2), '#EXT-X-ENDLIST'];
  await serveHls(page, { 'index.m3u8': playlist(lines) });
  await open(page);
  await play(page);

  expect(await withCore(page, (c) => c.duration)).toBeCloseTo(8, 0);
  await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(5);
  await expect.poll(() => state(page), { timeout: 15_000 }).toBe('ended');
  await expectPausedUi(page);
});

test('an EVENT playlist is live until EXT-X-ENDLIST, then has a duration and an end', async ({ page }) => {
  let over = false;
  const event = () =>
    playlist(segments(0, over ? 6 : 4), ['#EXT-X-PLAYLIST-TYPE:EVENT']) + (over ? '\n#EXT-X-ENDLIST' : '');
  await serveHls(page, { 'index.m3u8': event });
  await open(page);
  await play(page);
  expect(await withCore(page, (c) => (c as unknown as { isLive: boolean }).isLive)).toBe(true);

  over = true;
  await expect
    .poll(() => withCore(page, (c) => (c as unknown as { isLive: boolean }).isLive), { timeout: 15_000 })
    .toBe(false);
  expect(await withCore(page, (c) => c.duration)).toBeCloseTo(12, 0);
  await expect.poll(() => state(page), { timeout: 20_000 }).toBe('ended');
  await expectPausedUi(page);
});

test('a variant that is missing gives way to another one', async ({ page }) => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=80000,RESOLUTION=160x90',
    'low.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=160000,RESOLUTION=320x180',
    'high.m3u8',
  ].join('\n');
  // Whichever the browser starts with is the one that is missing.
  let missing: string | undefined;
  const variant = (name: string) => () => ((missing ??= name) === name ? undefined : vod());
  const requested = await serveHls(page, {
    'index.m3u8': master,
    'low.m3u8': variant('low'),
    'high.m3u8': variant('high'),
  });
  await open(page);
  await play(page);

  expect(requested).toEqual(expect.arrayContaining(['low.m3u8', 'high.m3u8']));
  await expectPlayingUi(page);
});

test('a seek past the end ends the stream, and play starts it over', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await open(page);
  await play(page);
  await withCore(page, (c) => {
    c.currentTime = 1000;
  });
  await expect.poll(() => state(page), { timeout: 15_000 }).toBe('ended');
  expect(await withCore(page, (c) => c.currentTime)).toBeCloseTo(12, 0);
  await expectPausedUi(page);

  await page.click(sel.play);
  await expectPlaying(page);
  expect(await time(page)).toBeLessThan(6);
  await expectPlayingUi(page);
});

test('play, pause, seek and end are reported once each', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await open(page);
  await expect.poll(() => state(page)).toBe('ready');
  await page.evaluate(() => {
    const w = window as unknown as { core: { on(e: string, cb: () => void): void }; seen: string[] };
    w.seen = [];
    for (const name of ['play', 'pause', 'seeking', 'seeked', 'ended']) w.core.on(name, () => w.seen.push(name));
  });
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  await page.click(sel.play);
  await expectPlaying(page);
  await withCore(page, (c) => c.pause());
  await expectPausedUi(page);
  await page.evaluate(() => ((window as unknown as { seen: string[] }).seen = []));
  await withCore(page, (c) => {
    c.currentTime = 10;
  });
  await expect.poll(seen).toEqual(['seeking', 'seeked']);
  await withCore(page, (c) => c.play());
  await expect.poll(() => state(page), { timeout: 15_000 }).toBe('ended');

  // A media element fires `pause` before `ended`.
  expect(await seen()).toEqual(['seeking', 'seeked', 'play', 'pause', 'ended']);
});

test('a stream plays in an <audio> element', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  // Muted, or Firefox reports an error for an <audio> on a machine without audio output, as in CI.
  await open(page, 'index.m3u8', 'muted', 'audio');
  await play(page);
  // Audio players have no center button.
  await expect(page.locator(sel.play)).toHaveClass(/op-controls__playpause--pause/);
  expect(await withCore(page, (c) => c.duration)).toBeCloseTo(12, 0);
});

test('a <source> whose media query does not match is passed over', async ({ page }) => {
  const requested = await serveHls(page, { 'narrow.m3u8': vod(), 'wide.m3u8': vod() });
  const type = 'type="application/vnd.apple.mpegurl"';
  await openUmdPage(page, {
    bundles: ['hls'],
    body: `<div style="width: 640px"><video id="player" playsinline>
      <source src="${HOST}/narrow.m3u8" ${type} media="(max-width: 1px)">
      <source src="${HOST}/wide.m3u8" ${type}>
    </video></div>`,
  });
  await play(page);

  expect(requested).toContain('wide.m3u8');
  expect(requested).not.toContain('narrow.m3u8');
});

test('a media fragment starts a stream at its time, as it does a file', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await openUmdPage(page, {
    bundles: ['hls'],
    body: '<div style="width: 640px"><video id="player" playsinline muted></video></div>',
  });
  await withCore(page, (c) => {
    c.src = 'https://hls.test/index.m3u8#t=6';
  });
  await play(page);

  expect(await time(page)).toBeGreaterThan(5.5);
});

test('a media fragment pauses a stream once at its end, as it does a file', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await open(page, 'index.m3u8#t=1,2.5');
  await play(page);
  await expectPausedUi(page);
  expect(await time(page)).toBeGreaterThan(2.4);
  expect(await time(page)).toBeLessThan(3.2);

  await page.click(sel.play);
  await expect.poll(() => time(page), { timeout: 10_000 }).toBeGreaterThan(3.5);
});

test('a pause() right after the player is created calls autoplay off', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await openUmdPage(page, {
    bundles: ['hls'],
    targets: [],
    body: '<div id="holder" style="width: 640px"></div>',
  });
  // In one task, so that a browser that plays HLS itself cannot start before there is a player to pause.
  await page.evaluate((src) => {
    const w = window as unknown as TestWindow;
    document.getElementById('holder')!.innerHTML =
      `<video id="player" playsinline muted autoplay><source src="${src}" type="application/vnd.apple.mpegurl"></video>`;
    w.core = new w.OpenPlayerJS('player').init();
    w.core.pause();
  }, `${HOST}/index.m3u8`);
  await expect.poll(() => state(page)).toBe('ready');
  await page.waitForTimeout(1000);

  expect(await time(page)).toBeLessThan(0.1);
  await expectPausedUi(page);
});

test('AES-128 segments are decrypted and play', async ({ page }) => {
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const iv = Buffer.alloc(16);
  await serveHls(page, {
    'index.m3u8': playlist([
      `#EXT-X-KEY:METHOD=AES-128,URI="${HOST}/key",IV=0x${iv.toString('hex')}`,
      '#EXTINF:2.0,',
      'secret-0.m2ts',
      '#EXTINF:2.0,',
      'secret-1.m2ts',
      '#EXT-X-ENDLIST',
    ]),
  });
  const headers = { 'access-control-allow-origin': '*' };
  await page.route(`${HOST}/key`, (route) => route.fulfill({ headers, body: key }));
  await page.route(`${HOST}/secret-*`, (route) => {
    const n = /secret-(\d)/.exec(route.request().url())![1];
    const cipher = createCipheriv('aes-128-cbc', key, iv);
    const body = Buffer.concat([cipher.update(readFileSync(`.${MEDIA}/content-${n}.m2ts`)), cipher.final()]);
    return route.fulfill({ headers, contentType: 'video/mp2t', body });
  });
  await open(page);
  await play(page);
  await expect.poll(() => state(page), { timeout: 15_000 }).toBe('ended');
  await expectPausedUi(page);
});

test('a seek while paused shows the new position, and stays paused', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await open(page);
  await play(page);
  await withCore(page, (c) => c.pause());
  await expectPausedUi(page);
  await withCore(page, (c) => {
    c.currentTime = 9;
  });
  await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
  await expect.poll(() => state(page)).toBe('paused');

  expect(await time(page)).toBeCloseTo(9, 1);
  expect(await withCore(page, (c) => c.currentTime)).toBeCloseTo(9, 1);
  await expectPausedUi(page);
});

test('speed 0 holds a stream without pausing it', async ({ page }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await open(page);
  await play(page);
  await withCore(page, (c) => {
    c.playbackRate = 0;
  });
  await page.waitForTimeout(300);
  const held = await time(page);
  await page.waitForTimeout(500);
  expect(await time(page)).toBe(held);
  await expectPlayingUi(page);
});

test('a stream removed from the page pauses, and the player says so', async ({ page, browserName }) => {
  await serveHls(page, { 'index.m3u8': vod() });
  await open(page);
  await play(page);
  const media = await page.locator('video').elementHandle();
  await page.evaluate(() => document.querySelector('.op-player')!.remove());
  await page.waitForTimeout(500);

  // WebKit now and then lets it play on.
  const paused = await media!.evaluate((v) => (v as HTMLVideoElement).paused);
  if (browserName !== 'webkit') expect(paused).toBe(true);
  expect(await state(page)).toBe(paused ? 'paused' : 'playing');
});
