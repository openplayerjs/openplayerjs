/** @jest-environment jsdom */

/** What VAST 4.3 and VMAP 1.0 ask of the player. `e2e/ads-iab.spec.ts` has the same against the real libraries. */

import { adImages, adVideo, flush, holdImages, linearVast, nonLinearVast, setupAds } from './mocks/harness';
import { clientInstances, trackerInstances, vastGetMock, vastParseMock } from './mocks/vast-client';
import VMAP from './mocks/vmap';

const TAG = 'https://ads.test/tag';
const preroll = { breaks: [{ id: 'pre', at: 'preroll' as const, source: { type: 'VAST' as const, src: TAG } }] };
const vmapMock = VMAP as unknown as { __breaks: unknown[] };

let pixels: string[] = [];
let srcSetter: jest.SpyInstance;

beforeEach(() => {
  pixels = [];
  srcSetter = jest.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (
    this: HTMLImageElement,
    url: string
  ) {
    if (!this.isConnected) pixels.push(url);
    this.setAttribute('src', url);
  });
  trackerInstances.length = 0;
  clientInstances.length = 0;
  vastGetMock.mockReset();
  vastGetMock.mockImplementation(async () => linearVast());
  vastParseMock.mockReset();
  vmapMock.__breaks = [];
});
afterEach(() => {
  srcSetter.mockRestore();
  holdImages(false);
  document.body.innerHTML = '';
});

const start = async (config: Parameters<typeof setupAds>[0]) => {
  const t = setupAds(config);
  t.bus.emit('cmd:play');
  await flush();
  return t;
};
const tracker = () => trackerInstances[trackerInstances.length - 1];

describe('VMAP', () => {
  const adBreak = (
    offset: string,
    attributes = '',
    source = `<v:AdTagURI>${TAG}</v:AdTagURI>`,
    sourceAttributes = ''
  ) =>
    `<v:AdBreak timeOffset="${offset}" breakId="b" breakType="linear" ${attributes}>
      ${source && `<v:AdSource ${sourceAttributes}>${source}</v:AdSource>`}<v:TrackingEvents>
      ${['breakStart', 'breakEnd', 'error'].map((e) => `<v:Tracking event="${e}">https://t.test/${e}/[ERRORCODE]</v:Tracking>`).join('')}
      </v:TrackingEvents></v:AdBreak>`;
  const withVmap = async (...breaks: string[]) => {
    const src = `<v:VMAP xmlns:v="http://www.iab.net/videosuite/vmap" version="1.0">${breaks.join('')}</v:VMAP>`;
    const t = await start({ sources: [{ type: 'VMAP', src }] });
    return { ...t, tracked: () => pixels.map((p) => /t\.test\/(\w+)/.exec(p)?.[1]).filter(Boolean) };
  };

  test('breakStart and breakEnd are sent around the ads', async () => {
    const t = await withVmap(adBreak('start'));
    expect(t.tracked()).toEqual(['breakStart']);
    await t.endAd();
    expect(t.tracked()).toEqual(['breakStart', 'breakEnd']);
  });

  test('a break whose ads fail sends error', async () => {
    vastGetMock.mockRejectedValue(new Error('no ad'));
    const t = await withVmap(adBreak('start'));
    expect(t.tracked()).toEqual(['breakStart', 'error', 'breakEnd']);
    expect(pixels).toContain('https://t.test/error/900');
  });

  test.each([
    ['00:00:05', 4, 5],
    ['50%', 49, 50],
    ['start', undefined, 0],
  ])('a break at %s without an ad source is reported there, once', async (offset, before, at) => {
    const t = await withVmap(adBreak(offset, '', ''));
    Object.defineProperty(t.media, 'duration', { value: 100, configurable: true });
    if (before !== undefined) await t.contentAt(before);
    if (before !== undefined) expect(t.tracked()).toEqual([]);
    await t.contentAt(at);
    await t.contentAt(at + 1);
    expect(t.tracked()).toEqual(['breakStart', 'breakEnd']);
    expect(vastGetMock).not.toHaveBeenCalled();
  });

  test('a break at the end without an ad source is reported at the end', async () => {
    const t = await withVmap(adBreak('end', '', ''));
    await t.contentAt(30);
    expect(t.tracked()).toEqual([]);
    await t.endContent();
    expect(t.tracked()).toEqual(['breakStart', 'breakEnd']);
  });

  test('repeatAfter: the break is due again after that much content, without catching up on what was skipped', async () => {
    const t = await withVmap(adBreak('00:00:10', 'repeatAfter="00:00:10"'));
    Object.defineProperty(t.media, 'duration', { value: 100, configurable: true });
    const starts = () => t.payloads('ads:break:start').length;
    await t.contentAt(10);
    await t.endAd();
    expect(starts()).toBe(1);
    await t.contentAt(19);
    expect(starts()).toBe(1);
    await t.contentAt(20);
    await t.endAd();
    expect(starts()).toBe(2);

    await t.contentAt(75);
    await t.endAd();
    expect(starts()).toBe(3);
    await t.contentAt(76);
    expect(starts()).toBe(3);
    await t.contentAt(80);
    expect(starts()).toBe(4);
    const ids = t.payloads('ads:break:start').map((p) => (p as { id: string }).id);
    expect(new Set(ids).size).toBe(4);
  });

  test.each(['start', '0%', ''])('repeatAfter: a break at [%s] is repeated from there', async (offset) => {
    const t = await withVmap(adBreak(offset, 'repeatAfter="00:00:10"'));
    Object.defineProperty(t.media, 'duration', { value: 100, configurable: true });
    await t.contentAt(0);
    await t.endAd();
    await t.contentAt(9);
    expect(t.payloads('ads:break:start')).toHaveLength(1);
    await t.contentAt(10);
    expect(t.payloads('ads:break:start')).toHaveLength(2);
  });

  test('repeatAfter: a post-roll is not repeated', async () => {
    const t = await withVmap(adBreak('end', 'repeatAfter="00:00:10"'));
    await t.endContent();
    await t.endAd();
    await t.contentAt(70);
    expect(t.payloads('ads:break:start')).toHaveLength(1);
  });

  test('repeatAfter: no break at or after the end', async () => {
    const t = await withVmap(adBreak('00:00:10', 'repeatAfter="00:00:50"'));
    Object.defineProperty(t.media, 'duration', { value: 60, configurable: true });
    await t.contentAt(10);
    await t.endAd();
    await t.contentAt(60);
    expect(t.payloads('ads:break:start')).toHaveLength(1);
  });

  test.each([
    ['', 2],
    ['allowMultipleAds="true"', 2],
    ['allowMultipleAds="1"', 2],
    ['allowMultipleAds="false"', 1],
    ['allowMultipleAds="0"', 1],
  ])('a pod of two with [%s] plays %i', async (attribute, count) => {
    const pod = { ads: [...linearVast('https://ads.test/1.mp4').ads, ...linearVast('https://ads.test/2.mp4').ads] };
    vastGetMock.mockResolvedValue(pod);
    const t = await withVmap(adBreak('start', '', undefined, attribute));
    await t.endAd();
    await t.endAd();
    expect(t.payloads('ads:ad:start')).toHaveLength(count);
  });

  test('allowMultipleAds="false" keeps one non-linear ad', async () => {
    vastGetMock.mockResolvedValue({ ads: [...nonLinearVast().ads, ...nonLinearVast().ads] });
    const t = await withVmap(adBreak('start', '', undefined, 'allowMultipleAds="false"'));
    expect(t.payloads('ads:ad:start')).toHaveLength(1);
  });

  test.each(['false', '0'])('followRedirects="%s" asks vast-client to follow no wrapper', async (value) => {
    await withVmap(adBreak('start', '', undefined, `followRedirects="${value}"`));
    expect(vastGetMock).toHaveBeenCalledWith(TAG, { wrapperLimit: 1 });
  });

  test('the trackers of an inline ad are not taken for those of the break', async () => {
    const vast = `<VAST version="3.0"><Ad><InLine><Creatives><Creative><Linear><TrackingEvents>
      <Tracking event="breakStart">https://t.test/wrong</Tracking></TrackingEvents></Linear></Creative></Creatives></InLine></Ad></VAST>`;
    vastParseMock.mockResolvedValue(linearVast());
    const t = await withVmap(adBreak('start', '', `<v:VASTAdData>${vast}</v:VASTAdData>`));
    expect(t.tracked()).toEqual(['breakStart']);
  });
});

describe('Ad requests', () => {
  type Parser = { emit(event: string, payload: unknown): void };
  const parser = () => clientInstances[clientInstances.length - 1].getParser() as Parser;

  test('macros are replaced for wrappers too, and in a tag with encoded brackets', async () => {
    await start(preroll);
    const [client] = clientInstances.filter((c) => c.addURLTemplateFilter.mock.calls.length);
    const filter = client.addURLTemplateFilter.mock.calls[0][0] as (url: string) => string;
    for (const url of [
      'https://w.test/?c=[CACHEBUSTING]&t=[TIMESTAMP]',
      'https://w.test/?c=%5BCACHEBUSTING%5D&t=%5BTIMESTAMP%5D',
    ])
      expect(decodeURIComponent(filter(url))).toMatch(/^https:\/\/w\.test\/\?c=\d{8}&t=\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    expect(filter('https://w.test/?x=[OTHER]')).toBe('https://w.test/?x=[OTHER]');
  });

  test('a response without an ad is not requested a second time', async () => {
    const fetchMock = jest.fn();
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
    vastGetMock.mockImplementation(async () => {
      parser().emit('VAST-resolved', { wrapperDepth: 0, wrapperChainId: 0, rawXml: '<VAST version="4.3"/>' });
      return { ads: [] };
    });
    const t = await start(preroll);
    expect(t.payloads('ads:error')).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('301 is sent once to each wrapper of a chain that timed out, and to no other', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      const ad = (id: string) => ({ errorURLTemplates: [`https://t.test/${id}/[ERRORCODE]`] });
      const outer = ad('outer');
      vastGetMock.mockImplementation(() => {
        const p = parser();
        p.emit('VAST-resolving', { wrapperDepth: 0, wrapperChainId: 0, wrapperAd: null });
        p.emit('VAST-resolved', { wrapperDepth: 0, wrapperChainId: 0, rawXml: '' });
        p.emit('VAST-resolving', { wrapperDepth: 1, wrapperChainId: 0, wrapperAd: outer });
        p.emit('VAST-resolved', { wrapperDepth: 1, wrapperChainId: 0, rawXml: '' });
        p.emit('VAST-resolving', { wrapperDepth: 2, wrapperChainId: 0, wrapperAd: ad('inner') });
        p.emit('VAST-resolving', { wrapperDepth: 1, wrapperChainId: 1, wrapperAd: ad('answered') });
        p.emit('VAST-resolved', { wrapperDepth: 1, wrapperChainId: 1, rawXml: '' });
        return new Promise(() => undefined);
      });
      const t = await start({ ...preroll, adRequestTimeout: 1000 });
      expect(pixels).toEqual([]);
      jest.advanceTimersByTime(1000);
      await flush();
      expect(pixels).toEqual(['https://t.test/outer/301', 'https://t.test/inner/301']);
      // Nothing left for vast-client to report when the request fails later.
      expect(outer.errorURLTemplates).toEqual([]);
      expect(t.payloads('ads:error')).toEqual([expect.objectContaining({ reason: 'timeout' })]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a pre-roll comes before content that starts further in, but not into content that has played', async () => {
    const t = setupAds(preroll);
    t.media.currentTime = 30;
    t.bus.emit('cmd:play');
    await flush();
    expect(adVideo()).not.toBeNull();

    const late = setupAds(preroll);
    Object.defineProperty(late.media, 'paused', { value: false, configurable: true });
    late.bus.emit('playing');
    late.media.currentTime = 30;
    late.bus.emit('cmd:play');
    await flush();
    expect(adVideo()).toBeNull();
  });
});

describe('Tracking of a linear ad', () => {
  test('loaded is sent once, before the impression', async () => {
    await start(preroll);
    const { load, trackImpression } = tracker();
    expect(load).not.toHaveBeenCalled();
    adVideo()!.dispatchEvent(new Event('loadeddata'));
    adVideo()!.dispatchEvent(new Event('playing'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.invocationCallOrder[0]).toBeLessThan(trackImpression.mock.invocationCallOrder[0]);
  });

  test('a verification script that cannot run is reported with reason 2', async () => {
    const vast = linearVast();
    const urls = ['https://t.test/not-executed/[REASON]'];
    Object.assign(vast.ads[0], {
      adVerifications: [{ vendor: 'a', trackingEvents: { verificationNotExecuted: urls } }, { vendor: 'b' }],
    });
    vastGetMock.mockResolvedValue(vast);
    await start(preroll);
    expect(tracker().trackURLs.mock.calls).toEqual([[urls, { REASON: 2 }]]);
  });
});

describe('Non-linear ads', () => {
  const withNonLinear = (nonLinear: Record<string, unknown>) => {
    vastGetMock.mockResolvedValue({ ads: [{ id: 'n', creatives: [{ type: 'nonlinear', variations: [nonLinear] }] }] });
    holdImages(true);
    return start({ breaks: [{ at: 'preroll', source: { type: 'NONLINEAR', src: TAG } }] });
  };

  test('an image is an impression once it has loaded', async () => {
    const t = await withNonLinear({ staticResource: 'https://ads.test/b.png' });
    expect(tracker().trackImpression).not.toHaveBeenCalled();
    adImages()[0].dispatchEvent(new Event('load'));
    expect(tracker().trackImpression).toHaveBeenCalledTimes(1);
    expect(t.payloads('ads:impression')).toHaveLength(1);
  });

  test('502: an image that does not load is taken down, and is no impression', async () => {
    const t = await withNonLinear({ staticResource: 'https://ads.test/b.png' });
    adImages()[0].dispatchEvent(new Event('error'));
    expect(tracker().error.mock.calls).toEqual([[{ ERRORCODE: '502' }]]);
    expect(adImages()).toHaveLength(0);
    expect(t.payloads('ads:impression')).toHaveLength(0);
    expect(t.payloads('ads:error')).toEqual([expect.objectContaining({ reason: 'media_error' })]);
  });

  test('an image that loads after its ad was replaced is no impression', async () => {
    const t = await withNonLinear({ staticResource: 'https://ads.test/b.png' });
    const [img] = adImages();
    const [first] = trackerInstances;
    t.bus.emit('source:set', 'next.mp4');
    img.dispatchEvent(new Event('load'));
    expect(first.trackImpression).not.toHaveBeenCalled();
  });

  test('503: nothing the player can display', async () => {
    (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({
      ok: true,
      text: async () => '<VAST/>',
    }));
    await withNonLinear({ staticResource: 'https://ads.test/b.swf', type: 'application/x-shockwave-flash' });
    expect(trackerInstances.flatMap((t) => t.error.mock.calls)).toEqual([[{ ERRORCODE: '503' }]]);
  });
});

describe('Beside a linear ad', () => {
  const companion = { staticResources: [{ url: 'https://ads.test/c.js', creativeType: 'text/javascript' }] };

  test.each([
    ['an iframe', { iframeResources: ['https://ads.test/c.html'] }, 'iframe'],
    ['HTML', { htmlResources: ['<b>Buy</b>'] }, 'b'],
    [
      'another image',
      { staticResources: [...companion.staticResources, { url: 'https://ads.test/c.png', creativeType: 'image/png' }] },
      'img',
    ],
  ])('a companion with a script and %s shows the latter', async (_what, alternative, selector) => {
    const vast = linearVast();
    (vast.ads[0].creatives as unknown[]).push({ type: 'companion', variations: [{ ...companion, ...alternative }] });
    vastGetMock.mockResolvedValue(vast);
    const companionContainer = document.createElement('div');
    await start({ ...preroll, companionContainer });
    expect(companionContainer.querySelectorAll(selector)).toHaveLength(1);
    expect(companionContainer.querySelector('img[src$=".js"]')).toBeNull();
  });

  const icon = {
    program: 'AdChoices',
    width: 20,
    height: 20,
    xPosition: 'right',
    yPosition: 5,
    offset: -1,
    duration: -1,
    altText: 'Why this ad?',
    staticResource: 'https://ads.test/i.png',
    type: 'image/png',
    iconViewTrackingURLTemplate: 'https://t.test/view',
  };
  const shown = () => [...document.querySelectorAll<HTMLElement>('.op-ads .op-ads__icon')];
  const at = (time: number) => {
    adVideo()!.currentTime = time;
    adVideo()!.dispatchEvent(new Event('timeupdate'));
  };

  test('an icon shows from the first frame, one per program, and its view is tracked once it loads', async () => {
    vastGetMock.mockResolvedValue(linearVast(undefined, { icons: [icon, { ...icon, altText: 'wrapper' }] }));
    const t = await start(preroll);
    expect(shown()).toHaveLength(0);
    adVideo()!.dispatchEvent(new Event('playing'));
    const [el] = shown();
    expect(shown()).toHaveLength(1);
    expect(el.tagName).toBe('DIV');
    expect([el.style.right, el.style.top, el.style.width]).toEqual(['0px', '5px', '20px']);
    const img = el.querySelector('img')!;
    expect(img.alt).toBe('Why this ad?');
    expect(tracker().trackURLs).not.toHaveBeenCalled();
    img.dispatchEvent(new Event('load'));
    at(1);
    expect(tracker().trackURLs.mock.calls).toEqual([[['https://t.test/view']]]);
    await t.endAd();
    expect(shown()).toHaveLength(0);
  });

  test.each([
    [
      { xPosition: 'left', yPosition: 'top' },
      { left: '0px', top: '0px', right: '', bottom: '' },
    ],
    [
      { xPosition: 'right', yPosition: 'bottom' },
      { left: '', top: '', right: '0px', bottom: '0px' },
    ],
    [
      { xPosition: 12, yPosition: 34 },
      { left: '12px', top: '34px', right: '', bottom: '' },
    ],
  ])('an icon is placed at %j', async (position, expected) => {
    vastGetMock.mockResolvedValue(linearVast(undefined, { icons: [{ ...icon, ...position }] }));
    await start(preroll);
    at(0);
    const { left, top, right, bottom } = shown()[0].style;
    expect({ left, top, right, bottom }).toEqual(expected);
  });

  test('icons without a program are all shown; without a size, text or trackers they do without', async () => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    const bare = { offset: -1, duration: -1, iconClickThroughURLTemplate: 'https://choices.test/' };
    const icons = [
      { ...bare, iframeResource: 'https://ads.test/i.html' },
      { ...bare, iframeResource: 'https://ads.test/j.html', hoverText: 'About', iconClickThroughURLTemplate: null },
    ];
    vastGetMock.mockResolvedValue(linearVast(undefined, { icons }));
    await start(preroll);
    at(0);
    const [first, second] = shown();
    expect([first.getAttribute('aria-label'), first.style.width, first.style.height]).toEqual([null, '', '']);
    expect([second.title, second.querySelector('iframe')!.title]).toEqual(['About', 'About']);
    first.click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(tracker().trackURLs).not.toHaveBeenCalled();
    open.mockRestore();
  });

  test('an icon keeps to its offset and duration', async () => {
    const html = { ...icon, staticResource: null, htmlResource: '<i>i</i>', offset: 2, duration: 3 };
    vastGetMock.mockResolvedValue(linearVast(undefined, { icons: [html] }));
    await start(preroll);
    const counts = [0, 2, 4, 5, 3].map((time) => {
      at(time);
      return shown().length;
    });
    expect(counts).toEqual([0, 1, 1, 0, 1]);
    expect(tracker().trackURLs).toHaveBeenCalledTimes(1);
  });

  test('an icon with a page to open is a button that tracks its clicks, not those of the ad', async () => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    const clickable = {
      ...icon,
      iconClickThroughURLTemplate: 'https://choices.test/',
      iconClickTrackingURLTemplates: [{ id: null, url: 'https://t.test/click' }],
    };
    vastGetMock.mockResolvedValue(linearVast(undefined, { icons: [clickable] }));
    await start(preroll);
    adVideo()!.dispatchEvent(new Event('playing'));
    const button = shown()[0] as HTMLButtonElement;
    expect([button.tagName, button.type, button.getAttribute('aria-label')]).toEqual([
      'BUTTON',
      'button',
      'Why this ad?',
    ]);
    button.click();
    expect(open).toHaveBeenCalledWith('https://choices.test/', '_blank', 'noopener,noreferrer');
    expect(tracker().trackURLs).toHaveBeenLastCalledWith(['https://t.test/click']);
    expect(tracker().click).not.toHaveBeenCalled();
    open.mockRestore();
  });
});
