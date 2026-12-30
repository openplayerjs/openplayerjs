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

  test('breakEnd of a non-linear break waits until its ad is gone; the content does not', async () => {
    jest.useFakeTimers();
    try {
      vastGetMock.mockImplementation(async () => nonLinearVast());
      const t = await withVmap(adBreak('start').replace('"linear"', '"nonlinear"'));
      expect(document.querySelector('.op-ads__nonlinear-item')).not.toBeNull();
      expect(t.tracked()).toEqual(['breakStart']);
      expect(t.payloads('ads:break:end')).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(document.querySelector('.op-ads__nonlinear-item')).toBeNull();
      expect(t.tracked()).toEqual(['breakStart', 'breakEnd']);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a break whose ads fail sends error', async () => {
    vastGetMock.mockRejectedValue(new Error('no ad'));
    const t = await withVmap(adBreak('start'));
    expect(t.tracked()).toEqual(['breakStart', 'error', 'breakEnd']);
    // VMAP's code for a response that could not be retrieved.
    expect(pixels).toContain('https://t.test/error/1008');
  });

  const withErrorMacros = () =>
    withVmap(adBreak('start').replaceAll('[ERRORCODE]', '[ERROR_CODE]/[ERROR_MESSAGE]')).then((t) => ({
      ...t,
      errors: () => pixels.filter((p) => p.includes('/error/')),
    }));

  test('[ERROR_CODE] and [ERROR_MESSAGE] are those of the ad, encoded', async () => {
    const t = await withErrorMacros();
    adVideo()!.dispatchEvent(new Event('error'));
    await flush();
    expect(t.errors()).toEqual(['https://t.test/error/405/Ad%20media%20failed']);
  });

  test('the error of one ad of a pod is reported, though the other plays', async () => {
    const pod = { ads: [...linearVast('https://ads.test/1.mp4').ads, ...linearVast('https://ads.test/2.mp4').ads] };
    vastGetMock.mockResolvedValue(pod);
    const t = await withErrorMacros();
    adVideo()!.dispatchEvent(new Event('error'));
    await flush();
    expect(t.errors()).toHaveLength(1);
    await t.endAd();
    expect(t.tracked()).toEqual(['breakStart', 'error', 'breakEnd']);
  });

  test('each error of a break is reported, with the code its ad got', async () => {
    const bad = {
      creatives: [{ mediaFiles: [{ type: 'application/x-shockwave-flash', fileURL: 'https://ads.test/a.swf' }] }],
    };
    vastGetMock.mockResolvedValue({
      ads: [bad, ...linearVast('https://ads.test/1.mp4').ads, ...linearVast('https://ads.test/2.mp4').ads],
    });
    const t = await withErrorMacros();
    for (let i = 0; i < 2; i++) {
      adVideo()!.dispatchEvent(new Event('error'));
      await flush();
    }
    expect(t.errors().map((e) => e.split('/')[4])).toEqual(['403', '405', '405']);
  });

  test.each([
    ['no ads', [], '303'],
    [
      'only unsupported media',
      [{ creatives: [{ mediaFiles: [{ type: 'application/x-shockwave-flash', fileURL: 'https://ads.test/a.swf' }] }] }],
      '403',
    ],
  ])('a response with %s is one error, with the code of VAST', async (_what, ads, code) => {
    (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({
      ok: true,
      text: async () => '<VAST/>',
    }));
    vastGetMock.mockResolvedValue({ ads });
    const t = await withErrorMacros();
    expect(t.errors().map((e) => e.split('/')[4])).toEqual([code]);
    expect(t.payloads('ads:error')).toHaveLength(1);
  });

  test('an ad the page starts itself is no part of the break before it', async () => {
    const t = await withErrorMacros();
    await t.endAd();
    void t.plugin.playAds('https://ads.test/other');
    await flush();
    adVideo()!.dispatchEvent(new Event('error'));
    await flush();
    expect(t.payloads('ads:error')).toHaveLength(1);
    expect(t.errors()).toHaveLength(0);
  });

  test.each(['00:00:00', '0%'])('a break at %s is a pre-roll', async (offset) => {
    const t = await withVmap(adBreak(offset));
    expect(adVideo()).not.toBeNull();
    expect(t.payloads('ads:break:start')).toEqual([expect.objectContaining({ kind: 'preroll', at: 'preroll' })]);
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
    expect(vastGetMock).toHaveBeenCalledWith(TAG, expect.objectContaining({ wrapperLimit: 1 }));
  });

  test('a break for non-linear ads takes no linear one (201)', async () => {
    const t = await withVmap(adBreak('start').replace('"linear"', '"nonlinear"'));
    expect(adVideo()).toBeFalsy();
    expect(trackerInstances.flatMap((i) => i.error.mock.calls)).toEqual([[{ ERRORCODE: '201' }]]);
    expect(t.tracked()).toEqual(['breakStart', 'error', 'breakEnd']);
    expect(pixels).toContain('https://t.test/error/201');
  });

  test('a break for either type takes a linear ad when it is all there is', async () => {
    await withVmap(adBreak('start').replace('"linear"', '"nonlinear,linear"'));
    expect(adVideo()).toBeTruthy();
  });

  test('the trackers of an inline ad are not taken for those of the break', async () => {
    const vast = `<VAST version="3.0"><Ad><InLine><Creatives><Creative><Linear><TrackingEvents>
      <Tracking event="breakStart">https://t.test/wrong</Tracking></TrackingEvents></Linear></Creative></Creatives></InLine></Ad></VAST>`;
    vastParseMock.mockResolvedValue(linearVast());
    const t = await withVmap(adBreak('start', '', `<v:VASTAdData>${vast}</v:VASTAdData>`));
    expect(t.tracked()).toEqual(['breakStart']);
  });
});

describe('Stand-alone ads next to a pod', () => {
  const vast = (id: string) => linearVast(`https://ads.test/${id}.mp4`);
  const withSpares = async (...spares: string[]) => {
    vastGetMock.mockImplementation(async () => {
      clientInstances[clientInstances.length - 1].remaining = spares.flatMap((id) => vast(id).ads);
      return { ads: [...vast('pod1').ads, ...vast('pod2').ads] };
    });
    const t = await start(preroll);
    const playing = () => /(\w+)\.mp4/.exec(adVideo()?.innerHTML || adVideo()?.src || '')?.[1];
    const fail = async () => {
      adVideo()!.dispatchEvent(new Event('error'));
      await flush();
    };
    return { ...t, playing, fail };
  };

  test('they are left out when the pod plays', async () => {
    const t = await withSpares('spare');
    await t.endAd();
    expect(t.playing()).toBe('pod2');
    await t.endAd();
    expect(adVideo()).toBeNull();
  });

  test('each stands in for an ad that failed, before the next one of the pod', async () => {
    const t = await withSpares('spare1', 'spare2');
    await t.fail();
    expect(t.playing()).toBe('spare1');
    await t.fail();
    expect(t.playing()).toBe('spare2');
    await t.fail();
    expect(t.playing()).toBe('pod2');
  });

  const unsupported = (id: string, sequence?: number) => ({
    id,
    sequence,
    creatives: [{ mediaFiles: [{ type: 'application/x-shockwave-flash', fileURL: `https://ads.test/${id}.swf` }] }],
  });

  test('one takes the place of an ad without supported media (403), and is itself passed over without any', async () => {
    vastGetMock.mockImplementation(async () => {
      clientInstances[clientInstances.length - 1].remaining = [unsupported('spare1'), ...vast('spare2').ads];
      const [first, last] = [...vast('pod1').ads, ...vast('pod3').ads];
      return { ads: [{ ...first, sequence: 1 }, unsupported('pod2', 2), { ...last, sequence: 3 }] };
    });
    const t = await start(preroll);
    const played: (string | undefined)[] = [];
    while (adVideo()) {
      played.push(/(\w+)\.mp4/.exec(adVideo()!.src)?.[1]);
      await t.endAd();
    }
    expect(played).toEqual(['pod1', 'spare2', 'pod3']);
    expect(trackerInstances.flatMap((i) => i.error.mock.calls)).toEqual([
      [{ ERRORCODE: '403' }],
      [{ ERRORCODE: '403' }],
    ]);
  });

  test('the next one plays, tracked, when the first gives no ad', async () => {
    vastGetMock.mockImplementation(async () => {
      clientInstances[clientInstances.length - 1].remaining = [unsupported('spare1'), ...vast('spare2').ads];
      return { ads: [] };
    });
    await start(preroll);
    expect(adVideo()!.src).toContain('spare2.mp4');
    adVideo()!.dispatchEvent(new Event('playing'));
    expect(tracker().trackImpression).toHaveBeenCalledTimes(1);
  });

  test('they are kept back from VAST given as text', async () => {
    vastParseMock.mockResolvedValue(linearVast());
    await start({ breaks: [{ id: 'pre', at: 'preroll', source: { type: 'VAST', src: '<VAST version="4.3"/>' } }] });
    expect(vastParseMock.mock.calls[0][1]).toMatchObject({ resolveAll: false });
  });

  test('one that cannot be resolved is skipped', async () => {
    const t = await withSpares('spare');
    const client = clientInstances[clientInstances.length - 1];
    client.getNextAds.mockImplementation(async () => {
      client.remaining.shift();
      throw new Error('no');
    });
    await t.fail();
    expect(t.playing()).toBe('pod2');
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

describe('Macros in an ad request', () => {
  const at = (kind: 'preroll' | 'postroll' | number) => ({
    breaks: [{ id: 'b', at: kind, source: { type: 'VAST' as const, src: TAG } }],
  });
  const filled = async (url: string, config: Parameters<typeof setupAds>[0] = at('preroll')) => {
    await start(config);
    const filter = clientInstances.at(-1)!.addURLTemplateFilter.mock.calls[0][0] as (url: string) => string;
    return filter(`https://ads.test/?${url}`).slice('https://ads.test/?'.length);
  };

  test('those the player knows get their value', async () => {
    expect(await filled('[BREAKPOSITION]&[PAGEURL]&[DOMAIN]&[SERVERSIDE]&[MEDIAPLAYHEAD]&[ADTYPE]')).toBe(
      `1&${encodeURIComponent(location.href.split('#')[0])}&${location.hostname}&0&00%3A00%3A00.000&video`
    );
    expect(await filled('[VASTVERSIONS]')).toBe('2,3,5,6,7,8,11,12,13,14,15,16');
    expect(await filled('%5BAPIFRAMEWORKS%5D')).toBe('8,9');
  });

  test('the others that VAST has become -1, unknown', async () => {
    expect(await filled('ip=[DEVICEIP]&ifa=[IFA]&at=[LATLONG]&size=[PLAYERSIZE]')).toBe('ip=-1&ifa=-1&at=-1&size=-1');
  });

  test('what VAST does not name is left as it is', async () => {
    expect(await filled('ids[]=1&x=[custom]&y=[toString]&z=[constructor]')).toBe(
      'ids[]=1&x=[custom]&y=[toString]&z=[constructor]'
    );
  });
});

describe('Interactive creatives that cannot run', () => {
  const interactive = (apiFramework: string, fileURL = 'https://ads.test/i.html') => {
    const vast = linearVast();
    Object.assign(vast.ads[0].creatives[0], { interactiveCreativeFile: { apiFramework, fileURL } });
    vastGetMock.mockResolvedValue(vast);
  };
  const errors = () => tracker().error.mock.calls;

  test('409: a framework the player does not have; the video plays', async () => {
    interactive('VPAID');
    const t = await start(preroll);
    expect(errors()).toEqual([[{ ERRORCODE: '409' }]]);
    expect(adVideo()).not.toBeNull();
    expect(t.payloads('ads:error')).toEqual([]);
  });

  test('409: a SIMID file that never answers is reported once, when the video has ended', async () => {
    interactive('SIMID');
    await start(preroll);
    const video = adVideo()!;
    video.dispatchEvent(new Event('playing'));
    // Until then it may still join in.
    expect(errors()).toEqual([]);
    video.dispatchEvent(new Event('ended'));
    video.dispatchEvent(new Event('ended'));
    expect(errors()).toEqual([[{ ERRORCODE: '409' }]]);
  });

  test('a SIMID file that joins in late is no error', async () => {
    interactive('SIMID');
    await start(preroll);
    const iframe = document.querySelector<HTMLIFrameElement>('.op-ads__simid iframe')!;
    const data = { sessionId: 's', messageId: 0, timestamp: 1, type: 'createSession', args: {} };
    window.dispatchEvent(new MessageEvent('message', { data, source: iframe.contentWindow }));
    adVideo()!.dispatchEvent(new Event('ended'));
    expect(errors()).toEqual([]);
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

  test('an ad the browser only starts without sound is not reported as muted, even after a click', async () => {
    const play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (
      this: HTMLMediaElement
    ) {
      if (!this.muted) throw new DOMException('blocked', 'NotAllowedError');
    });
    const t = setupAds(preroll, { userInteracted: true });
    t.bus.emit('cmd:play');
    await flush();
    play.mockRestore();
    const v = adVideo()!;
    const setMuted = (muted: boolean) => {
      v.muted = muted;
      v.volume = muted ? 0 : 1;
      v.dispatchEvent(new Event('volumechange'));
    };
    expect(v.muted).toBe(true);
    v.dispatchEvent(new Event('volumechange'));
    expect(tracker().track).not.toHaveBeenCalledWith('mute');
    expect(t.payloads('ads:mute')).toHaveLength(0);

    // From here on it is the viewer.
    setMuted(false);
    expect(t.payloads('ads:unmute')).toHaveLength(1);
    setMuted(true);
    expect(tracker().track).toHaveBeenCalledWith('mute');
    expect(t.payloads('ads:mute')).toHaveLength(1);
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

  test('its verification scripts, which never run, are reported with reason 2', async () => {
    const urls = ['https://t.test/not-executed/[REASON]'];
    const [ad] = nonLinearVast().ads;
    vastGetMock.mockResolvedValue({
      ads: [{ ...ad, adVerifications: [{ trackingEvents: { verificationNotExecuted: urls } }] }],
    });
    await start({ breaks: [{ at: 'preroll', source: { type: 'NONLINEAR', src: TAG } }] });
    expect(tracker().trackURLs.mock.calls).toContainEqual([urls, { REASON: 2 }]);
  });

  describe('scaling with the player', () => {
    let resize: () => void;
    let size = [640, 360];
    const sizeOf = () => {
      const { width, height } = document.querySelector<HTMLElement>('.op-ads__nonlinear-item > img')!.style;
      return [width, height];
    };
    const resizeTo = (...to: number[]) => {
      size = to;
      resize();
    };
    beforeEach(() => {
      size = [640, 360];
      Object.assign(globalThis, {
        ResizeObserver: class {
          constructor(callback: () => void) {
            resize = callback;
          }
          observe() {
            resize();
          }
          disconnect() {
            resize = () => undefined;
          }
        },
      });
      jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size[0]);
      jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size[1]);
    });
    afterEach(() => {
      jest.restoreAllMocks();
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    });
    const ad = { staticResource: 'https://ads.test/b.png', width: '320', height: '50' };

    test('a scalable ad grows and shrinks with it, and keeps its proportions', async () => {
      await withNonLinear({ ...ad, scalable: true, maintainAspectRatio: false });
      expect(sizeOf()).toEqual(['320px', 'auto']);
      resizeTo(1280, 1000);
      expect(sizeOf()).toEqual(['640px', 'auto']);
      resizeTo(320, 180);
      expect(sizeOf()).toEqual(['160px', 'auto']);
    });

    test('one that is not scalable, or has no size, does not', async () => {
      await withNonLinear({ ...ad, scalable: false });
      expect(sizeOf()).toEqual(['', 'auto']);
      document.body.innerHTML = '';
      await withNonLinear({ ...ad, scalable: true, width: null });
      expect(sizeOf()).toEqual(['', 'auto']);
    });
  });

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

  const image = { staticResources: [{ url: 'https://ads.test/c.png', creativeType: 'image/png' }] };

  test.each([
    ['all', [image, companion], true, false],
    ['all', [image, image], true, true],
    ['all', [image], false, false],
    ['any', [image, companion], true, true],
    ['any', [companion], true, false],
    ['any', [image], false, false],
    ['none', [companion], false, true],
    [null, [companion], false, true],
  ])('required="%s" with companions %j, room for them: %s, plays: %s', async (required, variations, room, plays) => {
    const vast = linearVast();
    (vast.ads[0].creatives as unknown[]).push({ type: 'companion', required, variations });
    vastGetMock.mockResolvedValue(vast);
    const t = await start({ ...preroll, ...(room && { companionContainer: document.createElement('div') }) });
    expect(!!adVideo()).toBe(plays);
    expect(tracker().error.mock.calls).toEqual(plays ? [] : [[{ ERRORCODE: '602' }]]);
    expect(t.payloads('ads:error')).toHaveLength(plays ? 0 : 1);
    if (!plays) expect(tracker().trackImpression).not.toHaveBeenCalled();
  });

  const withCompanions = async (variations: unknown[], config: Record<string, unknown> = {}) => {
    const vast = linearVast();
    (vast.ads[0].creatives as unknown[]).push({ type: 'companion', variations });
    vastGetMock.mockResolvedValue(vast);
    const companionContainer = document.createElement('div');
    await start({ ...preroll, companionContainer, ...config });
    return companionContainer;
  };
  const codes = () => tracker().error.mock.calls.map(([macros]) => (macros as { ERRORCODE: string }).ERRORCODE);

  test('the image of a companion has the AltText of the ad', async () => {
    const container = await withCompanions([{ ...image, altText: 'Buy now' }, image]);
    expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('alt'))).toEqual(['Buy now', '']);
  });

  test('604: companions in no supported format are reported once, and the ad plays', async () => {
    await withCompanions([companion, companion, image]);
    expect(codes()).toEqual(['604']);
    expect(adVideo()).not.toBeNull();
  });

  test('603: a companion whose image does not load is reported, and the ad plays', async () => {
    const container = await withCompanions([image]);
    container.querySelector('img')!.dispatchEvent(new Event('error'));
    expect(codes()).toEqual(['603']);
    expect(adVideo()).not.toBeNull();
  });

  test('companionSlots puts each companion where its adSlotId says, and the others in the container', async () => {
    // Outside the body, which the harness replaces.
    const top = document.documentElement.appendChild(document.createElement('div'));
    top.id = 'top';
    const side = document.createElement('div');
    const container = await withCompanions(
      [
        { ...image, adSlotId: 'top' },
        { iframeResources: ['https://ads.test/c.html'], adSlotId: 'side', width: '300', height: '250' },
        { ...image, adSlotId: 'elsewhere' },
        { ...image, adSlotId: 'constructor' },
        image,
      ],
      { companionSlots: { top: '#top', side, gone: '#gone' } }
    );
    expect(top.querySelectorAll('img')).toHaveLength(1);
    top.remove();
    const frame = side.querySelector('iframe')!;
    expect([frame.style.width, frame.style.height]).toEqual(['300px', '250px']);
    expect(container.querySelectorAll('img')).toHaveLength(3);
    expect(codes()).toEqual([]);
  });

  test('601: a companion wider than its slot is not shown', async () => {
    const side = document.createElement('div');
    Object.defineProperty(side, 'clientWidth', { value: 300, configurable: true });
    await withCompanions(
      [
        { ...image, adSlotId: 'side', width: '728' },
        { ...image, adSlotId: 'side', width: '300' },
      ],
      { companionSlots: { side } }
    );
    expect(side.querySelectorAll('img')).toHaveLength(1);
    expect(codes()).toEqual(['601']);
  });

  test('a slot is room enough for a required companion', async () => {
    const vast = linearVast();
    const variations = [{ ...image, adSlotId: 'side' }];
    (vast.ads[0].creatives as unknown[]).push({ type: 'companion', required: 'all', variations });
    vastGetMock.mockResolvedValue(vast);
    await start({ ...preroll, companionSlots: { side: document.createElement('div') } });
    expect(adVideo()).not.toBeNull();
    expect(codes()).toEqual([]);
  });

  const sized = (width: number, height: number, name = `${width}`) => ({
    staticResources: [{ url: `https://ads.test/${name}.png`, creativeType: 'image/png' }],
    width,
    height,
  });
  const withRequired = async (required: string | null, variations: unknown[], width: number) => {
    const vast = linearVast();
    (vast.ads[0].creatives as unknown[]).push({ type: 'companion', required, variations });
    vastGetMock.mockResolvedValue(vast);
    const companionContainer = document.createElement('div');
    Object.defineProperty(companionContainer, 'clientWidth', { value: width });
    await start({ ...preroll, companionContainer });
    const shown = () =>
      [...companionContainer.querySelectorAll('img')].map((i) => /(\w+)\.png/.exec(i.getAttribute('src')!)![1]);
    return { companionContainer, shown };
  };

  test.each([
    ['the largest that fits', 400, ['300']],
    ['the largest of all where the room is not known', 0, ['970']],
    ['the narrowest where none fits', 100, ['160']],
  ])('required="any" shows one companion: %s', async (_what, width, expected) => {
    const { shown } = await withRequired('any', [sized(160, 60), sized(970, 250), sized(300, 250)], width);
    expect(shown()).toEqual(expected);
  });

  test('required="any": when the image of the best one fails, the next one takes its place', async () => {
    const { companionContainer, shown } = await withRequired('any', [sized(160, 60), sized(300, 250)], 400);
    companionContainer.querySelector('img')!.dispatchEvent(new Event('error'));
    expect(shown()).toEqual(['160']);
    expect(tracker().error).not.toHaveBeenCalled();
    companionContainer.querySelector('img')!.dispatchEvent(new Event('error'));
    expect(tracker().error).toHaveBeenCalledWith({ ERRORCODE: '603' });
  });

  test.each(['all', null])('required="%s" shows all of them', async (required) => {
    const { shown } = await withRequired(required, [sized(160, 60), sized(300, 250)], 400);
    expect(shown()).toEqual(['160', '300']);
  });

  describe('end-cards', () => {
    const endCard = {
      ...sized(640, 360, 'card'),
      renderingMode: 'end-card',
      trackingEvents: { creativeView: ['view'] },
    };
    const card = () => document.querySelector<HTMLElement>('.op-ads__end-card');
    const withEndCard = async (variations: unknown[] = [endCard], config = {}, required: string | null = null) => {
      const vast = linearVast();
      (vast.ads[0].creatives as unknown[]).push({ type: 'companion', required, variations });
      vastGetMock.mockResolvedValue(vast);
      const companionContainer = document.createElement('div');
      const t = await start({ ...preroll, companionContainer, ...config });
      adVideo()?.dispatchEvent(new Event('playing'));
      return { ...t, companionContainer };
    };
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('one covers the player after the ad, not beside it, until the viewer closes it', async () => {
      const t = await withEndCard([sized(160, 60), endCard]);
      expect(t.companionContainer.querySelectorAll('img')).toHaveLength(1);
      expect(card()).toBeNull();
      await t.endAd();
      expect(t.payloads('ads:break:end')).toHaveLength(0);
      card()!.querySelector('img')!.dispatchEvent(new Event('load'));
      expect(tracker().trackURLs).toHaveBeenCalledWith(['view']);
      card()!.querySelector('button')!.click();
      await flush();
      expect(card()).toBeNull();
      expect(tracker().close).toHaveBeenCalledTimes(1);
      expect(t.payloads('ads:break:end')).toHaveLength(1);
    });

    test.each([
      [undefined, 9_000, 2_000],
      [3, 2_000, 2_000],
    ])('endCardDuration %s: it goes by itself', async (endCardDuration, before, after) => {
      const t = await withEndCard([endCard], { endCardDuration });
      await t.endAd();
      await jest.advanceTimersByTimeAsync(before);
      expect(card()).not.toBeNull();
      await jest.advanceTimersByTimeAsync(after);
      expect(card()).toBeNull();
      expect(tracker().close).toHaveBeenCalledTimes(1);
    });

    test('Infinity leaves it to the viewer, who can also play the content', async () => {
      const t = await withEndCard([endCard], { endCardDuration: Infinity });
      await t.endAd();
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(card()).not.toBeNull();
      t.bus.emit('cmd:play');
      await flush();
      expect(card()).toBeNull();
      expect(tracker().close).toHaveBeenCalledTimes(1);
    });

    test('0 shows it beside the ad', async () => {
      const t = await withEndCard([endCard], { endCardDuration: 0 });
      expect(t.companionContainer.querySelectorAll('img')).toHaveLength(1);
      await t.endAd();
      expect(card()).toBeNull();
    });

    test('of several, the one that fills the player best is shown', async () => {
      jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
      jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360);
      const t = await withEndCard([{ ...endCard, ...sized(300, 600, 'tall') }, endCard]);
      await t.endAd();
      expect(card()!.querySelector('img')!.getAttribute('src')).toBe('https://ads.test/card.png');
      jest.restoreAllMocks();
    });

    test('none comes after an ad that was skipped or failed', async () => {
      const t = await withEndCard();
      t.plugin.requestSkip();
      await flush();
      expect(card()).toBeNull();
      expect(t.payloads('ads:break:end')).toHaveLength(1);
      document.body.innerHTML = '';
      const failed = await withEndCard();
      adVideo()!.dispatchEvent(new Event('error'));
      await flush();
      expect(card()).toBeNull();
      expect(failed.payloads('ads:break:end')).toHaveLength(1);
    });

    test('one whose image does not load is 603, and does not hold the content', async () => {
      const t = await withEndCard();
      await t.endAd();
      card()!.querySelector('img')!.dispatchEvent(new Event('error'));
      await flush();
      expect(card()).toBeNull();
      expect(tracker().error).toHaveBeenCalledWith({ ERRORCODE: '603' });
      expect(tracker().close).not.toHaveBeenCalled();
      expect(t.payloads('ads:break:end')).toHaveLength(1);
    });

    test('a new source takes it down', async () => {
      const t = await withEndCard();
      await t.endAd();
      t.bus.emit('source:set', { src: 'https://e.test/next.mp4' } as never);
      await flush();
      expect(card()).toBeNull();
      expect(tracker().close).not.toHaveBeenCalled();
    });

    test('a required one needs no container', async () => {
      await withEndCard([endCard], { companionContainer: undefined }, 'all');
      expect(tracker().error).not.toHaveBeenCalled();
      expect(adVideo()).not.toBeNull();
    });
  });

  test('a non-linear ad without its required companion is not shown', async () => {
    const [ad] = nonLinearVast().ads;
    const creatives = [...ad.creatives, { type: 'companion', required: 'all', variations: [companion] }];
    vastGetMock.mockResolvedValue({ ads: [{ ...ad, creatives }] });
    await start({ breaks: [{ at: 'preroll', source: { type: 'NONLINEAR', src: TAG } }] });
    expect(adImages()).toHaveLength(0);
    expect(tracker().error.mock.calls).toEqual([[{ ERRORCODE: '602' }]]);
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

  test('an icon is only requested when it is due', async () => {
    const created = jest.spyOn(document, 'createElement');
    const images = () => created.mock.calls.filter(([tag]) => tag === 'img').length;
    vastGetMock.mockResolvedValue(linearVast(undefined, { icons: [{ ...icon, offset: 5 }] }));
    await start(preroll);
    at(4);
    expect(images()).toBe(0);
    at(5);
    at(6);
    expect(images()).toBe(1);
    created.mockRestore();
  });

  test.each(['left', 'right'] as const)('icons at the same place on the %s go side by side', async (side) => {
    // jsdom has no layout: as wide as styled, from the side they are placed at, in a player of 300.
    const layout = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const width = parseFloat(this.style.width);
      const left = side === 'left' ? parseFloat(this.style.left) : 300 - parseFloat(this.style.right) - width;
      return { left, right: left + width, top: 0, bottom: 20 } as DOMRect;
    });
    const icons = ['a', 'b', 'c'].map((program) => ({ ...icon, program, xPosition: side }));
    vastGetMock.mockResolvedValue(linearVast(undefined, { icons }));
    await start(preroll);
    at(0);
    expect(shown().map((el) => el.style[side])).toEqual(['0px', '20px', '40px']);
    layout.mockRestore();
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

describe('What wrappers and overlays ask for', () => {
  const wrapped = (extra: Record<string, unknown>, id = 'wrapped') => ({
    ads: [{ ...linearVast(`https://ads.test/${id}.mp4`).ads[0], id, ...extra }],
  });
  const respond = (first: { ads: unknown[] }, ...spares: { ads: unknown[] }[]) =>
    vastGetMock.mockImplementation(async () => {
      clientInstances[clientInstances.length - 1].remaining = spares.flatMap((s) => s.ads);
      return first;
    });
  const errors = () => trackerInstances.flatMap((i) => i.error.mock.calls.map(([e]) => e.ERRORCODE));

  test.each([
    ['the same authority', 'iab', 'iab', true],
    ['no authority given', null, 'iab', true],
    ['another authority', 'other', 'iab', false],
  ])('an ad of a blocked category, %s', async (_, authority, of, blocked) => {
    respond(
      wrapped({
        blockedAdCategories: [{ authority, value: '231, 232' }],
        categories: [{ authority: of, value: '232' }],
      })
    );
    await start(preroll);
    expect(!!adVideo()).toBe(!blocked);
    expect(errors()).toEqual(blocked ? ['205'] : []);
  });

  test('a stand-alone ad stands in for a blocked one', async () => {
    respond(wrapped({ blockedAdCategories: [{ value: '1' }], categories: [{ value: '1' }] }), wrapped({}, 'spare'));
    await start(preroll);
    expect(adVideo()!.src).toContain('spare.mp4');
  });

  test.each([
    [true, 'spare'],
    [null, 'spare'],
    [false, 'second'],
  ])('fallbackOnNoAd=%s on a wrapper of a pod without an ad: %s plays first', async (fallbackOnNoAd, first) => {
    const failed = { id: 'failed', sequence: 1, creatives: [], hasFailed: true, fallbackOnNoAd };
    respond({ ads: [failed, ...wrapped({ sequence: 2 }, 'second').ads] }, wrapped({}, 'spare'));
    await start(preroll);
    expect(adVideo()!.src).toContain(`${first}.mp4`);
  });

  test('overlayViewDuration is sent once, when the viewer closes the overlay', async () => {
    jest.useFakeTimers();
    try {
      vastGetMock.mockImplementation(async () => nonLinearVast());
      const t = setupAds({ breaks: [{ id: 'pre', at: 'preroll', source: { type: 'NONLINEAR', src: TAG } }] });
      t.bus.emit('cmd:play');
      await flush();
      const shown = tracker();
      expect(shown.overlayViewDuration).not.toHaveBeenCalled();
      jest.advanceTimersByTime(3000);
      document.querySelector<HTMLElement>('.op-ads__nonlinear-close')!.click();
      jest.advanceTimersByTime(1000);
      await flush();
      expect(shown.overlayViewDuration.mock.calls).toEqual([['3 s']]);
    } finally {
      jest.useRealTimers();
    }
  });
});
