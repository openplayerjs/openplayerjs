// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { clickPlay, loadExample } from './helpers/player';

/** Cues the real hls.js makes from the tags of a playlist, and the ad breaks the ads plugin reads from them. */

type LogEntry = { name: string; data: Record<string, unknown> };

const PLAYER = '/e2e/fixtures/interstitials/player';
const SSAI = `${PLAYER}?ads=${encodeURIComponent(JSON.stringify({ adDelivery: 'ssai' }))}`;

/** splice_insert, event 1: out of the network for 4 s, and back. */
const SPLICE_OUT = '0xFC302000000000000000FFF00F05000000017FFFFE00057E400000000000009C351CEE';
const SPLICE_IN = '0xFC301B00000000000000FFF00A05000000017F5F000000000000D8AAE913';

const BREAK = [
  `#EXT-X-DATERANGE:ID="brk",START-DATE="2026-01-01T00:00:02.000Z",DURATION=4.0,SCTE35-OUT=${SPLICE_OUT}`,
  `#EXT-X-DATERANGE:ID="brk-in",START-DATE="2026-01-01T00:00:06.000Z",SCTE35-IN=${SPLICE_IN}`,
];
const INTERSTITIAL =
  '#EXT-X-DATERANGE:ID="ad",CLASS="com.apple.hls.interstitial",START-DATE="2026-01-01T00:00:02.000Z",' +
  'DURATION=4.0,X-ASSET-URI="/e2e/fixtures/interstitials/ad.m3u8",X-RESUME-OFFSET=0';

/** Serves the content with these date ranges in place of its own. */
const serveDateRanges = (page: Page, dateRanges: string[]) =>
  page.route('**/primary.m3u8*', async (r) => {
    const response = await r.fetch();
    const lines = (await response.text()).split('\n').filter((l) => !l.startsWith('#EXT-X-DATERANGE'));
    const at = lines.findIndex((l) => l.startsWith('#EXT-X-PROGRAM-DATE-TIME')) + 1;
    lines.splice(at, 0, ...dateRanges);
    await r.fulfill({ response, body: lines.join('\n') });
  });

const log = (page: Page) => page.evaluate(() => (window as unknown as { adLog: LogEntry[] }).adLog);

/** IDs of the SCTE-35 cues on the `<video>`, over all its metadata tracks. */
const spliceCues = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelector('video')!.textTracks]
      .filter((t) => t.kind === 'metadata')
      .flatMap((t) => [...(t.cues ?? [])])
      .filter((c) => (c as TextTrackCue & { value?: { key?: string } }).value?.key?.startsWith('SCTE35'))
      .map((c) => c.id)
      .sort()
  );

const metadataTracks = (page: Page) =>
  page.evaluate(() => [...document.querySelector('video')!.textTracks].filter((t) => t.kind === 'metadata').length);

test.describe('HLS — metadata cues', () => {
  test('SSAI reports the break the playlist marks', async ({ page }) => {
    await serveDateRanges(page, BREAK);
    await loadExample(page, SSAI);
    await clickPlay(page);
    await expect
      .poll(async () => (await log(page)).some((e) => e.name === 'ads:break:end'), { timeout: 30_000 })
      .toBe(true);

    const entries = await log(page);
    const starts = entries.filter((e) => e.name === 'ads:break:start').map((e) => e.data);
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ id: 'brk', kind: 'ssai' });
    expect(starts[0].at).toBeCloseTo(2, 0);
    const quartiles = entries.filter((e) => e.name === 'ads:quartile').map((e) => e.data.quartile);
    expect(quartiles).toEqual([25, 50, 75, 100]);
  });

  test('seeking past a break reports no quartile of it', async ({ page }) => {
    await serveDateRanges(page, BREAK);
    await loadExample(page, SSAI);
    await clickPlay(page);
    await expect
      .poll(async () => (await log(page)).some((e) => e.name === 'ads:break:start'), { timeout: 30_000 })
      .toBe(true);
    await page.evaluate(() => {
      document.querySelector('video')!.currentTime = 9;
    });
    await expect.poll(async () => (await log(page)).some((e) => e.name === 'ads:break:end')).toBe(true);
    expect((await log(page)).filter((e) => e.name === 'ads:quartile')).toEqual([]);
  });

  test('the cues of the content are back after an interstitial, once each', async ({ page }) => {
    await serveDateRanges(page, [...BREAK, INTERSTITIAL]);
    await loadExample(page, PLAYER);
    await expect.poll(() => spliceCues(page)).toEqual(['brk', 'brk-in']);
    await clickPlay(page);
    await expect
      .poll(async () => (await log(page)).some((e) => e.name === 'ads:break:end'), { timeout: 30_000 })
      .toBe(true);
    await expect.poll(() => spliceCues(page)).toEqual(['brk', 'brk-in']);
  });

  test('loading another source replaces the cues and adds no track', async ({ page }) => {
    await serveDateRanges(page, BREAK);
    await loadExample(page, PLAYER);
    await expect.poll(() => spliceCues(page)).toEqual(['brk', 'brk-in']);
    const tracks = await metadataTracks(page);

    await page.unroute('**/primary.m3u8*');
    await serveDateRanges(page, [BREAK[0].replace('"brk"', '"other"')]);
    await page.evaluate(() => {
      const { core } = window as unknown as { core: { src: string; load(): void } };
      core.src = '/e2e/fixtures/interstitials/primary.m3u8?other';
      core.load();
    });
    await expect.poll(() => spliceCues(page)).toEqual(['other']);
    expect(await metadataTracks(page)).toBe(tracks);
  });
});
