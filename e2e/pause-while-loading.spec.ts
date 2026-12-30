// The last play or pause before something has loaded decides whether it starts, whatever the media: once paused,
// twice plays, three times paused, and so on. It is what HTML's play() and pause() do on a `<video>` that loads.
// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import {
  ADS,
  contentTime,
  nonLinearVast,
  openPlayer,
  serveAds,
  vast,
  vmap,
  waitForAdEvent,
  waitForContent,
} from './helpers/ads';
import { sel, serveStream } from './helpers/player';
import {
  expectPausedUi,
  expectPlaying,
  expectPlayingUi,
  openUmdPage,
  pageErrors,
  video,
  withCore,
} from './helpers/umd';
import { serveYouTube } from './helpers/youtube';

const AD = 'video.op-ads__media';
const LOAD_MS = 2500;
const CLICKS = [1, 2, 3, 4];
const source = (tag: string) => ({ type: 'VAST', src: `${ADS}/${tag}` });

const delay = (page: Page, url: string | RegExp, ms = LOAD_MS) =>
  page.route(url, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fallback().catch(() => undefined);
  });
// A page has not loaded until its video has, unless that preloads nothing.
const SLOW = '/e2e/fixtures/ads/slow.webm';
const serveSlowFile = (page: Page) =>
  page.route(`**${SLOW}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, LOAD_MS));
    await route.continue({ url: route.request().url().replace('slow.webm', 'content.webm') }).catch(() => undefined);
  });
const showsPause = (page: Page, shown: boolean) => {
  const button = expect(page.locator(sel.play));
  return shown ? button.toHaveClass(/--pause/) : button.not.toHaveClass(/--pause/);
};
const corePause = (page: Page) => page.evaluate(() => (window as unknown as { core: { pause(): void } }).core.pause());
const adState = (page: Page) =>
  page.locator(AD).evaluate((v: HTMLVideoElement) => ({ paused: v.paused, time: v.currentTime }));

/** Each click shows at once whether it will play. */
async function clickWhileLoading(page: Page, count: number, click = () => page.click(sel.play)): Promise<void> {
  for (let i = 1; i <= count; i++) {
    await click();
    await showsPause(page, i % 2 === 0);
  }
}

async function expectAdPaused(page: Page): Promise<void> {
  await page.waitForSelector(AD, { state: 'attached', timeout: 15_000 });
  await page.waitForTimeout(500);
  expect(await adState(page)).toEqual({ paused: true, time: 0 });
  await showsPause(page, false);
}

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.describe('Pausing while an ad loads', () => {
  const startLoading = async (page: Page, when: 'preroll' | 'midroll', tag = 'ad') => {
    await openPlayer(page, { breaks: [{ id: 'b', at: when === 'preroll' ? when : 1, source: source(tag) }] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:requested');
  };

  for (const when of ['preroll', 'midroll'] as const) {
    for (const count of CLICKS) {
      test(`${when}, ${count} clicks`, async ({ page }) => {
        const server = await serveAds(page, { ad: vast({ id: 'ad' }) });
        await delay(page, `${ADS}/ad`);
        await startLoading(page, when);
        await clickWhileLoading(page, count);
        if (count % 2) {
          await expectAdPaused(page);
          expect(server.tracked).not.toContain('ad/impression');
          await page.click(sel.play);
        }
        await waitForAdEvent(page, 'ads:quartile');
        await showsPause(page, true);
        await waitForAdEvent(page, 'ads:break:end');
        await waitForContent(page, (await contentTime(page)) + 0.4);
        await showsPause(page, true);
      });
    }

    for (const count of [1, 2]) {
      test(`${when} that fails, ${count} clicks`, async ({ page }) => {
        await serveAds(page, {});
        // The player asks twice, and the content is only 6 s long.
        await delay(page, `${ADS}/ad`, 900);
        await startLoading(page, when);
        await clickWhileLoading(page, count);
        await waitForAdEvent(page, 'ads:error');
        await page.waitForTimeout(300);
        const time = await contentTime(page);
        if (count === 1) {
          await page.waitForTimeout(500);
          expect(await contentTime(page)).toBe(time);
          await expectPausedUi(page);
          await page.click(sel.play);
        }
        await waitForContent(page, time + 0.4);
        await expectPlayingUi(page);
      });
    }
  }

  test('space key and video area', async ({ page }) => {
    await serveAds(page, { ad: vast({ id: 'ad' }) });
    await delay(page, `${ADS}/ad`);
    await startLoading(page, 'preroll');
    await page.locator(sel.play).press('Space');
    await showsPause(page, false);
    await page.click('.op-player__play');
    await showsPause(page, true);
    await page.locator(sel.play).press('Space');
    await expectAdPaused(page);
  });

  test('pause() twice is still paused', async ({ page }) => {
    await serveAds(page, { ad: vast({ id: 'ad' }) });
    await delay(page, `${ADS}/ad`);
    await startLoading(page, 'preroll');
    await corePause(page);
    await corePause(page);
    await expectAdPaused(page);
  });

  test('pause() while a post-roll loads: it starts paused, and the content stays ended', async ({ page }) => {
    await serveAds(page, { ad: vast({ id: 'ad' }) });
    await delay(page, `${ADS}/ad`);
    await openPlayer(page, { breaks: [{ id: 'b', at: 'postroll', source: source('ad') }] });
    await page.click(sel.play);
    await waitForContent(page, 0.2);
    await page.evaluate(() => (document.querySelector<HTMLVideoElement>('#player')!.currentTime = 5.3));
    await waitForAdEvent(page, 'ads:requested');
    await expect(page.locator(sel.play)).toHaveClass(/--replay/);
    await corePause(page);
    await expectAdPaused(page);
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await expect(page.locator(sel.play)).toHaveClass(/--replay/);
  });

  for (const count of [1, 2]) {
    test(`VMAP that schedules a pre-roll, ${count} clicks`, async ({ page }) => {
      await serveAds(page, { vmap: vmap([{ offset: 'start', id: 'b', tag: `${ADS}/ad` }]), ad: vast({ id: 'ad' }) });
      await delay(page, `${ADS}/vmap`);
      await openPlayer(page, { sources: [{ type: 'VMAP', src: `${ADS}/vmap` }] });
      await page.click(sel.play);
      await clickWhileLoading(page, count);
      if (count === 1) {
        await expectAdPaused(page);
        await page.click(sel.play);
      }
      await waitForAdEvent(page, 'ads:quartile');
    });
  }

  test('non-linear pre-roll: the content stays paused under it', async ({ page }) => {
    await serveAds(page, { ad: nonLinearVast() });
    await delay(page, `${ADS}/ad`);
    await openPlayer(page, { breaks: [{ id: 'b', at: 'preroll', source: { ...source('ad'), type: 'NONLINEAR' } }] });
    await page.click(sel.play);
    await clickWhileLoading(page, 1);
    await page.waitForSelector('.op-ads__nonlinear');
    await page.waitForTimeout(400);
    expect(await contentTime(page)).toBeLessThan(0.1);
    await page.click(sel.play);
    await waitForContent(page, 0.3);
  });
});

test.describe('Pausing while the content loads', () => {
  const media: Record<string, (page: Page) => Promise<void>> = {
    file: async (page) => {
      await serveSlowFile(page);
      await openUmdPage(page, { body: `<div style="width: 640px">${video('preload="none"', SLOW)}</div>` });
    },
    HLS: async (page) => {
      await serveStream(page);
      await delay(page, /mux\.dev/, 1200);
      await openUmdPage(page, {
        body: '<div style="width: 640px"><video id="player" playsinline><source src="https://test-streams.mux.dev/x.m3u8" type="application/x-mpegURL"></video></div>',
        bundles: ['hls'],
      });
    },
    YouTube: async (page) => {
      await serveYouTube(page, { readyAfter: LOAD_MS });
      await openUmdPage(page, {
        body: '<div style="width: 640px"><video id="player"><source src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" type="video/youtube"></video></div>',
        bundles: ['youtube'],
      });
    },
  };
  const time = (page: Page) => withCore(page, (core) => core.currentTime);

  for (const [name, open] of Object.entries(media)) {
    for (const count of CLICKS) {
      test(`${name}, ${count} clicks`, async ({ page }) => {
        await open(page);
        await page.click(sel.play);
        await showsPause(page, true);
        await clickWhileLoading(page, count);
        expect(await time(page)).toBe(0);
        if (count % 2) {
          await page.waitForTimeout(LOAD_MS + 1500);
          expect(await time(page)).toBe(0);
          await expectPausedUi(page);
          await page.click(sel.play);
        }
        await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(0.3);
        await expectPlayingUi(page);
      });
    }
  }

  test('a pause calls off autoplay', async ({ page }) => {
    await serveSlowFile(page);
    await openUmdPage(page, { body: `<div style="width: 640px">${video('muted')}</div>` });
    await withCore(
      page,
      (core, src) => {
        document.querySelector('video')!.autoplay = true;
        core.src = src;
      },
      SLOW
    );
    await corePause(page);
    await page.waitForTimeout(LOAD_MS + 1000);
    expect(await time(page)).toBe(0);
    await page.click(sel.play);
    await expectPlaying(page);
  });
});
