// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { clickPlay, loadExample } from './helpers/player';

/**
 * HLS Interstitials played by the real hls.js (`enableInterstitialPlayback: true`) and reported by the
 * ads plugin. `e2e/fixtures/interstitials/primary.m3u8` holds 12 s of content with two interstitials:
 * `break-uri` at 4 s (`X-ASSET-URI`, one 4 s ad, `X-RESTRICT="SKIP,JUMP"`) and `break-list` at 8 s
 * (`X-ASSET-LIST` with two 4 s ads).
 */

type LogEntry = { name: string; data: Record<string, unknown> };

const log = (page: Page) => page.evaluate(() => (window as unknown as { adLog: LogEntry[] }).adLog);

test.describe('Ads — HLS Interstitials', () => {
  test.beforeEach(async ({ page }) => {
    await loadExample(page, '/e2e/fixtures/interstitials/player.html');
  });

  test('both interstitials play as ad breaks with impressions and quartiles', async ({ page }) => {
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
});
