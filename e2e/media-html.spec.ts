// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { sel } from './helpers/player';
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

/**
 * What the HTML Standard says about media elements (https://html.spec.whatwg.org/multipage/media.html), which the
 * player must neither break nor misreport. No test may cause an error in the page.
 */

type EventLogWindow = TestWindow & { onElement: string[]; onPlayer: string[] };

const wrap = (media: string) => `<div style="width: 640px">${media}</div>`;
const ready = (page: Page) => expect.poll(() => state(page)).toBe('ready');
const currentSrc = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc);
const mediaRequests = (page: Page) => {
  const urls: string[] = [];
  page.on('request', (r) => {
    if (/\.webm|\/media\//.test(r.url())) urls.push(new URL(r.url()).pathname);
  });
  return urls;
};

/** Records some events both of the element and of the player, from now on. */
const recordEvents = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as EventLogWindow;
    w.onElement = [];
    w.onPlayer = [];
    for (const name of ['play', 'playing', 'pause', 'seeking', 'seeked', 'ended', 'ratechange', 'volumechange']) {
      document.querySelector('video')!.addEventListener(name, () => w.onElement.push(name));
      w.core.on(name, () => w.onPlayer.push(name));
    }
  });
const recorded = (page: Page) =>
  page.evaluate(() => {
    const { onElement, onPlayer } = window as unknown as EventLogWindow;
    return { onElement, onPlayer };
  });

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.describe('HTML — choosing a source', () => {
  test('a <source> whose media query does not match is passed over', async ({ page }) => {
    const requests = mediaRequests(page);
    await openUmdPage(page, {
      body: wrap(`<video id="player" playsinline>
        <source src="${OTHER_CONTENT}" type="video/webm" media="(max-width: 1px)">
        <source src="${CONTENT}" type="video/webm" media="(min-width: 2px)">
      </video>`),
    });
    await page.click(sel.play);
    await expectPlaying(page);

    expect(await currentSrc(page)).toContain(CONTENT);
    expect(requests).not.toContain(OTHER_CONTENT);
  });

  test('a <source> of a type the browser cannot play is passed over without a request', async ({ page }) => {
    const requests = mediaRequests(page);
    await openUmdPage(page, {
      body: wrap(`<video id="player" playsinline>
        <source src="/media/unknown" type="video/x-unknown">
        <source src="/media/codec" type='video/webm; codecs="no-such-codec"'>
        <source src="${CONTENT}" type="video/webm">
      </video>`),
    });
    await page.click(sel.play);
    await expectPlaying(page);

    expect(await currentSrc(page)).toContain(CONTENT);
    expect(requests.filter((url) => url.startsWith('/media/'))).toEqual([]);
  });

  test('a file without an extension or a type attribute plays', async ({ page }) => {
    await page.route('**/media/42', (route) =>
      route.fulfill({ contentType: 'video/webm', body: readFileSync(`.${CONTENT}`) })
    );
    await openUmdPage(page, { body: wrap('<video id="player" playsinline><source src="/media/42"></video>') });
    await page.click(sel.play);
    await expectPlaying(page);
    await expectPlayingUi(page);
  });

  test('a blob: URL plays', async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    await page.evaluate(async (url) => {
      const blob = await (await fetch(url)).blob();
      const { core } = window as unknown as TestWindow;
      core.src = URL.createObjectURL(blob);
      await core.play();
    }, OTHER_CONTENT);
    await expectPlaying(page);
    await expectPlayingUi(page);
  });

  test('a MediaStream in srcObject plays', async ({ page }) => {
    await openUmdPage(page, {
      targets: [],
      body: wrap('<video id="player" playsinline muted></video>'),
    });
    const outcome = await page.evaluate(async () => {
      const w = window as unknown as TestWindow;
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')!;
      setInterval(() => context.fillRect(0, 0, Math.random() * 100, 100), 40);
      document.querySelector('video')!.srcObject = canvas.captureStream(25);
      w.core = new w.OpenPlayerJS('player').init();
      return Promise.race([
        w.core.play().then(
          () => 'playing',
          (e: Error) => `rejected: ${e?.message}`
        ),
        new Promise((resolve) => setTimeout(() => resolve('pending'), 5000)),
      ]);
    });

    expect(outcome).toBe('playing');
    await expectPlaying(page);
    await expectPlayingUi(page);
  });
});

test.describe('HTML — loading', () => {
  test('preload="none" requests nothing until playback, and has no duration', async ({ page }) => {
    const requests = mediaRequests(page);
    await openUmdPage(page, { body: wrap(video('preload="none"')) });
    await page.waitForTimeout(500);
    expect(requests).toEqual([]);
    expect(await withCore(page, (c) => Number.isNaN(c.duration))).toBe(true);

    await page.click(sel.play);
    await expectPlaying(page);
    expect(requests).toContain(CONTENT);
    expect(await withCore(page, (c) => c.duration)).toBeCloseTo(6, 1);
  });

  test('a media fragment starts and pauses the playback at its times', async ({ page }) => {
    await openUmdPage(page, { body: wrap(video('', `${CONTENT}#t=2,3.5`)) });
    await ready(page);
    await expect.poll(() => time(page)).toBeCloseTo(2, 1);
    await page.click(sel.play);
    await expect.poll(() => time(page), { timeout: 10_000 }).toBeGreaterThan(3.4);
    await expectPausedUi(page);
    expect(await time(page)).toBeLessThan(4);
    expect(await withCore(page, (c) => c.currentTime)).toBeCloseTo(await time(page), 1);
  });

  test('the muted attribute starts the player muted, and unmuting works', async ({ page }) => {
    await openUmdPage(page, { body: wrap(video('muted')) });
    await ready(page);
    expect(await withCore(page, (c) => c.muted)).toBe(true);
    await page.click(sel.play);
    await expectPlaying(page);
    await withCore(page, (c) => {
      c.muted = false;
    });
    expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.muted)).toBe(false);
    await expectPlaying(page);
  });
});

test.describe('HTML — events', () => {
  test('the player reports what the element does, once and in the same order', async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    await recordEvents(page);
    await page.click(sel.play);
    await expectPlaying(page);
    await withCore(page, (c) => c.pause());
    await expectPausedUi(page);
    await withCore(page, (c) => {
      c.playbackRate = 2;
      c.volume = 0.5;
      c.currentTime = 5;
    });
    await expect.poll(async () => (await recorded(page)).onPlayer).toContain('seeked');
    await withCore(page, (c) => c.play());
    await expect.poll(() => state(page)).toBe('ended');

    const { onElement, onPlayer } = await recorded(page);
    expect(onPlayer).toEqual(onElement);
    expect(onPlayer.filter((e) => e === 'ended')).toHaveLength(1);
    expect(onPlayer.at(-1)).toBe('ended');
  });

  test('what the page does to the element directly shows in the player', async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    const media = page.locator('video');
    await media.evaluate((v: HTMLVideoElement) => v.play());
    await expectPlayingUi(page);
    await media.evaluate((v: HTMLVideoElement) => {
      v.volume = 0.4;
      v.muted = true;
      v.playbackRate = 1.5;
      v.pause();
      v.currentTime = 3;
    });
    await expectPausedUi(page);
    await expect.poll(() => withCore(page, (c) => c.currentTime)).toBeCloseTo(3, 1);
    expect(await withCore(page, (c) => [c.volume, c.muted, c.playbackRate])).toEqual([0.4, true, 1.5]);
  });
});

test.describe('HTML — positions and values', () => {
  test('a seek past either end stops at that end', async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    await withCore(page, (c) => {
      c.currentTime = -10;
    });
    await expect.poll(() => withCore(page, (c) => c.currentTime)).toBe(0);
    await withCore(page, (c) => {
      c.currentTime = 1000;
    });
    await expect.poll(() => withCore(page, (c) => c.currentTime === c.duration)).toBe(true);
    await expectPausedUi(page);
    await page.click(sel.play);
    await expect.poll(() => time(page)).toBeLessThan(3);
    await expectPlayingUi(page);
  });

  test('a speed the browser refuses leaves the speed as it is', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox refuses no speed');
    await openUmdPage(page);
    await ready(page);
    await withCore(page, (c) => {
      c.playbackRate = 1.5;
    });
    await withCore(page, (c) => {
      c.playbackRate = 1000;
    });
    await page.click(sel.play);
    // WebKit takes any speed, and is soon at the end.
    await expect.poll(() => time(page)).toBeGreaterThan(0);

    const media = await page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate);
    expect(await withCore(page, (c) => c.playbackRate)).toBe(media);
  });

  test('a position or volume that is not a number is ignored', async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    const values = await page.evaluate(() => {
      const { core } = window as unknown as TestWindow;
      core.currentTime = 2;
      core.volume = 0.5;
      core.currentTime = NaN;
      core.volume = NaN;
      return { time: core.currentTime, volume: core.volume };
    });
    expect(values).toEqual({ time: 2, volume: 0.5 });
  });
});

test.describe('HTML — autoplay and default values', () => {
  /** Creates the player and calls `then` on it in the same task, as a page's script does. */
  const createAnd = (page: Page, then: (core: TestWindow['core']) => void) =>
    page.evaluate((source) => {
      const w = window as unknown as TestWindow;
      w.core = new w.OpenPlayerJS('player').init();
      new Function(`return (${source})`)()(w.core);
    }, then.toString());

  test('a pause() right after the player is created calls autoplay off', async ({ page }) => {
    await openUmdPage(page, { targets: [], body: wrap(video('muted preload="none"')) });
    await page.locator('video').evaluate((v: HTMLVideoElement) => (v.autoplay = true));
    // Before the browser itself has loaded enough to start.
    await createAnd(page, (core) => core.pause());
    await page.waitForTimeout(1000);

    expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    await expectPausedUi(page);
  });

  test('a pause() while the file loads calls autoplay off', async ({ page }) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(`**${OTHER_CONTENT}`, async (route) => {
      await held;
      await route.continue();
    });
    await openUmdPage(page, { targets: [], body: wrap('<video id="player" playsinline muted></video>') });
    // Not in the markup: Firefox holds the page's `load` event back for it.
    await page.locator('video').evaluate((v: HTMLVideoElement, src) => {
      v.autoplay = true;
      v.src = src;
    }, OTHER_CONTENT);
    await createAnd(page, () => undefined);
    await withCore(page, (c) => c.pause());
    answer();
    await ready(page);
    await page.waitForTimeout(500);

    expect(await time(page)).toBe(0);
    await expectPausedUi(page);
  });

  test('defaultPlaybackRate is the speed a file starts at', async ({ page }) => {
    await openUmdPage(page, { targets: [], body: wrap('<video id="player" playsinline preload="none"></video>') });
    await page.locator('video').evaluate((v: HTMLVideoElement, src) => {
      v.defaultPlaybackRate = 1.5;
      v.src = src;
    }, CONTENT);
    await createAnd(page, () => undefined);
    await page.click(sel.play);
    await expectPlaying(page);

    expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.5);
    expect(await withCore(page, (c) => c.playbackRate)).toBe(1.5);
  });

  test('the autoplay attribute is still there for a player created again', async ({ page }) => {
    await openUmdPage(page, { body: wrap(video('muted autoplay')) });
    await expectPlaying(page);
    await page.evaluate(() => {
      const w = window as unknown as TestWindow;
      w.core.destroy();
      document.querySelector('video')!.load();
      w.core = new w.OpenPlayerJS('player').init();
    });
    await expectPlaying(page);
    await expectPlayingUi(page);
  });
});

test.describe('HTML — changing what plays', () => {
  test('a new stream in srcObject takes over from the one playing', async ({ page }) => {
    await openUmdPage(page, { targets: [], body: wrap('<video id="player" playsinline muted></video>') });
    await page.evaluate(async () => {
      const w = window as unknown as TestWindow & { stream(width: number): MediaStream };
      w.stream = (width) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        const context = canvas.getContext('2d')!;
        setInterval(() => context.fillRect(0, 0, Math.random() * 100, 100), 40);
        return canvas.captureStream(25);
      };
      document.querySelector('video')!.srcObject = w.stream(320);
      w.core = new w.OpenPlayerJS('player').init();
      await w.core.play();
      document.querySelector('video')!.srcObject = w.stream(200);
      await w.core.play();
    });

    await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(200);
    await expectPlaying(page);
    await expectPlayingUi(page);
  });

  test('a file set after a stream has its own duration, and is not live', async ({ page }) => {
    await openUmdPage(page, { targets: [], body: wrap('<video id="player" playsinline muted></video>') });
    await page.evaluate(async (src) => {
      const w = window as unknown as TestWindow;
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')!;
      setInterval(() => context.fillRect(0, 0, Math.random() * 100, 100), 40);
      document.querySelector('video')!.srcObject = canvas.captureStream(25);
      w.core = new w.OpenPlayerJS('player').init();
      await w.core.play();
      w.core.src = src;
      await w.core.play();
    }, CONTENT);
    await expectPlaying(page);

    expect(await withCore(page, (c) => c.duration)).toBeCloseTo(6, 1);
    expect(await withCore(page, (c) => (c as unknown as { isLive: boolean }).isLive)).toBe(false);
  });

  test('play() is rejected for a file that cannot be played', async ({ page }) => {
    await openUmdPage(page, { body: wrap(video('preload="none"', '/media/missing.webm')) });
    const outcome = await page.evaluate(() =>
      (window as unknown as TestWindow).core.play().then(
        () => 'resolved',
        () => 'rejected'
      )
    );
    expect(outcome).toBe('rejected');
    expect(await state(page)).toBe('error');
  });
});

test.describe('HTML — the element stays what the page made of it', () => {
  test('a <source> added after the player is used by play()', async ({ page }) => {
    await openUmdPage(page, { body: wrap('<video id="player" playsinline></video>') });
    await page.evaluate((src) => {
      const source = Object.assign(document.createElement('source'), { src, type: 'video/webm' });
      document.querySelector('video')!.append(source);
    }, CONTENT);
    await withCore(page, (c) => c.play());
    await expectPlaying(page);
  });

  test('poster and crossorigin are kept', async ({ page }) => {
    const poster = '/e2e/fixtures/ads/banner.png';
    await openUmdPage(page, { body: wrap(video(`poster="${poster}" crossorigin="anonymous"`)) });
    await ready(page);
    const kept = await page.locator('video').evaluate((v: HTMLVideoElement) => [v.poster, v.crossOrigin]);
    expect(kept).toEqual([expect.stringContaining(poster), 'anonymous']);
  });

  test('speed 0 holds the picture without pausing', async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    await page.click(sel.play);
    await expectPlaying(page);
    await withCore(page, (c) => {
      c.playbackRate = 0;
    });
    await page.waitForTimeout(300);
    const held = await time(page);
    await page.waitForTimeout(500);
    expect(await time(page)).toBe(held);
    await expectPlayingUi(page);

    await withCore(page, (c) => {
      c.playbackRate = 1;
    });
    await expectPlaying(page);
  });

  test('media removed from the page pauses, and the player says so', async ({ page }) => {
    await openUmdPage(page);
    await ready(page);
    await page.click(sel.play);
    await expectPlaying(page);
    const paused = await withCore(
      page,
      (c) =>
        new Promise<boolean>((resolve) => {
          c.on('pause', () => resolve(true));
          document.querySelector('.op-player')!.remove();
          setTimeout(() => resolve(false), 2000);
        })
    );
    expect(paused).toBe(true);
    expect(await state(page)).toBe('paused');
  });

  test('tracks of descriptions, chapters and metadata are not shown as captions', async ({ page }) => {
    const track = (kind: string) =>
      `<track kind="${kind}" srclang="en" label="${kind}" src="data:text/vtt,WEBVTT%0A%0A00:00.000 --> 00:05.000%0A${kind}">`;
    const tracks = ['captions', 'descriptions', 'chapters', 'metadata'].map(track).join('');
    await openUmdPage(page, { body: wrap(video().replace('</video>', `${tracks}</video>`)) });
    await ready(page);
    await page.click(sel.play);
    await expectPlaying(page);
    const modes = await page
      .locator('video')
      .evaluate((v: HTMLVideoElement) => [...v.textTracks].map((t) => `${t.kind} ${t.mode}`));
    expect(modes.slice(1)).toEqual(['descriptions disabled', 'chapters disabled', 'metadata disabled']);
  });
});

test('how the loading goes is told by the player as by the element', async ({ page }) => {
  await openUmdPage(page, { body: wrap('<video id="player" playsinline muted></video>') });
  await page.evaluate((src) => {
    const w = window as unknown as EventLogWindow;
    w.onElement = [];
    w.onPlayer = [];
    for (const name of ['loadeddata', 'canplay', 'canplaythrough', 'progress', 'suspend', 'emptied', 'resize']) {
      document.querySelector('video')!.addEventListener(name, () => w.onElement.push(name));
      w.core.on(name, () => w.onPlayer.push(name));
    }
    w.core.src = src;
  }, CONTENT);
  await page.evaluate(() => (window as unknown as TestWindow).core.play());
  await expect
    .poll(async () => (await recorded(page)).onPlayer)
    .toEqual(expect.arrayContaining(['loadeddata', 'canplay', 'canplaythrough', 'resize']));

  const { onElement, onPlayer } = await recorded(page);
  expect(onPlayer).toEqual(onElement);
});
