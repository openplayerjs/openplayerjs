/**
 * @jest-environment jsdom
 */
import { OmidSession } from '../src/omid';

/** `window` view for stubbing the ambient OMID SDK global without `any`. */
const winOmid = window as unknown as { OmidSessionClient?: unknown };
/** The published client puts its API under `default`. */
const install = (sdk: unknown) => {
  winOmid.OmidSessionClient = { default: sdk };
};

function makeVideo(): HTMLVideoElement {
  const v = document.createElement('video');
  Object.defineProperty(v, 'duration', { value: 30, writable: true });
  Object.defineProperty(v, 'volume', { value: 1, writable: true });
  Object.defineProperty(v, 'muted', { value: false, writable: true });
  return v;
}

function makeOmidSdk(overrides: Record<string, unknown> = {}) {
  const adSession = {
    start: jest.fn(),
    finish: jest.fn(),
    setCreativeType: jest.fn(),
    setImpressionType: jest.fn(),
    // Confirms the session straight away, so events are reported as they are made.
    registerSessionObserver: jest.fn((observer: (event: { type: string }) => void) =>
      observer({ type: 'sessionStart' })
    ),
  };
  const mediaEvents = {
    start: jest.fn(),
    firstQuartile: jest.fn(),
    midpoint: jest.fn(),
    thirdQuartile: jest.fn(),
    complete: jest.fn(),
    pause: jest.fn(),
    resume: jest.fn(),
    skipped: jest.fn(),
    volumeChange: jest.fn(),
    playerStateChange: jest.fn(),
    adUserInteraction: jest.fn(),
    bufferStart: jest.fn(),
    bufferFinish: jest.fn(),
  };
  const adEvents = {
    impressionOccurred: jest.fn(),
    loaded: jest.fn(),
  };

  const sdk = {
    Partner: jest.fn().mockImplementation(() => ({})),
    VerificationScriptResource: jest.fn().mockImplementation(() => ({})),
    Context: jest.fn().mockImplementation(() => ({ setVideoElement: jest.fn() })),
    AdSession: jest.fn().mockImplementation(() => adSession),
    MediaEvents: jest.fn().mockImplementation(() => mediaEvents),
    AdEvents: jest.fn().mockImplementation(() => adEvents),
    VastProperties: jest.fn().mockImplementation(() => ({})),
    ...overrides,
  };

  return { sdk, adSession, mediaEvents, adEvents };
}

describe('OmidSession', () => {
  const verifications = [{ vendor: 'test.com-omid', scriptUrl: 'https://test.com/omid.js', params: 'ctx=1' }];

  afterEach(() => {
    delete winOmid.OmidSessionClient;
  });

  // ─── What the SDK is told ─────────────────────────────────────────────────────

  describe('partner, context and creative type', () => {
    const contextArgs = (sdk: ReturnType<typeof makeOmidSdk>['sdk']) => (sdk.Context as jest.Mock).mock.calls[0];

    it('reports the partner as OpenPlayerJS with the build version (dev from source)', () => {
      const { sdk } = makeOmidSdk();
      install(sdk);

      new OmidSession(makeVideo(), verifications);

      expect(sdk.Partner).toHaveBeenCalledWith('OpenPlayerJS', 'dev');
    });

    it('sends no content URL or Universal Ad ID unless given', () => {
      const UniversalAdId = jest.fn();
      const { sdk } = makeOmidSdk({ UniversalAdId });
      install(sdk);

      new OmidSession(makeVideo(), verifications);

      expect(contextArgs(sdk).slice(2)).toEqual([null, null, null]);
      expect(UniversalAdId).not.toHaveBeenCalled();
    });

    it('passes the content URL and the Universal Ad ID to the context', () => {
      const uaid = { serialised: true };
      const UniversalAdId = jest.fn().mockImplementation(() => uaid);
      const { sdk } = makeOmidSdk({ UniversalAdId });
      install(sdk);

      new OmidSession(makeVideo(), verifications, 'limited', {
        contentUrl: 'https://publisher.example/article',
        universalAdId: { value: 'CNPA0484000H', idRegistry: 'ad-id.org' },
      });

      expect(UniversalAdId).toHaveBeenCalledWith('CNPA0484000H', 'ad-id.org');
      expect(contextArgs(sdk).slice(2)).toEqual(['https://publisher.example/article', null, uaid]);
    });

    it('drops a Universal Ad ID the client cannot take, and still starts the session', () => {
      const missing = makeOmidSdk();
      install(missing.sdk);
      new OmidSession(makeVideo(), verifications, 'limited', { universalAdId: { value: 'X', idRegistry: 'r' } });
      expect(contextArgs(missing.sdk)[4]).toBeNull();

      const throwing = makeOmidSdk({
        UniversalAdId: jest.fn().mockImplementation(() => {
          throw new Error('UniversalAdId.value must be a truthy string');
        }),
      });
      install(throwing.sdk);
      new OmidSession(makeVideo(), verifications, 'limited', { universalAdId: { value: 'X', idRegistry: 'r' } });
      expect(contextArgs(throwing.sdk)[4]).toBeNull();
      expect(throwing.adSession.start).toHaveBeenCalled();

      const neverCalled = jest.fn();
      const empty = makeOmidSdk({ UniversalAdId: neverCalled });
      install(empty.sdk);
      new OmidSession(makeVideo(), verifications, 'limited', { universalAdId: { value: '', idRegistry: 'r' } });
      expect(neverCalled).not.toHaveBeenCalled();
    });

    it('reports an audio ad as audio, using the client constant when it has one', () => {
      const withConstants = makeOmidSdk({ CreativeType: { VIDEO: 'video', AUDIO: 'audio' } });
      install(withConstants.sdk);
      new OmidSession(makeVideo(), verifications, 'limited', { creativeType: 'audio' });
      expect(withConstants.adSession.setCreativeType).toHaveBeenCalledWith('audio');

      const bare = makeOmidSdk();
      install(bare.sdk);
      new OmidSession(makeVideo(), verifications, 'limited', { creativeType: 'audio' });
      expect(bare.adSession.setCreativeType).toHaveBeenCalledWith('audio');

      const video = makeOmidSdk();
      install(video.sdk);
      new OmidSession(makeVideo(), verifications);
      expect(video.adSession.setCreativeType).toHaveBeenCalledWith('video');
    });

    it('hands full access mode to every verification script when chosen', () => {
      const { sdk } = makeOmidSdk();
      install(sdk);

      new OmidSession(makeVideo(), verifications, 'full');

      expect(sdk.VerificationScriptResource).toHaveBeenCalledWith(
        'https://test.com/omid.js',
        'test.com-omid',
        'ctx=1',
        'full'
      );
    });
  });

  // ─── isSupported() ────────────────────────────────────────────────────────────

  it('does nothing when the client cannot reach the service script', () => {
    const { sdk, adSession, mediaEvents, adEvents } = makeOmidSdk();
    Object.assign(adSession, { isSupported: jest.fn(() => false) });
    install(sdk);

    const session = new OmidSession(makeVideo(), verifications);
    session.loaded();
    session.impression();
    session.start(30, 1);
    session.destroy();

    expect(adSession.start).not.toHaveBeenCalled();
    expect(adSession.registerSessionObserver).not.toHaveBeenCalled();
    expect(adEvents.loaded).not.toHaveBeenCalled();
    expect(adEvents.impressionOccurred).not.toHaveBeenCalled();
    expect(mediaEvents.start).not.toHaveBeenCalled();
    expect(adSession.finish).not.toHaveBeenCalled();
  });

  it('starts the session when the client reaches the service script', () => {
    const { sdk, adSession } = makeOmidSdk();
    Object.assign(adSession, { isSupported: jest.fn(() => true) });
    install(sdk);

    new OmidSession(makeVideo(), verifications);

    expect(adSession.start).toHaveBeenCalledTimes(1);
  });

  // ─── isAvailable() ────────────────────────────────────────────────────────────

  it('isAvailable() returns false when SDK is not loaded', () => {
    delete winOmid.OmidSessionClient;
    expect(OmidSession.isAvailable()).toBe(false);
  });

  it('isAvailable() returns true when the session client is on window', () => {
    install(makeOmidSdk().sdk);
    expect(OmidSession.isAvailable()).toBe(true);
  });

  // ─── No-op when SDK absent ────────────────────────────────────────────────────

  it('is a graceful no-op when SDK is not loaded', () => {
    delete winOmid.OmidSessionClient;
    const session = new OmidSession(makeVideo(), verifications);
    expect(() => {
      session.impression();
      session.start(30, 1);
      session.firstQuartile();
      session.midpoint();
      session.thirdQuartile();
      session.complete();
      session.pause();
      session.resume();
      session.skipped();
      session.volumeChange(0.5);
      session.playerStateChange('normal');
      session.adUserInteraction('click');
      session.destroy();
    }).not.toThrow();
  });

  // ─── Session lifecycle ────────────────────────────────────────────────────────

  it('creates AdSession and calls start() in constructor', () => {
    const { sdk, adSession } = makeOmidSdk();
    install(sdk);

    new OmidSession(makeVideo(), verifications);

    expect(sdk.AdSession).toHaveBeenCalledTimes(1);
    expect(adSession.start).toHaveBeenCalledTimes(1);
  });

  it('creates MediaEvents with the AdSession', () => {
    const { sdk, adSession } = makeOmidSdk();
    install(sdk);

    new OmidSession(makeVideo(), verifications);

    expect(sdk.MediaEvents).toHaveBeenCalledWith(expect.objectContaining(adSession));
  });

  it('creates VerificationScriptResource for each verification', () => {
    const { sdk } = makeOmidSdk();
    install(sdk);

    new OmidSession(makeVideo(), [
      { vendor: 'a.com', scriptUrl: 'https://a.com/s.js', params: '' },
      { vendor: 'b.com', scriptUrl: 'https://b.com/s.js', params: 'p=1' },
    ]);

    expect(sdk.VerificationScriptResource).toHaveBeenCalledTimes(2);
  });

  it('sets video element on context if method is available', () => {
    const { sdk } = makeOmidSdk();
    install(sdk);
    const video = makeVideo();

    new OmidSession(video, verifications);

    // The Context instance's setVideoElement should have been called with the video
    const ctxInstance = sdk.Context.mock.results[0].value;
    expect(ctxInstance.setVideoElement).toHaveBeenCalledWith(video);
  });

  // ─── impression() ────────────────────────────────────────────────────────────

  it('impression() calls adEvents.impressionOccurred', () => {
    const { sdk, adEvents } = makeOmidSdk();
    install(sdk);

    const session = new OmidSession(makeVideo(), verifications);
    session.impression();

    expect(adEvents.impressionOccurred).toHaveBeenCalledTimes(1);
  });

  // ─── Video tracking events ────────────────────────────────────────────────────

  it('loaded() calls adEvents.loaded with VastProperties', () => {
    const { sdk, adEvents } = makeOmidSdk();
    install(sdk);

    const session = new OmidSession(makeVideo(), verifications);
    session.loaded(true, 5, false, 'preroll');

    expect(adEvents.loaded).toHaveBeenCalledTimes(1);
    expect(sdk.VastProperties).toHaveBeenCalledWith(true, 5, false, 'preroll');
  });

  it('start() calls mediaEvents.start with duration and volume', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);

    const session = new OmidSession(makeVideo(), verifications);
    session.start(30, 0.8);

    expect(mediaEvents.start).toHaveBeenCalledWith(30, 0.8);
  });

  it('firstQuartile() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.firstQuartile();
    expect(mediaEvents.firstQuartile).toHaveBeenCalledTimes(1);
  });

  it('midpoint() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.midpoint();
    expect(mediaEvents.midpoint).toHaveBeenCalledTimes(1);
  });

  it('thirdQuartile() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.thirdQuartile();
    expect(mediaEvents.thirdQuartile).toHaveBeenCalledTimes(1);
  });

  it('complete() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.complete();
    expect(mediaEvents.complete).toHaveBeenCalledTimes(1);
  });

  it('pause() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.pause();
    expect(mediaEvents.pause).toHaveBeenCalledTimes(1);
  });

  it('resume() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.resume();
    expect(mediaEvents.resume).toHaveBeenCalledTimes(1);
  });

  it('skipped() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.skipped();
    expect(mediaEvents.skipped).toHaveBeenCalledTimes(1);
  });

  it('volumeChange() passes volume to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.volumeChange(0.4);
    expect(mediaEvents.volumeChange).toHaveBeenCalledWith(0.4);
  });

  it('playerStateChange() passes state to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.playerStateChange('fullscreen');
    expect(mediaEvents.playerStateChange).toHaveBeenCalledWith('fullscreen');
  });

  it('adUserInteraction() passes type to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.adUserInteraction('click');
    expect(mediaEvents.adUserInteraction).toHaveBeenCalledWith('click');
  });

  // ─── destroy() ────────────────────────────────────────────────────────────────

  it('destroy() calls adSession.finish()', () => {
    const { sdk, adSession } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.destroy();
    expect(adSession.finish).toHaveBeenCalledTimes(1);
  });

  it('destroy() is idempotent', () => {
    const { sdk, adSession } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.destroy();
    session.destroy();
    expect(adSession.finish).toHaveBeenCalledTimes(1);
  });

  it('methods are no-ops after destroy()', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.destroy();
    session.start(30, 1);
    session.firstQuartile();
    session.pause();
    expect(mediaEvents.start).not.toHaveBeenCalled();
    expect(mediaEvents.firstQuartile).not.toHaveBeenCalled();
    expect(mediaEvents.pause).not.toHaveBeenCalled();
  });

  // ─── injectVerificationScript() ──────────────────────────────────────────────

  it('injectVerificationScript() appends a script tag to head', () => {
    const initialCount = document.head.querySelectorAll('script').length;
    OmidSession.injectVerificationScript('https://example.com/verify.js', 'ctx=42');
    const scripts = document.head.querySelectorAll('script');
    expect(scripts.length).toBe(initialCount + 1);
    const last = scripts[scripts.length - 1];
    expect(last.src).toContain('example.com/verify.js');
    expect(last.getAttribute('data-omid-verification-parameters')).toBe('ctx=42');
    last.remove();
  });

  // ─── accessMode ──────────────────────────────────────────────────────────────

  it.each([
    [undefined, 'limited'],
    ['domain' as const, 'domain'],
  ])('passes access mode %s to each verification resource as %s', (mode, expected) => {
    const { sdk } = makeOmidSdk();
    install(sdk);

    new OmidSession(makeVideo(), verifications, mode);

    expect(sdk.VerificationScriptResource).toHaveBeenCalledWith(
      'https://test.com/omid.js',
      'test.com-omid',
      'ctx=1',
      expected
    );
  });

  // ─── SDK constructor errors ───────────────────────────────────────────────────

  it('is a graceful no-op when SDK constructor throws', () => {
    const { sdk } = makeOmidSdk({
      AdSession: jest.fn().mockImplementation(() => {
        throw new Error('SDK init failed');
      }),
    });
    install(sdk);

    let session: OmidSession | undefined;
    expect(() => {
      session = new OmidSession(makeVideo(), verifications);
    }).not.toThrow();
    expect(() => session!.start(30, 1)).not.toThrow();
    expect(() => session!.destroy()).not.toThrow();
  });

  // ─── bufferStart / bufferFinish ───────────────────────────────────────────────

  it('bufferStart() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.bufferStart();
    expect(mediaEvents.bufferStart).toHaveBeenCalledTimes(1);
  });

  it('bufferFinish() delegates to mediaEvents', () => {
    const { sdk, mediaEvents } = makeOmidSdk();
    install(sdk);
    const session = new OmidSession(makeVideo(), verifications);
    session.bufferFinish();
    expect(mediaEvents.bufferFinish).toHaveBeenCalledTimes(1);
  });

  it('bufferStart() is a no-op when SDK absent', () => {
    delete winOmid.OmidSessionClient;
    const session = new OmidSession(makeVideo(), verifications);
    expect(() => session.bufferStart()).not.toThrow();
  });

  it('bufferFinish() is a no-op when SDK absent', () => {
    delete winOmid.OmidSessionClient;
    const session = new OmidSession(makeVideo(), verifications);
    expect(() => session.bufferFinish()).not.toThrow();
  });
});
