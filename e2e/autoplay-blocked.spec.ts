// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import { sel, serveStream } from './helpers/player';
import { expectPausedUi, expectPlaying, expectPlayingUi, openUmdPage, pageErrors, video } from './helpers/umd';

// A first visit, where the rest of the suite allows autoplay: Chromium then plays only without sound, and Firefox,
// set to block audio and video, nothing at all.
test.use({
  launchOptions: async ({ browserName }, use) => {
    if (browserName === 'chromium') await use({ args: ['--autoplay-policy=document-user-activation-required'] });
    else if (browserName === 'firefox')
      await use({ firefoxUserPrefs: { 'media.autoplay.default': 5, 'media.autoplay.blocking_policy': 2 } });
    else await use({});
  },
});

const sound = (page: Page) =>
  page.locator('video').evaluate((v: HTMLVideoElement) => ({ muted: v.muted, volume: v.volume }));

for (const kind of ['file', 'hls'] as const) {
  test(`blocked autoplay of a ${kind}: the viewer gets the content with sound`, async ({ page, browserName }) => {
    test.skip(browserName === 'webkit', 'WebKit has no switch for this');
    const errors = pageErrors(page);
    await serveStream(page);
    const media =
      kind === 'file'
        ? video('autoplay')
        : '<video id="player" autoplay playsinline><source src="https://test-streams.mux.dev/x.m3u8" type="application/x-mpegURL"></video>';
    await openUmdPage(page, { body: `<div style="width: 640px">${media}</div>`, bundles: ['hls'] });
    if (browserName === 'chromium') {
      await expectPlaying(page);
      expect((await sound(page)).muted).toBe(true);
      await page.click('.op-player__unmute');
      await expect(page.locator('.op-player__unmute')).toHaveCount(0);
    } else {
      await page.waitForTimeout(1500);
      await expectPausedUi(page);
      await page.click(sel.play);
    }
    await expectPlaying(page);
    await expectPlayingUi(page);
    expect(await sound(page)).toEqual({ muted: false, volume: 1 });
    expect(errors).toEqual([]);
  });
}
