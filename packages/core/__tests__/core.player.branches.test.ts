/** @jest-environment jsdom */

import { Core } from '../src/core';
import type { MediaEngineContext, MediaSource } from '../src/core/media';
import type { MediaSurface } from '../src/core/surface';

class EngineA {
  name = 'engine-a';
  version = '0';
  capabilities = ['media-engine'];
  priority = 10;
  canPlay(source: MediaSource) {
    return source.type === 'video/mp4';
  }
  attach(ctx: MediaEngineContext) {
    // emit loadedmetadata to cover state transitions
    ctx.events.emit('loadedmetadata');
  }
  detach() {
    // no-op
  }
}

class EngineB {
  name = 'engine-b';
  version = '0';
  capabilities = ['media-engine'];
  priority = 5;
  canPlay(_source: MediaSource) {
    return true;
  }
  attach() {
    // no-op
  }
  detach() {
    // no-op
  }
}

describe('core/player branches', () => {
  test('load returns early when not idle and selects highest priority compatible engine', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    const p = new Core(media, { plugins: [new EngineB(), new EngineA()] });

    // autoload may run on a microtask; flush once
    await Promise.resolve();
    expect(p.state.current).toBe('ready');
    expect((p as unknown as { activeEngine?: { name: string } }).activeEngine?.name).toBe('engine-a');

    // load again should early-return (not idle)
    const prevState = p.state.current;
    p.load();
    expect(p.state.current).toBe(prevState);
  });

  test('src setter schedules load and emit source:set', async () => {
    const media = document.createElement('video');
    const p = new Core(media, { plugins: [new EngineB()] });

    const seen: string[] = [];
    p.on('source:set', () => seen.push('source:set'));
    p.src = 'https://example.com/b.mp4';

    // flush queued microtask load
    await Promise.resolve();
    expect(seen).toContain('source:set');
  });

  test('src setter resets player to idle when already in a non-idle state (source switching)', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    // EngineA emits loadedmetadata synchronously in attach(), so state becomes ready immediately.
    const p = new Core(media, { plugins: [new EngineA()] });

    await Promise.resolve();
    expect(p.state.current).toBe('ready');

    // Switch to a new source while non-idle.
    p.src = 'https://example.com/b.mp4';

    // The setter must reset to idle so load() can run.
    expect(p.state.current).toBe('idle');
    expect(p.src).toBe('https://example.com/b.mp4');

    // Flush the queued microtask — EngineA will attach and emit loadedmetadata again.
    await Promise.resolve();
    expect(p.state.current).toBe('ready');
  });

  test('src setter resets currentTime to zero when switching sources mid-playback', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    // EngineA emits loadedmetadata synchronously in attach(), so state is 'ready' after one microtask.
    const p = new Core(media, { plugins: [new EngineA()] });

    await Promise.resolve();
    expect(p.state.current).toBe('ready');

    // Simulate time having advanced during playback (mirrors bindSurfaceSync reading from the surface).
    Object.defineProperty(media, 'currentTime', { value: 42, writable: true, configurable: true });
    p.events.emit('timeupdate');
    expect(p.currentTime).toBe(42);

    // Switch source — currentTime must be reset to 0 immediately (mirrors browser behavior on src change).
    p.src = 'https://example.com/b.mp4';
    expect(p.currentTime).toBe(0);

    // Simulate what the browser does on src change: it resets media.currentTime to 0.
    // jsdom does not do this automatically, so we set it manually so the subsequent
    // loadedmetadata → bindSurfaceSync round-trip reads the correct value.
    media.currentTime = 0;

    // Flush the microtask — EngineA re-attaches and emits loadedmetadata again,
    // bindSurfaceSync reads media.currentTime (now 0).  currentTime must stay at 0.
    await Promise.resolve();
    expect(p.currentTime).toBe(0);
  });

  test('src setter resets currentTime to zero for a second consecutive source switch', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    const p = new Core(media, { plugins: [new EngineA()] });

    await Promise.resolve();
    expect(p.state.current).toBe('ready');

    // First switch — advance time, then switch source.
    Object.defineProperty(media, 'currentTime', { value: 30, writable: true, configurable: true });
    p.events.emit('timeupdate');
    expect(p.currentTime).toBe(30);

    p.src = 'https://example.com/b.mp4';
    expect(p.currentTime).toBe(0);

    media.currentTime = 0; // browser resets this on src change
    await Promise.resolve(); // flush EngineA re-attach

    // Second switch — simulate more time on source B, then switch again.
    media.currentTime = 15;
    p.events.emit('timeupdate');
    expect(p.currentTime).toBe(15);

    p.src = 'https://example.com/c.mp4';
    expect(p.currentTime).toBe(0);
  });

  test('maybeAutoLoad branches: no engines, no sources, and try/catch protection', () => {
    // no engines: create via selector path and then remove the default engine by overriding registerPlugin
    const media1 = document.createElement('video');
    // Make it have no sources
    const p1 = new Core(media1, { plugins: [] });
    // Ensure it does not crash
    expect(p1).toBeTruthy();

    // sources length 0 branch
    const media2 = document.createElement('video');
    const p2 = new Core(media2, { plugins: [new EngineB()] });
    expect(p2).toBeTruthy();

    // try/catch branch: force querySelectorAll to throw
    const media3 = document.createElement('video');
    media3.src = 'https://example.com/c.mp4';
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    media3.querySelectorAll = () => {
      throw new Error('boom');
    };
    const p3 = new Core(media3, { plugins: [new EngineB()] });
    expect(p3).toBeTruthy();
  });

  test('constructor accepts a CSS selector string', () => {
    const media = document.createElement('video');
    media.id = 'op-test-video';
    document.body.appendChild(media);

    const p = new Core('#op-test-video');
    expect(p.media).toBe(media);

    p.destroy();
    document.body.removeChild(media);
  });

  test('constructor throws when selector matches nothing or a non-media element', () => {
    document.body.innerHTML = '<div id="not-media"></div>';
    expect(() => new Core('#nonexistent')).toThrow('OpenPlayer');
    expect(() => new Core('#not-media')).toThrow('OpenPlayer');
    document.body.innerHTML = '';
  });

  test('pause() is a no-op when idle and reaches the engine while loading', () => {
    const media = document.createElement('video');
    const p = new Core(media);

    const spy = jest.fn();
    p.events.on('cmd:pause', spy);

    // idle state — early return
    p.pause();
    expect(spy).not.toHaveBeenCalled();

    // loading state — a play() may be pending
    p.events.emit('loadstart');
    expect(p.state.current).toBe('loading');
    p.pause();
    expect(spy).toHaveBeenCalledTimes(1);

    p.destroy();
  });

  describe('pause() before anything has loaded', () => {
    const autoplaying = () => {
      const media = document.createElement('video');
      media.src = 'https://example.com/v.mp4';
      media.autoplay = true;
      media.play = jest.fn(async () => undefined);
      document.body.append(media);
      return media;
    };
    const settle = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };

    test('calls autoplay off, until the player is destroyed', async () => {
      const media = autoplaying();
      const p = new Core(media);
      const onPlay = jest.fn();
      p.events.on('cmd:play', onPlay);
      p.pause();
      await settle();
      expect(p.state.current).not.toBe('idle');
      expect(media.autoplay).toBe(false);
      expect(onPlay).not.toHaveBeenCalled();
      p.destroy();
      expect(media.autoplay).toBe(true);
    });

    test('without it, autoplay goes on, and the next player on the element gets it too', async () => {
      const media = autoplaying();
      for (let i = 0; i < 2; i++) {
        const p = new Core(media);
        const onPlay = jest.fn();
        p.events.on('cmd:play', onPlay);
        await settle();
        expect(onPlay).toHaveBeenCalledTimes(1);
        p.destroy();
      }
    });

    test('pauses an element that the page was playing', async () => {
      const media = autoplaying();
      media.autoplay = false;
      let paused = false;
      Object.defineProperty(media, 'paused', { get: () => paused, configurable: true });
      media.pause = jest.fn(() => {
        paused = true;
      });
      const p = new Core(media);
      const onPlay = jest.fn();
      p.events.on('cmd:play', onPlay);
      p.pause();
      await settle();
      expect(media.pause).toHaveBeenCalled();
      expect(onPlay).not.toHaveBeenCalled();
      p.destroy();
    });
  });

  test('addCaptions appends a track element with all optional properties set', () => {
    const media = document.createElement('video');
    document.body.appendChild(media);
    const p = new Core(media);

    const track = p.addCaptions({
      src: 'https://example.com/subs.vtt',
      srclang: 'fr',
      label: 'Français',
      kind: 'subtitles',
      default: true,
    });
    expect(track.srclang).toBe('fr');
    expect(track.label).toBe('Français');
    expect(track.kind).toBe('subtitles');
    expect(track.default).toBe(true);
    expect(media.contains(track)).toBe(true);

    // Without optional fields — uses default kind ('captions')
    const track2 = p.addCaptions({ src: 'https://example.com/subs2.vtt' });
    expect(track2.kind).toBe('captions');

    p.destroy();
    document.body.removeChild(media);
  });

  test('extend() merges new keys, skips existing keys, and deep-merges nested objects', () => {
    const media = document.createElement('video');
    const p = new Core(media) as Core & Record<string, unknown>;

    // null/non-object extension → returns this unchanged
    expect(p.extend(null as unknown as Record<string, unknown>)).toBe(p);

    // New primitive key
    p.extend({ _marker: 'hello' });
    expect(p._marker).toBe('hello');

    // Existing primitive key → not overwritten
    const prevVolume = p.volume;
    p.extend({ volume: 999 });
    expect(p.volume).toBe(prevVolume);

    // Nested object: new key added to existing nested object
    p.extend({ _nested: { a: 1 } });
    p.extend({ _nested: { b: 2 } });
    expect((p._nested as Record<string, number>).a).toBe(1);
    expect((p._nested as Record<string, number>).b).toBe(2);

    p.destroy();
  });

  test('error event rejects the ready promise while it is in flight', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/v.mp4';

    // Engine that attaches but never fires loadedmetadata, keeping readyPromise pending
    class PendingEngine {
      name = 'pending-engine';
      version = '0';
      capabilities = ['media-engine'];
      priority = 100;
      canPlay(_s: MediaSource) {
        return true;
      }
      attach(_ctx: MediaEngineContext) {
        /* intentionally silent */
      }
      detach() {
        /* intentionally silent */
      }
    }

    const p = new Core(media, { plugins: [new PendingEngine()] });
    await Promise.resolve(); // flush maybeAutoLoad → load() → createReadyPromise()

    const rejected = jest.fn();
    const pending = p.whenReady().catch(rejected);

    // Emitting 'error' should invoke readyReject and clear it
    p.events.emit('error', null);
    await pending;

    expect(rejected).toHaveBeenCalledTimes(1);
    expect(p.state.current).toBe('error');

    p.destroy();
  });

  test('readMediaSources reads <source> children with and without explicit type', async () => {
    const media = document.createElement('video');

    const s1 = document.createElement('source');
    s1.src = 'https://example.com/v.mp4';
    s1.type = 'video/mp4'; // explicit type — left side of el.type || predictMimeType()
    media.appendChild(s1);

    const s2 = document.createElement('source');
    s2.src = 'https://example.com/v.m3u8';
    // no type — predictMimeType() infers 'application/x-mpegURL' (right side)
    media.appendChild(s2);

    const p = new Core(media, { plugins: [new EngineB()] });
    await Promise.resolve();

    // Both source elements processed → player started loading (state left loading by EngineB)
    expect(p.state.current).toBe('loading');

    p.destroy();
  });

  test('setSurface and resetSurface update the active surface on the player context', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/v.mp4';

    let capturedCtx: MediaEngineContext | null = null;

    class CapturingEngine {
      name = 'capturing-engine';
      version = '0';
      capabilities = ['media-engine'];
      priority = 100;
      canPlay(_s: MediaSource) {
        return true;
      }
      attach(ctx: MediaEngineContext) {
        capturedCtx = ctx;
      }
      detach() {
        /* intentionally silent */
      }
    }

    const p = new Core(media, { plugins: [new CapturingEngine()] });
    await Promise.resolve();

    expect(capturedCtx).not.toBeNull();

    // setSurface() swaps the active surface and returns it
    const fakeSurface: MediaSurface = {
      currentTime: 0,
      duration: 0,
      volume: 1,
      muted: false,
      playbackRate: 1,
      paused: true,
      ended: false,
      play: () => Promise.resolve(),
      pause: () => {},
      on: () => () => {},
    };

    const returned = capturedCtx!.setSurface(fakeSurface);
    expect(returned).toBe(fakeSurface);
    expect(p.surface).toBe(fakeSurface);

    // resetSurface() restores the native HtmlMediaSurface
    capturedCtx!.resetSurface();
    expect(p.surface).not.toBe(fakeSurface);

    p.destroy();
  });

  test('destroy detaches engine when context exists', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    const detachSpy = jest.fn();
    const engine = new EngineB();
    engine.detach = detachSpy;
    const p = new Core(media, { plugins: [engine] });
    // Flush queueMicrotask so maybeAutoLoad runs and playerContext is set before destroy
    await Promise.resolve();
    p.destroy();
    expect(detachSpy).toHaveBeenCalled();
  });

  test('startTime=0 does not emit cmd:seek on attach (zero is falsy but valid)', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    const p = new Core(media, { plugins: [new EngineA()], startTime: 0 });

    const seeks: number[] = [];
    p.events.on('cmd:seek', (t: number) => seeks.push(t));

    await Promise.resolve();

    // startTime of 0 must NOT trigger cmd:seek — seeking to 0 is the default position
    expect(seeks).toHaveLength(0);
  });

  test('startTime>0 emits cmd:seek on attach', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    const p = new Core(media, { plugins: [new EngineA()], startTime: 30 });

    const seeks: number[] = [];
    p.events.on('cmd:seek', (t: number) => seeks.push(t));

    await Promise.resolve();

    expect(seeks).toEqual([30]);
  });

  // ── isLive from Infinity duration ─────────────────────────────────────────

  test('isLive is set to true when durationchange fires with Infinity duration', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/live.m3u8';
    document.body.appendChild(media);

    const p = new Core(media, { plugins: [new EngineA()] });
    await Promise.resolve();

    expect(p.isLive).toBe(false);

    Object.defineProperty(media, 'duration', { value: Infinity, configurable: true });
    p.events.emit('durationchange');

    expect(p.isLive).toBe(true);

    document.body.removeChild(media);
  });

  test('isLive resets to false when a new source is set via src setter', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/live.m3u8';
    document.body.appendChild(media);

    const p = new Core(media, { plugins: [new EngineA()] });
    await Promise.resolve();

    Object.defineProperty(media, 'duration', { value: Infinity, configurable: true });
    p.events.emit('durationchange');
    expect(p.isLive).toBe(true);

    Object.defineProperty(media, 'duration', { value: 120, configurable: true });
    p.src = 'https://example.com/vod.mp4';
    expect(p.isLive).toBe(false);

    document.body.removeChild(media);
  });

  test('isLive resets to false at the start of each load() call', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/live.m3u8';
    document.body.appendChild(media);

    const p = new Core(media, { plugins: [new EngineA()] });
    await Promise.resolve();

    Object.defineProperty(media, 'duration', { value: Infinity, configurable: true });
    p.events.emit('durationchange');
    expect(p.isLive).toBe(true);

    p.state.transition('idle');
    Object.defineProperty(media, 'duration', { value: 300, configurable: true });
    p.load();

    expect(p.isLive).toBe(false);

    document.body.removeChild(media);
  });

  test('isLive ends when the duration becomes finite, as when a live event is over', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/live.m3u8';
    const p = new Core(media, { plugins: [new EngineB()] });
    await Promise.resolve();

    Object.defineProperty(media, 'duration', { value: Infinity, configurable: true });
    p.events.emit('durationchange');
    expect(p.isLive).toBe(true);

    Object.defineProperty(media, 'duration', { value: 120, configurable: true });
    p.events.emit('durationchange');
    expect(p.isLive).toBe(false);
    expect(p.duration).toBe(120);
  });

  test('isLive set by an engine stays with a finite duration', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/live.m3u8';
    const p = new Core(media, { plugins: [new EngineB()] });
    await Promise.resolve();

    // The source before this one was live by its duration.
    Object.defineProperty(media, 'duration', { value: Infinity, configurable: true });
    p.events.emit('durationchange');
    p.state.transition('idle');
    p.load();

    p.isLive = true;
    Object.defineProperty(media, 'duration', { value: 120, configurable: true });
    p.events.emit('durationchange');
    expect(p.isLive).toBe(true);
  });

  test('a speed set while the playback lease is taken survives a volume change, and applies afterwards', async () => {
    const media = document.createElement('video');
    media.src = 'https://example.com/a.mp4';
    const p = new Core(media, { plugins: [] });
    await Promise.resolve();
    media.dispatchEvent(new Event('loadedmetadata'));

    p.leases.acquire('playback', 'ads');
    await Promise.resolve();
    p.playbackRate = 2;
    p.volume = 0.5;
    media.dispatchEvent(new Event('volumechange'));
    expect(p.volume).toBe(0.5);
    expect(p.playbackRate).toBe(2);
    expect(media.playbackRate).toBe(1);

    p.leases.release('playback', 'ads');
    await Promise.resolve();
    expect(media.playbackRate).toBe(2);
    expect(p.playbackRate).toBe(2);
  });
});
