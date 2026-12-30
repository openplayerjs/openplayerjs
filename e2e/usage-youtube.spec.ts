// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import { sel } from './helpers/player';
import {
  CONTENT,
  expectPausedUi,
  expectPlaying,
  expectPlayingUi,
  openUmdPage,
  pageErrors,
  withCore,
  type TestWindow,
} from './helpers/umd';
import { serveYouTube, type YouTubeWindow } from './helpers/youtube';

/** Real pages: the YouTube engine, against a stand-in for its API. No test may cause an error in the page. */

const yt = `<div style="width: 640px"><video id="player"><source src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" type="video/youtube"></video></div>`;
const coreTime = (page: Page) => withCore(page, (c) => c.currentTime);

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('YouTube: play, pause, seek, volume, end, restart', async ({ page }) => {
  await serveYouTube(page, { duration: 12 });
  await openUmdPage(page, { body: yt, bundles: ['youtube'] });
  await expect.poll(() => withCore(page, (c) => c.state.current)).toBe('ready');
  await expectPausedUi(page);
  await page.click(sel.play);
  await expect.poll(() => coreTime(page)).toBeGreaterThan(0.5);
  await expectPlayingUi(page);
  await page.focus(sel.wrapper);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => coreTime(page)).toBeGreaterThan(5);
  await expectPlayingUi(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('m');
  expect(
    await page.evaluate(() => {
      const p = (window as unknown as YouTubeWindow).yt[0];
      return [p.volume, p.silent];
    })
  ).toEqual([0, true]);
  await page.keyboard.press('m');
  expect(
    await page.evaluate(() => {
      const p = (window as unknown as YouTubeWindow).yt[0];
      return [Math.round(p.volume), p.silent];
    })
  ).toEqual([90, false]);
  await page.mouse.click(100, 100);
  await expectPausedUi(page);
  const box = (await page.locator('.op-controls__progress--seek').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2);
  await expect.poll(() => coreTime(page)).toBeGreaterThan(10);
  await expectPausedUi(page);
  await page.click(sel.play);
  await expect.poll(() => withCore(page, (c) => c.state.current), { timeout: 15000 }).toBe('ended');
  await expectPausedUi(page);
  await page.click(sel.play);
  await expect.poll(() => coreTime(page)).toBeLessThan(5);
  await expectPlayingUi(page);
});

test('YouTube ↔ file, with volume and speed', async ({ page }) => {
  await serveYouTube(page);
  await openUmdPage(page, { bundles: ['youtube'] });
  await page.click(sel.play);
  await expectPlaying(page);
  await withCore(page, (c) => {
    c.volume = 0.3;
  });
  await withCore(page, (c) => {
    c.src = 'https://youtu.be/dQw4w9WgXcQ';
    return c.play();
  });
  await expect.poll(() => coreTime(page), { timeout: 10000 }).toBeGreaterThan(0.5);
  await expectPlayingUi(page);
  expect(await page.locator('#player').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  expect(await page.evaluate(() => Math.round((window as unknown as YouTubeWindow).yt[0].volume))).toBe(30);
  await withCore(
    page,
    (c, s) => {
      c.src = s as string;
      return c.play();
    },
    CONTENT
  );
  await expect(page.locator('iframe')).toHaveCount(0);
  await expectPlaying(page);
  await expectPlayingUi(page);
  await expect(page.locator('#player')).toBeVisible();
  expect(await page.locator('#player').evaluate((v: HTMLVideoElement) => v.volume)).toBeCloseTo(0.3);
  await withCore(page, (c) => {
    c.src = 'https://youtu.be/dQw4w9WgXcQ';
  });
  await page.waitForTimeout(600);
  await expectPausedUi(page);
  await withCore(page, (c) => c.destroy());
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.locator('#player')).toBeVisible();
});

test('YouTube: play at once, before it is ready', async ({ page }) => {
  await serveYouTube(page);
  await openUmdPage(page, {
    bundles: ['youtube'],
    targets: [],
    body: '<div style="width:640px"><video id="player"><source src="https://youtu.be/dQw4w9WgXcQ" type="video/youtube"></video></div>',
  });
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.core = new w.OpenPlayerJS('player', { startTime: 5, startVolume: 0.2 }).init();
    document.querySelector<HTMLElement>('.op-controls__playpause')!.click();
  });
  await expect.poll(() => withCore(page, (c) => c.currentTime)).toBeGreaterThan(5.3);
  await expectPlayingUi(page);
  expect(await page.evaluate(() => (window as unknown as YouTubeWindow).yt[0].volume)).toBeCloseTo(20);
});
