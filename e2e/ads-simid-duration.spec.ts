// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, type Page, test } from '@playwright/test';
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

  test.describe('while the ad is held', () => {
    // The bare test creative, driven through its `window.simid`.
    const CREATIVE = 'https://creative.test/creative.html';

    /** Plays the 5 s ad to its end, with its creative asking for `duration`. */
    async function holdAd(
      page: Page,
      duration: number,
      { skipOffset, pauseAtEnd, ...config }: Record<string, unknown> = {}
    ) {
      await serveAds(page, {
        pre: vast({ id: 'ad', media: LONG_AD_CLIP, simid: CREATIVE, skipOffset: skipOffset as string | undefined }),
      });
      const received: string[] = [];
      page.on('console', (message) => received.push(message.text()));
      await openPlayer(page, {
        ...config,
        breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/pre` } }],
      });
      await page.click(sel.play);
      // The ad can start before its creative has loaded.
      await expect.poll(() => received, { timeout: 15_000 }).toContain('simid:SIMID:Player:startCreative');
      const creative = page.frame({ url: CREATIVE })!;
      const post = (type: string, args = {}) =>
        creative.evaluate(
          ([t, a]) => (window as unknown as { simid: { post(t: string, a: object): void } }).simid.post(t, a),
          [`SIMID:Creative:${type}`, args] as const
        );
      await post('requestChangeAdDuration', { duration });
      // Asked for by the creative itself: from here, the request could come after a short hold is over.
      if (pauseAtEnd) {
        await creative.evaluate(() =>
          addEventListener('message', ({ data }) => {
            const { type } = typeof data === 'string' ? JSON.parse(data) : data;
            if (type !== 'SIMID:Media:ended') return;
            (window as unknown as { simid: { post(t: string): void } }).simid.post('SIMID:Creative:requestPause');
          })
        );
      }
      await expect
        .poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('video.op-ads__media')?.ended), {
          timeout: 20_000,
        })
        .toBe(true);
    }
    const names = async (page: Page) => (await eventNames(page)).filter((n) => /pause|resume|break:end/.test(n));

    test('the play button pauses and resumes it', async ({ page }) => {
      await holdAd(page, 11);
      const button = page.locator(sel.play);
      await expect(button).toHaveClass(/op-controls__playpause--pause/);

      await button.click();
      await expect(button).not.toHaveClass(/op-controls__playpause--pause/);
      await page.waitForTimeout(7000); // longer than the hold
      expect(await names(page)).toEqual(['ads:pause']);

      await button.click();
      await waitForAdEvent(page, 'ads:break:end');
      expect(await names(page)).toEqual(['ads:pause', 'ads:resume', 'ads:break:end']);
      await waitForContent(page, 0.5);
    });

    test('a creative that pauses itself is ended at simidMaxExtension', async ({ page }) => {
      await holdAd(page, -2, { simidMaxExtension: 3, pauseAtEnd: true });

      await waitForAdEvent(page, 'ads:pause');
      await expect.poll(() => eventNames(page), { timeout: 6_000 }).toContain('ads:break:end');
      expect(await names(page)).toEqual(['ads:pause', 'ads:break:end']);
    });

    test('a skip offset past the media end unlocks', async ({ page }) => {
      await holdAd(page, -2, { skipOffset: '00:00:11' });
      const skip = page.locator('.op-ads__skip-btn');
      await expect(skip).toHaveText(/^[1-6]$/);

      await expect(skip).toHaveText('Skip Ad', { timeout: 10_000 });
      await skip.click();

      await waitForAdEvent(page, 'ads:break:end');
      expect(await eventNames(page)).toContain('ads:skip');
    });
  });
});
