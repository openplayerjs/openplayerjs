/** @jest-environment jsdom */

import { OmidSession } from '../src/omid';

// OmidSession against the surface of the IAB SDK (github.com/InteractiveAdvertisingBureau/Open-Measurement-JSClients).
// `ads.omid.test.ts` fakes the surface OmidSession expects, which is not what the SDK ships.
// `test.failing` marks a confirmed defect: it flips to a failure once fixed, so turn it into `test`.

const verification = { vendor: 'vendor', scriptUrl: 'https://verify.example/omid.js', params: 'p=1' };

function makeSdk() {
  const sessions: AdSession[] = [];
  const resources: VerificationScriptResource[] = [];
  const adEvents: AdEvents[] = [];

  class AdSession {
    start = jest.fn();
    finish = jest.fn();
    constructor() {
      sessions.push(this);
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
  }
  class Context {
    setVideoElement = jest.fn();
  }
  const Partner = jest.fn();
  const VastProperties = jest.fn();
  const published = { AdSession, AdEvents, MediaEvents, Context, Partner, VastProperties, VerificationScriptResource };

  return { published, sessions, resources, adEvents };
}

function install(namespace: unknown) {
  (window as unknown as { OmidSessionClient?: unknown }).OmidSessionClient = namespace;
}

const session = () => new OmidSession(document.createElement('video'), [verification]);

afterEach(() => install(undefined));

describe('OMID: the SDK as published', () => {
  test.failing('creates a session from OmidSessionClient.default', () => {
    const sdk = makeSdk();
    install({ default: sdk.published });

    session();

    expect(sdk.sessions).toHaveLength(1);
  });
});

// The rest hand OmidSession the flat `VideoEvents` shape it looks for, to reach the behaviour behind it.
describe('OMID: session behaviour', () => {
  function installAssumedShape() {
    const sdk = makeSdk();
    const videoEvents = { loaded: jest.fn(), start: jest.fn() };
    install({ ...sdk.published, VideoEvents: jest.fn(() => videoEvents) });
    return sdk;
  }

  // The access mode is the resource's 4th argument (default: full); Context has no setAccessMode.
  test.failing('gives verification scripts limited access by default', () => {
    const sdk = installAssumedShape();

    session();

    expect(sdk.resources[0].accessMode).toBe('limited');
  });

  test.failing('starts the ad session once', () => {
    const sdk = installAssumedShape();

    session().impression();

    expect(sdk.sessions[0].start).toHaveBeenCalledTimes(1);
  });

  test.failing('reports `loaded` through AdEvents', () => {
    const sdk = installAssumedShape();

    session().loaded();

    expect(sdk.adEvents[0].loaded).toHaveBeenCalledTimes(1);
  });

  test('an SDK that throws during setup leaves a session that does nothing', () => {
    install({
      Partner: jest.fn(() => {
        throw new Error('broken SDK');
      }),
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
    const sdk = installAssumedShape();
    const s = session();
    sdk.adEvents[0].impressionOccurred.mockImplementation(() => {
      throw new Error('broken SDK');
    });

    expect(() => s.impression()).not.toThrow();
  });
});
