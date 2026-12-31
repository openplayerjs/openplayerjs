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
const record = (page: Page, names = ['play', 'pause', 'ended']) =>
  page.evaluate((events) => {
    const w = window as unknown as { core: { on(e: string, cb: (p: unknown) => void): void }; seen: unknown[] };
    w.seen = [];
    for (const name of events) w.core.on(name, () => w.seen.push(name));
    w.core.on('error', (e) => w.seen.push(['error', e]));
  }, names);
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

  test('YouTube is told the origin of the page', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    const origin = await page.evaluate(async () => {
      const w = window as unknown as { yt?: { opts: { playerVars: { origin?: string } } }[] };
      while (!w.yt?.length) await new Promise((r) => setTimeout(r, 50));
      return w.yt[0].opts.playerVars.origin;
    });
    expect(origin).toBe(new URL(page.url()).origin);
  });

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

    // The buffering is too short to poll for, so the events tell. A `play` from the first recording would show too.
    await record(page, ['waiting', 'playing']);
    await page.evaluate(() => (window as unknown as YouTubeWindow).yt[0].buffer());
    await expect.poll(() => seen(page)).toEqual(['waiting', 'playing']);
    await expect.poll(() => state(page)).toBe('playing');
    await expectPlayingUi(page);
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

test.describe('YouTube — playing again after the end', () => {
  test('no pause is reported, and play() waits for playback', async ({ page }) => {
    await serveYouTube(page, { duration: 2 });
    await open(page);
    await ready(page);
    await play(page);
    await expect.poll(() => state(page)).toBe('ended');
    await record(page);

    const after = await withCore(page, async (c) => {
      await c.play();
      return c.state.current;
    });
    expect(after).toBe('playing');
    expect(await seen(page)).toEqual(['play']);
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

test.describe('YouTube — where a link starts and ends', () => {
  test('end: an embed link stops at its end time, counted from the start of the video', async ({ page }) => {
    await serveYouTube(page, { duration: 60 });
    await open(page, youtube(`https://www.youtube.com/embed/${ID}?start=30&end=32`));
    await ready(page);
    await play(page);
    await expect.poll(() => state(page), { timeout: 6000 }).toBe('ended');

    expect(await coreTime(page)).toBeLessThan(33);
    await expectPausedUi(page);
  });

  test('a position set on the player replaces the start time of the link', async ({ page }) => {
    await serveYouTube(page, { duration: 60 });
    await open(page, youtube(`https://youtu.be/${ID}?t=30`));
    await ready(page);
    await withCore(page, (c) => {
      c.currentTime = 10;
    });
    await play(page);
    expect(await coreTime(page)).toBeLessThan(15);
  });
});

test.describe('YouTube — play() and pause()', () => {
  test('play() is rejected when the browser blocks it, as with a file', async ({ page }) => {
    await serveYouTube(page, { refusesSound: true });
    await open(page);
    await ready(page);
    const outcome = await page.evaluate(() =>
      Promise.race([
        (window as unknown as { core: { play(): Promise<void> } }).core.play().then(
          () => 'resolved',
          (e: Error) => e?.name
        ),
        new Promise((resolve) => setTimeout(() => resolve('pending'), 3000)),
      ])
    );
    expect(outcome).toBe('NotAllowedError');
  });

  test('play() is resolved once the video plays', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    const after = await page.evaluate(async () => {
      const { core, yt } = window as unknown as YouTubeWindow & { core: { play(): Promise<void> } };
      await core.play();
      return yt[0].state;
    });
    expect(after).toBe(1);
  });

  test('a seek while paused that has to load is no second `pause`', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await play(page);
    await page.click(sel.play);
    await expectPausedUi(page);
    await record(page);
    // What the real player reports for a position it has not loaded yet: buffering, then paused again.
    await page.evaluate(() => {
      const { core, yt } = window as unknown as YouTubeWindow & { core: { currentTime: number } };
      core.currentTime = 15;
      const player = yt[0] as unknown as { set(state: number): void };
      player.set(3);
      setTimeout(() => player.set(2), 150);
    });
    await page.waitForTimeout(600);

    await expectPausedUi(page);
    expect(await state(page)).toBe('paused');
    expect(await seen(page)).toEqual([]);
  });

  test('a seek back from the end stays paused there, and play goes on from it', async ({ page }) => {
    await serveYouTube(page, { duration: 3 });
    await open(page);
    await ready(page);
    await play(page);
    await expect.poll(() => state(page), { timeout: 8000 }).toBe('ended');
    await withCore(page, (c) => {
      c.currentTime = 1;
    });
    await page.waitForTimeout(500);
    expect((await player(page)).state).not.toBe(1);
    await expectPausedUi(page);
    expect(await coreTime(page)).toBe(1);

    await play(page);
    expect(await coreTime(page)).toBeGreaterThan(1);
  });
});

test.describe('YouTube — volume and rate', () => {
  test('mute and volume are separate, and reach YouTube on its 0 to 100 scale', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await withCore(page, (c) => {
      c.volume = 0.3;
      c.muted = true;
    });
    expect(await player(page)).toMatchObject({ volume: 30, silent: true });
    await withCore(page, (c) => {
      c.muted = false;
    });
    expect(await player(page)).toMatchObject({ volume: 30, silent: false });
  });

  test('a speed YouTube refuses while paused is not shown as set', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await play(page);
    await withCore(page, (c) => {
      c.playbackRate = 2;
    });
    await page.click(sel.play);
    await expectPausedUi(page);
    await withCore(page, (c) => {
      c.playbackRate = 5;
    });
    // YouTube is at 2 already, so it reports no change.
    await page.waitForTimeout(600);
    expect((await player(page)).rate).toBe(2);
    expect(await withCore(page, (c) => c.playbackRate)).toBe(2);
  });
});

test.describe('YouTube — more than one video', () => {
  test('a new video replaces the one playing, and starts at 0', async ({ page }) => {
    await serveYouTube(page, { duration: 60 });
    await open(page);
    await ready(page);
    await play(page);
    await withCore(page, (c) => {
      c.src = 'https://youtu.be/aaaaaaaaaaa';
    });
    await ready(page);
    await expect(page.locator('iframe')).toHaveCount(1);
    await expect(page.locator('iframe')).toHaveAttribute('title', 'aaaaaaaaaaa');
    await expectPausedUi(page);
    expect(await coreTime(page)).toBe(0);
  });

  test('error 153, sent when YouTube cannot identify the page, is reported', async ({ page }) => {
    await serveYouTube(page);
    await open(page);
    await ready(page);
    await record(page);
    await page.evaluate(() => (window as unknown as YouTubeWindow).yt[0].opts.events.onError({ data: 153 }));
    await expect.poll(() => state(page)).toBe('error');
    expect(await seen(page)).toEqual([['error', 153]]);
  });
});

test.describe('YouTube — playlists', () => {
  const OTHER = 'M7lc1UVf-VE';
  const list = `https://www.youtube.com/embed/${ID}?playlist=${OTHER}`;
  const config = { youtube: { playlist: true } };
  const shown = (page: Page) => page.locator('iframe.op-youtube-iframe').getAttribute('title');
  const engine = (page: Page, method: 'nextVideo' | 'previousVideo') =>
    page.evaluate((m) => {
      type Engine = Record<typeof m, () => void>;
      (window as unknown as { core: { getPlugin(name: string): Engine } }).core.getPlugin('youtube')[m]();
    }, method);

  test('its videos play one after the other, and the end comes after the last', async ({ page }) => {
    await serveYouTube(page, { duration: 3 });
    await open(page, youtube(list), config);
    await ready(page);
    await record(page);
    await play(page);
    expect(await shown(page)).toBe(ID);

    await expect.poll(() => shown(page), { timeout: 10_000 }).toBe(OTHER);
    expect(await seen(page)).toEqual(['play']);
    await expect.poll(() => state(page), { timeout: 10_000 }).toBe('ended');
    expect(await seen(page)).toEqual(['play', 'ended']);

    await page.click(sel.play);
    await expect.poll(() => shown(page)).toBe(ID);
    await expectPlayingUi(page);
  });

  test('nextVideo() and previousVideo() go through them, from its start', async ({ page }) => {
    await serveYouTube(page);
    await open(page, youtube(list), config);
    await ready(page);
    await play(page);
    await record(page);

    await engine(page, 'nextVideo');
    await expect.poll(() => shown(page)).toBe(OTHER);
    await expectPlayingUi(page);
    await engine(page, 'previousVideo');
    await expect.poll(() => shown(page)).toBe(ID);
    await expectPlayingUi(page);
    expect(await seen(page)).toEqual([]);
  });

  test('shuffled, the video goes on, and the others follow in the new order', async ({ page }) => {
    await serveYouTube(page);
    await open(page, youtube('https://www.youtube.com/playlist?list=PLBCF2DAC6FFB574DE'), config);
    await ready(page);
    await play(page);
    await page.evaluate(() => {
      type Engine = { setShuffle(shuffle: boolean): void };
      (window as unknown as { core: { getPlugin(name: string): Engine } }).core.getPlugin('youtube').setShuffle(true);
    });
    expect(await shown(page)).toBe('first');
    // The third comes before the first now.
    await engine(page, 'previousVideo');
    await expect.poll(() => shown(page)).toBe('third');
    await expect.poll(() => state(page)).toBe('playing');
    await engine(page, 'nextVideo');
    await expect.poll(() => shown(page)).toBe('first');
  });

  test('a link to a playlist only plays with the option', async ({ page }) => {
    await serveYouTube(page);
    await open(page, youtube('https://www.youtube.com/playlist?list=PLBCF2DAC6FFB574DE'), config);
    await ready(page);
    await play(page);
    expect(await shown(page)).toBe('first');
  });
});

test('the buffered bar shows what YouTube has loaded', async ({ page }) => {
  await serveYouTube(page);
  await open(page);
  await ready(page);
  await play(page);
  const bar = page.locator('.op-controls__progress--buffer');
  await expect.poll(() => bar.evaluate((el: HTMLProgressElement) => el.value / el.max)).toBeGreaterThan(0.2);
});

test.describe('YouTube — the speed menu', () => {
  const settings = '.op-controls__settings';

  test('has no speed that YouTube does not play at', async ({ page }) => {
    await serveYouTube(page);
    await open(page, youtube(), { speed: { rates: [0.1, 0.6, 1, 2, 3] } });
    await ready(page);
    await page.locator(`button${settings}`).click();
    await page.locator('.op-menu [role^="menuitem"]').first().click();
    const items = page.locator('.op-menu [role="menuitemradio"]');
    await expect(items).toHaveCount(3);
  });

  test('is not there for a live stream, which has one speed', async ({ page }) => {
    await serveYouTube(page, { live: true });
    await open(page);
    await ready(page);
    await expect(page.locator(`button${settings}`)).toBeHidden();
  });
});

test('startTime applies to a video set on the player, and not to the next', async ({ page }) => {
  await serveYouTube(page);
  await open(page, wrap(''), { startTime: 10 });
  await withCore(page, (c, src) => void (c.src = src), `https://youtu.be/${ID}`);
  await ready(page);
  await play(page);
  expect(await coreTime(page)).toBeGreaterThan(9.9);

  await withCore(page, (c) => void (c.src = 'https://youtu.be/aaaaaaaaaaa'));
  await ready(page);
  await play(page);
  expect(await coreTime(page)).toBeLessThan(9);
});
