// eslint-disable-next-line import/no-extraneous-dependencies
import { devices, expect, test, type Page } from '@playwright/test';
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
} from './helpers/umd';

/** Real pages: the controls, as used with a mouse, a keyboard and a finger. No test may cause an error in the page. */

const HLS = 'https://test-streams.mux.dev/x.m3u8';
const hls = (attributes = '', extra = '') =>
  `<div style="width: 640px"><video id="player" playsinline ${attributes}><source src="${HLS}" type="application/x-mpegURL">${extra}</video></div>`;
const loader = '.op-player__loader';
const isPause = /op-controls__playpause--pause/;
const ready = (page: Page) => expect.poll(() => state(page)).toBe('ready');
const start = async (page: Page) => {
  await page.click(sel.play);
  await expectPlaying(page);
};
const { defaultBrowserType: _android, ...android } = devices['Pixel 7'];
const { defaultBrowserType: _iphone, ...iphone } = devices['iPhone 14'];

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('clicking the video toggles, and a double click ends as it began', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  const box = (await page.locator('.op-media').boundingBox())!;
  const at = { x: box.x + 60, y: box.y + 60 };
  await page.mouse.click(at.x, at.y);
  await expectPlaying(page);
  await page.mouse.click(at.x, at.y);
  await expectPausedUi(page);
  await page.waitForTimeout(500);
  await expectPausedUi(page);
  await page.mouse.dblclick(at.x, at.y);
  await page.waitForTimeout(600);
  await expectPausedUi(page);
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
});

for (const playing of [true, false]) {
  test(`dragging the progress bar off its line, ${playing ? 'playing' : 'paused'}`, async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    if (playing) {
      await page.click(sel.play);
      await expectPlaying(page);
    }
    const duration = await withCore(page, (c) => c.duration);
    const box = (await page.locator('.op-controls__progress--seek').boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 20, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, y, { steps: 5 });
    await page.mouse.move(box.x + box.width * 0.5, y - 80, { steps: 8 });
    await page.waitForTimeout(700); // held still over the video
    await page.mouse.up();
    await page.waitForTimeout(200);
    const t = await time(page);
    expect(t).toBeGreaterThan(duration * 0.5 - 0.6);
    expect(t).toBeLessThan(duration * 0.5 + 1.6);
    // Dropping it over the video is no click on the video.
    expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(!playing);
    await expect(page.locator(loader)).toBeHidden();
    if (!playing) await expectPausedUi(page);
    else await expectPlayingUi(page);
  });
}

test('seek from the ended state by clicking the bar, then play from there', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await withCore(page, (c) => {
    c.currentTime = c.duration - 0.4;
  });
  await expect.poll(() => withCore(page, (c) => c.state.current)).toBe('ended');
  const box = (await page.locator('.op-controls__progress--seek').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => time(page)).toBeLessThan(5);
  await expectPausedUi(page);
  await page.click(sel.play);
  await expectPlaying(page);
  expect(await time(page)).toBeGreaterThan(2);
  await expectPlayingUi(page);
});

test('volume slider with the mouse, mute and back', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  const v = () => page.locator('video').evaluate((m: HTMLVideoElement) => [Math.round(m.volume * 10) / 10, m.muted]);
  await page.hover('.op-controls__mute');
  const box = (await page.locator('.op-controls__volume--input').boundingBox())!;
  expect(box.width).toBeGreaterThan(20);
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
  const [vol] = await v();
  expect(vol).toBeGreaterThan(0.1);
  expect(vol).toBeLessThan(0.5);
  await page.click('.op-controls__mute');
  expect(await v()).toEqual([0, true]);
  await page.click('.op-controls__mute');
  expect(await v()).toEqual([vol, false]);
});

test('Space on the player does not scroll the page; typing in a form does not reach the player', async ({ page }) => {
  await openUmdPage(page, {
    body: `<input id="field"><div style="width:640px">${video()}</div><div style="height:3000px"></div>`,
  });
  await ready(page);
  await page.click('#field');
  await page.keyboard.type('kfm k');
  await expect(page.locator('#field')).toHaveValue('kfm k');
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.focus(sel.wrapper);
  await page.keyboard.press('Space');
  await expectPlaying(page);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('audio player: plays, seeks and changes volume', async ({ page }) => {
  await openUmdPage(page, { body: `<div style="width:640px"><audio id="player" src="${CONTENT}"></audio></div>` });
  await ready(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await page.focus(sel.wrapper);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => time(page)).toBeGreaterThan(4.9);
  await withCore(page, (c) => {
    c.currentTime = 0;
  });
  await page.keyboard.press('ArrowDown');
  expect(await page.locator('audio').evaluate((a: HTMLAudioElement) => a.volume)).toBeCloseTo(0.9);
  await page.waitForTimeout(3500);
  await expect(page.locator(sel.controls)).toBeVisible();
  await page.click(sel.play);
  await expect(page.locator(sel.play)).not.toHaveClass(isPause);
});

test('speed with the keyboard only', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.focus(sel.settings);
  await page.keyboard.press('Enter');
  await expect(page.locator('.op-menu')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator(sel.settingsBack)).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect.poll(() => withCore(page, (c) => c.playbackRate)).toBe(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.op-menu')).toBeHidden();
  expect(await page.evaluate(() => document.activeElement?.className)).toContain('op-controls__settings');
});

test('captions added by the page turn on and load', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await withCore(page, (c) => {
    c.addCaptions({ src: '/examples/captions/captions-en.vtt', srclang: 'en', label: 'English' });
  });
  const button = page.locator(sel.captions);
  await expect(button).toBeVisible();
  // WebKit may turn them on by itself, before or after the click.
  await expect(async () => {
    if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true', { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page.click(sel.play);
  await expectPlaying(page);
  await expect
    .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.textTracks[0].cues?.length ?? 0))
    .toBeGreaterThan(0);
});

test('the menu works in fullscreen, and the size comes back after it', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  const before = await page.locator(sel.wrapper).boundingBox();
  await page.click(sel.fullscreen);
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.waitForTimeout(300);
  await page.click(sel.settings);
  await expect(page.locator('.op-menu')).toBeVisible();
  await page.click(sel.settings);
  await expect(page.locator('.op-menu')).toBeHidden();
  await page.evaluate(() => document.fullscreenElement && document.exitFullscreen());
  await expect.poll(async () => (await page.locator(sel.wrapper).boundingBox())?.width).toBe(before!.width);
  await expect.poll(async () => (await page.locator(sel.wrapper).boundingBox())?.height).toBe(before!.height);
});

test.describe('on a phone', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'Firefox has no mobile emulation');
  test.use(android);

  test('tap plays; tap on the bar seeks; controls hide and come back', async ({ page }) => {
    await openUmdPage(page, { body: `<div>${video('loop')}</div>` });
    await ready(page);
    await page.tap(sel.centerOverlay);
    await expectPlaying(page);
    await expectPlayingUi(page);
    const bar = (await page.locator('.op-controls__progress--seek').boundingBox())!;
    await page.touchscreen.tap(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await expect.poll(() => time(page)).toBeGreaterThan(2);
    await expect(page.locator(sel.wrapper)).toHaveClass(/op-controls--hidden/, { timeout: 8000 });
    expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
  });

  test('a tap brings the hidden controls back', async ({ page }) => {
    await openUmdPage(page, { body: `<div>${video()}</div>` });
    await ready(page);
    await page.tap(sel.play);
    await expectPlaying(page);
    await expect(page.locator(sel.wrapper)).toHaveClass(/op-controls--hidden/, { timeout: 5000 });
    const box = (await page.locator('.op-media').boundingBox())!;
    await page.touchscreen.tap(box.x + 60, box.y + 40);
    await page.waitForTimeout(500);
    await expect(page.locator(sel.wrapper)).not.toHaveClass(/op-controls--hidden/);
  });

  test('a menu fits the screen', async ({ page }) => {
    await openUmdPage(page, { body: `<div>${video()}</div>` });
    await ready(page);
    await page.tap(sel.settings);
    await page.tap(sel.settingsItems);
    await expect(page.locator(sel.settingsBack)).toBeVisible();
    const menu = (await page.locator('.op-menu').boundingBox())!;
    const wrap = (await page.locator(sel.wrapper).boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.y).toBeGreaterThanOrEqual(wrap.y);
  });
});

test('press on a button, release over the video', async ({ page }) => {
  await openUmdPage(page);
  const b = (await page.locator(sel.settings).boundingBox())!;
  await page.mouse.move(b.x + 5, b.y + 5);
  await page.mouse.down();
  await page.mouse.move(200, 100, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.mouse.click(200, 100);
  await expectPlaying(page);
});

for (const width of [240, 300, 640])
  test(`layout at ${width}px`, async ({ page }) => {
    await openUmdPage(page, { body: `<div style="height:300px"></div><div style="width:${width}px">${video()}</div>` });
    await withCore(page, (c) => {
      c.addCaptions({ src: '/examples/captions/captions-en.vtt', srclang: 'en', label: 'English' });
    });
    await page.waitForTimeout(500);
    const wrap = (await page.locator(sel.wrapper).boundingBox())!;
    for (const s of [sel.play, sel.settings, sel.fullscreen, '.op-controls__mute', '.op-controls__progress']) {
      const b = (await page.locator(s).boundingBox())!;
      expect(b, s).toBeTruthy();
      expect(b.x, s).toBeGreaterThanOrEqual(wrap.x - 1);
      expect(b.x + b.width, s).toBeLessThanOrEqual(wrap.x + wrap.width + 1);
    }
    await page.click(sel.settings);
    await page.locator(sel.settingsItems, { hasText: 'Speed' }).click();
    const menu = (await page.locator('.op-menu').boundingBox())!;
    expect(menu.y).toBeGreaterThanOrEqual(wrap.y);
    const y = await page.evaluate(() => scrollY);
    await page.locator(sel.settingsItems).last().click();
    await expect.poll(() => withCore(page, (c) => c.playbackRate)).toBe(2);
    expect(await page.evaluate(() => scrollY)).toBe(y);
    await page.keyboard.press('Home');
    await page.keyboard.press('End');
    const last = (await page.locator(sel.settingsItems).last().boundingBox())!;
    const m2 = (await page.locator('.op-menu').boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(m2.y + m2.height + 1);
  });

test('time display and slider follow', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await expect(page.locator('time.op-controls__current')).toHaveText('00:00');
  await expect(page.locator('.op-controls__duration')).toHaveText(/00:0[56]/);
  await withCore(page, (c) => {
    c.currentTime = 3.2;
  });
  await expect(page.locator('time.op-controls__current')).toHaveText('00:03');
  await expect.poll(() => page.locator('.op-controls__progress--seek').inputValue()).toMatch(/^3\.[12]/);
});

test('keys on the progress bar and volume; mute button follows', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.focus('.op-controls__progress--seek');
  await page.keyboard.press('5');
  await expect.poll(() => time(page)).toBeGreaterThan(2.5);
  await page.keyboard.press('Home');
  await expect.poll(() => time(page)).toBe(0);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => time(page)).toBeCloseTo(5, 1);
  await page.focus('.op-controls__volume');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.op-controls__mute')).toHaveClass(/--muted/);
  await page.keyboard.press('End');
  await expect(page.locator('.op-controls__mute')).not.toHaveClass(/--muted/);
  await expect(page.locator('.op-controls__volume')).toHaveAttribute('aria-valuenow', '100');
});

test('holding ArrowRight, then ArrowLeft, while playing', async ({ page }) => {
  await serveStream(page);
  await openUmdPage(page, {
    bundles: ['hls'],
    body: `<div style="width:640px"><video id="player"><source src="${HLS}" type="application/x-mpegURL"></video></div>`,
  });
  await expect.poll(() => state(page)).toBe('ready');
  await start(page);
  await page.focus(sel.wrapper);
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expectPlaying(page);
  await expectPlayingUi(page);
  await expect.poll(() => state(page)).toBe('playing');
});

test('Tab goes through every control and out of the player', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'Safari tabs only to text fields by default');
  await openUmdPage(page, { body: `<div style="width:640px">${video()}</div><button id="after">after</button>` });
  await ready(page);
  await page.focus(sel.wrapper);
  const seen: string[] = [];
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab');
    const c = await page.evaluate(() => document.activeElement!.id || document.activeElement!.className);
    seen.push(c);
    if (c === 'after') break;
  }
  expect(seen.at(-1)).toBe('after');
  for (const c of ['progress--seek', 'playpause', 'mute', 'settings', 'fullscreen'])
    expect(
      seen.some((s) => s.includes(c)),
      c
    ).toBe(true);
});

test('captions: choose among two, off, and on again', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await withCore(page, (c) => {
    c.addCaptions({ src: '/examples/captions/captions-en.vtt', srclang: 'en', label: 'English' });
    c.addCaptions({ src: '/examples/captions/ad-captions-de.vtt', srclang: 'de', label: 'Deutsch' });
  });
  const modes = () => page.locator('video').evaluate((v: HTMLVideoElement) => [...v.textTracks].map((t) => t.mode));
  await page.click(sel.settings);
  await page.locator(sel.settingsItems, { hasText: 'CC/Subtitles' }).click();
  await page.locator(sel.settingsItems, { hasText: 'Deutsch' }).click();
  expect((await modes())[1]).toBe('showing');
  await page.keyboard.press('Escape');
  await page.click(sel.captions);
  expect(await modes()).not.toContain('showing');
  await page.click(sel.captions);
  expect((await modes())[1]).toBe('showing');
  await start(page);
  await expectPlayingUi(page);
});

test('audio: 404, then a good file', async ({ page }) => {
  // Muted, or Firefox reports an error for an <audio> on a machine without audio output, as in CI.
  await page.route('**/missing.webm', (r) => r.fulfill({ status: 404, body: '' }));
  await openUmdPage(page, {
    body: `<div style="width:640px"><audio id="player" muted preload="none" src="/missing.webm"></audio></div>`,
  });
  await page.click(sel.play);
  await expect.poll(() => state(page)).toBe('error');
  await expect(page.locator(sel.play)).not.toHaveClass(/--pause/);
  await withCore(
    page,
    (c, s) => {
      c.src = s as string;
    },
    CONTENT
  );
  await start(page);
  await expect(page.locator(sel.play)).toHaveClass(/--pause/);
});

test('viewer leaves fullscreen with the browser; size options come back', async ({ page }) => {
  await openUmdPage(page, { config: { width: 480, height: 270 } });
  await ready(page);
  const size = async () => {
    const b = (await page.locator(sel.wrapper).boundingBox())!;
    return [b.width, b.height];
  };
  expect(await size()).toEqual([480, 270]);
  await page.focus(sel.wrapper);
  await page.keyboard.press('f');
  await expect.poll(async () => (await size())[0]).toBeGreaterThan(480);
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(size).toEqual([480, 270]);
});

test('responsive video in a resized container', async ({ page }) => {
  await openUmdPage(page, { body: `<div id="box" style="width:640px">${video()}</div>` });
  await ready(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('#box')!.style.width = '320px';
  });
  await expect.poll(async () => (await page.locator(sel.wrapper).boundingBox())!.width).toBe(320);
  await expect.poll(async () => (await page.locator('video').boundingBox())!.width).toBeLessThanOrEqual(320);
});

test('fullscreen survives a source change', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.click(sel.fullscreen);
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await withCore(
    page,
    (c, s) => {
      c.src = s as string;
      return c.play();
    },
    OTHER_CONTENT
  );
  await expectPlaying(page);
  await expectPlayingUi(page);
  await expect(page.locator(sel.fullscreen)).toHaveAttribute('aria-pressed', 'true');
  const v = (await page.locator('video').boundingBox())!;
  expect(v.width).toBeGreaterThan(640);
});

test.describe('phone', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation');
  test.use(iphone);
  test('rotating the phone with the menu open keeps it inside the player', async ({ page }) => {
    await page.setViewportSize({ width: 750, height: 340 });
    await serveStream(page);
    await openUmdPage(page, { bundles: ['hls'], body: hls().replace('width: 640px', '') });
    await ready(page);
    // Paused, so that the controls stay.
    await page.tap(sel.settings);
    await page.tap(sel.settingsItems);
    // The player gets smaller, and the menu with it.
    await page.setViewportSize({ width: 390, height: 664 });
    await expect.poll(async () => (await page.locator(sel.wrapper).boundingBox())!.width).toBe(390);
    await page.waitForTimeout(300);
    const menu = (await page.locator('.op-menu').boundingBox())!;
    const wrap = (await page.locator(sel.wrapper).boundingBox())!;
    expect(menu.y).toBeGreaterThanOrEqual(wrap.y);
    await page.locator(sel.settingsItems, { hasText: '0.5x' }).tap();
    await expect.poll(() => withCore(page, (c) => c.playbackRate)).toBe(0.5);
    await page.touchscreen.tap(wrap.x + 40, wrap.y + 60);
    await expect(page.locator('.op-menu')).toBeHidden();
  });
});
