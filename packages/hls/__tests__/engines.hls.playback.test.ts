/** @jest-environment jsdom */

import type { Core } from '@openplayerjs/core';
import { EventBus, HtmlMediaSurface, Lease, StateManager } from '@openplayerjs/core';
import type { MediaSurface } from '@openplayerjs/core';
import type { HlsConfig } from 'hls.js';
import Hls from 'hls.js';
import { HlsMediaEngine } from '../src/hls';

// Mock hls.js to drive branch coverage without loading the real library.
jest.mock('hls.js', () => {
  class MockHls {
    static _supported = true;
    static isSupported() {
      return MockHls._supported;
    }

    static Events = {
      MANIFEST_PARSED: 'MANIFEST_PARSED',
      MEDIA_ATTACHED: 'MEDIA_ATTACHED',
      LEVEL_UPDATED: 'LEVEL_UPDATED',
      LEVEL_LOADED: 'LEVEL_LOADED',
      FRAG_PARSING_METADATA: 'FRAG_PARSING_METADATA',
      SUBTITLE_TRACKS_UPDATED: 'SUBTITLE_TRACKS_UPDATED',
      ERROR: 'ERROR',
    };

    static ErrorTypes = {
      MEDIA_ERROR: 'MEDIA_ERROR',
      NETWORK_ERROR: 'NETWORK_ERROR',
      OTHER_ERROR: 'OTHER_ERROR',
    };

    private handlers = new Map<string, Set<(...args: unknown[]) => void>>();

    loadSource = jest.fn();
    attachMedia = jest.fn();
    detachMedia = jest.fn();
    startLoad = jest.fn();
    stopLoad = jest.fn();
    recoverMediaError = jest.fn();
    swapAudioCodec = jest.fn();
    destroy = jest.fn();

    constructor(readonly config: HlsConfig) {}

    on(event: string, handler: (...args: unknown[]) => void) {
      const set = this.handlers.get(event) ?? new Set();
      set.add(handler);
      this.handlers.set(event, set);
    }

    off(event: string, handler: (...args: unknown[]) => void) {
      const set = this.handlers.get(event);
      set?.delete(handler);
    }

    emit(event: string, ...args: unknown[]) {
      const set = this.handlers.get(event);
      if (!set) return;
      for (const h of Array.from(set)) h(...args);
    }
  }
  return { __esModule: true, default: MockHls };
});

// ─── Test helpers ──────────────────────────────────────────────────────────────

// String constants matching mock Hls.Events values (avoids (Hls as any).Events.X casts)
const E = {
  MANIFEST_PARSED: 'MANIFEST_PARSED',
  MEDIA_ATTACHED: 'MEDIA_ATTACHED',
  LEVEL_UPDATED: 'LEVEL_UPDATED',
  LEVEL_LOADED: 'LEVEL_LOADED',
  FRAG_PARSING_METADATA: 'FRAG_PARSING_METADATA',
  SUBTITLE_TRACKS_UPDATED: 'SUBTITLE_TRACKS_UPDATED',
  ERROR: 'ERROR',
} as const;

const ET = {
  MEDIA_ERROR: 'MEDIA_ERROR',
  NETWORK_ERROR: 'NETWORK_ERROR',
  OTHER_ERROR: 'OTHER_ERROR',
} as const;

// The mock adds emit() to simulate hls.js internal events; the real Hls.emit has a stricter signature
type HlsMockWithEmit = Hls & { emit(event: string, ...args: unknown[]): void };

// Typed alias for the mock Hls class (adds _supported which is test-only state)
type MockedHlsCtor = typeof Hls & { _supported: boolean };
const HlsMock = Hls as unknown as MockedHlsCtor;

function createTestMediaEngineContext(
  opts: { autoplay?: boolean; preload?: '' | 'none' | 'metadata' | 'auto'; leaseOwner?: string } = {}
) {
  const media = document.createElement('video');
  media.autoplay = Boolean(opts.autoplay);
  media.preload = opts.preload ?? 'metadata';
  media.play = jest.fn(() => Promise.resolve());
  media.pause = jest.fn();

  const events = new EventBus();
  const core = {
    isLive: false,
    leases: new Lease(),
    state: new StateManager('idle'),
  } as Core;

  if (opts.leaseOwner) core.leases.acquire('playback', opts.leaseOwner);

  const surface = new HtmlMediaSurface(media);
  return {
    media,
    container: media.parentElement ?? media,
    events,
    config: {},
    activeSource: { src: 'https://example.com/stream.m3u8', type: 'application/x-mpegURL' },
    core,
    surface,
    setSurface(s: MediaSurface) {
      return s;
    },
    resetSurface() {
      return surface;
    },
  };
}

type EngineConfig = ConstructorParameters<typeof HlsMediaEngine>[0];
type HlsMockInstance = HlsMockWithEmit & {
  config: HlsConfig;
  recoverMediaError: jest.Mock;
  swapAudioCodec: jest.Mock;
  destroy: jest.Mock;
};

const manifest = 'https://example.com/stream.m3u8';

function setup(config?: EngineConfig) {
  const engine = new HlsMediaEngine(config);
  const ctx = createTestMediaEngineContext();
  const errors = jest.fn();
  ctx.events.on('error', errors);
  engine.attach(ctx);
  return { engine, ctx, errors, hls: engine.getAdapter<HlsMockInstance>()! };
}

const fatal = (type: string) => ({ fatal: true, type });
const flush = () => Promise.resolve();

describe('HlsMediaEngine: unrecoverable errors reach the player', () => {
  beforeEach(() => {
    HlsMock._supported = true;
  });

  test('a fatal network error emits the player error event, after hls.js finishes dispatching', async () => {
    const { errors, hls } = setup();

    hls.emit(E.ERROR, null, fatal(ET.NETWORK_ERROR));
    expect(errors).not.toHaveBeenCalled();
    await flush();

    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledWith(null);
    expect(hls.destroy).not.toHaveBeenCalled();
  });

  test('any other fatal error destroys hls.js and emits the player error event', async () => {
    const { engine, errors, hls } = setup();

    hls.emit(E.ERROR, null, fatal(ET.OTHER_ERROR));
    await flush();

    expect(hls.destroy).toHaveBeenCalled();
    expect(engine.getAdapter()).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test('a media error is reported only once both recovery attempts are used up', async () => {
    const { errors, hls } = setup();

    hls.emit(E.ERROR, null, fatal(ET.MEDIA_ERROR)); // recover
    hls.emit(E.ERROR, null, fatal(ET.MEDIA_ERROR)); // swap codec + recover
    await flush();
    expect(errors).not.toHaveBeenCalled();

    hls.emit(E.ERROR, null, fatal(ET.MEDIA_ERROR));
    await flush();
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test('non-fatal errors are not reported', async () => {
    const { errors, hls } = setup();

    hls.emit(E.ERROR, null, { fatal: false, type: ET.NETWORK_ERROR });
    await flush();

    expect(errors).not.toHaveBeenCalled();
  });

  test('an error from a source that has since been detached is dropped', async () => {
    const { engine, ctx, errors, hls } = setup();

    hls.emit(E.ERROR, null, fatal(ET.NETWORK_ERROR));
    engine.detach(ctx);
    await flush();

    expect(errors).not.toHaveBeenCalled();
  });

  test('recovery attempts start over for the next source', () => {
    const { engine, ctx, hls } = setup();
    hls.emit(E.ERROR, null, fatal(ET.MEDIA_ERROR));
    engine.detach(ctx);

    engine.attach(ctx);
    const next = engine.getAdapter<HlsMockInstance>()!;
    next.emit(E.ERROR, null, fatal(ET.MEDIA_ERROR));

    expect(next.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(next.swapAudioCodec).not.toHaveBeenCalled();
  });
});

describe('HlsMediaEngine: configuration', () => {
  beforeEach(() => {
    HlsMock._supported = true;
  });

  test('HLS interstitial playback is off by default and can be turned back on', () => {
    expect(setup().hls.config.enableInterstitialPlayback).toBe(false);
    expect(setup({ enableInterstitialPlayback: true }).hls.config.enableInterstitialPlayback).toBe(true);
  });

  test.each(['application/x-mpegurl', 'APPLICATION/VND.APPLE.MPEGURL', 'application/x-mpegURL'])(
    'recognises the MIME type %s for a URL without an .m3u8 extension',
    (type) => {
      expect(new HlsMediaEngine().canPlay({ src: 'https://example.com/live', type })).toBe(true);
    }
  );
});

describe('HlsMediaEngine: AirPlay alongside ManagedMediaSource', () => {
  beforeEach(() => {
    HlsMock._supported = true;
  });

  // What hls.js does when it attaches through ManagedMediaSource.
  function hlsJsDisablesRemotePlayback(media: HTMLMediaElement) {
    media.disableRemotePlayback = true;
  }

  test('adds a native HLS source and re-enables remote playback, then undoes both on detach', () => {
    const { engine, ctx, hls } = setup();
    ctx.media.disableRemotePlayback = false;
    engine.detach(ctx);
    engine.attach(ctx);
    const attached = engine.getAdapter<HlsMockInstance>()!;
    expect(attached).not.toBe(hls);

    hlsJsDisablesRemotePlayback(ctx.media);
    attached.emit(E.MEDIA_ATTACHED);

    const sources = ctx.media.querySelectorAll('source');
    expect(sources).toHaveLength(1);
    expect(sources[0].type).toBe('application/x-mpegURL');
    expect(sources[0].src).toBe(manifest);
    expect(ctx.media.disableRemotePlayback).toBe(false);

    // Media-error recovery re-attaches: still exactly one source.
    hlsJsDisablesRemotePlayback(ctx.media);
    attached.emit(E.MEDIA_ATTACHED);
    expect(ctx.media.querySelectorAll('source')).toHaveLength(1);

    engine.detach(ctx);
    expect(ctx.media.querySelectorAll('source')).toHaveLength(0);
  });

  test('does nothing when hls.js did not disable remote playback', () => {
    const { ctx, hls } = setup();

    hls.emit(E.MEDIA_ATTACHED);

    expect(ctx.media.querySelectorAll('source')).toHaveLength(0);
  });

  test('a detach before hls.js finishes attaching does not leave remote playback disabled', () => {
    const { engine, ctx } = setup();
    hlsJsDisablesRemotePlayback(ctx.media);

    engine.detach(ctx);
    expect(ctx.media.disableRemotePlayback).toBeFalsy();

    engine.attach(ctx);
    hlsJsDisablesRemotePlayback(ctx.media);
    engine.getAdapter<HlsMockInstance>()!.emit(E.MEDIA_ATTACHED);
    expect(ctx.media.querySelectorAll('source')).toHaveLength(1);
  });

  test('leaves remote playback disabled when the page disabled it', () => {
    const engine = new HlsMediaEngine();
    const ctx = createTestMediaEngineContext();
    ctx.media.disableRemotePlayback = true;
    engine.attach(ctx);

    engine.getAdapter<HlsMockInstance>()!.emit(E.MEDIA_ATTACHED);

    expect(ctx.media.disableRemotePlayback).toBe(true);
    expect(ctx.media.querySelectorAll('source')).toHaveLength(0);
  });
});

describe('HlsMediaEngine: a clock that never starts (WebKit)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const setup = (state: Partial<Record<'paused' | 'ended' | 'seeking', boolean>> & { readyState?: number } = {}) => {
    const ctx = createTestMediaEngineContext();
    const media = ctx.media;
    const seeks: number[] = [];
    let clock = 0.12;
    const props = { paused: false, ended: false, seeking: false, readyState: 4, ...state };
    for (const [key, value] of Object.entries(props)) {
      Object.defineProperty(media, key, { value, configurable: true });
    }
    const engine = new HlsMediaEngine();
    engine.attach(ctx);
    Object.defineProperty(media, 'currentTime', {
      get: () => clock,
      set: (t: number) => seeks.push(t),
      configurable: true,
    });
    media.dispatchEvent(new Event('playing'));
    return { engine, ctx, seeks, tick: (t: number) => (clock = t) };
  };

  test('seeks to the same position until the clock moves, then stops', () => {
    const t = setup();
    jest.advanceTimersByTime(1000);
    expect(t.seeks).toEqual([0.12, 0.12]);
    t.tick(0.3);
    jest.advanceTimersByTime(10_000);
    expect(t.seeks).toHaveLength(2);
  });

  test('gives up after a few tries', () => {
    const t = setup();
    jest.advanceTimersByTime(60_000);
    expect(t.seeks).toHaveLength(4);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('leaves normal playback alone', () => {
    const t = setup();
    t.tick(0.6);
    jest.advanceTimersByTime(10_000);
    expect(t.seeks).toEqual([]);
  });

  test.each([{ paused: true }, { ended: true }, { seeking: true }, { readyState: 2 }])(
    'does not seek when %p',
    (state) => {
      const t = setup(state);
      jest.advanceTimersByTime(10_000);
      expect(t.seeks).toEqual([]);
    }
  );

  test('stops when the source is detached', () => {
    const t = setup();
    t.engine.detach(t.ctx);
    jest.advanceTimersByTime(10_000);
    expect(t.seeks).toEqual([]);
  });
});

describe('HlsMediaEngine: a seek that never ends (WebKit)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** A `<video>` whose seeks stay pending until `finish()`. */
  const setup = (readyState = 4) => {
    const ctx = createTestMediaEngineContext();
    const media = ctx.media;
    const seeks: number[] = [];
    let position = 0;
    const set = (key: string, value: unknown) => Object.defineProperty(media, key, { value, configurable: true });
    set('readyState', readyState);
    set('seeking', false);
    const engine = new HlsMediaEngine();
    engine.attach(ctx);
    Object.defineProperty(media, 'currentTime', {
      get: () => position,
      set: (t: number) => {
        position = t;
        seeks.push(t);
        set('seeking', true);
        media.dispatchEvent(new Event('seeking'));
      },
      configurable: true,
    });
    const finish = () => {
      set('seeking', false);
      media.dispatchEvent(new Event('seeked'));
    };
    return { engine, ctx, media, seeks, set, finish };
  };

  test('is moved a little further, until it is done', () => {
    const t = setup();
    t.media.currentTime = 5;
    jest.advanceTimersByTime(999);
    expect(t.seeks).toEqual([5]);
    jest.advanceTimersByTime(1);
    expect(t.seeks).toEqual([5, 5.001]);
    t.finish();
    jest.advanceTimersByTime(60_000);
    expect(t.seeks).toHaveLength(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('gives up after a few tries, and tries again for the next seek once one is done', () => {
    const t = setup();
    t.media.currentTime = 5;
    jest.advanceTimersByTime(60_000);
    expect(t.seeks).toHaveLength(5);
    expect(jest.getTimerCount()).toBe(0);
    t.finish();
    t.media.currentTime = 8;
    jest.advanceTimersByTime(1000);
    expect(t.seeks.slice(5)).toEqual([8, 8.001]);
  });

  test('waits for the data of the position first', () => {
    const t = setup(1);
    t.media.currentTime = 5;
    jest.advanceTimersByTime(10_000);
    expect(t.seeks).toEqual([5]);
    t.set('readyState', 4);
    jest.advanceTimersByTime(1000);
    expect(t.seeks).toEqual([5, 5.001]);
  });

  test('is left alone when it ends in time, or the source is detached', () => {
    const t = setup();
    t.media.currentTime = 5;
    t.finish();
    jest.advanceTimersByTime(10_000);
    t.media.currentTime = 8;
    t.engine.detach(t.ctx);
    jest.advanceTimersByTime(10_000);
    expect(t.seeks).toEqual([5, 8]);
  });
});

describe('HlsMediaEngine: live state before any media', () => {
  const level = (live: boolean) => ({ details: { live } });

  function setup(readyState: number) {
    const engine = new HlsMediaEngine();
    const ctx = createTestMediaEngineContext({ preload: 'none' });
    Object.defineProperty(ctx.media, 'readyState', { value: readyState, configurable: true });
    const seen: boolean[] = [];
    ctx.events.on('durationchange', () => seen.push(ctx.core.isLive));
    engine.attach(ctx);
    return {
      seen,
      load: (live: boolean, event: string = E.LEVEL_LOADED) =>
        engine.getAdapter<HlsMockWithEmit>()!.emit(event, null, level(live)),
    };
  }

  test('a live stream is announced once, after `isLive` is set', () => {
    const t = setup(0);
    t.load(true);
    t.load(true);
    expect(t.seen).toEqual([true]);
  });

  test('also when LEVEL_UPDATED comes first, as in hls.js', () => {
    const t = setup(0);
    t.load(true, E.LEVEL_UPDATED);
    t.load(true);
    expect(t.seen).toEqual([true]);
  });

  test('nothing is announced for on-demand streams, or once there is media', () => {
    const vod = setup(0);
    vod.load(false);
    const loaded = setup(1);
    loaded.load(true);
    expect([...vod.seen, ...loaded.seen]).toEqual([]);
  });
});
