// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import {
  adLog,
  ADS,
  eventNames,
  LONG_AD_CLIP,
  openHarness,
  openPlayer,
  serveAds,
  vast,
  waitForAdEvent,
  waitForContent,
  wrapperVast,
} from './helpers/ads';
import { sel } from './helpers/player';

/** ANSI/SCTE 35 §14.2: splice_insert OUT, auto-return, 60.29 s. */
const SPEC_SPLICE_INSERT_B64 = '/DAvAAAAAAAA///wFAVIAACPf+/+c2nALv4AUsz1AAAAAAAKAAhDVUVJAAABNWLbowo=';

const preroll = (tag: string) => ({
  breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/${tag}` } }],
});

type Harness = {
  createPlayer(config: unknown): void;
  scte: { onCue?: (cue: { id: string; scte35Out: string; startTime?: number }) => void };
};

test.describe('Ads — SIMID', () => {
  const CREATIVE = 'https://creative.test/creative.html';

  async function playSimidAd(page: Page) {
    const server = await serveAds(page, {
      pre: vast({ id: 'ad', media: LONG_AD_CLIP, simid: CREATIVE, clickThrough: true }),
    });
    const received: string[] = [];
    page.on('console', (message) => {
      if (message.text().startsWith('simid:')) received.push(message.text().slice('simid:'.length));
    });
    await openPlayer(page, preroll('pre'));
    await page.click(sel.play);
    await expect.poll(() => received, { timeout: 15_000 }).toContain('SIMID:Player:startCreative');
    const creative = page.frame({ url: CREATIVE });
    if (!creative) throw new Error('creative frame missing');
    const ask = (type: string, args: Record<string, unknown> = {}) =>
      creative.evaluate(
        ([t, a]) => (window as unknown as { simid: { post(t: string, a: unknown): void } }).simid.post(t as string, a),
        [type, args] as const
      );
    return { server, received, ask };
  }

  test('a creative can pause, resume and click through the ad', async ({ page }) => {
    const { server, ask } = await playSimidAd(page);

    // Wait for the ad to be under way: pausing before its first frame would make the next play its start.
    await expect.poll(() => server.tracked).toContain('ad/start');
    await ask('SIMID:Creative:requestPause');
    await waitForAdEvent(page, 'ads:pause');
    await ask('SIMID:Creative:requestPlay');
    await waitForAdEvent(page, 'ads:resume');
    const popup = page.waitForEvent('popup');
    await ask('SIMID:Creative:clickThru', { playerHandles: true, url: 'https://advertiser.test/simid' });

    expect((await popup).url()).toBe('https://advertiser.test/simid');
    await expect.poll(() => server.tracked).toContain('ad/click');
  });

  test('a creative can change the ad volume, and is refused navigation', async ({ page }) => {
    const { server, ask } = await playSimidAd(page);
    await expect.poll(() => server.tracked).toContain('ad/start');
    const replyTo = (id: number) =>
      page
        .frame({ url: CREATIVE })!
        .evaluate(
          (messageId) =>
            (
              window as unknown as { received: { type: string; args: { messageId: number; value?: unknown } }[] }
            ).received.find((m) => ['resolve', 'reject'].includes(m.type) && m.args.messageId === messageId),
          id
        );

    const volume = await ask('SIMID:Creative:requestChangeVolume', { volume: 0.4, muted: false });
    await expect.poll(() => replyTo(volume).then((m) => m?.type)).toBe('resolve');
    expect(
      await page.evaluate(() => document.querySelector<HTMLVideoElement>('video.op-ads__media')!.volume)
    ).toBeCloseTo(0.4);

    const navigation = await ask('SIMID:Creative:requestNavigation', { uri: 'https://advertiser.test/landing' });
    await expect.poll(() => replyTo(navigation).then((m) => m?.type)).toBe('reject');
  });

  test('a fatal error from the creative ends the ad and the content resumes', async ({ page }) => {
    const { ask } = await playSimidAd(page);

    await ask('SIMID:Creative:fatalError', { errorCode: 1101, errorMessage: 'broken' });

    await waitForAdEvent(page, 'ads:break:end');
    await expect(page.locator('.op-ads__simid iframe')).toHaveCount(0);
    await waitForContent(page, 0.5);
  });

  test('the creative hears that the ad ended and is then removed', async ({ page }) => {
    const { received } = await playSimidAd(page);

    await waitForAdEvent(page, 'ads:break:end');

    expect(received).toContain('SIMID:Player:adStopped');
    await expect(page.locator('.op-ads__simid iframe')).toHaveCount(0);
  });

  test('a skip request from another frame is ignored', async ({ page }) => {
    const { server } = await playSimidAd(page);

    await page.evaluate(() => {
      const other = document.createElement('iframe');
      other.srcdoc = `<script>parent.postMessage({ type: 'SIMID:Creative:requestSkip', messageId: 1, args: {} }, '*')</script>`;
      document.body.appendChild(other);
    });
    await waitForAdEvent(page, 'ads:break:end');

    expect(server.tracked).toContain('ad/complete');
    expect(await eventNames(page)).not.toContain('ads:skip');
  });
});

test.describe('Ads — server-side and hybrid delivery', () => {
  test('SSAI reports the break marked by SCTE-35 cues in the stream', async ({ page }) => {
    await openPlayer(page, { adDelivery: 'ssai' });
    await page.evaluate(() => {
      const track = document.querySelector('video')!.addTextTrack('metadata');
      const cue = (start: number, end: number, marker: string) => {
        const c = new VTTCue(start, end, '');
        c.id = 'break-1';
        Object.assign(c, { [marker]: 'present' });
        track.addCue(c);
      };
      cue(1, 2, 'scte35Out');
      cue(3, 4, 'scte35In');
    });

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');

    const breaks = (await adLog(page)).filter((e) => e.name.startsWith('ads:break'));
    expect(breaks.map((e) => e.data)).toEqual([
      { id: 'break-1', kind: 'ssai', at: 1 },
      { id: 'break-1', kind: 'ssai', at: 1 },
    ]);
  });

  test('SSAI reads a real SCTE-35 splice_insert from an EXT-X-DATERANGE cue, as hls.js adds it', async ({ page }) => {
    await openPlayer(page, { adDelivery: 'ssai' });
    await page.evaluate((b64) => {
      const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
      const track = document.querySelector('video')!.addTextTrack('metadata');
      const out = new VTTCue(1, 3, '');
      out.id = 'dr-1';
      Object.assign(out, { value: { key: 'SCTE35-OUT', data } });
      track.addCue(out);
    }, SPEC_SPLICE_INSERT_B64);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:allAdsCompleted');

    // The 60.29 s break auto-ends at 100%; the harness does not log ads:impression.
    expect((await adLog(page)).map((e) => e.name)).toEqual([
      'ads:break:start',
      'ads:ad:start',
      'ads:quartile',
      'ads:quartile',
      'ads:quartile',
      'ads:quartile',
      'ads:ad:end',
      'ads:break:end',
      'ads:allAdsCompleted',
    ]);
  });

  test('hybrid delivery plays a VAST ad when the stream cues one', async ({ page }) => {
    const server = await serveAds(page, { cue: vast({ id: 'cued' }) });
    await openHarness(page);
    await page.evaluate((url) => {
      const w = window as unknown as Harness;
      w.scte = {};
      w.createPlayer({ adDelivery: 'hybrid', hybrid: { scteSource: w.scte, resolveScteUrl: () => url } });
    }, `${ADS}/cue`);

    await page.click(sel.play);
    await waitForContent(page, 1);
    await page.evaluate(() => (window as unknown as Harness).scte.onCue?.({ id: 'c1', scte35Out: 'present' }));
    await waitForAdEvent(page, 'ads:allAdsCompleted');

    expect(server.tracked).toContain('cued/complete');
  });

  test('a cue at 0 waits for the viewer to play, and the content goes on after its ad', async ({ page }) => {
    const server = await serveAds(page, { cue: vast({ id: 'cued' }) });
    await openHarness(page);
    await page.evaluate((url) => {
      const w = window as unknown as Harness;
      w.scte = {};
      w.createPlayer({ adDelivery: 'hybrid', hybrid: { scteSource: w.scte, resolveScteUrl: () => url } });
      w.scte.onCue?.({ id: 'c1', scte35Out: 'present', startTime: 0 });
    }, `${ADS}/cue`);

    await page.waitForTimeout(1_000);
    expect(server.requested).toEqual([]);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:allAdsCompleted');
    expect(server.requested).toEqual([`${ADS}/cue`]);
    await waitForContent(page, 1);
  });
});

test.describe('Ads — tag hooks', () => {
  test('targeting, userId, adTagResolver and requestInterceptor shape the request', async ({ page }) => {
    const server = await serveAds(page, { tag: vast({ id: 'ad' }) });
    await openHarness(page);
    await page.evaluate((src) => {
      (window as unknown as Harness).createPlayer({
        breaks: [{ at: 'preroll', source: { type: 'VAST', src } }],
        targeting: { section: 'sports' },
        userId: () => 'u1',
        adTagResolver: async ({ url }: { url: string }) => `${url}&bid=2`,
        requestInterceptor: (req: { url: string }) => ({ ...req, url: `${req.url}&consent=1` }),
      });
    }, `${ADS}/tag?sec={section}`);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');

    expect(server.requested).toEqual([`${ADS}/tag?sec=sports&ppid=u1&bid=2&consent=1`]);
  });

  test('the headers of requestInterceptor go to the tag, and not to the wrappers after it', async ({ page }) => {
    const server = await serveAds(page, {
      tag: wrapperVast(`${ADS}/second`),
      second: wrapperVast(`${ADS}/third`),
      third: vast({ id: 'ad' }),
    });
    const sent: Record<string, (string | undefined)[]> = {};
    page.on('request', (request) => {
      if (request.method() === 'OPTIONS' || !request.url().startsWith(ADS)) return;
      const headers = request.headers();
      sent[new URL(request.url()).pathname] = [headers.authorization, headers['x-ad-key']];
    });
    await openHarness(page);
    await page.evaluate((src) => {
      (window as unknown as Harness).createPlayer({
        breaks: [{ at: 'preroll', source: { type: 'VAST', src } }],
        requestInterceptor: (req: { headers: Record<string, string> }) => ({
          ...req,
          headers: { ...req.headers, Authorization: 'Bearer token', 'X-Ad-Key': 'key' },
        }),
      });
    }, `${ADS}/tag`);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');

    expect(sent).toEqual({
      '/tag': ['Bearer token', 'key'],
      '/second': [undefined, undefined],
      '/third': [undefined, undefined],
    });
    expect(server.tracked).toContain('ad/complete');
  });
});

test.describe('Ads — blocked ad requests', () => {
  test('"skip" goes straight to content without an error', async ({ page }) => {
    await serveAds(page, { pre: 'blocked' });
    await openPlayer(page, { ...preroll('pre'), adBlockerFallback: { mode: 'skip' } });

    await page.click(sel.play);
    await waitForContent(page, 1);

    expect(await eventNames(page)).not.toContain('ads:error');
  });

  test('"custom" plays the house ad instead', async ({ page }) => {
    const server = await serveAds(page, { pre: 'blocked', house: vast({ id: 'house' }) });
    const house = { at: 'preroll', source: { type: 'VAST', src: `${ADS}/house` } };
    await openPlayer(page, { ...preroll('pre'), adBlockerFallback: { mode: 'custom', breaks: [house] } });

    await page.click(sel.play);

    await expect.poll(() => server.tracked, { timeout: 15_000 }).toContain('house/complete');
    await waitForContent(page, 1);
  });

  test('"ssai" switches over and content plays', async ({ page }) => {
    await serveAds(page, { pre: 'blocked' });
    await openPlayer(page, { ...preroll('pre'), adBlockerFallback: { mode: 'ssai' } });

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:adblocker:ssai_fallback');
    await waitForContent(page, 1);
  });

  test('a blocked VMAP that falls back to "ssai" still plays the content the viewer asked for', async ({ page }) => {
    await serveAds(page, { vmap: 'blocked' });
    // Blocked only after the viewer has pressed play, which is then waiting for the schedule.
    let block = () => {};
    const held = new Promise<void>((resolve) => (block = resolve));
    await page.context().route(`${ADS}/vmap`, async (route) => {
      await held;
      await route.fallback();
    });
    await openPlayer(page, { sources: [{ type: 'VMAP', src: `${ADS}/vmap` }], adBlockerFallback: { mode: 'ssai' } });

    await page.click(sel.play);
    await page.waitForTimeout(500);
    block();

    await waitForAdEvent(page, 'ads:adblocker:ssai_fallback');
    await waitForContent(page, 1);
  });

  test('a waterfall tries its backup before falling back', async ({ page }) => {
    const server = await serveAds(page, {
      first: 'blocked',
      backup: vast({ id: 'backup' }),
      house: vast({ id: 'house' }),
    });
    const sources = ['first', 'backup'].map((tag) => ({ type: 'VAST', src: `${ADS}/${tag}` }));
    const house = { at: 'preroll', source: { type: 'VAST', src: `${ADS}/house` } };
    await openPlayer(page, {
      adSourcesMode: 'waterfall',
      adBlockerFallback: { mode: 'custom', breaks: [house] },
      breaks: [{ at: 'preroll', sources }],
    });

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');

    expect(server.tracked).toContain('backup/complete');
    expect(server.requested.some((url) => url.endsWith('/house'))).toBe(false);
  });
});
