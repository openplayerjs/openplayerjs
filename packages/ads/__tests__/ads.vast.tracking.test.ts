/** @jest-environment jsdom */

import type { Core, Lease, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, StateManager } from '@openplayerjs/core';
import { AdDomManager } from '../src/ad-dom';
import { AdsPlugin } from '../src/ads';
import { collectUnplayableLinearAds, pickBestMediaFile } from '../src/vast-parser';
import type { VASTTracker } from './mocks/vast-client';
import { trackerInstances, vastGetMock } from './mocks/vast-client';

// VAST tracking the player owes the ad server: <Error> codes 403/405, fullscreen,
// creativeView for companions, and closing a non-linear ad.

type Tracker = VASTTracker;

const MP4 = { type: 'video/mp4', fileURL: 'https://ads.example/ad.mp4', bitrate: 500 };
const VPAID_JS = { type: 'application/javascript', apiFramework: 'VPAID', fileURL: 'https://ads.example/vpaid.js' };
const FLASH = { type: 'application/x-shockwave-flash', fileURL: 'https://ads.example/ad.swf' };

function nn<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('expected a value');
  return value;
}

function makeCtx() {
  const bus = new EventBus();
  const video = document.createElement('video');
  const wrapper = document.createElement('div');
  wrapper.className = 'op-player';
  wrapper.appendChild(video);
  document.body.appendChild(wrapper);
  const owners = new Map<string, string>();
  const leases = {
    acquire: (capability: string, who: string) =>
      owners.has(capability) ? false : (owners.set(capability, who), true),
    release: (capability: string) => owners.delete(capability),
    owner: (capability: string) => owners.get(capability),
  } as unknown as Lease;
  const dispose = new DisposableStore();
  const ctx: PluginContext = {
    core: { media: video } as unknown as Core,
    events: bus,
    state: new StateManager('playing'),
    leases,
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  return { ctx, bus, wrapper };
}

const linearAd = (id: string, mediaFiles: unknown[]) => ({
  id,
  creatives: [{ type: 'linear', mediaFiles, trackingEvents: {} }],
});

async function flush(n = 12) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

async function startBreak(ads: unknown[], config: Record<string, unknown> = {}) {
  vastGetMock.mockReset();
  vastGetMock.mockResolvedValueOnce({ ads });
  trackerInstances.length = 0;
  const { ctx, bus, wrapper } = makeCtx();
  const plugin = new AdsPlugin({ allowNativeControls: false, resumeContent: true, ...config });
  plugin.setup(ctx);
  const done = plugin.playAds('https://ads.example/vast.xml');
  await flush();
  const tracker = () => (plugin as unknown as { tracker?: Tracker }).tracker;
  const adVideo = () => document.querySelector<HTMLVideoElement>('video.op-ads__media');
  return { plugin, bus, wrapper, done, tracker, adVideo };
}

beforeEach(() => {
  document.body.innerHTML = '';
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ─── Media selection ─────────────────────────────────────────────────────────

describe('media files a <video> cannot play', () => {
  test('VPAID, JavaScript and Flash files are never picked', () => {
    expect(pickBestMediaFile([VPAID_JS, FLASH], ['video/mp4'])).toBeNull();
    expect(pickBestMediaFile([{ type: 'text/javascript', fileURL: 'https://ads.example/a.js' }], [])).toBeNull();
    expect(pickBestMediaFile([{ ...MP4, apiFramework: 'vpaid' }], ['video/mp4'])).toBeNull();
    expect(pickBestMediaFile([VPAID_JS, MP4], ['application/javascript'])?.fileURL).toBe(MP4.fileURL);
  });

  test('lists each ad whose linear media are all unplayable, once', () => {
    const vpaidOnly = linearAd('vpaid', [VPAID_JS]);
    const twoBad = { id: 'two', creatives: [{ mediaFiles: [FLASH] }, { mediaFiles: [VPAID_JS] }] };
    const mixed = { id: 'mixed', creatives: [{ mediaFiles: [VPAID_JS] }, { mediaFiles: [MP4] }] };
    const playable = linearAd('ok', [MP4]);
    const noMedia = { id: 'overlay', creatives: [{ nonLinearAds: { nonLinears: [{}] } }] };

    const found = collectUnplayableLinearAds({ ads: [vpaidOnly, twoBad, mixed, playable, noMedia] }, ['video/mp4']);

    expect(found.map((f) => f.ad.id)).toEqual(['vpaid', 'two']);
    expect(found[1].creative).toBe(twoBad.creatives[0]);
  });
});

// ─── <Error> ─────────────────────────────────────────────────────────────────

describe('VAST error codes', () => {
  test('403 for an ad with no playable media; the playable ad of the pod still plays', async () => {
    const { adVideo, done } = await startBreak([linearAd('vpaid', [VPAID_JS]), linearAd('ok', [MP4])]);

    const reported = trackerInstances.filter((t) => t.error.mock.calls.length);
    expect(reported).toHaveLength(1);
    expect(reported[0].error).toHaveBeenCalledWith({ ERRORCODE: '403' });
    expect(nn(adVideo()).src).toBe(MP4.fileURL);

    nn(adVideo()).dispatchEvent(new Event('ended'));
    await done;
  });

  test('403 when nothing in the response plays, and the break ends unplayed', async () => {
    const { done, adVideo } = await startBreak([linearAd('vpaid', [VPAID_JS])]);
    await done;

    expect(trackerInstances[0].error).toHaveBeenCalledWith({ ERRORCODE: '403' });
    expect(adVideo()).toBeNull();
  });

  test('405 when the ad video fails to play', async () => {
    const { adVideo, tracker, done } = await startBreak([linearAd('ok', [MP4])]);
    const adTracker = nn(tracker());

    nn(adVideo()).dispatchEvent(new Event('error'));
    await done;

    expect(adTracker.error).toHaveBeenCalledWith({ ERRORCODE: '405' });
  });

  test('an ad that plays reports no error', async () => {
    const { adVideo, done } = await startBreak([linearAd('ok', [MP4])]);

    nn(adVideo()).dispatchEvent(new Event('ended'));
    await done;

    expect(trackerInstances.every((t) => t.error.mock.calls.length === 0)).toBe(true);
  });
});

// ─── Fullscreen ──────────────────────────────────────────────────────────────

describe('fullscreen during a linear ad', () => {
  const setFullscreenElement = (el: Element | null) =>
    Object.defineProperty(document, 'fullscreenElement', { value: el, configurable: true });

  afterEach(() => setFullscreenElement(null));

  test('entering and leaving fires the VAST 2/3 and VAST 4 trackers, once per change', async () => {
    const { adVideo, tracker, wrapper, done } = await startBreak([linearAd('ok', [MP4])]);
    const adTracker = nn(tracker());

    setFullscreenElement(wrapper);
    document.dispatchEvent(new Event('fullscreenchange'));
    document.dispatchEvent(new Event('fullscreenchange'));
    setFullscreenElement(null);
    document.dispatchEvent(new Event('fullscreenchange'));

    expect(adTracker.setFullscreen.mock.calls).toEqual([[true], [false]]);
    expect(adTracker.track.mock.calls.map(([name]) => name)).toEqual(['playerExpand', 'playerCollapse']);

    nn(adVideo()).dispatchEvent(new Event('ended'));
    await done;
  });

  test('fullscreen of something other than the player is ignored', async () => {
    const { adVideo, tracker, done } = await startBreak([linearAd('ok', [MP4])]);
    const elsewhere = document.createElement('div');
    document.body.appendChild(elsewhere);

    setFullscreenElement(elsewhere);
    document.dispatchEvent(new Event('fullscreenchange'));

    expect(nn(tracker()).setFullscreen).not.toHaveBeenCalled();
    nn(adVideo()).dispatchEvent(new Event('ended'));
    await done;
  });
});

// ─── AdDomManager ────────────────────────────────────────────────────────────

function makeDom(labels?: { closeAd?: string }) {
  const overlay = document.createElement('div');
  const companions = document.createElement('div');
  document.body.append(overlay, companions);
  const tracker = { trackURLs: jest.fn() };
  const dom = new AdDomManager(
    overlay,
    { companionContainer: companions, labels },
    () => undefined,
    () => tracker,
    jest.fn()
  );
  return { dom, tracker, companions };
}

const banner = (n: number, creativeView?: string[]) => ({
  staticResource: `https://ads.example/banner${n}.png`,
  ...(creativeView ? { trackingEvents: { creativeView } } : {}),
});

describe('companion creativeView', () => {
  test('fires for each companion once it is on the page', () => {
    const { dom, tracker, companions } = makeDom();

    dom.mountCompanions({
      companionAds: {
        companions: [banner(1, ['https://track.example/c1']), banner(2), banner(3, ['https://track.example/c3'])],
      },
    });

    expect(companions.querySelectorAll('.op-ads__companion')).toHaveLength(3);
    expect(tracker.trackURLs.mock.calls).toEqual([[['https://track.example/c1']], [['https://track.example/c3']]]);
  });

  test('a companion that cannot be drawn is not reported', () => {
    const { dom, tracker } = makeDom();

    dom.mountCompanions({
      companionAds: { companions: [{ trackingEvents: { creativeView: ['https://t.example'] } }] },
    });

    expect(tracker.trackURLs).not.toHaveBeenCalled();
  });
});

describe('non-linear close button', () => {
  const overlayAd = {
    staticResource: 'https://ads.example/overlay.png',
    nonlinearClickThroughURLTemplate: 'https://adv.example',
  };

  test('only when a close handler is given', () => {
    const { dom } = makeDom();

    expect(nn(dom.renderNonLinear(overlayAd)).querySelector('button')).toBeNull();
    expect(nn(dom.renderNonLinear(overlayAd, jest.fn())).querySelector('button.op-ads__nonlinear-close')).toBeTruthy();
  });

  test('is labelled from config, with an English default', () => {
    const fallback = nn(makeDom().dom.renderNonLinear(overlayAd, jest.fn())).querySelector('button');
    const custom = nn(makeDom({ closeAd: 'Cerrar anuncio' }).dom.renderNonLinear(overlayAd, jest.fn())).querySelector(
      'button'
    );

    expect(fallback?.getAttribute('aria-label')).toBe('Close ad');
    expect(fallback?.type).toBe('button');
    expect(custom?.getAttribute('aria-label')).toBe('Cerrar anuncio');
  });

  test('removes the ad and calls the handler, without opening the landing page', () => {
    const { dom } = makeDom();
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    const onClose = jest.fn();
    const el = nn(dom.renderNonLinear(overlayAd, onClose));
    document.body.appendChild(el);

    nn(el.querySelector('button')).click();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(el.isConnected).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('closing a non-linear ad', () => {
  const overlayParsed = (id: string) => ({
    id,
    creatives: [
      {
        type: 'nonlinear',
        nonLinearAds: { nonLinears: [{ staticResource: `https://ads.example/${id}.png`, minSuggestedDuration: 20 }] },
      },
    ],
  });

  test('fires the ad’s own close tracker and ends the break once every overlay is closed', async () => {
    const { bus } = await startBreak([overlayParsed('first'), overlayParsed('second')]);
    const ended: unknown[] = [];
    bus.on('ads:ad:end', (e) => ended.push(e));
    const closeButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.op-ads__nonlinear-close'));
    expect(closeButtons()).toHaveLength(2);
    const [first, second] = trackerInstances;

    closeButtons()[1].click();
    expect(second.close).toHaveBeenCalledTimes(1);
    expect(first.close).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(document.querySelectorAll('.op-ads__nonlinear-item')).toHaveLength(1);
    expect(ended).toHaveLength(0);

    closeButtons()[0].click();
    expect(first.close).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(ended).toHaveLength(2);
    expect(document.querySelectorAll('.op-ads__nonlinear-item')).toHaveLength(0);
  });
});
