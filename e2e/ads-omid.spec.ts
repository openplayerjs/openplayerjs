// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { ADS, LONG_AD_CLIP, openHarness, serveAds, vast, waitForAdEvent, waitForContent } from './helpers/ads';
import { sel } from './helpers/player';

const OMID = '/e2e/fixtures/ads/omid';
const VERIFICATION = { vendor: 'e2e-vendor', script: 'https://verify.test/omid.js', params: 'a=1' };

type Call = { method: string; args: unknown[]; adSessionId?: string };

/**
 * These tests run IAB's own OMID JS Session Client (unmodified sources, vendored under
 * fixtures/ads/omid) against a stand-in for the OM SDK service. The real client rejects what the
 * spec forbids (wrong argument types, events before the session starts), so a call that reaches
 * the service is one the SDK would accept. The service script itself is licensed to IAB Tech Lab
 * partners and is not available here; see fixtures/ads/omid/README.md.
 */

/** Loads IAB's Session Client and (unless `service` is false) the stand-in service, then creates a player. */
async function openWithOmid(page: Page, config: Record<string, unknown>, service = true) {
  await openHarness(page);
  await page.evaluate(
    async ([base, cfg, withService]) => {
      const { installSessionClient } = await import(`${base}/install-session-client.js`);
      const { installStandInService } = await import(`${base}/stand-in-service.js`);
      const modules = await installSessionClient();
      if (withService) installStandInService(modules);
      (window as unknown as { createPlayer(c: unknown): void }).createPlayer(cfg);
    },
    [OMID, config, service] as const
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
  test('an ad is reported to the SDK from session start to finish', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP, verification: VERIFICATION }) });
    await openWithOmid(page, preroll);

    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:break:end');
    await waitForContent(page, 1);
    const calls = await omidCalls(page);

    expect(calls[0]).toMatchObject({
      method: 'setClientInfo',
      args: [expect.any(String), 'OpenPlayerJS', expect.any(String)],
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
    expect(after(calls, 'start').slice(0, 4)).toEqual(['start', 'pause', 'resume', 'volumeChange']);
    expect(calls.find((c) => c.method === 'volumeChange')?.args).toEqual([0]);
  });

  test('skipping reports a skip and no completion', async ({ page }) => {
    await serveAds(page, {
      pre: vast({ id: 'ad', media: LONG_AD_CLIP, skipOffset: '00:00:01', verification: VERIFICATION }),
    });
    await openWithOmid(page, preroll);

    await page.click(sel.play);
    await page.locator('.op-ads__skip-btn:enabled').click({ timeout: 15_000 });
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
});
