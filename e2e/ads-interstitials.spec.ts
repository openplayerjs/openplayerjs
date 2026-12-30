// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { vast } from './helpers/ads';
import { clickPlay, currentTime, loadExample, sel } from './helpers/player';

/**
 * HLS Interstitials played by the real hls.js (`enableInterstitialPlayback: true`) and reported by the
 * ads plugin. `e2e/fixtures/interstitials/primary.m3u8` holds 12 s of content with two interstitials:
 * `break-uri` at 4 s (`X-ASSET-URI`, one 4 s ad, `X-RESTRICT="SKIP,JUMP"`) and `break-list` at 8 s
 * (`X-ASSET-LIST` with two 4 s ads).
 */

type LogEntry = { name: string; data: Record<string, unknown> };

// No `.html`: the test server redirects it and drops the query.
const PLAYER = '/e2e/fixtures/interstitials/player';
const CSAI_POSTROLL = JSON.stringify({
  breaks: [{ id: 'post', at: 'postroll', source: { type: 'VAST', src: 'https://ads.test/post.xml' } }],
});

const names = (entries: LogEntry[]) =>
  entries
    .filter((e) => /break|error|Completed|ended/.test(e.name))
    .map((e) => [e.name, e.data?.id].filter(Boolean).join(' '));

const clock = (page: Page) =>
  page.evaluate(() => (window as unknown as { clock: { rewind: number; durations: number[] } }).clock);

/**
 * Serves the content with this interstitial in place of its own two. Call it before the page first loads:
 * WebKit takes a playlist it already has from its cache, without asking the route.
 */
const onlyInterstitial = (page: Page, attributes: string) =>
  page.route('**/primary.m3u8*', async (r) => {
    const response = await r.fetch();
    const lines = (await response.text()).split('\n').filter((l) => !l.startsWith('#EXT-X-DATERANGE'));
    const at = lines.findIndex((l) => l.startsWith('#EXT-X-PROGRAM-DATE-TIME')) + 1;
    lines.splice(at, 0, `#EXT-X-DATERANGE:CLASS="com.apple.hls.interstitial",${attributes}`);
    await r.fulfill({ response, body: lines.join('\n') });
  });

/** Plays until the content (not an ad) ends. */
async function playToEnd(page: Page, query = ''): Promise<LogEntry[]> {
  await page.route('https://ads.test/**', (r) =>
    r.fulfill({
      contentType: 'text/xml',
      headers: { 'access-control-allow-origin': '*' },
      body: '<VAST version="3.0"></VAST>',
    })
  );
  await loadExample(page, `${PLAYER}?${query}`);
  await clickPlay(page);
  await expect.poll(async () => (await log(page)).some((e) => e.name === 'ended'), { timeout: 45_000 }).toBe(true);
  return log(page);
}

const log = (page: Page) => page.evaluate(() => (window as unknown as { adLog: LogEntry[] }).adLog);

test.describe('Ads — HLS Interstitials', () => {
  test('both interstitials play as ad breaks with impressions and quartiles', async ({ page }) => {
    await loadExample(page, PLAYER);
    await clickPlay(page);

    await expect
      .poll(async () => (await log(page)).filter((e) => e.name === 'ads:break:end').length, { timeout: 60_000 })
      .toBe(2);

    const entries = await log(page);
    const breaks = entries.filter((e) => e.name === 'ads:break:start').map((e) => e.data);
    expect(breaks.map(({ id, kind }) => ({ id, kind }))).toEqual([
      { id: 'break-uri', kind: 'interstitial' },
      { id: 'break-list', kind: 'interstitial' },
    ]);
    // `at` is the media time, which carries the segments' MPEG-TS start offset.
    expect(breaks[0].at).toBeCloseTo(4, 0);
    expect(breaks[1].at).toBeCloseTo(8, 0);

    const byBreak = (id: string, name: string) =>
      entries.filter((e) => e.name === name && ((e.data.break as { id?: string })?.id ?? e.data.breakId) === id).length;
    expect(byBreak('break-uri', 'ads:ad:start')).toBe(1);
    expect(byBreak('break-uri', 'ads:impression')).toBe(1);
    expect(byBreak('break-list', 'ads:ad:start')).toBe(2);
    expect(byBreak('break-list', 'ads:impression')).toBe(2);
    expect(byBreak('break-list', 'ads:ad:end')).toBe(2);
    expect(
      entries.filter((e) => e.name === 'ads:quartile' && e.data.breakId === 'break-uri').map((e) => e.data.quartile)
    ).toEqual([25, 50, 75, 100]);
    expect(entries.filter((e) => e.name === 'ads:allAdsCompleted')).toHaveLength(2);
    expect(entries.filter((e) => e.name === 'ads:error')).toEqual([]);

    // Content resumes after the last break.
    await expect
      .poll(() => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0), { timeout: 20_000 })
      .toBeGreaterThan(8.5);
  });

  test('the overlay blocks seeking during an interstitial and clears afterwards', async ({ page }) => {
    await loadExample(page, PLAYER);
    await clickPlay(page);
    const overlay = () => page.evaluate(() => (window as unknown as { overlay(): unknown }).overlay());

    await expect.poll(overlay, { timeout: 30_000 }).toEqual({ id: 'ads-interstitial', canSeek: false, label: 'Ad' });
    await expect
      .poll(async () => (await log(page)).filter((e) => e.name === 'ads:break:end').length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    // Between the breaks (or after both) the overlay is gone.
    await expect
      .poll(
        async () => {
          const entries = await log(page);
          const open =
            entries.filter((e) => e.name === 'ads:break:start').length -
            entries.filter((e) => e.name === 'ads:break:end').length;
          return open === 0 ? overlay() : 'in-break';
        },
        { timeout: 60_000 }
      )
      .toBeNull();
  });

  test('the end of an ad is not the end of the content: a CSAI post-roll waits, position and duration hold', async ({
    page,
  }) => {
    const entries = await playToEnd(page, `ads=${encodeURIComponent(CSAI_POSTROLL)}`);
    expect(entries.filter((e) => e.name === 'ended')).toHaveLength(1);
    const order = names(entries);
    expect(order.indexOf('ads:break:start post')).toBeGreaterThan(order.indexOf('ads:break:end break-list'));
    const { rewind, durations } = await clock(page);
    expect(rewind).toBeLessThan(1);
    expect(durations).toEqual([12]);
  });

  test('ads that fail to load are errors, not completed breaks', async ({ page }) => {
    await page.route('**/ad.m3u8*', (r) => r.fulfill({ status: 404 }));
    const order = names(await playToEnd(page));
    expect(order.filter((n) => n.startsWith('ads:break:start'))).toHaveLength(2);
    expect(order).toContain('ads:error');
    expect(order).not.toContain('ads:allAdsCompleted');
  });

  test('an ad the browser cannot decode gives way to the content, which reports no error', async ({
    page,
    browserName,
  }) => {
    await onlyInterstitial(
      page,
      'ID="bad",START-DATE="2026-01-01T00:00:04.000Z",DURATION=4.0,X-ASSET-URI="ad.m3u8",X-RESUME-OFFSET=0'
    );
    await page.route('**/ad-1.m2ts*', async (r) => {
      const response = await r.fetch();
      const body = await response.body();
      // Keep the first packets and every packet header, so that it parses but does not decode.
      for (let i = 188 * 12; i < body.length; i++) if (i % 188 > 20 && i % 3 === 0) body[i] ^= 0xff;
      await r.fulfill({ response, body });
    });
    await page.addInitScript(() => {
      const w = window as unknown as { core?: { on(e: string, cb: () => void): void }; contentErrors: number };
      w.contentErrors = 0;
      document.addEventListener('DOMContentLoaded', () => w.core?.on('error', () => w.contentErrors++));
    });
    const order = names(await playToEnd(page));
    // It was on screen before it broke, so the break still counts as shown.
    // Outside Chromium, whether the damage raises an `error` on the <video> or is played over depends on the
    // platform's decoder: Firefox raises it on Linux, and not on macOS.
    const error = browserName === 'chromium' || order.includes('ads:error') ? ['ads:error'] : [];
    expect(order).toEqual(['ads:break:start bad', ...error, 'ads:break:end bad', 'ads:allAdsCompleted', 'ended']);
    expect(await page.evaluate(() => (window as unknown as { contentErrors: number }).contentErrors)).toBe(0);
  });

  test('changing the volume or speed during an interstitial leaves the content position and duration alone', async ({
    page,
  }) => {
    await loadExample(page, PLAYER);
    await clickPlay(page);
    await expect
      .poll(async () => (await log(page)).some((e) => e.name === 'ads:impression'), { timeout: 30_000 })
      .toBe(true);

    const seen = await page.evaluate(async () => {
      const { core } = window as unknown as {
        core: { currentTime: number; duration: number; volume: number; playbackRate: number };
      };
      const media = document.querySelector('video')!;
      // Well into the ad, whose clock starts over, so that it cannot pass for the content's.
      while (media.currentTime > 3 || media.currentTime < 0.5) await new Promise((done) => setTimeout(done, 50));
      const changed = (type: string) => new Promise((done) => media.addEventListener(type, done, { once: true }));
      const volumeChanged = changed('volumechange');
      core.volume = 0.3;
      await volumeChanged;
      const rateChanged = changed('ratechange');
      core.playbackRate = 1.25;
      await rateChanged;
      return { time: core.currentTime, duration: Math.round(core.duration) };
    });

    expect(seen.duration).toBe(12);
    // The content stopped at the break, 4 s in, plus the segments' MPEG-TS start offset.
    expect(seen.time).toBeGreaterThan(3.5);
  });

  test('a failed X-ASSET-LIST neither replays the previous break nor rewinds the content', async ({ page }) => {
    await page.route('**/assets.json*', (r) => r.fulfill({ status: 404 }));
    const order = names(await playToEnd(page));
    expect(order).toEqual([
      'ads:break:start break-uri',
      'ads:break:end break-uri',
      'ads:allAdsCompleted',
      'ads:error',
      'ended',
    ]);
    expect((await clock(page)).rewind).toBeLessThan(1);
  });

  test('a pre-roll whose X-ASSET-LIST fails while the viewer waits closes its break', async ({ page }) => {
    await onlyInterstitial(page, 'ID="pre",START-DATE="2026-01-01T00:00:00.000Z",CUE="PRE",X-ASSET-LIST="assets.json"');
    await page.route('**/assets.json*', async (r) => {
      await new Promise((done) => setTimeout(done, 3000));
      await r.fulfill({ status: 404 });
    });
    expect(names(await playToEnd(page))).toEqual(['ads:break:start pre', 'ads:error', 'ads:break:end pre', 'ended']);
  });

  test('a seek during an ad moves the content; X-RESTRICT="SKIP" refuses it', async ({ page }) => {
    await loadExample(page, PLAYER);
    await clickPlay(page);
    const during = async (id: string) => {
      await expect
        .poll(async () => (await log(page)).some((e) => e.name === 'ads:impression' && e.data?.break?.id === id), {
          timeout: 20_000,
        })
        .toBe(true);
      return page.evaluate(() => {
        const { core } = window as unknown as { core: { currentTime: number } };
        core.currentTime = 10;
        return core.currentTime;
      });
    };
    expect(await during('break-uri')).toBeLessThan(5);
    expect(await during('break-list')).toBeGreaterThanOrEqual(10);
    await expect.poll(async () => names(await log(page)).at(-1), { timeout: 10_000 }).toBe('ended');
    expect(names(await log(page))).toEqual([
      'ads:break:start break-uri',
      'ads:break:end break-uri',
      'ads:allAdsCompleted',
      'ads:break:start break-list',
      'ads:break:end break-list',
      'ended',
    ]);
  });

  test('a live stream resumes after its ad, and ends only when it is over', async ({ page }) => {
    const t0 = Date.now() / 1000 - 12;
    // A sliding window over the 12 s of content, looped. The ad is due at 16 s; the stream closes at 28 s.
    await page.route('**/primary.m3u8*', async (r) => {
      const edge = Math.min(14, Math.floor((Date.now() / 1000 - t0) / 2));
      const first = Math.max(0, edge - 8);
      const time = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n * 2)).toISOString();
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', `#EXT-X-MEDIA-SEQUENCE:${first}`];
      lines.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${Math.max(0, Math.ceil(first / 6) - (first ? 1 : 0))}`);
      for (let n = first; n < edge; n++) {
        if (n && n % 6 === 0) lines.push('#EXT-X-DISCONTINUITY');
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${time(n)}`);
        if (n === first) {
          lines.push(
            `#EXT-X-DATERANGE:ID="live",CLASS="com.apple.hls.interstitial",START-DATE="${time(8)}",DURATION=4.0,X-ASSET-URI="ad.m3u8"`
          );
        }
        lines.push('#EXTINF:2.000000,', `content-${n % 6}.m2ts`);
      }
      if (edge === 14) lines.push('#EXT-X-ENDLIST');
      await r.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: lines.join('\n') });
    });
    expect(names(await playToEnd(page))).toEqual([
      'ads:break:start live',
      'ads:break:end live',
      'ads:allAdsCompleted',
      'ended',
    ]);
    expect((await clock(page)).rewind).toBeLessThan(1);
  });

  test('a once: false mid-roll does not play again when an interstitial gives the <video> back', async ({ page }) => {
    const source = { type: 'VAST', src: 'https://ads.test/tag.xml' };
    const breaks = [
      { id: 'pre', at: 'preroll', source },
      { id: 'mid', at: 2, once: false, source },
    ];
    const order = names(await playToEnd(page, `ads=${encodeURIComponent(JSON.stringify({ breaks }))}`));
    expect(order.filter((n) => n.startsWith('ads:break:start'))).toEqual([
      'ads:break:start pre',
      'ads:break:start mid',
      'ads:break:start break-uri',
      'ads:break:start break-list',
    ]);
  });

  test('interstitials play with preload="none"', async ({ page }) => {
    const order = names(await playToEnd(page, 'preload=none'));
    expect(await page.locator('#player').evaluate((v: HTMLVideoElement) => v.preload)).toBe('none');
    expect(order.filter((n) => n.startsWith('ads:break:start'))).toEqual([
      'ads:break:start break-uri',
      'ads:break:start break-list',
    ]);
  });

  test('a `seeking` left over from before the load does not stop interstitials with preload="none"', async ({
    page,
  }) => {
    await loadExample(page, `${PLAYER}?preload=none`);
    // WebKit's own HLS player opens the source before hls.js, and sends one in some of the loads.
    await page.locator('#player').dispatchEvent('seeking');
    await clickPlay(page);
    await expect.poll(async () => names(await log(page)), { timeout: 20_000 }).toContain('ads:break:start break-uri');
  });

  test('the content ends once, after a post-roll interstitial', async ({ page }) => {
    await onlyInterstitial(
      page,
      'ID="last",START-DATE="2026-01-01T00:00:12.000Z",CUE="POST",DURATION=4.0,X-ASSET-URI="ad.m3u8"'
    );
    const viewing = ['ads:break:start last', 'ads:break:end last', 'ads:allAdsCompleted', 'ended'];
    expect(names(await playToEnd(page))).toEqual(viewing);

    // Playing again, from near the end to keep this short, shows the content and the post-roll again.
    await page.evaluate(() => {
      const { core } = window as unknown as { core: { currentTime: number; play(): Promise<void> } };
      core.currentTime = 9;
      void core.play();
    });
    await expect.poll(async () => names(await log(page)), { timeout: 20_000 }).toEqual([...viewing, ...viewing]);
  });
});

test('a VAST ad whose HLS creative cannot load ends, and the content plays', async ({ page }) => {
  // No interstitials of its own: only the VAST pre-roll.
  await page.route('**/primary.m3u8*', async (r) => {
    const response = await r.fetch();
    await r.fulfill({ response, body: (await response.text()).replace(/^#EXT-X-DATERANGE.*\n/gm, '') });
  });
  const tracked: string[] = [];
  await page.route('https://track.test/**', (r) => {
    tracked.push(new URL(r.request().url()).pathname.slice(1));
    return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  await page.route('https://ads.test/**', (r) =>
    r.fulfill({
      contentType: 'text/xml',
      headers: { 'access-control-allow-origin': '*' },
      body: vast({
        id: 'hls',
        mediaFiles:
          '<MediaFile delivery="streaming" type="application/x-mpegURL" width="160" height="90"><![CDATA[https://ads.test/gone.m3u8]]></MediaFile>',
      }),
    })
  );
  await page.route('https://ads.test/gone.m3u8', (r) =>
    r.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' })
  );
  const ads = { breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: 'https://ads.test/pre.xml' } }] };
  await loadExample(page, `${PLAYER}?ads=${encodeURIComponent(JSON.stringify(ads))}`);

  await page.click(sel.play);

  // 405 is the media failing. The load timeout, much later, would report 402.
  await expect.poll(() => tracked, { timeout: 20_000 }).toContain('hls/error/405');
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(1);
  expect(names(await log(page))).toContain('ads:error');
});

test('the interstitials example plays the ads of both breaks', async ({ page }) => {
  await loadExample(page, '/examples/hls-interstitials.html');
  await page.evaluate(() => {
    const w = window as unknown as { core: { on(name: string, cb: (data: unknown) => void): void }; adLog: unknown[] };
    w.adLog = [];
    for (const name of ['ads:impression', 'ads:error']) w.core.on(name, (data) => w.adLog.push({ name, data }));
  });
  await clickPlay(page);

  await expect.poll(async () => (await log(page)).map((e) => e.name), { timeout: 45_000 }).toHaveLength(3);
  expect((await log(page)).map((e) => e.name)).toEqual(['ads:impression', 'ads:impression', 'ads:impression']);
});
