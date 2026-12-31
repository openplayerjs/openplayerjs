// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sel } from './helpers/player';
import { expectPlaying, state, withCore } from './helpers/umd';

/**
 * HLS played by the browser itself, without the hls bundle. The page and the streams come from a server of their own:
 * WebKit loads such streams outside of what `page.route()` sees, and Chromium cannot read them once a page has routes.
 */

const TYPE = 'application/vnd.apple.mpegurl';
const HEADER = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0'];
const segments = (count: number) =>
  Array.from({ length: count }, (_, n) => `#EXTINF:2.0,\ncontent-${n}.m2ts`).join('\n');

const files: Record<string, string> = {
  'vod.m3u8': [...HEADER, segments(6), '#EXT-X-ENDLIST'].join('\n'),
  'subtitled.m3u8': [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",AUTOSELECT=YES,URI="en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=80000,RESOLUTION=160x90,SUBTITLES="s"',
    'vod.m3u8',
  ].join('\n'),
  'en.m3u8': [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:12',
    '#EXTINF:12.0,',
    'en.vtt',
    '#EXT-X-ENDLIST',
  ].join('\n'),
  'en.vtt': 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n\n00:00.000 --> 00:11.000\nHello',
};

const pageFor = (site: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Native HLS</title>
  <link rel="stylesheet" href="${site}/packages/player/dist/openplayer.css"></head>
  <body><div style="width: 640px"><video id="player" muted playsinline></video></div>
  <script src="${site}/packages/player/dist/openplayer.js"></script>
  <script>window.core = new OpenPlayerJS('player').init();</script></body></html>`;

let server: Server;
let host = '';
/** Where the bundles are. */
let site = '';
let over = false;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const name = new URL(req.url ?? '/', 'http://localhost').pathname.slice(1);
    let body: Buffer | undefined;
    if (name === 'page.html') body = Buffer.from(pageFor(site));
    else if (/^content-\d\.m2ts$/.test(name)) body = readFileSync(`e2e/fixtures/interstitials/${name}`);
    else if (name === 'event.m3u8') {
      const lines = [
        ...HEADER,
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        segments(over ? 6 : 4),
        ...(over ? ['#EXT-X-ENDLIST'] : []),
      ];
      body = Buffer.from(lines.join('\n'));
    } else if (files[name]) body = Buffer.from(files[name]);
    if (!body) return res.writeHead(404).end();

    const types: Record<string, string> = { html: 'text/html', m3u8: TYPE, vtt: 'text/vtt', m2ts: 'video/mp2t' };
    const type = types[name.split('.').pop() ?? ''];
    const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-type': type };
    const [, from, to] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '') ?? [];
    if (from === undefined) return res.writeHead(200, { ...headers, 'content-length': body.length }).end(body);
    const last = Math.min(to ? Number(to) : Infinity, body.length - 1);
    const part = body.subarray(Number(from), last + 1);
    const range = `bytes ${from}-${last}/${body.length}`;
    return res.writeHead(206, { ...headers, 'content-length': part.length, 'content-range': range }).end(part);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  host = `http://localhost:${(server.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const isLive = (page: Page) => withCore(page, (c) => (c as unknown as { isLive: boolean }).isLive);

async function play(page: Page, file: string) {
  await page.goto(`${host}/page.html`);
  await page.waitForFunction(() => 'core' in window);
  await withCore(
    page,
    (c, src) => {
      c.src = src;
      void c.play();
    },
    `${host}/${file}`
  );
  await expectPlaying(page);
}

test.beforeEach(async ({ page, baseURL }) => {
  over = false;
  site = baseURL ?? '';
  const native = await page.evaluate((type) => document.createElement('video').canPlayType(type) !== '', TYPE);
  test.skip(!native, 'This browser does not play HLS by itself');
});

test('a live event stops being live once it is over', async ({ page }) => {
  await play(page, 'event.m3u8');
  await expect.poll(() => isLive(page)).toBe(true);
  await expect(page.locator('.op-controls__duration')).toHaveText('Live');
  await expect(page.locator(sel.progress)).toHaveAttribute('aria-hidden', 'true');

  over = true;
  await expect.poll(() => isLive(page), { timeout: 20_000 }).toBe(false);
  expect(await withCore(page, (c) => Number.isFinite(c.duration))).toBe(true);
  await expect(page.locator('.op-controls__duration')).toHaveText(/^00:1\d$/);
  await expect(page.locator(sel.progress)).toHaveAttribute('aria-hidden', 'false');
  await expect.poll(() => state(page), { timeout: 20_000 }).toBe('ended');
});

test('subtitles inside the stream bring up the captions button', async ({ page, browserName }) => {
  test.skip(browserName === 'chromium', 'Chromium offers no tracks for the subtitles of a stream');
  await play(page, 'subtitled.m3u8');

  const captions = page.locator(sel.captions);
  // Not toBeVisible(), which the controls hiding themselves would fail.
  await expect(captions).not.toHaveCSS('display', 'none');
  await captions.dispatchEvent('click');
  await expect(captions).toHaveAttribute('aria-pressed', 'true');
  const showing = await page.evaluate(
    () => [...document.querySelector('video')!.textTracks].filter((t) => t.mode === 'showing').length
  );
  expect(showing).toBe(1);
});
