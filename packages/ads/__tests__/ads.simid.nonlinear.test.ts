/** @jest-environment jsdom */

import type { Core, Lease, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, StateManager } from '@openplayerjs/core';
import { AdsPlugin } from '../src/ads';
import { SIMID_CREATIVE, SIMID_PLAYER, SimidSession } from '../src/simid';
import type { SimidCallbacks } from '../src/simid';
import { collectNonLinearFromXml, extractSimidNonLinear } from '../src/vast-parser';
import { vastGetMock } from './mocks/vast-client';

// SIMID non-linear ads: SIMID 1.2, "Nonlinear Ads" and the expand/collapse messages.

type Posted = { type: string; args: Record<string, unknown> };
type Tracker = { track: jest.Mock; trackURLs: jest.Mock; error: jest.Mock };

const CREATIVE = 'https://creative.example/nonlinear.html';

function nn<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('expected a value');
  return value;
}

afterEach(() => {
  document.body.innerHTML = '';
  jest.restoreAllMocks();
  jest.useRealTimers();
});

// ─── SimidSession ────────────────────────────────────────────────────────────

function session(callbacks: Partial<SimidCallbacks> = {}, nonlinearDuration?: number) {
  const iframe = document.createElement('iframe');
  iframe.src = CREATIVE;
  document.body.appendChild(iframe);
  const post = jest.fn();
  const creativeWindow = iframe.contentWindow as Window;
  jest.spyOn(creativeWindow, 'postMessage').mockImplementation(post);
  const all: SimidCallbacks = {
    onSkip: jest.fn(),
    onStop: jest.fn(),
    onPause: jest.fn(),
    onPlay: jest.fn(),
    onClickThrough: jest.fn(),
    onTrackingEvent: jest.fn(),
    onFatal: jest.fn(),
    ...callbacks,
  };
  const s = new SimidSession(iframe, document.createElement('video'), all, { nonlinearDuration });
  const receive = (type: string, args: Record<string, unknown> = {}) =>
    window.dispatchEvent(new MessageEvent('message', { data: { type, messageId: 7, args }, source: creativeWindow }));
  const posted = () => post.mock.calls.map(([message]) => message as Posted);
  return { session: s, receive, posted, creativeWindow };
}

describe('SimidSession: expandNonlinear / collapseNonlinear', () => {
  test('resolves an expansion with where the creative now is', () => {
    const dims = { x: 0, y: 0, width: 640, height: 360 };
    const { receive, posted } = session({ onExpandNonlinear: () => dims });

    receive(SIMID_CREATIVE.EXPAND_NONLINEAR);

    expect(posted()[0]).toMatchObject({ type: 'resolve', args: { messageId: 7, value: { creativeDimensions: dims } } });
  });

  test('rejects an expansion the player refuses, or cannot handle', () => {
    const refused = session({ onExpandNonlinear: () => false });
    refused.receive(SIMID_CREATIVE.EXPAND_NONLINEAR);
    expect(refused.posted()[0]).toMatchObject({ type: 'reject', args: { value: { errorCode: 1200 } } });

    document.body.innerHTML = '';
    const linear = session();
    linear.receive(SIMID_CREATIVE.EXPAND_NONLINEAR);
    expect(linear.posted()[0]).toMatchObject({ type: 'reject' });
  });

  test('collapses on request, and rejects where there is nothing to collapse', () => {
    const onCollapseNonlinear = jest.fn();
    const nonLinear = session({ onCollapseNonlinear });
    nonLinear.receive(SIMID_CREATIVE.COLLAPSE_NONLINEAR);
    expect(onCollapseNonlinear).toHaveBeenCalledTimes(1);
    expect(nonLinear.posted()[0]).toMatchObject({ type: 'resolve' });

    document.body.innerHTML = '';
    const linear = session();
    linear.receive(SIMID_CREATIVE.COLLAPSE_NONLINEAR);
    expect(linear.posted()[0]).toMatchObject({ type: 'reject' });
  });

  test('tells the creative when the player collapses it, and stays quiet once destroyed', () => {
    const { session: s, posted } = session();

    s.collapseNonlinear();
    s.destroy();
    s.collapseNonlinear();

    expect(posted().map((m) => m.type)).toEqual([SIMID_PLAYER.COLLAPSE_NONLINEAR]);
  });

  test('a non-linear session announces its duration and that the creative draws its close control', async () => {
    const nonLinear = session({}, 12);
    nonLinear.receive('createSession');
    await Promise.resolve();
    const init = nonLinear.posted().find((m) => m.type === SIMID_PLAYER.INIT);
    expect(init?.args.environmentData).toMatchObject({ nonlinearDuration: 12, closeButtonSupport: 'adHandles' });

    document.body.innerHTML = '';
    const linear = session();
    linear.receive('createSession');
    await Promise.resolve();
    const linearInit = linear.posted().find((m) => m.type === SIMID_PLAYER.INIT);
    expect(linearInit?.args.environmentData).not.toHaveProperty('nonlinearDuration');
    expect(linearInit?.args.environmentData).not.toHaveProperty('closeButtonSupport');
  });

  test('resize carries the spec dimensions, and width/height for older creatives', () => {
    const { session: s, posted } = session();

    void s.resize(640, 360).catch(() => undefined);

    expect(posted()[0]).toMatchObject({
      type: SIMID_PLAYER.RESIZE,
      args: {
        videoDimensions: expect.objectContaining({ width: expect.any(Number) }),
        creativeDimensions: expect.objectContaining({ width: expect.any(Number) }),
        fullscreen: false,
        width: 640,
        height: 360,
      },
    });
    s.destroy();
  });
});

// ─── VAST ────────────────────────────────────────────────────────────────────

describe('extractSimidNonLinear', () => {
  test('finds the creative of a SIMID non-linear, as vast-client or the XML fallback parse it', () => {
    expect(
      extractSimidNonLinear({ apiFramework: 'SIMID', iframeResource: ` ${CREATIVE} `, adParameters: { value: 'p' } })
    ).toEqual({ url: CREATIVE, adParameters: 'p' });
    expect(
      extractSimidNonLinear({ apiFramework: 'simid', iFrameResource: { value: CREATIVE }, adParameters: 'q' })
    ).toEqual({ url: CREATIVE, adParameters: 'q' });
    expect(extractSimidNonLinear({ apiFramework: 'SIMID', IFrameResource: CREATIVE })).toEqual({
      url: CREATIVE,
      adParameters: '',
    });
  });

  test('ignores other non-linear ads and a SIMID one without a URL', () => {
    expect(extractSimidNonLinear({ iframeResource: CREATIVE })).toBeUndefined();
    expect(extractSimidNonLinear({ apiFramework: 'VPAID', iframeResource: CREATIVE })).toBeUndefined();
    expect(extractSimidNonLinear({ apiFramework: 'SIMID', iframeResource: '  ' })).toBeUndefined();
    expect(extractSimidNonLinear(undefined)).toBeUndefined();
  });

  test('the XML fallback keeps apiFramework and AdParameters', () => {
    const doc = new DOMParser().parseFromString(
      `<VAST><Ad><InLine><Creatives><Creative><NonLinearAds>
        <NonLinear width="300" height="60" apiFramework="SIMID">
          <IFrameResource><![CDATA[${CREATIVE}]]></IFrameResource>
          <AdParameters><![CDATA[{"a":1}]]></AdParameters>
        </NonLinear>
      </NonLinearAds></Creative></Creatives></InLine></Ad></VAST>`,
      'text/xml'
    );

    const [item] = collectNonLinearFromXml(doc);

    expect(extractSimidNonLinear(item.nonLinear)).toEqual({ url: CREATIVE, adParameters: '{"a":1}' });
  });
});

// ─── AdsPlugin ───────────────────────────────────────────────────────────────

function makeCtx() {
  const bus = new EventBus();
  const video = document.createElement('video');
  const wrapper = document.createElement('div');
  wrapper.appendChild(video);
  document.body.appendChild(wrapper);
  const commands: string[] = [];
  bus.on('cmd:pause', () => commands.push('pause'));
  bus.on('cmd:play', () => commands.push('play'));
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
  return { ctx, bus, commands };
}

function simidNonLinearParsed(duration = '00:00:03', extra: Record<string, unknown> = {}) {
  return {
    ads: [
      {
        sequence: '1',
        creatives: [
          {
            nonLinearAds: {
              nonLinears: [
                {
                  apiFramework: 'SIMID',
                  iframeResource: CREATIVE,
                  adParameters: { value: '{"a":1}' },
                  width: '300',
                  height: '60',
                  minSuggestedDuration: duration,
                  nonlinearClickThroughURLTemplate: 'https://advertiser.example',
                  nonlinearClickTrackingURLTemplates: [{ id: null, url: 'https://track.example/click' }],
                  ...extra,
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function showOverlay(
  config: Record<string, unknown> = {},
  duration?: string,
  contentPaused = false,
  extra: Record<string, unknown> = {}
) {
  jest.useFakeTimers();
  vastGetMock.mockReset();
  vastGetMock.mockResolvedValueOnce(simidNonLinearParsed(duration, extra));
  const { ctx, bus, commands } = makeCtx();
  Object.defineProperty(ctx.core.media, 'paused', { value: contentPaused, configurable: true });
  const plugin = new AdsPlugin({ allowNativeControls: false, resumeContent: true, ...config });
  plugin.setup(ctx);
  const done = plugin.playAds('https://ads.example/nonlinear.xml');
  for (let i = 0; i < 6; i++) await Promise.resolve();

  const iframe = nn(document.querySelector<HTMLIFrameElement>('.op-ads__simid-nonlinear iframe'));
  // The ad runs over the content and leaves its playback alone.
  expect(commands).toEqual([]);
  const creativeWindow = nn(iframe.contentWindow);
  const post = jest.fn();
  jest.spyOn(creativeWindow, 'postMessage').mockImplementation(post);
  let id = 100;
  const send = (type: string, args: Record<string, unknown> = {}) => {
    const messageId = ++id;
    window.dispatchEvent(
      new MessageEvent('message', { data: { type, messageId, sessionId: 's', args }, source: creativeWindow })
    );
    return messageId;
  };
  const posted = () => post.mock.calls.map(([message]) => message as Posted);
  const replyTo = (messageId: number) => posted().find((m) => m.args?.messageId === messageId);
  const tracker = () => (plugin as unknown as { tracker: Tracker }).tracker;
  const wrap = () => document.querySelector<HTMLElement>('.op-ads__nonlinear');
  return { plugin, bus, commands, iframe, send, posted, replyTo, tracker, wrap, done };
}

describe('AdsPlugin: SIMID non-linear ads', () => {
  test('mounts the creative at its VAST size instead of a plain iframe', async () => {
    const { iframe } = await showOverlay();

    expect(iframe.src).toBe(CREATIVE);
    expect(iframe.style.width).toBe('300px');
    expect(iframe.style.height).toBe('60px');
    expect(document.querySelectorAll('.op-ads__nonlinear-item iframe')).toHaveLength(1);
  });

  test('expanding pauses the content, covers the video and tracks it; collapsing undoes it', async () => {
    const { send, replyTo, commands, iframe, tracker, wrap } = await showOverlay();

    const tracked = () => tracker().track.mock.calls.map(([name]) => name);

    const expand = send(SIMID_CREATIVE.EXPAND_NONLINEAR);
    expect(replyTo(expand)?.type).toBe('resolve');
    expect(commands).toEqual(['pause']);
    expect(wrap()?.classList.contains('op-ads__nonlinear--expanded')).toBe(true);
    expect(wrap()?.style.getPropertyPriority('bottom')).toBe('important');
    expect(iframe.style.height).toBe('100%');
    expect(tracked()).toEqual(['expand', 'adExpand']);

    const collapse = send(SIMID_CREATIVE.COLLAPSE_NONLINEAR);
    expect(replyTo(collapse)?.type).toBe('resolve');
    expect(commands).toEqual(['pause', 'play']);
    expect(wrap()?.classList.contains('op-ads__nonlinear--expanded')).toBe(false);
    expect(wrap()?.style.bottom).toBe('12px');
    expect(iframe.style.height).toBe('60px');
    expect(tracked()).toEqual(['expand', 'adExpand', 'collapse', 'adCollapse']);
  });

  test('a scalable one grows with the player, tells the creative, and collapses to its scaled size', async () => {
    let resize: () => void = () => undefined;
    let size = [640, 360];
    const holder = globalThis as { ResizeObserver?: unknown };
    holder.ResizeObserver = class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {
        resize();
      }
      disconnect = jest.fn();
    };
    const spies = [
      jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size[0]),
      jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size[1]),
    ];
    try {
      const { iframe, send, posted } = await showOverlay({}, undefined, false, { scalable: true });
      const resized = () => posted().filter((m) => m.type === SIMID_PLAYER.RESIZE).length;
      send('createSession');
      expect(resized()).toBe(0);
      size = [1280, 1000];
      resize();
      expect([iframe.style.width, iframe.style.height]).toEqual(['600px', '120px']);
      expect(resized()).toBe(1);
      send(SIMID_CREATIVE.EXPAND_NONLINEAR);
      size = [320, 180];
      resize();
      expect(iframe.style.width).toBe('100%');
      send(SIMID_CREATIVE.COLLAPSE_NONLINEAR);
      expect([iframe.style.width, iframe.style.height]).toEqual(['150px', '30px']);
    } finally {
      delete holder.ResizeObserver;
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test('collapsing leaves content that was already paused alone', async () => {
    const { send, commands } = await showOverlay({}, undefined, true);

    send(SIMID_CREATIVE.EXPAND_NONLINEAR);
    send(SIMID_CREATIVE.COLLAPSE_NONLINEAR);

    expect(commands).toEqual(['pause']);
  });

  test('a second expansion answers without pausing again; a collapse when collapsed does nothing', async () => {
    const { send, commands } = await showOverlay();

    send(SIMID_CREATIVE.COLLAPSE_NONLINEAR);
    send(SIMID_CREATIVE.EXPAND_NONLINEAR);
    send(SIMID_CREATIVE.EXPAND_NONLINEAR);

    expect(commands).toEqual(['pause']);
  });

  test('the content resuming collapses an expanded ad and tells the creative first', async () => {
    const { send, bus, posted, commands } = await showOverlay();
    send(SIMID_CREATIVE.EXPAND_NONLINEAR);

    bus.emit('play');
    bus.emit('play');

    expect(posted().filter((m) => m.type === SIMID_PLAYER.COLLAPSE_NONLINEAR)).toHaveLength(1);
    expect(commands).toEqual(['pause', 'play']);
  });

  test('in a container outside the player the ad does not expand', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const { send, replyTo, commands } = await showOverlay({ nonLinearContainer: host });

    const expand = send(SIMID_CREATIVE.EXPAND_NONLINEAR);

    expect(replyTo(expand)?.type).toBe('reject');
    expect(commands).toEqual(['pause', 'play']);
    expect(host.querySelector('.op-ads__simid-nonlinear')).toBeTruthy();
  });

  test('stays up while expanded past its time, and is stopped and removed once collapsed', async () => {
    const { send, posted, done } = await showOverlay({}, '00:00:02');
    send('createSession');
    await Promise.resolve();
    send(SIMID_CREATIVE.EXPAND_NONLINEAR);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(document.querySelector('.op-ads__simid-nonlinear')).toBeTruthy();

    send(SIMID_CREATIVE.COLLAPSE_NONLINEAR);
    await jest.advanceTimersByTimeAsync(2_100);
    const stopped = posted().find((m) => m.type === SIMID_PLAYER.AD_STOPPED);
    expect(stopped).toBeTruthy();
    await jest.advanceTimersByTimeAsync(5_000);
    await done;
    expect(document.querySelector('.op-ads__simid-nonlinear')).toBeNull();
  });

  test('a stop request collapses the ad, tells the creative, then removes it', async () => {
    const { send, posted, commands } = await showOverlay();
    send('createSession');
    await Promise.resolve();
    send(SIMID_CREATIVE.EXPAND_NONLINEAR);

    send(SIMID_CREATIVE.REQUEST_STOP);

    expect(commands).toEqual(['pause', 'play']);
    expect(posted().some((m) => m.type === SIMID_PLAYER.AD_STOPPED)).toBe(true);
    expect(document.querySelector('.op-ads__simid-nonlinear')).toBeTruthy();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(document.querySelector('.op-ads__simid-nonlinear')).toBeNull();
  });

  test('a fatal error reports the code, resumes the content and removes the ad', async () => {
    const { send, tracker, commands } = await showOverlay();
    send(SIMID_CREATIVE.EXPAND_NONLINEAR);
    const error = tracker().error;

    send(SIMID_CREATIVE.FATAL, { errorCode: 1101, errorMessage: 'broken' });

    expect(error).toHaveBeenCalledWith({ ERRORCODE: '1101' });
    expect(commands).toEqual(['pause', 'play']);
    expect(document.querySelector('.op-ads__simid-nonlinear')).toBeNull();
  });

  test('clicks fire the non-linear click trackers, not the linear ones', async () => {
    const { send, tracker, bus } = await showOverlay();
    const clicks: unknown[] = [];
    bus.on('ads:clickthrough', (e) => clicks.push(e));
    const open = jest.spyOn(window, 'open').mockReturnValue(null);

    send(SIMID_CREATIVE.CLICK_THROUGH, { playerHandles: true, url: 'https://advertiser.example' });
    send(SIMID_CREATIVE.CLICK_THROUGH, { playerHandles: false, url: 'https://advertiser.example' });

    expect(open).toHaveBeenCalledTimes(1);
    expect(tracker().trackURLs).toHaveBeenCalledTimes(2);
    expect(tracker().trackURLs).toHaveBeenCalledWith([{ id: null, url: 'https://track.example/click' }]);
    expect(clicks).toHaveLength(2);
  });

  test('a non-linear ad cannot be skipped', async () => {
    const { send, replyTo } = await showOverlay();

    expect(replyTo(send(SIMID_CREATIVE.REQUEST_SKIP))?.type).toBe('reject');
  });
});
