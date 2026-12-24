// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import {
  ADS,
  companionCreative,
  contentTime,
  LONG_AD_CLIP,
  nonLinearVast,
  openPlayer,
  serveAds,
  vast,
  waitForAdEvent,
  waitForContent,
} from './helpers/ads';
import { sel } from './helpers/player';

// What the player owes the ad server beyond quartiles: <Error> codes, fullscreen,
// creativeView, and the viewer closing an overlay. Run against the real vast-client.

const preroll = (tag: string) => ({
  breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/${tag}` } }],
});
const overlayAt = (seconds: number, extra: Record<string, unknown> = {}) => ({
  breaks: [{ at: seconds, source: { type: 'NONLINEAR', src: `${ADS}/overlay` } }],
  ...extra,
});
const VPAID = `<MediaFile delivery="progressive" type="application/javascript" apiFramework="VPAID" width="160" height="90"><![CDATA[${ADS}/vpaid.js]]></MediaFile>`;

test.describe('Ads — VAST errors', () => {
  test('an ad video that cannot play reports error 405, and the content plays', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad', media: `${ADS}/missing.webm` }) });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);
    await waitForContent(page, 1);

    expect(server.tracked).toContain('ad/error/405');
    expect(server.tracked).not.toContain('ad/complete');
  });

  test('after an ad video fails, the next ad keeps its sound and follows the volume', async ({ page }) => {
    await serveAds(page, {
      pre: vast(
        { id: 'broken', sequence: 1, media: `${ADS}/missing.webm` },
        { id: 'ok', sequence: 2, media: LONG_AD_CLIP }
      ),
    });
    await openPlayer(page, preroll('pre'));
    const ad = page.locator('video.op-ads__media');
    const sound = () => ad.evaluate((v: HTMLVideoElement) => ({ muted: v.muted, volume: v.volume }));

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:ad:start', 2);
    await expect.poll(() => ad.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.3);
    expect(await sound()).toEqual({ muted: false, volume: 1 });

    await page.evaluate(() => ((window as unknown as { core: { volume: number } }).core.volume = 0.5));
    await expect.poll(sound).toEqual({ muted: false, volume: 0.5 });
  });

  test('a VPAID-only ad reports error 403 and is passed over for the next ad of the pod', async ({ page }) => {
    const server = await serveAds(page, {
      pre: vast({ id: 'vpaid', sequence: 1, mediaFiles: VPAID }, { id: 'ok', sequence: 2 }),
    });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);

    expect(server.tracked.filter((path) => path.startsWith('vpaid/'))).toEqual(['vpaid/error/403']);
    expect(server.tracked).toEqual(expect.arrayContaining(['ok/impression', 'ok/complete']));
    expect(server.requested).not.toContain(`${ADS}/vpaid.js`);
  });

  test('an ad that plays reports no error', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad' }) });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');

    expect(server.tracked.filter((path) => path.includes('/error/'))).toEqual([]);
  });
});

test.describe('Ads — fullscreen during a linear ad', () => {
  test('entering and leaving fullscreen are tracked, in VAST 2/3 and VAST 4 terms', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP }) });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/start');
    await page.click(sel.fullscreen);
    await expect.poll(() => server.tracked).toEqual(expect.arrayContaining(['ad/fullscreen', 'ad/playerExpand']));
    await page.evaluate(() => document.exitFullscreen());
    await expect.poll(() => server.tracked).toEqual(expect.arrayContaining(['ad/exitFullscreen', 'ad/playerCollapse']));

    const fullscreenEvents = server.tracked.filter((path) => /(fullscreen|Fullscreen|player)/.test(path));
    expect(fullscreenEvents.sort()).toEqual(
      ['ad/fullscreen', 'ad/playerExpand', 'ad/exitFullscreen', 'ad/playerCollapse'].sort()
    );
  });
});

test.describe('Ads — creativeView', () => {
  test('a companion banner reports that it was shown, once', async ({ page }) => {
    const server = await serveAds(page, {
      pre: vast({ id: 'ad', media: LONG_AD_CLIP, creatives: companionCreative }),
    });
    await openPlayer(page, { ...preroll('pre'), companionSelector: '#companions' });

    await page.click(sel.play);
    await expect(page.locator('#companions img')).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => server.tracked).toContain('companion/view');
    await waitForAdEvent(page, 'ads:break:end');

    expect(server.tracked.filter((path) => path === 'companion/view')).toHaveLength(1);
  });

  test('a non-linear ad reports that it was shown, once', async ({ page }) => {
    const server = await serveAds(page, { overlay: nonLinearVast() });
    await openPlayer(page, overlayAt(1));

    await page.click(sel.play);
    await expect(page.locator('.op-ads__nonlinear-item img')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => server.tracked).toContain('overlay/view');

    expect(server.tracked.filter((path) => path === 'overlay/view')).toHaveLength(1);
  });
});

test.describe('Ads — closing a non-linear ad', () => {
  test('the close button removes the overlay, tracks close and leaves the content playing', async ({ page }) => {
    const server = await serveAds(page, { overlay: nonLinearVast() });
    await openPlayer(page, overlayAt(1));
    let popups = 0;
    page.on('popup', () => popups++);

    await page.click(sel.play);
    const close = page.getByRole('button', { name: 'Close ad' });
    await expect(close).toBeVisible({ timeout: 15_000 });
    const before = await contentTime(page);
    await close.click();

    await expect(page.locator('.op-ads__nonlinear-item')).toHaveCount(0);
    await expect.poll(() => server.tracked).toContain('overlay/close');
    await waitForAdEvent(page, 'ads:ad:end');
    await expect.poll(() => contentTime(page)).toBeGreaterThan(before + 0.5);
    expect(server.tracked).not.toContain('overlay/click');
    expect(popups).toBe(0);
  });

  test('the close button can be reached with the keyboard and takes its label from config', async ({ page }) => {
    const server = await serveAds(page, { overlay: nonLinearVast() });
    await openPlayer(page, overlayAt(1, { labels: { closeAd: 'Cerrar anuncio' } }));

    await page.click(sel.play);
    const close = page.getByRole('button', { name: 'Cerrar anuncio' });
    await expect(close).toBeVisible({ timeout: 15_000 });
    await close.focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('.op-ads__nonlinear-item')).toHaveCount(0);
    await expect.poll(() => server.tracked).toContain('overlay/close');
  });

  test('an overlay left alone is not reported as closed', async ({ page }) => {
    const server = await serveAds(page, { overlay: nonLinearVast() });
    await openPlayer(page, overlayAt(1));

    await page.click(sel.play);
    await expect(page.locator('.op-ads__nonlinear-item')).toHaveCount(1, { timeout: 15_000 });
    await waitForAdEvent(page, 'ads:ad:end');

    expect(server.tracked).not.toContain('overlay/close');
  });
});
