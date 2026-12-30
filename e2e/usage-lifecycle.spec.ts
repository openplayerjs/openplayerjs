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
  video,
  withCore,
  type TestWindow,
} from './helpers/umd';

/** Real pages: creating and destroying players the way pages do. No test may cause an error in the page. */

const ready = (page: Page) => expect.poll(() => state(page)).toBe('ready');
const start = async (page: Page) => {
  await page.click(sel.play);
  await expectPlaying(page);
};

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('initial UI is paused, without a loader', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await expectPausedUi(page);
});

test('two players: each has its own keys, volume and fullscreen', async ({ page }) => {
  await openUmdPage(page, {
    body: `<div style="width:400px">${video('', CONTENT, 'a')}</div><div style="width:400px">${video('', CONTENT, 'b')}</div>`,
    targets: ['a', 'b'],
  });
  const at = (i: number) => page.locator(sel.wrapper).nth(i);
  await at(0).focus();
  await page.keyboard.press('k');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expectPlaying(page, '#a');
  const read = (id: string) =>
    page.locator(id).evaluate((m: HTMLVideoElement) => [m.paused, Math.round(m.volume * 10) / 10]);
  expect(await read('#a')).toEqual([false, 0.8]);
  expect(await read('#b')).toEqual([true, 1]);
  await at(1).locator(sel.fullscreen).click();
  await expect(at(1).locator(sel.fullscreen)).toHaveAttribute('aria-pressed', 'true');
  await expect(at(0).locator(sel.fullscreen)).toHaveAttribute('aria-pressed', 'false');
  await at(1).locator(sel.fullscreen).click();
  await expect(at(1).locator(sel.fullscreen)).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => document.body.className)).not.toContain('op-fullscreen__on');
});

test('destroy during playback, then create again on the same element', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await withCore(page, (c) => c.destroy());
  await expect(page.locator(sel.wrapper)).toHaveCount(0);
  await expect(page.locator('#player')).toHaveCount(1);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.core = new w.OpenPlayerJS('player').init();
  });
  await expect(page.locator(sel.wrapper)).toHaveCount(1);
  // The video was left playing, and goes on.
  await expect.poll(() => withCore(page, (c) => c.state.current)).toBe('playing');
  await expectPlaying(page);
  await expectPlayingUi(page);
  await page.click(sel.play);
  await expectPausedUi(page);
  await page.click(sel.play);
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('created while the video is playing already', async ({ page }) => {
  await openUmdPage(page, { targets: [] });
  await page.evaluate(async () => {
    const v = document.querySelector('video')!;
    v.muted = true;
    await v.play();
    await new Promise((r) => setTimeout(r, 1000));
    const w = window as unknown as TestWindow;
    w.core = new w.OpenPlayerJS('player').init();
  });
  await expectPlaying(page);
  await expectPlayingUi(page);
});

test('in a hidden tab panel, shown later', async ({ page }) => {
  await openUmdPage(page, { body: `<div id="panel" style="width:640px;display:none">${video()}</div>` });
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('#panel')!.style.display = 'block';
  });
  await ready(page);
  await page.click(sel.play);
  await expectPlaying(page);
  const box = (await page.locator('.op-media').boundingBox())!;
  expect(box.height).toBeGreaterThan(100);
});

for (const when of ['loading', 'fullscreen', 'menu open', 'seeking'] as const)
  test(`destroy: ${when}`, async ({ page }) => {
    await openUmdPage(page);
    if (when !== 'loading') await ready(page);
    if (when === 'fullscreen') {
      await page.click(sel.fullscreen);
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    }
    if (when === 'menu open') await page.click(sel.settings);
    if (when === 'seeking')
      await withCore(page, (c) => {
        c.currentTime = 4;
      });
    await withCore(page, (c) => c.destroy());
    await expect(page.locator(sel.wrapper)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    expect(await page.evaluate(() => document.body.className)).toBe('');
    await expect(page.locator('#player')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.mouse.click(300, 300);
    await page.evaluate(() => {
      const w = window as unknown as TestWindow;
      w.core = new w.OpenPlayerJS('player').init();
    });
    await ready(page);
    await start(page);
    await expectPlayingUi(page);
  });

test('inside a modal dialog and a form', async ({ page }) => {
  await openUmdPage(page, {
    body: `<form id="f" onsubmit="window.sent=true;return false"><dialog id="d"><div style="width:500px">${video()}</div></dialog></form>`,
  });
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('#d')!.showModal());
  await ready(page);
  await start(page);
  await expectPlayingUi(page);
  await page.click(sel.settings);
  await page.click(sel.settingsItems);
  await page.focus(sel.wrapper);
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => (window as unknown as { sent?: boolean }).sent)).toBeUndefined();
});

test('ten create/destroy cycles leave nothing behind', async ({ page }) => {
  await openUmdPage(page);
  await ready(page);
  const count = () => page.evaluate(() => document.querySelectorAll('*').length);
  await withCore(page, (c) => c.destroy());
  const before = await count();
  await page.evaluate(async () => {
    const w = window as unknown as TestWindow;
    for (let i = 0; i < 10; i++) {
      w.core = new w.OpenPlayerJS('player').init();
      await new Promise((r) => setTimeout(r, 60));
      w.core.destroy();
    }
  });
  expect(await count()).toBe(before);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.core = new w.OpenPlayerJS('player').init();
  });
  await ready(page);
  await start(page);
  await expectPlayingUi(page);
});

test('UI created over a core that plays already (ESM)', async ({ page }) => {
  await page.route('**/esm.html', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><link rel="stylesheet" href="/packages/player/dist/openplayer.css"><div style="width:640px">${video('muted')}</div>
    <script type="importmap">{"imports":{"@openplayerjs/core":"/packages/core/dist/index.js","@openplayerjs/player":"/packages/player/dist/index.js"}}</script>
    <script type="module">import { Core } from '@openplayerjs/core'; import { createUI, buildControls } from '@openplayerjs/player';
      const m = document.querySelector('video'); const core = window.core = new Core(m); await core.play(); await new Promise((r) => setTimeout(r, 500));
      createUI(core, m, buildControls()); window.done = true;</script>`,
    })
  );
  await page.goto('/esm.html');
  await page.waitForFunction(() => 'done' in window);
  await expectPlayingUi(page);
  await page.click(sel.play);
  await expectPausedUi(page);
});
