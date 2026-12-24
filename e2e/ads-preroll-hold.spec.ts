// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, type Page, test } from '@playwright/test';
import {
  ADS,
  contentTime,
  iframeNonLinearVast,
  openPlayer,
  serveAds,
  vast,
  waitForAdEvent,
  waitForContent,
} from './helpers/ads';
import { sel } from './helpers/player';

// The content waits for a pre-roll whose tag is slow, however often it is asked to play meanwhile.

const TAG_DELAY_MS = 1_500;
const source = (tag: string) => ({ type: 'VAST', src: `${ADS}/${tag}` });

async function serveSlowly(page: Page, tags: Record<string, string>) {
  await serveAds(page, tags);
  await page.context().route(`${ADS}/**`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, TAG_DELAY_MS));
    await route.fallback();
  });
}

// Not the play button: when the content plays by mistake, a second click pauses it and hides that.
const play = (page: Page) =>
  page.evaluate(() => void (window as unknown as { core: { play(): Promise<void> } }).core.play());

async function playTwice(page: Page) {
  await play(page);
  await waitForAdEvent(page, 'ads:requested');
  // Core ignores a repeated play until the content is ready.
  await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('#player')!.readyState >= 3);
  await page.waitForTimeout(200);
  await play(page);
}

for (const [how, start] of [
  ['one click on the play button', (page: Page) => page.click(sel.play)],
  ['playing twice', playTwice],
] as const) {
  test(`${how} does not start the content while the pre-roll loads`, async ({ page }) => {
    await serveSlowly(page, { ok: vast({ id: 'ad' }) });
    await openPlayer(page, { breaks: [{ at: 'preroll', source: source('ok') }] });
    await start(page);
    await waitForAdEvent(page, 'ads:ad:start');
    expect(await contentTime(page)).toBeLessThan(0.3);

    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);
  });
}

test('a second play is held through a waterfall, and the content plays when every source fails', async ({ page }) => {
  await serveSlowly(page, {});
  await openPlayer(page, { breaks: [{ at: 'preroll', sources: [source('missing-1'), source('missing-2')] }] });
  await playTwice(page);
  await waitForAdEvent(page, 'ads:requested', 2);
  await play(page);
  await page.waitForTimeout(TAG_DELAY_MS / 2);
  expect(await contentTime(page)).toBeLessThan(0.3);

  await waitForAdEvent(page, 'ads:break:end');
  await waitForContent(page, 1);
});

test('the content does not play while the second of two pre-rolls loads', async ({ page }) => {
  await serveSlowly(page, { a: vast({ id: 'a' }), b: vast({ id: 'b' }) });
  await openPlayer(page, {
    breaks: [
      { id: 'a', at: 'preroll', source: source('a') },
      { id: 'b', at: 'preroll', source: source('b') },
    ],
  });
  await page.click(sel.play);
  await waitForAdEvent(page, 'ads:ad:start', 2);
  expect(await contentTime(page)).toBeLessThan(0.3);

  await waitForAdEvent(page, 'ads:break:end', 2);
  await waitForContent(page, 1);
});

test('a non-linear mid-roll does not start content the viewer paused while it loaded', async ({ page }) => {
  await serveSlowly(page, { banner: iframeNonLinearVast('https://creative.test/banner.html') });
  await openPlayer(page, { breaks: [{ at: 1, source: { type: 'NONLINEAR', src: `${ADS}/banner` } }] });
  await page.click(sel.play);
  await waitForAdEvent(page, 'ads:requested');
  await page.click(sel.play);
  const pausedAt = await contentTime(page);

  await page.waitForSelector('.op-ads__nonlinear-item');
  await page.waitForTimeout(500);
  expect(await contentTime(page)).toBeLessThan(pausedAt + 0.2);
});

test('autoPlayOnReady plays the pre-roll without a click, then the content', async ({ page }) => {
  const server = await serveAds(page, { ok: vast({ id: 'ad' }) });
  await openPlayer(page, { autoPlayOnReady: true, breaks: [{ at: 'preroll', source: source('ok') }] });

  await waitForAdEvent(page, 'ads:ad:start');
  expect(await contentTime(page)).toBeLessThan(0.3);
  await waitForAdEvent(page, 'ads:break:end');
  await waitForContent(page, 1);

  expect(server.tracked.filter((path) => path === 'ad/impression')).toHaveLength(1);
});
