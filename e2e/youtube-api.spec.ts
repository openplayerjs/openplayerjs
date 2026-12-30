// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { sel } from './helpers/player';
import {
  CONTENT,
  expectPausedUi,
  expectPlaying,
  expectPlayingUi,
  openUmdPage,
  pageErrors,
  state,
  withCore,
} from './helpers/umd';
import { serveYouTube, type YouTubeWindow } from './helpers/youtube';

/**
 * What the IFrame Player API documents (https://developers.google.com/youtube/iframe_api_reference), and what a media
 * element does in its place, against a stand-in for the API that behaves as documented.
 */

const ID = 'dQw4w9WgXcQ';
const wrap = (sources: string, attributes = '') =>
  `<div style="width: 640px"><video id="player" playsinline ${attributes}>${sources}</video></div>`;
const youtube = (src = `https://www.youtube.com/watch?v=${ID}`, attributes = '') =>
  wrap(`<source src="${src}" type="video/youtube">`, attributes);
const open = (page: Page, body = youtube(), config = {}) => openUmdPage(page, { body, config, bundles: ['youtube'] });

const ready = (page: Page) => expect.poll(() => state(page)).toBe('ready');
const coreTime = (page: Page) => withCore(page, (c) => c.currentTime);
const player = (page: Page) =>
  page.evaluate(() => {
    const { state: ytState, silent, volume, rate, opts } = (window as unknown as YouTubeWindow).yt[0];
    return { state: ytState, silent, volume, rate, videoId: opts.videoId, host: opts.host };
  });
const play = async (page: Page) => {
  await page.click(sel.play);
  await expect.poll(() => state(page)).toBe('playing');
  const from = await coreTime(page);
  await expect.poll(() => coreTime(page)).toBeGreaterThan(from);
};
/** Records some events of the player from now on. */
const record = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { core: { on(e: string, cb: (p: unknown) => void): void }; seen: unknown[] };
    w.seen = [];
    for (const name of ['play', 'pause', 'ended']) w.core.on(name, () => w.seen.push(name));
    w.core.on('error', (e) => w.seen.push(['error', e]));
  });
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: unknown[] }).seen);

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.describe('YouTube — the video', () => {
  for (const src of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?si=abcdefghijk`,
    `https://m.youtube.com/watch?app=desktop&v=${ID}`,
    `https://www.youtube.com/embed/${ID}?rel=0`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube.com/watch?v=${ID}&list=PLdQw4w9WgXcQ`,
    ID,
  ]) {
    test(`${src} is recognized`, async ({ page }) => {
      await serveYouTube(page);
      await open(page, youtube(src));
      await ready(page);
      expect((await player(page)).videoId).toBe(ID);
    });
  }

  for (const src of [
    `https://youtu.be/${ID}?t=30`,
    `https://www.youtube.com/watch?v=${ID}&t=30s`,
    `https://www.youtube.com/embed/${ID}?start=30`,
  ]) {
    test(`${src} starts at its time`, async ({ page }) => {
      await serveYouTube(page, { duration: 60 });
      await open(page, youtube(src));
      await ready(page);
      await play(page);
      expect(await coreTime(page)).toBeGreaterThan(29);
    });
  }

  test('noCookie uses the privacy-enhanced host', async ({ page }) => {
    await serveYouTube(page);
    await openUmdPage(page, {
      body: '<div style="width: 640px"><video id="player"></video></div>',
      bundles: ['youtube'],
    });
    const host = await page.evaluate(async (id) => {
      const w = window as unknown as {
        OpenPlayerJS: new (t: string, c: unknown) => { init(): { src: string } };
        yt: { opts: { host?: string } }[];
        core: { destroy(): void };
      };
      w.core.destroy();
      const core = new w.OpenPlayerJS('player', { youtube: { noCookie: true } }).init();
      core.src = `https://www.youtube.com/watch?v=${id}`;
      while (!w.yt?.length) await new Promise((r) => setTimeout(r, 50));
      return w.yt[0].opts.host;
    }, ID);
    expect(host).toBe('https://www.youtube-nocookie.com');
  });

  test('a live stream is live', async ({ page }) => {
    await serveYouTube(page, { live: true });
    await open(page);
    await ready(page);
    await play(page);
    expect(await withCore(page, (c) => (c as unknown as { isLive: boolean }).isLive)).toBe(true);
  });
});

test.describe('YouTube — seekTo', () => {
  test('a seek before the first play moves the video, without starting it', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await withCore(page, (c) => {
      c.currentTime = 10;
    });
    await page.waitForTimeout(700);
    expect((await player(page)).state).not.toBe(1);
    await expectPausedUi(page);
    expect(await coreTime(page)).toBeCloseTo(10, 0);

    await play(page);
    expect(await coreTime(page)).toBeGreaterThan(9.9);
  });

  test('a seek while paused stays paused', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await play(page);
    await page.click(sel.play);
    await expectPausedUi(page);
    await withCore(page, (c) => {
      c.currentTime = 15;
    });
    await page.waitForTimeout(500);
    await expectPausedUi(page);
    expect((await player(page)).state).toBe(2);
    expect(await coreTime(page)).toBe(15);
  });

  test('a seek past the end ends the video, at its duration', async ({ page }) => {
    await serveYouTube(page, { duration: 20 });
    await open(page);
    await ready(page);
    await play(page);
    await withCore(page, (c) => {
      c.currentTime = 100;
    });
    await expect.poll(() => state(page)).toBe('ended');
    expect(await coreTime(page)).toBe(20);
    await expectPausedUi(page);
  });
});

test.describe('YouTube — onStateChange', () => {
  test('buffering in the middle is `waiting` then `playing`, not another `play`', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await record(page);
    await play(page);
    expect(await seen(page)).toEqual(['play']);

    await page.evaluate(() => (window as unknown as YouTubeWindow).yt[0].buffer());
    await expect.poll(() => state(page)).toBe('waiting');
    await expect.poll(() => state(page)).toBe('playing');
    await expectPlayingUi(page);
    expect(await seen(page)).toEqual(['play']);
  });

  test('a video with the loop attribute starts over at its end', async ({ page }) => {
    await serveYouTube(page, { duration: 2 });
    await open(page, youtube(undefined, 'loop'));
    await ready(page);
    await play(page);
    await record(page);
    await page.waitForTimeout(3000);

    expect(await seen(page)).not.toContain('ended');
    await expectPlayingUi(page);
  });
});

test.describe('YouTube — playback rate', () => {
  test('a speed that is not available gives the one YouTube chose', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await withCore(page, (c) => {
      c.playbackRate = 3;
    });
    await expect.poll(() => withCore(page, (c) => c.playbackRate)).toBe(2);
  });

  test('the speed chosen before the video is ready is applied', async ({ page }) => {
    await serveYouTube(page, { readyAfter: 600 });
    await open(page);
    await withCore(page, (c) => {
      c.playbackRate = 1.5;
    });
    await ready(page);
    expect((await player(page)).rate).toBe(1.5);
    expect(await withCore(page, (c) => c.playbackRate)).toBe(1.5);
  });
});

test.describe('YouTube — autoplay', () => {
  test('muted autoplay plays where the browser refuses sound', async ({ page }) => {
    await serveYouTube(page, { refusesSound: true });
    await open(page, youtube(undefined, 'muted autoplay'));
    await expect.poll(() => state(page)).toBe('playing');
    expect((await player(page)).silent).toBe(true);
    await expectPlayingUi(page);
  });

  test('onAutoplayBlocked leaves the video paused, and a click plays it', async ({ page }) => {
    await serveYouTube(page, { refusesSound: true });
    await open(page);
    await ready(page);
    await withCore(page, (c) => {
      void c.play().catch(() => undefined);
    });
    await expect.poll(() => state(page)).toBe('paused');
    await expectPausedUi(page);

    await page.evaluate(() => ((window as unknown as YouTubeWindow).refusesSound = false));
    await play(page);
    await expectPlayingUi(page);
  });
});

test.describe('YouTube — onError', () => {
  for (const code of [2, 5, 100, 101, 150]) {
    test(`error ${code} is reported, and the player offers to play again`, async ({ page }) => {
      await serveYouTube(page);
      await open(page);
      await ready(page);
      await record(page);
      await page.evaluate((data) => (window as unknown as YouTubeWindow).yt[0].opts.events.onError({ data }), code);

      await expect.poll(() => state(page)).toBe('error');
      expect(await seen(page)).toEqual([['error', code]]);
      await expect(page.locator('.op-player__loader')).toBeHidden();
    });
  }

  test('a video that may not be embedded gives way to the next source', async ({ page }) => {
    await serveYouTube(page);
    await open(
      page,
      wrap(
        `<source src="https://www.youtube.com/watch?v=${ID}" type="video/youtube"><source src="${CONTENT}" type="video/webm">`
      )
    );
    await ready(page);
    await page.evaluate(() => (window as unknown as YouTubeWindow).yt[0].opts.events.onError({ data: 101 }));
    await expect(page.locator('iframe')).toHaveCount(0);
    await page.click(sel.play);
    await expectPlaying(page);
    await expectPlayingUi(page);
  });
});
