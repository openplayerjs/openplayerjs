// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import { ADS, LONG_AD_CLIP, contentTime, openPlayer, serveAds, vast, waitForAdEvent } from './helpers/ads';
import { clickPlay, sel } from './helpers/player';

test.describe('Player keyboard and fullscreen', () => {
  for (const key of ['ArrowRight', 'End']) {
    test(`${key} during a pre-roll does not move the content`, async ({ page }) => {
      await serveAds(page, { 'pre.xml': vast({ id: 'pre', media: LONG_AD_CLIP }) });
      await openPlayer(page, { sources: [{ type: 'VAST', src: `${ADS}/pre.xml` }] });
      await page.click(sel.play);
      await waitForAdEvent(page, 'ads:ad:start');
      await page.focus(sel.wrapper);
      await page.keyboard.press(key);
      await waitForAdEvent(page, 'ads:break:end');
      await expect.poll(() => contentTime(page)).toBeGreaterThan(0);
      expect(await contentTime(page)).toBeLessThan(3);
    });
  }

  test('F enters and leaves fullscreen; the cursor hides with the controls', async ({ page }) => {
    await serveAds(page, {});
    await openPlayer(page, {});
    const isFullscreen = () => page.evaluate(() => !!document.fullscreenElement);
    await clickPlay(page);
    await page.focus(sel.wrapper);
    await page.keyboard.press('f');
    await expect.poll(isFullscreen).toBe(true);

    await page.mouse.move(200, 200);
    await page.mouse.move(210, 210);
    await expect(page.locator(sel.wrapper)).toHaveClass(/op-controls--hidden/, { timeout: 5_000 });
    await expect(page.locator('.op-media')).toHaveCSS('cursor', 'none');

    await page.keyboard.press('f');
    await expect.poll(isFullscreen).toBe(false);
  });
});
