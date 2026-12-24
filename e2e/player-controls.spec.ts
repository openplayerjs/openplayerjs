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

test.describe('Player progress bar and held keys', () => {
  test('the buffered part of the progress bar is filled and visible', async ({ page }) => {
    await serveAds(page, {});
    await openPlayer(page, {});
    await clickPlay(page);

    const buffer = page.locator('.op-controls__progress--buffer');
    await expect.poll(() => buffer.evaluate((el: HTMLProgressElement) => el.value)).toBeGreaterThan(0);
    await expect(buffer).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  });

  for (const key of ['Space', 'Enter']) {
    test(`holding ${key} on the play button toggles playback once`, async ({ page }) => {
      await serveAds(page, {});
      await openPlayer(page, {});
      await page.evaluate(() => {
        const w = window as unknown as { core: { on(e: string, cb: () => void): void }; toggles: string[] };
        w.toggles = [];
        for (const name of ['cmd:play', 'cmd:pause']) w.core.on(name, () => w.toggles.push(name));
      });
      await page.focus(sel.play);

      // Each further `down` of a key already down is a repeat.
      for (let i = 0; i < 4; i++) await page.keyboard.down(key);
      await page.keyboard.up(key);
      await page.waitForTimeout(500);

      expect(await page.evaluate(() => (window as unknown as { toggles: string[] }).toggles)).toEqual(['cmd:play']);
    });
  }
});
