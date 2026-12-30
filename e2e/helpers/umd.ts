// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, type Page } from '@playwright/test';

export const CONTENT = '/e2e/fixtures/ads/content.webm';
export const OTHER_CONTENT = '/e2e/fixtures/ads/ad-long.webm';
export const STREAM = '/e2e/fixtures/interstitials/live-less.m3u8';

/** The parts of the player these tests use from the page. */
export type TestCore = {
  src: string;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  state: { current: string };
  play(): Promise<void>;
  pause(): void;
  destroy(): void;
  addCaptions(args: { src: string; srclang?: string; label?: string }): HTMLTrackElement;
  on(event: string, cb: (payload?: unknown) => void): () => void;
};
export type TestWindow = {
  OpenPlayerJS: new (target: string, config?: unknown) => { init(): TestCore };
  core: TestCore;
  cores: TestCore[];
};

type Options = {
  /** What the page holds. */
  body?: string;
  config?: Record<string, unknown>;
  /** Ids of the media elements to turn into players. */
  targets?: string[];
  bundles?: ('hls' | 'ads' | 'youtube')[];
  head?: string;
};

export const video = (attributes = '', src = CONTENT, id = 'player') =>
  `<video id="${id}" playsinline ${attributes}><source src="${src}" type="video/webm"></video>`;

/** JSON for an inline `<script>`, which a `</script>` in a value would end. */
const inlineJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003C');

/** Errors of the page, for tests to expect none. */
export function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** A page as sites on a CDN have it: UMD bundles in `<script>` tags, and `new OpenPlayerJS(id).init()`. */
export async function openUmdPage(page: Page, options: Options = {}): Promise<void> {
  const { body = `<div style="width: 640px">${video()}</div>`, config = {}, targets = ['player'] } = options;
  const scripts = (options.bundles ?? []).map(
    (name) => `<script src="/packages/${name}/dist/openplayer-${name}.js"></script>`
  );
  await page.route('**/umd-page.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1"><title>UMD page</title>
        <link rel="stylesheet" href="/packages/player/dist/openplayer.css"><style>body { margin: 0; }</style>
        ${options.head ?? ''}</head><body>${body}
        <script src="/packages/player/dist/openplayer.js"></script>${scripts.join('')}
        <script>
          window.cores = ${inlineJson(targets)}.map((id) => new OpenPlayerJS(id, ${inlineJson(config)}).init());
          window.core = window.cores[0];
        </script></body></html>`,
    })
  );
  await page.goto('/umd-page.html');
  await page.waitForFunction(() => 'core' in window);
}

/** Runs `fn` with the player of the page. */
export const withCore = <T, A = undefined>(
  page: Page,
  fn: (core: TestCore, arg: A) => T,
  arg?: A
): Promise<Awaited<T>> =>
  page.evaluate(
    ([source, value]) => new Function(`return (${source})`)()((window as unknown as TestWindow).core, value),
    [fn.toString(), arg] as const
  ) as Promise<Awaited<T>>;

export const time = (page: Page, selector = 'video, audio') =>
  page
    .locator(selector)
    .first()
    .evaluate((m: HTMLMediaElement) => m.currentTime);

export async function expectPlaying(page: Page, selector = 'video, audio'): Promise<void> {
  await expect
    .poll(
      () =>
        page
          .locator(selector)
          .first()
          .evaluate((m: HTMLMediaElement) => !m.paused && m.readyState > 2),
      { timeout: 15_000 }
    )
    .toBe(true);
  const from = await time(page, selector);
  await expect.poll(() => time(page, selector), { timeout: 15_000 }).not.toBe(from);
}

const PAUSE_ICON = /op-controls__playpause--pause/;
const HIDDEN_CENTER = /op-player__play--paused/;

/** The whole UI says that the content plays. */
export async function expectPlayingUi(page: Page): Promise<void> {
  await expect(page.locator('.op-controls__playpause')).toHaveClass(PAUSE_ICON);
  await expect(page.locator('.op-player__play')).toHaveClass(HIDDEN_CENTER);
  await expect(page.locator('.op-player__loader')).toBeHidden();
}

/** The whole UI offers to play, with the controls on screen. */
export async function expectPausedUi(page: Page): Promise<void> {
  await expect(page.locator('.op-controls__playpause')).not.toHaveClass(PAUSE_ICON);
  await expect(page.locator('.op-player__play')).not.toHaveClass(HIDDEN_CENTER);
  await expect(page.locator('.op-player__loader')).toBeHidden();
  await expect(page.locator('.op-player')).not.toHaveClass(/op-controls--hidden/);
}

export const state = (page: Page) => withCore(page, (core) => core.state.current);
