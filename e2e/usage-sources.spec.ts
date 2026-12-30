// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { sel, serveStream } from './helpers/player';
import {
  CONTENT,
  OTHER_CONTENT,
  expectPausedUi,
  expectPlaying,
  expectPlayingUi,
  openUmdPage,
  pageErrors,
  state,
  time,
  video,
  withCore,
  type TestWindow,
} from './helpers/umd';

/** Real pages: changing, failing and repeating sources. No test may cause an error in the page. */

const HLS = 'https://test-streams.mux.dev/x.m3u8';
const hls = (attributes = '', extra = '') =>
  `<div style="width: 640px"><video id="player" playsinline ${attributes}><source src="${HLS}" type="application/x-mpegURL">${extra}</video></div>`;
const loader = '.op-player__loader';
const ready = (page: Page) => expect.poll(() => state(page)).toBe('ready');
const start = async (page: Page) => {
  await page.click(sel.play);
  await expectPlaying(page);
};

type WithControls = { core: { controls: { addElement(el: HTMLElement, placement: object): void } } };

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('playlist: next source on ended', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await withCore(
    page,
    (core, next) => {
      let done = false;
      core.on('ended', () => {
        if (done) return;
        done = true;
        core.src = next as string;
        core.play();
      });
    },
    OTHER_CONTENT
  );
  await page.click(sel.play);
  await expectPlaying(page);
  await withCore(page, (core) => {
    core.currentTime = core.duration - 0.5;
  });
  await expect.poll(() => withCore(page, (c) => c.src)).toBe(OTHER_CONTENT);
  await expectPlaying(page);
  await expectPlayingUi(page);
  await expect.poll(() => withCore(page, (c) => c.state.current), { timeout: 15_000 }).toBe('ended');
  await expectPausedUi(page);
  await expect(page.locator(sel.play)).toHaveClass(/replay/);
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('volume, mute and speed survive a source change', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await withCore(page, (c) => {
    c.volume = 0.4;
    c.playbackRate = 1.5;
  });
  await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.5);
  await withCore(
    page,
    (c, s) => {
      c.src = s as string;
      return c.play();
    },
    OTHER_CONTENT
  );
  await expectPlaying(page);
  await page.waitForTimeout(500);
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => [v.volume, v.playbackRate, v.muted])).toEqual([
    0.4,
    1.5,
    false,
  ]);
  expect(await withCore(page, (c) => [c.volume, c.playbackRate])).toEqual([0.4, 1.5]);
  await page.click(sel.settings);
  await expect(page.locator('.op-controls__menu-item-value').first()).toHaveText('1.5x');
});

test('MP4/WebM → HLS → WebM', async ({ page }) => {
  await serveStream(page);
  await openUmdPage(page, { bundles: ['hls'] });
  await ready(page);
  await page.click(sel.play);
  await expectPlaying(page);
  for (const src of [HLS, CONTENT, HLS]) {
    await withCore(
      page,
      (c, s) => {
        c.src = s as string;
        return c.play();
      },
      src
    );
    await expectPlaying(page);
    await expectPlayingUi(page);
    expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc.startsWith('blob:'))).toBe(
      src === HLS
    );
  }
});

test('rapid source changes: the last one plays', async ({ page }) => {
  await serveStream(page);
  await openUmdPage(page, { bundles: ['hls'] });
  await ready(page);
  await page.evaluate(
    async ([a, b, c]) => {
      const { core } = window as unknown as TestWindow;
      for (const s of [b, a, c, a, b, c]) {
        core.src = s;
        core.play().catch(() => undefined);
        await new Promise((r) => setTimeout(r, 30));
      }
    },
    [CONTENT, HLS, OTHER_CONTENT]
  );
  await expectPlaying(page);
  await expectPlayingUi(page);
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc)).toContain(OTHER_CONTENT);
});

for (const via of ['bar', 'center'] as const) {
  test(`missing file, play via ${via}: UI can retry, and a new source recovers`, async ({ page }) => {
    await page.route('**/missing.webm', (r) => r.fulfill({ status: 404, body: '' }));
    await openUmdPage(page, { body: `<div style="width:640px">${video('preload="none"', '/missing.webm')}</div>` });
    await page.click(via === 'bar' ? sel.play : sel.centerOverlay);
    await expect.poll(() => withCore(page, (c) => c.state.current)).toBe('error');
    await page.waitForTimeout(500);
    await expectPausedUi(page);
    // Pressing play again changes nothing: the file is still missing.
    await page.click(sel.play);
    await page.waitForTimeout(500);
    await expectPausedUi(page);
    await withCore(
      page,
      (c, s) => {
        c.src = s as string;
      },
      CONTENT
    );
    await page.click(sel.play);
    await expectPlaying(page);
    await expectPlayingUi(page);
  });
}

test('playback that fails midway shows the play button again', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await page.route('**/missing.webm', (r) => r.fulfill({ status: 404, body: '' }));
  await withCore(page, (c) => {
    c.src = '/missing.webm';
    c.play().catch(() => undefined);
  });
  await expect.poll(() => withCore(page, (c) => c.state.current)).toBe('error');
  await page.waitForTimeout(500);
  await expectPausedUi(page);
});

test('autoplay muted loop background video', async ({ page }) => {
  await openUmdPage(page, { body: `<div style="width:640px">${video('autoplay muted loop', OTHER_CONTENT)}</div>` });
  await expectPlaying(page);
  await withCore(page, (c) => {
    c.currentTime = c.duration - 0.4;
  });
  await expect.poll(() => time(page)).toBeLessThan(3);
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('preload none: loader while waiting, plays, no stuck state', async ({ page }) => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/slow.webm', async (route) => {
    await gate;
    await route.continue({ url: route.request().url().replace('/slow.webm', CONTENT) });
  });
  await openUmdPage(page, { body: `<div style="width:640px">${video('preload="none"', '/slow.webm')}</div>` });
  await expectPausedUi(page);
  await page.click(sel.play);
  await expect(page.locator(loader)).toBeVisible();
  // A viewer who gives up while it loads.
  await page.click(sel.play);
  await expectPausedUi(page);
  release();
  await page.waitForTimeout(1000);
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await expectPausedUi(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('HLS with preload none: a seek while paused, the end, and again', async ({ page }) => {
  await serveStream(page);
  await openUmdPage(page, { body: hls('preload="none"'), bundles: ['hls'] });
  await page.click(sel.play);
  await expectPlaying(page);
  await page.click(sel.play);
  await expectPausedUi(page);
  await withCore(page, (c) => {
    c.currentTime = 9;
  });
  await page.waitForTimeout(1000);
  await expectPausedUi(page);
  await page.click(sel.play);
  await expectPlaying(page);
  expect(await time(page)).toBeGreaterThan(8.9);
  await expect.poll(() => withCore(page, (c) => c.state.current), { timeout: 15000 }).toBe('ended');
  await expectPausedUi(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('source fallback in the page, playing', async ({ page }) => {
  await page.route('**/missing.webm', (r) => r.fulfill({ status: 404, body: '' }));
  await openUmdPage(page, {
    body: `<div style="width:640px"><video id="player" preload="none"><source src="/missing.webm" type="video/webm"><source src="${CONTENT}" type="video/webm"></video></div>`,
  });
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('startTime and startVolume, custom element with a field', async ({ page }) => {
  await openUmdPage(page, { config: { startTime: 3, startVolume: 0.5 } });
  await page.click(sel.play);
  await expectPlaying(page);
  expect(await time(page)).toBeGreaterThan(2.9);
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.volume)).toBe(0.5);
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.id = 'note';
    i.style.width = '60px';
    (window as unknown as WithControls).core.controls.addElement(i, { v: 'bottom', h: 'right' });
  });
  await page.click('#note');
  await page.keyboard.type('k m');
  await expect(page.locator('#note')).toHaveValue('k m');
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => [v.paused, v.muted])).toEqual([false, false]);
});

test('same src set again while playing: starts over, paused', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await start(page);
  await withCore(
    page,
    (c, s) => {
      c.src = s as string;
    },
    CONTENT
  );
  await expectPausedUi(page);
  await expect.poll(() => time(page)).toBe(0);
  await start(page);
  await expectPlayingUi(page);
});

test('src cleared, then set', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await start(page);
  await withCore(page, (c) => {
    c.src = '';
  });
  await expectPausedUi(page);
  await page.click(sel.play);
  await page.waitForTimeout(400);
  await expectPausedUi(page);
  await withCore(
    page,
    (c, s) => {
      c.src = s as string;
    },
    OTHER_CONTENT
  );
  await ready(page);
  await start(page);
  await expectPlayingUi(page);
});

test('programmatic play/pause bursts end as asked', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.evaluate(async () => {
    const { core } = window as unknown as TestWindow;
    for (let i = 0; i < 6; i++) {
      core.play().catch(() => 0);
      core.pause();
      await new Promise((r) => setTimeout(r, 20));
    }
  });
  await page.waitForTimeout(500);
  await expectPausedUi(page);
  expect(await state(page)).toBe('paused');
  await page.evaluate(() => {
    const { core } = window as unknown as TestWindow;
    core.play().catch(() => 0);
    core.pause();
    return core.play();
  });
  await expectPlaying(page);
  await expectPlayingUi(page);
  expect(await state(page)).toBe('playing');
});

test('playlist of ten across engines', async ({ page }) => {
  await serveStream(page);
  await openUmdPage(page, { bundles: ['hls'] });
  await ready(page);
  await start(page);
  const nodes = await page.evaluate(() => document.querySelectorAll('.op-player *').length);
  for (let i = 0; i < 10; i++) {
    await withCore(
      page,
      (c, s) => {
        c.src = s as string;
        return c.play();
      },
      [HLS, CONTENT, OTHER_CONTENT][i % 3]
    );
    await page.waitForTimeout(150);
  }
  await expectPlaying(page);
  await expectPlayingUi(page);
  expect(await page.evaluate(() => document.querySelectorAll('.op-player *').length)).toBeLessThanOrEqual(nodes + 2);
});

test('HLS loop', async ({ page }) => {
  await serveStream(page);
  await openUmdPage(page, { bundles: ['hls'], body: hls('loop muted') });
  await ready(page);
  await start(page);
  await withCore(page, (c) => {
    c.currentTime = c.duration - 0.6;
  });
  await expect.poll(() => time(page), { timeout: 10000 }).toBeLessThan(5);
  await expectPlaying(page);
  await expectPlayingUi(page);
  await expect.poll(() => state(page)).toBe('playing');
});

test('preload none with a start time', async ({ page }) => {
  await openUmdPage(page, {
    config: { startTime: 3 },
    body: `<div style="width:640px">${video('preload="none"')}</div>`,
  });
  await start(page);
  expect(await time(page)).toBeGreaterThan(2.9);
  await expectPlayingUi(page);
});
