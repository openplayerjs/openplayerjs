/** @jest-environment jsdom */

import type { Core, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, getOverlayManager, Lease, StateManager } from '@openplayerjs/core';
import { AdsPlugin } from '../src/ads';
import { SIMID_CREATIVE, SIMID_PLAYER } from '../src/simid';
import { vastGetMock } from './mocks/vast-client';

// The wiring between a playing ad and its SIMID creative / OMID session.

type Posted = { type: string; args: Record<string, unknown> };

const linearCreative = (extra: Record<string, unknown> = {}) => ({
  mediaFiles: [{ type: 'video/mp4', fileURL: 'https://ads.example/ad.mp4', bitrate: 500, width: 640, height: 360 }],
  ...extra,
});
const simidCreative = linearCreative({
  interactiveCreativeFile: { apiFramework: 'SIMID', fileURL: 'https://creative.example/simid.html' },
});
const adVerifications = [{ vendor: 'vendor', resource: 'https://verify.example/omid.js' }];

function makeCtx() {
  const bus = new EventBus();
  const media = document.createElement('video');
  document.body.appendChild(media);
  const dispose = new DisposableStore();
  const ctx: PluginContext = {
    core: { media } as unknown as Core,
    events: bus,
    state: new StateManager('playing'),
    leases: new Lease(),
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  return { ctx, bus };
}

type Tracker = {
  track(event: string): void;
  trackURLs(urls: string[]): void;
  error(macros: { ERRORCODE: string }): void;
};

const tracker = (plugin: AdsPlugin) => (plugin as unknown as { strategy: { tracker: Tracker } }).strategy.tracker;

const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

async function playAd(ads: unknown[] = [{ creatives: [simidCreative], adVerifications }], config = {}) {
  const { ctx, bus } = makeCtx();
  const plugin = new AdsPlugin({ allowNativeControls: true, breaks: [], ...config });
  plugin.setup(ctx);
  const seen: string[] = [];
  const names = [
    'ads:impression',
    'ads:skip',
    'ads:clickthrough',
    'ads:allAdsCompleted',
    'ads:error',
    'cmd:play',
    'cmd:pause',
  ];
  for (const e of names) {
    bus.on(e as 'cmd:play', () => seen.push(e));
  }
  const durations: number[] = [];
  const quartiles: number[] = [];
  bus.on('ads:duration', ({ duration }) => durations.push(duration));
  bus.on('ads:quartile', ({ quartile }) => quartiles.push(quartile));
  vastGetMock.mockResolvedValue({ ads });
  const done = plugin.playAds('https://ads.example/vast.xml');
  await flush();

  const video = document.querySelector('video.op-ads__media') as HTMLVideoElement;
  Object.defineProperty(video, 'duration', { value: 30, configurable: true });
  const iframe = () => document.querySelector('.op-ads__simid iframe') as HTMLIFrameElement | null;
  const posted: Posted[] = [];
  const frame = iframe();
  if (frame?.contentWindow) {
    jest.spyOn(frame.contentWindow, 'postMessage').mockImplementation((m: unknown) => void posted.push(m as Posted));
  }
  const fromCreative = async (type: string, args: Record<string, unknown> = {}) => {
    const source = frame?.contentWindow;
    window.dispatchEvent(new MessageEvent('message', { data: { type, messageId: 7, args }, source }));
    await flush();
  };
  const fire = (type: string) => video.dispatchEvent(new Event(type));
  const playTo = (seconds: number) => {
    Object.defineProperty(video, 'currentTime', { value: seconds, configurable: true });
    fire('timeupdate');
  };
  const end = async () => {
    fire('ended');
    await done;
    await flush();
  };

  const overlay = () => getOverlayManager(ctx.core).active;

  return { bus, plugin, video, iframe, posted, seen, durations, quartiles, overlay, fromCreative, fire, playTo, end };
}

beforeEach(() => {
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  jest.spyOn(window, 'open').mockImplementation(() => null);
});

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  jest.restoreAllMocks();
  delete (window as unknown as { OmidSessionClient?: unknown }).OmidSessionClient;
});

describe('SIMID during ad playback', () => {
  test('mounts the creative for the ad and removes it when the ad ends', async () => {
    const ad = await playAd();
    expect(ad.iframe()?.src).toBe('https://creative.example/simid.html');

    await ad.end();

    expect(ad.iframe()).toBeNull();
    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('passes pause, play and click-through requests on to the player', async () => {
    const ad = await playAd();
    ad.seen.length = 0;

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_PAUSE);
    await ad.fromCreative(SIMID_CREATIVE.REQUEST_PLAY);
    await ad.fromCreative(SIMID_CREATIVE.CLICK_THROUGH, { url: 'https://advertiser.example' });

    expect(ad.seen).toEqual(['cmd:pause', 'cmd:play', 'ads:clickthrough']);
    expect(window.open).toHaveBeenCalled();
  });

  test('ends the break on requestStop', async () => {
    const ad = await playAd();

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_STOP);

    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('drops the session after a creative fatal error', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');
    await ad.fromCreative(SIMID_CREATIVE.FATAL);
    ad.posted.length = 0;

    ad.playTo(10);

    expect(ad.posted).toHaveLength(0);
  });

  test('forwards ad progress and volume to the creative', async () => {
    const ad = await playAd();

    ad.playTo(10);
    ad.fire('volumechange');

    expect(ad.posted.map((m) => m.type)).toEqual(
      expect.arrayContaining([SIMID_PLAYER.AD_PROGRESS, SIMID_PLAYER.AD_VOLUME])
    );
  });

  test('applies the volume a creative asks for', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');
    ad.posted.length = 0;

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_VOLUME, { volume: 0.3, muted: true });

    expect(ad.video.volume).toBeCloseTo(0.3);
    expect(ad.video.muted).toBe(true);
    expect(ad.posted[0]).toMatchObject({ type: 'resolve', args: { messageId: 7 } });
  });

  test('stops the ad when the creative reports a fatal error', async () => {
    const ad = await playAd();
    ad.fire('playing');
    await ad.fromCreative('createSession');

    await ad.fromCreative(SIMID_CREATIVE.FATAL, { errorCode: 1101 });
    await flush();

    expect(ad.iframe()).toBeNull();
    expect(ad.seen).toContain('ads:allAdsCompleted');
    expect(document.querySelector('video.op-ads__media')).toBeNull();
  });

  test('sends the trackers a reportTracking request names', async () => {
    const ad = await playAd();
    const sent = jest.spyOn(tracker(ad.plugin), 'trackURLs');

    await ad.fromCreative(SIMID_CREATIVE.REPORT_TRACKING, { trackingUrls: ['https://metrics.example/x'] });

    expect(sent).toHaveBeenCalledWith(['https://metrics.example/x']);
    expect(ad.posted[0]).toMatchObject({ type: 'resolve', args: { messageId: 7 } });
  });

  test('reports a creative fatal error to the VAST error tracker and unloads the creative', async () => {
    const ad = await playAd();
    const reported = jest.spyOn(tracker(ad.plugin), 'error');

    await ad.fromCreative(SIMID_CREATIVE.FATAL, { errorCode: 1101 });

    expect(reported).toHaveBeenCalledWith({ ERRORCODE: '1101' });
    expect(ad.iframe()).toBeNull();
  });

  test('tracks a click-through the creative opened itself without opening another page', async () => {
    const ad = await playAd();

    await ad.fromCreative(SIMID_CREATIVE.CLICK_THROUGH, { playerHandles: false });

    expect(ad.seen).toContain('ads:clickthrough');
    expect(window.open).not.toHaveBeenCalled();
  });

  test('sends adSkipped, not adStopped, when the creative skips the ad', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_SKIP);

    const types = ad.posted.map((m) => m.type);
    expect(types).toContain(SIMID_PLAYER.AD_SKIPPED);
    expect(types).not.toContain(SIMID_PLAYER.AD_STOPPED);
    // The reply to the request comes first.
    expect(types.lastIndexOf('resolve')).toBeLessThan(types.indexOf(SIMID_PLAYER.AD_SKIPPED));
  });

  test('unloads the creative as soon as it acknowledges the end of the ad', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');
    ad.fire('ended');
    await flush();
    expect(ad.iframe()?.style.display).toBe('none');
    const stopped = ad.posted.find((m) => m.type === SIMID_PLAYER.AD_STOPPED) as Posted & { messageId: number };

    await ad.fromCreative('resolve', { messageId: stopped.messageId });

    expect(ad.iframe()).toBeNull();
  });

  test('does not count a reportTracking request as an ad impression', async () => {
    const ad = await playAd();
    ad.seen.length = 0;

    await ad.fromCreative(SIMID_CREATIVE.REPORT_TRACKING, { trackingUrls: ['https://metrics.example/x'] });

    expect(ad.seen).not.toContain('ads:impression');
  });

  test('tells the creative the ad stopped', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');

    await ad.end();

    expect(ad.posted.map((m) => m.type)).toContain(SIMID_PLAYER.AD_STOPPED);
  });

  test('tells the creative the player handles skipping for a skippable ad', async () => {
    const ad = await playAd([{ creatives: [{ ...simidCreative, skipDelay: 5 }] }]);

    await ad.fromCreative('createSession');

    const init = ad.posted.find((m) => m.type === SIMID_PLAYER.INIT);
    expect(init?.args.environmentData).toMatchObject({ skippableState: 'playerHandles' });
  });
});

describe('OMID during ad playback', () => {
  function installSdk() {
    const events = {
      start: jest.fn(),
      firstQuartile: jest.fn(),
      midpoint: jest.fn(),
      thirdQuartile: jest.fn(),
      complete: jest.fn(),
      pause: jest.fn(),
      volumeChange: jest.fn(),
      bufferStart: jest.fn(),
      bufferFinish: jest.fn(),
      playerStateChange: jest.fn(),
      adUserInteraction: jest.fn(),
    };
    const sessions = {
      error: jest.fn(),
      start: jest.fn(),
      finish: jest.fn(),
      setCreativeType: jest.fn(),
      setImpressionType: jest.fn(),
      registerSessionObserver: (observer: (event: { type: string }) => void) => observer({ type: 'sessionStart' }),
    };
    const AdSession = jest.fn(() => sessions);
    const setVideoElement = jest.fn();
    (window as unknown as { OmidSessionClient: unknown }).OmidSessionClient = {
      default: {
        Partner: jest.fn(),
        VerificationScriptResource: jest.fn(),
        Context: jest.fn(() => ({ setVideoElement })),
        AdSession,
        MediaEvents: jest.fn(() => events),
        AdEvents: jest.fn(() => ({ impressionOccurred: jest.fn(), loaded: jest.fn() })),
        VastProperties: jest.fn(),
      },
    };
    return { events, sessions, AdSession, setVideoElement };
  }

  test('measures the ad video, not the content video', async () => {
    const sdk = installSdk();

    const ad = await playAd();

    expect(sdk.setVideoElement).toHaveBeenCalledWith(ad.video);
  });

  test('reports playback progress and closes the session with the break', async () => {
    const sdk = installSdk();
    const ad = await playAd();

    ad.fire('playing');
    ad.playTo(8);
    ad.playTo(16);
    ad.playTo(23);
    ad.playTo(30);
    ad.fire('volumechange');
    await ad.end();

    expect(sdk.events.start).toHaveBeenCalledWith(30, 1);
    for (const quartile of ['firstQuartile', 'midpoint', 'thirdQuartile', 'complete', 'volumeChange'] as const) {
      expect(sdk.events[quartile]).toHaveBeenCalledTimes(1);
    }
    expect(sdk.sessions.finish).toHaveBeenCalledTimes(1);
  });

  // The SDK loads these itself, in the sandbox the access mode asks for.
  test('does not run verification scripts directly in the publisher page', async () => {
    installSdk();

    await playAd();

    expect(document.head.querySelector('script[src="https://verify.example/omid.js"]')).toBeNull();
  });

  test('measures each ad of a pod in its own session', async () => {
    const sdk = installSdk();
    const ad = await playAd([
      { sequence: '1', creatives: [linearCreative()], adVerifications },
      { sequence: '2', creatives: [linearCreative()], adVerifications },
    ]);

    ad.fire('ended');
    await flush();

    expect(sdk.AdSession).toHaveBeenCalledTimes(2);
  });

  test('reports a click on the ad as a user interaction', async () => {
    const sdk = installSdk();
    const ad = await playAd([
      { creatives: [linearCreative({ videoClickThroughURLTemplate: 'https://adv.example' })], adVerifications },
    ]);
    ad.fire('playing');

    ad.video.dispatchEvent(new MouseEvent('click'));

    expect(sdk.events.adUserInteraction).toHaveBeenCalledWith('click');
  });

  test('reports a SIMID click-through as a user interaction', async () => {
    const sdk = installSdk();
    const ad = await playAd();

    await ad.fromCreative(SIMID_CREATIVE.CLICK_THROUGH, { url: 'https://adv.example' });

    expect(sdk.events.adUserInteraction).toHaveBeenCalledWith('click');
  });

  test('reports a stall as buffering, and the end of it', async () => {
    const sdk = installSdk();
    const ad = await playAd();
    ad.fire('playing');

    ad.fire('waiting');
    ad.fire('waiting');
    expect(sdk.events.bufferStart).toHaveBeenCalledTimes(1);
    expect(sdk.events.bufferFinish).not.toHaveBeenCalled();

    ad.fire('playing');
    expect(sdk.events.bufferFinish).toHaveBeenCalledTimes(1);
  });

  test('does not call the wait before the first frame buffering', async () => {
    const sdk = installSdk();
    const ad = await playAd();

    ad.fire('waiting');

    expect(sdk.events.bufferStart).not.toHaveBeenCalled();
  });

  test('reports entering and leaving fullscreen', async () => {
    const sdk = installSdk();
    const ad = await playAd();
    ad.fire('playing');
    const fullscreen = (element: Element | null) => {
      Object.defineProperty(document, 'fullscreenElement', { value: element, configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
    };

    fullscreen(ad.video.parentElement);
    fullscreen(ad.video.parentElement);
    fullscreen(null);

    expect(sdk.events.playerStateChange.mock.calls).toEqual([['fullscreen'], ['normal']]);
    delete (document as unknown as { fullscreenElement?: unknown }).fullscreenElement;
  });

  test('reports the failure of the ad media to the session', async () => {
    const sdk = installSdk();
    const ad = await playAd();

    ad.fire('error');

    expect(sdk.sessions.error).toHaveBeenCalledWith('media', expect.any(String));
  });

  test('does not report a pause before the ad has started', async () => {
    const ad = await playAd();
    const reported: string[] = [];
    ad.plugin.bus?.on('ads:pause', () => reported.push('pause'));
    ad.plugin.bus?.on('ads:resume', () => reported.push('resume'));

    ad.fire('pause');
    ad.fire('playing');

    expect(reported).toEqual([]);
  });

  // Browsers fire `pause` just before `ended` when media plays to its end.
  test('sends the VAST pause tracker for a real pause, not for the end of the ad', async () => {
    const ad = await playAd();
    ad.fire('playing');
    const tracked = jest.spyOn(tracker(ad.plugin), 'track');

    ad.fire('pause');
    expect(tracked.mock.calls).toEqual([['pause']]);

    tracked.mockClear();
    Object.defineProperty(ad.video, 'ended', { value: true, configurable: true });
    ad.fire('pause');
    expect(tracked).not.toHaveBeenCalled();
  });

  test('does not report a pause when the ad finishes on its own', async () => {
    const sdk = installSdk();
    const ad = await playAd();
    ad.fire('playing');
    Object.defineProperty(ad.video, 'ended', { value: true, configurable: true });

    ad.fire('pause');

    expect(sdk.events.pause).not.toHaveBeenCalled();
  });
});

describe('SIMID: the creative changes the ad duration', () => {
  // The video is 30 s long (see playAd).
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const stopCodes = (ad: { posted: Posted[] }) =>
    ad.posted.filter((m) => m.type === SIMID_PLAYER.AD_STOPPED).map((m) => m.args.code);

  /** Plays the ad's media through to its end. */
  const playMedia = async (ad: Awaited<ReturnType<typeof playAd>>) => {
    ad.fire('playing');
    ad.playTo(30);
    ad.fire('ended');
    await flush();
  };

  async function extendedAd(duration: number, config = {}) {
    const ad = await playAd(undefined, config);
    await ad.fromCreative('createSession');
    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration });
    return ad;
  }

  test('tells the creative the player allows a variable duration', async () => {
    const ad = await playAd();

    await ad.fromCreative('createSession');

    const init = ad.posted.find((m) => m.type === SIMID_PLAYER.INIT);
    expect(init?.args.environmentData).toMatchObject({ variableDurationAllowed: true });
  });

  test('resolves the request and reports the new duration', async () => {
    const ad = await extendedAd(35);

    expect(ad.posted.find((m) => m.type === 'resolve' && m.args.messageId === 7)).toBeTruthy();
    expect(ad.durations).toContain(35);
    ad.fire('playing');
    ad.playTo(10);
    expect(ad.durations[ad.durations.length - 1]).toBe(35);
    expect(ad.overlay()).toMatchObject({ mode: 'countdown', duration: 35, value: 25 });
  });

  test('keeps the ad up after its media ends until the new duration runs out', async () => {
    const ad = await extendedAd(35);

    await playMedia(ad);
    jest.advanceTimersByTime(4000);
    await flush();

    expect(ad.seen).not.toContain('ads:allAdsCompleted');
    expect(ad.iframe()?.style.display).not.toBe('none');
    expect(ad.overlay()).toMatchObject({ mode: 'countdown', duration: 35 });
    expect(ad.overlay()?.value).toBeCloseTo(1, 0);

    jest.advanceTimersByTime(1000);
    await flush();
    jest.advanceTimersByTime(500); // the creative has this long to acknowledge adStopped
    await flush();

    expect(stopCodes(ad)).toEqual([2]);
    expect(ad.seen).toContain('ads:allAdsCompleted');
    expect(ad.iframe()).toBeNull();
  });

  test('keeps the quartiles and complete tied to the media', async () => {
    const ad = await extendedAd(35);
    const complete = jest.spyOn(tracker(ad.plugin), 'complete' as never);

    await playMedia(ad);

    expect(ad.quartiles).toEqual([0, 25, 50, 75, 100]);
    expect(complete).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(3000);
    await flush();
    expect(ad.quartiles).toEqual([0, 25, 50, 75, 100]);
  });

  test('with an unknown duration, keeps the ad up until the creative asks to stop', async () => {
    const ad = await extendedAd(-2, { simidMaxExtension: 0 });

    await playMedia(ad);
    jest.advanceTimersByTime(60_000);
    await flush();

    expect(ad.seen).not.toContain('ads:allAdsCompleted');
    expect(ad.durations).not.toContain(-2);
    expect(ad.overlay()).toMatchObject({ mode: 'normal', duration: 0 });

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_STOP);
    jest.advanceTimersByTime(500);
    await flush();

    expect(stopCodes(ad)).toEqual([4]);
    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('ends an ad of unknown duration 30 seconds after its media by default', async () => {
    const ad = await extendedAd(-2);

    await playMedia(ad);
    jest.advanceTimersByTime(29_000);
    await flush();
    expect(ad.seen).not.toContain('ads:allAdsCompleted');

    jest.advanceTimersByTime(1000);
    await flush();
    jest.advanceTimersByTime(500);
    await flush();

    expect(stopCodes(ad)).toEqual([3]);
    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('rejects a duration past the configured limit with 1202, and accepts one at the limit', async () => {
    const ad = await playAd(undefined, { simidMaxExtension: 10 });
    await ad.fromCreative('createSession');
    ad.posted.length = 0;

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 41 });
    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 40 });

    expect(ad.posted).toMatchObject([{ type: 'reject', args: { value: { errorCode: 1202 } } }, { type: 'resolve' }]);
    expect(ad.durations).toEqual([40]);
  });

  test('a request made while the ad is held does not restart the limit', async () => {
    const ad = await extendedAd(-2, { simidMaxExtension: 10 });
    await playMedia(ad);
    jest.advanceTimersByTime(8000);
    await flush();

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: -2 });
    jest.advanceTimersByTime(2000);
    await flush();
    jest.advanceTimersByTime(500);
    await flush();

    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('ends the ad early when the new duration is shorter than its media', async () => {
    const ad = await extendedAd(12);

    ad.fire('playing');
    ad.playTo(11);
    await flush();
    expect(ad.seen).not.toContain('ads:allAdsCompleted');

    ad.playTo(12);
    await flush();
    jest.advanceTimersByTime(500);
    await flush();

    expect(ad.seen).toContain('ads:allAdsCompleted');
    expect(ad.quartiles).not.toContain(100);
  });

  test('lets the user skip the ad while it outlasts its media', async () => {
    const ad = await playAd([{ creatives: [{ ...simidCreative, skipDelay: 5 }] }]);
    await ad.fromCreative('createSession');
    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: -2 });
    await playMedia(ad);

    // The skip seeks to the end of the media first.
    Object.defineProperty(ad.video, 'currentTime', { value: 30, writable: true, configurable: true });
    ad.plugin.requestSkip('button');
    await flush();
    jest.advanceTimersByTime(500);
    await flush();

    expect(ad.seen).toContain('ads:allAdsCompleted');
    expect(ad.posted.map((m) => m.type)).toContain(SIMID_PLAYER.AD_SKIPPED);
  });

  test('rejects a duration that is neither positive nor -2', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');
    ad.posted.length = 0;

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: -1 });

    expect(ad.posted[0]).toMatchObject({ type: 'reject', args: { messageId: 7 } });
    await playMedia(ad);
    jest.advanceTimersByTime(500);
    await flush();
    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('ends with the media when the new duration is no longer than it', async () => {
    const ad = await extendedAd(30);

    ad.fire('ended');
    await flush();
    jest.advanceTimersByTime(500);
    await flush();

    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('times the extension from the playhead when the media reports no duration', async () => {
    const ad = await extendedAd(35);
    Object.defineProperty(ad.video, 'duration', { value: Infinity, configurable: true });

    await playMedia(ad);
    jest.advanceTimersByTime(4000);
    await flush();
    expect(ad.seen).not.toContain('ads:allAdsCompleted');

    jest.advanceTimersByTime(1000);
    await flush();
    jest.advanceTimersByTime(500); // the adStopped reply window
    await flush();
    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('does not replay the media when play is requested while the ad outlasts it', async () => {
    const ad = await playAd(undefined, { allowNativeControls: false });
    await ad.fromCreative('createSession');
    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 35 });
    const play = jest.mocked(ad.video.play);
    play.mockClear();
    ad.bus.emit('cmd:play');
    expect(play).toHaveBeenCalledTimes(1);
    await playMedia(ad);
    play.mockClear();
    ad.posted.length = 0;

    ad.bus.emit('cmd:play');
    await ad.fromCreative(SIMID_CREATIVE.REQUEST_PLAY);

    expect(play).not.toHaveBeenCalled();
    expect(ad.posted[0]).toMatchObject({ type: 'reject', args: { messageId: 7 } });
  });

  test('a replay through native controls does not end the ad early', async () => {
    const ad = await extendedAd(-2);
    await playMedia(ad);

    ad.fire('ended');
    await flush();
    jest.advanceTimersByTime(500);
    await flush();
    expect(ad.seen).not.toContain('ads:allAdsCompleted');

    await ad.fromCreative(SIMID_CREATIVE.REQUEST_STOP);
    jest.advanceTimersByTime(500);
    await flush();
    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  test('refuses a duration change once the ad has ended', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');
    await playMedia(ad);
    ad.posted.length = 0;

    // The creative is still up, waiting to acknowledge adStopped.
    await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 45 });

    expect(ad.posted[0]).toMatchObject({ type: 'reject', args: { messageId: 7 } });
  });

  test('ignores a media error or load timeout that arrives after the ad ended', async () => {
    const ad = await playAd(undefined, { mediaLoadTimeout: 100 });
    await ad.fromCreative('createSession');
    const vastError = jest.spyOn(tracker(ad.plugin), 'error');

    ad.fire('ended');
    jest.advanceTimersByTime(200);
    ad.fire('error');
    await flush();

    expect(ad.seen).not.toContain('ads:error');
    expect(vastError).not.toHaveBeenCalled();
  });

  test('without a duration change the ad still ends with its media', async () => {
    const ad = await playAd();
    await ad.fromCreative('createSession');

    await playMedia(ad);
    jest.advanceTimersByTime(500);
    await flush();

    expect(stopCodes(ad)).toEqual([2]);
    expect(ad.seen).toContain('ads:allAdsCompleted');
  });

  const elapse = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    await flush();
  };
  const skipButton = () => document.querySelector('.op-ads__skip-btn') as HTMLButtonElement;

  describe('skip offset past the media end', () => {
    async function heldSkippableAd(duration: number, skipDelay: number, config = {}) {
      const ad = await playAd([{ creatives: [{ ...simidCreative, skipDelay }] }], config);
      await ad.fromCreative('createSession');
      await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration });
      Object.defineProperty(ad.video, 'currentTime', { value: 30, writable: true, configurable: true });
      ad.fire('playing');
      ad.fire('timeupdate');
      ad.fire('ended');
      await flush();
      return ad;
    }

    test.each([45, -2])('unlocks while the ad is held (duration %s)', async (duration) => {
      const ad = await heldSkippableAd(duration, 40, { simidMaxExtension: 0 });

      await elapse(8000);
      expect(skipButton().textContent).toBe('2');
      ad.plugin.requestSkip('button');
      expect(ad.seen).not.toContain('ads:skip');

      await elapse(2000);
      expect(skipButton().textContent).toBe('Skip Ad');
      expect(skipButton().style.pointerEvents).toBe('auto');
      ad.plugin.requestSkip('button');
      await flush();
      await elapse(500);

      expect(ad.seen).toContain('ads:skip');
      expect(ad.seen).toContain('ads:allAdsCompleted');
    });
  });

  describe('pausing while the ad is held', () => {
    async function heldAd(config = {}) {
      const ad = await extendedAd(45, config);
      const states: string[] = [];
      ad.bus.on('ads:pause', () => states.push('pause'));
      ad.bus.on('ads:resume', () => states.push('resume'));
      await playMedia(ad);
      await elapse(2000);
      ad.posted.length = 0;
      return { ...ad, states };
    }
    const mediaMessages = (ad: { posted: Posted[] }) =>
      ad.posted.map((m) => m.type).filter((t) => t === SIMID_PLAYER.AD_PAUSED || t === SIMID_PLAYER.AD_PLAYING);

    test.each([true, false])('cmd:pause stops the countdown until cmd:play (native controls: %s)', async (native) => {
      const ad = await heldAd({ allowNativeControls: native });
      const play = jest.mocked(ad.video.play);
      play.mockClear();

      ad.bus.emit('cmd:pause');
      ad.bus.emit('cmd:pause');
      await elapse(60_000);
      expect(ad.overlay()).toMatchObject({ value: 13 });
      expect(ad.seen).not.toContain('ads:allAdsCompleted');

      ad.bus.emit('cmd:play');
      ad.bus.emit('cmd:play');
      await elapse(12_000);
      expect(ad.seen).not.toContain('ads:allAdsCompleted');
      await elapse(1000);
      await elapse(500);

      expect(ad.seen).toContain('ads:allAdsCompleted');
      expect(ad.states).toEqual(['pause', 'resume']);
      expect(mediaMessages(ad)).toEqual([SIMID_PLAYER.AD_PAUSED, SIMID_PLAYER.AD_PLAYING]);
      expect(play).not.toHaveBeenCalled();
    });

    test('the creative can pause, then resume with requestPlay', async () => {
      const ad = await heldAd();

      await ad.fromCreative(SIMID_CREATIVE.REQUEST_PAUSE);
      await elapse(60_000);
      expect(ad.overlay()).toMatchObject({ value: 13 });
      ad.posted.length = 0;

      await ad.fromCreative(SIMID_CREATIVE.REQUEST_PLAY);
      expect(ad.posted.find((m) => m.args.messageId === 7)?.type).toBe('resolve');
      await elapse(13_000);
      await elapse(500);
      expect(ad.seen).toContain('ads:allAdsCompleted');
    });

    test('a creative that pauses itself cannot outlast simidMaxExtension', async () => {
      const ad = await playAd();
      await ad.fromCreative('createSession');
      await ad.fromCreative(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: -2 });
      await playMedia(ad);
      await elapse(10_000);
      await ad.fromCreative(SIMID_CREATIVE.REQUEST_PAUSE);
      await elapse(10_000);
      await ad.fromCreative(SIMID_CREATIVE.REQUEST_PLAY);
      await ad.fromCreative(SIMID_CREATIVE.REQUEST_PAUSE);
      await elapse(9000);
      expect(ad.seen).not.toContain('ads:allAdsCompleted');

      await elapse(1000);
      await elapse(500);

      expect(stopCodes(ad)).toEqual([3]);
      expect(ad.seen).toContain('ads:allAdsCompleted');
    });

    describe('between the end of the media and its `ended` event', () => {
      async function endingAd(duration: number, config = {}) {
        const ad = await extendedAd(duration, config);
        const states: string[] = [];
        ad.bus.on('ads:pause', () => states.push('pause'));
        ad.bus.on('ads:resume', () => states.push('resume'));
        ad.fire('playing');
        ad.playTo(30);
        Object.defineProperty(ad.video, 'ended', { value: true, configurable: true });
        return { ...ad, states };
      }

      test('a pause by the viewer holds the ad paused', async () => {
        const ad = await endingAd(45, { simidMaxExtension: 15 });

        ad.bus.emit('cmd:pause');
        ad.fire('ended');
        await elapse(60_000);

        expect(ad.states).toEqual(['pause']);
        expect(ad.overlay()).toMatchObject({ value: 15, playing: false });
        expect(ad.seen).not.toContain('ads:allAdsCompleted');
      });

      test('a pause by the creative holds the ad paused, until simidMaxExtension', async () => {
        const ad = await endingAd(-2, { simidMaxExtension: 3 });

        await ad.fromCreative(SIMID_CREATIVE.REQUEST_PAUSE);
        ad.fire('ended');
        await elapse(2000);
        expect(ad.states).toEqual(['pause']);
        expect(ad.seen).not.toContain('ads:allAdsCompleted');

        await elapse(1000);
        await elapse(500);
        expect(stopCodes(ad)).toEqual([3]);
        expect(ad.seen).toContain('ads:allAdsCompleted');
      });

      test('a play after the pause takes it back', async () => {
        const ad = await endingAd(45);

        ad.bus.emit('cmd:pause');
        ad.bus.emit('cmd:play');
        ad.fire('ended');
        await elapse(15_000);
        await elapse(500);

        expect(ad.states).toEqual([]);
        expect(ad.seen).toContain('ads:allAdsCompleted');
      });
    });

    test('tells the player UI whether the held ad is running', async () => {
      const ad = await extendedAd(45);
      const states: string[] = [];
      for (const e of ['playing', 'pause'] as const) ad.bus.on(e, () => states.push(e));
      ad.fire('playing');
      expect(ad.overlay()?.playing).toBeUndefined();
      states.length = 0;

      ad.playTo(30);
      ad.fire('pause');
      ad.fire('ended');
      expect(ad.overlay()?.playing).toBe(true);
      ad.bus.emit('cmd:pause');
      expect(ad.overlay()?.playing).toBe(false);
      ad.bus.emit('cmd:play');
      expect(ad.overlay()?.playing).toBe(true);

      expect(states).toEqual(['pause', 'playing', 'pause', 'playing']);
    });

    test('a replay through native controls ends a pause', async () => {
      const ad = await heldAd();
      ad.bus.emit('cmd:pause');

      ad.fire('ended');
      await elapse(13_000);
      await elapse(500);

      expect(ad.seen).toContain('ads:allAdsCompleted');
    });

    test('paused time does not count towards simidMaxExtension', async () => {
      const ad = await heldAd({ simidMaxExtension: 15 });

      ad.bus.emit('cmd:pause');
      await elapse(60_000);
      ad.bus.emit('cmd:play');
      await elapse(12_000);

      expect(ad.seen).not.toContain('ads:allAdsCompleted');
    });
  });

  describe('ads:timeupdate', () => {
    type Update = { currentTime: number; duration: number; remainingTime?: number };
    async function watched(duration: number, config = {}) {
      const ad = await extendedAd(duration, config);
      const updates: Update[] = [];
      ad.bus.on('ads:timeupdate', ({ currentTime, duration, remainingTime }) =>
        updates.push({ currentTime, duration, remainingTime })
      );
      return { ...ad, updates };
    }

    test('follows the extended duration, during the media and while held', async () => {
      const ad = await watched(45);
      ad.fire('playing');
      ad.playTo(10);
      expect(ad.updates.at(-1)).toEqual({ currentTime: 10, duration: 45, remainingTime: 35 });

      await playMedia(ad);
      await elapse(5000);
      expect(ad.updates.at(-1)).toEqual({ currentTime: 35, duration: 45, remainingTime: 10 });

      await elapse(10_000);
      expect(ad.updates.at(-1)).toEqual({ currentTime: 45, duration: 45, remainingTime: 0 });
    });

    test('a listener can skip the held ad from ads:timeupdate', async () => {
      const ad = await watched(-2);
      await playMedia(ad);
      Object.defineProperty(ad.video, 'currentTime', { value: 30, writable: true, configurable: true });
      ad.bus.on('ads:timeupdate', () => ad.plugin.requestSkip('api'));

      await elapse(250);
      await elapse(500);

      expect(ad.seen.filter((e) => e === 'ads:skip')).toHaveLength(1);
      expect(ad.seen).toContain('ads:allAdsCompleted');
      expect(jest.getTimerCount()).toBe(0);
    });

    test('with an unknown duration, keeps counting and omits the remaining time', async () => {
      const ad = await watched(-2);
      ad.fire('playing');
      ad.playTo(10);
      expect(ad.updates.at(-1)).toEqual({ currentTime: 10, duration: 30, remainingTime: undefined });

      await playMedia(ad);
      await elapse(5000);
      expect(ad.updates.at(-1)).toEqual({ currentTime: 35, duration: 35, remainingTime: undefined });
    });
  });
});
