// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { sel, serveStream } from './helpers/player';
import {
  CONTENT,
  expectPausedUi,
  expectPlaying,
  expectPlayingUi,
  openUmdPage,
  pageErrors,
  state,
  time,
  withCore,
} from './helpers/umd';
import { serveYouTube, type YouTubeWindow } from './helpers/youtube';

/** Real pages: what the viewer sees when a source or the network fails, and that Play goes on from there. No test may cause an error in the page. */

const HLS = 'https://test-streams.mux.dev/x.m3u8';
const hls = (attributes = '', extra = '') =>
  `<div style="width: 640px"><video id="player" playsinline ${attributes}><source src="${HLS}" type="application/x-mpegURL">${extra}</video></div>`;
const yt = `<div style="width: 640px"><video id="player"><source src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" type="video/youtube"></video></div>`;
const ready = (page: Page) => expect.poll(() => state(page)).toBe('ready');
const start = async (page: Page) => {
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

test('an HLS stream that is not there offers to play, and a new source recovers', async ({ page }) => {
  await page.route('https://test-streams.mux.dev/**', (r) =>
    r.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' })
  );
  await openUmdPage(page, { body: hls('preload="none"'), bundles: ['hls'] });
  await page.click(sel.play);
  await expect.poll(() => withCore(page, (c) => c.state.current), { timeout: 20000 }).toBe('error');
  await expectPausedUi(page);
  await withCore(
    page,
    (c, s) => {
      c.src = s as string;
    },
    CONTENT
  );
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('an HLS stream resumes on play after the network was lost', async ({ page }) => {
  await serveStream(page);
  let down = false;
  await page.route('**/interstitials/content-*', (r) => (down ? r.abort('internetdisconnected') : r.fallback()));
  await openUmdPage(page, {
    body: hls(),
    bundles: ['hls'],
    config: {
      hls: {
        maxBufferLength: 2,
        maxMaxBufferLength: 2,
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 2000,
            maxLoadTimeMs: 2000,
            timeoutRetry: null,
            errorRetry: { maxNumRetry: 1, retryDelayMs: 100, maxRetryDelayMs: 100 },
          },
        },
      },
    },
  });
  await page.click(sel.play);
  await expectPlaying(page);
  down = true;
  await expect.poll(() => withCore(page, (c) => c.state.current), { timeout: 20000 }).toMatch(/error|waiting/);
  await page.waitForTimeout(3000);
  down = false;
  const t = await time(page);
  await page.click(sel.play);
  await page.waitForTimeout(1500);
  await page.click(sel.play);
  await page.waitForTimeout(1500);
  expect(await time(page)).toBeGreaterThan(t);
});

test('a blocked YouTube API offers to play', async ({ page }) => {
  await serveYouTube(page, { blocked: true });
  await openUmdPage(page, { body: yt, bundles: ['youtube'] });
  await page.click(sel.play);
  await expect.poll(() => withCore(page, (c) => c.state.current)).toBe('error');
  await expectPausedUi(page);
});

test('slow connection: loader on a stall and on a seek while paused', async ({ page }) => {
  await serveStream(page);
  let hold = false;
  const held: (() => void)[] = [];
  await page.route('**/interstitials/content-*', async (r) => {
    if (hold) await new Promise<void>((x) => held.push(x));
    await r.fallback();
  });
  await openUmdPage(page, {
    bundles: ['hls'],
    config: { hls: { maxBufferLength: 2, maxMaxBufferLength: 2 } },
    body: `<div style="width:640px"><video id="player"><source src="${HLS}" type="application/x-mpegURL"></video></div>`,
  });
  await expect.poll(() => state(page)).toBe('ready');
  await start(page);
  hold = true;
  await expect(page.locator('.op-player__loader')).toBeVisible({ timeout: 12_000 });
  await expect(page.locator(sel.play)).toHaveClass(/--pause/);
  hold = false;
  held.splice(0).forEach((f) => f());
  await expectPlaying(page);
  await expectPlayingUi(page);
  await page.mouse.move(200, 100);
  await page.mouse.move(210, 110); // the bar has hidden meanwhile
  await page.click(sel.play);
  await expectPausedUi(page);
  hold = true;
  await withCore(page, (c) => {
    c.currentTime = 11;
  });
  await expect(page.locator('.op-player__loader')).toBeVisible();
  hold = false;
  held.splice(0).forEach((f) => f());
  await expectPausedUi(page);
  expect(await time(page)).toBeCloseTo(11, 0);
});

test('HLS 404 falls back to the file under the click', async ({ page }) => {
  await page.route('https://test-streams.mux.dev/**', (r) =>
    r.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' })
  );
  await openUmdPage(page, {
    bundles: ['hls'],
    body: hls('preload="none"', `<source src="${CONTENT}" type="video/webm">`),
  });
  await start(page);
  await expectPlayingUi(page);
  expect(await state(page)).toBe('playing');
});

test('network lost before the start of an HLS stream', async ({ page }) => {
  let down = true;
  await serveStream(page);
  await page.route('https://test-streams.mux.dev/**', (r) => (down ? r.abort('internetdisconnected') : r.fallback()));
  const policy = {
    default: {
      maxTimeToFirstByteMs: 2000,
      maxLoadTimeMs: 2000,
      timeoutRetry: null,
      errorRetry: { maxNumRetry: 0, retryDelayMs: 0, maxRetryDelayMs: 0 },
    },
  };
  await openUmdPage(page, { bundles: ['hls'], config: { hls: { manifestLoadPolicy: policy } }, body: hls() });
  await expect.poll(() => state(page)).toBe('error');
  await expectPausedUi(page);
  down = false;
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
  await expect.poll(() => state(page)).toBe('playing');
});

test('network lost while paused, speed kept', async ({ page }) => {
  await serveStream(page);
  let down = false;
  await page.route('**/interstitials/content-*', (r) => (down ? r.abort('internetdisconnected') : r.fallback()));
  const policy = {
    default: {
      maxTimeToFirstByteMs: 2000,
      maxLoadTimeMs: 2000,
      timeoutRetry: null,
      errorRetry: { maxNumRetry: 0, retryDelayMs: 0, maxRetryDelayMs: 0 },
    },
  };
  await openUmdPage(page, {
    bundles: ['hls'],
    config: { hls: { maxBufferLength: 2, maxMaxBufferLength: 2, fragLoadPolicy: policy } },
    body: hls(),
  });
  await ready(page);
  await start(page);
  await withCore(page, (c) => {
    c.playbackRate = 1.25;
  });
  await page.click(sel.play);
  await expectPausedUi(page);
  down = true;
  await withCore(page, (c) => {
    c.currentTime = 9;
  });
  await expect.poll(() => state(page)).toBe('error');
  await expectPausedUi(page);
  down = false;
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
  expect(await time(page)).toBeGreaterThan(8.9);
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.25);
});

test('a YouTube error falls back to a file', async ({ page }) => {
  await serveYouTube(page);
  await openUmdPage(page, {
    bundles: ['youtube'],
    body: `<div style="width:640px"><video id="player"><source src="https://youtu.be/dQw4w9WgXcQ" type="video/youtube"><source src="${CONTENT}" type="video/webm"></video></div>`,
  });
  await ready(page);
  await page.click(sel.play);
  await expect.poll(() => withCore(page, (c) => c.currentTime)).toBeGreaterThan(0.3);
  await page.evaluate(() => {
    const p = (window as unknown as YouTubeWindow).yt[0];
    p.state = 2;
    p.opts.events.onError({ data: 150 });
  });
  await expectPlaying(page, '#player');
  await expectPlayingUi(page);
  await expect(page.locator('iframe')).toHaveCount(0);
});
