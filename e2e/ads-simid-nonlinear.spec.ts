// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import {
  ADS,
  contentTime,
  iframeNonLinearVast,
  openPlayer,
  serveAds,
  simidNonLinearVast,
  waitForContent,
} from './helpers/ads';
import { sel } from './helpers/player';

const CREATIVE = 'https://creative.test/nonlinear.html';

type Received = { type: string; messageId: number; args: Record<string, unknown> };
type Dimensions = { x: number; y: number; width: number; height: number };

/** Plays content with a SIMID non-linear ad at 1 s and waits for its creative to start. */
async function showInteractiveOverlay(
  page: Page,
  seconds?: number,
  config: Record<string, unknown> = {},
  attributes = ''
) {
  const server = await serveAds(page, { overlay: simidNonLinearVast(CREATIVE, seconds, attributes) });
  // The creative logs every message it gets; this outlives its iframe.
  const logged: string[] = [];
  page.on('console', (message) => {
    if (message.text().startsWith('simid:')) logged.push(message.text().slice('simid:'.length));
  });
  await openPlayer(page, { breaks: [{ at: 1, source: { type: 'NONLINEAR', src: `${ADS}/overlay` } }], ...config });
  await page.click(sel.play);

  const creative = () => {
    const frame = page.frame({ url: CREATIVE });
    if (!frame) throw new Error('creative frame missing');
    return frame;
  };
  const received = (): Promise<Received[]> =>
    page.frame({ url: CREATIVE })
      ? creative().evaluate(() => (window as unknown as { received: Received[] }).received)
      : Promise.resolve([]);
  const types = async () => logged;
  await expect.poll(types, { timeout: 15_000 }).toContain('SIMID:Player:startCreative');

  const ask = (type: string, args: Record<string, unknown> = {}) =>
    creative().evaluate(
      ([t, a]) => (window as unknown as { simid: { post(t: string, a: unknown): number } }).simid.post(t, a),
      [type, args] as const
    );
  const reply = async (type: string, args: Record<string, unknown> = {}) => {
    const id = await ask(type, args);
    await expect.poll(() => replyTo(id).then((m) => m?.type)).not.toBeUndefined();
    return (await replyTo(id))!;
  };
  const replyTo = async (id: number) =>
    (await received()).find((m) => ['resolve', 'reject'].includes(m.type) && m.args.messageId === id);
  // Rounded: Firefox lays out in 1/60 px, and reports 60 px as 59.99998.
  const box = async (selector: string): Promise<Dimensions> => {
    const { x, y, width, height } = (await page.locator(selector).boundingBox())!;
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  };
  const iframeBox = () => box('.op-ads__simid-nonlinear iframe');
  const videoBox = () => box('#player');
  const paused = () => page.evaluate(() => document.querySelector<HTMLVideoElement>('#player')!.paused);
  return { server, received, types, ask, reply, replyTo, iframeBox, videoBox, paused };
}

test.describe('Ads — SIMID non-linear', () => {
  test('the creative runs over playing content and is told how long it stays', async ({ page }) => {
    const { received, iframeBox } = await showInteractiveOverlay(page);

    const init = (await received()).find((m) => m.type === 'SIMID:Player:init')!;
    expect(init.args).toMatchObject({
      creativeData: { adParameters: '{"e2e":true}' },
      environmentData: { nonlinearDuration: 20, closeButtonSupport: 'adHandles' },
    });
    expect(await iframeBox()).toMatchObject({ width: 300, height: 60 });
    const before = await contentTime(page);
    await expect.poll(() => contentTime(page)).toBeGreaterThan(before + 0.5);
  });

  test('expanding pauses the content and covers the video; collapsing resumes it', async ({ page }) => {
    const { server, ask, replyTo, iframeBox, videoBox, paused } = await showInteractiveOverlay(page);

    const expand = await ask('SIMID:Creative:expandNonlinear');
    await expect.poll(() => replyTo(expand).then((m) => m?.type)).toBe('resolve');
    // The spec puts the expanded creative over the video, at its size.
    const video = await videoBox();
    const reported = (await replyTo(expand))!.args.value as { creativeDimensions: Dimensions };
    expect(reported.creativeDimensions).toMatchObject(video);
    expect(await iframeBox()).toMatchObject({ width: video.width, height: video.height });
    expect(await paused()).toBe(true);
    await expect.poll(() => server.tracked).toContain('interactive/expand');

    const collapse = await ask('SIMID:Creative:collapseNonlinear');
    await expect.poll(() => replyTo(collapse).then((m) => m?.type)).toBe('resolve');
    expect(await iframeBox()).toMatchObject({ width: 300, height: 60 });
    await expect.poll(paused).toBe(false);
    await expect
      .poll(() => server.tracked)
      .toEqual(expect.arrayContaining(['interactive/collapse', 'interactive/adCollapse']));
    expect(server.tracked).toContain('interactive/adExpand');
    // About the player, which did not change.
    expect(server.tracked).not.toContain('interactive/playerExpand');
  });

  test('expanding stops at the largest size the ad gives, in the middle of the video', async ({ page }) => {
    const { reply, iframeBox, videoBox } = await showInteractiveOverlay(
      page,
      undefined,
      {},
      'expandedWidth="400" expandedHeight="150"'
    );
    const video = await videoBox();
    const reported = (await reply('SIMID:Creative:expandNonlinear')).args.value as { creativeDimensions: Dimensions };
    const box = await iframeBox();
    expect(box).toMatchObject({ width: 400, height: 150 });
    expect(Math.abs(box.x - video.x - (video.width - 400) / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y - video.y - (video.height - 150) / 2)).toBeLessThanOrEqual(1);
    expect(reported.creativeDimensions).toMatchObject(box);
  });

  test('resuming the content collapses an expanded ad and tells the creative', async ({ page }) => {
    const { ask, replyTo, types, iframeBox, paused } = await showInteractiveOverlay(page);
    const expand = await ask('SIMID:Creative:expandNonlinear');
    await expect.poll(() => replyTo(expand).then((m) => m?.type)).toBe('resolve');

    await page.click(sel.play);

    await expect.poll(types).toContain('SIMID:Player:collapseNonlinear');
    await expect.poll(paused).toBe(false);
    expect(await iframeBox()).toMatchObject({ width: 300, height: 60 });
  });

  test('when its time is up the creative is told the ad stopped and is removed', async ({ page }) => {
    const { types } = await showInteractiveOverlay(page, 3);

    await expect.poll(types, { timeout: 10_000 }).toContain('SIMID:Player:adStopped');
    await expect(page.locator('.op-ads__simid-nonlinear')).toHaveCount(0);
    await waitForContent(page, 4);
  });
  test('an expanded ad stays past its time, and is taken down once collapsed', async ({ page }) => {
    const { reply, types } = await showInteractiveOverlay(page, 3);
    expect((await reply('SIMID:Creative:expandNonlinear')).type).toBe('resolve');

    await page.waitForTimeout(4_500);
    expect(await types()).not.toContain('SIMID:Player:adStopped');
    await expect(page.locator('.op-ads__simid-nonlinear')).toHaveCount(1);

    expect((await reply('SIMID:Creative:collapseNonlinear')).type).toBe('resolve');
    await expect.poll(types, { timeout: 10_000 }).toContain('SIMID:Player:adStopped');
    await expect(page.locator('.op-ads__simid-nonlinear')).toHaveCount(0);
  });

  test('the expanded creative keeps the video size whether or not the controls show', async ({ page }) => {
    const { reply, iframeBox, videoBox } = await showInteractiveOverlay(page);
    await reply('SIMID:Creative:expandNonlinear');
    const video = await videoBox();

    const setControlsHidden = (hidden: boolean) =>
      page.evaluate((h) => document.querySelector('.op-player')!.classList.toggle('op-controls--hidden', h), hidden);
    await setControlsHidden(true);
    expect(await iframeBox()).toMatchObject({ width: video.width, height: video.height });
    await setControlsHidden(false);
    expect(await iframeBox()).toMatchObject({ width: video.width, height: video.height });
  });

  test('expanding twice answers with the same size and does not pause twice', async ({ page }) => {
    const { reply } = await showInteractiveOverlay(page);
    const first = await reply('SIMID:Creative:expandNonlinear');
    const second = await reply('SIMID:Creative:expandNonlinear');

    expect(second.type).toBe('resolve');
    expect(second.args.value).toEqual(first.args.value);
  });

  test('a stop request while expanded resumes the content, tells the creative, then removes it', async ({ page }) => {
    const { ask, reply, types, paused } = await showInteractiveOverlay(page);
    await reply('SIMID:Creative:expandNonlinear');
    expect(await paused()).toBe(true);

    await ask('SIMID:Creative:requestStop');

    await expect.poll(types).toContain('SIMID:Player:adStopped');
    await expect(page.locator('.op-ads__simid-nonlinear')).toHaveCount(0);
    await expect.poll(paused).toBe(false);
  });

  test('a fatal error while expanded removes the ad and resumes the content', async ({ page }) => {
    const { ask, reply, paused } = await showInteractiveOverlay(page);
    await reply('SIMID:Creative:expandNonlinear');

    await ask('SIMID:Creative:fatalError', { errorCode: 1101, errorMessage: 'broken' });

    await expect(page.locator('.op-ads__simid-nonlinear')).toHaveCount(0);
    await expect.poll(paused).toBe(false);
    await waitForContent(page, 2);
  });

  test('a non-linear ad cannot be skipped', async ({ page }) => {
    const { reply } = await showInteractiveOverlay(page);

    expect((await reply('SIMID:Creative:requestSkip')).type).toBe('reject');
    await expect(page.locator('.op-ads__simid-nonlinear')).toHaveCount(1);
  });

  test('in a container outside the player the ad cannot expand, and the content keeps playing', async ({ page }) => {
    const { reply, paused, iframeBox } = await showInteractiveOverlay(page, 20, { nonLinearSelector: '#companions' });

    expect((await reply('SIMID:Creative:expandNonlinear')).type).toBe('reject');
    expect(await paused()).toBe(false);
    expect(await iframeBox()).toMatchObject({ width: 300, height: 60 });
  });

  test('a click-through opens the landing page and is tracked', async ({ page }) => {
    const { server, reply } = await showInteractiveOverlay(page);
    const popup = page.waitForEvent('popup');

    expect(
      (await reply('SIMID:Creative:clickThru', { playerHandles: true, url: 'https://advertiser.test/interactive' }))
        .type
    ).toBe('resolve');

    expect((await popup).url()).toBe('https://advertiser.test/interactive');
    await expect.poll(() => server.tracked).toContain('interactive/click');
  });
});

test.describe('Ads — iframe non-linear', () => {
  test('a non-linear ad with an IFrameResource is shown', async ({ page }) => {
    await serveAds(page, { framed: iframeNonLinearVast('https://advertiser.test/banner') });
    await openPlayer(page, { breaks: [{ at: 1, source: { type: 'NONLINEAR', src: `${ADS}/framed` } }] });

    await page.click(sel.play);

    await expect(page.locator('.op-ads__nonlinear-item iframe')).toHaveAttribute(
      'src',
      'https://advertiser.test/banner',
      {
        timeout: 15_000,
      }
    );
  });
});
