// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import {
  adLog,
  ADS,
  companionCreative,
  contentTime,
  LONG_AD_CLIP,
  nonLinearVast,
  openPlayer,
  serveAds,
  vast,
  vmap,
  waitForAdEvent,
  waitForContent,
  wrapperVast,
} from './helpers/ads';
import { sel } from './helpers/player';

const preroll = (tag: string) => ({
  breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/${tag}` } }],
});
const COMPLETED = ['impression', 'start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete'];

test.describe('Ads — linear formats', () => {
  test('a VAST pre-roll sends each tracker once, then content plays', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad' }) });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);

    // No `pause`: the browser fires one as an ad reaches its end.
    expect([...server.tracked].sort()).toEqual(COMPLETED.map((e) => `ad/${e}`).sort());
  });

  test('a VMAP plays its pre-roll, mid-roll and post-roll at their times', async ({ page }) => {
    const server = await serveAds(page, {
      vmap: vmap([
        { id: 'pre', offset: 'start', tag: `${ADS}/pre` },
        { id: 'mid', offset: '00:00:02', tag: `${ADS}/mid` },
        { id: 'post', offset: 'end', tag: `${ADS}/post` },
      ]),
      pre: vast({ id: 'pre' }),
      mid: vast({ id: 'mid' }),
      post: vast({ id: 'post' }),
    });
    await openPlayer(page, { sources: [{ type: 'VMAP', src: `${ADS}/vmap` }] });

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end', 2);
    // Content resumes where the mid-roll interrupted it.
    expect(await contentTime(page)).toBeGreaterThanOrEqual(1.5);
    await waitForAdEvent(page, 'ads:break:end', 3);

    expect(server.tracked.filter((path) => path.endsWith('/complete'))).toEqual([
      'pre/complete',
      'mid/complete',
      'post/complete',
    ]);
  });

  test('an ad pod plays its ads in sequence', async ({ page }) => {
    const server = await serveAds(page, {
      pod: vast({ id: 'second', sequence: 2 }, { id: 'first', sequence: 1 }),
    });
    await openPlayer(page, preroll('pod'));

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');

    expect(server.tracked.filter((path) => path.endsWith('/impression'))).toEqual([
      'first/impression',
      'second/impression',
    ]);
  });

  test('a waterfall moves on to the next source when one fails', async ({ page }) => {
    const server = await serveAds(page, { backup: vast({ id: 'backup' }) });
    const sources = ['missing', 'backup'].map((tag) => ({ type: 'VAST', src: `${ADS}/${tag}` }));
    await openPlayer(page, { adSourcesMode: 'waterfall', breaks: [{ at: 'preroll', sources }] });

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);

    expect(server.tracked).toContain('backup/complete');
  });

  test('a waterfall moves on to the next source when the ad video fails', async ({ page }) => {
    const server = await serveAds(page, {
      broken: vast({ id: 'broken', media: `${ADS}/missing.webm` }),
      backup: vast({ id: 'backup' }),
    });
    const sources = ['broken', 'backup'].map((tag) => ({ type: 'VAST', src: `${ADS}/${tag}` }));
    await openPlayer(page, { adSourcesMode: 'waterfall', breaks: [{ at: 'preroll', sources }] });

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);

    expect(server.tracked).toEqual(expect.arrayContaining(['broken/error/405', 'backup/complete']));
    expect(server.tracked).not.toContain('broken/complete');
  });

  test('a tag that fails reports ads:error and content still plays', async ({ page }) => {
    await serveAds(page, {});
    await openPlayer(page, preroll('missing'));

    await page.click(sel.play);
    await waitForContent(page, 1);

    expect((await adLog(page)).map((e) => e.name)).toContain('ads:error');
  });
});

test.describe('Ads — viewer interaction', () => {
  test('pause, resume and mute during an ad are tracked', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP }) });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/start');
    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/pause');
    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/resume');
    await page.click('.op-controls__mute');
    await expect.poll(() => server.tracked).toContain('ad/mute');
  });

  test('the skip button ends the ad and tracks a skip, not a completion', async ({ page }) => {
    const server = await serveAds(page, {
      pre: vast({ id: 'ad', media: LONG_AD_CLIP, skipOffset: '00:00:01' }),
    });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);
    await page.locator('.op-ads__skip-btn:enabled').click({ timeout: 15_000 });
    await waitForContent(page, 1);

    expect(server.tracked).toContain('ad/skip');
    expect(server.tracked).not.toContain('ad/complete');
  });

  test('clicking a wrapped ad opens the advertiser and tracks every level', async ({ page }) => {
    const server = await serveAds(page, {
      wrapper: wrapperVast(`${ADS}/inline`),
      inline: vast({ id: 'ad', media: LONG_AD_CLIP, clickThrough: true }),
    });
    await openPlayer(page, preroll('wrapper'));

    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/start');
    const popup = page.waitForEvent('popup');
    await page.locator('.op-ads video').click();

    expect((await popup).url()).toBe('https://advertiser.test/landing');
    await expect.poll(() => server.tracked).toEqual(expect.arrayContaining(['ad/click', 'wrapper/click']));
  });

  test('ad captions are attached to the ad video', async ({ page }) => {
    await serveAds(page, {
      pre: vast({ id: 'ad', media: LONG_AD_CLIP, captions: '/e2e/fixtures/ads/ad.vtt' }),
    });
    await openPlayer(page, preroll('pre'));

    await page.click(sel.play);

    await expect(page.locator('.op-ads video track[srclang="en"]')).toHaveCount(1, { timeout: 15_000 });
  });
});

test.describe('Ads — display formats', () => {
  test('a companion banner shows beside a linear ad and tracks its click', async ({ page }) => {
    const server = await serveAds(page, {
      pre: vast({ id: 'ad', media: LONG_AD_CLIP, creatives: companionCreative }),
    });
    await openPlayer(page, { ...preroll('pre'), companionSelector: '#companions' });

    await page.click(sel.play);
    const popup = page.waitForEvent('popup');
    await page.locator('#companions img').click({ timeout: 10_000 });

    expect((await popup).url()).toBe('https://advertiser.test/companion');
    await expect.poll(() => server.tracked).toContain('companion/click');
  });

  test('a non-linear ad overlays playing content and tracks its click', async ({ page }) => {
    const server = await serveAds(page, { overlay: nonLinearVast() });
    await openPlayer(page, {
      breaks: [{ at: 1, source: { type: 'NONLINEAR', src: `${ADS}/overlay` } }],
    });

    await page.click(sel.play);
    const item = page.locator('.op-ads__nonlinear-item img');
    await expect(item).toBeVisible({ timeout: 15_000 });
    const popup = page.waitForEvent('popup');
    await item.click();

    expect((await popup).url()).toBe('https://advertiser.test/overlay');
    await expect.poll(() => server.tracked).toEqual(expect.arrayContaining(['overlay/impression', 'overlay/click']));
  });
  // Over the ad, the bar counts against its viewability: OMID has no friendly obstructions on the web.
  // Started from the big play button, so no control keeps focus (a focused control keeps the bar up).
  test('the control bar hides while a linear ad plays, and returns on pointer move', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP }) });
    await openPlayer(page, preroll('pre'));
    const player = page.locator(sel.wrapper);

    await page.click(sel.centerOverlay);
    await page.mouse.move(0, 0);
    await expect(page.locator('video.op-ads__media')).toBeVisible();
    await expect(player).toHaveClass(/op-controls--hidden/, { timeout: 4_500 });
    expect(await page.locator('video.op-ads__media').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);

    const box = await player.boundingBox();
    await page.mouse.move((box?.x ?? 0) + 40, (box?.y ?? 0) + 40);
    await expect(player).not.toHaveClass(/op-controls--hidden/);
  });
});

test.describe('Ads — overlapping requests', () => {
  for (const [how, second] of [
    ['with an ad', vast({ id: 'second' })],
    ['with a failure', undefined],
  ] as const) {
    test(`a request that answers late ${how} leaves the running ad alone`, async ({ page }) => {
      const server = await serveAds(page, {
        first: vast({ id: 'first', media: LONG_AD_CLIP }),
        ...(second && { second }),
      });
      // The second answers once the first ad is on screen.
      let answer = () => {};
      const held = new Promise<void>((resolve) => (answer = resolve));
      await page.context().route(`${ADS}/second`, async (route) => {
        await held;
        await route.fallback();
      });
      await openPlayer(page, {});
      await page.click(sel.play);
      await waitForContent(page, 0.5);

      await page.evaluate((ads) => {
        type Ads = { playAds(url: string): Promise<boolean> };
        const w = window as unknown as { core: { getPlugin(name: string): Ads }; late: Promise<boolean> };
        const plugin = w.core.getPlugin('ads');
        void plugin.playAds(`${ads}/first`);
        w.late = plugin.playAds(`${ads}/second`);
      }, ADS);
      await waitForAdEvent(page, 'ads:ad:start');
      answer();

      expect(await page.evaluate(() => (window as unknown as { late: Promise<boolean> }).late)).toBe(false);
      // A manual request has no break events: the ad finishes, then the content goes on.
      await expect.poll(() => server.tracked, { timeout: 15_000 }).toContain('first/complete');
      await waitForContent(page, (await contentTime(page)) + 0.5);
      expect(server.tracked).not.toContain('second/impression');
    });
  }
});

test.describe('Ads — screen reader announcements', () => {
  for (const [how, labels, during, after] of [
    ['by default', undefined, 'Advertisement', 'Advertisement ended'],
    ['with the configured labels', { advertisement: 'Publicité', adEnded: 'Fin' }, 'Publicité', 'Fin'],
  ] as const) {
    test(`a linear ad is announced when it starts and ends, ${how}`, async ({ page }) => {
      await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP }) });
      await openPlayer(page, { ...preroll('pre'), ...(labels && { labels }) });
      const status = page.locator('.op-ads__sr-announcer');

      await page.click(sel.play);
      await expect(status).toHaveText(during);
      await expect(status).toHaveAttribute('role', 'status');
      await expect(status).toHaveAttribute('aria-live', 'polite');
      // The overlay is emptied and hidden between ads, which screen readers would not hear from.
      expect(await status.evaluate((el) => !el.closest('.op-ads'))).toBe(true);

      await waitForAdEvent(page, 'ads:break:end');
      await expect(status).toHaveText(after);
    });
  }
});
