// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { ADS, LONG_AD_CLIP, openPlayer, serveAds, vast } from './helpers/ads';
import { sel } from './helpers/player';

// Clicking the bar's play button leaves focus on it. The bar must still auto-hide (over an ad it
// would count against viewability), and Tab must bring it back with focus moving on from that button.

const focused = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return {
      inControls: !!a?.closest('.op-controls'),
      isPlay: !!a?.matches('.op-controls__playpause'),
      isWrapper: !!a?.matches('.op-player'),
    };
  });

async function startFromBarAndWaitForHide(page: Page) {
  await page.click(sel.play);
  await page.mouse.move(0, 0);
  await expect(page.locator(sel.wrapper)).toHaveClass(/op-controls--hidden/, { timeout: 4_500 });
  expect(await focused(page)).toEqual({ inControls: false, isPlay: false, isWrapper: true });
}

test.describe('Controls auto-hide with a focused control', () => {
  test('content: hides after clicking the bar’s play button; Tab shows it and moves to the next control', async ({
    page,
  }) => {
    await serveAds(page, {});
    await openPlayer(page, {});
    await startFromBarAndWaitForHide(page);
    expect(await page.locator(sel.media).evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);

    await page.keyboard.press('Tab');

    await expect(page.locator(sel.wrapper)).not.toHaveClass(/op-controls--hidden/);
    await expect(page.locator(sel.controls)).not.toHaveAttribute('inert', '');
    expect(await focused(page)).toEqual({ inControls: true, isPlay: false, isWrapper: false });
    // It is the play button's neighbour: one step back returns to it.
    await page.keyboard.press('Shift+Tab');
    expect(await focused(page)).toEqual({ inControls: true, isPlay: true, isWrapper: false });
  });

  test('content: Shift+Tab moves to the control before the play button', async ({ page }) => {
    await serveAds(page, {});
    await openPlayer(page, {});
    await startFromBarAndWaitForHide(page);

    await page.keyboard.press('Shift+Tab');

    await expect(page.locator(sel.wrapper)).not.toHaveClass(/op-controls--hidden/);
    expect(await focused(page)).toEqual({ inControls: true, isPlay: false, isWrapper: false });
  });

  test('linear ad: hides after clicking the bar’s play button; Tab shows it again', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/pre` } }] });
    await startFromBarAndWaitForHide(page);
    expect(await page.locator('video.op-ads__media').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);

    await page.keyboard.press('Tab');

    await expect(page.locator(sel.wrapper)).not.toHaveClass(/op-controls--hidden/);
    expect(await focused(page)).toEqual({ inControls: true, isPlay: false, isWrapper: false });
  });
});
