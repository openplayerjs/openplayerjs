// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test } from '@playwright/test';
import { ADS, iframeNonLinearVast, LONG_AD_CLIP, openPlayer, serveAds, vast, waitForAdEvent } from './helpers/ads';
import { sel } from './helpers/player';

// Ad tags are third-party input: nothing in one may run script in the page.

const SCRIPT = 'javascript:void(parent.adScriptRan=1)';
const ran = () => (window as unknown as { adScriptRan?: number }).adScriptRan === 1;
const preroll = { breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/pre` } }] };

test.describe('Ads — script in an ad tag', () => {
  test('a javascript: SIMID creative does not run, and the ad still plays', async ({ page }) => {
    await serveAds(page, { pre: vast({ id: 'ad', media: LONG_AD_CLIP, simid: SCRIPT }) });
    await openPlayer(page, preroll);
    await page.click(sel.play);

    await waitForAdEvent(page, 'ads:quartile', 2);
    expect(await page.evaluate(ran)).toBe(false);
    await expect(page.locator('.op-ads__simid iframe')).toHaveCount(0);
  });

  test('a javascript: iframe resource does not run', async ({ page }) => {
    await serveAds(page, { pre: iframeNonLinearVast(SCRIPT) });
    await openPlayer(page, preroll);
    await page.click(sel.play);

    // Nothing else in the ad can be shown.
    await waitForAdEvent(page, 'ads:error');
    await page.waitForTimeout(500);
    expect(await page.evaluate(ran)).toBe(false);
    await expect(page.locator('.op-ads iframe')).toHaveCount(0);
  });

  test('SVG is stripped from an HTML resource', async ({ page }) => {
    const html = `<p id="kept">Ad</p><svg id="svg"><a><animate attributeName="href" values="${SCRIPT}"/><rect width="99" height="99"/></a></svg>`;
    const tag = iframeNonLinearVast('unused').replace(
      /<IFrameResource>.*<\/IFrameResource>/,
      `<HTMLResource><![CDATA[${html}]]></HTMLResource>`
    );
    await serveAds(page, { pre: tag });
    await openPlayer(page, preroll);
    await page.click(sel.play);

    await expect(page.locator('#kept')).toBeVisible();
    await expect(page.locator('#svg')).toHaveCount(0);
  });
});
