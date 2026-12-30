/** @jest-environment jsdom */

import type { Core, Lease, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, StateManager } from '@openplayerjs/core';
import { AdsPlugin } from '../src/ads';
import { trackerInstances, vastGetMock } from './mocks/vast-client';

// How the CSAI strategy fills in the OMID session: content URL, Universal Ad ID, creative type
// and VAST properties' isAutoPlay.

type Sdk = {
  Context: jest.Mock;
  UniversalAdId: jest.Mock;
  VastProperties: jest.Mock;
  VerificationScriptResource: jest.Mock;
  setCreativeType: jest.Mock;
  MediaEvents: jest.Mock;
  AdSession: jest.Mock;
};

const win = window as unknown as { OmidSessionClient?: unknown };

function installSdk(): Sdk {
  const setCreativeType = jest.fn();
  const adSession = {
    start: jest.fn(),
    finish: jest.fn(),
    setCreativeType,
    setImpressionType: jest.fn(),
    registerSessionObserver: jest.fn((observer: (e: { type: string }) => void) => observer({ type: 'sessionStart' })),
  };
  const noop = () => new Proxy({}, { get: () => jest.fn() });
  const sdk = {
    Partner: jest.fn(),
    VerificationScriptResource: jest.fn(),
    Context: jest.fn().mockImplementation(() => ({ setVideoElement: jest.fn() })),
    UniversalAdId: jest.fn().mockImplementation((value: string, registry: string) => ({ value, registry })),
    AdSession: jest.fn().mockImplementation(() => adSession),
    MediaEvents: jest.fn().mockImplementation(noop),
    AdEvents: jest.fn().mockImplementation(noop),
    VastProperties: jest.fn(),
    CreativeType: { VIDEO: 'video', AUDIO: 'audio' },
  };
  win.OmidSessionClient = { default: sdk };
  return { ...sdk, setCreativeType };
}

function makeCtx(userInteracted = false) {
  const bus = new EventBus();
  const video = document.createElement('video');
  const wrapper = document.createElement('div');
  wrapper.appendChild(video);
  document.body.appendChild(wrapper);
  const owners = new Map<string, string>();
  const leases = {
    acquire: (capability: string, who: string) =>
      owners.has(capability) ? false : (owners.set(capability, who), true),
    release: (capability: string) => owners.delete(capability),
    owner: (capability: string) => owners.get(capability),
  } as unknown as Lease;
  const core = { media: video, userInteracted } as unknown as Core & { userInteracted: boolean };
  const dispose = new DisposableStore();
  const ctx: PluginContext = {
    core,
    events: bus,
    state: new StateManager('playing'),
    leases,
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  return { ctx, bus, core };
}

const ad = (overrides: { type?: string; universalAdIds?: unknown[] } = {}) => ({
  ads: [
    {
      adVerifications: [{ vendor: 'v', resource: [{ uri: 'https://verify.example/omid.js' }] }],
      creatives: [
        {
          type: 'linear',
          universalAdIds: overrides.universalAdIds,
          mediaFiles: [{ type: overrides.type ?? 'video/mp4', fileURL: 'https://ads.example/ad.mp4' }],
          trackingEvents: {},
        },
      ],
    },
  ],
});

async function flush(n = 12) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

/** Plays one ad to its first frame and its end; returns the SDK fake. */
async function playAd(
  plugin: AdsPlugin,
  parsed: unknown,
  sdk: Sdk
): Promise<{ isAutoPlay: () => boolean | undefined }> {
  vastGetMock.mockResolvedValueOnce(parsed);
  const done = plugin.playAds('https://ads.example/vast.xml');
  await flush();
  const adVideo = document.querySelector<HTMLVideoElement>('video.op-ads__media');
  if (!adVideo) throw new Error('no ad video');
  adVideo.dispatchEvent(new Event('playing'));
  adVideo.dispatchEvent(new Event('ended'));
  await done;
  const calls = sdk.VastProperties.mock.calls;
  return { isAutoPlay: () => calls.at(-1)?.[2] };
}

beforeEach(() => {
  document.body.innerHTML = '';
  vastGetMock.mockReset();
  jest.useFakeTimers();
});

afterEach(() => {
  delete win.OmidSessionClient;
  jest.useRealTimers();
});

describe('Verification scripts OMID cannot run', () => {
  const urls = ['https://t.test/not-executed/[REASON]'];
  const trackingEvents = { verificationNotExecuted: urls };
  const omid = { resource: 'https://verify.example/omid.js', apiFramework: 'omid', trackingEvents };
  const play = async (adVerifications: unknown[], supported = true) => {
    trackerInstances.length = 0;
    const sdk = installSdk();
    if (!supported) sdk.AdSession.mockImplementation(() => ({ isSupported: () => false }));
    const { ctx } = makeCtx();
    const plugin = new AdsPlugin({ interceptPlayForPreroll: false });
    plugin.setup(ctx);
    const parsed = ad();
    Object.assign(parsed.ads[0], { adVerifications });
    await playAd(plugin, parsed, sdk);
    return {
      given: sdk.VerificationScriptResource.mock.calls.map(([url]) => url),
      reported: trackerInstances[0].trackURLs.mock.calls.filter(([sent]) => sent === urls),
    };
  };
  const reason2 = [[urls, { REASON: 2 }]];

  test('one it runs is not reported', async () => {
    expect(await play([omid])).toEqual({ given: [omid.resource], reported: [] });
  });

  test('all are reported when its service does not answer', async () => {
    expect((await play([omid], false)).reported).toEqual(reason2);
  });

  test.each([
    ['another framework', { ...omid, apiFramework: 'own' }],
    ['an executable', { ...omid, resource: 'https://verify.example/a.exe', type: 'application/x-sh' }],
    ['nothing', { trackingEvents }],
  ])('%s is reported and not handed to it, unlike the script beside it', async (_what, verification) => {
    const other = { ...omid, resource: 'https://verify.example/good.js', trackingEvents: {} };
    expect(await play([verification, other])).toEqual({ given: [other.resource], reported: reason2 });
  });
});

describe('Non-linear ads', () => {
  const urls = ['https://t.test/not-executed/[REASON]'];
  const play = async (supported = true) => {
    trackerInstances.length = 0;
    const sdk = installSdk();
    const setSlotElement = jest.fn();
    const setVideoElement = jest.fn();
    sdk.Context.mockImplementation(() => ({ setSlotElement, setVideoElement }));
    const session = {
      isSupported: () => supported,
      start: jest.fn(),
      finish: jest.fn(),
      setCreativeType: sdk.setCreativeType,
      setImpressionType: jest.fn(),
      registerSessionObserver: (observer: (e: { type: string }) => void) => observer({ type: 'sessionStart' }),
    };
    sdk.AdSession.mockImplementation(() => session);
    const events = { loaded: jest.fn(), impressionOccurred: jest.fn() };
    Object.assign((win.OmidSessionClient as { default: object }).default, { AdEvents: jest.fn(() => events) });
    const { ctx } = makeCtx();
    const plugin = new AdsPlugin({ interceptPlayForPreroll: false });
    plugin.setup(ctx);
    vastGetMock.mockResolvedValueOnce({
      ads: [
        {
          adVerifications: [
            { resource: 'https://v.test/a.js', trackingEvents: { verificationNotExecuted: urls }, vendor: 'v' },
          ],
          creatives: [{ type: 'nonlinear', variations: [{ htmlResource: '<b>Ad</b>' }] }],
        },
      ],
    });
    void plugin.playAds('https://ads.example/vast.xml');
    await flush();
    const item = document.querySelector<HTMLElement>('.op-ads__nonlinear-item')!;
    return { sdk, session, events, setSlotElement, setVideoElement, item };
  };

  test('one is measured as a display ad, until it is closed', async () => {
    const t = await play();
    expect(t.setSlotElement).toHaveBeenCalledWith(t.item);
    expect(t.setVideoElement).not.toHaveBeenCalled();
    expect(t.sdk.setCreativeType).toHaveBeenCalledWith('htmlDisplay');
    expect(t.sdk.MediaEvents).not.toHaveBeenCalled();
    expect(t.events.loaded.mock.calls).toEqual([[null]]);
    expect(t.events.impressionOccurred).toHaveBeenCalledTimes(1);
    expect(trackerInstances[0].trackURLs).not.toHaveBeenCalledWith(urls, expect.anything());
    expect(t.session.finish).not.toHaveBeenCalled();
    t.item.querySelector('button')!.click();
    expect(t.session.finish).toHaveBeenCalledTimes(1);
  });

  test('its scripts are reported as not run when the service does not answer', async () => {
    const t = await play(false);
    expect(t.events.impressionOccurred).not.toHaveBeenCalled();
    expect(trackerInstances[0].trackURLs).toHaveBeenCalledWith(urls, { REASON: 2 });
  });
});

describe('AdsPlugin → OMID session', () => {
  test('passes omid.contentUrl, full access mode, and the creative’s Universal Ad ID', async () => {
    const sdk = installSdk();
    const { ctx } = makeCtx(true);
    const plugin = new AdsPlugin({
      allowNativeControls: false,
      omid: { accessMode: 'full', contentUrl: 'https://publisher.example/watch' },
    });
    plugin.setup(ctx);

    await playAd(plugin, ad({ universalAdIds: [{ idRegistry: 'ad-id.org', value: 'CNPA0484000H' }] }), sdk);

    expect(sdk.UniversalAdId).toHaveBeenCalledWith('CNPA0484000H', 'ad-id.org');
    expect(sdk.Context.mock.calls[0].slice(2)).toEqual([
      'https://publisher.example/watch',
      null,
      { value: 'CNPA0484000H', registry: 'ad-id.org' },
    ]);
    expect(sdk.VerificationScriptResource.mock.calls[0][3]).toBe('full');
  });

  test('a creative without a Universal Ad ID sends none', async () => {
    const sdk = installSdk();
    const { ctx } = makeCtx(true);
    const plugin = new AdsPlugin({ allowNativeControls: false });
    plugin.setup(ctx);

    await playAd(plugin, ad({ universalAdIds: [{ idRegistry: 'unknown', value: '' }] }), sdk);

    expect(sdk.UniversalAdId).not.toHaveBeenCalled();
    expect(sdk.Context.mock.calls[0].slice(2)).toEqual([null, null, null]);
  });

  test('an ad whose media file is audio is reported as audio', async () => {
    const sdk = installSdk();
    const { ctx } = makeCtx(true);
    const plugin = new AdsPlugin({ allowNativeControls: false });
    plugin.setup(ctx);

    await playAd(plugin, ad({ type: 'audio/mpeg' }), sdk);
    await playAd(plugin, ad({ type: 'video/mp4' }), sdk);

    expect(sdk.setCreativeType.mock.calls).toEqual([['audio'], ['video']]);
  });

  describe('isAutoPlay', () => {
    test('true when the first ad starts without the viewer, false when they pressed play', async () => {
      const auto = installSdk();
      const silent = makeCtx(false);
      const autoPlugin = new AdsPlugin({ allowNativeControls: false });
      autoPlugin.setup(silent.ctx);
      expect((await playAd(autoPlugin, ad(), auto)).isAutoPlay()).toBe(true);

      document.body.innerHTML = '';
      const clicked = installSdk();
      const viewer = makeCtx(true);
      const clickPlugin = new AdsPlugin({ allowNativeControls: false });
      clickPlugin.setup(viewer.ctx);
      expect((await playAd(clickPlugin, ad(), clicked)).isAutoPlay()).toBe(false);
    });

    test('a mid-roll inherits how the content started, and a new source starts over', async () => {
      const sdk = installSdk();
      const { ctx, bus, core } = makeCtx(false);
      const plugin = new AdsPlugin({ allowNativeControls: false });
      plugin.setup(ctx);

      bus.emit('playing'); // content autoplayed
      core.userInteracted = true; // the viewer interacts later
      expect((await playAd(plugin, ad(), sdk)).isAutoPlay()).toBe(true);

      bus.emit('source:set', { src: 'next.mp4' } as never);
      bus.emit('playing'); // the viewer started the next source
      expect((await playAd(plugin, ad(), sdk)).isAutoPlay()).toBe(false);
    });
  });
});
