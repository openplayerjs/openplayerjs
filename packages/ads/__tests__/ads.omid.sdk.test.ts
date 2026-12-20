/** @jest-environment jsdom */

import { OmidSession } from '../src/omid';

// OmidSession against the surface of the IAB SDK (github.com/InteractiveAdvertisingBureau/Open-Measurement-JSClients):
// the API sits under `default`, and it rejects events until the service confirms the session.

const verification = { vendor: 'vendor', scriptUrl: 'https://verify.example/omid.js', params: 'p=1' };

function makeSdk() {
  const sessions: AdSession[] = [];
  const resources: VerificationScriptResource[] = [];
  const adEvents: AdEvents[] = [];
  const mediaEvents: MediaEvents[] = [];

  class AdSession {
    private observers: ((event: { type: string }) => void)[] = [];
    start = jest.fn();
    finish = jest.fn();
    setCreativeType = jest.fn();
    setImpressionType = jest.fn();
    constructor() {
      sessions.push(this);
    }
    registerSessionObserver(observer: (event: { type: string }) => void) {
      this.observers.push(observer);
    }
    /** What the OM service does once the session is up. */
    confirm() {
      for (const observer of this.observers) observer({ type: 'sessionStart' });
    }
  }
  class VerificationScriptResource {
    constructor(
      readonly resourceUrl: string,
      readonly vendorKey?: string,
      readonly verificationParameters?: string,
      readonly accessMode = 'full'
    ) {
      resources.push(this);
    }
  }
  class AdEvents {
    impressionOccurred = jest.fn();
    loaded = jest.fn();
    constructor() {
      adEvents.push(this);
    }
  }
  class MediaEvents {
    start = jest.fn();
    complete = jest.fn();
    constructor() {
      mediaEvents.push(this);
    }
  }
  class Context {
    setVideoElement = jest.fn();
  }
  const Partner = jest.fn();
  const VastProperties = jest.fn();
  const published = { AdSession, AdEvents, MediaEvents, Context, Partner, VastProperties, VerificationScriptResource };

  return { published, sessions, resources, adEvents, mediaEvents };
}

function install(namespace: unknown) {
  (window as unknown as { OmidSessionClient?: unknown }).OmidSessionClient = namespace;
}

function installSdk(key = 'default') {
  const sdk = makeSdk();
  install({ [key]: sdk.published });
  return sdk;
}

const session = () => new OmidSession(document.createElement('video'), [verification]);

afterEach(() => install(undefined));

describe('OMID: the SDK as published', () => {
  test.each(['default', '1.4.0-iab699'])('creates a video session from OmidSessionClient[%s]', (key) => {
    const sdk = installSdk(key);

    session();

    expect(sdk.sessions).toHaveLength(1);
    expect(sdk.sessions[0].setCreativeType).toHaveBeenCalledWith('video');
    expect(sdk.sessions[0].setImpressionType).toHaveBeenCalledWith('beginToRender');
    expect(sdk.sessions[0].start).toHaveBeenCalledTimes(1);
  });

  test('gives verification scripts limited access by default', () => {
    const sdk = installSdk();

    session();

    expect(sdk.resources[0]).toMatchObject({ resourceUrl: verification.scriptUrl, accessMode: 'limited' });
  });

  test('holds events until the session is confirmed, then reports them in order', () => {
    const sdk = installSdk();
    const s = session();
    const order: string[] = [];
    sdk.adEvents[0].loaded.mockImplementation(() => order.push('loaded'));
    sdk.adEvents[0].impressionOccurred.mockImplementation(() => order.push('impression'));
    sdk.mediaEvents[0].start.mockImplementation(() => order.push('start'));

    s.loaded();
    s.impression();
    s.start(10, 1);
    expect(order).toEqual([]);

    sdk.sessions[0].confirm();
    expect(order).toEqual(['loaded', 'impression', 'start']);
  });

  test('drops events that were still waiting when the ad ended', () => {
    const sdk = installSdk();
    const s = session();

    s.impression();
    s.destroy();
    sdk.sessions[0].confirm();

    expect(sdk.adEvents[0].impressionOccurred).not.toHaveBeenCalled();
    expect(sdk.sessions[0].finish).toHaveBeenCalledTimes(1);
  });

  test('is unavailable when the global holds no session client', () => {
    install({});

    expect(OmidSession.isAvailable()).toBe(false);
  });

  test('an SDK that throws during setup leaves a session that does nothing', () => {
    install({
      default: {
        AdSession: jest.fn(),
        Partner: jest.fn(() => {
          throw new Error('broken SDK');
        }),
      },
    });

    const s = session();

    expect(() => {
      s.impression();
      s.loaded();
      s.start(10, 1);
      s.destroy();
    }).not.toThrow();
  });

  test('errors thrown while reporting do not reach the caller', () => {
    const sdk = installSdk();
    const s = session();
    sdk.sessions[0].confirm();
    sdk.adEvents[0].impressionOccurred.mockImplementation(() => {
      throw new Error('broken SDK');
    });

    expect(() => s.impression()).not.toThrow();
  });
});
