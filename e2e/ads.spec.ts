// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import { serveAds, vast, type AdServer } from './helpers/ads';
import { loadExample, sel, waitForPlayback } from './helpers/player';

test.describe('Ads — VMAP schedule', () => {
  let server: AdServer;

  test.beforeEach(async ({ page }) => {
    server = await serveAds(page, {});
    // The example's VMAP names a public ad host; answer it locally so the tests don't depend on it.
    await page.route('https://playertest.longtailvideo.com/**', (route) =>
      route.fulfill({
        contentType: 'text/xml',
        headers: { 'access-control-allow-origin': '*' },
        body: vast({ id: 'preroll' }),
      })
    );
    await loadExample(page, '/examples/ads.html');
  });

  /** Waiting for the overlay to be hidden alone would pass when no ad ever showed. */
  const waitForPreroll = async () => {
    await expect.poll(() => server.tracked, { timeout: 20_000 }).toContain('preroll/complete');
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  test('renders player wrapper and controls', async ({ page }) => {
    await expect(page.locator(sel.wrapper)).toBeVisible();
    await expect(page.locator(sel.play)).toBeVisible();
    await expect(page.locator(sel.progress)).toBeVisible();
  });

  // ── Ad request ─────────────────────────────────────────────────────────────

  test('clicking play requests the preroll ad tag from the VMAP', async ({ page }) => {
    // The VMAP itself loads with the page; the preroll's VAST tag is fetched on play.
    const adTagRequest = page.waitForRequest((req) => req.url().endsWith('/vast/preroll.xml'), {
      timeout: 8_000,
    });

    await page.click(sel.play);
    const req = await adTagRequest;
    expect(req).toBeTruthy();
  });

  // ── Preroll ────────────────────────────────────────────────────────────────

  test('preroll ad container appears after play is clicked', async ({ page }) => {
    await page.click(sel.play);
    // Confirming the ad overlay mounts is sufficient — asserting content
    // currentTime is unreliable because the 10s test clip can play through
    // while the VMAP is being fetched and parsed.
    await expect(page.locator('.op-ads')).toBeVisible({ timeout: 20_000 });
  });

  test('play button is in paused-icon state during ad playback', async ({ page }) => {
    await page.click(sel.play);
    await expect(page.locator('.op-ads')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(sel.play)).toHaveClass(/op-controls__playpause--pause/);
  });

  // ── Post-ad content ────────────────────────────────────────────────────────

  test('content video plays after preroll ends', async ({ page }) => {
    await page.click(sel.play);
    await waitForPreroll();

    // Wait for the ads overlay to be removed (preroll complete)
    await expect(page.locator('.op-ads')).toBeHidden({ timeout: 35_000 });

    // Content should now be advancing
    await waitForPlayback(page, 1);
  });

  test('content currentTime advances after all preroll ads are done', async ({ page }) => {
    await page.click(sel.play);
    await waitForPreroll();
    await expect(page.locator('.op-ads')).toBeHidden({ timeout: 35_000 });

    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const v = document.querySelector('#player') as HTMLVideoElement | null;
            return v?.currentTime ?? 0;
          }),
        { timeout: 10_000 }
      )
      .toBeGreaterThan(0);
  });

  // ── Progress bar ───────────────────────────────────────────────────────────

  test('progress bar is visible during ad playback', async ({ page }) => {
    await page.click(sel.play);
    await expect(page.locator('.op-ads')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(sel.progress)).toBeVisible();
  });
});
