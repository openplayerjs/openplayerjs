// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import {
  adLog,
  ADS,
  eventNames,
  LONG_AD_CLIP,
  openPlayer,
  serveAds,
  vast,
  waitForAdEvent,
  waitForContent,
} from './helpers/ads';
import { sel } from './helpers/player';

// IAB's sample extender creative (e2e/fixtures/ads/simid): 1.5 s into the ad it asks to
// extend the ad 5 s past its media, shows end cards when the media ends, and never asks to stop.
const EXTENDER = 'https://creative.test/simid/creatives/extender.html';

test.describe('Ads — SIMID ad duration', () => {
  test('the extender creative keeps the ad up past its media, then the ad ends', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP, simid: EXTENDER }) });
    await openPlayer(page, { breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/pre` } }] });
    await page.click(sel.play);

    // The extension is granted: ads:duration reports the media's 5 s plus the creative's 5 s.
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (window as unknown as { adLog: { name: string; data: { duration?: number } }[] }).adLog
              .filter((e) => e.name === 'ads:duration')
              .map((e) => e.data.duration ?? 0)
          ),
        { timeout: 20_000 }
      )
      .toContainEqual(expect.closeTo(10, 0));

    await expect
      .poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('video.op-ads__media')?.ended), {
        timeout: 20_000,
      })
      .toBe(true);
    const mediaEnded = Date.now();

    // The media is over, but the ad is not: VAST complete fired, the creative shows its end cards.
    expect(server.tracked).toContain('ad/complete');
    expect(await eventNames(page)).not.toContain('ads:break:end');
    await expect(page.locator('.op-ads__simid iframe')).toBeVisible();
    const creative = page.frame({ url: EXTENDER })!;
    await expect
      .poll(() => creative.evaluate(() => document.getElementById('firstTag')!.className))
      .not.toContain('hidden');

    // Play has nothing left to play: it must not start the ad's media over.
    await page.evaluate(() => void (window as unknown as { core: { play(): Promise<void> } }).core.play());
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.querySelector<HTMLVideoElement>('video.op-ads__media')?.ended)).toBe(
      true
    );
    expect(server.tracked).not.toContain('ad/resume');

    await waitForAdEvent(page, 'ads:break:end');
    expect(Date.now() - mediaEnded).toBeGreaterThan(3_000);
    await expect(page.locator('.op-ads__simid iframe')).toHaveCount(0);
    await waitForContent(page, 0.5);
  });

  test('an extension past simidMaxExtension is refused, and the ad ends with its media', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP, simid: EXTENDER }) });
    const refused = page.waitForEvent('console', (m) => m.text().includes('does not support requested duration'));
    await openPlayer(page, {
      simidMaxExtension: 2,
      breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/pre` } }],
    });
    await page.click(sel.play);
    await refused;

    await expect
      .poll(async () => (await adLog(page)).some((e) => (e.data as { quartile?: number })?.quartile === 100), {
        timeout: 20_000,
      })
      .toBe(true);
    // Granted, the ad would stay up for five more seconds.
    await expect.poll(() => eventNames(page), { timeout: 3_000 }).toContain('ads:break:end');
  });
});
