/** @jest-environment jsdom */

import { EventBus } from '../src/core/events';
import type { IframeMediaAdapter, IframeMediaAdapterEvents, IframePlaybackState } from '../src/engines/iframe';
import { IframeMediaSurface } from '../src/engines/iframe';

// ─── Minimal mock adapter ────────────────────────────────────────────────────

type AnyHandler = (...args: unknown[]) => void;

class MockAdapter implements IframeMediaAdapter {
  private _listeners = new Map<string, AnyHandler[]>();

  // Spied methods
  readonly mountFn = jest.fn((_container: HTMLElement) => Promise.resolve());
  readonly destroyFn = jest.fn();
  readonly playFn = jest.fn(() => Promise.resolve<void>(undefined));
  readonly pauseFn = jest.fn(() => Promise.resolve<void>(undefined));
  readonly seekToFn = jest.fn((_s: number) => Promise.resolve<void>(undefined));
  readonly setVolumeFn = jest.fn();
  readonly muteFn = jest.fn();
  readonly unmuteFn = jest.fn();
  readonly setPlaybackRateFn = jest.fn();
  getCurrentTimeFn = jest.fn(() => 0);
  getDurationFn = jest.fn(() => 0);
  getPlaybackRate?: () => number;

  mount = this.mountFn;
  destroy = this.destroyFn;
  play = this.playFn;
  pause = this.pauseFn;
  seekTo = this.seekToFn;
  setVolume = this.setVolumeFn;
  mute = this.muteFn;
  unmute = this.unmuteFn;
  setPlaybackRate = this.setPlaybackRateFn;
  getCurrentTime = this.getCurrentTimeFn;
  getDuration = this.getDurationFn;

  on<E extends keyof IframeMediaAdapterEvents>(evt: E, cb: IframeMediaAdapterEvents[E]): void {
    const list = this._listeners.get(evt as string) ?? [];
    list.push(cb as AnyHandler);
    this._listeners.set(evt as string, list);
  }

  off<E extends keyof IframeMediaAdapterEvents>(evt: E, cb: IframeMediaAdapterEvents[E]): void {
    const list = this._listeners.get(evt as string) ?? [];
    this._listeners.set(
      evt as string,
      list.filter((fn) => fn !== (cb as AnyHandler))
    );
  }

  emit(evt: string, ...args: unknown[]): void {
    (this._listeners.get(evt) ?? []).forEach((fn) => fn(...args));
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeSurface(pollIntervalMs = 250): { adapter: MockAdapter; surface: IframeMediaSurface } {
  const adapter = new MockAdapter();
  const surface = new IframeMediaSurface(adapter, { pollIntervalMs });
  return { adapter, surface };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('IframeMediaSurface – property getters (initial defaults)', () => {
  test('currentTime defaults to 0', () => {
    const { surface } = makeSurface();
    expect(surface.currentTime).toBe(0);
  });

  test('duration defaults to NaN', () => {
    const { surface } = makeSurface();
    expect(Number.isNaN(surface.duration)).toBe(true);
  });

  test('volume defaults to 1', () => {
    const { surface } = makeSurface();
    expect(surface.volume).toBe(1);
  });

  test('muted defaults to false', () => {
    const { surface } = makeSurface();
    expect(surface.muted).toBe(false);
  });

  test('playbackRate defaults to 1', () => {
    const { surface } = makeSurface();
    expect(surface.playbackRate).toBe(1);
  });

  test('paused defaults to true', () => {
    const { surface } = makeSurface();
    expect(surface.paused).toBe(true);
  });

  test('ended defaults to false', () => {
    const { surface } = makeSurface();
    expect(surface.ended).toBe(false);
  });
});

describe('IframeMediaSurface – property setters', () => {
  test('set currentTime emits seeking then seeked via internalBus', async () => {
    const { surface } = makeSurface();
    const events = new EventBus();
    surface.on('seeking', () => events.emit('seeking'));
    surface.on('seeked', () => events.emit('seeked'));

    const order: string[] = [];
    events.on('seeking', () => order.push('seeking'));
    events.on('seeked', () => order.push('seeked'));

    surface.currentTime = 30;
    expect(order).toContain('seeking');
    await Promise.resolve(); // flush microtasks for seeked
    expect(order).toContain('seeked');
  });

  test('set duration is a no-op (provider-controlled)', () => {
    const { surface } = makeSurface();
    surface.duration = 999;
    // duration stays NaN (unchanged) — no effect from setter
    expect(Number.isNaN(surface.duration)).toBe(true);
  });

  test('set volume clamps to [0, 1] and calls adapter.setVolume', () => {
    const { adapter, surface } = makeSurface();
    surface.volume = 1.5; // clamp high
    expect(adapter.setVolumeFn).toHaveBeenLastCalledWith(1);
    surface.volume = -0.5; // clamp low
    expect(adapter.setVolumeFn).toHaveBeenLastCalledWith(0);
    surface.volume = 0.7;
    expect(adapter.setVolumeFn).toHaveBeenLastCalledWith(0.7);
    expect(surface.volume).toBe(0.7);
  });

  test('set muted=true calls adapter.mute, set muted=false calls adapter.unmute', () => {
    const { adapter, surface } = makeSurface();
    surface.muted = true;
    expect(adapter.muteFn).toHaveBeenCalled();
    expect(surface.muted).toBe(true);

    surface.muted = false;
    expect(adapter.unmuteFn).toHaveBeenCalled();
    expect(surface.muted).toBe(false);
  });

  test('set playbackRate calls adapter.setPlaybackRate and updates internal state', () => {
    const { adapter, surface } = makeSurface();
    surface.playbackRate = 1.5;
    expect(adapter.setPlaybackRateFn).toHaveBeenCalledWith(1.5);
    expect(surface.playbackRate).toBe(1.5);
  });
});

describe('IframeMediaSurface – play / pause / load', () => {
  test('play() delegates to adapter and returns a Promise', async () => {
    const { adapter, surface } = makeSurface();
    const result = surface.play();
    expect(result).toBeInstanceOf(Promise);
    await result;
    expect(adapter.playFn).toHaveBeenCalled();
  });

  test('pause() delegates to adapter', () => {
    const { adapter, surface } = makeSurface();
    surface.pause();
    // pause is fire-and-forget; verify it was called after a tick
    return Promise.resolve().then(() => {
      expect(adapter.pauseFn).toHaveBeenCalled();
    });
  });

  test('load() is a no-op that does not throw', () => {
    const { surface } = makeSurface();
    expect(() => surface.load({ src: 'https://example.com/v.mp4' })).not.toThrow();
    expect(() => surface.load()).not.toThrow();
  });
});

describe('IframeMediaSurface – on() / event bridge', () => {
  test('on() returns an unsubscribe function and fires handlers', () => {
    const { adapter, surface } = makeSurface();
    const calls: string[] = [];

    const off = surface.on('play', () => calls.push('play'));
    adapter.emit('state', 'playing');
    expect(calls).toContain('play');

    // Unsubscribe stops further deliveries
    off();
    adapter.emit('state', 'playing');
    expect(calls).toHaveLength(1);
  });
});

describe('IframeMediaSurface – mount / destroy', () => {
  test('mount() delegates to adapter.mount', async () => {
    const { adapter, surface } = makeSurface();
    const container = document.createElement('div');
    await surface.mount(container);
    expect(adapter.mountFn).toHaveBeenCalledWith(container);
  });

  test('destroy() calls adapter.destroy and clears internal bus', () => {
    const { adapter, surface } = makeSurface();
    surface.destroy();
    expect(adapter.destroyFn).toHaveBeenCalled();
  });
});

describe('IframeMediaSurface – onAdapterState', () => {
  test.each<IframePlaybackState>(['playing', 'paused', 'ended', 'loading', 'buffering', 'idle', 'error'])(
    'handles state=%s without throwing',
    (state) => {
      const { adapter, surface } = makeSurface();
      expect(() => adapter.emit('state', state)).not.toThrow();
      void surface; // used
    }
  );

  test('state=playing updates paused/ended flags and emits play+playing', () => {
    const { adapter, surface } = makeSurface();
    const emitted: string[] = [];
    surface.on('play', () => emitted.push('play'));
    surface.on('playing', () => emitted.push('playing'));

    adapter.emit('state', 'playing');
    expect(surface.paused).toBe(false);
    expect(surface.ended).toBe(false);
    expect(emitted).toEqual(expect.arrayContaining(['play', 'playing']));
  });

  test('state=paused sets paused=true and emits pause', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('state', 'playing'); // start playing
    const emitted: string[] = [];
    surface.on('pause', () => emitted.push('pause'));

    adapter.emit('state', 'paused');
    expect(surface.paused).toBe(true);
    expect(emitted).toContain('pause');
  });

  test('state=ended sets paused+ended=true, emits ended, and pauses adapter', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('state', 'playing');
    const emitted: string[] = [];
    surface.on('ended', () => emitted.push('ended'));

    adapter.emit('state', 'ended');
    expect(surface.paused).toBe(true);
    expect(surface.ended).toBe(true);
    expect(emitted).toContain('ended');
    // Adapter must be paused to prevent auto-replay (e.g. YouTube restarts from 0)
    expect(adapter.pauseFn).toHaveBeenCalled();
  });

  test('state=ended is suppressed when current time is more than tolerance before duration', () => {
    const { adapter, surface } = makeSurface();
    // Set a finite duration of 100s and push currentTime=50 via timeupdate event
    adapter.getDurationFn.mockReturnValue(100);
    adapter.emit('durationchange', 100); // sets _duration=100
    adapter.emit('timeupdate', 50); // sets _currentTime=50

    const emitted: string[] = [];
    surface.on('ended', () => emitted.push('ended'));

    // YouTube fires spurious ENDED at 50s — well before 100-2=98s threshold
    adapter.emit('state', 'ended');
    expect(surface.ended).toBe(false);
    expect(emitted).toHaveLength(0);
  });

  test('state=loading/buffering after ended does not emit waiting (suppressed until play intent)', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('state', 'playing');
    adapter.emit('state', 'ended');
    expect(surface.ended).toBe(true);

    const waiting: string[] = [];
    surface.on('waiting', () => waiting.push('w'));

    // YouTube buffers as it auto-restarts after ended — must not show loader
    adapter.emit('state', 'loading');
    adapter.emit('state', 'buffering');
    expect(waiting).toHaveLength(0);
  });

  test('state=loading/buffering after ended IS emitted when play() was called (play intent)', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('state', 'playing');
    adapter.emit('state', 'ended');

    void surface.play(); // user expressed play intent

    const waiting: string[] = [];
    surface.on('waiting', () => waiting.push('w'));

    adapter.emit('state', 'buffering');
    expect(waiting).toHaveLength(1);
  });

  test('spurious state=playing after ended is suppressed without explicit play()', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('state', 'playing');
    adapter.emit('state', 'ended');
    expect(surface.ended).toBe(true);

    const emitted: string[] = [];
    surface.on('play', () => emitted.push('play'));
    surface.on('playing', () => emitted.push('playing'));

    // Adapter fires PLAYING spuriously (e.g. YouTube auto-advance) — must be suppressed
    adapter.emit('state', 'playing');
    expect(surface.ended).toBe(true);
    expect(surface.paused).toBe(true);
    expect(emitted).toHaveLength(0);
  });

  test('state=playing after ended IS accepted when play() was called first', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('state', 'playing');
    adapter.emit('state', 'ended');
    expect(surface.ended).toBe(true);

    // User explicitly replays
    void surface.play();

    const emitted: string[] = [];
    surface.on('play', () => emitted.push('play'));
    surface.on('playing', () => emitted.push('playing'));

    adapter.emit('state', 'playing');
    expect(surface.ended).toBe(false);
    expect(surface.paused).toBe(false);
    expect(emitted).toEqual(expect.arrayContaining(['play', 'playing']));
  });

  test('state=loading and state=buffering emit waiting', () => {
    const { adapter, surface } = makeSurface();
    const waiting: string[] = [];
    surface.on('waiting', () => waiting.push('w'));

    adapter.emit('state', 'loading');
    adapter.emit('state', 'buffering');
    expect(waiting).toHaveLength(2);
  });
});

describe('IframeMediaSurface – adapter ended event (applyEnded)', () => {
  test('adapter "ended" event sets ended=true and emits ended on surface', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('state', 'playing');

    const emitted: string[] = [];
    surface.on('ended', () => emitted.push('ended'));

    adapter.emit('ended');
    expect(surface.ended).toBe(true);
    expect(surface.paused).toBe(true);
    expect(emitted).toContain('ended');
  });
});

describe('IframeMediaSurface – adapter error event', () => {
  test('adapter error event propagates through surface bus', () => {
    const { adapter, surface } = makeSurface();
    const errors: unknown[] = [];
    surface.on('error', (e) => errors.push(e));

    const err = new Error('broken');
    adapter.emit('error', err);
    expect(errors[0]).toBe(err);
  });
});

describe('IframeMediaSurface – push events (timeupdate / durationchange / ratechange / volumechange)', () => {
  test('adapter timeupdate event updates currentTime and emits timeupdate', () => {
    const { adapter, surface } = makeSurface();
    const ticks: string[] = [];
    surface.on('timeupdate', () => ticks.push('t'));

    // Adapters only push timeupdate during playback; simulate playing state so
    // applyTime emits the event (paused surfaces suppress timeupdate to match
    // native HTMLMediaElement behaviour).
    adapter.emit('state', 'playing');
    adapter.emit('timeupdate', 42.5);
    expect(surface.currentTime).toBe(42.5);
    expect(ticks).toHaveLength(1);
  });

  test('adapter durationchange event updates duration and emits durationchange', () => {
    const { adapter, surface } = makeSurface();
    const ticks: string[] = [];
    surface.on('durationchange', () => ticks.push('d'));

    adapter.emit('durationchange', 180);
    expect(surface.duration).toBe(180);
    expect(ticks).toHaveLength(1);
  });

  test('adapter ratechange event updates playbackRate', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('ratechange', 2);
    expect(surface.playbackRate).toBe(2);
  });

  test('adapter volumechange event updates volume and muted', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('volumechange', 0.5, true);
    expect(surface.volume).toBe(0.5);
    expect(surface.muted).toBe(true);
  });

  test('applyTime ignores non-finite values', () => {
    const { adapter, surface } = makeSurface();
    surface.currentTime = 0;
    adapter.emit('timeupdate', NaN);
    expect(surface.currentTime).toBe(0);
    adapter.emit('timeupdate', Infinity);
    expect(surface.currentTime).toBe(0);
  });

  test('applyDuration ignores non-finite or zero/negative values', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('durationchange', NaN);
    expect(Number.isNaN(surface.duration)).toBe(true);
    adapter.emit('durationchange', 0);
    expect(Number.isNaN(surface.duration)).toBe(true);
    adapter.emit('durationchange', -1);
    expect(Number.isNaN(surface.duration)).toBe(true);
  });

  test('applyRate ignores non-finite or non-positive values', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('ratechange', NaN);
    expect(surface.playbackRate).toBe(1); // unchanged
    adapter.emit('ratechange', 0);
    expect(surface.playbackRate).toBe(1);
    adapter.emit('ratechange', -1);
    expect(surface.playbackRate).toBe(1);
  });

  test('applyVolume ignores non-finite values', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('volumechange', NaN, false);
    expect(surface.volume).toBe(1); // unchanged
  });
});

describe('IframeMediaSurface – onAdapterReady with optional methods', () => {
  test('onAdapterReady initializes time/duration from adapter and starts polling', () => {
    jest.useFakeTimers();
    const { adapter, surface } = makeSurface(100);

    adapter.getCurrentTimeFn.mockReturnValue(5);
    adapter.getDurationFn.mockReturnValue(60);

    const loadedMeta: string[] = [];
    surface.on('loadedmetadata', () => loadedMeta.push('lm'));

    adapter.emit('ready');
    expect(surface.currentTime).toBe(5);
    expect(surface.duration).toBe(60);
    expect(loadedMeta).toHaveLength(1);

    // Advance timer to trigger polling tick
    jest.advanceTimersByTime(150);
    expect(adapter.getCurrentTimeFn.mock.calls.length).toBeGreaterThan(1);

    surface.destroy(); // stop polling
    jest.useRealTimers();
  });

  test('onAdapterReady uses getVolume when available', () => {
    const { adapter, surface } = makeSurface();
    adapter.getDurationFn.mockReturnValue(100);

    (adapter as MockAdapter & { getVolume?: () => number }).getVolume = jest.fn(() => 0.4);
    adapter.emit('ready');
    expect(surface.volume).toBe(0.4);
  });

  test('onAdapterReady uses isMuted when available', () => {
    const { adapter, surface } = makeSurface();
    adapter.getDurationFn.mockReturnValue(100);

    (adapter as MockAdapter & { isMuted?: () => boolean }).isMuted = jest.fn(() => true);
    adapter.emit('ready');
    expect(surface.muted).toBe(true);
  });

  test('onAdapterReady uses getPlaybackRate when available', () => {
    const { adapter, surface } = makeSurface();
    adapter.getDurationFn.mockReturnValue(100);

    (adapter as MockAdapter & { getPlaybackRate?: () => number }).getPlaybackRate = jest.fn(() => 1.5);
    adapter.emit('ready');
    expect(surface.playbackRate).toBe(1.5);
  });

  test('onAdapterReady uses getElement when available', () => {
    const { adapter, surface } = makeSurface();
    const el = document.createElement('div');
    adapter.getDurationFn.mockReturnValue(100);

    (adapter as MockAdapter & { getElement?: () => HTMLElement }).getElement = jest.fn(() => el);
    adapter.emit('ready');
    expect(surface.element).toBe(el);
  });
});

describe('IframeMediaSurface – polling loop', () => {
  test('polling uses isMuted and getPlaybackRate on each tick when available', () => {
    jest.useFakeTimers();
    const adapter = new MockAdapter();
    const isMutedFn = jest.fn(() => false);
    const getRateFn = jest.fn(() => 1);
    const getVolFn = jest.fn(() => 0.8);
    (adapter as typeof adapter & { isMuted: () => boolean }).isMuted = isMutedFn;
    (adapter as typeof adapter & { getPlaybackRate: () => number }).getPlaybackRate = getRateFn;
    (adapter as typeof adapter & { getVolume: () => number }).getVolume = getVolFn;

    adapter.getDurationFn.mockReturnValue(120);
    adapter.getCurrentTimeFn.mockReturnValue(10);

    const surface = new IframeMediaSurface(adapter, { pollIntervalMs: 50 });
    adapter.emit('ready');

    jest.advanceTimersByTime(110);
    expect(isMutedFn.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(getRateFn.mock.calls.length).toBeGreaterThanOrEqual(2);

    surface.destroy();
    jest.useRealTimers();
  });

  test('stopPolling is idempotent when no timer is running', () => {
    const { surface } = makeSurface();
    expect(() => {
      surface.destroy(); // calls stopPolling
      surface.destroy(); // second call — no timer running
    }).not.toThrow();
  });
});

describe('IframeMediaSurface – bridgeSurfaceEvents integration', () => {
  test('EventBus receives events bridged from surface via on()', () => {
    const { adapter, surface } = makeSurface();
    const bus = new EventBus();
    const seen: string[] = [];

    // Wire the surface → bus manually (same as bridgeSurfaceEvents)
    surface.on('play', () => bus.emit('play'));
    surface.on('pause', () => bus.emit('pause'));
    surface.on('ended', () => bus.emit('ended'));
    surface.on('waiting', () => bus.emit('waiting'));

    bus.on('play', () => seen.push('play'));
    bus.on('pause', () => seen.push('pause'));
    bus.on('ended', () => seen.push('ended'));
    bus.on('waiting', () => seen.push('waiting'));

    adapter.emit('state', 'buffering'); // buffering before ended → emits waiting
    adapter.emit('state', 'playing');
    adapter.emit('state', 'paused');
    adapter.emit('state', 'ended');

    expect(seen).toEqual(expect.arrayContaining(['play', 'pause', 'ended', 'waiting']));
  });
});

describe('IframeMediaSurface lifecycle regressions', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('volume, mute and rate set before ready are sent on ready and not overwritten by the adapter', () => {
    const { adapter, surface } = makeSurface();
    const withGetters = adapter as unknown as IframeMediaAdapter;
    withGetters.getVolume = () => 1;
    withGetters.isMuted = () => false;
    withGetters.getPlaybackRate = () => 1;
    surface.volume = 0.3;
    surface.muted = true;
    surface.playbackRate = 1.5;
    adapter.setVolumeFn.mockClear();
    adapter.muteFn.mockClear();
    adapter.setPlaybackRateFn.mockClear();

    adapter.emit('ready');
    expect(adapter.setVolumeFn).toHaveBeenCalledWith(0.3);
    expect(adapter.muteFn).toHaveBeenCalledTimes(1);
    expect(adapter.setPlaybackRateFn).toHaveBeenCalledWith(1.5);
    expect([surface.volume, surface.muted, surface.playbackRate]).toEqual([0.3, true, 1.5]);
  });

  test('a position set before ready is kept, and sent when playback starts', () => {
    const { adapter, surface } = makeSurface();
    surface.currentTime = 30;
    adapter.seekToFn.mockClear();

    adapter.emit('ready');
    jest.advanceTimersByTime(500);
    expect(surface.currentTime).toBe(30);
    // Seeking a cued YouTube video would start it.
    expect(adapter.seekToFn).not.toHaveBeenCalled();

    adapter.emit('state', 'playing');
    adapter.emit('state', 'playing');
    expect(adapter.seekToFn).toHaveBeenCalledTimes(1);
    expect(adapter.seekToFn).toHaveBeenCalledWith(30);
  });

  test('a later seek replaces the position set before ready', () => {
    const { adapter, surface } = makeSurface();
    surface.currentTime = 30;
    adapter.emit('ready');
    adapter.seekToFn.mockClear();
    surface.currentTime = 60;
    // The video is still only cued.
    expect(adapter.seekToFn).not.toHaveBeenCalled();
    expect(surface.currentTime).toBe(60);

    adapter.emit('state', 'playing');
    expect(adapter.seekToFn.mock.calls).toEqual([[60]]);

    surface.currentTime = 90;
    expect(adapter.seekToFn).toHaveBeenLastCalledWith(90);
  });

  test('a position past either end is that end', () => {
    const { adapter, surface } = makeSurface();
    surface.currentTime = 1000;
    adapter.getDurationFn.mockReturnValue(100);
    adapter.emit('ready');
    adapter.emit('state', 'playing');
    expect(adapter.seekToFn).toHaveBeenLastCalledWith(100);

    surface.currentTime = -5;
    expect(adapter.seekToFn).toHaveBeenLastCalledWith(0);
    surface.currentTime = 1000;
    expect(adapter.seekToFn).toHaveBeenLastCalledWith(100);
    expect(surface.currentTime).toBe(100);
  });

  test('a seek reports the position it reached, also while paused', async () => {
    const { surface } = makeSurface();
    const seen: string[] = [];
    for (const name of ['seeking', 'timeupdate', 'seeked'] as const) surface.on(name, () => seen.push(name));
    surface.currentTime = 30;
    await Promise.resolve();
    expect(seen).toEqual(['seeking', 'timeupdate', 'seeked']);
  });

  test('playing on after buffering is not another `play`, but playing after a pause is', () => {
    const { adapter, surface } = makeSurface();
    const seen: string[] = [];
    for (const name of ['play', 'playing', 'waiting', 'pause'] as const) surface.on(name, () => seen.push(name));
    for (const state of ['playing', 'buffering', 'playing', 'paused', 'playing'] as const) adapter.emit('state', state);
    expect(seen).toEqual(['play', 'playing', 'waiting', 'playing', 'pause', 'play', 'playing']);
  });

  test.each(['state', 'event'])('`loop` starts over at the end reported by %s, without `ended`', (how) => {
    const adapter = new MockAdapter();
    let loop = true;
    const surface = new IframeMediaSurface(adapter, { loop: () => loop });
    const ended = jest.fn();
    surface.on('ended', ended);
    const end = () => (how === 'state' ? adapter.emit('state', 'ended') : adapter.emit('ended'));
    adapter.emit('durationchange', 100);
    adapter.emit('state', 'playing');
    adapter.emit('timeupdate', 100);
    end();
    expect(adapter.seekToFn).toHaveBeenLastCalledWith(0);
    expect(adapter.playFn).toHaveBeenCalledTimes(1);
    expect(adapter.pauseFn).not.toHaveBeenCalled();
    expect([surface.paused, surface.ended, ended.mock.calls.length]).toEqual([false, false, 0]);

    // Turned off while it plays.
    loop = false;
    adapter.emit('timeupdate', 100);
    end();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  test('seeking back after the end leaves the ended state, and stays paused until play()', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('durationchange', 100);
    adapter.emit('state', 'playing');
    adapter.emit('timeupdate', 100);
    adapter.emit('state', 'ended');
    const onPlaying = jest.fn();
    surface.on('playing', onPlaying);

    surface.currentTime = 100;
    adapter.emit('state', 'playing');
    expect(surface.ended).toBe(true);
    expect(onPlaying).not.toHaveBeenCalled();

    surface.currentTime = 10;
    expect(surface.ended).toBe(false);
    // What YouTube does on such a seek. Native media stays paused.
    const events: string[] = [];
    for (const e of ['play', 'playing', 'pause', 'waiting'] as const) surface.on(e, () => events.push(e));
    adapter.pauseFn.mockClear();
    adapter.emit('state', 'buffering');
    adapter.emit('state', 'playing');
    expect(adapter.pauseFn).toHaveBeenCalledTimes(1);
    adapter.emit('state', 'paused');
    expect(surface.paused).toBe(true);
    expect(events).toEqual([]);

    void surface.play();
    adapter.emit('state', 'playing');
    expect(surface.paused).toBe(false);
    expect(events).toEqual(['play', 'playing']);
  });

  test('a seek while paused that buffers is no `waiting`, nor another `pause`', () => {
    const { adapter, surface } = makeSurface();
    const events: string[] = [];
    for (const e of ['pause', 'waiting'] as const) surface.on(e, () => events.push(e));
    adapter.emit('state', 'playing');
    adapter.emit('state', 'paused');
    surface.currentTime = 50;
    adapter.emit('state', 'buffering');
    adapter.emit('state', 'paused');
    expect(events).toEqual(['pause']);

    void surface.play();
    adapter.emit('state', 'buffering');
    adapter.emit('state', 'paused');
    expect(events).toEqual(['pause', 'waiting', 'pause']);
  });

  test('a speed set while paused is read back, as the provider may have refused it', () => {
    jest.useFakeTimers();
    const { adapter, surface } = makeSurface();
    adapter.getPlaybackRate = () => 2;
    adapter.emit('ready');
    adapter.emit('state', 'playing');
    adapter.emit('state', 'paused');
    surface.playbackRate = 5;
    expect(surface.playbackRate).toBe(5);
    jest.advanceTimersByTime(300);
    expect(surface.playbackRate).toBe(2);

    surface.playbackRate = 5;
    surface.destroy();
    jest.advanceTimersByTime(300);
    expect(surface.playbackRate).toBe(5);
    jest.useRealTimers();
  });

  test('ended is accepted when the last poll is stale but the adapter is at the end', () => {
    const { adapter, surface } = makeSurface();
    adapter.emit('durationchange', 100);
    adapter.emit('state', 'playing');
    adapter.emit('timeupdate', 95);
    adapter.getCurrentTimeFn.mockReturnValue(100);

    adapter.emit('state', 'ended');
    expect(surface.ended).toBe(true);
    expect(surface.currentTime).toBe(100);
  });

  test('a seek the adapter rejects still ends', async () => {
    const { adapter, surface } = makeSurface();
    adapter.seekToFn.mockRejectedValueOnce(new Error('refused'));
    const onSeeked = jest.fn();
    surface.on('seeked', onSeeked);

    surface.currentTime = 30;
    await Promise.resolve();
    await Promise.resolve();
    expect(onSeeked).toHaveBeenCalledTimes(1);
  });

  test('a seek the adapter throws on still ends', async () => {
    const { adapter, surface } = makeSurface();
    adapter.seekToFn.mockImplementationOnce(() => {
      throw new Error('refused');
    });
    const onSeeked = jest.fn();
    surface.on('seeked', onSeeked);

    expect(() => (surface.currentTime = 30)).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(onSeeked).toHaveBeenCalledTimes(1);
  });

  test('an adapter that throws on the seek sent on playback, or on pause(), does not hide the state', () => {
    const { adapter, surface } = makeSurface();
    const refuse = () => {
      throw new Error('refused');
    };
    const onPlaying = jest.fn();
    surface.on('playing', onPlaying);
    surface.currentTime = 30;
    adapter.emit('ready');
    adapter.seekToFn.mockImplementationOnce(refuse);
    adapter.pauseFn.mockImplementation(refuse);

    expect(() => adapter.emit('state', 'playing')).not.toThrow();
    expect(onPlaying).toHaveBeenCalledTimes(1);
    expect(() => surface.pause()).not.toThrow();
  });

  test('the pause sent at the end does not turn into a pause of the viewer', () => {
    const { adapter, surface } = makeSurface();
    const events: string[] = [];
    surface.on('ended', () => events.push('ended'));
    surface.on('pause', () => events.push('pause'));
    adapter.emit('state', 'playing');
    adapter.emit('state', 'ended');
    adapter.emit('state', 'paused');
    expect(events).toEqual(['ended']);

    // Once a replay is asked for, a pause counts again, also before it starts.
    void surface.play();
    adapter.emit('state', 'paused');
    expect(events).toEqual(['ended', 'pause']);
  });

  test('rejections of pause() and of the seek sent on playback are handled', async () => {
    jest.useRealTimers();
    const { adapter, surface } = makeSurface();
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    surface.currentTime = 30;
    adapter.emit('ready');
    adapter.seekToFn.mockRejectedValueOnce(new Error('refused'));
    adapter.pauseFn.mockRejectedValue(new Error('refused'));

    adapter.emit('state', 'playing');
    surface.pause();
    adapter.getCurrentTimeFn.mockReturnValue(100);
    adapter.emit('state', 'ended');
    await new Promise((resolve) => setTimeout(resolve));
    process.off('unhandledRejection', unhandled);
    surface.destroy();
    expect(adapter.pauseFn).toHaveBeenCalledTimes(2);
    expect(unhandled).not.toHaveBeenCalled();
  });

  test.each([
    ['state first', ['state', 'ended'], ['ended']],
    ['event first', ['ended'], ['state', 'ended']],
  ])('an adapter that reports the end twice ends once (%s)', (_name, first, second) => {
    const { adapter, surface } = makeSurface();
    const onEnded = jest.fn();
    surface.on('ended', onEnded);
    adapter.emit('state', 'playing');
    adapter.emit(first[0], first[1]);
    adapter.emit(second[0], second[1]);
    expect(onEnded).toHaveBeenCalledTimes(1);

    // A replay ends again.
    void surface.play();
    adapter.emit('state', 'playing');
    adapter.emit(first[0], first[1]);
    expect(onEnded).toHaveBeenCalledTimes(2);
  });

  test.each(['timeupdate', 'durationchange', 'ratechange'] as const)(
    'destroying the surface from a %s listener ends polling',
    (event) => {
      const { adapter, surface } = makeSurface();
      (adapter as unknown as IframeMediaAdapter).getPlaybackRate = () => 2;
      adapter.emit('state', 'playing');
      adapter.getDurationFn.mockReturnValue(100);
      surface.on(event, () => surface.destroy());

      jest.advanceTimersByTime(250);
      expect(adapter.destroyFn).toHaveBeenCalledTimes(1);
      adapter.getCurrentTimeFn.mockClear();
      jest.advanceTimersByTime(5000);
      expect(adapter.getCurrentTimeFn).not.toHaveBeenCalled();
    }
  );
});

describe('IframeMediaSurface – play and pause while the provider loads', () => {
  test('paused follows what was asked last, as with native media', () => {
    const { surface } = makeSurface();
    void surface.play();
    expect(surface.paused).toBe(false);
    surface.pause();
    expect(surface.paused).toBe(true);
    void surface.play();
    expect(surface.paused).toBe(false);
  });

  test.each([
    ['a refusal', (a: MockAdapter) => a.emit('state', 'paused')],
    ['an error', (a: MockAdapter) => a.emit('error', new Error('blocked'))],
    ['the end', (a: MockAdapter) => a.emit('ended')],
  ])('is paused after %s', async (_name, report) => {
    const { adapter, surface } = makeSurface();
    await surface.mount(document.createElement('div'));
    void surface.play();
    report(adapter);
    expect(surface.paused).toBe(true);
  });
});

describe('IframeMediaSurface: what the provider may tell', () => {
  test('its buffer and speeds are those of the adapter, or unknown', () => {
    const adapter: IframeMediaAdapter = new MockAdapter();
    const surface = new IframeMediaSurface(adapter);
    expect([surface.buffered, surface.playbackRates]).toEqual([null, undefined]);
    const buffered = { length: 1, start: () => 0, end: () => 5 };
    adapter.getBuffered = () => buffered;
    adapter.getAvailablePlaybackRates = () => [1, 2];
    expect(surface.buffered).toBe(buffered);
    expect(surface.playbackRates).toEqual([1, 2]);
  });
});
