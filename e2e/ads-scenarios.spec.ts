// Ads as viewers and integrators meet them: what the player and the content are left like around each break.
// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import {
  adLog,
  ADS,
  contentTime,
  eventNames,
  LONG_AD_CLIP,
  nonLinearVast,
  openHarness,
  openPlayer,
  serveAds,
  skipAd,
  TRACK,
  vast,
  vmap,
  waitForAdEvent,
  waitForContent,
  wrapperVast,
} from './helpers/ads';
import { sel } from './helpers/player';

type PlayerWindow = Window & {
  core: {
    src: string;
    volume: number;
    muted: boolean;
    currentTime: number;
    playbackRate: number;
    state: { current: string };
    play(): Promise<void>;
    pause(): void;
    destroy(): void;
    on(name: string, cb: (data?: unknown) => void): void;
    getPlugin(name: string): { playAds(src: string): Promise<void>; requestSkip(): void };
  };
  createPlayer(config: unknown): void;
  ended: number[];
};

const AD = 'video.op-ads__media';
const CONTENT = '/e2e/fixtures/ads/content.webm';
const source = (tag: string) => ({ type: 'VAST', src: `${ADS}/${tag}` });
const at = (when: number | string, tag: string, id = tag) => ({ id, at: when, source: source(tag) });

const content = (page: Page) =>
  page.evaluate(() => {
    const { core } = window as unknown as PlayerWindow;
    const media = document.querySelector<HTMLVideoElement>('#player')!;
    return {
      state: core.state.current,
      paused: media.paused,
      ended: media.ended,
      time: media.currentTime,
      volume: media.volume,
      muted: media.muted,
      rate: media.playbackRate,
    };
  });
const seek = (page: Page, seconds: number) =>
  page.evaluate((t) => {
    (window as unknown as PlayerWindow).core.currentTime = t;
  }, seconds);
const adPaused = (page: Page) => page.locator(AD).evaluate((v: HTMLVideoElement) => v.paused);
/** Content times at which the player said `ended`. */
const recordEnded = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as PlayerWindow;
    w.ended = [];
    w.core.on('ended', () => w.ended.push(document.querySelector<HTMLVideoElement>('#player')!.currentTime));
  });
const endedTimes = (page: Page) => page.evaluate(() => (window as unknown as PlayerWindow).ended);
const answerLate = (page: Page, tag: string, ms: number) =>
  page.context().route(`${ADS}/${tag}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fallback();
  });
const expectClean = async (page: Page) => {
  await expect(page.locator(AD)).toHaveCount(0);
  await expect(page.locator('.op-ads__skip:visible')).toHaveCount(0);
};

let pageErrors: string[];
test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
});
test.afterEach(() => expect(pageErrors).toEqual([]));

test.describe('Ads — the end of the content', () => {
  test('is reported once, at its end, with ads before, during and after it', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre' }), mid: vast({ id: 'mid' }), post: vast({ id: 'post' }) });
    await openPlayer(page, { breaks: [at('preroll', 'pre'), at(1, 'mid'), at('postroll', 'post')] });
    await recordEnded(page);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end', 3);

    // A second one would come from the content being touched once the post-roll is over.
    await page.waitForTimeout(500);
    const times = await endedTimes(page);
    expect(times).toHaveLength(1);
    expect(times[0]).toBeGreaterThan(4);
    await expect.poll(async () => (await content(page)).state).toBe('ended');
  });

  test('after a post-roll, the play button restarts the content without another pre-roll', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre' }), post: vast({ id: 'post' }) });
    await openPlayer(page, { breaks: [at('preroll', 'pre'), at('postroll', 'post')] });
    await page.click(sel.play);
    await waitForContent(page, 0.3);
    await seek(page, 5);
    await waitForAdEvent(page, 'ads:break:end', 2);

    await expect(page.locator(sel.play)).toHaveClass(/--replay/);
    await page.click(sel.play);

    await expect.poll(async () => (await content(page)).time).toBeLessThan(3);
    await waitForContent(page, 0.5);
    expect((await content(page)).paused).toBe(false);
    expect((await eventNames(page)).filter((n) => n === 'ads:break:start')).toHaveLength(2);
  });

  test('a post-roll that breaks off leaves the player ended, not playing', async ({ page }) => {
    await serveAds(page, { post: vast({ id: 'post', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [at('postroll', 'post')] });
    await page.click(sel.play);
    await waitForContent(page, 0.3);
    await seek(page, 5.5);
    await waitForAdEvent(page, 'ads:quartile');

    await page.locator(AD).evaluate((v) => v.dispatchEvent(new Event('error')));
    await waitForAdEvent(page, 'ads:break:end');

    expect((await content(page)).state).toBe('ended');
    await expect(page.locator(sel.play)).toHaveClass(/--replay/);
  });

  test('a skipped post-roll leaves the player ended', async ({ page }) => {
    await serveAds(page, { post: vast({ id: 'post', media: LONG_AD_CLIP, skipOffset: '00:00:01' }) });
    await openPlayer(page, { breaks: [at('postroll', 'post')] });
    await page.click(sel.play);
    await waitForContent(page, 0.3);
    await seek(page, 5.5);
    await skipAd(page);
    await waitForAdEvent(page, 'ads:break:end');

    expect((await content(page)).state).toBe('ended');
    await expect(page.locator(sel.play)).toHaveClass(/--replay/);
  });

  for (const fails of [true, false]) {
    test(`content that ends while a mid-roll loads does not start over when that ${fails ? 'fails' : 'has played'}`, async ({
      page,
    }) => {
      const server = await serveAds(page, {
        post: vast({ id: 'post' }),
        ...(!fails && { mid: vast({ id: 'mid' }) }),
      });
      await answerLate(page, 'mid', 1500);
      await openPlayer(page, { breaks: [at(5.5, 'mid'), at('postroll', 'post')] });
      await recordEnded(page);
      await page.click(sel.play);
      await waitForContent(page, 0.2);
      await seek(page, 5);
      await waitForAdEvent(page, 'ads:break:end', 2);
      await page.waitForTimeout(500);

      expect(await content(page)).toMatchObject({ state: 'ended', ended: true });
      expect(await endedTimes(page)).toHaveLength(1);
      await expect.poll(() => server.tracked).toContain('post/complete');
    });

    test(`content started over while its post-roll loads goes on when that ${fails ? 'fails' : 'has played'}`, async ({
      page,
    }) => {
      await serveAds(page, fails ? {} : { post: vast({ id: 'post' }) });
      await answerLate(page, 'post', 1500);
      await openPlayer(page, { breaks: [at('postroll', 'post')] });
      await page.click(sel.play);
      await waitForContent(page, 0.2);
      await seek(page, 5.3);
      await waitForAdEvent(page, 'ads:requested');
      await expect(page.locator(sel.play)).toHaveClass(/--replay/);
      await page.click(sel.play);
      await waitForAdEvent(page, 'ads:break:end');
      const { time } = await content(page);
      await waitForContent(page, time + 0.5);
      expect(await content(page)).toMatchObject({ state: 'playing', paused: false });
    });
  }

  test('playAds() on ended content does not start the content over', async ({ page }) => {
    await serveAds(page, { now: vast({ id: 'now' }) });
    await openPlayer(page, {});
    await recordEnded(page);
    await page.click(sel.play);
    await waitForContent(page, 0.2);
    await seek(page, 5.3);
    await expect.poll(async () => (await content(page)).state).toBe('ended');
    await page.evaluate((src) => {
      void (window as unknown as PlayerWindow).core.getPlugin('ads').playAds(src);
    }, `${ADS}/now`);
    await waitForAdEvent(page, 'ads:allAdsCompleted');
    await page.waitForTimeout(500);
    expect(await content(page)).toMatchObject({ state: 'ended', ended: true });
    expect(await endedTimes(page)).toHaveLength(1);
  });
});

test.describe('Ads — requests that go wrong', () => {
  const empty = `<VAST version="4.1"><Error><![CDATA[${TRACK}/empty/error/[ERRORCODE]]]></Error></VAST>`;
  const cases: [string, Record<string, string>][] = [
    ['an empty VAST (no fill)', { pre: empty }],
    ['a wrapper that ends in no ad', { pre: wrapperVast(`${ADS}/inner`), inner: empty }],
    ['a wrapper that leads to itself', { pre: wrapperVast(`${ADS}/pre`) }],
    ['a page instead of a VAST', { pre: '<!doctype html><html><body><p>Not found</body></html>' }],
    ['XML that is cut off', { pre: vast({ id: 'pre' }).slice(0, 300) }],
    ['a blocked request', { pre: 'blocked' }],
    ['an ad video that is missing', { pre: vast({ id: 'pre', media: `${ADS}/missing.webm` }) }],
  ];
  for (const [what, tags] of cases) {
    test(`${what} gives way to the content`, async ({ page }) => {
      const server = await serveAds(page, tags);
      await openPlayer(page, { breaks: [at('preroll', 'pre')] });
      await page.click(sel.play);
      await waitForContent(page, 0.5);

      expect(await content(page)).toMatchObject({ state: 'playing', paused: false });
      expect(await eventNames(page)).toContain('ads:error');
      expect((await eventNames(page)).filter((n) => n === 'ads:break:end')).toHaveLength(1);
      expect(server.tracked.filter((path) => path.endsWith('/impression') && path !== 'wrapper/impression')).toEqual(
        []
      );
      await expectClean(page);
    });
  }

  test('a tag that never answers is given up on after adRequestTimeout', async ({ page }) => {
    await serveAds(page, {});
    await page.context().route(`${ADS}/pre`, () => new Promise(() => undefined));
    await openPlayer(page, { adRequestTimeout: 800, breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForContent(page, 0.3);
    expect(await eventNames(page)).toContain('ads:error');
  });

  test('an ad video that never loads is given up on after mediaLoadTimeout', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'pre', media: `${ADS}/hangs.webm` }) });
    await page.context().route(`${ADS}/hangs.webm`, () => new Promise(() => undefined));
    await openPlayer(page, { mediaLoadTimeout: 800, breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForContent(page, 0.3);
    await expect.poll(() => server.tracked).toEqual(['pre/error/402']);
    await expectClean(page);
  });

  test('a VMAP that fails does not keep the content from playing', async ({ page }) => {
    await serveAds(page, {});
    await openPlayer(page, { sources: [{ type: 'VMAP', src: `${ADS}/missing` }] });
    await page.click(sel.play);
    await waitForContent(page, 0.3);
    expect(await eventNames(page)).toContain('ads:error');
  });
});

test.describe('Ads — the viewer around a break', () => {
  test('an ad paused by the viewer stays paused when they return to the tab', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');
    await page.click(sel.play);
    await expect.poll(() => adPaused(page)).toBe(true);

    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(300);
    expect(await adPaused(page)).toBe(true);

    await page.click(sel.play);
    await expect.poll(() => adPaused(page)).toBe(false);
  });

  test('the space key pauses and resumes the ad, not the content', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');
    await page.keyboard.press('Space');
    await expect.poll(() => adPaused(page)).toBe(true);
    expect((await content(page)).paused).toBe(true);
    await page.keyboard.press('Space');
    await expect.poll(() => adPaused(page)).toBe(false);
    expect((await content(page)).paused).toBe(true);
  });

  test('the volume and mute chosen during an ad carry over to the content', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre' }) });
    await openPlayer(page, { breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');
    await page.evaluate(() => {
      const { core } = window as unknown as PlayerWindow;
      core.volume = 0.4;
      core.muted = true;
    });
    await expect
      .poll(() => page.locator(AD).evaluate((v: HTMLVideoElement) => [v.volume, v.muted]))
      .toEqual([0.4, true]);
    await waitForContent(page, 0.3);
    expect(await content(page)).toMatchObject({ volume: 0.4, muted: true });
  });

  test('the content keeps its speed around an ad, which plays at normal speed', async ({ page }) => {
    await serveAds(page, { mid: vast({ id: 'mid' }) });
    await openPlayer(page, { breaks: [at(1, 'mid')] });
    await page.click(sel.play);
    await page.evaluate(() => {
      (window as unknown as PlayerWindow).core.playbackRate = 1.5;
    });
    await waitForAdEvent(page, 'ads:quartile');
    expect(await page.locator(AD).evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1.8);
    expect((await content(page)).rate).toBe(1.5);
  });

  test('skipping the first ad of a pod goes on to the second, then the content', async ({ page }) => {
    const server = await serveAds(page, {
      pod: vast({ id: 'one', sequence: 1, media: LONG_AD_CLIP, skipOffset: '00:00:01' }, { id: 'two', sequence: 2 }),
    });
    await openPlayer(page, { breaks: [at('preroll', 'pod')] });
    await page.click(sel.play);
    await skipAd(page);
    await expect.poll(() => server.tracked, { timeout: 15_000 }).toContain('two/complete');
    await waitForContent(page, 0.3);
    expect(server.tracked).toContain('one/skip');
    expect(server.tracked).not.toContain('one/complete');
    await expectClean(page);
  });

  test('the captions the viewer chose are back after an ad', async ({ page }) => {
    await serveAds(page, { mid: vast({ id: 'mid', captions: '/e2e/fixtures/ads/ad.vtt' }) });
    await openHarness(page);
    await page.evaluate(
      (config) => {
        const track = Object.assign(document.createElement('track'), {
          kind: 'subtitles',
          srclang: 'en',
          label: 'English',
          src: '/e2e/fixtures/ads/ad.vtt',
        });
        document.querySelector('#player')!.append(track);
        (window as unknown as PlayerWindow).createPlayer(config);
        track.track.mode = 'showing';
      },
      { breaks: [at(1, 'mid')] }
    );
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1.3);
    expect(await page.evaluate(() => document.querySelector<HTMLVideoElement>('#player')!.textTracks[0].mode)).toBe(
      'showing'
    );
  });

  test('a seek back while a mid-roll loads is where the content goes on', async ({ page }) => {
    await serveAds(page, { mid: vast({ id: 'mid' }) });
    await answerLate(page, 'mid', 1000);
    await openPlayer(page, { breaks: [at(3, 'mid')] });
    await page.click(sel.play);
    await waitForContent(page, 0.2);
    await seek(page, 2.9);
    await waitForAdEvent(page, 'ads:requested');
    await seek(page, 0.5);
    await waitForAdEvent(page, 'ads:break:end');
    expect(await contentTime(page)).toBeLessThan(3);
    await waitForContent(page, 2);
  });

  test('seeking over several mid-rolls plays each, then resumes where the viewer went', async ({ page }) => {
    await serveAds(page, { one: vast({ id: 'one' }), two: vast({ id: 'two' }) });
    await openPlayer(page, { breaks: [at(1, 'one'), at(2, 'two')] });
    await page.click(sel.play);
    await waitForContent(page, 0.2);
    await seek(page, 4);
    await waitForAdEvent(page, 'ads:break:end', 2);
    await waitForContent(page, 4.2);
    const starts = (await adLog(page))
      .filter((e) => e.name === 'ads:break:start')
      .map((e) => (e.data as { id: string }).id);
    expect(starts).toEqual(['one', 'two']);
  });

  test('the content cannot be moved while an ad plays', async ({ page }) => {
    await serveAds(page, { mid: vast({ id: 'mid', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [at(1, 'mid')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');
    const before = await contentTime(page);
    const bar = (await page.locator('.op-controls__progress').boundingBox())!;
    await page.mouse.click(bar.x + bar.width * 0.9, bar.y + bar.height / 2);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    expect(await contentTime(page)).toBeCloseTo(before, 1);
    expect(await adPaused(page)).toBe(false);
  });

  test('a position set during an ad is where the content goes on', async ({ page }) => {
    await serveAds(page, { mid: vast({ id: 'mid' }) });
    await openPlayer(page, { breaks: [at(1, 'mid')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');
    await seek(page, 4);
    expect(await contentTime(page)).toBeLessThan(2);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 4.1);
  });

  test('a mid-roll keeps the player fullscreen', async ({ page }) => {
    await serveAds(page, { mid: vast({ id: 'mid' }) });
    await openPlayer(page, { breaks: [at(1.5, 'mid')] });
    await page.click(sel.play);
    await page.click('.op-controls__fullscreen');
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1.8);
    expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  });

  for (const muted of [true, false]) {
    test(`autoplay ${muted ? 'muted' : 'with sound'} plays the pre-roll, then the content`, async ({ page }) => {
      await serveAds(page, { pre: vast({ id: 'pre' }) });
      await openHarness(page);
      await page.evaluate(
        ([m, src]) => {
          const video = document.querySelector<HTMLVideoElement>('#player')!;
          video.muted = m as boolean;
          video.autoplay = true;
          (window as unknown as PlayerWindow).createPlayer({
            breaks: [{ at: 'preroll', source: { type: 'VAST', src } }],
          });
        },
        [muted, `${ADS}/pre`] as const
      );
      await waitForAdEvent(page, 'ads:break:end');
      await waitForContent(page, 0.3);
      expect(await content(page)).toMatchObject({ state: 'playing', muted });
    });
  }
});

test.describe('Ads — the integrator around a break', () => {
  const setSource = (page: Page, src: string) =>
    page.evaluate((url) => {
      const { core } = window as unknown as PlayerWindow;
      core.src = url;
      if (url) void core.play();
    }, src);

  test('changing the source during an ad drops it, and plays the new source with its own pre-roll', async ({
    page,
  }) => {
    const server = await serveAds(page, { pre: vast({ id: 'pre', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');

    await setSource(page, `${CONTENT}?next`);
    await waitForAdEvent(page, 'ads:break:start', 2);
    await expect.poll(() => server.tracked.filter((p) => p === 'pre/impression')).toHaveLength(2);
    await expect(page.locator(AD)).toHaveCount(1);
    expect((await content(page)).paused).toBe(true);
    await waitForContent(page, 0.3);
    await expectClean(page);
  });

  test('changing the source while an ad loads does not show that ad', async ({ page }) => {
    const server = await serveAds(page, { mid: vast({ id: 'mid' }) });
    await answerLate(page, 'mid', 1200);
    await openPlayer(page, { breaks: [at(0.5, 'mid')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:requested');
    await page.evaluate((src) => {
      (window as unknown as PlayerWindow).core.src = src;
    }, `${CONTENT}?next`);
    await page.waitForTimeout(2000);
    expect(server.tracked).toEqual([]);
    await expectClean(page);
  });

  test('clearing the source during an ad removes it, and requests no VMAP', async ({ page }) => {
    const server = await serveAds(page, {
      vmap: vmap([{ id: 'pre', offset: 'start', tag: `${ADS}/pre` }]),
      pre: vast({ id: 'pre', media: LONG_AD_CLIP }),
    });
    await openPlayer(page, { sources: [{ type: 'VMAP', src: `${ADS}/vmap` }] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');

    await setSource(page, '');
    await page.waitForTimeout(500);
    expect(server.requested.filter((url) => url.endsWith('/vmap'))).toHaveLength(1);
    await expectClean(page);

    await setSource(page, `${CONTENT}?next`);
    await waitForAdEvent(page, 'ads:break:start', 2);
  });

  for (const interceptPlayForPreroll of [true, false]) {
    test(`preload="none" still gets its VMAP mid-roll, ${interceptPlayForPreroll ? 'with' : 'without'} pre-roll interception`, async ({
      page,
    }) => {
      await serveAds(page, {
        vmap: vmap([{ id: 'mid', offset: '00:00:01', tag: `${ADS}/mid` }]),
        mid: vast({ id: 'mid' }),
      });
      await openHarness(page);
      await page.evaluate(
        ([intercept, src]) => {
          document.querySelector<HTMLVideoElement>('#player')!.preload = 'none';
          (window as unknown as PlayerWindow).createPlayer({
            interceptPlayForPreroll: intercept,
            sources: [{ type: 'VMAP', src }],
          });
        },
        [interceptPlayForPreroll, `${ADS}/vmap`] as const
      );
      await page.click(sel.play);
      await waitForAdEvent(page, 'ads:break:end');
      await waitForContent(page, 1.3);
    });
  }

  test('destroying the player during an ad takes the ad with it', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');
    await page.evaluate(() => (window as unknown as PlayerWindow).core.destroy());
    await expectClean(page);
    await expect(page.locator('.op-ads')).toHaveCount(0);
  });

  test('a new source during a post-roll plays on its own', async ({ page }) => {
    await serveAds(page, { post: vast({ id: 'post', media: LONG_AD_CLIP }) });
    await openPlayer(page, { breaks: [at('postroll', 'post')] });
    await page.click(sel.play);
    await waitForContent(page, 0.2);
    await seek(page, 5.3);
    await waitForAdEvent(page, 'ads:quartile');
    await setSource(page, `${CONTENT}?next`);
    await expect.poll(async () => (await content(page)).time).toBeLessThan(5);
    await waitForContent(page, 0.5);
    expect(await content(page)).toMatchObject({ state: 'playing', paused: false });
    await expectClean(page);
  });

  for (const loading of ['tag', 'vmap']) {
    test(`destroying the player while the ${loading} loads shows no ad afterwards`, async ({ page }) => {
      const server = await serveAds(page, {
        pre: vast({ id: 'pre' }),
        vmap: vmap([{ id: 'pre', offset: 'start', tag: `${ADS}/pre` }]),
      });
      await answerLate(page, loading === 'tag' ? 'pre' : 'vmap', 800);
      await openPlayer(
        page,
        loading === 'tag' ? { breaks: [at('preroll', 'pre')] } : { sources: [{ type: 'VMAP', src: `${ADS}/vmap` }] }
      );
      await page.click(sel.play);
      await page.evaluate(() => (window as unknown as PlayerWindow).core.destroy());
      await page.waitForTimeout(1500);
      expect(server.tracked).toEqual([]);
      await expectClean(page);
    });
  }

  test('a player created again on the same video plays its ads', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre' }) });
    const config = { breaks: [at('preroll', 'pre')] };
    await openPlayer(page, config);
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:quartile');
    await page.evaluate((cfg) => {
      const w = window as unknown as PlayerWindow;
      w.core.destroy();
      w.createPlayer(cfg);
    }, config);
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 0.3);
    expect((await content(page)).state).toBe('playing');
  });

  for (const playing of [true, false]) {
    test(`playAds() on ${playing ? 'playing' : 'paused'} content plays the ad, then the content`, async ({ page }) => {
      await serveAds(page, { now: vast({ id: 'now' }) });
      await openPlayer(page, {});
      await page.click(sel.play);
      await waitForContent(page, 0.5);
      if (!playing) await page.click(sel.play);
      await page.evaluate((src) => {
        void (window as unknown as PlayerWindow).core.getPlugin('ads').playAds(src);
      }, `${ADS}/now`);
      await waitForAdEvent(page, 'ads:allAdsCompleted');
      await waitForContent(page, 1);
      await expectClean(page);
    });
  }

  test('resumeContent: false leaves the content paused, and the player says so', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'pre' }) });
    await openPlayer(page, { resumeContent: false, breaks: [at('preroll', 'pre')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await expect.poll(async () => (await content(page)).state).toBe('paused');
    await expect(page.locator(sel.play)).not.toHaveClass(/--pause|--replay/);
    await page.click(sel.play);
    await waitForContent(page, 0.3);
  });
});

test.describe('Ads — non-linear', () => {
  const image = (width: number) =>
    `<NonLinear width="${width}" height="60" minSuggestedDuration="00:00:03"><StaticResource creativeType="image/png"><![CDATA[${ADS}/banner.png?w=${width}]]></StaticResource></NonLinear>`;
  const script = `<NonLinear width="160" height="60" apiFramework="VPAID"><StaticResource creativeType="application/javascript"><![CDATA[${ADS}/vpaid.js]]></StaticResource></NonLinear>`;
  const overlay = (nonLinears: string) => `<VAST version="3.0"><Ad id="overlay"><InLine>
    <AdSystem>e2e</AdSystem><AdTitle>overlay</AdTitle>
    <Impression><![CDATA[${TRACK}/overlay/impression?cb=[CACHEBUSTING]]]></Impression>
    <Creatives><Creative><NonLinearAds>${nonLinears}</NonLinearAds></Creative></Creatives>
  </InLine></Ad></VAST>`;

  test('one ad in several sizes shows once and counts once, passing over a VPAID one', async ({ page }) => {
    const server = await serveAds(page, { overlay: overlay(script + image(160) + image(300)) });
    await openPlayer(page, { breaks: [at(0.5, 'overlay')] });
    await page.click(sel.play);
    await expect(page.locator('.op-ads__nonlinear-item img')).toHaveAttribute('src', `${ADS}/banner.png?w=160`);
    await page.waitForTimeout(500);
    expect(server.tracked).toEqual(['overlay/impression']);
  });

  test('a VPAID-only overlay is an error, not a broken image and an impression', async ({ page }) => {
    const server = await serveAds(page, { overlay: overlay(script) });
    await openPlayer(page, { breaks: [at(0.5, 'overlay')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:error');
    await waitForContent(page, 1.5);
    await expect(page.locator('.op-ads__nonlinear-item')).toHaveCount(0);
    expect(server.tracked).not.toContain('overlay/impression');
  });

  test('a linear mid-roll replaces an overlay that is still up', async ({ page }) => {
    await serveAds(page, { overlay: nonLinearVast(), mid: vast({ id: 'mid' }) });
    await openPlayer(page, { breaks: [at(0.3, 'overlay'), at(1.5, 'mid')] });
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end', 2);
    await waitForContent(page, 2);
    await expect(page.locator('.op-ads__nonlinear-item')).toHaveCount(0);
    expect((await eventNames(page)).filter((n) => n === 'ads:ad:start')).toHaveLength(2);
    await expect.poll(async () => (await eventNames(page)).filter((n) => n === 'ads:ad:end').length).toBe(2);
  });
});

test('Ads — captions are attached when only their type says they are VTT', async ({ page }) => {
  await serveAds(page, { pre: vast({ id: 'pre', media: LONG_AD_CLIP, captions: `/e2e/fixtures/ads/ad.vtt?token=1` }) });
  await openPlayer(page, { breaks: [at('preroll', 'pre')] });
  await page.click(sel.play);
  await expect(page.locator(`${AD} track`)).toHaveCount(1);
});

test('Ads — a speed chosen during the ad outlasts a volume change, and applies to the content', async ({ page }) => {
  await serveAds(page, { pre: vast({ id: 'pre', media: LONG_AD_CLIP }) });
  await openPlayer(page, { breaks: [at('preroll', 'pre')] });
  await page.click(sel.play);
  await waitForAdEvent(page, 'ads:ad:start');
  await page.evaluate(async () => {
    const { core } = window as unknown as PlayerWindow;
    const changed = new Promise<void>((resolve) => core.on('volumechange', () => resolve()));
    core.playbackRate = 2;
    core.volume = 0.4;
    await changed;
    core.getPlugin('ads').requestSkip();
  });
  await waitForAdEvent(page, 'ads:break:end');
  await waitForContent(page, 0.3);
  expect(await content(page)).toMatchObject({ rate: 2, volume: 0.4 });
  expect(await page.evaluate(() => (window as unknown as PlayerWindow).core.playbackRate)).toBe(2);
});
