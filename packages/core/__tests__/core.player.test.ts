/** @jest-environment jsdom */

import { Core } from '../src/core';
import type { EventBus } from '../src/core/events';
import type { PlayerPlugin } from '../src/core/plugin';

describe('Player core', () => {
  function makeCore() {
    const v = document.createElement('video');
    // Provide a source so Player.load() can resolve a media engine
    v.src = 'https://example.com/video.mp4';
    document.body.appendChild(v);
    return new Core(v, { plugins: [] });
  }

  test('emit notifies plugin onEvent (non media-engine)', () => {
    const p = makeCore();
    const seen: [string, unknown][] = [];
    const plugin: PlayerPlugin = {
      name: 't',
      version: '1',
      setup() {
        //
      },
      onEvent(evt, payload) {
        seen.push([evt, payload]);
      },
    };
    p.registerPlugin(plugin);
    p.emit('media:rate', 1.25);
    expect(seen).toEqual([['media:rate', 1.25]]);
  });

  test('emit skips media-engine plugins and notifies every other plugin, in registration order', () => {
    const p = makeCore();
    const seen: string[] = [];
    const makePlugin = (name: string, mediaEngine: boolean): PlayerPlugin => ({
      name,
      version: '1',
      capabilities: mediaEngine ? ['media-engine'] : [],
      onEvent(evt) {
        seen.push(`${name}:${evt}`);
      },
    });

    // Interleave a media-engine plugin between two ordinary ones to prove the
    // exclusion filter and the ordering both survive a single-pass rewrite.
    p.registerPlugin(makePlugin('a', false));
    p.registerPlugin(makePlugin('engine', true));
    p.registerPlugin(makePlugin('b', false));

    p.emit('media:rate', 1);

    expect(seen).toEqual(['a:media:rate', 'b:media:rate']);
  });

  test('play emits cmd:play immediately (user-gesture context) and does not double-fire; pause emits cmd:pause', async () => {
    const p = makeCore();
    const calls: string[] = [];
    p.events.on('cmd:play', () => calls.push('play'));
    p.events.on('cmd:pause', () => calls.push('pause'));

    const playPromise = p.play();
    // cmd:play fires synchronously (before any await) so that media.play() is
    // called while the user-gesture activation is still valid.
    expect(calls).toEqual(['play']);

    // Simulate the engine signaling readiness (resolves the play promise).
    p.events.emit('loadedmetadata');
    await playPromise;

    // cmd:play fired exactly once — no double-fire after readiness.
    expect(calls).toEqual(['play']);

    p.pause();
    expect(calls).toEqual(['play', 'pause']);

    // State transitions are bound to playing/pause events
    p.events.emit('playing');
    expect(p.state.current).toBe('playing');
    p.events.emit('pause');
    expect(p.state.current).toBe('paused');
  });

  test('lease change re-emits cached media state so plugin-owned surfaces can sync', async () => {
    const p = makeCore();
    const seen: [string, unknown][] = [];
    p.events.on('cmd:setMuted', (m: boolean) => seen.push(['muted', m]));
    p.events.on('cmd:setVolume', (v: number) => seen.push(['volume', v]));

    // Update cached state.
    p.muted = true;
    p.volume = 0;

    // Acquire playback lease as if an ads plugin took over.
    p.leases.acquire('playback', 'ads');

    // bindLeaseSync uses queueMicrotask.
    await new Promise<void>((resolve) => {
      queueMicrotask(() => resolve());
    });

    // Last emitted should match cached state.
    expect(seen.slice(-2)).toEqual([
      ['volume', 0],
      ['muted', true],
    ]);
  });

  test.each([
    ['is not sought when it is where it was left', 6, []],
    ['goes to the position set meanwhile', 2, [2]],
  ])('content given back by a plugin %s', async (_what, position, expected) => {
    const p = makeCore();
    Object.defineProperty(p.media, 'currentTime', { value: 6, writable: true, configurable: true });
    p.events.emit('timeupdate');
    p.leases.acquire('playback', 'ads');
    if (position !== 6) p.currentTime = position;
    // No engine here: the media stays where it is.
    await Promise.resolve();
    const seeks: number[] = [];
    p.events.on('cmd:seek', (t: number) => seeks.push(t));

    p.leases.release('playback', 'ads');
    await Promise.resolve();

    expect(seeks).toEqual(expected);
  });

  test('media sync updates cached fields from events', () => {
    const p = makeCore();

    // Set values on media element so bindMediaSync reads them correctly
    Object.defineProperty(p.media, 'currentTime', { value: 12, writable: true, configurable: true });
    Object.defineProperty(p.media, 'duration', { value: 50, writable: true, configurable: true });
    Object.defineProperty(p.media, 'volume', { value: 0.4, writable: true, configurable: true });
    Object.defineProperty(p.media, 'muted', { value: true, writable: true, configurable: true });
    Object.defineProperty(p.media, 'playbackRate', { value: 1.5, writable: true, configurable: true });

    p.events.emit('timeupdate');
    p.events.emit('durationchange');
    p.events.emit('volumechange');
    p.events.emit('ratechange');

    expect(p.currentTime).toBe(12);
    expect(p.duration).toBe(50);
    expect(p.volume).toBe(0.4);
    expect(p.muted).toBe(true);
    expect(p.playbackRate).toBe(1.5);
  });

  test('volumechange and ratechange leave the position and duration alone', () => {
    // An engine keeps clock events back while the <video> plays something else than the content.
    const p = makeCore();
    Object.defineProperty(p.media, 'currentTime', { value: 600, writable: true, configurable: true });
    Object.defineProperty(p.media, 'duration', { value: 1200, writable: true, configurable: true });
    p.events.emit('timeupdate');

    Object.defineProperty(p.media, 'currentTime', { value: 4, configurable: true });
    Object.defineProperty(p.media, 'duration', { value: 15, configurable: true });
    Object.defineProperty(p.media, 'volume', { value: 0.3, configurable: true });
    Object.defineProperty(p.media, 'playbackRate', { value: 2, configurable: true });
    p.events.emit('volumechange');
    p.events.emit('ratechange');
    expect([p.currentTime, p.duration, p.volume, p.playbackRate]).toEqual([600, 1200, 0.3, 2]);
  });

  test('destroy detaches active engine if present', () => {
    const p = makeCore() as unknown as {
      media: HTMLMediaElement;
      events: EventBus;
      activeEngine: { detach: () => void } | null;
      playerContext: object | null;
      destroy(): void;
    };
    const detach = jest.fn();
    p.activeEngine = { detach };
    p.playerContext = { media: p.media, events: p.events, player: p };
    p.destroy();
    expect(detach).toHaveBeenCalled();
    expect(p.playerContext).toBeNull();
  });

  test('determineAutoplaySupport: unmuted autoplay works', async () => {
    const v = document.createElement('video') as HTMLVideoElement & {
      play: jest.Mock<Promise<void>, []>;
      pause: jest.Mock<void, []>;
    };
    v.src = 'https://example.com/video.mp4';
    v.volume = 0.7;
    v.muted = false;
    v.pause = jest.fn();
    v.play = jest.fn().mockResolvedValue(undefined);
    document.body.appendChild(v);
    const p = new Core(v, { plugins: [] });
    const promise = p.determineAutoplaySupport();
    // Ensure readiness after listeners are in place.
    p.events.emit('loadedmetadata');
    const res = await promise;
    expect(res).toEqual({ autoplay: true, muted: false });
    expect(v.play).toHaveBeenCalledTimes(1);
    expect(v.pause).toHaveBeenCalledTimes(1);
    expect(v.volume).toBe(0.7);
    expect(v.muted).toBe(false);
  });

  test('determineAutoplaySupport: only muted autoplay works', async () => {
    const v = document.createElement('video') as HTMLVideoElement & {
      play: jest.Mock<Promise<void>, []>;
      pause: jest.Mock<void, []>;
    };
    v.src = 'https://example.com/video.mp4';
    v.volume = 0.6;
    v.muted = false;
    v.pause = jest.fn();
    v.play = jest.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValueOnce(undefined);
    document.body.appendChild(v);
    const p = new Core(v, { plugins: [] });
    const promise = p.determineAutoplaySupport();
    p.events.emit('loadedmetadata');
    const res = await promise;
    expect(res).toEqual({ autoplay: true, muted: true });
    expect(v.play).toHaveBeenCalledTimes(2);
    expect(v.pause).toHaveBeenCalledTimes(1);
    // state restored
    expect(v.volume).toBe(0.6);
    expect(v.muted).toBe(false);
  });

  test('determineAutoplaySupport: autoplay blocked', async () => {
    const v = document.createElement('video') as HTMLVideoElement & {
      play: jest.Mock<Promise<void>, []>;
      pause: jest.Mock<void, []>;
    };
    v.src = 'https://example.com/video.mp4';
    v.volume = 0.5;
    v.muted = false;
    v.pause = jest.fn();
    v.play = jest.fn().mockRejectedValue(new Error('blocked'));
    document.body.appendChild(v);
    const p = new Core(v, { plugins: [] });
    const promise = p.determineAutoplaySupport();
    p.events.emit('loadedmetadata');
    const res = await promise;
    expect(res).toEqual({ autoplay: false, muted: false });
    expect(v.play).toHaveBeenCalledTimes(2);
    expect(v.pause).toHaveBeenCalledTimes(0);
    expect(v.volume).toBe(0.5);
    expect(v.muted).toBe(false);
  });
});
