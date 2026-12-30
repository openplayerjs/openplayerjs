/** @jest-environment jsdom */

import type { Core, MediaEngineContext, MediaSurface } from '@openplayerjs/core';
import { EventBus, HtmlMediaSurface, Lease, StateManager } from '@openplayerjs/core';
import Hls from 'hls.js';
import { HlsMediaEngine } from '../src/hls';

jest.mock('hls.js', () => {
  class MockHls {
    static isSupported() {
      return true;
    }
    static Events = {
      MANIFEST_LOADING: 'MANIFEST_LOADING',
      MEDIA_ATTACHING: 'MEDIA_ATTACHING',
      MANIFEST_PARSED: 'MANIFEST_PARSED',
      MEDIA_ATTACHED: 'MEDIA_ATTACHED',
      LEVEL_UPDATED: 'LEVEL_UPDATED',
      LEVEL_LOADED: 'LEVEL_LOADED',
      SUBTITLE_TRACKS_UPDATED: 'SUBTITLE_TRACKS_UPDATED',
      ERROR: 'ERROR',
    };
    static ErrorTypes = { MEDIA_ERROR: 'MEDIA_ERROR', NETWORK_ERROR: 'NETWORK_ERROR' };
    static instances: MockHls[] = [];
    private handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    // Like hls.js, which fires these before the call returns.
    loadSource = jest.fn((url: string) => this.emit('MANIFEST_LOADING', { url }));
    attachMedia = jest.fn((media: unknown) => this.emit('MEDIA_ATTACHING', { media }));
    detachMedia = jest.fn();
    startLoad = jest.fn();
    stopLoad = jest.fn();
    recoverMediaError = jest.fn();
    swapAudioCodec = jest.fn();
    destroy = jest.fn();
    constructor(readonly config: Record<string, unknown>) {
      MockHls.instances.push(this);
    }
    on(event: string, handler: (...args: unknown[]) => void) {
      this.handlers.set(event, (this.handlers.get(event) ?? new Set()).add(handler));
    }
    off(event: string, handler: (...args: unknown[]) => void) {
      this.handlers.get(event)?.delete(handler);
    }
    emit(event: string, data?: unknown) {
      for (const h of Array.from(this.handlers.get(event) ?? [])) h(event, data);
    }
  }
  return { __esModule: true, default: MockHls };
});

type MockInstance = {
  config: Record<string, unknown>;
  emit(event: string, data?: unknown): void;
  startLoad: jest.Mock;
  loadSource: jest.Mock;
  stopLoad: jest.Mock;
  recoverMediaError: jest.Mock;
  swapAudioCodec: jest.Mock;
};
type Config = ConstructorParameters<typeof HlsMediaEngine>[0];

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setup(opts: { config?: Config; autoplay?: boolean; preload?: 'none' | 'auto'; play?: jest.Mock } = {}) {
  const media = document.createElement('video');
  media.autoplay = Boolean(opts.autoplay);
  media.preload = opts.preload ?? 'auto';
  const play = opts.play ?? jest.fn(() => Promise.resolve());
  media.play = play;
  media.pause = jest.fn();
  const props: Record<string, unknown> = {
    paused: true,
    currentTime: 0,
    error: null,
    buffered: { length: 0 },
    readyState: 0,
  };
  for (const key of Object.keys(props)) {
    Object.defineProperty(media, key, { get: () => props[key], set: (v) => (props[key] = v), configurable: true });
  }
  const events = new EventBus();
  const core = { isLive: false, leases: new Lease(), state: new StateManager('idle') } as Core;
  const surface = new HtmlMediaSurface(media);
  const ctx: MediaEngineContext = {
    media,
    container: media,
    events,
    activeSource: { src: 'https://example.com/a.m3u8', type: 'application/x-mpegURL' },
    core,
    surface,
    setSurface: (s: MediaSurface) => s,
    resetSurface: () => surface,
  };
  const errors = jest.fn();
  events.on('error', errors);
  const engine = new HlsMediaEngine(opts.config);
  engine.attach(ctx);
  const hls = engine.getAdapter<MockInstance>()!;
  const dom = (name: string, state: Record<string, unknown> = {}) => {
    Object.assign(props, state);
    media.dispatchEvent(new Event(name));
  };
  return { engine, ctx, media, events, core, errors, hls, play, dom, props };
}

describe('HlsMediaEngine: re-attaching goes on as before', () => {
  const reattach = (t: ReturnType<typeof setup>) => {
    t.play.mockClear();
    // Loading a new resource pauses the element without a `pause` event.
    t.props.paused = true;
    t.hls.emit('MEDIA_ATTACHED');
  };

  test('content that was playing resumes', () => {
    const t = setup();
    t.hls.emit('MEDIA_ATTACHED');
    expect(t.play).not.toHaveBeenCalled();
    t.dom('play', { paused: false });
    reattach(t);
    expect(t.play).toHaveBeenCalledTimes(1);
  });

  test('content the viewer paused, also while it reloads, stays paused', () => {
    const t = setup();
    t.hls.emit('MEDIA_ATTACHED');
    t.dom('play', { paused: false });
    t.dom('pause', { paused: true });
    reattach(t);
    expect(t.play).not.toHaveBeenCalled();

    t.dom('play', { paused: false });
    t.events.emit('cmd:pause');
    reattach(t);
    expect(t.play).not.toHaveBeenCalled();
  });

  test('content does not resume while something else owns playback', () => {
    const t = setup();
    t.hls.emit('MEDIA_ATTACHED');
    t.dom('play', { paused: false });
    t.core.leases.acquire('playback', 'ads');
    reattach(t);
    expect(t.play).not.toHaveBeenCalled();
  });
});

describe('HlsMediaEngine: autoplay', () => {
  const blocked = () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));

  test('plays with sound where the browser allows it', async () => {
    const t = setup({ autoplay: true });
    t.hls.emit('MEDIA_ATTACHED');
    await flush();
    expect(t.play).toHaveBeenCalledTimes(1);
    expect(t.media.muted).toBe(false);
  });

  test('falls back to muted when sound is blocked', async () => {
    const t = setup({ autoplay: true, play: jest.fn(() => Promise.resolve()).mockImplementationOnce(blocked) });
    t.hls.emit('MEDIA_ATTACHED');
    await flush();
    expect(t.play).toHaveBeenCalledTimes(2);
    expect(t.media.muted).toBe(true);
  });

  test('does not mute for other failures, or once the source is gone', async () => {
    const t = setup({ autoplay: true, play: jest.fn(() => Promise.reject(new Error('aborted'))) });
    t.hls.emit('MEDIA_ATTACHED');
    await flush();
    expect(t.media.muted).toBe(false);

    const u = setup({ autoplay: true, play: jest.fn(blocked) });
    u.hls.emit('MEDIA_ATTACHED');
    u.engine.detach(u.ctx);
    await flush();
    expect(u.media.muted).toBe(false);
  });

  test('a re-attach neither mutes nor restarts paused content, and detach gives autoplay back', async () => {
    const t = setup({ autoplay: true });
    t.hls.emit('MEDIA_ATTACHED');
    t.dom('play', { paused: false });
    t.dom('pause', { paused: true });
    t.play.mockClear();
    t.hls.emit('MEDIA_ATTACHED');
    await flush();
    expect(t.play).not.toHaveBeenCalled();
    expect(t.media.muted).toBe(false);
    // The browser would autoplay the re-attached source by itself.
    expect(t.media.autoplay).toBe(false);
    t.engine.detach(t.ctx);
    expect(t.media.autoplay).toBe(true);
  });
});

describe('HlsMediaEngine: decode errors of the <video>', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['queueMicrotask'], now: 1_000_000 }));
  afterEach(() => jest.useRealTimers());

  test('are recovered from before the player hears of them', () => {
    const t = setup();
    t.dom('error', { error: { code: 3 }, currentTime: 10 });
    expect(t.hls.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(t.errors).not.toHaveBeenCalled();
  });

  test('at the same spot are reported after both recovery steps, however slowly they come', () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      t.dom('error', { error: { code: 3 }, currentTime: 10 + i / 10 });
      jest.advanceTimersByTime(10_000);
    }
    expect(t.hls.recoverMediaError).toHaveBeenCalledTimes(2);
    expect(t.hls.swapAudioCodec).toHaveBeenCalledTimes(1);
    expect(t.errors).toHaveBeenCalledTimes(1);
  });

  test('elsewhere in the stream start over', () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      t.dom('error', { error: { code: 3 }, currentTime: 10 + i * 60 });
      jest.advanceTimersByTime(60_000);
    }
    expect(t.hls.recoverMediaError).toHaveBeenCalledTimes(3);
    expect(t.hls.swapAudioCodec).not.toHaveBeenCalled();
    expect(t.errors).not.toHaveBeenCalled();
  });

  test('other errors of the <video> are reported at once', () => {
    const t = setup();
    t.dom('error', { error: { code: 4 } });
    expect(t.hls.recoverMediaError).not.toHaveBeenCalled();
    expect(t.errors).toHaveBeenCalledTimes(1);
    expect(t.errors).toHaveBeenCalledWith({ code: 4 });
  });
});

describe('HlsMediaEngine: event forwarding', () => {
  test('includes the events hls.js fires as loading starts, once each', () => {
    const { engine, ctx, events, media } = setup();
    engine.detach(ctx);
    const seen: unknown[] = [];
    for (const e of ['MANIFEST_LOADING', 'MEDIA_ATTACHING']) events.on(e, (d) => seen.push([e, d]));
    engine.attach(ctx);
    expect(seen).toEqual([
      ['MANIFEST_LOADING', { url: 'https://example.com/a.m3u8' }],
      ['MEDIA_ATTACHING', { media }],
    ]);
  });
});

describe('HlsMediaEngine: loading', () => {
  describe('preload="none", recovering while paused', () => {
    const recover = (preload: 'none' | 'auto', at: number) => {
      const t = setup({ preload });
      t.hls.emit('MEDIA_ATTACHED');
      t.dom('play', { paused: false, readyState: 4 });
      t.dom('timeupdate', { currentTime: at });
      t.dom('pause', { paused: true });
      t.hls.startLoad.mockClear();
      t.hls.stopLoad.mockClear();
      // Re-attaching empties the element.
      t.dom('timeupdate', { currentTime: 0, readyState: 0 });
      t.hls.emit('MEDIA_ATTACHED');
      return t;
    };

    test('goes back to the position, then stops loading again', () => {
      const t = recover('none', 12);
      expect(t.hls.startLoad.mock.calls).toEqual([[12]]);
      expect(t.play).not.toHaveBeenCalled();
      t.dom('seeked', { currentTime: 12, readyState: 4 });
      expect(t.hls.stopLoad).toHaveBeenCalledTimes(1);
    });

    test('loads nothing at the start, or when hls.js loads by itself', () => {
      expect(recover('none', 0).hls.startLoad).not.toHaveBeenCalled();
      expect(recover('auto', 12).hls.startLoad).not.toHaveBeenCalled();
    });
  });

  test('autoStartLoad: false waits for play, then loads', () => {
    const t = setup({ config: { autoStartLoad: false } });
    expect(t.hls.config.autoStartLoad).toBe(false);
    expect(t.hls.startLoad).not.toHaveBeenCalled();
    t.dom('play', { paused: false });
    expect(t.hls.startLoad).toHaveBeenCalledTimes(1);
  });

  test('autoStartLoad: true wins over preload="none"', () => {
    const t = setup({ config: { autoStartLoad: true }, preload: 'none' });
    expect(t.hls.config.autoStartLoad).toBe(true);
    t.dom('pause');
    expect(t.hls.stopLoad).not.toHaveBeenCalled();
  });

  test('an ad creative loads from its start whatever the content is set to', () => {
    const { engine } = setup({ config: { autoStartLoad: false, startPosition: 600, maxBufferLength: 5 } });
    engine.attachMedia(document.createElement('video'), 'https://example.com/ad.m3u8');
    const { instances } = Hls as unknown as { instances: MockInstance[] };
    expect(instances.at(-1)?.config).toMatchObject({ autoStartLoad: true, startPosition: -1, maxBufferLength: 5 });
  });

  describe('an ad creative hls.js gives up on', () => {
    const attach = () => {
      const { engine } = setup();
      const video = document.createElement('video');
      const failed = jest.fn();
      video.addEventListener('error', failed);
      const dispose = engine.attachMedia(video, 'https://example.com/ad.m3u8');
      const hls = (Hls as unknown as { instances: MockInstance[] }).instances.at(-1)!;
      return { failed, dispose, hls };
    };

    test('fires error on its <video> once, after hls.js finishes dispatching', async () => {
      const { failed, hls } = attach();
      hls.emit('ERROR', { fatal: false, type: 'NETWORK_ERROR' });
      await flush();
      expect(failed).not.toHaveBeenCalled();

      hls.emit('ERROR', { fatal: true, type: 'NETWORK_ERROR' });
      hls.emit('ERROR', { fatal: true, type: 'NETWORK_ERROR' });
      expect(failed).not.toHaveBeenCalled();
      await flush();
      expect(failed).toHaveBeenCalledTimes(1);
    });

    test('says nothing once it has been disposed of', async () => {
      const { failed, dispose, hls } = attach();
      hls.emit('ERROR', { fatal: true, type: 'NETWORK_ERROR' });
      dispose();
      await flush();
      expect(failed).not.toHaveBeenCalled();
    });
  });

  test('preload="none": seek events left over from before the load are ignored', () => {
    const t = setup({ preload: 'none' });
    const heard = jest.fn();
    for (const type of ['seeking', 'seeked', 'timeupdate']) t.media.addEventListener(type, heard);
    t.dom('seeking');
    t.dom('seeked');
    t.dom('timeupdate');
    expect(t.hls.startLoad).not.toHaveBeenCalled();
    expect(heard).not.toHaveBeenCalled();

    t.dom('play', { paused: false, readyState: 1 });
    t.dom('seeking');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  test('preload="none": a seek out of the buffer while paused loads until its frame is there', () => {
    const t = setup({ preload: 'none' });
    t.dom('play', { paused: false, readyState: 4 });
    t.dom('pause', { paused: true });
    t.hls.startLoad.mockClear();
    t.hls.stopLoad.mockClear();

    const buffered = { length: 1, start: () => 0, end: () => 4 };
    t.dom('seeking', { currentTime: 2, buffered });
    t.dom('seeked');
    expect(t.hls.startLoad).not.toHaveBeenCalled();
    expect(t.hls.stopLoad).not.toHaveBeenCalled();

    t.dom('seeking', { currentTime: 9 });
    expect(t.hls.startLoad).toHaveBeenCalledWith(9);
    t.dom('seeked');
    expect(t.hls.stopLoad).toHaveBeenCalledTimes(1);

    // Playing before the frame arrives keeps it loading.
    t.dom('seeking', { currentTime: 20 });
    t.dom('play', { paused: false });
    t.dom('seeked');
    expect(t.hls.startLoad).toHaveBeenCalledTimes(2);
    expect(t.hls.stopLoad).toHaveBeenCalledTimes(1);
  });

  test('preload="none": a pause before a seek out of the buffer is done stops loading only after it', () => {
    const t = setup({ preload: 'none' });
    const buffered = { length: 1, start: () => 0, end: () => 4 };
    t.dom('play', { paused: false, buffered });
    Object.defineProperty(t.media, 'seeking', { value: true, configurable: true });
    t.dom('seeking', { currentTime: 9 });
    t.dom('pause', { paused: true });
    expect(t.hls.stopLoad).not.toHaveBeenCalled();
    t.dom('seeked');
    expect(t.hls.stopLoad).toHaveBeenCalledTimes(1);

    // A seek inside the buffer needs no loading.
    t.dom('play', { paused: false });
    t.dom('pause', { paused: true, currentTime: 2 });
    expect(t.hls.stopLoad).toHaveBeenCalledTimes(2);
  });
});

describe('HlsMediaEngine: HLS types', () => {
  test.each(['audio/mpegurl', 'audio/x-mpegurl', 'application/x-mpegURL; codecs="avc1.42E01E"'])(
    'accepts %s for a URL without an .m3u8 extension',
    (type) => {
      expect(new HlsMediaEngine().canPlay({ src: 'https://example.com/live', type })).toBe(true);
    }
  );
  test('does not take other audio types', () => {
    expect(new HlsMediaEngine().canPlay({ src: 'https://example.com/a', type: 'audio/mpeg' })).toBe(false);
  });
});

describe('HlsMediaEngine: going on after a fatal network error', () => {
  const lose = async (t: ReturnType<typeof setup>, levels: unknown[] = [{}]) => {
    Object.assign(t.hls, { levels });
    t.hls.emit('ERROR', { fatal: true, type: 'NETWORK_ERROR' });
    await flush();
    t.hls.startLoad.mockClear();
    t.hls.loadSource.mockClear();
  };

  test('play() loads again, once per failure', async () => {
    const t = setup();
    const waiting = jest.fn();
    t.events.on('waiting', waiting);
    await lose(t);
    expect(t.errors).toHaveBeenCalledTimes(1);
    t.events.emit('cmd:play');
    t.events.emit('cmd:play');
    expect(t.hls.startLoad).toHaveBeenCalledTimes(1);
    expect(t.hls.loadSource).not.toHaveBeenCalled();
    expect(waiting).toHaveBeenCalledTimes(1);
  });

  test('so does running out of what was buffered', async () => {
    const t = setup();
    await lose(t);
    t.dom('waiting');
    expect(t.hls.startLoad).toHaveBeenCalledTimes(1);
  });

  test('a manifest that never arrived is requested again', async () => {
    const t = setup();
    await lose(t, []);
    t.events.emit('cmd:play');
    expect(t.hls.loadSource).toHaveBeenCalledWith('https://example.com/a.m3u8');
    expect(t.hls.startLoad).toHaveBeenCalledTimes(1);
  });

  test('not while something else, such as an ad, has the playback', async () => {
    const t = setup();
    await lose(t);
    t.core.leases.acquire('playback', 'ads');
    t.events.emit('cmd:play');
    expect(t.hls.startLoad).not.toHaveBeenCalled();
  });

  test('without a failure, play() loads nothing extra', () => {
    const t = setup();
    t.events.emit('cmd:play');
    t.dom('waiting');
    expect(t.hls.startLoad).not.toHaveBeenCalled();
  });
});
