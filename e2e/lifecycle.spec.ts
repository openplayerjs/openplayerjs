// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { clickPause, clickPlay, currentTime, openSettings, openSubmenu, sel, waitForPlayback } from './helpers/player';

/** Players that come and go on the same `<video>`, change source, or play a live stream. */

const STREAM = '/e2e/fixtures/interstitials';
const VOD = '/vod.m3u8';
const LIVE = '/live.m3u8';
const FILE = '/e2e/fixtures/ads/content.webm';
const HLS_TYPE = 'application/x-mpegURL';

type TestWindow = {
  media: HTMLVideoElement;
  core: {
    src: string;
    currentTime: number;
    isLive: boolean;
    state: { current: string };
    play(): Promise<void>;
    load(): void;
    destroy(): void;
  };
  create(options?: { config?: Record<string, unknown>; hls?: boolean }): void;
  addHls(): void;
};

const create = (page: Page, options: Parameters<TestWindow['create']>[0] = {}) =>
  page.evaluate((o) => (window as unknown as TestWindow).create(o), options);
const destroy = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).core.destroy());
const setSrc = (page: Page, src: string) => page.evaluate((s) => ((window as unknown as TestWindow).core.src = s), src);
const state = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).core.state.current);
const duration = (page: Page) => page.locator('.op-controls__duration');

const media = (src: string, attributes = '') =>
  `<video id="player" playsinline muted ${attributes}><source src="${src}" type="${src.endsWith('.m3u8') ? HLS_TYPE : 'video/webm'}"></video>`;

/** The last six 2 s segments of a stream that began when this was called. */
async function serveLive(page: Page): Promise<{ down: boolean }> {
  const began = Date.now();
  const server = { down: false };
  await page.route(`**${LIVE}`, (route) => {
    if (server.down) return route.fulfill({ status: 503, body: '' });
    const first = Math.floor((Date.now() - began) / 2000);
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', `#EXT-X-MEDIA-SEQUENCE:${first}`];
    lines.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${first}`);
    for (let n = first; n < first + 6; n++) {
      lines.push('#EXT-X-DISCONTINUITY', '#EXTINF:2.0,', `${STREAM}/content-${n % 6}.m2ts?${n}`);
    }
    return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: lines.join('\n') });
  });
  return server;
}

async function serveVod(page: Page): Promise<void> {
  const manifest = (lines: string[]) => ({
    contentType: 'application/vnd.apple.mpegurl',
    body: ['#EXTM3U', ...lines].join('\n'),
  });
  const subtitles = (name: string, language: string) =>
    `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="${name}",LANGUAGE="${language}",AUTOSELECT=YES,DEFAULT=NO,URI="/${language}.m3u8"`;
  await page.route(`**${VOD}`, (route) =>
    route.fulfill(
      manifest([
        subtitles('English', 'en'),
        subtitles('Spanish', 'es'),
        '#EXT-X-STREAM-INF:BANDWIDTH=80000,RESOLUTION=160x90,SUBTITLES="s"',
        '/level.m3u8',
      ])
    )
  );
  const segments = [0, 1, 2, 3, 4, 5].flatMap((n) => ['#EXTINF:2.0,', `${STREAM}/content-${n}.m2ts`]);
  const vod = ['#EXT-X-VERSION:3', '#EXT-X-PLAYLIST-TYPE:VOD'];
  await page.route('**/level.m3u8', (route) =>
    route.fulfill(manifest([...vod, '#EXT-X-TARGETDURATION:2', ...segments, '#EXT-X-ENDLIST']))
  );
  for (const language of ['en', 'es']) {
    await page.route(`**/${language}.m3u8`, (route) =>
      route.fulfill(
        manifest([...vod, '#EXT-X-TARGETDURATION:12', '#EXTINF:12.0,', `/${language}.vtt`, '#EXT-X-ENDLIST'])
      )
    );
    await page.route(`**/${language}.vtt`, (route) =>
      route.fulfill({ contentType: 'text/vtt', body: `WEBVTT\n\n00:00.000 --> 00:12.000\n${language}` })
    );
  }
}

async function open(page: Page, markup: string): Promise<void> {
  await page.route('**/lifecycle.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><link rel="stylesheet" href="/packages/player/dist/openplayer.css">
        <div id="box" style="width: 640px">${markup}</div>
        <script type="importmap">{"imports": {
          "@openplayerjs/core": "/packages/core/dist/index.js",
          "hls.js": "/packages/hls/node_modules/hls.js/dist/hls.mjs"
        }}</script>
        <script type="module">
          import { Core } from '@openplayerjs/core';
          import { HlsMediaEngine } from '/packages/hls/dist/index.js';
          import { buildControls, createUI } from '/packages/player/dist/index.js';
          window.media = document.querySelector('#player');
          window.create = ({ config = {}, hls = true } = {}) => {
            window.core = new Core(media, { ...config, plugins: hls ? [new HlsMediaEngine()] : [] });
            createUI(core, media, buildControls());
          };
          window.addHls = () => core.registerPlugin(new HlsMediaEngine());
          window.loaded = true;
        </script>`,
    })
  );
  await page.goto('/lifecycle.html');
  await page.waitForFunction(() => 'loaded' in window);
}

test.describe('A player created again on the same element', () => {
  test('an HLS stream plays again', async ({ page }) => {
    await serveVod(page);
    await open(page, media(VOD));
    for (let round = 0; round < 3; round++) {
      await create(page);
      await clickPlay(page);
      await waitForPlayback(page, 0.3);
      await destroy(page);
      await expect(page.locator(sel.wrapper)).toHaveCount(0);
    }
  });

  test('destroyed and created again at once, as React does in development', async ({ page }) => {
    await serveVod(page);
    await open(page, media(VOD));
    await page.evaluate(() => {
      const w = window as unknown as TestWindow;
      w.create();
      w.core.destroy();
      w.create();
    });
    await clickPlay(page);
    await waitForPlayback(page, 0.3);
    await expect(page.locator(sel.wrapper)).toHaveCount(1);
  });

  test('the HLS engine can be added later', async ({ page }) => {
    await serveVod(page);
    await open(page, media(VOD, 'preload="none"'));
    await create(page, { hls: false });
    await page.evaluate(() => {
      const w = window as unknown as TestWindow;
      w.addHls();
      w.core.load();
    });
    await clickPlay(page);
    await waitForPlayback(page, 0.3);
  });
});

test.describe('A video that plays before there is a player', () => {
  const playNatively = (page: Page) =>
    page.evaluate(async () => {
      const { media } = window as unknown as TestWindow;
      media.currentTime = 2;
      await media.play();
    });

  test('goes on playing from the same position', async ({ page }) => {
    // On a busy machine WebKit can hold back the click until the short file is over, so it loops.
    await open(page, media(FILE, 'loop'));
    await playNatively(page);
    await create(page);
    expect(await currentTime(page)).toBeGreaterThanOrEqual(2);
    await waitForPlayback(page, 2.4);
    await expect.poll(() => state(page)).toBe('playing');
    await expect(page.locator(sel.play)).toHaveClass(/op-controls__playpause--pause/);
    await clickPause(page);
    await expect.poll(() => state(page)).toBe('paused');
  });

  test('stays paused when it was paused', async ({ page }) => {
    await open(page, media(FILE));
    await playNatively(page);
    await page.evaluate(() => (window as unknown as TestWindow).media.pause());
    await create(page);
    await expect.poll(() => state(page)).toBe('ready');
    await page.waitForTimeout(500);
    expect(await state(page)).toBe('ready');
  });
});

test.describe('A file that failed to load', () => {
  for (const preload of ['metadata', 'none']) {
    test(`plays once its server is back, with preload="${preload}"`, async ({ page }) => {
      let down = true;
      await page.route(`**${FILE}`, (route) => (down ? route.fulfill({ status: 503, body: '' }) : route.continue()));
      await open(page, media(FILE, `preload="${preload}"`));
      await create(page);
      if (preload === 'none') await page.locator(sel.play).click();
      await expect.poll(() => state(page)).toBe('error');

      // Still down.
      await page.locator(sel.play).click();
      await expect.poll(() => state(page)).toBe('error');

      down = false;
      await page.locator(sel.play).click();
      await waitForPlayback(page, 0.3);
      expect(await state(page)).toBe('playing');
      await expect(duration(page)).toHaveText('00:06');
    });
  }
});

test.describe('Changing between HLS and files', () => {
  test('the captions of a stream do not stay for a file, and come back with the stream', async ({ page }) => {
    await serveVod(page);
    await open(page, media(VOD));
    await create(page);
    await clickPlay(page);
    await openSettings(page);
    await openSubmenu(page, 'CC/Subtitles');
    await page.locator(sel.settingsItems, { hasText: 'Spanish' }).click();
    const cues = () =>
      page.evaluate(() =>
        Array.from((window as unknown as TestWindow).media.textTracks)
          .filter((t) => t.mode === 'showing')
          .flatMap((t) => Array.from(t.activeCues ?? [], (cue) => (cue as VTTCue).text))
      );
    await expect.poll(cues).toEqual(['es']);

    await setSrc(page, FILE);
    await expect(duration(page)).toHaveText('00:06');
    await expect(page.locator(sel.captions)).toBeHidden();

    await setSrc(page, VOD);
    await expect(duration(page)).toHaveText('00:12');
    await expect(page.locator(sel.captions)).toBeVisible();
  });

  for (const [from, to, at] of [
    [FILE, VOD, 6],
    [VOD, FILE, 3],
  ] as const) {
    test(`${to} goes on from a saved position`, async ({ page }) => {
      await serveVod(page);
      await open(page, media(from));
      await create(page);
      await clickPlay(page);
      await waitForPlayback(page, 0.3);
      await page.evaluate(
        ([src, time]) => {
          const { core } = window as unknown as TestWindow;
          core.src = src;
          core.currentTime = time;
          return core.play();
        },
        [to, at] as const
      );
      await waitForPlayback(page, at + 0.2);
      expect(await currentTime(page)).toBeLessThan(at + 2.5);
    });
  }

  test('startTime and speed apply to a stream that loads on play', async ({ page }) => {
    await serveVod(page);
    await open(page, media(VOD, 'preload="none"'));
    await create(page, { config: { startTime: 6, startPlaybackRate: 1.5 } });
    await clickPlay(page);
    await waitForPlayback(page, 6.2);
    expect(await page.evaluate(() => (window as unknown as TestWindow).media.playbackRate)).toBe(1.5);
  });
});

test.describe('Live stream', () => {
  test('is shown as live before it plays, with preload="none"', async ({ page }) => {
    await serveLive(page);
    await open(page, media(LIVE, 'preload="none"'));
    await create(page);
    await expect(duration(page)).toHaveText('Live');
    await expect(page.locator(sel.progress)).toHaveAttribute('aria-hidden', 'true');
    await clickPlay(page);
    await waitForPlayback(page, 1);
    await expect(duration(page)).toHaveText('Live');
  });

  test('goes on after a pause and after its server was down', async ({ page }) => {
    const server = await serveLive(page);
    await open(page, media(LIVE));
    await create(page);
    await clickPlay(page);
    await waitForPlayback(page, 1);
    await clickPause(page);
    server.down = true;
    await page.waitForTimeout(3_000);
    server.down = false;
    await clickPlay(page);
    // More than was buffered when the server went down.
    await waitForPlayback(page, 13);
    expect(await state(page)).toBe('playing');
  });

  test('gives way to a file, with its duration and seek bar, and comes back', async ({ page }) => {
    await serveLive(page);
    await open(page, media(LIVE));
    await create(page);
    await clickPlay(page);
    await setSrc(page, FILE);
    await expect(duration(page)).toHaveText('00:06');
    await expect(page.locator(sel.progress)).toHaveAttribute('aria-hidden', 'false');
    await setSrc(page, LIVE);
    await expect(duration(page)).toHaveText('Live');
    await expect(page.locator(sel.progress)).toHaveAttribute('aria-hidden', 'true');
  });
});
