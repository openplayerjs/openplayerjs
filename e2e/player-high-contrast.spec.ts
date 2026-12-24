// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import { openPlayer, serveAds } from './helpers/ads';
import { sel } from './helpers/player';

test.describe('Player in high-contrast mode', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chromium emulates forced colors');

  for (const [colorScheme, filter] of [
    ['light', 'brightness(0)'],
    ['dark', 'none'],
  ] as const) {
    test(`the icons stand out from the buttons (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active', colorScheme });
      await serveAds(page, {});
      await openPlayer(page, {});
      const icon = await page.locator(sel.play).evaluate((el) => ({
        filter: getComputedStyle(el, '::before').filter,
        back: getComputedStyle(el).backgroundColor,
      }));
      expect(icon).toEqual({ filter, back: colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)' });
    });
  }
});
