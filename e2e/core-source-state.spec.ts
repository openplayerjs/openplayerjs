// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';

/** What only a real media element shows: whether it plays on, and the order of its events. */

const RATE = 8000;
const SECONDS = 20;

/** Silence as 8-bit mono WAV, which every browser plays. */
function makeWav(): Buffer {
  const size = RATE * SECONDS;
  const wav = Buffer.alloc(44 + size, 0x80);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  return wav;
}

type TestCore = {
  src: string;
  currentTime: number;
  state: { current: string };
  play(): Promise<void>;
  pause(): void;
  determineAutoplaySupport(): Promise<{ autoplay: boolean; muted: boolean }>;
};
type TestWindow = {
  core: TestCore;
  media: HTMLVideoElement;
  setup(options: { sources: string[]; preload?: string; iframe?: boolean }): Promise<void>;
  playResult(): Promise<string>;
};

const state = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).core.state.current);

const setup = (page: Page, options: Parameters<TestWindow['setup']>[0]) =>
  page.evaluate((o) => (window as unknown as TestWindow).setup(o), options);

async function isAdvancing(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const { media } = window as unknown as TestWindow;
    const from = media.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return media.currentTime > from;
  });
}

async function playNative(page: Page, preload?: string): Promise<void> {
  await setup(page, { sources: ['/a.wav'], preload, iframe: true });
  await page.evaluate(() => (window as unknown as TestWindow).core.play());
  await expect.poll(() => state(page)).toBe('playing');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as TestWindow).media.currentTime))
    .toBeGreaterThan(0.2);
}

test.describe('Core source and state', () => {
  test.beforeEach(async ({ page }) => {
    const wav = makeWav();
    await page.route('**/*.wav', (route) => {
      const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? '');
      const headers: Record<string, string> = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes' };
      if (!range) return route.fulfill({ headers, body: wav });
      const from = Number(range[1]);
      const to = range[2] ? Number(range[2]) : wav.length - 1;
      headers['content-range'] = `bytes ${from}-${to}/${wav.length}`;
      return route.fulfill({ status: 206, headers, body: wav.subarray(from, to + 1) });
    });
    await page.route('**/missing*.mp4', (route) => route.fulfill({ status: 404, body: '' }));
    await page.route('**/core-source-state.html', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><div id="box"></div><script type="module">
          import { Core } from '/packages/core/dist/index.js';
          window.setup = async ({ sources, preload, iframe }) => {
            const media = document.createElement('video');
            media.muted = true;
            if (preload) media.preload = preload;
            for (const src of sources) media.append(Object.assign(document.createElement('source'), { src }));
            document.querySelector('#box').append(media);
            // Plays elsewhere, like an iframe engine: the native element is not its business.
            const other = {
              name: 'other', version: '0', capabilities: ['media-engine'], priority: 100,
              canPlay: ({ src }) => src.startsWith('other:'),
              attach: ({ events }) => events.emit('loadedmetadata'),
              detach() {},
            };
            window.media = media;
            window.core = new Core(media, { plugins: iframe ? [other] : [] });
            await Promise.resolve();
          };
          window.playResult = () => Promise.race([
            window.core.play().then(() => 'resolved', () => 'rejected'),
            new Promise((resolve) => setTimeout(resolve, 3000, 'pending')),
          ]);
          window.loaded = true;
        </script>`,
      })
    );
    await page.goto('/core-source-state.html');
    await page.waitForFunction(() => 'loaded' in window);
  });

  for (const next of ['other:video', '/manifest.mpd']) {
    test(`the native source stops when the player moves on to ${next}`, async ({ page }) => {
      await playNative(page);
      await page.evaluate((src) => ((window as unknown as TestWindow).core.src = src), next);
      await expect.poll(() => state(page)).toBe(next === 'other:video' ? 'ready' : 'error');
      expect(await isAdvancing(page)).toBe(false);
      expect(await state(page)).toBe(next === 'other:video' ? 'ready' : 'error');
    });
  }

  test('the same src loads again with preload="none"', async ({ page }) => {
    await playNative(page, 'none');
    await page.evaluate(() => {
      const { core } = window as unknown as TestWindow;
      core.src = '/a.wav';
    });
    expect(await page.evaluate(() => (window as unknown as TestWindow).playResult())).toBe('resolved');
    await expect.poll(() => state(page)).toBe('playing');
    expect(await isAdvancing(page)).toBe(true);
  });

  test('a source that fails under a pending play() leaves the player in the error state', async ({ page }) => {
    await setup(page, { sources: ['/missing.mp4'] });
    expect(await page.evaluate(() => (window as unknown as TestWindow).playResult())).toBe('rejected');
    await page.waitForTimeout(300); // the late `pause` of Chromium
    expect(await state(page)).toBe('error');
    expect(await page.evaluate(() => (window as unknown as TestWindow).playResult())).toBe('rejected');
  });

  test('play() survives several failing sources', async ({ page }) => {
    await setup(page, { sources: ['/missing-1.mp4', '/missing-2.mp4', '/missing-3.mp4', '/a.wav'] });
    expect(await page.evaluate(() => (window as unknown as TestWindow).playResult())).toBe('resolved');
    await expect.poll(() => state(page)).toBe('playing');
    expect(await isAdvancing(page)).toBe(true);
  });

  test('seeking keeps the player playing, or paused', async ({ page }) => {
    await playNative(page);
    const seek = (to: number) =>
      page.evaluate(async (time) => {
        const { core, media } = window as unknown as TestWindow;
        const seeked = new Promise((resolve) => media.addEventListener('seeked', resolve, { once: true }));
        core.currentTime = time;
        await seeked;
      }, to);

    await seek(5);
    await expect.poll(() => state(page)).toBe('playing');
    await page.evaluate(() => (window as unknown as TestWindow).core.pause());
    await expect.poll(() => state(page)).toBe('paused');
    await seek(2);
    await page.waitForTimeout(200);
    expect(await state(page)).toBe('paused');
  });

  test('autoplay support is found without a native source', async ({ page }) => {
    await setup(page, { sources: [], iframe: true });
    const support = await page.evaluate(async () => {
      const { core } = window as unknown as TestWindow;
      core.src = 'other:video';
      return Promise.race([
        core.determineAutoplaySupport(),
        new Promise((resolve) => setTimeout(resolve, 5000, 'pending')),
      ]);
    });
    expect(support).toEqual({ autoplay: true, muted: expect.any(Boolean) });
  });
});
