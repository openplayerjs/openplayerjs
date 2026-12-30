// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';

export const FIXTURES = 'e2e/fixtures/ads';
export const AD_CLIP = '/e2e/fixtures/ads/ad.webm';
export const LONG_AD_CLIP = '/e2e/fixtures/ads/ad-long.webm';

/** Where tracking requests go; each is recorded by path. */
export const TRACK = 'https://track.test';
/** Where ad tags are served from. */
export const ADS = 'https://ads.test';

const TRACKING_EVENTS = [
  'start',
  'firstQuartile',
  'midpoint',
  'thirdQuartile',
  'complete',
  'pause',
  'resume',
  'mute',
  'unmute',
  'skip',
  'fullscreen',
  'exitFullscreen',
  'playerExpand',
  'playerCollapse',
];

export type LinearAd = {
  /** Prefixes this ad's tracking paths. */
  id: string;
  media?: string;
  skipOffset?: string;
  clickThrough?: boolean;
  simid?: string;
  captions?: string;
  /** Extra creatives, e.g. companions. */
  creatives?: string;
  sequence?: number;
  /** An OMID verification script for the ad. */
  verification?: { vendor: string; script: string; params?: string };
  /** Replaces the default WebM `<MediaFile>`. */
  mediaFiles?: string;
  /** The creative's `<UniversalAdId>`. */
  universalAdId?: { registry: string; value: string };
};

const track = (path: string) => `<![CDATA[${TRACK}/${path}]]>`;

function linearAd(ad: LinearAd): string {
  const media = ad.media ?? AD_CLIP;
  return `<Ad id="${ad.id}"${ad.sequence ? ` sequence="${ad.sequence}"` : ''}><InLine>
    <AdSystem>e2e</AdSystem><AdTitle>${ad.id}</AdTitle>
    <Impression>${track(`${ad.id}/impression`)}</Impression>
    <Error>${track(`${ad.id}/error/[ERRORCODE]`)}</Error>
    <Creatives><Creative>${
      ad.universalAdId
        ? `<UniversalAdId idRegistry="${ad.universalAdId.registry}">${ad.universalAdId.value}</UniversalAdId>`
        : ''
    }<Linear${ad.skipOffset ? ` skipoffset="${ad.skipOffset}"` : ''}>
      <Duration>00:00:0${media === LONG_AD_CLIP ? 5 : 2}</Duration>
      <TrackingEvents>${TRACKING_EVENTS.map((e) => `<Tracking event="${e}">${track(`${ad.id}/${e}`)}</Tracking>`).join('')}</TrackingEvents>
      ${
        ad.clickThrough
          ? `<VideoClicks><ClickThrough><![CDATA[https://advertiser.test/landing]]></ClickThrough><ClickTracking>${track(`${ad.id}/click`)}</ClickTracking></VideoClicks>`
          : ''
      }
      <MediaFiles>
        ${ad.mediaFiles ?? `<MediaFile delivery="progressive" type="video/webm" width="160" height="90"><![CDATA[${media}]]></MediaFile>`}
        ${ad.simid ? `<InteractiveCreativeFile apiFramework="SIMID" type="text/html"><![CDATA[${ad.simid}]]></InteractiveCreativeFile>` : ''}
        ${ad.captions ? `<ClosedCaptionFiles><ClosedCaptionFile type="text/vtt" language="en"><![CDATA[${ad.captions}]]></ClosedCaptionFile></ClosedCaptionFiles>` : ''}
      </MediaFiles>
    </Linear></Creative>${ad.creatives ?? ''}</Creatives>
    ${
      ad.verification
        ? `<AdVerifications><Verification vendor="${ad.verification.vendor}">
      <JavaScriptResource apiFramework="omid" browserOptional="true"><![CDATA[${ad.verification.script}]]></JavaScriptResource>
      <VerificationParameters><![CDATA[${ad.verification.params ?? ''}]]></VerificationParameters>
    </Verification></AdVerifications>`
        : ''
    }
  </InLine></Ad>`;
}

export const vast = (...ads: LinearAd[]) => `<VAST version="4.1">${ads.map(linearAd).join('')}</VAST>`;

/** A Wrapper around the tag at `url`, with its own click tracker. */
export const wrapperVast = (url: string) => `<VAST version="4.1"><Ad id="wrapper"><Wrapper>
  <AdSystem>e2e</AdSystem><VASTAdTagURI><![CDATA[${url}]]></VASTAdTagURI>
  <Impression>${track('wrapper/impression')}</Impression>
  <Creatives><Creative><Linear><VideoClicks><ClickTracking>${track('wrapper/click')}</ClickTracking></VideoClicks></Linear></Creative></Creatives>
</Wrapper></Ad></VAST>`;

const banner = `<StaticResource creativeType="image/png"><![CDATA[${ADS}/banner.png]]></StaticResource>`;
const clicks = (element: string, id: string) =>
  `<${element}ClickThrough><![CDATA[https://advertiser.test/${id}]]></${element}ClickThrough><${element}ClickTracking>${track(`${id}/click`)}</${element}ClickTracking>`;

export const companionCreative = `<Creative><CompanionAds><Companion width="160" height="60">${banner}${clicks('Companion', 'companion')}
  <TrackingEvents><Tracking event="creativeView">${track('companion/view')}</Tracking></TrackingEvents>
</Companion></CompanionAds></Creative>`;

export const nonLinearVast = () => `<VAST version="4.1"><Ad id="overlay"><InLine>
  <AdSystem>e2e</AdSystem><AdTitle>overlay</AdTitle>
  <Impression>${track('overlay/impression')}</Impression>
  <Creatives><Creative><NonLinearAds>
    <NonLinear width="160" height="60" minSuggestedDuration="00:00:04">${banner}${clicks('NonLinear', 'overlay')}</NonLinear>
    <TrackingEvents>
      <Tracking event="creativeView">${track('overlay/view')}</Tracking>
      <Tracking event="close">${track('overlay/close')}</Tracking>
    </TrackingEvents>
  </NonLinearAds></Creative></Creatives>
</InLine></Ad></VAST>`;

/** A non-linear ad whose creative is SIMID, with expand/collapse trackers. */
export const simidNonLinearVast = (
  creative: string,
  seconds = 20,
  attributes = ''
) => `<VAST version="4.1"><Ad id="interactive"><InLine>
  <AdSystem>e2e</AdSystem><AdTitle>interactive</AdTitle>
  <Impression>${track('interactive/impression')}</Impression>
  <Creatives><Creative><NonLinearAds>
    <NonLinear width="300" height="60" minSuggestedDuration="00:00:${String(seconds).padStart(2, '0')}" apiFramework="SIMID" ${attributes}>
      <IFrameResource><![CDATA[${creative}]]></IFrameResource>
      <AdParameters><![CDATA[{"e2e":true}]]></AdParameters>
      <NonLinearClickThrough><![CDATA[https://advertiser.test/interactive]]></NonLinearClickThrough>
      <NonLinearClickTracking>${track('interactive/click')}</NonLinearClickTracking>
    </NonLinear>
    <TrackingEvents>
      <Tracking event="expand">${track('interactive/expand')}</Tracking>
      <Tracking event="collapse">${track('interactive/collapse')}</Tracking>
      <Tracking event="adExpand">${track('interactive/adExpand')}</Tracking>
      <Tracking event="adCollapse">${track('interactive/adCollapse')}</Tracking>
      <Tracking event="playerExpand">${track('interactive/playerExpand')}</Tracking>
    </TrackingEvents>
  </NonLinearAds></Creative></Creatives>
</InLine></Ad></VAST>`;

/** A non-linear ad shown in an iframe (not SIMID). */
export const iframeNonLinearVast = (url: string) => `<VAST version="4.1"><Ad id="framed"><InLine>
  <AdSystem>e2e</AdSystem><AdTitle>framed</AdTitle>
  <Impression>${track('framed/impression')}</Impression>
  <Creatives><Creative><NonLinearAds><NonLinear width="300" height="60" minSuggestedDuration="00:00:05">
    <IFrameResource><![CDATA[${url}]]></IFrameResource>
  </NonLinear></NonLinearAds></Creative></Creatives>
</InLine></Ad></VAST>`;

export const vmap = (breaks: { id: string; offset: string; tag: string }[]) =>
  `<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0">${breaks
    .map(
      (b) =>
        `<vmap:AdBreak timeOffset="${b.offset}" breakType="linear" breakId="${b.id}"><vmap:AdSource><vmap:AdTagURI templateType="vast3"><![CDATA[${b.tag}]]></vmap:AdTagURI></vmap:AdSource></vmap:AdBreak>`
    )
    .join('')}</vmap:VMAP>`;

type AdLogEntry = { name: string; data: unknown };

export type AdServer = {
  /** Tracking paths requested so far, e.g. `preroll/start`. */
  tracked: string[];
  /** Ad tag URLs requested so far. */
  requested: string[];
};

/**
 * Serves ad tags from memory and records tracking requests. A tag missing from `tags` answers 404;
 * one set to `'blocked'` fails at the network level, as an ad blocker would.
 */
export async function serveAds(page: Page, tags: Record<string, string>): Promise<AdServer> {
  const server: AdServer = { tracked: [], requested: [] };
  const cors = { 'access-control-allow-origin': '*' };

  await page.context().route(`${TRACK}/**`, (route) => {
    server.tracked.push(new URL(route.request().url()).pathname.slice(1));
    return route.fulfill({ status: 204, headers: cors, body: '' });
  });
  await page.context().route(`${ADS}/**`, (route) => {
    const url = new URL(route.request().url());
    server.requested.push(url.href);
    if (url.pathname === '/banner.png') {
      return route.fulfill({ contentType: 'image/png', headers: cors, body: readFileSync(`${FIXTURES}/banner.png`) });
    }
    const body = tags[url.pathname.slice(1)];
    if (body === 'blocked') return route.abort('blockedbyclient');
    if (body === undefined) return route.fulfill({ status: 404, headers: cors, body: '' });
    return route.fulfill({ contentType: 'text/xml', headers: cors, body });
  });
  await page
    .context()
    .route('https://advertiser.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>advertiser</title>' })
    );
  await page.context().route('https://creative.test/**', (route) => {
    // `/simid/…` serves IAB's sample creatives (e2e/fixtures/ads/simid); anything else the test creative.
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith('/simid/')) {
      return route.fulfill({ contentType: 'text/html', body: readFileSync(`${FIXTURES}/simid-creative.html`, 'utf8') });
    }
    const file = `${FIXTURES}${pathname}`;
    if (pathname.includes('..') || !existsSync(file)) return route.fulfill({ status: 404, body: '' });
    const contentType = pathname.endsWith('.js') ? 'text/javascript' : 'text/html';
    const origin = `window.embedderOrigin = ${JSON.stringify(new URL(page.url()).origin)};\n`;
    const body = readFileSync(file, 'utf8');
    return route.fulfill({ contentType, body: pathname.endsWith('/simid_protocol.js') ? origin + body : body });
  });
  return server;
}

/** Loads the harness and creates a player with a serializable ads config. */
export async function openPlayer(page: Page, config: Record<string, unknown>): Promise<void> {
  await openHarness(page);
  await page.evaluate((cfg) => (window as unknown as { createPlayer(c: unknown): void }).createPlayer(cfg), config);
  await page.waitForSelector('.op-controls', { timeout: 10_000 });
}

export async function openHarness(page: Page): Promise<void> {
  await page.goto(`/${FIXTURES}/player.html`);
  await page.waitForFunction(() => 'createPlayer' in window);
}

export async function adLog(page: Page): Promise<AdLogEntry[]> {
  return page.evaluate(() => (window as unknown as { adLog: AdLogEntry[] }).adLog);
}

export const eventNames = async (page: Page) => (await adLog(page)).map((e) => e.name);

export async function waitForAdEvent(page: Page, name: string, count = 1): Promise<void> {
  await expect
    .poll(async () => (await eventNames(page)).filter((n) => n === name).length, { timeout: 20_000, message: name })
    .toBeGreaterThanOrEqual(count);
}

/** Clicks the skip button once it unlocks. The ad loops, or it can be over before a slow browser gets to the click. */
export async function skipAd(page: Page): Promise<void> {
  await page.locator('video.op-ads__media').evaluate((v: HTMLVideoElement) => {
    v.loop = true;
  });
  await page.locator('.op-ads__skip-btn:enabled').click({ timeout: 15_000 });
}

export const contentTime = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLVideoElement>('#player')?.currentTime ?? 0);

export async function waitForContent(page: Page, seconds: number): Promise<void> {
  await expect.poll(() => contentTime(page), { timeout: 20_000 }).toBeGreaterThan(seconds);
}
