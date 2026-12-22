/** @jest-environment jsdom */

import { Core } from '../src/core';
import type { MediaEngineContext, MediaSource } from '../src/core/media';

// Emits 'error' immediately on attach — simulates a source that fails to load.
class FailingEngine {
  name = 'failing-engine';
  version = '0';
  capabilities = ['media-engine'];
  priority = 50;
  canPlay(s: MediaSource) {
    return s.type === 'audio/mpeg';
  }
  attach(ctx: MediaEngineContext) {
    ctx.events.emit('error', null);
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  detach() {}
}

// Emits 'loadedmetadata' immediately on attach — simulates a healthy source.
class SucceedingEngine {
  name = 'succeeding-engine';
  version = '0';
  capabilities = ['media-engine'];
  priority = 100;
  canPlay(s: MediaSource) {
    return s.type === 'video/mp4';
  }
  attach(ctx: MediaEngineContext) {
    ctx.events.emit('loadedmetadata');
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  detach() {}
}

function makeAudioSource(n: number): HTMLSourceElement {
  const s = document.createElement('source');
  s.src = `https://example.com/audio-${n}.mp3`;
  s.type = 'audio/mpeg';
  return s;
}

function makeVideoSource(n: number): HTMLSourceElement {
  const s = document.createElement('source');
  s.src = `https://example.com/video-${n}.mp4`;
  s.type = 'video/mp4';
  return s;
}

describe('source fallback', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  // ── default (enabled for <source> tags) ─────────────────────────────────

  test('sourceFallback is enabled by default: second <source> tag is tried after first fails', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1)); // fails
    media.appendChild(makeVideoSource(1)); // succeeds
    document.body.appendChild(media);

    const p = new Core(media, { plugins: [new FailingEngine(), new SucceedingEngine()] });
    await Promise.resolve();

    expect(p.state.current).toBe('ready');
  });

  test('with sourceFallback: false, error transitions to error state immediately even with multiple sources', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1));
    media.appendChild(makeAudioSource(2));
    document.body.appendChild(media);

    const p = new Core(media, { sourceFallback: false, plugins: [new FailingEngine()] });
    await Promise.resolve();

    expect(p.state.current).toBe('error');
  });

  test('single programmatic src does not trigger fallback even with default sourceFallback: true', async () => {
    class HighPriorityFailingEngine {
      name = 'hp-failing-engine';
      version = '0';
      capabilities = ['media-engine'];
      priority = 999;
      canPlay(_s: MediaSource) {
        return true;
      }
      attach(ctx: MediaEngineContext) {
        ctx.events.emit('error', null);
      }
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      detach() {}
    }

    const media = document.createElement('audio');
    document.body.appendChild(media);

    const p = new Core(media, { plugins: [new HighPriorityFailingEngine()] });
    p.src = 'https://example.com/audio-1.mp3';
    await Promise.resolve();

    expect(p.state.current).toBe('error');
  });

  // ── enabled ───────────────────────────────────────────────────────────────

  test('with sourceFallback, second source is tried after first fails', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1)); // fails
    media.appendChild(makeVideoSource(1)); // succeeds
    document.body.appendChild(media);

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine(), new SucceedingEngine()],
    });
    await Promise.resolve();

    expect(p.state.current).toBe('ready');
  });

  test('with sourceFallback, cascades through multiple failing sources until one succeeds', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1)); // fails
    media.appendChild(makeAudioSource(2)); // fails
    media.appendChild(makeVideoSource(1)); // succeeds
    document.body.appendChild(media);

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine(), new SucceedingEngine()],
    });
    await Promise.resolve();

    expect(p.state.current).toBe('ready');
  });

  test('with sourceFallback, enters error state only when all sources are exhausted', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1));
    media.appendChild(makeAudioSource(2));
    document.body.appendChild(media);

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine()],
    });
    await Promise.resolve();

    expect(p.state.current).toBe('error');
  });

  test('with sourceFallback and a single source, behaves the same as without (error state)', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1));
    document.body.appendChild(media);

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine()],
    });
    await Promise.resolve();

    expect(p.state.current).toBe('error');
  });

  // ── source:fallback event ─────────────────────────────────────────────────

  test('source:fallback event fires with the failed and next source URLs', async () => {
    const media = document.createElement('audio');
    const s1 = makeAudioSource(1);
    const s2 = makeVideoSource(1);
    media.appendChild(s1);
    media.appendChild(s2);
    document.body.appendChild(media);

    const payloads: { failed: string; next: string }[] = [];

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine(), new SucceedingEngine()],
    });
    p.on('source:fallback', (payload) => {
      payloads.push(payload!);
    });

    await Promise.resolve();

    expect(payloads).toHaveLength(1);
    expect(payloads[0].failed).toBe(s1.src);
    expect(payloads[0].next).toBe(s2.src);
  });

  test('source:fallback fires for each failing source in sequence', async () => {
    const media = document.createElement('audio');
    const s1 = makeAudioSource(1);
    const s2 = makeAudioSource(2);
    const s3 = makeVideoSource(1);
    media.appendChild(s1);
    media.appendChild(s2);
    media.appendChild(s3);
    document.body.appendChild(media);

    const payloads: { failed: string; next: string }[] = [];

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine(), new SucceedingEngine()],
    });
    p.on('source:fallback', (payload) => {
      payloads.push(payload!);
    });

    await Promise.resolve();

    expect(payloads).toHaveLength(2);
    expect(payloads[0].failed).toBe(s1.src);
    expect(payloads[0].next).toBe(s2.src);
    expect(payloads[1].failed).toBe(s2.src);
    expect(payloads[1].next).toBe(s3.src);
    expect(p.state.current).toBe('ready');
  });

  test('error event fires for each failing source but state only becomes error when all are exhausted', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1));
    media.appendChild(makeVideoSource(1));
    document.body.appendChild(media);

    const errors: unknown[] = [];
    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine(), new SucceedingEngine()],
    });
    p.on('error', (e) => errors.push(e));

    await Promise.resolve();

    // The first source fired 'error' (useful for per-source error tracking).
    expect(errors).toHaveLength(1);
    // But the player recovered: state is 'ready', not 'error'.
    expect(p.state.current).toBe('ready');
  });

  // ── whenReady() integration ───────────────────────────────────────────────

  test('whenReady() resolves after a successful fallback', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1));
    media.appendChild(makeVideoSource(1));
    document.body.appendChild(media);

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine(), new SucceedingEngine()],
    });

    // whenReady() is called before the microtask that triggers load.
    const ready = p.whenReady();

    await Promise.resolve(); // flush maybeAutoLoad → load() → fallback → second engine

    await expect(ready).resolves.toBeUndefined();
    expect(p.state.current).toBe('ready');
  });

  test('whenReady() rejects when all sources fail', async () => {
    const media = document.createElement('audio');
    media.appendChild(makeAudioSource(1));
    media.appendChild(makeAudioSource(2));
    document.body.appendChild(media);

    const p = new Core(media, {
      sourceFallback: true,
      plugins: [new FailingEngine()],
    });

    const ready = p.whenReady();
    await Promise.resolve();

    await expect(ready).rejects.toBeDefined();
    expect(p.state.current).toBe('error');
  });

  // ── play intent ───────────────────────────────────────────────────────────

  // Records what it attaches and plays; the test decides when a source fails.
  class RecordingEngine {
    name = 'recording-engine';
    version = '0';
    capabilities = ['media-engine'];
    priority = 100;
    attached: string[] = [];
    played: string[] = [];
    private off?: () => boolean;
    constructor(private readonly playable: (src: string) => boolean = () => true) {}
    canPlay(s: MediaSource) {
      return this.playable(s.src);
    }
    attach(ctx: MediaEngineContext) {
      const src = ctx.activeSource!.src;
      this.attached.push(src);
      this.off = ctx.events.on('cmd:play', () => this.played.push(src));
    }
    detach() {
      this.off?.();
    }
  }

  const url = (n: number) => `https://example.com/video-${n}.mp4`;

  function makeMedia(count: number): HTMLVideoElement {
    const media = document.createElement('video');
    for (let n = 1; n <= count; n++) media.appendChild(makeVideoSource(n));
    document.body.appendChild(media);
    return media;
  }

  test('autoplay carries over to the next source', async () => {
    const media = makeMedia(2);
    media.autoplay = true;
    const engine = new RecordingEngine();
    const p = new Core(media, { plugins: [engine] });
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.played).toEqual([url(1)]);

    p.events.emit('error', null);
    expect(engine.played).toEqual([url(1), url(2)]);
  });

  test('play() requested while loading carries over to the next source', async () => {
    const engine = new RecordingEngine();
    const p = new Core(makeMedia(2), { plugins: [engine] });
    await Promise.resolve();
    void p.play();

    p.events.emit('error', null);
    expect(engine.played).toEqual([url(1), url(2)]);
  });

  test('the next source does not play when playback was never requested, or was paused', async () => {
    const engine = new RecordingEngine();
    const p = new Core(makeMedia(3), { plugins: [engine] });
    await Promise.resolve();
    p.events.emit('error', null);
    expect(engine.attached).toEqual([url(1), url(2)]);
    expect(engine.played).toEqual([]);

    void p.play();
    p.events.emit('playing');
    p.pause();
    p.events.emit('error', null);
    expect(engine.attached).toEqual([url(1), url(2), url(3)]);
    expect(engine.played).toEqual([url(2)]);
  });

  test('play is requested once when several sources fail while attaching', async () => {
    const engine = new RecordingEngine();
    const media = makeMedia(1);
    media.appendChild(makeAudioSource(1));
    media.appendChild(makeAudioSource(2));
    media.appendChild(makeVideoSource(2));
    engine.canPlay = (s) => s.type === 'video/mp4';
    const p = new Core(media, { plugins: [engine, new FailingEngine()] });
    await Promise.resolve();
    void p.play();

    p.events.emit('error', null);
    expect(engine.played).toEqual([url(1), url(2)]);
  });

  // ── which source is next ──────────────────────────────────────────────────

  describe('with sources no engine can play', () => {
    beforeEach(() => {
      (HTMLMediaElement.prototype.canPlayType as jest.Mock).mockReturnValue('');
    });
    afterEach(() => {
      (HTMLMediaElement.prototype.canPlayType as jest.Mock).mockReturnValue('probably');
    });

    test('the failed source is not retried when an unplayable one precedes it', async () => {
      const engine = new RecordingEngine((src) => src !== url(1));
      const p = new Core(makeMedia(3), { plugins: [engine] });
      const payloads: unknown[] = [];
      p.on('source:fallback', (payload) => payloads.push(payload));
      await Promise.resolve();

      p.events.emit('error', null);
      expect(engine.attached).toEqual([url(2), url(3)]);
      expect(payloads).toEqual([{ failed: url(2), next: url(3) }]);
    });

    test('ends in the error state when no remaining source is playable', async () => {
      const p = new Core(makeMedia(2), { plugins: [new RecordingEngine((src) => src === url(1))] });
      await Promise.resolve();
      const ready = p.whenReady();
      const onError = jest.fn();
      p.on('error', onError);

      expect(() => p.events.emit('error', null)).not.toThrow();
      expect(p.state.current).toBe('error');
      expect(onError).toHaveBeenCalledTimes(1);
      await expect(ready).rejects.toBeNull();
    });
  });

  test('moves on when the engine throws while attaching the next source', async () => {
    const engine = new RecordingEngine();
    const attach = engine.attach.bind(engine);
    engine.attach = (ctx) => {
      if (ctx.activeSource!.src === url(2)) throw new Error('boom');
      attach(ctx);
    };
    const p = new Core(makeMedia(3), { plugins: [engine] });
    await Promise.resolve();

    p.events.emit('error', null);
    expect(engine.attached).toEqual([url(1), url(3)]);
  });
});
