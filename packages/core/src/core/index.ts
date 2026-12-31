import { DefaultMediaEngine } from '../engines/html5';
import { defaultConfiguration, type PlayerConfig } from './configuration';
import { DisposableStore } from './dispose';
import type { PlayerEvent, PlayerEventPayloadMap } from './events';
import { EventBus } from './events';
import { Lease } from './lease';
import type { MediaEngineContext, MediaEnginePlugin, MediaSource } from './media';
import { takePlayResult } from './play-result';
import type { PlayerPlugin, PluginContext } from './plugin';
import { PluginRegistry } from './plugin';
import { StateManager, type PlaybackState } from './state';
import { HtmlMediaSurface, type MediaSurface } from './surface';
import {
  predictMimeType,
  readMediaSources as readSources,
  reportFailure,
  resolveMediaEngine as resolveEngine,
} from './utils';

/** 0.1 s of silence as WAV, for browsers to decide on autoplay with sound. WebKit never settles play() on 1 ms. */
const SILENT_AUDIO = `data:audio/wav;base64,UklGRkYDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSIDAACA${'gICA'.repeat(267)}`;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export class Core {
  media: HTMLMediaElement;
  isLive = false;
  events = new EventBus((event, payload) => this.notifyPlugins(event, payload));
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
  /** `isLive` comes from an infinite duration, not from the engine. */
  private liveByDuration = false;
  /** `startTime` is still to be applied: it is for the first source that an engine gets. */
  private startTimePending = true;
  private detectedSources?: MediaSource[];
  private activeEngine?: MediaEnginePlugin;
  private playerContext: MediaEngineContext | null = null;
  private autoplaySupportPromise?: Promise<{ autoplay: boolean; muted: boolean }>;
  private readyPromise?: Promise<void>;
  private readyResolve?: () => void;
  private readyReject?: (e?: unknown) => void;
  /** Playback was asked for and not paused since. Carries over to the next source on fallback. */
  private playRequested = false;
  private stateBeforeSeek: PlaybackState = 'ready';
  /** Also plays what has no address: a stream in `srcObject`. */
  private readonly nativeEngine: PlayerPlugin = new DefaultMediaEngine();
  private destroyed = false;
  /** The page's `autoplay` was turned off. It comes back on destroy, for a player created on the element again. */
  private autoplayTaken = false;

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
    this.registerPlugin(this.nativeEngine);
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
  }

  registerPlugin(plugin: PlayerPlugin) {
    this.plugins.register(plugin);

    const dispose = new DisposableStore();
    this.pluginDisposables.set(plugin, dispose);

    const ctx: PluginContext = {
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
    };
    try {
      plugin.setup?.(ctx);
    } catch (e) {
      reportFailure(e);
    }
  }

  /** An empty value unloads the current source. */
  set src(value: string | undefined) {
    this._src = value;
    // Nothing to unload yet: the markup still loads, from its start position.
    if (!value && !this.playerContext && !this.detectedSources) return;

    this.detectedSources = value ? [{ src: value, type: predictMimeType(this.media, value) }] : undefined;
    this.emit('source:set', value ?? '');
    // Tear down any active engine so that load() can re-initialise cleanly
    // with the new source, even when the player is already in a non-idle state.
    this.releaseSource();
    // It would win over any `src`.
    if (this.media.srcObject) this.media.srcObject = null;
    this.isLive = false;
    this.state.transition('idle');
    this._currentTime = (this.startTimePending && this.config.startTime) || 0;
    this._duration = this.config.duration || NaN;
    this.playRequested = false;
    // A pending promise is kept, so that whoever awaits it is answered by the new source.
    if (!this.readyResolve) this.readyPromise = undefined;

    queueMicrotask(() => {
      // Another `src` set in the same task may have been loaded, have failed, or have been cleared already.
      if (this._src && this.state.current === 'idle') this.loadOrFail();
    });
  }

  get src() {
    return this._src;
  }

  get volume() {
    return this._volume;
  }

  set volume(v: number) {
    if (Number.isNaN(Number(v))) return;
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
    if (!Number.isFinite(Number(rate))) return;
    this._playbackRate = rate;
    this.emit('cmd:setRate', rate);
  }

  get playbackRate(): number {
    return this._playbackRate;
  }

  set currentTime(time: number) {
    if (!Number.isFinite(Number(time))) return;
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
    // A settled promise is about an earlier load. A pending one is kept for whoever awaits it.
    if (!this.readyResolve) this.readyPromise = undefined;

    // The page was playing the element before there was a player. Attaching an engine stops it.
    const wasPlaying = !this._src && !this.playerContext && !this.media.paused && !this.media.ended;

    this.isLive = false;
    this.liveByDuration = false;
    this.emit('cmd:startLoad');
    this.createReadyPromise();

    let engine = this.nativeEngine as MediaEnginePlugin;
    let activeSource: MediaSource | undefined;
    // As in HTML, a stream wins over the addresses. Read here, since pages often set it after creating the player.
    if (this._src || !this.media.srcObject) {
      const sources = this.detectedSources?.length ? this.detectedSources : this.readMediaSources(this.media);
      this.detectedSources = sources;
      ({ engine, source: activeSource } = this.resolveMediaEngine(sources));
    }

    const ctx = this.createPlayerContext(activeSource);
    this.playerContext = ctx;
    this.startTimePending = false;

    this.activeEngine?.detach?.(ctx);
    this.activeEngine = engine;

    if (retry) this.state.transition('idle');
    this.emit('loadstart');

    this.emit('cmd:load');

    // Engines may attach asynchronously. One that fails after the source has changed has nothing left to report.
    const onAttachError = (e: unknown) => {
      if (this.playerContext === ctx) this.events.emit('error', e as MediaError | null);
    };
    try {
      Promise.resolve(this.activeEngine.attach(ctx)).catch(onAttachError);
    } catch (e) {
      onAttachError(e);
      return;
    }

    // Read first: an iframe surface reports each change at once, which overwrites the cached values not yet sent.
    const { _volume: volume, _muted: muted, _playbackRate: rate, _currentTime: time } = this;
    this.emit('cmd:setVolume', volume);
    this.emit('cmd:setMuted', muted);
    this.emit('cmd:setRate', rate);
    if (time !== 0) this.emit('cmd:seek', time);
    if (wasPlaying) this.playUnlessAsked(ctx);
  }

  async whenReady(): Promise<void> {
    if (this.isReady()) return;

    if (!this.activeEngine) this.load();
    this.createReadyPromise();
    return this.readyPromise ?? Promise.resolve();
  }

  /** Resolves once the media plays, and rejects when it cannot be played or the browser does not allow it. */
  async play(): Promise<void> {
    // The element is done with a source that failed, but the server or the network may be back by now.
    if (this.state.current === 'error' && this.media.error) this.releaseSource();
    if (!this.activeEngine) this.load();

    // Emit cmd:play synchronously while the user-gesture task is still active.
    // Browsers (especially Safari) require media.play() to be called in the same
    // microtask/task as the user interaction; any await before this would cause
    // the autoplay policy to reject the play() call on unmuted media.
    // Emit on every call, even while loading: an earlier one may have been blocked.
    takePlayResult(this); // of playback that core or a plugin asked for
    this.emit('cmd:play');

    // Together: a blocked play() may be all that happens, since with `preload="none"` nothing loads then.
    await Promise.all([this.whenReady(), takePlayResult(this)]);
  }

  async determineAutoplaySupport(): Promise<{ autoplay: boolean; muted: boolean }> {
    this.autoplaySupportPromise ??= this.probeAutoplay();
    return this.autoplaySupportPromise;
  }

  pause() {
    this.playRequested = false;
    // While loading there may be a play() to call off. With nothing loaded there is only `autoplay`, as with native
    // media, or an element that the page was playing before there was a player.
    if (this.state.current === 'idle') {
      const { autoplay } = this.media;
      this.takeAutoplay();
      if (!this.media.paused) this.media.pause();
      if (!autoplay) return;
    }
    this.emit('cmd:pause');
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.events.emit('player:destroy');
    this.detachEngine();
    this.restoreMarkupSources();
    if (this.autoplayTaken) {
      this.media.autoplay = true;
      // Or the browser would start what was just put back.
      if (this.media.paused) this.media.pause();
    }

    this.createReadyPromise();
    this.readyReject?.(new Error('OpenPlayer: the player was destroyed'));
    this.readyResolve = undefined;
    this.readyReject = undefined;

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

  private notifyPlugins(event: PlayerEvent | string, payload?: unknown) {
    if (this.destroyed) return;
    // Runs on every event, `timeupdate` included, so nothing is allocated here.
    for (const p of this.plugins.all()) {
      if (!p.onEvent || p.capabilities?.includes('media-engine')) continue;
      try {
        p.onEvent(event as PlayerEvent, payload);
      } catch (e) {
        reportFailure(e);
      }
    }
  }

  private isReady(): boolean {
    return !['idle', 'loading', 'error'].includes(this.state.current);
  }

  /** For loads nobody awaits: a failure is reported as `error`, like any other source that cannot be played. */
  private loadOrFail() {
    try {
      this.load();
    } catch (e) {
      this.events.emit('error', e as MediaError | null);
    }
  }

  /** Goes on playing, unless whoever called load() asks for something else right after it. */
  private playUnlessAsked(ctx: MediaEngineContext) {
    let asked = false;
    const offs = (['cmd:play', 'cmd:pause'] as const).map((cmd) => this.events.on(cmd, () => (asked = true)));
    queueMicrotask(() => {
      offs.forEach((off) => off());
      if (!asked && this.playerContext === ctx && this.state.current !== 'error') this.emit('cmd:play');
    });
  }

  private detachEngine() {
    if (!this.playerContext) return;
    try {
      this.activeEngine?.detach?.(this.playerContext);
    } catch {
      // ignore
    }
    this.activeEngine = undefined;
    this.playerContext = null;
  }

  /**
   * Detaches the engine and empties the native element. Otherwise that would play on behind an iframe engine, or
   * when nothing can play the new source, and with `preload="none"` would not reload a `src` equal to its own.
   * Unloading, unlike pausing, fires no `pause`, which would reach the new engine.
   */
  private releaseSource() {
    if (!this.playerContext) return;
    this.detachEngine();
    if (this.media.getAttribute('src') === null) return;
    this.clearMarkupSources();
    this.media.load();
  }

  private takeAutoplay() {
    if (!this.media.autoplay) return;
    this.autoplayTaken = true;
    this.media.autoplay = false;
  }

  private clearMarkupSources() {
    this.media.querySelectorAll('source').forEach((s) => s.remove());
    this.media.removeAttribute('src');
  }

  /** Engines that feed the element themselves (HLS, iframes) leave it empty, and a new player would find no source. */
  private restoreMarkupSources() {
    if (this.hasNativeSource()) return;
    for (const { src, type } of this.detectedSources ?? []) {
      const source = document.createElement('source');
      source.src = src;
      if (type) source.type = type;
      this.media.append(source);
    }
  }

  private async probeAutoplay(): Promise<{ autoplay: boolean; muted: boolean }> {
    // With `preload="none"` nothing loads until playback starts, so there is nothing to wait for.
    const unloaded = this.media.preload === 'none' && !this.isReady();
    // Gate on readiness, but don't fail detection if readiness never arrives.
    if (!unloaded) await this.whenReady().catch(() => {});
    // destroy() ends the wait too, and leaves the element with its source.
    if (this.destroyed) return { autoplay: false, muted: false };

    // Without a source, as behind an iframe engine, play() on the native element would stay pending.
    const native = !unloaded && this.activeSurface === this.nativeSurface && this.hasNativeSource();
    const media = native ? this.media : document.createElement('video');
    if (!native) {
      media.setAttribute('playsinline', '');
      media.src = SILENT_AUDIO;
    }
    const { volume, muted, paused } = media;

    // Playback that is already running, or asked for meanwhile, must survive the probe.
    let requested = false;
    const offs = [
      this.events.on('cmd:play', () => (requested = true)),
      this.events.on('cmd:pause', () => (requested = false)),
    ];
    const setSound = (v: number, m: boolean) => {
      media.volume = v;
      media.muted = m;
      if (!native) return;
      // Keep Player state consistent with the underlying element.
      this._volume = v;
      this._muted = m;
    };
    const tryPlay = async () => {
      try {
        await media.play();
      } catch {
        return false;
      }
      if (!native || (paused && !requested)) media.pause();
      return true;
    };

    // Attempt unmuted autoplay first, then muted.
    let autoplay = await tryPlay();
    const mutedOnly = !autoplay;
    if (mutedOnly) {
      setSound(0, true);
      autoplay = await tryPlay();
    }
    setSound(volume, muted);
    offs.forEach((off) => off());

    this.canAutoplay = autoplay;
    this.canAutoplayMuted = autoplay && mutedOnly;
    return { autoplay, muted: this.canAutoplayMuted };
  }

  private hasNativeSource(): boolean {
    return Boolean(this.media.getAttribute('src') || this.media.srcObject || this.media.querySelector('source'));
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

    this.releaseSource();

    // Reset to idle so load() can proceed. It keeps a pending readyPromise, which the new engine
    // settles when it signals loadedmetadata or error.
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
    this.events.on('loadstart', () => {
      // The one of the media element can arrive after its source has failed. A load() that retries is `idle` by now.
      if (this.state.current !== 'error') this.state.transition('loading');
    });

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
      // Chromium also sends it after the `error` of a source that play() was waiting for.
      if (this.state.current !== 'error' && this.state.current !== 'loading') this.state.transition('paused');
    });
    // Browsers send `waiting` for a play() before the metadata, and `pause` when that is called off. Neither means
    // that the media is ready.
    this.events.on('waiting', () => {
      if (this.state.current !== 'loading') this.state.transition('waiting');
    });
    this.events.on('seeking', () => {
      const { current } = this.state;
      // A position set before the metadata is known says nothing about readiness.
      if (current === 'idle' || current === 'loading' || current === 'error' || current === 'seeking') return;
      this.stateBeforeSeek = current;
      this.state.transition('seeking');
    });
    this.events.on('seeked', () => {
      // Whatever was reported during the seek is newer.
      if (this.state.current !== 'seeking') return;
      const leftEnd = this.stateBeforeSeek === 'ended' && !this.activeSurface.ended;
      this.state.transition(leftEnd ? 'paused' : this.stateBeforeSeek);
    });
    // WebKit sometimes sends no `seeked` when `loop` takes the media back to the start. It plays on, so the clock tells.
    let clockAfterSeek: number | undefined;
    this.events.on('seeking', () => (clockAfterSeek = undefined));
    this.events.on('timeupdate', () => {
      if (this.state.current !== 'seeking' || this.activeSurface !== this.nativeSurface) return;
      if (this.media.seeking || this.media.paused) return;
      const { currentTime } = this.media;
      // The first one can come right before `seeked`.
      if (clockAfterSeek !== undefined && currentTime > clockAfterSeek) this.emit('seeked');
      else clockAfterSeek = currentTime;
    });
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
      // The source had loaded before: whoever asks from now on must not get that answer.
      if (!this.readyReject) this.readyPromise = undefined;
      this.createReadyPromise();
      this.readyReject?.(e);
      this.readyResolve = undefined;
      this.readyReject = undefined;
    });
  }

  private bindSurfaceSync() {
    const readClock = () => {
      try {
        this._currentTime = this.activeSurface.currentTime || 0;
      } catch {
        // ignore
      }

      try {
        const d = this.config.duration || this.activeSurface.duration;
        this._duration = d;
        if (d === Infinity) {
          this.isLive = true;
          this.liveByDuration = true;
        } else if (this.liveByDuration && Number.isFinite(d)) {
          // The live event is over, and can be played from its start.
          this.isLive = false;
          this.liveByDuration = false;
        }
      } catch {
        // ignore
      }
    };

    const readSettings = () => {
      try {
        this._muted = Boolean(this.activeSurface.muted);
        const v = this.activeSurface.volume;
        if (Number.isFinite(v)) this._volume = v;
      } catch {
        // ignore
      }

      // The engine holds back a speed set meanwhile, so the media still has the old one.
      const owner = this.leases.owner('playback');
      if (owner && owner !== this.activeEngine?.name) return;

      try {
        const r = this.activeSurface.playbackRate;
        if (Number.isFinite(r)) this._playbackRate = r;
      } catch {
        // ignore
      }
    };

    const read = () => {
      readClock();
      readSettings();
    };

    this.events.on('loadedmetadata', read);
    this.events.on('durationchange', read);
    this.events.on('timeupdate', read);
    // Not the clock: an engine may be keeping it back, e.g. while an HLS interstitial has the `<video>`.
    this.events.on('volumechange', readSettings);
    this.events.on('ratechange', readSettings);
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
    this.leases.onChange((cap, owner) => {
      if (cap !== 'playback') return;

      queueMicrotask(() => {
        this.emit('cmd:setVolume', this._volume);
        this.emit('cmd:setMuted', this._muted);
        this.emit('cmd:setRate', this._playbackRate);
        // Given back where it was left: a seek there would make ended content end again.
        if (!owner && Math.abs(this.activeSurface.currentTime - this._currentTime) < 0.01) return;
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

    const stream = !this._src && !!this.media.srcObject;
    const sources = this.readMediaSources(this.media);
    if (sources.length === 0 && !stream) return;
    // A `src` set since construction wins over the markup.
    if (!this._src && !stream) this.detectedSources = sources;

    // Capture autoplay intent before we clear the src attribute.
    const wantsAutoplay = this.media.autoplay;
    const goesOn = !this._src && !this.media.paused && !this.media.ended;

    try {
      if (!stream) this.clearMarkupSources();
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
      this.takeAutoplay();
      // Otherwise load() sees to it.
      if (!goesOn) queueMicrotask(() => this.emit('cmd:play'));
    }
  }
}
