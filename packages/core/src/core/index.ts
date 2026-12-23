import { DefaultMediaEngine } from '../engines/html5';
import { defaultConfiguration, type PlayerConfig } from './configuration';
import { DisposableStore } from './dispose';
import type { PlayerEvent, PlayerEventPayloadMap } from './events';
import { EventBus } from './events';
import { Lease } from './lease';
import type { MediaEngineContext, MediaEnginePlugin, MediaSource } from './media';
import type { PlayerPlugin } from './plugin';
import { PluginRegistry } from './plugin';
import { StateManager, type PlaybackState } from './state';
import { HtmlMediaSurface, type MediaSurface } from './surface';
import { predictMimeType, readMediaSources as readSources, resolveMediaEngine as resolveEngine } from './utils';

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export class Core {
  media: HTMLMediaElement;
  isLive = false;
  events = new EventBus();
  leases = new Lease();
  state = new StateManager<PlaybackState>('idle');
  config: PlayerConfig;
  userInteracted = false;
  canAutoplay = false;
  canAutoplayMuted = false;
  private readonly nativeSurface: HtmlMediaSurface;
  private activeSurface: MediaSurface;
  private interactionUnsubs: (() => void)[] = [];
  private plugins = new PluginRegistry();
  private pluginDisposables = new WeakMap();
  private _src?: string;
  private _volume = 1;
  private _playbackRate = 1;
  private _currentTime = 0;
  private _muted = false;
  private _duration = 0;
  private detectedSources?: MediaSource[];
  private activeEngine?: MediaEnginePlugin;
  private playerContext: MediaEngineContext | null = null;
  private autoplaySupport?: { autoplay: boolean; muted: boolean };
  private autoplaySupportPromise?: Promise<{ autoplay: boolean; muted: boolean }>;
  private readyPromise?: Promise<void>;
  private readyResolve?: () => void;
  private readyReject?: (e?: unknown) => void;
  /** Playback was asked for and not paused since. Carries over to the next source on fallback. */
  private playRequested = false;
  private destroyed = false;

  constructor(media: HTMLMediaElement | string, config: PlayerConfig = {}) {
    if (typeof media === 'string') {
      const el = document.querySelector(media);
      if (!el || !(el instanceof HTMLMediaElement)) {
        throw new Error(`OpenPlayer: could not find media element for selector: ${media}`);
      }
      this.media = el;
    } else {
      this.media = media;
    }

    this.nativeSurface = new HtmlMediaSurface(this.media);
    this.activeSurface = this.nativeSurface;
    this.registerPlugin(new DefaultMediaEngine());
    this.config = { ...defaultConfiguration, ...config };

    this.media.currentTime = this.config.startTime || this.media.currentTime;
    this._currentTime = this.config.startTime || this.activeSurface.currentTime;
    this._duration = this.config.duration || this.activeSurface.duration;

    const initialVolume = clamp01(this.config.startVolume ?? this.activeSurface.volume);
    this.activeSurface.volume = initialVolume;
    this._volume = initialVolume;

    if (this.config.startVolume !== undefined) {
      this.activeSurface.muted = initialVolume <= 0;
      this._muted = initialVolume <= 0;
    } else {
      this._muted = this.activeSurface.muted;
    }

    this.activeSurface.playbackRate = this.config.startPlaybackRate || this.activeSurface.playbackRate;
    this._playbackRate = this.config.startPlaybackRate || this.activeSurface.playbackRate;

    (this.config.plugins || []).forEach((p) => this.registerPlugin(p));
    this.bindStateTransitions();
    this.bindSurfaceSync();
    this.bindLeaseSync();
    this.bindFirstInteraction();
    queueMicrotask(() => this.maybeAutoLoad());
  }

  get surface(): MediaSurface {
    return this.activeSurface;
  }

  on<E extends PlayerEvent>(
    event: E,
    cb: (payload: PlayerEventPayloadMap[E] extends void ? undefined : PlayerEventPayloadMap[E]) => void
  ): () => boolean;
  on(event: PlayerEvent | string, cb: (payload: never) => void): () => boolean;
  on(event: PlayerEvent | string, cb: (payload: never) => void) {
    // Keep the surface flexible (plugins may emit custom events).
    return this.events.on(event, cb);
  }

  emit(event: PlayerEvent | string, payload?: unknown) {
    this.events.emit(event, payload);
    // Single pass instead of filter().forEach(): this runs on every cmd:* emission
    // (volume/mute/rate/seek drags fire it continuously), so avoid allocating a
    // throwaway filtered array each call.
    for (const p of this.plugins.all()) {
      if (p.capabilities?.includes('media-engine')) continue;
      p.onEvent?.(event as PlayerEvent, payload);
    }
  }

  registerPlugin(plugin: PlayerPlugin) {
    this.plugins.register(plugin);

    const dispose = new DisposableStore();
    this.pluginDisposables.set(plugin, dispose);

    plugin.setup?.({
      core: this,
      media: this.media,
      events: this.events,
      state: this.state,
      leases: this.leases,
      dispose,
      add: (d: (() => void) | void | null) => dispose.add(d ?? undefined),
      on: (event: string, cb: (payload: never) => void) => dispose.add(this.events.on(event, cb)),
      listen: (
        target: EventTarget,
        type: string,
        handler: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions
      ) => dispose.addEventListener(target, type, handler, options),
    });
  }

  set src(value: string | undefined) {
    this._src = value;
    if (value) {
      this.detectedSources = [{ src: value, type: predictMimeType(this.media, value) }];
      this.emit('source:set', value);
      // Tear down any active engine so that load() can re-initialise cleanly
      // with the new source, even when the player is already in a non-idle state.
      if (this.playerContext) {
        this.activeEngine?.detach?.(this.playerContext);
        this.activeEngine = undefined;
        this.playerContext = null;
      }
      this.isLive = false;
      this.state.transition('idle');
      this._currentTime = 0;
      this.playRequested = false;
      // A pending promise is kept, so that whoever awaits it is answered by the new source.
      if (!this.readyResolve) this.readyPromise = undefined;

      queueMicrotask(() => this.loadOrFail());
    }
  }

  get src() {
    return this._src;
  }

  get volume() {
    return this._volume;
  }

  set volume(v: number) {
    const next = clamp01(v);
    this._volume = next;
    this.emit('cmd:setVolume', next);
  }

  get muted() {
    return this._muted;
  }

  set muted(muted: boolean) {
    this._muted = muted;
    this.emit('cmd:setMuted', muted);
  }

  set playbackRate(rate: number) {
    this._playbackRate = rate;
    this.emit('cmd:setRate', rate);
  }

  get playbackRate(): number {
    return this._playbackRate;
  }

  set currentTime(time: number) {
    this._currentTime = time;
    this.emit('cmd:seek', time);
  }

  get currentTime(): number {
    return this._currentTime;
  }

  get duration(): number {
    return this._duration;
  }

  load() {
    if (this.destroyed) return;
    // Nothing could play the sources last time, but an engine may have been registered since.
    const retry = this.state.current === 'error' && !this.activeEngine;
    if (this.state.current !== 'idle' && !retry) return;
    if (retry) this.readyPromise = undefined;

    this.isLive = false;
    this.emit('cmd:startLoad');
    this.createReadyPromise();

    const sources = this.detectedSources ?? this.readMediaSources(this.media);
    this.detectedSources = sources;
    const { engine, source: activeSource } = this.resolveMediaEngine(sources);

    const ctx = this.createPlayerContext(activeSource);
    this.playerContext = ctx;

    this.activeEngine?.detach?.(ctx);
    this.activeEngine = engine;

    this.emit('loadstart');

    this.emit('cmd:load');

    // Engines may attach asynchronously. One that fails after the source has changed has nothing left to report.
    Promise.resolve(this.activeEngine.attach(ctx)).catch((e) => {
      if (this.playerContext === ctx) this.events.emit('error', e as MediaError | null);
    });

    // Read first: an iframe surface reports each change at once, which overwrites the cached values not yet sent.
    const { _volume: volume, _muted: muted, _playbackRate: rate, _currentTime: time } = this;
    this.emit('cmd:setVolume', volume);
    this.emit('cmd:setMuted', muted);
    this.emit('cmd:setRate', rate);
    if (time !== 0) this.emit('cmd:seek', time);
  }

  async whenReady(): Promise<void> {
    if (
      this.state.current === 'ready' ||
      this.state.current === 'playing' ||
      this.state.current === 'paused' ||
      this.state.current === 'waiting' ||
      this.state.current === 'seeking' ||
      this.state.current === 'ended'
    ) {
      return;
    }

    if (!this.activeEngine) this.load();
    this.createReadyPromise();
    return this.readyPromise ?? Promise.resolve();
  }

  async play() {
    if (!this.activeEngine) this.load();

    // Emit cmd:play synchronously while the user-gesture task is still active.
    // Browsers (especially Safari) require media.play() to be called in the same
    // microtask/task as the user interaction; any await before this would cause
    // the autoplay policy to reject the play() call on unmuted media.
    // Emit on every call, even while loading: an earlier one may have been blocked.
    this.emit('cmd:play');

    // Await readiness for state-machine consistency (does not re-emit cmd:play).
    return this.whenReady();
  }

  async determineAutoplaySupport(): Promise<{ autoplay: boolean; muted: boolean }> {
    if (this.autoplaySupport) return this.autoplaySupport;
    if (this.autoplaySupportPromise) return this.autoplaySupportPromise;

    // Gate on readiness, but don't fail detection if readiness never arrives.
    await this.whenReady().catch(() => {});

    const media = this.media;
    const defaultVol = media.volume;
    const defaultMuted = media.muted;
    // Playback that is already running must survive the probe.
    const pauseProbe = media.paused ? () => media.pause() : () => undefined;

    const restore = () => {
      try {
        media.volume = defaultVol;
      } catch {
        // ignore
      }
      try {
        media.muted = defaultMuted;
      } catch {
        // ignore
      }
      // Keep Player state consistent with the underlying element.
      this._volume = defaultVol;
      this._muted = defaultMuted;
    };

    this.autoplaySupportPromise = (async () => {
      try {
        // Attempt unmuted autoplay first.
        try {
          const playPromise = media.play();
          if (playPromise !== undefined) await playPromise;
          try {
            pauseProbe();
          } catch {
            // ignore
          }
          this.canAutoplay = true;
          this.canAutoplayMuted = false;
          return { autoplay: true, muted: false };
        } catch {
          // Unmuted autoplay failed; retry muted autoplay.
          try {
            media.volume = 0;
            media.muted = true;
            this._volume = 0;
            this._muted = true;
          } catch {
            // ignore
          }

          try {
            const playPromiseMuted = media.play();
            if (playPromiseMuted !== undefined) await playPromiseMuted;
            try {
              pauseProbe();
            } catch {
              // ignore
            }
            this.canAutoplay = true;
            this.canAutoplayMuted = true;
            return { autoplay: true, muted: true };
          } catch {
            // Autoplay is blocked even when muted.
            this.canAutoplay = false;
            this.canAutoplayMuted = false;
            return { autoplay: false, muted: false };
          }
        }
      } finally {
        restore();
      }
    })();

    this.autoplaySupport = await this.autoplaySupportPromise;
    return this.autoplaySupportPromise;
  }

  pause() {
    this.playRequested = false;
    // While loading there may be a play() to call off, so only a player with nothing loaded ignores this.
    if (this.state.current === 'idle') return;
    this.emit('cmd:pause');
  }

  destroy() {
    this.destroyed = true;
    this.events.emit('player:destroy');
    if (this.playerContext) this.activeEngine?.detach?.(this.playerContext);
    this.playerContext = null;

    this.plugins.all().forEach((p) => {
      // Always dispose tracked resources first.
      try {
        this.pluginDisposables.get(p)?.dispose();
      } catch {
        // ignore
      }

      try {
        p.destroy?.();
      } catch {
        // ignore
      }
    });

    this.interactionUnsubs.forEach((u) => u());
    this.interactionUnsubs = [];
    this.events.clear();
  }

  addCaptions(args: {
    src: string;
    srclang?: string;
    label?: string;
    kind?: 'captions' | 'subtitles';
    default?: boolean;
  }) {
    const track = document.createElement('track');
    track.kind = args.kind || 'captions';
    track.src = args.src;
    if (args.srclang) track.srclang = args.srclang;
    if (args.label) track.label = args.label;
    if (args.default) track.default = true;
    this.media.appendChild(track);
    this.emit('texttrack:add', track);
    this.emit('texttrack:listchange');
    return track;
  }

  getPlugin<T = unknown>(name: string): T | undefined {
    return this.plugins.all().find((p) => p?.name === name) as T | undefined;
  }

  extend(extension: Record<string, unknown>) {
    if (!extension || typeof extension !== 'object') return this;
    const self = this as unknown as Record<string, unknown>;
    for (const key of Object.keys(extension)) {
      if (self[key] === undefined) {
        self[key] = extension[key];
      } else if (self[key] && typeof self[key] === 'object' && extension[key] && typeof extension[key] === 'object') {
        const target = self[key] as Record<string, unknown>;
        const source = extension[key] as Record<string, unknown>;
        for (const k of Object.keys(source)) {
          if (target[k] === undefined) target[k] = source[k];
        }
      }
    }
    return this;
  }

  /** For loads nobody awaits: a failure is reported as `error`, like any other source that cannot be played. */
  private loadOrFail() {
    try {
      this.load();
    } catch (e) {
      this.events.emit('error', e as MediaError | null);
    }
  }

  private tryNextSource(): boolean {
    if (!this.config.sourceFallback || !this.detectedSources) return false;

    // The source in use is not always the first one: load() skips those no engine can play.
    const active = this.playerContext?.activeSource;
    const index = active ? Math.max(0, this.detectedSources.indexOf(active)) : 0;
    const failed = this.detectedSources[index]?.src;
    const remaining = this.detectedSources.slice(index + 1);

    let next: string;
    try {
      next = this.resolveMediaEngine(remaining).source.src;
    } catch {
      return false;
    }

    this.detectedSources = remaining;

    if (this.playerContext) {
      try {
        this.activeEngine?.detach?.(this.playerContext);
      } catch {
        // ignore
      }
      this.activeEngine = undefined;
      this.playerContext = null;
    }

    // Reset to idle so load() can proceed.
    // readyPromise is intentionally NOT reset: any pending whenReady() callers
    // already hold a reference to it. The existing resolve/reject will be
    // fulfilled by the new engine when it signals loadedmetadata or error.
    this.state.transition('idle');

    this.events.emit('source:fallback', { failed, next });
    try {
      this.load();
    } catch {
      return this.tryNextSource();
    }

    // An engine that fails while attaching has already moved on to another source, or run out of them.
    const settled = this.detectedSources !== remaining || (this.state.current as PlaybackState) === 'error';
    if (this.playRequested && !settled) this.emit('cmd:play');
    return true;
  }

  private bindFirstInteraction() {
    if (typeof document === 'undefined') return;
    // Prefer the immediate DOM parent of the media element so listeners are scoped
    // to this player instance. Multiple players on a page each listen on their own
    // container rather than sharing a single set of document-level listeners.
    const target: EventTarget = this.media.parentElement ?? document;

    const mark = () => {
      if (this.userInteracted) return;
      this.userInteracted = true;
      this.emit('player:interacted');
      this.interactionUnsubs.forEach((u) => u());
      this.interactionUnsubs = [];
    };

    const opts: AddEventListenerOptions = { capture: true, passive: true };
    const removeOpts: AddEventListenerOptions = { capture: true };

    const on = (type: string) => {
      target.addEventListener(type, mark, opts);
      this.interactionUnsubs.push(() => target.removeEventListener(type, mark, removeOpts));
    };

    on('pointerdown');
    on('mousedown');
    on('touchstart');
    on('keydown');
  }

  private resolveMediaEngine(sources: MediaSource[]): { engine: MediaEnginePlugin; source: MediaSource } {
    const engines = this.plugins
      .all()
      .filter(
        (p): p is MediaEnginePlugin =>
          !!(!!p && p.capabilities?.includes('media-engine') && typeof (p as MediaEnginePlugin).canPlay === 'function')
      );

    // Don't mutate registry order; pass pre-sorted engines to the standalone helper.
    const sortedEngines = [...engines].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.name.localeCompare(b.name)
    );

    return resolveEngine(sortedEngines, sources);
  }

  private bindStateTransitions() {
    // Load lifecycle
    this.events.on('loadstart', () => this.state.transition('loading'));

    // Resolve "ready" when metadata is available (closest HTML5 analogue to previous playback:ready).
    this.events.on('loadedmetadata', () => {
      this.state.transition('ready');
      if (this.readyResolve) {
        this.readyResolve();
        this.readyResolve = undefined;
        this.readyReject = undefined;
      }
    });

    // IMPORTANT: state transitions only on observed playback events (not on commands).
    this.events.on('playing', () => this.state.transition('playing'));
    this.events.on('pause', () => {
      this.playRequested = false;
      this.state.transition('paused');
    });
    this.events.on('waiting', () => this.state.transition('waiting'));
    this.events.on('seeking', () => this.state.transition('seeking'));
    this.events.on('seeked', () => this.state.transition('ready'));
    this.events.on('ended', () => {
      this.playRequested = false;
      this.state.transition('ended');
    });

    this.events.on('cmd:play', () => {
      this.playRequested = true;
    });
    this.events.on('cmd:pause', () => {
      this.playRequested = false;
    });

    this.events.on('error', (e: MediaError | null) => {
      if (this.tryNextSource()) return;

      this.state.transition('error');
      if (this.readyReject) {
        this.readyReject(e);
        this.readyResolve = undefined;
        this.readyReject = undefined;
      }
    });
  }

  private bindSurfaceSync() {
    const read = () => {
      try {
        this._currentTime = this.activeSurface.currentTime || 0;
      } catch {
        // ignore
      }

      try {
        const d = this.config.duration || this.activeSurface.duration;
        this._duration = d;
        if (d === Infinity) this.isLive = true;
      } catch {
        // ignore
      }

      try {
        this._muted = Boolean(this.activeSurface.muted);
        const v = this.activeSurface.volume;
        if (Number.isFinite(v)) this._volume = v;
      } catch {
        // ignore
      }

      try {
        const r = this.activeSurface.playbackRate;
        if (Number.isFinite(r)) this._playbackRate = r;
      } catch {
        // ignore
      }
    };

    this.events.on('loadedmetadata', () => read());
    this.events.on('durationchange', () => read());
    this.events.on('timeupdate', () => read());
    this.events.on('volumechange', () => read());
    this.events.on('ratechange', () => read());
  }

  private createPlayerContext(activeSource?: MediaSource): MediaEngineContext {
    const ctx: MediaEngineContext = {
      media: this.media,
      container: (this.media.parentElement ?? this.media) as HTMLElement,
      events: this.events,
      config: this.config,
      activeSource,
      core: this,
      surface: this.activeSurface, // overridden below with a live getter
      setSurface: (surface: MediaSurface) => {
        this.activeSurface = surface;
        return this.activeSurface;
      },
      resetSurface: () => {
        this.activeSurface = this.nativeSurface;
        return this.nativeSurface;
      },
    };
    // Replace the snapshot with a live getter so ctx.surface always reflects the
    // current active surface even after setSurface() is called (e.g. by an iframe engine).
    Object.defineProperty(ctx, 'surface', {
      get: () => this.activeSurface,
      enumerable: true,
      configurable: true,
    });
    return ctx;
  }

  private bindLeaseSync() {
    this.leases.onChange((cap) => {
      if (cap !== 'playback') return;

      queueMicrotask(() => {
        this.emit('cmd:setVolume', this._volume);
        this.emit('cmd:setMuted', this._muted);
        this.emit('cmd:setRate', this._playbackRate);
        if (this._currentTime !== 0) this.emit('cmd:seek', this._currentTime);
      });
    });
  }

  private createReadyPromise() {
    if (this.readyPromise) return;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    // Suppress unhandled-rejection crashes when nobody calls whenReady().
    // Callers that do care can still catch errors via whenReady().catch(fn) —
    // they get the same promise reference and their handler runs too.
    this.readyPromise.catch(() => {});
  }

  private readMediaSources(media: HTMLMediaElement): MediaSource[] {
    return readSources(media);
  }

  private maybeAutoLoad() {
    if (this.destroyed || this.state.current !== 'idle') return;

    const hasEngines = this.plugins.all().some((p) => p.capabilities?.includes('media-engine'));
    if (!hasEngines) return;

    const sources = this.readMediaSources(this.media);
    if (sources.length === 0) return;
    // A `src` set since construction wins over the markup.
    if (!this._src) this.detectedSources = sources;

    // Capture autoplay intent before we clear the src attribute.
    const wantsAutoplay = this.media.autoplay;

    try {
      const sources = this.media.querySelectorAll('source');
      sources.forEach((s) => s.remove());
      if (this.media.getAttribute('src')) this.media.removeAttribute('src');
      if (this.media.src) this.media.src = '';
    } catch {
      // best effort; don't block attach
    }

    this.loadOrFail();

    if (wantsAutoplay && (this.state.current as PlaybackState) !== 'error') {
      // Programmatic media.load() above resets the element and causes some browsers
      // (notably Chromium) not to re-trigger native autoplay after the src is restored.
      // Disable the autoplay attribute to prevent a native-vs-plugin race, then
      // propagate the play intent through Core's event system so plugins (e.g. AdsPlugin)
      // can intercept the preroll before content begins.
      this.media.autoplay = false;
      queueMicrotask(() => this.emit('cmd:play'));
    }
  }
}
