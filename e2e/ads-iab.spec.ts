// eslint-disable-next-line import/no-extraneous-dependencies
import { expect, test, type Page } from '@playwright/test';
import {
  AD_CLIP,
  ADS,
  companionCreative,
  contentTime,
  eventNames,
  LONG_AD_CLIP,
  nonLinearVast,
  openPlayer,
  serveAds,
  skipAd,
  TRACK,
  vast,
  waitForAdEvent,
  waitForContent,
  type AdServer,
} from './helpers/ads';
import { sel } from './helpers/player';

/**
 * What VAST 4.3 (https://iabtechlab.com/standards/vast/) and VMAP 1.0 (IAB, 2012) ask of a player,
 * against the real vast-client and vmap libraries.
 */

const url = (path: string) => `<![CDATA[${path}]]>`;
const tracking = (event: string, path: string, attributes = '') =>
  `<Tracking event="${event}" ${attributes}>${url(`${TRACK}/${path}`)}</Tracking>`;

type Parts = { linear?: string; creatives?: string; ad?: string; media?: string; skipoffset?: string };

/** One InLine ad, with `linear` inside its `<Linear>`, `creatives` beside its creative and `ad` beside its impression. */
const inline = ({ linear = '', creatives = '', ad = '', media = LONG_AD_CLIP, skipoffset }: Parts = {}) =>
  `<VAST version="4.3"><Ad id="ad"><InLine><AdSystem>e2e</AdSystem><AdTitle>ad</AdTitle>
    <Impression>${url(`${TRACK}/ad/impression`)}</Impression><Error>${url(`${TRACK}/ad/error/[ERRORCODE]`)}</Error>${ad}
    <Creatives><Creative><Linear${skipoffset ? ` skipoffset="${skipoffset}"` : ''}>
      <Duration>00:00:0${media === AD_CLIP ? 2 : 5}</Duration>${linear}
      <MediaFiles><MediaFile delivery="progressive" type="video/webm" width="160" height="90">${url(media)}</MediaFile></MediaFiles>
    </Linear></Creative>${creatives}</Creatives></InLine></Ad></VAST>`;

const wrapper = (id: string, tag: string) => `<VAST version="4.3"><Ad id="${id}"><Wrapper>
  <AdSystem>e2e</AdSystem><VASTAdTagURI>${url(`${ADS}/${tag}`)}</VASTAdTagURI>
  <Impression>${url(`${TRACK}/${id}/impression`)}</Impression><Error>${url(`${TRACK}/${id}/error/[ERRORCODE]`)}</Error>
  <Creatives><Creative><Linear><TrackingEvents>${tracking('start', `${id}/start`)}${tracking('complete', `${id}/complete`)}
  </TrackingEvents></Linear></Creative></Creatives></Wrapper></Ad></VAST>`;

type VmapBreak = { id: string; offset: string; tag?: string; attributes?: string; source?: string };
const vmap = (...breaks: VmapBreak[]) =>
  `<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0">${breaks
    .map(
      ({ id, offset, tag, attributes = '', source = '' }) => `<vmap:AdBreak timeOffset="${offset}" breakType="linear"
        breakId="${id}" ${attributes}>${
          tag
            ? `<vmap:AdSource id="${id}" ${source}><vmap:AdTagURI templateType="vast3">${url(`${ADS}/${tag}`)}</vmap:AdTagURI></vmap:AdSource>`
            : ''
        }<vmap:TrackingEvents>${['breakStart', 'breakEnd', 'error']
          .map((e) => `<vmap:Tracking event="${e}">${url(`${TRACK}/${id}/${e}`)}</vmap:Tracking>`)
          .join('')}</vmap:TrackingEvents></vmap:AdBreak>`
    )
    .join('')}</vmap:VMAP>`;

const preroll = (tag: string, extra: Record<string, unknown> = {}) => ({
  breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: `${ADS}/${tag}` } }],
  ...extra,
});
const schedule = { sources: [{ type: 'VMAP', src: `${ADS}/schedule` }] };
const overlay = { breaks: [{ id: 'over', at: 0.5, source: { type: 'NONLINEAR', src: `${ADS}/overlay` } }] };
const hang = (page: Page, tag: string) => page.context().route(`${ADS}/${tag}`, () => new Promise(() => undefined));

/** Plays until the content runs, however its pre-roll went, and leaves time for the last trackers. */
async function playToContent(page: Page, config: Record<string, unknown>): Promise<void> {
  await openPlayer(page, config);
  await page.click(sel.play);
  await waitForContent(page, 0.3);
}
const tracked = (server: AdServer, path: string) => server.tracked.filter((t) => t === path).length;

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

test.describe('VMAP — what the ad server is told of a break', () => {
  test('breakStart comes before the ads of a break, and breakEnd after them', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'pre', offset: 'start', tag: 'ad' }),
      ad: vast({ id: 'ad' }),
    });
    await playToContent(page, schedule);

    await expect.poll(() => tracked(server, 'pre/breakEnd')).toBe(1);
    expect(tracked(server, 'pre/breakStart')).toBe(1);
    expect(server.tracked.indexOf('pre/breakStart')).toBeLessThan(server.tracked.indexOf('ad/impression'));
    expect(server.tracked.indexOf('pre/breakEnd')).toBeGreaterThan(server.tracked.indexOf('ad/complete'));
  });

  test('breakEnd of a non-linear ad is sent once it is gone, after its impression', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'n', offset: '00:00:00.500', tag: 'over' }).replace('"linear"', '"nonlinear"'),
      over: nonLinearVast(),
    });
    await playToContent(page, schedule);
    await expect.poll(() => server.tracked).toContain('overlay/impression');
    expect(server.tracked).not.toContain('n/breakEnd');

    await expect(page.locator('.op-ads__nonlinear-item')).toHaveCount(0, { timeout: 8000 });
    await expect.poll(() => tracked(server, 'n/breakEnd')).toBe(1);
  });

  test('a break whose ad cannot be loaded is an error', async ({ page }) => {
    const server = await serveAds(page, { schedule: vmap({ id: 'pre', offset: 'start', tag: 'missing' }) });
    await playToContent(page, schedule);

    await expect.poll(() => tracked(server, 'pre/error')).toBe(1);
  });

  test('a break without an ad source is still reported', async ({ page }) => {
    const server = await serveAds(page, { schedule: vmap({ id: 'empty', offset: '00:00:01' }) });
    await playToContent(page, schedule);
    await waitForContent(page, 2);

    expect(server.tracked).toEqual(['empty/breakStart', 'empty/breakEnd']);
  });
});

test.describe('VMAP — the attributes of a break', () => {
  test('repeatAfter plays the break again after that much content', async ({ page }) => {
    await serveAds(page, {
      schedule: vmap({ id: 'mid', offset: '00:00:01', tag: 'ad', attributes: 'repeatAfter="00:00:02"' }),
      ad: vast({ id: 'ad' }),
    });
    await openPlayer(page, schedule);
    await page.evaluate(() => {
      const w = window as unknown as {
        core: { media: HTMLMediaElement; on(event: string, listener: () => void): void };
        startedAt: number[];
      };
      w.startedAt = [];
      w.core.on('ads:break:start', () => w.startedAt.push(w.core.media.currentTime));
    });
    await page.click(sel.play);
    const startedAt = () => page.evaluate(() => (window as unknown as { startedAt: number[] }).startedAt);
    await expect.poll(async () => (await startedAt()).length, { timeout: 25_000 }).toBeGreaterThanOrEqual(3);

    // At 1, 3 and 5 seconds: a break may start 0.25 s early, or at the next `timeupdate`.
    for (const [i, at] of (await startedAt()).slice(0, 3).entries()) {
      expect(at).toBeGreaterThan(1 + 2 * i - 0.3);
      expect(at).toBeLessThan(1 + 2 * i + 0.6);
    }
  });

  test('allowMultipleAds="false" plays one ad of a pod', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'pre', offset: 'start', tag: 'pod', source: 'allowMultipleAds="false"' }),
      pod: vast({ id: 'first', sequence: 1 }, { id: 'second', sequence: 2 }),
    });
    await playToContent(page, schedule);

    expect(server.tracked).toContain('first/impression');
    expect(server.tracked).not.toContain('second/impression');
  });

  test('followRedirects="false" does not follow a wrapper', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'pre', offset: 'start', tag: 'outer', source: 'followRedirects="false"' }),
      outer: wrapper('outer', 'ad'),
      ad: vast({ id: 'ad' }),
    });
    await playToContent(page, schedule);

    expect(server.requested).toContain(`${ADS}/outer`);
    expect(server.requested).not.toContain(`${ADS}/ad`);
  });

  test('offsets in time, percent and at the end each play their break once', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap(
        { id: 'time', offset: '00:00:01.000', tag: 'time' },
        { id: 'percent', offset: '50%', tag: 'percent' },
        { id: 'end', offset: 'end', tag: 'end' }
      ),
      time: vast({ id: 'time' }),
      percent: vast({ id: 'percent' }),
      end: vast({ id: 'end' }),
    });
    await playToContent(page, schedule);

    await expect
      .poll(() => server.tracked.filter((t) => t.endsWith('/complete')), { timeout: 25_000 })
      .toEqual(['time/complete', 'percent/complete', 'end/complete']);
  });
});

test.describe('VAST — tracking events of a linear ad', () => {
  test('loaded is sent, before the impression', async ({ page }) => {
    const server = await serveAds(page, {
      pre: inline({ media: AD_CLIP, linear: `<TrackingEvents>${tracking('loaded', 'ad/loaded')}</TrackingEvents>` }),
    });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toContain('ad/impression');
    expect(tracked(server, 'ad/loaded')).toBe(1);
  });

  test('progress is sent once at each offset, in time and percent', async ({ page }) => {
    const server = await serveAds(page, {
      pre: inline({
        linear: `<TrackingEvents>${tracking('progress', 'ad/1s', 'offset="00:00:01"')}${tracking(
          'progress',
          'ad/3s',
          'offset="00:00:03.000"'
        )}${tracking('progress', 'ad/half', 'offset="50%"')}</TrackingEvents>`,
      }),
    });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toEqual(['ad/impression', 'ad/1s', 'ad/half', 'ad/3s']);
  });

  test('a skip offset in percent unlocks the skip button there', async ({ page }) => {
    await serveAds(page, { pre: inline({ skipoffset: '40%' }) });
    await openPlayer(page, preroll('pre'));
    await page.click(sel.play);
    await waitForAdEvent(page, 'ads:ad:start');

    const skip = page.locator('.op-ads__skip-btn');
    await expect(skip).toHaveText(/^\d$/);
    await expect(skip).toHaveText('Skip Ad');
    const at = await page.locator('video.op-ads__media').evaluate((v: HTMLVideoElement) => v.currentTime);
    expect(at).toBeGreaterThan(1.9);
    expect(at).toBeLessThan(3);
  });

  test('every wrapper around an ad is sent its trackers', async ({ page }) => {
    const server = await serveAds(page, {
      outer: wrapper('outer', 'inner'),
      inner: wrapper('inner', 'ad'),
      ad: vast({ id: 'ad' }),
    });
    await playToContent(page, preroll('outer'));

    for (const event of ['impression', 'start', 'complete']) {
      for (const id of ['outer', 'inner', 'ad'])
        expect.soft(tracked(server, `${id}/${event}`), `${id} ${event}`).toBe(1);
    }
  });
});

test.describe('VAST — macros', () => {
  const MACROS = 'cb=[CACHEBUSTING]&ts=[TIMESTAMP]';

  test('are replaced in tracking URLs', async ({ page }) => {
    const server = await serveAds(page, {
      pre: inline({
        media: AD_CLIP,
        linear: `<TrackingEvents>${tracking('start', 'start/[CACHEBUSTING]/[TIMESTAMP]')}</TrackingEvents>`,
      }),
    });
    await playToContent(page, preroll('pre'));

    const start = server.tracked.find((t) => t.startsWith('start/'))!;
    expect(decodeURIComponent(start)).toMatch(/^start\/\d{8}\/\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d(:?\d\d)?)$/);
  });

  for (const [what, config, tags] of [
    ['the ad tag', preroll(`ad?${MACROS}`), { ad: vast({ id: 'ad' }) }],
    ['the tag of a wrapper', preroll('outer'), { outer: wrapper('outer', `ad?${MACROS}`), ad: vast({ id: 'ad' }) }],
    [
      'the tag of a VMAP break',
      schedule,
      { schedule: vmap({ id: 'pre', offset: 'start', tag: `ad?${MACROS}` }), ad: vast({ id: 'ad' }) },
    ],
  ] as [string, Record<string, unknown>, Record<string, string>][]) {
    test(`what the player knows of itself is in the URL of ${what}`, async ({ page }) => {
      const names = [
        'BREAKPOSITION',
        'VASTVERSIONS',
        'PAGEURL',
        'PLAYERSIZE',
        'MEDIAMIME',
        'MEDIAPLAYHEAD',
        'DEVICEIP',
      ];
      const more = names.map((name) => `${name}=[${name}]`).join('&amp;');
      const add = (text: string) => text.replaceAll(MACROS, `${MACROS}&${more.replaceAll('&amp;', '&')}`);
      const server = await serveAds(
        page,
        Object.fromEntries(Object.entries(tags).map(([tag, xml]) => [tag, add(xml)]))
      );
      await playToContent(page, JSON.parse(add(JSON.stringify(config))));

      const { searchParams } = new URL(server.requested.find((r) => r.includes('cb='))!);
      const values = Object.fromEntries(names.map((name) => [name, searchParams.get(name)]));
      expect(values).toEqual({
        BREAKPOSITION: '1',
        VASTVERSIONS: '2,3,5,6,7,8,11,12,13,14,15,16',
        PAGEURL: page.url(),
        PLAYERSIZE: expect.stringMatching(/^[1-9]\d+,[1-9]\d+$/),
        MEDIAMIME: expect.stringContaining('video/webm'),
        MEDIAPLAYHEAD: '00:00:00.000',
        DEVICEIP: '-1',
      });
    });

    test(`are replaced in the URL of ${what}`, async ({ page }) => {
      const server = await serveAds(page, tags);
      await playToContent(page, config);

      const request = decodeURIComponent(server.requested.find((r) => r.includes('cb='))!);
      expect(request).toMatch(/cb=\d{8}&ts=\d{4}-\d\d-\d\dT/);
    });
  }
});

test.describe('VAST — error codes', () => {
  test('301: the tag of a wrapper does not answer in time', async ({ page }) => {
    const server = await serveAds(page, { outer: wrapper('outer', 'hangs') });
    await hang(page, 'hangs');
    await playToContent(page, preroll('outer', { adRequestTimeout: 800 }));

    await expect.poll(() => server.tracked).toEqual(['outer/error/301']);
  });

  test('301: the tag of a wrapper is not available', async ({ page }) => {
    const server = await serveAds(page, { outer: wrapper('outer', 'missing') });
    await playToContent(page, preroll('outer'));

    await expect.poll(() => server.tracked).toEqual(['outer/error/301']);
  });

  test('302: wrappers without end', async ({ page }) => {
    const server = await serveAds(page, { outer: wrapper('outer', 'outer') });
    await playToContent(page, preroll('outer'));

    expect(server.requested.length).toBeLessThan(25);
    expect(new Set(server.tracked)).toEqual(new Set(['outer/error/302']));
  });

  test('303: a wrapper leads to no ad', async ({ page }) => {
    const server = await serveAds(page, { outer: wrapper('outer', 'none'), none: '<VAST version="4.3"></VAST>' });
    await playToContent(page, preroll('outer'));

    await expect.poll(() => server.tracked).toEqual(['outer/error/303']);
  });

  test('303: a response without an ad is reported once, and requested once', async ({ page }) => {
    const none = `<VAST version="4.3"><Error>${url(`${TRACK}/none/[ERRORCODE]`)}</Error></VAST>`;
    const server = await serveAds(page, { none });
    await playToContent(page, preroll('none'));

    await expect.poll(() => server.tracked).toEqual(['none/303']);
    expect(server.requested).toEqual([`${ADS}/none`]);
  });

  test('an ad that cannot be displayed is an error of each wrapper around it too', async ({ page }) => {
    const server = await serveAds(page, {
      outer: wrapper('outer', 'ad'),
      ad: inline({ media: `${ADS}/missing.webm` }),
    });
    await playToContent(page, preroll('outer'));

    await expect.poll(() => [...server.tracked].sort()).toEqual(['ad/error/405', 'outer/error/405']);
  });

  for (const [what, framework] of [
    ['a SIMID creative that is missing', 'SIMID'],
    ['one for a framework the player does not have', 'VPAID'],
  ] as const) {
    test(`409: ${what}, and the video of the ad plays`, async ({ page }) => {
      const file = `<InteractiveCreativeFile apiFramework="${framework}" type="text/html">${url(
        'https://creative.test/gone.html'
      )}</InteractiveCreativeFile>`;
      const server = await serveAds(page, {
        pre: inline({
          media: AD_CLIP,
          linear: `<TrackingEvents>${tracking('complete', 'ad/complete')}</TrackingEvents>`,
        }).replace('</MediaFiles>', `${file}</MediaFiles>`),
      });
      await page.context().route('https://creative.test/gone.html', (route) => route.fulfill({ status: 404 }));
      await playToContent(page, preroll('pre'));

      await expect.poll(() => tracked(server, 'ad/error/409')).toBe(1);
      expect(server.tracked).toContain('ad/impression');
      expect(server.tracked).toContain('ad/complete');
    });
  }

  const nonLinear = (resource: string) => `<VAST version="4.3"><Ad id="over"><InLine>
    <AdSystem>e2e</AdSystem><AdTitle>over</AdTitle><Impression>${url(`${TRACK}/over/impression`)}</Impression>
    <Error>${url(`${TRACK}/over/error/[ERRORCODE]`)}</Error><Creatives><Creative><NonLinearAds>
    <NonLinear width="160" height="60" minSuggestedDuration="00:00:02">${resource}</NonLinear>
    </NonLinearAds></Creative></Creatives></InLine></Ad></VAST>`;

  test('503: a non-linear ad in no supported format', async ({ page }) => {
    const server = await serveAds(page, {
      overlay: nonLinear(
        `<StaticResource creativeType="application/x-shockwave-flash">${url(`${ADS}/banner.swf`)}</StaticResource>`
      ),
    });
    await playToContent(page, overlay);
    await waitForContent(page, 1.5);

    expect(server.tracked).toEqual(['over/error/503']);
  });

  test('502: a non-linear ad whose image cannot be loaded, which is no impression', async ({ page }) => {
    const server = await serveAds(page, {
      overlay: nonLinear(`<StaticResource creativeType="image/png">${url(`${ADS}/missing.png`)}</StaticResource>`),
    });
    await playToContent(page, overlay);
    await waitForContent(page, 1.5);

    expect(server.tracked).toEqual(['over/error/502']);
  });
});

test.describe('VAST — what is shown around a linear ad', () => {
  const companions = { companionSelector: '#companions' };
  const companion = (resources: string) => `<Creative><CompanionAds><Companion width="160" height="60">${resources}
    <TrackingEvents>${tracking('creativeView', 'companion/view')}</TrackingEvents></Companion></CompanionAds></Creative>`;
  const frame = `<IFrameResource>${url('https://creative.test/companion.html')}</IFrameResource>`;

  const script = `<StaticResource creativeType="application/x-javascript">${url(`${ADS}/companion.js`)}</StaticResource>`;
  for (const [what, resources, selector, run] of [
    ['an HTML resource', `<HTMLResource>${url('<b>Buy now</b>')}</HTMLResource>`, 'b', test],
    ['an iframe resource', frame, 'iframe', test],
    ['an iframe, the alternative to a script', script + frame, 'iframe', test],
  ] as const) {
    run(`a companion with ${what} is shown`, async ({ page }) => {
      const server = await serveAds(page, { pre: inline({ creatives: companion(resources) }) });
      await openPlayer(page, preroll('pre', companions));
      await page.click(sel.play);
      await expect.poll(() => server.tracked).toContain('ad/impression');

      await expect(page.locator('#companions').locator(selector)).toBeVisible({ timeout: 2000 });
      expect(server.tracked).toContain('companion/view');
      await expect(page.locator('#companions img')).toHaveCount(0);
    });
  }

  const banner = `<StaticResource creativeType="image/png">${url(`${ADS}/banner.png`)}</StaticResource>`;

  test('the image of a companion has the AltText', async ({ page }) => {
    await serveAds(page, { pre: inline({ creatives: companion(`${banner}<AltText>Buy now</AltText>`) }) });
    await openPlayer(page, preroll('pre', companions));
    await page.click(sel.play);

    await expect(page.locator('#companions').getByAltText('Buy now')).toBeVisible();
  });

  for (const [code, what, resource] of [
    [603, 'a companion that cannot be loaded', banner.replace('banner', 'missing')],
    [604, 'a companion in no supported format', script],
  ] as const) {
    test(`${code}: ${what}, and the ad plays`, async ({ page }) => {
      const server = await serveAds(page, { pre: inline({ media: AD_CLIP, creatives: companion(resource) }) });
      await page.context().route(`${ADS}/missing.png`, (route) => route.fulfill({ status: 404 }));
      await playToContent(page, preroll('pre', companions));

      expect(tracked(server, `ad/error/${code}`)).toBe(1);
      expect(server.tracked).toContain('ad/impression');
    });
  }

  test('companionSlots: each goes to its adSlotId, and 601 is one too wide for it', async ({ page }) => {
    const slotted = (slot: string, width: number, resource: string) =>
      companion(resource).replace('width="160"', `width="${width}" adSlotId="${slot}"`);
    const server = await serveAds(page, {
      pre: inline({
        creatives: slotted('side', 160, frame) + slotted('top', 728, banner) + slotted('other', 160, banner),
      }).replaceAll('</CompanionAds></Creative><Creative><CompanionAds>', ''),
    });
    await openPlayer(page, preroll('pre', { ...companions, companionSlots: { side: '#side', top: '#top' } }));
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="side" style="width: 300px"></div><div id="top" style="width: 320px"></div>'
      )
    );
    await page.click(sel.play);

    const inSlot = page.locator('#side iframe');
    await expect(inSlot).toBeVisible();
    expect(await inSlot.boundingBox()).toMatchObject({ width: 160, height: 60 });
    await expect(page.locator('#companions img')).toHaveCount(1);
    await expect(page.locator('#top')).toBeEmpty();
    await expect.poll(() => tracked(server, 'ad/error/601')).toBe(1);
  });

  test('a companion is taken down with its ad', async ({ page }) => {
    await serveAds(page, { pre: inline({ media: AD_CLIP, creatives: companionCreative }) });
    await playToContent(page, preroll('pre', companions));

    await expect(page.locator('#companions')).toBeEmpty();
  });

  test('an icon (AdChoices) is shown over the ad, and reported', async ({ page }) => {
    const server = await serveAds(page, {
      pre: inline({
        linear: `<Icons><Icon program="AdChoices" width="20" height="20" xPosition="right" yPosition="top">
          <StaticResource creativeType="image/png">${url(`${ADS}/banner.png`)}</StaticResource>
          <IconViewTracking>${url(`${TRACK}/icon/view`)}</IconViewTracking></Icon></Icons>`,
      }),
    });
    await openPlayer(page, preroll('pre'));
    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/impression');

    await expect(page.locator(`.op-ads img[src="${ADS}/banner.png"]`)).toBeVisible({ timeout: 2000 });
    expect(server.tracked).toContain('icon/view');
  });
});

test('VAST — a verification script that is not run is reported, with reason 2', async ({ page }) => {
  // The page has no OMID service.
  const server = await serveAds(page, {
    pre: inline({
      media: AD_CLIP,
      ad: `<AdVerifications><Verification vendor="vendor.test-omid">
        <JavaScriptResource apiFramework="omid" browserOptional="true">${url('https://vendor.test/omid.js')}</JavaScriptResource>
        <TrackingEvents>${tracking('verificationNotExecuted', 'not-executed/[REASON]')}</TrackingEvents>
        </Verification></AdVerifications>`,
    }),
  });
  await playToContent(page, preroll('pre'));

  expect(server.tracked).toContain('ad/impression');
  expect(server.tracked).toContain('not-executed/2');
});

test('a pre-roll plays before content that starts further in', async ({ page }) => {
  const server = await serveAds(page, { pre: vast({ id: 'ad' }) });
  await openPlayer(page, preroll('pre'));
  // Where the viewer left off last time.
  await page.evaluate(() => {
    (window as unknown as { core: { currentTime: number } }).core.currentTime = 3;
  });
  await expect.poll(() => contentTime(page)).toBeGreaterThan(2.9);
  await page.click(sel.play);
  await waitForContent(page, 3.3);

  expect(server.tracked).toContain('ad/impression');
  expect(server.tracked).toContain('ad/complete');
});

test('a non-linear ad stays for its suggested duration, over content that plays on', async ({ page }) => {
  const server = await serveAds(page, { overlay: nonLinearVast() });
  await playToContent(page, overlay);
  const item = page.locator('.op-ads__nonlinear-item');
  await expect(item).toBeVisible();
  const from = await contentTime(page);
  await expect(item).toHaveCount(0, { timeout: 8000 });

  expect((await contentTime(page)) - from).toBeGreaterThan(3);
  expect(tracked(server, 'overlay/impression')).toBe(1);
});

test.describe('VMAP — errors and offsets', () => {
  const withErrorTracker = (tag: string, breakType = 'linear') =>
    `<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"><vmap:AdBreak timeOffset="start"
      breakType="${breakType}" breakId="pre"><vmap:AdSource><vmap:AdTagURI templateType="vast3">${url(`${ADS}/${tag}`)}</vmap:AdTagURI></vmap:AdSource>
      <vmap:TrackingEvents><vmap:Tracking event="error">${url(`${TRACK}/pre/error/[ERROR_CODE]/[ERROR_MESSAGE]`)}</vmap:Tracking>
      </vmap:TrackingEvents></vmap:AdBreak></vmap:VMAP>`;
  const errorsOf = (server: AdServer) =>
    server.tracked.filter((t) => t.startsWith('pre/error')).map(decodeURIComponent);

  test('[ERROR_CODE] and [ERROR_MESSAGE] are replaced', async ({ page }) => {
    const server = await serveAds(page, { schedule: withErrorTracker('missing') });
    await playToContent(page, schedule);

    await expect.poll(() => errorsOf(server).length).toBe(1);
    expect(errorsOf(server)[0]).toMatch(/^pre\/error\/\d{3,4}\/[^[\]]+$/);
  });

  test('the error of one ad of a pod is reported, though the others play', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'pre', offset: 'start', tag: 'pod' }),
      pod: vast({ id: 'broken', sequence: 1, media: `${ADS}/missing.webm` }, { id: 'good', sequence: 2 }),
    });
    await playToContent(page, schedule);

    expect(server.tracked).toContain('good/complete');
    expect(server.tracked).toContain('broken/error/405');
    expect(tracked(server, 'pre/error')).toBe(1);
  });

  /** Whether the content played before the break started. */
  const contentPlaysFirst = async (page: Page, offset: string) => {
    const server = await serveAds(page, { schedule: vmap({ id: 'pre', offset, tag: 'ad' }), ad: vast({ id: 'ad' }) });
    await openPlayer(page, schedule);
    await page.evaluate(() => {
      const w = window as unknown as { core: { on(e: string, cb: () => void): void }; first?: string };
      document.querySelector('#player')!.addEventListener('playing', () => (w.first ??= 'content'));
      w.core.on('ads:break:start', () => (w.first ??= 'ad'));
    });
    await page.click(sel.play);
    await waitForContent(page, 0.3);
    expect(tracked(server, 'ad/complete')).toBe(1);
    return (await page.evaluate(() => (window as unknown as { first?: string }).first)) === 'content';
  };

  test('a break at start plays before any of the content', async ({ page }) => {
    expect(await contentPlaysFirst(page, 'start')).toBe(false);
  });

  for (const offset of ['00:00:00', '0%']) {
    test(`a break at ${offset} plays before any of the content`, async ({ page }) => {
      expect(await contentPlaysFirst(page, offset)).toBe(false);
    });
  }
});

test.describe('VAST — ad pods', () => {
  test('a stand-alone ad stands in for one of the pod that cannot be played', async ({ page }) => {
    const server = await serveAds(page, {
      pre: vast(
        { id: 'first', sequence: 1 },
        { id: 'broken', sequence: 2, media: `${ADS}/missing.webm` },
        { id: 'spare' }
      ),
    });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toContain('first/complete');
    expect(server.tracked).toContain('broken/error/405');
    expect(server.tracked).toContain('spare/complete');
  });

  test('a stand-alone ad stands in, in its place, for one without media the player supports (403)', async ({
    page,
  }) => {
    const pod = vast(
      { id: 'first', sequence: 1 },
      { id: 'flash', sequence: 2 },
      { id: 'last', sequence: 3 },
      { id: 'spare' }
    );
    const [before, ad, after] = pod.split(/(<Ad id="flash".*?<\/Ad>)/s);
    const server = await serveAds(page, {
      schedule: vmap({ id: 'pre', offset: 'start', tag: 'pod' }),
      pod: before + ad.replace(/type="video\/\w+"/g, 'type="application/x-shockwave-flash"') + after,
    });
    await playToContent(page, schedule);

    expect(server.tracked.filter((t) => t.endsWith('/impression'))).toEqual([
      'first/impression',
      'spare/impression',
      'last/impression',
    ]);
    expect(server.tracked).toContain('flash/error/403');
    expect(tracked(server, 'pre/error')).toBe(1);
  });

  test('a stand-alone ad is left out when the whole pod plays', async ({ page }) => {
    const server = await serveAds(page, {
      pre: vast({ id: 'second', sequence: 2 }, { id: 'spare' }, { id: 'first', sequence: 1 }),
    });
    await playToContent(page, preroll('pre'));

    expect(server.tracked.filter((t) => t.endsWith('/impression'))).toEqual(['first/impression', 'second/impression']);
  });
});

test.describe('VAST — icons', () => {
  const icon = (program: string, attributes = '', image = `${program}.png`, extra = '') =>
    `<Icon program="${program}" width="20" height="20" xPosition="right" yPosition="top" ${attributes}>
      <StaticResource creativeType="image/png">${url(`${ADS}/${image}`)}</StaticResource>${extra}
      <IconViewTracking>${url(`${TRACK}/${program}/view`)}</IconViewTracking></Icon>`;
  const serveIcons = (page: Page) =>
    page.context().route(/ads\.test\/\w+\.png/, (route) => route.fulfill({ path: 'e2e/fixtures/ads/banner.png' }));
  const start = async (page: Page, linear: string) => {
    const server = await serveAds(page, { pre: inline({ linear: `<Icons>${linear}</Icons>` }) });
    const requests: string[] = [];
    await serveIcons(page);
    page.on('request', (r) => requests.push(r.url()));
    await openPlayer(page, preroll('pre'));
    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/impression');
    return { server, requests };
  };

  test('the image of an icon is not requested before it is due', async ({ page }) => {
    const { server, requests } = await start(page, icon('late', 'offset="00:00:02"'));
    const adTime = () => page.locator('video.op-ads__media').evaluate((v: HTMLVideoElement) => v.currentTime);
    await expect.poll(adTime).toBeGreaterThan(0.5);
    const early = requests.filter((r) => r.endsWith('/late.png'));
    await expect.poll(() => server.tracked, { timeout: 5000 }).toContain('late/view');

    expect(early).toEqual([]);
  });

  test('icons of different programs in the same corner do not overlap', async ({ page }) => {
    await start(page, icon('one') + icon('two'));
    const icons = page.locator('.op-ads__icon');
    await expect(icons).toHaveCount(2);
    const [a, b] = [(await icons.nth(0).boundingBox())!, (await icons.nth(1).boundingBox())!];
    const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

    expect(apart, JSON.stringify([a, b])).toBe(true);
  });

  test('an icon opens its page and tracks its click, which is no click on the ad', async ({ page }) => {
    const { server } = await start(
      page,
      icon(
        'AdChoices',
        '',
        'choices.png',
        `<IconClicks><IconClickThrough>${url('https://advertiser.test/why')}</IconClickThrough>
         <IconClickTracking>${url(`${TRACK}/icon/click`)}</IconClickTracking></IconClicks>`
      )
    );
    const popup = page.waitForEvent('popup');
    await page.locator('.op-ads__icon').click();

    expect((await popup).url()).toBe('https://advertiser.test/why');
    await expect.poll(() => tracked(server, 'icon/click')).toBe(1);
  });

  test('an icon is gone after its duration', async ({ page }) => {
    await start(page, icon('short', 'duration="00:00:01"'));
    await expect(page.locator('.op-ads__icon')).toBeVisible();
    await expect(page.locator('.op-ads__icon')).toHaveCount(0, { timeout: 3000 });
    await expect(page.locator('video.op-ads__media')).toHaveCount(1);
  });
});

test.describe('VAST — end-cards', () => {
  const endCard = companionCreative.replace('<Companion ', '<Companion renderingMode="end-card" ');
  const card = '.op-ads__end-card';
  const config = (extra = {}) => preroll('pre', { companionSelector: '#companions', ...extra });
  const start = async (page: Page, extra = {}, media = AD_CLIP) => {
    const linear = `<TrackingEvents>${tracking('closeLinear', 'ad/closeLinear')}</TrackingEvents>`;
    const server = await serveAds(page, { pre: inline({ media, linear, creatives: endCard, skipoffset: '00:00:00' }) });
    await openPlayer(page, config(extra));
    await page.click(sel.play);
    await expect(page.locator('video.op-ads__media')).toBeVisible();
    return server;
  };

  test('one covers the player after the ad, and the content waits until the viewer closes it', async ({ page }) => {
    const server = await start(page);
    await expect(page.locator(card)).toHaveCount(0);
    await expect(page.locator('#companions img')).toHaveCount(0);

    await expect(page.locator(card)).toBeVisible({ timeout: 10_000 });
    const [box, player] = [await page.locator(card).boundingBox(), await page.locator('#player').boundingBox()];
    expect([Math.round(box!.width), Math.round(box!.height)]).toEqual([
      Math.round(player!.width),
      Math.round(player!.height),
    ]);
    await expect.poll(() => tracked(server, 'companion/view')).toBe(1);
    const held = await contentTime(page);
    expect(held).toBeLessThan(0.1);
    const popup = page.waitForEvent('popup');
    await page.locator(`${card} img`).click();
    expect((await popup).url()).toBe('https://advertiser.test/companion');
    await page.bringToFront();
    expect(await contentTime(page)).toBe(held);
    expect(server.tracked).not.toContain('ad/closeLinear');

    await page.locator(`${card} button`).click();
    await expect(page.locator(card)).toHaveCount(0);
    await expect.poll(() => tracked(server, 'ad/closeLinear')).toBe(1);
    await waitForContent(page, 0.5);
  });

  test('it goes by itself after endCardDuration', async ({ page }) => {
    await start(page, { endCardDuration: 2 });
    await expect(page.locator(card)).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(card)).toHaveCount(0, { timeout: 4000 });
    await waitForContent(page, 0.5);
  });

  test('the play button closes it too', async ({ page }) => {
    await start(page, { endCardDuration: 60 });
    await expect(page.locator(card)).toBeVisible({ timeout: 10_000 });
    await page.click(sel.play);
    await expect(page.locator(card)).toHaveCount(0);
    await waitForContent(page, 0.5);
  });

  test('who skips the ad gets the content', async ({ page }) => {
    await start(page, {}, LONG_AD_CLIP);
    await skipAd(page);
    await waitForContent(page, 0.5);
    await expect(page.locator(card)).toHaveCount(0);
  });
});

test.describe('VAST — the size of non-linear ads', () => {
  const sized = (attributes: string, width: number) =>
    nonLinearVast()
      .replace('width="160" height="60"', `width="${width}" height="60" ${attributes}`)
      .replace('00:00:04', '00:00:20');
  const shown = async (page: Page, attributes: string) => {
    await serveAds(page, { overlay: sized(attributes, 160) });
    await openPlayer(page, overlay);
    await page.click(sel.play);
    const image = page.locator('.op-ads__nonlinear-item img');
    await expect(image).toBeVisible({ timeout: 10_000 });
    const box = async () => {
      const { width, height } = (await image.boundingBox())!;
      return { width, height };
    };
    const playerWidth = () => page.locator('#player').evaluate((v) => v.clientWidth);
    const before = { ...(await box()), player: await playerWidth() };
    await page
      .locator('.op-player')
      .first()
      .evaluate((el, w) => {
        const parent = el.parentElement!;
        parent.style.width = `${w}px`;
        el.style.width = `${w}px`;
      }, before.player / 2);
    await expect.poll(playerWidth).toBeLessThan(before.player * 0.6);
    return { before, box, playerWidth };
  };

  test('a scalable one follows the size of the player, in its proportions', async ({ page }) => {
    const { before, box, playerWidth } = await shown(page, 'scalable="true" maintainAspectRatio="true"');
    const scale = (await playerWidth()) / before.player;
    await expect.poll(async () => Math.abs((await box()).width - before.width * scale)).toBeLessThan(2);
    const after = await box();
    expect(Math.abs(after.width / after.height - before.width / before.height)).toBeLessThan(0.1);
  });

  test('one that is not keeps its size', async ({ page }) => {
    const { before, box } = await shown(page, 'scalable="false"');
    expect((await box()).width).toBeCloseTo(before.width, 0);
  });
});

test.describe('VAST — companions the ad requires', () => {
  test('required="any": the one that fits the page best is shown, alone', async ({ page }) => {
    const banner = (width: number, name: string) => `<Companion width="${width}" height="60">
      <StaticResource creativeType="image/png">${url(`${ADS}/banner.png`)}</StaticResource>
      <AltText>${name}</AltText></Companion>`;
    await serveAds(page, {
      pre: inline({
        creatives: `<Creative><CompanionAds required="any">${banner(100, 'small')}${banner(9000, 'huge')}${banner(200, 'best')}</CompanionAds></Creative>`,
      }),
    });
    await openPlayer(page, preroll('pre', { companionSelector: '#companions' }));
    await page.click(sel.play);
    await expect(page.locator('#companions').getByAltText('best')).toBeVisible();
    await expect(page.locator('#companions img')).toHaveCount(1);
  });

  const required = (value: string, resource: string) => `<Creative><CompanionAds required="${value}">
    <Companion width="160" height="60">${resource}</Companion></CompanionAds></Creative>`;
  const flash = `<StaticResource creativeType="application/x-shockwave-flash">${url(`${ADS}/c.swf`)}</StaticResource>`;

  test('required="all": an ad whose companion cannot be shown is an error, and does not play', async ({ page }) => {
    const server = await serveAds(page, { pre: inline({ media: AD_CLIP, creatives: required('all', flash) }) });
    await playToContent(page, preroll('pre', { companionSelector: '#companions' }));

    expect(server.tracked).not.toContain('ad/impression');
    expect(server.tracked.some((t) => t.startsWith('ad/error/'))).toBe(true);
  });

  test('required="none": the ad plays without its companion', async ({ page }) => {
    const server = await serveAds(page, { pre: inline({ media: AD_CLIP, creatives: required('none', flash) }) });
    await playToContent(page, preroll('pre', { companionSelector: '#companions' }));

    expect([...server.tracked].sort()).toEqual(['ad/error/604', 'ad/impression']);
  });
});

test.describe('VAST — ad verification', () => {
  const verifications = (resource: string) => `<AdVerifications><Verification vendor="vendor.test-omid">${resource}
    <TrackingEvents>${tracking('verificationNotExecuted', 'not-executed/[REASON]')}</TrackingEvents></Verification></AdVerifications>`;
  const script = `<JavaScriptResource apiFramework="omid" browserOptional="true">${url('https://vendor.test/omid.js')}</JavaScriptResource>`;

  test('the script of a non-linear ad that is not run is reported too', async ({ page }) => {
    const server = await serveAds(page, {
      overlay: nonLinearVast().replace('</Impression>', `</Impression>${verifications(script)}`),
    });
    await playToContent(page, overlay);
    await waitForContent(page, 1.5);

    expect(server.tracked).toContain('overlay/impression');
    expect(server.tracked).toContain('not-executed/2');
  });

  test('a verification without a script for browsers is reported', async ({ page }) => {
    const server = await serveAds(page, {
      pre: inline({
        media: AD_CLIP,
        ad: verifications(
          `<ExecutableResource apiFramework="omid" type="application/x-sh">${url('https://vendor.test/run')}</ExecutableResource>`
        ),
      }),
    });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toContain('not-executed/2');
  });
});

test.describe('VAST — what the viewer did, and did not do', () => {
  test('an ad that starts muted because the player is muted reports no mute', async ({ page }) => {
    const server = await serveAds(page, { pre: vast({ id: 'ad' }) });
    await openPlayer(page, preroll('pre'));
    await page.evaluate(() => ((window as unknown as { core: { muted: boolean } }).core.muted = true));
    await page.click(sel.play);
    await waitForContent(page, 0.3);

    expect(server.tracked).toContain('ad/complete');
    expect(server.tracked).not.toContain('ad/mute');
    expect(server.tracked).not.toContain('ad/unmute');
  });

  test('an ad the browser only starts without sound reports no mute', async ({ page }) => {
    await page.addInitScript(() => {
      const { play } = HTMLMediaElement.prototype;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        const blocked = this.classList.contains('op-ads__media') && !this.muted;
        return blocked ? Promise.reject(new DOMException('blocked', 'NotAllowedError')) : play.call(this);
      };
    });
    const server = await serveAds(page, { pre: vast({ id: 'ad' }) });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toContain('ad/complete');
    expect(server.tracked).not.toContain('ad/mute');
  });
});

const linearAd = (id: string, attributes = '', media = AD_CLIP) =>
  inline({ media })
    .replace(/^<VAST[^>]*>|<\/VAST>$/g, '')
    .replace('<Ad id="ad">', `<Ad id="${id}" ${attributes}>`)
    .replaceAll(`${TRACK}/ad/`, `${TRACK}/${id}/`);
const document = (...ads: string[]) => `<VAST version="4.3">${ads.join('')}</VAST>`;
const played = (server: AdServer) => server.tracked.filter((t) => t.endsWith('/impression'));

/** The `<Ad>` of a document from `wrapper()`, with attributes for its `<Ad>` and `<Wrapper>`. */
const wrapperAd = (id: string, tag: string, attributes = '', sequence = '') =>
  wrapper(id, tag)
    .replace(/^<VAST[^>]*>|<\/VAST>$/g, '')
    .replace('<Wrapper>', `<Wrapper ${attributes}>`)
    .replace(`<Ad id="${id}">`, `<Ad id="${id}" ${sequence}>`);

test.describe('VAST — stand-alone ads and wrappers', () => {
  test('the next stand-alone ad plays, and is tracked, when the first has none to offer', async ({ page }) => {
    const empty = wrapperAd('wrapper', 'empty');
    const server = await serveAds(page, { pre: document(empty, linearAd('spare')), empty: document() });
    await playToContent(page, preroll('pre'));

    expect(played(server)).toEqual(['spare/impression']);
    expect(server.tracked).toContain('wrapper/error/303');
  });

  test('a stand-alone ad beside a pod is left out too when the VAST is given as text', async ({ page }) => {
    const server = await serveAds(page, {});
    const src = document(linearAd('one', 'sequence="1"'), linearAd('two', 'sequence="2"'), linearAd('spare'));
    await playToContent(page, { breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src } }] });

    expect(played(server)).toEqual(['one/impression', 'two/impression']);
  });

  test('the companion of the ad is shown rather than that of its wrapper', async ({ page }) => {
    const companion = (id: string) => companionCreative.replaceAll('/companion/', `/${id}/`);
    const server = await serveAds(page, {
      pre: wrapper('wrapper', 'ad').replace('</Creatives>', `${companion('outer')}</Creatives>`),
      ad: inline({ creatives: companion('inner') }),
    });
    await openPlayer(page, preroll('pre', { companionSelector: '#companions' }));
    await page.click(sel.play);

    await expect.poll(() => server.tracked).toContain('ad/impression');
    expect(server.tracked).toContain('inner/view');
    expect(server.tracked).not.toContain('outer/view');
  });

  test('a VMAP break for non-linear ads does not play a linear one (201)', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'over', offset: '00:00:00.500', tag: 'ad' }).replace('"linear"', '"nonlinear"'),
      ad: vast({ id: 'ad' }),
    });
    await playToContent(page, schedule);
    await waitForContent(page, 1.5);

    expect(server.tracked).toContain('ad/error/201');
    expect(played(server)).toEqual([]);
    expect(tracked(server, 'over/error')).toBe(1);
  });
});

test.describe('VAST — wrappers and pods', () => {
  const pod = (...ids: string[]) => ids.map((id, i) => linearAd(id, `sequence="${i + 1}"`));

  for (const [fallback, expected] of [
    ['true', ['spare/impression', 'two/impression']],
    ['false', ['two/impression']],
  ] as const) {
    test(`fallbackOnNoAd="${fallback}" on a wrapper of a pod that gives no ad`, async ({ page }) => {
      const server = await serveAds(page, {
        pre: document(
          wrapperAd('wrapper', 'empty', `fallbackOnNoAd="${fallback}"`, 'sequence="1"'),
          linearAd('two', 'sequence="2"'),
          linearAd('spare')
        ),
        empty: document(),
      });
      await playToContent(page, preroll('pre'));

      expect(played(server)).toEqual(expected);
      expect(tracked(server, 'wrapper/error/303')).toBe(1);
    });
  }

  test('only one of several stand-alone ads plays', async ({ page }) => {
    const server = await serveAds(page, { pre: document(linearAd('one'), linearAd('two')) });
    await playToContent(page, preroll('pre'));

    expect(played(server)).toEqual(['one/impression']);
  });

  test('followAdditionalWrappers="false" allows no wrapper after the next', async ({ page }) => {
    const server = await serveAds(page, {
      pre: document(wrapperAd('outer', 'inner', 'followAdditionalWrappers="false"')),
      inner: wrapper('inner', 'ad'),
      ad: inline({ media: AD_CLIP }),
    });
    await playToContent(page, preroll('pre'));

    expect(server.requested).not.toContain(`${ADS}/ad`);
    expect(played(server)).toEqual([]);
  });

  for (const [attributes, expected] of [
    ['', []],
    ['allowMultipleAds="true"', ['one/impression', 'two/impression']],
  ] as const) {
    test(`a pod behind a wrapper with [${attributes}] plays ${expected.length} ads`, async ({ page }) => {
      const server = await serveAds(page, {
        pre: document(wrapperAd('wrapper', 'pod', attributes)),
        pod: document(...pod('one', 'two')),
      });
      await playToContent(page, preroll('pre'));

      // Each ad reports the impression of the wrapper too.
      expect(played(server).filter((t) => !t.startsWith('wrapper'))).toEqual(expected);
      expect(tracked(server, 'wrapper/error/303')).toBe(expected.length ? 0 : 1);
    });
  }

  test('an ad of a category its wrapper blocks does not play (205)', async ({ page }) => {
    const server = await serveAds(page, {
      pre: wrapper('wrapper', 'ad').replace(
        '<Creatives>',
        '<BlockedAdCategories authority="iabtechlab.com">232</BlockedAdCategories><Creatives>'
      ),
      ad: inline({ ad: '<Category authority="iabtechlab.com">232</Category>' }),
    });
    await playToContent(page, preroll('pre'));

    expect([...server.tracked].sort()).toEqual(['ad/error/205', 'wrapper/error/205']);
  });

  test('the click-through and the icon closest to the ad win', async ({ page }) => {
    const parts = (
      id: string
    ) => `<Icons><Icon program="AdChoices" width="20" height="20" xPosition="right" yPosition="top">
      <StaticResource creativeType="image/png">${url(`${ADS}/banner.png?${id}`)}</StaticResource></Icon></Icons>
      <VideoClicks><ClickThrough>${url(`https://advertiser.test/${id}`)}</ClickThrough></VideoClicks>`;
    const server = await serveAds(page, {
      pre: wrapper('wrapper', 'ad').replace('</Linear>', `${parts('outer')}</Linear>`),
      ad: inline({ linear: parts('inner') }),
    });
    await openPlayer(page, preroll('pre'));
    await page.click(sel.play);
    await expect.poll(() => server.tracked).toContain('ad/impression');

    await expect(page.locator('.op-ads img[src$="?inner"]')).toBeVisible({ timeout: 2000 });
    await expect(page.locator('.op-ads img[src$="?outer"]')).toHaveCount(0);
    const popup = page.waitForEvent('popup');
    await page.locator('.op-ads video').click();
    expect((await popup).url()).toBe('https://advertiser.test/inner');
  });
});

test.describe('VAST — what is reported of an ad', () => {
  test('a VAST 2.0 ad plays', async ({ page }) => {
    const server = await serveAds(page, { pre: inline({ media: AD_CLIP }).replace('version="4.3"', 'version="2.0"') });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toEqual(['ad/impression']);
  });

  test('an impression of about:blank is ignored', async ({ page }) => {
    const server = await serveAds(page, {
      pre: inline({ media: AD_CLIP, ad: '<Impression>about:blank</Impression>' }),
    });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toEqual(['ad/impression']);
  });

  test('402: a media file that does not load in time', async ({ page }) => {
    const server = await serveAds(page, { pre: inline({ media: `${ADS}/slow.webm` }) });
    await hang(page, 'slow.webm');
    await playToContent(page, preroll('pre', { mediaLoadTimeout: 500 }));

    expect(server.tracked).toEqual(['ad/error/402']);
  });

  test('a macro the player has no value for becomes -1', async ({ page }) => {
    const server = await serveAds(page, {
      pre: inline({
        media: AD_CLIP,
        linear: `<TrackingEvents>${tracking('start', 'start/[MEDIAPLAYHEAD]/[PLAYERSIZE]/[PAGEURL]')}</TrackingEvents>`,
      }),
    });
    await playToContent(page, preroll('pre'));

    expect(server.tracked).toContain('start/-1/-1/-1');
  });

  const viewability = `<ViewableImpression>${['Viewable', 'NotViewable', 'ViewUndetermined']
    .map((name) => `<${name}>${url(`${TRACK}/${name}`)}</${name}>`)
    .join('')}</ViewableImpression>`;

  for (const [where, expected] of [
    ['on screen', 'Viewable'],
    ['off screen', 'NotViewable'],
  ] as const) {
    test(`an ad ${where} is reported as ${expected}`, async ({ page }) => {
      const server = await serveAds(page, { pre: inline({ ad: viewability }) });
      await openPlayer(page, preroll('pre'));
      await page.click(sel.play);
      if (expected === 'NotViewable')
        await page.locator('.op-player').evaluate((el: HTMLElement) => {
          el.style.transform = 'translateY(5000px)';
        });
      await waitForContent(page, 0.3);

      expect(server.tracked.filter((t) => /view/i.test(t))).toEqual([expected]);
    });
  }

  test('overlayViewDuration says how long an overlay was up', async ({ page }) => {
    const server = await serveAds(page, {
      overlay: nonLinearVast().replace(
        '<TrackingEvents>',
        `<TrackingEvents>${tracking('overlayViewDuration', 'shown/[ADPLAYHEAD]')}`
      ),
    });
    await playToContent(page, overlay);
    await expect.poll(() => server.tracked).toContain('overlay/impression');
    await page.waitForTimeout(1000);
    await page.click('.op-ads__nonlinear-close');

    await expect.poll(() => server.tracked.filter((t) => t.startsWith('shown/')).length).toBe(1);
    const shown = decodeURIComponent(server.tracked.find((t) => t.startsWith('shown/')) ?? '');
    expect(shown).toMatch(/^shown\/00:00:0[1-3]\.\d{3}$/);
  });
});

test.describe('VMAP — the kinds of breaks', () => {
  const at = '00:00:00.500';
  const both = { ad: vast({ id: 'ad' }), over: nonLinearVast() };

  test('a linear and a non-linear break at the same time both play', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'l', offset: at, tag: 'ad' }, { id: 'n', offset: at, tag: 'over' }).replace(
        'breakType="linear"\n        breakId="n"',
        'breakType="nonlinear" breakId="n"'
      ),
      ...both,
    });
    await playToContent(page, schedule);
    await expect.poll(() => played(server), { timeout: 15_000 }).toEqual(['ad/impression', 'overlay/impression']);
  });

  test('a break for linear,nonlinear takes a non-linear ad when there is no linear one', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'b', offset: at, tag: 'over' }).replace('"linear"', '"linear,nonlinear"'),
      ...both,
    });
    await playToContent(page, schedule);
    await expect.poll(() => played(server)).toEqual(['overlay/impression']);
  });

  test('ads inside the VMAP play', async ({ page }) => {
    const server = await serveAds(page, {
      schedule: vmap({ id: 'b', offset: 'start', tag: 'ad' }).replace(
        /<vmap:AdTagURI.*<\/vmap:AdTagURI>/s,
        `<vmap:VASTAdData>${inline({ media: AD_CLIP })}</vmap:VASTAdData>`
      ),
    });
    await playToContent(page, schedule);

    expect(played(server)).toEqual(['ad/impression']);
    expect(server.requested).toEqual([`${ADS}/schedule`]);
  });

  test('an empty VMAP leaves the content alone', async ({ page }) => {
    const server = await serveAds(page, { schedule: vmap() });
    await playToContent(page, schedule);

    expect(server.tracked).toEqual([]);
    expect((await eventNames(page)).filter((name) => name.startsWith('ads:'))).toEqual([]);
  });

  for (const [code, what, change] of [
    [1003, 'a break type', (xml: string) => xml.replace('"linear"', '"display"')],
    [
      1005,
      'an ad template',
      (xml: string) =>
        xml.replace(
          /<vmap:AdTagURI.*<\/vmap:AdTagURI>/s,
          '<vmap:CustomAdData templateType="own">{}</vmap:CustomAdData>'
        ),
    ],
  ] as const) {
    test(`${code}: ${what} the player does not support`, async ({ page }) => {
      const server = await serveAds(page, {
        schedule: change(vmap({ id: 'b', offset: at, tag: 'ad' })).replace('b/error', 'b/error/[ERROR_CODE]'),
        ...both,
      });
      await playToContent(page, schedule);
      await waitForContent(page, 1);

      expect(server.tracked).toEqual(['b/breakStart', `b/error/${code}`, 'b/breakEnd']);
    });
  }
});
