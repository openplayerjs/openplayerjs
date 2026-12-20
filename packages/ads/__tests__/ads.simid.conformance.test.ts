/** @jest-environment jsdom */

import { SIMID_CREATIVE, SimidSession } from '../src/simid';
import type { SimidCallbacks } from '../src/simid';
import { extractSimidUrl } from '../src/vast-parser';

// SimidSession against the IAB SIMID spec (github.com/InteractiveAdvertisingBureau/SIMID).
// `test.failing` marks a confirmed defect: it flips to a failure once fixed, so turn it into `test`.

const CREATIVE_URL = 'https://creative.example/simid.html';

type Posted = { type: string; args: Record<string, unknown> };

function setup() {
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
  };
  const video = document.createElement('video');
  const session = new SimidSession(iframe, video, callbacks);

  const receive = (type: string, args: Record<string, unknown> = {}, init: MessageEventInit = {}) =>
    window.dispatchEvent(new MessageEvent('message', { data: { type, messageId: 7, args }, ...init }));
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
  // Any frame on the page can postMessage the player. Today it is obeyed as if it were the creative.
  test.failing('ignores requests sent by a window other than the creative iframe', () => {
    const { callbacks, receive } = setup();
    const other = document.createElement('iframe');
    document.body.appendChild(other);
    const source = other.contentWindow as Window;

    receive(SIMID_CREATIVE.REQUEST_SKIP, {}, { source });
    receive(SIMID_CREATIVE.CLICK_THROUGH, { url: 'https://evil.example' }, { source });

    expect(callbacks.onSkip).not.toHaveBeenCalled();
    expect(callbacks.onClickThrough).not.toHaveBeenCalled();
  });

  // The first message of any kind pins the reply origin, so an unrelated widget cuts the creative off.
  test.failing('keeps replying to the creative after an unrelated message from another origin', () => {
    const { session, post, receive } = setup();

    receive('some-widget:ready', {}, { origin: 'https://unrelated.example' });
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

  test.failing('handles SIMID:Creative:clickThru', () => {
    const { callbacks, receive } = setup();

    receive('SIMID:Creative:clickThru', { url: 'https://advertiser.example', playerHandles: true });

    expect(callbacks.onClickThrough).toHaveBeenCalledWith('https://advertiser.example');
  });

  test.failing('handles SIMID:Creative:fatalError with its errorCode argument', () => {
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
    test.failing(`replies to ${type}`, () => {
      const { receive, resolvedIds } = setup();

      receive(type);

      expect(resolvedIds()).toContain(7);
    });
  }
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

  test.failing("does not give one ad's interactive creative to another ad", () => {
    const plainCreative = { mediaFiles: [{ fileURL: 'https://ads.example/plain.mp4' }] };

    expect(extractSimidUrl(plainCreative, doc)).toBeUndefined();
  });
});
