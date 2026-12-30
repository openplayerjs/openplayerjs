// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  ADS,
  LONG_AD_CLIP,
  nonLinearVast,
  openHarness,
  serveAds,
  skipAd,
  TRACK,
  vast,
  waitForAdEvent,
  waitForContent,
} from './helpers/ads';
import { sel } from './helpers/player';

const OMID = '/e2e/fixtures/ads/omid';
/** The partner version the build reports: the ads package's own. */
const ADS_VERSION = (JSON.parse(readFileSync('packages/ads/package.json', 'utf8')) as { version: string }).version;
const VERIFICATION = { vendor: 'e2e-vendor', script: 'https://verify.test/omid.js', params: 'a=1' };

type Call = { method: string; args: unknown[]; adSessionId?: string };

/**
 * These tests run IAB's own OMID JS Session Client (unmodified sources, vendored under
 * fixtures/ads/omid) against a stand-in for the OM SDK service. The real client rejects what the
 * spec forbids (wrong argument types, events before the session starts), so a call that reaches
 * the service is one the SDK would accept. The service script itself is licensed to IAB Tech Lab
 * partners and is not available here; see fixtures/ads/omid/README.md.
 */

/**
 * Loads IAB's Session Client and (unless `service` is false) the stand-in service, then creates a player.
 * `autoplay` makes the content muted-autoplay, so the first ad starts without a click.
 */
async function openWithOmid(page: Page, config: Record<string, unknown>, service = true, autoplay = false) {
  await openHarness(page);
  await page.evaluate(
    async ([base, cfg, withService, auto]) => {
      const { installSessionClient } = await import(`${base}/install-session-client.js`);
      const { installStandInService } = await import(`${base}/stand-in-service.js`);
      const modules = await installSessionClient();
      if (withService) installStandInService(modules);
      if (auto) {
        const media = document.querySelector('video') as HTMLVideoElement;
        media.muted = true;
        media.autoplay = true;
      }
      (window as unknown as { createPlayer(c: unknown): void }).createPlayer(cfg);
    },
    [OMID, config, service, autoplay] as const
  );
  await page.waitForSelector('.op-controls', { timeout: 10_000 });
}

/** The service's log, with DOM elements replaced so it can leave the page. */
const omidCalls = (page: Page): Promise<Call[]> =>
  page.evaluate(() =>
    (window as unknown as { omidService: { calls: Call[] } }).omidService.calls.map(
      ({ method, args, adSessionId }) => ({
        method,
        adSessionId,
        args: JSON.parse(JSON.stringify(args, (_, value) => (value instanceof Element ? `<${value.tagName}>` : value))),
      })
    )
  );

const preroll = { breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/pre` } }] };

const methods = (calls: Call[]) => calls.map((call) => call.method);
const after = (calls: Call[], method: string) => methods(calls).slice(methods(calls).indexOf(method));

test.describe("Ads — OMID with IAB's Session Client", () => {
  test('a non-linear ad is measured as a display ad until it is closed', async ({ page }) => {
    const verification = /<AdVerifications>.*<\/AdVerifications>/s.exec(
      vast({ id: 'x', verification: VERIFICATION })
    )![0];
    await serveAds(page, { over: nonLinearVast().replace('</Impression>', `</Impression>${verification}`) });
    await openWithOmid(page, { breaks: [{ at: 0.5, source: { type: 'NONLINEAR', src: `${ADS}/over` } }] });
    await page.click(sel.play);
    await expect.poll(async () => methods(await omidCalls(page)), { timeout: 15_000 }).toContain('impressionOccurred');
    const calls = await omidCalls(page);

    expect(calls.find((c) => c.method === 'setSlotElement')?.args).toEqual(['<DIV>']);
    expect(calls.find((c) => c.method === 'setCreativeType')?.args).toEqual(['htmlDisplay']);
    expect(methods(calls)).not.toContain('setVideoElement');
    expect(after(calls, 'startSession')).toEqual(['startSession', 'loaded', 'impressionOccurred']);

    await page.locator('.op-ads__nonlinear-close').click();
    await expect.poll(async () => methods(await omidCalls(page)).at(-1)).toBe('finishSession');
  });

  test('an ad is reported to the SDK from session start to finish', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP, verification: VERIFICATION }) });
    await openWithOmid(page, preroll);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);
    const calls = await omidCalls(page);

    expect(calls[0]).toMatchObject({
      method: 'setClientInfo',
      args: [expect.any(String), 'OpenPlayerJS', ADS_VERSION],
    });
    expect(calls.find((c) => c.method === 'injectVerificationScriptResources')?.args).toEqual([
      [
        {
          accessMode: 'limited',
          resourceUrl: VERIFICATION.script,
          vendorKey: VERIFICATION.vendor,
          verificationParameters: 'a=1',
        },
      ],
    ]);
    expect(calls.find((c) => c.method === 'setVideoElement')?.args).toEqual(['<VIDEO>']);
    expect(calls.find((c) => c.method === 'setCreativeType')?.args).toEqual(['video']);
    expect(calls.find((c) => c.method === 'setImpressionType')?.args).toEqual(['beginToRender']);
    expect(after(calls, 'startSession')).toEqual([
      'startSession',
      'loaded',
      'impressionOccurred',
      'start',
      'firstQuartile',
      'midpoint',
      'thirdQuartile',
      'complete',
      'finishSession',
    ]);
    // A 5-second clip at full volume.
    const [duration, volume] = calls.find((c) => c.method === 'start')!.args as number[];
    expect(duration).toBeGreaterThan(4);
    expect(duration).toBeLessThan(6);
    expect(volume).toBe(1);
  });

  test('pause, resume and mute are reported while the ad plays', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP, verification: VERIFICATION }) });
    await openWithOmid(page, preroll);

    await page.click(sel.play);
    await expect.poll(async () => methods(await omidCalls(page))).toContain('start');
    await page.click(sel.play);
    await expect.poll(async () => methods(await omidCalls(page))).toContain('pause');
    await page.click(sel.play);
    await expect.poll(async () => methods(await omidCalls(page))).toContain('resume');
    await page.click('.op-controls__mute');
    await expect.poll(async () => methods(await omidCalls(page))).toContain('volumeChange');

    const calls = await omidCalls(page);
    // On a slow machine, the ad gets further before each click.
    const reported = after(calls, 'start').filter((name) => !/Quartile|midpoint/.test(name));
    expect(reported.slice(0, 4)).toEqual(['start', 'pause', 'resume', 'volumeChange']);
    expect(calls.find((c) => c.method === 'volumeChange')?.args).toEqual([0]);
  });

  test('skipping reports a skip and no completion', async ({ page }) => {
    await serveAds(page, {
      pre: vast({ id: 'ad', media: LONG_AD_CLIP, skipOffset: '00:00:01', verification: VERIFICATION }),
    });
    await openWithOmid(page, preroll);

    await page.click(sel.play);
    await skipAd(page);
    await waitForContent(page, 1);
    const calls = await omidCalls(page);

    expect(methods(calls)).toContain('skipped');
    expect(methods(calls)).not.toContain('complete');
    expect(methods(calls).at(-1)).toBe('finishSession');
    expect(calls.find((c) => c.method === 'loaded')?.args).toEqual([
      expect.objectContaining({ isSkippable: true, skipOffset: 1 }),
    ]);
  });

  test('an ad that fails to load is reported as a media error', async ({ page }) => {
    await serveAds(page, {
      pre: vast({ id: 'ad', media: '/e2e/fixtures/ads/missing.webm', verification: VERIFICATION }),
    });
    await openWithOmid(page, preroll);

    await page.click(sel.play);
    await expect.poll(async () => methods(await omidCalls(page)), { timeout: 15_000 }).toContain('sessionError');
    const calls = await omidCalls(page);

    expect(calls.find((c) => c.method === 'sessionError')?.args).toEqual(['media', expect.any(String)]);
  });
  test('without the service script the ad still plays and nothing is sent', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad', verification: VERIFICATION }) });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openWithOmid(page, preroll, false);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);

    expect(server.tracked).toEqual(expect.arrayContaining(['ad/start', 'ad/complete']));
    expect(await page.evaluate(() => 'omidService' in window)).toBe(false);
    expect(errors).toEqual([]);
  });

  const EXECUTABLE = `<ExecutableResource apiFramework="omid" type="application/x-sh">https://verify.test/run</ExecutableResource>`;
  for (const [what, service, change] of [
    ['the service does not answer', false, (xml: string) => xml],
    ['its framework is not OMID', true, (xml: string) => xml.replace('apiFramework="omid"', 'apiFramework="own"')],
    [
      'it is no script',
      true,
      (xml: string) => xml.replace(/<JavaScriptResource.*<\/JavaScriptResource>/s, () => EXECUTABLE),
    ],
  ] as const) {
    test(`a verification is reported as not run (2) when ${what}`, async ({ page }) => {
      const notRun = `<TrackingEvents><Tracking event="verificationNotExecuted">${TRACK}/not-run/[REASON]</Tracking></TrackingEvents>`;
      const pre = change(vast({ id: 'ad', verification: VERIFICATION })).replace(
        '</Verification>',
        `${notRun}</Verification>`
      );
      const server = await serveAds(page, { pre });
      await openWithOmid(page, preroll, service);
      await page.click(sel.play);

      await expect.poll(() => server.tracked).toContain('not-run/2');
      await expect.poll(() => server.tracked).toContain('ad/impression');
      if (service) expect(methods(await omidCalls(page))).toEqual([]);
    });
  }

  test('the script beside an executable is run, and not reported', async ({ page }) => {
    const pre = vast({ id: 'ad', verification: VERIFICATION }).replace(
      '</JavaScriptResource>',
      `</JavaScriptResource>${EXECUTABLE}<TrackingEvents><Tracking event="verificationNotExecuted">${TRACK}/not-run/[REASON]</Tracking></TrackingEvents>`
    );
    const server = await serveAds(page, { pre });
    await openWithOmid(page, preroll);
    await page.click(sel.play);

    await expect.poll(async () => methods(await omidCalls(page))).toContain('injectVerificationScriptResources');
    expect(JSON.stringify(await omidCalls(page))).toContain(VERIFICATION.script);
    await expect.poll(() => server.tracked).toContain('ad/impression');
    expect(server.tracked).not.toContain('not-run/2');
  });

  test('each ad of a pod gets its own session, finished before the next starts', async ({ page }) => {
    await serveAds(page, {
      pre: vast(
        { id: 'first', sequence: 1, verification: VERIFICATION },
        { id: 'second', sequence: 2, verification: VERIFICATION }
      ),
    });
    await openWithOmid(page, preroll);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);
    const calls = await omidCalls(page);

    const sessions = [...new Set(calls.map((c) => c.adSessionId))];
    expect(sessions).toHaveLength(2);
    const lifecycle = calls
      .filter((c) => ['startSession', 'impressionOccurred', 'complete', 'finishSession'].includes(c.method))
      .map((c) => `${sessions.indexOf(c.adSessionId)}:${c.method}`);
    expect(lifecycle).toEqual([
      '0:startSession',
      '0:impressionOccurred',
      '0:complete',
      '0:finishSession',
      '1:startSession',
      '1:impressionOccurred',
      '1:complete',
      '1:finishSession',
    ]);
  });

  test('entering and leaving fullscreen during the ad is reported', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP, verification: VERIFICATION }) });
    await openWithOmid(page, preroll);
    const states = async () =>
      (await omidCalls(page)).filter((c) => c.method === 'playerStateChange').map((c) => c.args[0]);

    await page.click(sel.play);
    await expect.poll(async () => methods(await omidCalls(page))).toContain('start');
    await page.click(sel.fullscreen);
    await expect.poll(states).toEqual(['fullscreen']);
    await page.evaluate(() => document.exitFullscreen());
    await expect.poll(states).toEqual(['fullscreen', 'normal']);
  });
  test.describe('what the SDK is told about the ad and its page', () => {
    const playOnce = async (
      page: Page,
      config: Record<string, unknown>,
      ad = vast({ id: 'ad', verification: VERIFICATION })
    ) => {
      await serveAds(page, { pre: ad });
      await openWithOmid(page, config);
      await page.click(sel.play);
      await waitForAdEvent(page, 'ads:break:end');
      return omidCalls(page);
    };

    test('the content URL is sent only when configured', async ({ page }) => {
      const calls = await playOnce(page, { ...preroll, omid: { contentUrl: 'https://publisher.test/watch/42' } });

      expect(calls.filter((c) => c.method === 'setContentUrl').map((c) => c.args)).toEqual([
        ['https://publisher.test/watch/42'],
      ]);
    });

    test('without it, no content URL is sent', async ({ page }) => {
      const calls = await playOnce(page, preroll);

      expect(methods(calls)).not.toContain('setContentUrl');
    });

    test('the creative’s Universal Ad ID reaches the session start', async ({ page }) => {
      const calls = await playOnce(
        page,
        preroll,
        vast({ id: 'ad', verification: VERIFICATION, universalAdId: { registry: 'ad-id.org', value: 'CNPA0484000H' } })
      );

      expect(calls.find((c) => c.method === 'startSession')?.args[0]).toMatchObject({
        universalAdId: 'CNPA0484000H; ad-id.org',
      });
    });

    test('an ad whose media file is audio is reported as an audio creative', async ({ page }) => {
      const audio = `<MediaFile delivery="progressive" type="audio/webm"><![CDATA[/e2e/fixtures/ads/ad.webm]]></MediaFile>`;
      const calls = await playOnce(page, preroll, vast({ id: 'ad', verification: VERIFICATION, mediaFiles: audio }));

      expect(calls.filter((c) => c.method === 'setCreativeType').map((c) => c.args)).toEqual([['audio']]);
      expect(methods(calls)).toContain('complete');
    });

    test('a video ad is reported as a video creative', async ({ page }) => {
      const calls = await playOnce(page, preroll);

      expect(calls.filter((c) => c.method === 'setCreativeType').map((c) => c.args)).toEqual([['video']]);
    });

    test('full access mode is handed to the verification scripts when chosen', async ({ page }) => {
      const calls = await playOnce(page, { ...preroll, omid: { accessMode: 'full' } });

      expect(calls.find((c) => c.method === 'injectVerificationScriptResources')?.args[0]).toEqual([
        expect.objectContaining({ accessMode: 'full', resourceUrl: VERIFICATION.script }),
      ]);
    });

    test('an ad the viewer started is not autoplay', async ({ page }) => {
      const calls = await playOnce(page, preroll);

      expect(calls.find((c) => c.method === 'loaded')?.args).toEqual([expect.objectContaining({ isAutoPlay: false })]);
    });

    test('an ad that started on its own is autoplay', async ({ page }) => {
      await serveAds(page, { pre: vast({ id: 'ad', verification: VERIFICATION }) });
      await openWithOmid(page, preroll, true, true);

      await waitForAdEvent(page, 'ads:break:end');
      const calls = await omidCalls(page);

      expect(calls.find((c) => c.method === 'loaded')?.args).toEqual([expect.objectContaining({ isAutoPlay: true })]);
    });
  });
});
