/** @jest-environment jsdom */

import { Core } from '../src/core';
import type { MediaEngineContext, MediaSource } from '../src/core/media';
import type { PlayerPlugin } from '../src/core/plugin';
import { BaseMediaEngine } from '../src/engines/base';
import type { IframeMediaAdapter, IframeMediaAdapterEvents, IframePlaybackState } from '../src/engines/iframe';
import { IframeMediaSurface } from '../src/engines/iframe';

const A = 'https://example.com/a.mp4';
const B = 'https://example.com/b.mp4';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** How a promise stands once pending microtasks have run. */
async function outcome(promise: Promise<unknown>): Promise<string> {
  let result = 'pending';
  promise.then(
    () => (result = 'resolved'),
    (e: unknown) => (result = `rejected: ${e instanceof Error ? e.message : String(e)}`)
  );
  await flush();
  return result;
}

function makeMedia(...sources: string[]): HTMLVideoElement {
  const media = document.createElement('video');
  for (const src of sources) {
    const el = document.createElement('source');
    el.src = src;
    el.type = 'video/mp4';
    media.appendChild(el);
  }
  document.body.appendChild(media);
  return media;
}

// Attaches without ever becoming ready; the test emits what it needs.
class SilentEngine {
  name = 'silent-engine';
  version = '0';
  capabilities = ['media-engine'];
  priority = 100;
  attached: string[] = [];
  canPlay(_source: MediaSource) {
    return true;
  }
  attach(ctx: MediaEngineContext) {
    this.attached.push(ctx.activeSource!.src);
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  detach() {}
}

function makeAdapter() {
  const handlers = new Map<string, ((...args: unknown[]) => void)[]>();
  const adapter = {
    on: (event: string, cb: (...args: unknown[]) => void) =>
      void handlers.set(event, [...(handlers.get(event) ?? []), cb]),
    off: jest.fn(),
    mount: jest.fn(),
    destroy: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    seekTo: jest.fn(),
    setVolume: jest.fn(),
    mute: jest.fn(),
    unmute: jest.fn(),
    setPlaybackRate: jest.fn(),
    getCurrentTime: () => 0,
    getDuration: () => 100,
  };
  const send = (event: keyof IframeMediaAdapterEvents, state?: IframePlaybackState) =>
    handlers.get(event)?.forEach((cb) => cb(state));
  return { adapter: adapter as unknown as IframeMediaAdapter, send };
}

class IframeEngine extends BaseMediaEngine {
  name = 'iframe-engine';
  version = '0';
  capabilities = ['media-engine'];
  priority = 100;
  private iframe?: IframeMediaSurface;
  constructor(
    private readonly adapter: IframeMediaAdapter,
    private readonly only?: string
  ) {
    super();
  }
  canPlay(source: MediaSource) {
    return !this.only || source.src === this.only;
  }
  attach(ctx: MediaEngineContext) {
    this.iframe = new IframeMediaSurface(this.adapter);
    ctx.setSurface(this.iframe);
    this.bindSurfaceEvents(this.iframe, ctx.events);
    this.bindCommands(ctx);
  }
  detach(ctx?: MediaEngineContext) {
    this.unbindCommands();
    this.unbindSurfaceEvents();
    this.iframe?.destroy();
    ctx?.resetSurface();
  }
}

const canPlayType = () => HTMLMediaElement.prototype.canPlayType as jest.Mock;
const loadCalls = () => (HTMLMediaElement.prototype.load as jest.Mock).mock.calls.length;

describe('Core recovery', () => {
  const players: Core[] = [];
  const makeCore = (...args: ConstructorParameters<typeof Core>) => {
    const p = new Core(...args);
    players.push(p);
    return p;
  };

  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    canPlayType().mockImplementation(() => 'probably');
    players.splice(0).forEach((p) => p.destroy());
  });

  // ── the source left behind ────────────────────────────────────────────────

  describe('switching away from a native source', () => {
    test('unloads it when an iframe engine takes over', async () => {
      const media = makeMedia(A);
      const p = makeCore(media, { plugins: [new IframeEngine(makeAdapter().adapter, B)] });
      await flush();
      expect(media.src).toBe(A);

      const before = loadCalls();
      p.src = B;
      await flush();
      expect(media.getAttribute('src')).toBeNull();
      expect(loadCalls()).toBe(before + 1);
    });

    test('unloads it when nothing can play the new one', async () => {
      const media = makeMedia(A);
      const p = makeCore(media);
      await flush();
      canPlayType().mockReturnValue('');
      const before = loadCalls();
      p.src = 'https://example.com/manifest.mpd';
      await flush();
      expect(p.state.current).toBe('error');
      expect(media.getAttribute('src')).toBeNull();
      expect(loadCalls()).toBe(before + 1);
    });

    test('destroy() leaves the source on the element', async () => {
      const media = makeMedia(A);
      const p = makeCore(media);
      await flush();
      p.destroy();
      expect(media.src).toBe(A);
    });
  });

  test('setting the same src again reloads it with preload="none"', async () => {
    const media = makeMedia(A);
    media.preload = 'none';
    const p = makeCore(media);
    await flush();
    const assigned = jest.fn();
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!;
    Object.defineProperty(media, 'src', {
      configurable: true,
      get,
      set(value: string) {
        assigned(value);
        set!.call(this, value);
      },
    });

    p.src = A;
    await flush();
    expect(assigned).toHaveBeenCalledWith(A);
  });

  test('duration is not kept from the previous source', async () => {
    const { adapter, send } = makeAdapter();
    const p = makeCore(makeMedia(A), { plugins: [new IframeEngine(adapter)] });
    await flush();
    send('ready');
    expect(p.duration).toBe(100);
    p.src = B;
    expect(p.duration).toBeNaN();
  });

  test('a configured duration survives a source change', async () => {
    const p = makeCore(makeMedia(A), { duration: 42 });
    await flush();
    p.src = B;
    expect(p.duration).toBe(42);
  });

  // ── state ─────────────────────────────────────────────────────────────────

  test('a pause after an error does not hide it', async () => {
    const p = makeCore(makeMedia(A), { plugins: [new SilentEngine()] });
    await flush();
    p.events.emit('error', null);
    p.events.emit('pause'); // Chromium sends it when play() was pending
    expect(p.state.current).toBe('error');
    expect(await outcome(p.play())).toBe('rejected: null');
  });

  describe('seeking', () => {
    test.each(['ready', 'playing', 'paused'] as const)('goes back to %s', async (state) => {
      const p = makeCore(makeMedia(A), { plugins: [new SilentEngine()] });
      await flush();
      p.events.emit('loadedmetadata');
      if (state === 'playing') p.events.emit('playing');
      if (state === 'paused') p.events.emit('pause');
      p.events.emit('seeking');
      p.events.emit('seeking'); // scrubbing
      expect(p.state.current).toBe('seeking');
      p.events.emit('seeked');
      expect(p.state.current).toBe(state);
    });

    test('keeps what happened meanwhile', async () => {
      const p = makeCore(makeMedia(A), { plugins: [new SilentEngine()] });
      await flush();
      p.events.emit('playing');
      p.events.emit('seeking');
      p.events.emit('pause');
      p.events.emit('seeked');
      expect(p.state.current).toBe('paused');
    });

    test.each([
      [false, 'paused'],
      [true, 'ended'],
    ])('after the end, with the media ended=%s, is %s', async (ended, expected) => {
      const media = makeMedia(A);
      const p = makeCore(media, { plugins: [new SilentEngine()] });
      await flush();
      p.events.emit('ended');
      Object.defineProperty(media, 'ended', { value: ended, configurable: true });
      p.events.emit('seeking');
      p.events.emit('seeked');
      expect(p.state.current).toBe(expected);
    });

    test('a start position does not make an iframe engine ready early', async () => {
      const { adapter, send } = makeAdapter();
      const p = makeCore(makeMedia(A), { startTime: 30, plugins: [new IframeEngine(adapter)] });
      await flush();
      expect(p.state.current).toBe('loading');
      const ready = p.whenReady();
      expect(await outcome(ready)).toBe('pending');
      send('ready');
      expect(await outcome(ready)).toBe('resolved');
    });
  });

  // ── readiness ─────────────────────────────────────────────────────────────

  test('sources added after a play() that found none are used', async () => {
    const media = makeMedia();
    const engine = new SilentEngine();
    const p = makeCore(media, { plugins: [engine] });
    await flush();
    expect(await outcome(p.play())).toContain('empty source');

    media.src = A;
    const playing = p.play();
    expect(engine.attached).toEqual([A]);
    p.events.emit('loadedmetadata');
    expect(await outcome(playing)).toBe('resolved');
  });

  test('whenReady() rejects after an error that follows a successful load', async () => {
    const p = makeCore(makeMedia(A), { plugins: [new SilentEngine()] });
    await flush();
    p.events.emit('loadedmetadata');
    p.events.emit('error', null);
    expect(await outcome(p.whenReady())).toBe('rejected: null');
  });

  test('whenReady() waits for the next source when a loaded one fails', async () => {
    const p = makeCore(makeMedia(A, B), { plugins: [new SilentEngine()] });
    await flush();
    p.events.emit('loadedmetadata');
    p.events.emit('error', null);
    const ready = p.whenReady();
    expect(await outcome(ready)).toBe('pending');
    p.events.emit('loadedmetadata');
    expect(await outcome(ready)).toBe('resolved');
  });

  test('an engine that throws while attaching for play() is reported and the next source tried', async () => {
    const engine = new SilentEngine();
    const attach = engine.attach.bind(engine);
    engine.attach = (ctx) => {
      if (ctx.activeSource!.src === A) throw new Error('boom');
      attach(ctx);
    };
    const p = makeCore(makeMedia(A, B), { plugins: [engine] });
    const onError = jest.fn();
    p.on('error', onError);

    const playing = p.play();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(engine.attached).toEqual([B]);
    p.events.emit('loadedmetadata');
    expect(await outcome(playing)).toBe('resolved');
  });

  test('play() rejects every time when the engine throws and no source is left', async () => {
    const engine = new SilentEngine();
    engine.attach = () => {
      throw new Error('boom');
    };
    const p = makeCore(makeMedia(A), { plugins: [engine] });
    expect(await outcome(p.play())).toBe('rejected: boom');
    expect(p.state.current).toBe('error');
    expect(await outcome(p.play())).toBe('rejected: boom');
  });

  test.each([[undefined], [A]])('unplayable sources set together report one error (markup: %s)', async (markup) => {
    canPlayType().mockReturnValue('');
    const p = makeCore(markup ? makeMedia(markup) : makeMedia());
    const onError = jest.fn();
    p.on('error', onError);
    p.src = 'https://example.com/1.mpd';
    p.src = 'https://example.com/2.mpd';
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  // ── teardown ──────────────────────────────────────────────────────────────

  describe('an engine that throws while detaching', () => {
    const makeEngine = () => {
      const engine = new SilentEngine();
      engine.detach = () => {
        throw new Error('boom');
      };
      return engine;
    };

    test('does not keep the next source from loading', async () => {
      const engine = makeEngine();
      const p = makeCore(makeMedia(A), { plugins: [engine] });
      await flush();
      expect(() => (p.src = B)).not.toThrow();
      await flush();
      expect(engine.attached).toEqual([A, B]);
    });

    test('does not keep plugins from being destroyed', async () => {
      const plugin = { name: 'plugin', version: '0', destroy: jest.fn() };
      const p = makeCore(makeMedia(A), { plugins: [makeEngine(), plugin] });
      await flush();
      expect(() => p.destroy()).not.toThrow();
      expect(plugin.destroy).toHaveBeenCalledTimes(1);
    });
  });

  test('destroy() rejects a pending play(), and any later one', async () => {
    const p = makeCore(makeMedia(A), { plugins: [new SilentEngine()] });
    await flush();
    const playing = p.play();
    p.destroy();
    expect(await outcome(playing)).toContain('destroyed');
    expect(await outcome(p.play())).toContain('destroyed');
  });

  test('plugins hear nothing after destroy()', async () => {
    const onEvent = jest.fn();
    const plugin: PlayerPlugin = { name: 'plugin', version: '0', onEvent };
    const p = makeCore(makeMedia(A), { plugins: [plugin] });
    await flush();
    p.leases.acquire('playback', 'ads');
    await flush();
    onEvent.mockClear();
    p.leases.release('playback', 'ads');
    p.destroy();
    await flush();
    expect(onEvent).not.toHaveBeenCalled();
  });

  // ── determineAutoplaySupport() ────────────────────────────────────────────

  describe('determineAutoplaySupport()', () => {
    test('probes another element when the native one has nothing to play', async () => {
      const media = makeMedia(A);
      const { adapter, send } = makeAdapter();
      const p = makeCore(media, { startVolume: 0.4, plugins: [new IframeEngine(adapter)] });
      await flush();
      send('ready');
      media.play = jest.fn(() => new Promise<void>(() => undefined)); // as browsers do without a source

      const play = HTMLMediaElement.prototype.play as jest.Mock;
      play.mockClear();
      play.mockRejectedValueOnce(new Error('blocked'));
      expect(await Promise.race([p.determineAutoplaySupport(), flush().then(() => 'pending')])).toEqual({
        autoplay: true,
        muted: true,
      });
      expect(media.play).not.toHaveBeenCalled();
      expect(play).toHaveBeenCalledTimes(2);
      expect([p.volume, p.muted]).toEqual([0.4, false]);
    });

    test('runs one probe for simultaneous calls', async () => {
      const media = makeMedia(A);
      const p = makeCore(media);
      await flush();
      const both = Promise.all([p.determineAutoplaySupport(), p.determineAutoplaySupport()]);
      p.events.emit('loadedmetadata');
      const [first, second] = await both;
      expect(second).toEqual(first);
      expect(media.play).toHaveBeenCalledTimes(1);
    });

    test('does not play the media of a player destroyed while it waits', async () => {
      const media = makeMedia(A);
      const p = makeCore(media);
      await flush();
      const probing = p.determineAutoplaySupport();
      p.destroy();
      await expect(probing).resolves.toEqual({ autoplay: false, muted: false });
      expect(media.play).not.toHaveBeenCalled();
    });

    test('does not pause playback asked for during the probe', async () => {
      const media = makeMedia(A);
      const p = makeCore(media);
      await flush();
      p.events.emit('loadedmetadata');
      let resolvePlay: () => void = () => undefined;
      media.play = jest.fn(() => new Promise<void>((resolve) => (resolvePlay = resolve)));
      const probing = p.determineAutoplaySupport();
      await flush();
      const resolveProbe = resolvePlay;
      void p.play();
      resolveProbe();
      await probing;
      expect(media.pause).not.toHaveBeenCalled();
    });
  });
});
