/** @jest-environment jsdom */

import { SIMID_CREATIVE, SIMID_PLAYER, SIMID_STOP_CODE, SimidSession } from '../src/simid';
import type { SimidCallbacks } from '../src/simid';
import { extractSimidUrl } from '../src/vast-parser';

// SimidSession against the IAB SIMID spec (github.com/InteractiveAdvertisingBureau/SIMID).

const CREATIVE_URL = 'https://creative.example/simid.html';

type Posted = { type: string; args: Record<string, unknown> };

function setup(extra: Partial<SimidCallbacks> = {}) {
  const iframe = document.createElement('iframe');
  iframe.src = CREATIVE_URL;
  document.body.appendChild(iframe);
  const post = jest.fn();
  const creativeWindow = iframe.contentWindow as Window;
  jest.spyOn(creativeWindow, 'postMessage').mockImplementation(post);

  const callbacks: SimidCallbacks = {
    onSkip: jest.fn(),
    onStop: jest.fn(),
    onPause: jest.fn(),
    onPlay: jest.fn(),
    onClickThrough: jest.fn(),
    onTrackingEvent: jest.fn(),
    onFatal: jest.fn(),
    ...extra,
  };
  const video = document.createElement('video');
  const session = new SimidSession(iframe, video, callbacks);

  const receive = (type: string, args: Record<string, unknown> = {}, init: MessageEventInit = {}) =>
    window.dispatchEvent(
      new MessageEvent('message', { data: { type, messageId: 7, args }, source: creativeWindow, ...init })
    );
  const posted = () => post.mock.calls.map(([message]) => message as Posted);
  const resolvedIds = () =>
    posted()
      .filter((m) => m.type === 'resolve')
      .map((m) => m.args.messageId);

  return { session, callbacks, video, post, posted, resolvedIds, receive };
}

afterEach(() => {
  document.body.innerHTML = '';
  jest.restoreAllMocks();
});

describe('SIMID: who is allowed to talk to the player', () => {
  // Any frame on the page can postMessage the player.
  test('ignores requests sent by a window other than the creative iframe', () => {
    const { callbacks, receive } = setup();
    const other = document.createElement('iframe');
    document.body.appendChild(other);
    const source = other.contentWindow as Window;

    receive(SIMID_CREATIVE.REQUEST_SKIP, {}, { source });
    receive(SIMID_CREATIVE.CLICK_THROUGH, { url: 'https://evil.example' }, { source });

    expect(callbacks.onSkip).not.toHaveBeenCalled();
    expect(callbacks.onClickThrough).not.toHaveBeenCalled();
  });

  // Only the creative may pin the reply origin.
  test('keeps replying to the creative after an unrelated message from another origin', () => {
    const { session, post, receive } = setup();

    receive('some-widget:ready', {}, { origin: 'https://unrelated.example', source: window });
    session.progress(1, 10);

    expect(post.mock.calls[0][1]).toBe('https://creative.example');
  });
});

describe('SIMID: message names and replies from the spec', () => {
  test('answers getMediaState with the current media state', () => {
    const { receive, posted } = setup();

    receive(SIMID_CREATIVE.GET_MEDIA_STATE);

    expect(posted()[0]).toMatchObject({ type: 'resolve', args: { messageId: 7, value: { paused: true } } });
  });

  test('handles SIMID:Creative:clickThru', () => {
    const { callbacks, receive } = setup();

    receive('SIMID:Creative:clickThru', { url: 'https://advertiser.example', playerHandles: true });

    expect(callbacks.onClickThrough).toHaveBeenCalledWith('https://advertiser.example');
  });

  test('handles SIMID:Creative:fatalError with its errorCode argument', () => {
    const { callbacks, receive } = setup();

    receive('SIMID:Creative:fatalError', { errorCode: 1100, errorMessage: 'boom' });

    expect(callbacks.onFatal).toHaveBeenCalledWith(1100, 'boom');
  });

  // The creative waits for resolve/reject before it updates its own UI.
  for (const type of [
    SIMID_CREATIVE.REQUEST_PAUSE,
    SIMID_CREATIVE.REQUEST_PLAY,
    SIMID_CREATIVE.REQUEST_SKIP,
    SIMID_CREATIVE.REQUEST_STOP,
  ]) {
    test(`replies to ${type}`, () => {
      const { receive, resolvedIds } = setup();

      receive(type);

      expect(resolvedIds()).toContain(7);
    });
  }
});

describe('SIMID: replies carry the outcome', () => {
  test('ignores a message that names no sender', () => {
    const { callbacks, receive } = setup();

    receive(SIMID_CREATIVE.REQUEST_SKIP, {}, { source: null });

    expect(callbacks.onSkip).not.toHaveBeenCalled();
  });

  test('rejects a skip the player cannot do', () => {
    const { callbacks, receive, posted } = setup();
    jest.mocked(callbacks.onSkip).mockReturnValue(false);

    receive(SIMID_CREATIVE.REQUEST_SKIP);

    expect(posted()[0]).toMatchObject({ type: 'reject', args: { messageId: 7 } });
  });

  test('rejects a clickThru with nowhere to go', () => {
    const { callbacks, receive, posted } = setup();

    receive(SIMID_CREATIVE.CLICK_THROUGH, { playerHandles: true });

    expect(posted()[0]).toMatchObject({ type: 'reject', args: { value: { errorCode: 1214 } } });
    expect(callbacks.onClickThrough).not.toHaveBeenCalled();
  });

  test('does not open a page the creative says it opened itself', () => {
    const { callbacks, receive, resolvedIds } = setup();

    receive(SIMID_CREATIVE.CLICK_THROUGH, { playerHandles: false, url: 'https://advertiser.example' });

    expect(callbacks.onClickThrough).not.toHaveBeenCalled();
    expect(resolvedIds()).toContain(7);
  });

  test('still accepts the message names used before the spec ones', () => {
    const { callbacks, receive } = setup();

    receive('SIMID:Creative:clickThrough', { url: 'https://advertiser.example' });
    receive('SIMID:Creative:fatal');

    expect(callbacks.onClickThrough).toHaveBeenCalledWith('https://advertiser.example');
    expect(callbacks.onFatal).toHaveBeenCalledWith(901, 'Creative fatal error');
  });
});

describe('SIMID: volume, navigation and fullscreen requests', () => {
  const fullscreen = (element: Element | null, exit?: () => Promise<void>) => {
    Object.defineProperty(document, 'fullscreenElement', { value: element, configurable: true });
    Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true });
  };
  afterEach(() => {
    delete (document as unknown as { fullscreenElement?: unknown }).fullscreenElement;
    delete (document as unknown as { exitFullscreen?: unknown }).exitFullscreen;
  });

  test('rejects a volume change that is out of range or has no handler', () => {
    const { callbacks, receive, posted } = setup();

    receive(SIMID_CREATIVE.REQUEST_CHANGE_VOLUME, { volume: 3, muted: false });
    receive(SIMID_CREATIVE.REQUEST_CHANGE_VOLUME, { volume: 0.5, muted: false });

    expect(posted().map((m) => m.type)).toEqual(['reject', 'reject']);
    expect(callbacks.onChangeVolume).toBeUndefined();
  });

  test('rejects a volume change the player did not apply', () => {
    const { callbacks, receive, posted } = setup();
    callbacks.onChangeVolume = jest.fn(() => false);

    receive(SIMID_CREATIVE.REQUEST_CHANGE_VOLUME, { volume: 0.5, muted: false });

    expect(posted()[0]).toMatchObject({ type: 'reject' });
  });

  test('tells the creative on the web that it opens landing pages itself', () => {
    const { receive, posted } = setup();

    receive(SIMID_CREATIVE.REQUEST_NAVIGATION, { uri: 'https://advertiser.example' });

    expect(posted()[0]).toMatchObject({ type: 'reject', args: { value: { errorCode: 1214 } } });
  });

  test('advertises that the creative handles navigation', async () => {
    const { session, posted } = setup();

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'createSession', messageId: 1, sessionId: 's', args: {} },
        source: (session as unknown as { iframe: HTMLIFrameElement }).iframe.contentWindow,
      })
    );
    await Promise.resolve();

    const init = posted().find((m) => m.type === 'SIMID:Player:init');
    expect(init?.args).toMatchObject({ environmentData: { navigationSupport: 'adHandles' } });
  });

  test('leaves fullscreen when asked, and rejects when it is not in fullscreen', async () => {
    const { receive, posted } = setup();
    const exit = jest.fn(async () => undefined);

    receive(SIMID_CREATIVE.REQUEST_EXIT_FULLSCREEN);
    fullscreen(document.body, exit);
    receive(SIMID_CREATIVE.REQUEST_EXIT_FULLSCREEN);
    await Promise.resolve();

    expect(exit).toHaveBeenCalledTimes(1);
    expect(posted().map((m) => m.type)).toEqual(['reject', 'resolve']);
  });

  test('rejects a request for fullscreen when already in fullscreen', () => {
    const { receive, posted } = setup();
    fullscreen(document.body);

    receive(SIMID_CREATIVE.REQUEST_FULLSCREEN);

    expect(posted()[0]).toMatchObject({ type: 'reject' });
  });
});

describe('SIMID: creative detection in an ad pod', () => {
  const doc = new DOMParser().parseFromString(
    `<VAST version="4.1">
      <Ad id="interactive"><InLine><Creatives><Creative><Linear><MediaFiles>
        <InteractiveCreativeFile apiFramework="SIMID">${CREATIVE_URL}</InteractiveCreativeFile>
      </MediaFiles></Linear></Creative></Creatives></InLine></Ad>
      <Ad id="plain"><InLine><Creatives><Creative><Linear><MediaFiles>
        <MediaFile type="video/mp4">https://ads.example/plain.mp4</MediaFile>
      </MediaFiles></Linear></Creative></Creatives></InLine></Ad>
    </VAST>`,
    'text/xml'
  );

  test('gives an ad in a pod its own interactive creative', () => {
    const interactive = { mediaFiles: [{ fileURL: 'https://ads.example/interactive.mp4' }] };
    const withOwnMedia = new DOMParser().parseFromString(
      new XMLSerializer()
        .serializeToString(doc)
        .replace(
          '<InteractiveCreativeFile',
          '<MediaFile>https://ads.example/interactive.mp4</MediaFile><InteractiveCreativeFile'
        ),
      'text/xml'
    );

    expect(extractSimidUrl(interactive, withOwnMedia)).toBe(CREATIVE_URL);
  });

  test("does not give one ad's interactive creative to another ad", () => {
    const plainCreative = { mediaFiles: [{ fileURL: 'https://ads.example/plain.mp4' }] };

    expect(extractSimidUrl(plainCreative, doc)).toBeUndefined();
  });
});

describe('SIMID: ad duration changes', () => {
  const init = async (session: SimidSession, posted: () => Posted[]) => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'createSession', messageId: 1, sessionId: 's', args: {} },
        source: (session as unknown as { iframe: HTMLIFrameElement }).iframe.contentWindow,
      })
    );
    await Promise.resolve();
    return posted().find((m) => m.type === SIMID_PLAYER.INIT);
  };

  // With variableDurationAllowed false, the creative must not request a duration change, pause or play.
  test('advertises a variable duration only when the player can change it', async () => {
    const withHandler = setup({ onRequestChangeAdDuration: jest.fn() });
    expect((await init(withHandler.session, withHandler.posted))?.args).toMatchObject({
      environmentData: { variableDurationAllowed: true },
    });
    document.body.innerHTML = '';

    const without = setup();
    expect((await init(without.session, without.posted))?.args).toMatchObject({
      environmentData: { variableDurationAllowed: false },
    });
  });

  test('passes the duration argument on, -2 meaning unknown', () => {
    const onRequestChangeAdDuration = jest.fn();
    const { receive } = setup({ onRequestChangeAdDuration });

    receive(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 42.5 });
    receive(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: -2 });

    expect(onRequestChangeAdDuration.mock.calls.map(([duration]) => duration)).toEqual([42.5, -2]);
  });

  test('rejects a duration that is neither positive nor -2 with error 1202', () => {
    const onRequestChangeAdDuration = jest.fn();
    const { receive, posted } = setup({ onRequestChangeAdDuration });

    receive(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: -1 });
    receive(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 'soon' });

    expect(onRequestChangeAdDuration).not.toHaveBeenCalled();
    expect(posted().map((m) => m.args)).toEqual([
      expect.objectContaining({ value: expect.objectContaining({ errorCode: 1202 }) }),
      expect.objectContaining({ value: expect.objectContaining({ errorCode: 1202 }) }),
    ]);
  });

  test('replies with the outcome the player gives', () => {
    const { receive, posted } = setup({
      onRequestChangeAdDuration: (duration, resolve, reject) => (duration > 0 ? resolve() : reject(1200, 'no')),
    });

    receive(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 40 });
    receive(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: -2 });

    expect(posted().map((m) => m.type)).toEqual(['resolve', 'reject']);
  });

  test('rejects the request when the player cannot change the duration', () => {
    const { receive, posted } = setup();

    receive(SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION, { duration: 40 });

    expect(posted()[0]).toMatchObject({ type: 'reject', args: { messageId: 7 } });
  });

  test('adStopped carries the stop code', () => {
    const { session, posted } = setup();

    void session.stop(SIMID_STOP_CODE.CREATIVE_INITIATED);
    void session.stop();

    expect(posted().map((m) => m.args)).toEqual([{ code: 4 }, { code: 0 }]);
  });
});

test('a creative removed before it answers a resize leaves no unhandled rejection', async () => {
  const { session, receive } = setup();
  const pending = jest.spyOn(session, 'resize');
  const handled = jest.spyOn(Promise.prototype, 'catch');
  receive(SIMID_CREATIVE.REQUEST_RESIZE);
  expect(handled.mock.contexts).toContain(pending.mock.results[0].value);
  session.destroy();
});
