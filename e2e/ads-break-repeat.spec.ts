// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, type Page, test } from '@playwright/test';
import { ADS, eventNames, openPlayer, serveAds, vast, waitForAdEvent, waitForContent } from './helpers/ads';
import { sel } from './helpers/player';

// When a `once: false` break plays again. Browsers decide the order of `seeking`, `timeupdate`, `ended` and
// `play` on a replay, and whether `ended` is still true by then.

const breakAt = (at: string | number) => ({
  breaks: [{ id: 'brk', at, once: false, source: { type: 'VAST', src: `${ADS}/tag` } }],
});

const seek = (page: Page, to: number) =>
  page.evaluate((time) => {
    (window as unknown as { core: { currentTime: number } }).core.currentTime = time;
  }, to);

const breaks = async (page: Page) => (await eventNames(page)).filter((name) => name === 'ads:break:start').length;

const contentEnded = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('#player')?.ended), { timeout: 20_000 })
    .toBe(true);

test.beforeEach(async ({ page }) => {
  await serveAds(page, { tag: vast({ id: 'ad' }) });
});

test('a mid-roll plays again after a seek back before it, and only then', async ({ page }) => {
  await openPlayer(page, breakAt(2));
  await page.click(sel.play);
  await waitForAdEvent(page, 'ads:break:end');
  await waitForContent(page, 3);
  expect(await breaks(page)).toBe(1);

  await seek(page, 1);
  await waitForAdEvent(page, 'ads:break:end', 2);
  await waitForContent(page, 3);
  expect(await breaks(page)).toBe(2);
});

test('a mid-roll does not play again after a seek back that stays past it', async ({ page }) => {
  await openPlayer(page, breakAt(2));
  await page.click(sel.play);
  await waitForAdEvent(page, 'ads:break:end');
  await waitForContent(page, 4);
  await seek(page, 3);
  await waitForContent(page, 4.5);
  expect(await breaks(page)).toBe(1);
});

test('a mid-roll does not play again when the ended content is resumed past it', async ({ page }) => {
  await openPlayer(page, breakAt(2));
  await page.click(sel.play);
  await waitForAdEvent(page, 'ads:break:end');
  await waitForContent(page, 3);
  await seek(page, 5);
  await contentEnded(page);

  await seek(page, 4);
  await page.evaluate(() => void (window as unknown as { core: { play(): Promise<void> } }).core.play());
  await waitForContent(page, 4.5);
  expect(await breaks(page)).toBe(1);
});

const replays: Record<string, (page: Page) => Promise<void>> = {
  'the play button': (page) => page.click(sel.play),
  'core.play()': (page) =>
    page.evaluate(() => void (window as unknown as { core: { play(): Promise<void> } }).core.play()),
  'a seek to the start and the play button': async (page) => {
    await seek(page, 0);
    await page.click(sel.play);
  },
};

for (const [how, replay] of Object.entries(replays)) {
  test(`a pre-roll plays again when the ended content is replayed with ${how}`, async ({ page }) => {
    await openPlayer(page, breakAt('preroll'));
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);
    await seek(page, 5);
    await contentEnded(page);
    expect(await breaks(page)).toBe(1);

    await replay(page);
    await waitForAdEvent(page, 'ads:break:end', 2);
    await waitForContent(page, 1);
    expect(await breaks(page)).toBe(2);
  });

  test(`a post-roll plays again when the content ends again after ${how}`, async ({ page }) => {
    await openPlayer(page, breakAt('postroll'));
    await page.click(sel.play);
    await waitForContent(page, 1);
    await seek(page, 5);
    await waitForAdEvent(page, 'ads:break:end');
    expect(await breaks(page)).toBe(1);

    await replay(page);
    await expect
      .poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('#player')?.ended))
      .toBe(false);
    await waitForContent(page, 1);
    await seek(page, 5);
    await waitForAdEvent(page, 'ads:break:end', 2);
    expect(await breaks(page)).toBe(2);
  });
}

test('a pre-roll does not play again after a seek to the start before the content ended', async ({ page }) => {
  await openPlayer(page, breakAt('preroll'));
  await page.click(sel.play);
  await waitForAdEvent(page, 'ads:break:end');
  await waitForContent(page, 2);
  await seek(page, 0);
  await expect
    .poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('#player')!.currentTime))
    .toBeLessThan(1);
  await waitForContent(page, 2);
  expect(await breaks(page)).toBe(1);
});
