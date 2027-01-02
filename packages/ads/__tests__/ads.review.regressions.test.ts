/** @jest-environment jsdom */
import type { Core } from '@openplayerjs/core';
import { CaptionManager } from '../src/caption-manager';
import type { AdsPluginConfig } from '../src/types';
import {
  collectNonLinearFromXml,
  collectPodAds,
  collectPodAdsFromXml,
  displayResource,
  pickNonLinear,
  pickNonLinearItems,
} from '../src/vast-parser';
import { adVideo, flush, linearVast, setupAds } from './mocks/harness';
import { vastGetMock } from './mocks/vast-client';

const vast = (path: string) => ({ type: 'VAST' as const, src: `https://ads.test/${path}` });
const preroll = { breaks: [{ at: 'preroll' as const, source: vast('pre') }] };
const nn = <T>(value: T | null | undefined): T => {
  if (value == null) throw new Error('Expected a value');
  return value;
};

const originalFetch = globalThis.fetch;
const setFetch = (impl: (url: string) => Promise<unknown>) => {
  const mock = jest.fn(impl);
  globalThis.fetch = mock as unknown as typeof fetch;
  return mock;
};
const EMPTY_VMAP = '<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"/>';
const serveVmap = () => setFetch(async () => ({ ok: true, text: async () => EMPTY_VMAP }));

beforeEach(() => {
  document.body.innerHTML = '';
  vastGetMock.mockReset();
  vastGetMock.mockImplementation(async () => linearVast());
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const startPreroll = async (config: AdsPluginConfig = preroll) => {
  const t = setupAds(config);
  t.bus.emit('cmd:play');
  await flush();
  return { ...t, ad: nn(adVideo()) };
};

describe('the end of an ad', () => {
  test.each(['preroll', 'postroll'] as const)('of a %s is not reported as the end of the content', async (at) => {
    const t = setupAds({ breaks: [{ at, source: vast('ad') }] });
    if (at === 'preroll') t.bus.emit('cmd:play');
    else await t.endContent();
    await flush();
    nn(adVideo()).dispatchEvent(new Event('playing'));

    expect(await t.endAd()).toBe(true);

    expect(t.names()).toContain('ads:allAdsCompleted');
    expect(t.names()).not.toContain('ended');
  });

  test('leaves the player ended after a post-roll', async () => {
    const t = setupAds({ breaks: [{ at: 'postroll', source: vast('post') }] });
    await t.endContent();
    nn(adVideo()).dispatchEvent(new Event('playing'));
    await t.endAd();
    expect(t.ctx.state.current).toBe('ended');
  });

  test('by an error after its first frame stops the player and leaves it ended after a post-roll', async () => {
    const t = setupAds({ breaks: [{ at: 'postroll', source: vast('post') }] });
    await t.endContent();
    const ad = nn(adVideo());
    ad.dispatchEvent(new Event('playing'));
    ad.dispatchEvent(new Event('error'));
    await flush();
    expect(t.names()).toContain('pause');
    expect(t.ctx.state.current).toBe('ended');
  });

  test('by an error before its first frame does not report a pause: nothing had played', async () => {
    const t = await startPreroll();
    t.clear();
    t.ad.dispatchEvent(new Event('error'));
    await flush();
    expect(t.names()).not.toContain('pause');
  });
});

describe('returning to the tab', () => {
  const returnToTab = (ad: HTMLVideoElement) => {
    // Its own: `play` is one mock for every media element.
    const play = jest.fn(async () => undefined);
    Object.defineProperty(ad, 'play', { value: play, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    return play;
  };
  const paused = (ad: HTMLVideoElement) => Object.defineProperty(ad, 'paused', { value: true, configurable: true });

  test('leaves an ad the viewer paused as it is', async () => {
    const t = await startPreroll();
    t.bus.emit('cmd:pause');
    paused(t.ad);
    expect(returnToTab(t.ad)).not.toHaveBeenCalled();
  });

  test('resumes an ad the browser paused, also after the viewer paused and played it', async () => {
    const t = await startPreroll();
    t.bus.emit('cmd:pause');
    t.bus.emit('cmd:play');
    paused(t.ad);
    expect(returnToTab(t.ad)).toHaveBeenCalledTimes(1);
  });

  test('leaves an ad paused with the native controls as it is, until it is played with them', async () => {
    const t = await startPreroll({ ...preroll, allowNativeControls: true });
    paused(t.ad);
    t.ad.dispatchEvent(new Event('pause'));
    expect(returnToTab(t.ad)).not.toHaveBeenCalled();
    t.ad.dispatchEvent(new Event('play'));
    expect(returnToTab(t.ad)).toHaveBeenCalled();
  });
});

describe('ad schedule requests', () => {
  const VMAP = { sources: [{ type: 'VMAP' as const, src: 'https://ads.test/vmap' }] };

  test.each(['cmd:play', 'native play'])('a deferred VMAP loads on %s without pre-roll interception', async (how) => {
    const fetched = serveVmap();
    const preload = jest.spyOn(HTMLMediaElement.prototype, 'preload', 'get').mockReturnValue('none');
    const t = setupAds({ ...VMAP, interceptPlayForPreroll: false });
    preload.mockRestore();
    expect(fetched).not.toHaveBeenCalled();

    if (how === 'cmd:play') t.bus.emit('cmd:play');
    else t.media.dispatchEvent(new Event('play'));
    await flush();

    expect(fetched).toHaveBeenCalledTimes(1);
  });

  test('clearing the source requests no VMAP until something plays', async () => {
    const fetched = serveVmap();
    const t = setupAds(VMAP);
    await flush();
    expect(fetched).toHaveBeenCalledTimes(1);

    t.bus.emit('source:set', '');
    await flush();
    expect(fetched).toHaveBeenCalledTimes(1);

    t.bus.emit('cmd:play');
    await flush();
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  test('a new source still requests its VMAP right away', async () => {
    const fetched = serveVmap();
    const t = setupAds(VMAP);
    await flush();
    t.bus.emit('source:set', 'next.mp4');
    await flush();
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  test.each(['userId', 'adTagResolver', 'requestInterceptor'] as const)(
    'a %s hook that never answers ends in a timeout, and the content plays',
    async (hook) => {
      jest.useFakeTimers();
      const t = setupAds({ ...preroll, adRequestTimeout: 8000, [hook]: () => new Promise<never>(() => undefined) });
      t.bus.emit('cmd:play');
      await flush();
      t.clear();
      jest.advanceTimersByTime(8000);
      await flush();
      expect(t.payloads('ads:error')).toEqual([expect.objectContaining({ reason: 'timeout' })]);
      expect(t.commands()).toContain('cmd:play');
    }
  );
});

describe('a house ad after a blocked one', () => {
  const cue = async (houseFails: boolean) => {
    setFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    vastGetMock.mockImplementation(async (url: string) => {
      if (!url.includes('house')) throw new Error('Failed to fetch');
      if (houseFails) throw new Error('no ad');
      return linearVast();
    });
    const scteSource: { onCue?: (cue: unknown) => void } = {};
    const t = setupAds({
      adDelivery: 'hybrid',
      hybrid: {
        scteSource: scteSource as never,
        resolveScteUrl: () => 'https://ads.test/blocked',
        adBlockerFallback: { mode: 'custom', breaks: [{ at: 'preroll', source: vast('house') }] },
      },
    } as AdsPluginConfig);
    t.media.dispatchEvent(new Event('playing'));
    nn(scteSource.onCue)({ id: 'cue', scte35Out: '', startTime: 10, plannedDuration: 30 });
    await t.contentAt(10);
    await flush(300);
    return t;
  };

  test('that fails too does not skip any content', async () => {
    const t = await cue(true);
    expect(t.media.currentTime).toBe(10);
  });

  test('that plays replaces the marked content', async () => {
    const t = await cue(false);
    await t.endAd();
    expect(t.media.currentTime).toBe(40);
  });
});

test('an HLS ad without .m3u8 in its URL goes to the HLS engine by its type', async () => {
  const fileURL = 'https://ads.test/manifest?id=1';
  const attachMedia = jest.fn(() => () => undefined);
  const engine = {
    canPlay: ({ src, type }: { src: string; type?: string }) =>
      type === 'application/x-mpegURL' || src.endsWith('.m3u8'),
    attachMedia,
  };
  vastGetMock.mockImplementation(async () =>
    linearVast(fileURL, { mediaFiles: [{ type: 'application/x-mpegURL', fileURL, width: 640 }] })
  );
  const t = setupAds(preroll, { getPlugin: () => engine } as Partial<Core> as { getPlugin: () => unknown });
  t.bus.emit('cmd:play');
  await flush();
  expect(attachMedia).toHaveBeenCalledWith(adVideo(), fileURL);
});

describe('requestSkip() before the ad duration is known', () => {
  const skip = async (skipoffset: string) => {
    vastGetMock.mockImplementation(async () => linearVast('https://ads.test/ad.mp4', { skipDelay: null, skipoffset }));
    const t = await startPreroll();
    t.plugin.requestSkip();
    await flush();
    return t.payloads('ads:skip').length;
  };

  test('is refused for a percentage offset', async () => expect(await skip('50%')).toBe(0));
  test('is not blocked by an offset that means nothing', async () => expect(await skip('soon')).toBe(1));
});

describe('ads without a sequence', () => {
  const linear = (id: string) => ({ type: 'linear', mediaFiles: [{ type: 'video/mp4', fileURL: id }] });

  test('keep their order wherever the linear creative is in each', () => {
    const ads = [
      { id: 'A', creatives: [{ type: 'companion', variations: [] }, linear('A')] },
      { id: 'B', creatives: [linear('B')] },
      { id: 'C', sequence: '1', creatives: [linear('C')] },
    ];
    expect(collectPodAds({ ads }, ['video/mp4']).map((p) => p.ad.id)).toEqual(['C', 'A', 'B']);
  });

  test('keep their order in the raw XML too', () => {
    const creative =
      '<Creative><Linear><MediaFiles><MediaFile type="video/mp4">x</MediaFile></MediaFiles></Linear></Creative>';
    const xml = `<VAST><Ad id="A"><Creative><CompanionAds/></Creative>${creative}</Ad><Ad id="B">${creative}</Ad></VAST>`;
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    expect(collectPodAdsFromXml(doc, ['video/mp4']).map((p) => p.ad.id)).toEqual(['A', 'B']);
  });
});

describe('ad captions', () => {
  test.each([
    ['its type', { type: 'text/vtt', fileURL: 'https://ads.test/cc?id=1' }],
    ['a .vtt URL with a query', { fileURL: 'https://ads.test/cc.vtt?token=1' }],
  ])('are recognised by %s', (_how, file) => {
    const creative = { closedCaptionFiles: [{ language: 'en', ...file }] };
    expect(new CaptionManager().attachAdCaptionTracks(document.createElement('video'), {}, creative)).toHaveLength(1);
  });

  test('in another format are left out', () => {
    const creative = { closedCaptionFiles: [{ type: 'text/srt', fileURL: 'https://ads.test/cc.srt' }] };
    expect(new CaptionManager().attachAdCaptionTracks(document.createElement('video'), {}, creative)).toHaveLength(0);
  });
});

describe('non-linear alternatives', () => {
  const vpaid = { staticResource: 'https://ads.test/vpaid.js', type: 'application/javascript', apiFramework: 'VPAID' };
  const png = { staticResource: 'https://ads.test/b.png', type: 'image/png' };

  test.each([
    ['an image', png, 'image'],
    ['an image without a type', { staticResource: 'https://ads.test/b?id=1' }, 'image'],
    ['a script', vpaid, undefined],
    ['a script without a type', { staticResource: 'https://ads.test/unit.js?x=1' }, undefined],
    ['a script beside an iframe', { ...vpaid, iframeResource: 'https://ads.test/f.html' }, 'iframe'],
    ['a javascript: iframe', { iframeResource: 'javascript:alert(1)' }, undefined],
    ['HTML', { htmlResource: '<b>ad</b>' }, 'html'],
    ['nothing', {}, undefined],
  ])('%s is shown as %s', (_what, nl, kind) => {
    expect(displayResource(nl)?.kind).toBe(kind);
  });

  test('the first supported one of each creative is picked', () => {
    expect(pickNonLinear([vpaid, png, { htmlResource: 'x' }])).toBe(png);
    const items = [
      { creative: 1, nonLinear: vpaid },
      { creative: 1, nonLinear: png },
      { creative: 2, nonLinear: png },
      { creative: 3, nonLinear: vpaid },
    ];
    expect(pickNonLinearItems(items, (i) => i.creative)).toEqual([items[1], items[2]]);
  });

  test('the raw XML keeps the type and tells creatives apart', () => {
    const nl = (type: string, url: string) =>
      `<NonLinear><StaticResource creativeType="${type}">${url}</StaticResource></NonLinear>`;
    const xml = `<VAST><NonLinearAds>${nl('application/javascript', 'https://ads.test/unit')}${nl('image/png', 'https://ads.test/a')}</NonLinearAds><NonLinearAds>${nl('image/png', 'https://ads.test/b')}</NonLinearAds></VAST>`;
    const items = collectNonLinearFromXml(new DOMParser().parseFromString(xml, 'text/xml'));
    const picked = pickNonLinearItems(items, (i) => i.creative);
    expect(picked.map((i) => i.nonLinear.staticResource.value)).toEqual(['https://ads.test/a', 'https://ads.test/b']);
  });

  const show = async (variations: unknown[]) => {
    vastGetMock.mockImplementation(async () => ({
      ads: [{ id: 'overlay', creatives: [{ type: 'nonlinear', variations }] }],
    }));
    const t = setupAds({ breaks: [{ at: 5, source: vast('overlay') }] });
    await t.contentAt(5);
    return t;
  };

  test('two sizes of one ad are one ad on screen and one impression', async () => {
    const t = await show([png, { ...png, width: 300 }]);
    expect(document.querySelectorAll('.op-ads__nonlinear-item')).toHaveLength(1);
    expect(t.payloads('ads:impression')).toHaveLength(1);
  });

  test('an ad with only a script is an error, not an impression', async () => {
    setFetch(async () => ({ ok: true, text: async () => '<VAST version="3.0"/>' }));
    const t = await show([vpaid]);
    await flush(200);
    expect(document.querySelector('.op-ads__nonlinear-item')).toBeNull();
    expect(t.payloads('ads:impression')).toHaveLength(0);
    expect(t.payloads('ads:error')).toHaveLength(1);
  });
});

describe('content that ends while a mid-roll loads', () => {
  const run = async (midrollFails: boolean) => {
    let answer: (error?: Error) => void = () => undefined;
    vastGetMock.mockImplementation((url: string) =>
      url.includes('mid')
        ? new Promise((resolve, reject) => {
            answer = () => (midrollFails ? reject(new Error('no fill')) : resolve(linearVast()));
          })
        : Promise.resolve(linearVast())
    );
    const t = setupAds({
      breaks: [
        { at: 55, source: vast('mid') },
        { at: 'postroll', source: vast('post') },
      ],
    });
    await t.contentAt(55);
    Object.defineProperty(t.media, 'ended', { value: true, configurable: true });
    await t.endContent();
    t.clear();
    answer();
    await flush(200);
    return t;
  };

  test('does not start over when the mid-roll fails, and gets its post-roll', async () => {
    const t = await run(true);
    expect(t.commands()).not.toContain('cmd:play');
    expect(t.payloads('ads:break:start')).toEqual([expect.objectContaining({ kind: 'postroll' })]);
    await t.endAd();
    expect(t.commands()).not.toContain('cmd:play');
    expect(t.ctx.state.current).toBe('ended');
  });

  test('does not start over after the mid-roll, and gets its post-roll once', async () => {
    const t = await run(false);
    await t.endAd();
    expect(t.payloads('ads:break:start')).toEqual([expect.objectContaining({ kind: 'postroll' })]);
    await t.endAd();
    expect(t.commands()).not.toContain('cmd:play');
    expect(t.payloads('ads:break:end')).toHaveLength(2);
  });
});

describe('content started over while its post-roll loads', () => {
  test.each([
    ['goes on after the post-roll', false, true],
    ['stays paused after the post-roll with resumeContent: false', false, false],
    ['goes on when the post-roll fails', true, true],
  ])('%s', async (_what, fails, resumes) => {
    let answer: () => void = () => undefined;
    vastGetMock.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answer = () => (fails ? reject(new Error('no fill')) : resolve(linearVast()));
        })
    );
    const t = setupAds({ resumeContent: resumes, breaks: [{ at: 'postroll', source: vast('post') }] });
    await t.endContent();
    Object.defineProperty(t.media, 'paused', { value: false, configurable: true });
    t.clear();
    answer();
    await flush(200);
    await t.endAd();
    expect(t.commands().at(-1)).toBe(resumes ? 'cmd:play' : 'cmd:pause');
    if (resumes) expect(t.ctx.state.current).not.toBe('ended');
  });
});

test('playAds() on ended content does not start the content over', async () => {
  const t = setupAds({});
  Object.defineProperty(t.media, 'ended', { value: true, configurable: true });
  await t.endContent();
  void t.plugin.playAds('https://ads.test/now');
  await flush();
  expect(await t.endAd()).toBe(true);
  expect(t.commands()).not.toContain('cmd:play');
});
