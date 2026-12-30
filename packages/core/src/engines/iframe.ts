import { EventBus } from '../core/events';
import type { Listener, PlayerEvent } from '../core/events';
import type { MediaSurface, MediaSurfaceEvent, MediaSurfaceEventMap } from '../core/surface';

// ─── Adapter state ────────────────────────────────────────────────────────────

export type IframePlaybackState = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error';

// ─── Adapter event map ────────────────────────────────────────────────────────

export type IframeMediaAdapterEvents = {
  ready: () => void;
  state: (s: IframePlaybackState) => void;
  timeupdate?: (currentTime: number) => void;
  durationchange?: (duration: number) => void;
  ratechange?: (rate: number) => void;
  volumechange?: (volume01: number, muted: boolean) => void;
  ended?: () => void;
  error?: (error: unknown) => void;
};

// ─── Adapter contract ─────────────────────────────────────────────────────────

export type IframeMediaAdapter = {
  // Lifecycle
  mount(container: HTMLElement): void | Promise<void>;
  destroy(): void;

  // Playback
  play(): Promise<void> | void;
  pause(): Promise<void> | void;
  seekTo(seconds: number): Promise<void> | void;

  // Volume
  setVolume(volume01: number): void;
  getVolume?(): number; // 0..1
  mute(): void;
  unmute(): void;
  isMuted?(): boolean;

  // Rate
  setPlaybackRate(rate: number): void;
  getPlaybackRate?(): number;
  /** The speeds the video can play at, slowest first. */
  getAvailablePlaybackRates?(): number[];

  // Time
  getCurrentTime(): number;
  getDuration(): number;

  // Optional
  getBuffered?(): TimeRanges | null;
  getElement?(): HTMLElement | null;
  setSize?(w: number, h: number): void;

  // Events
  on<E extends keyof IframeMediaAdapterEvents>(evt: E, cb: NonNullable<IframeMediaAdapterEvents[E]>): void;
  off<E extends keyof IframeMediaAdapterEvents>(evt: E, cb: NonNullable<IframeMediaAdapterEvents[E]>): void;
};

// ─── Surface options ──────────────────────────────────────────────────────────

export type IframeSurfaceOptions = {
  /** Polling interval (ms) for providers that don't emit timeupdate. Default: 250 */
  pollIntervalMs?: number;
  /** Whether to start over at the end, asked each time it is reached. As with native media, no `ended` follows then. */
  loop?: () => boolean;
};

// ─── IframeMediaSurface ───────────────────────────────────────────────────────

/**
 * A normalized MediaSurface backed by an IframeMediaAdapter.
 *
 * Usage inside an engine's attach():
 *   const surface = new IframeMediaSurface(adapter, { pollIntervalMs: 250 });
 *   ctx.setSurface(surface);
 *   this.bindSurfaceEvents(surface, ctx.events);  // wires internal bus → EventBus
 *   this.bindCommands(ctx);
 *   surface.mount(ctx.container);
 */
export class IframeMediaSurface implements MediaSurface {
  public readonly kind = 'iframe' as const;
  public element: HTMLElement | null = null;
  public currentSrc?: string;

  private readonly internalBus = new EventBus();
  private readonly adapter: IframeMediaAdapter;
  private readonly pollIntervalMs: number;
  private readonly loop: () => boolean;
  private pollTimer: number | null = null;
  private rateTimer: number | undefined;

  // Normalized state — updated by adapter events and polling
  private _paused = true;
  private _ended = false;
  private _playIntentAfterEnd = false;
  /** Sought back from the end: the provider plays then, native media stays paused. Until play(), or it has paused. */
  private heldAfterEnd: false | 'seeking' | 'pausing' = false;
  /** The last thing reported was a pause. What the provider reports of a seek from here on is no `waiting` or `pause`. */
  private pauseReported = false;
  /** play() was called, and the provider has yet to say that it plays. */
  private playPending = false;
  private _duration = NaN;
  private _currentTime = 0;
  private _volume = 1;
  private _muted = false;
  private _playbackRate = 1;

  // Set before the adapter was ready, when it may drop them. Applied once it can take them.
  private ready = false;
  /** The provider has played. Until then the video is only cued, and some providers start it when it is sought. */
  private started = false;
  private pending: { time?: number; volume?: number; muted?: boolean; rate?: number } = {};

  constructor(adapter: IframeMediaAdapter, options: IframeSurfaceOptions = {}) {
    this.adapter = adapter;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.loop = options.loop ?? (() => false);

    this.onAdapterReady = this.onAdapterReady.bind(this);
    this.onAdapterState = this.onAdapterState.bind(this);
    this.onAdapterError = this.onAdapterError.bind(this);

    this.adapter.on('ready', this.onAdapterReady);
    this.adapter.on('state', this.onAdapterState);
    this.adapter.on('error', this.onAdapterError);

    // Wire optional push events
    this.adapter.on('timeupdate', (t: number) => this.applyTime(t));
    this.adapter.on('durationchange', (d: number) => this.applyDuration(d));
    this.adapter.on('ratechange', (r: number) => this.applyRate(r));
    this.adapter.on('volumechange', (v: number, m: boolean) => this.applyVolume(v, m));
    this.adapter.on('ended', () => this.applyEnded());
  }

  // ─── MediaSurface properties (getter + setter adjacent) ──────────────────

  get currentTime(): number {
    return this._currentTime;
  }
  set currentTime(value: number) {
    const time = this.withinDuration(value);
    this._currentTime = time;
    this.pending.time = this.started ? undefined : time;
    // Back in the content: what the provider plays from here on is not the replay it does by itself after the end.
    if (this._ended && !(time >= this._duration)) {
      this._ended = false;
      if (!this._playIntentAfterEnd) this.heldAfterEnd = 'seeking';
    }
    this.internalBus.emit('seeking');
    // Native media sends both. The first tells where it went, which may not be where it was asked to go.
    const done = () => {
      this.internalBus.emit('timeupdate');
      this.internalBus.emit('seeked');
    };
    // A refused seek is over too.
    void this.attempt(() => {
      if (this.started || !this.ready) return this.adapter.seekTo(time);
    }).then(done, done);
    if (this.heldAfterEnd) this.pause();
  }

  get duration(): number {
    return this._duration;
  }
  set duration(_value: number) {
    // Provider-controlled; setter is required by the MediaSurface interface but is a no-op.
    void _value;
  }

  get volume(): number {
    return this._volume;
  }
  set volume(value: number) {
    const clamped = Math.min(1, Math.max(0, value));
    if (!this.ready) this.pending.volume = clamped;
    this.adapter.setVolume(clamped);
    this.applyVolume(clamped, this._muted);
  }

  get muted(): boolean {
    return this._muted;
  }
  set muted(value: boolean) {
    if (!this.ready) this.pending.muted = value;
    this.sendMuted(value);
    this.applyVolume(this._volume, value);
  }

  get playbackRate(): number {
    return this._playbackRate;
  }
  set playbackRate(value: number) {
    if (!this.ready) this.pending.rate = value;
    this.adapter.setPlaybackRate(value);
    this.applyRate(value);
    this.readRateBack();
  }

  get playbackRates(): readonly number[] | undefined {
    return this.adapter.getAvailablePlaybackRates?.();
  }

  get buffered(): TimeRanges | null {
    return this.adapter.getBuffered?.() ?? null;
  }

  /** As with native media, what was asked last counts while the video loads. */
  get paused(): boolean {
    return this._paused && !this.playPending;
  }

  get ended(): boolean {
    return this._ended;
  }

  // ─── MediaSurface methods ─────────────────────────────────────────────────

  load(_source?: { src: string; type?: string }): void {
    // No-op: iframe surfaces are initialized with a fixed source at construction time.
  }

  play(): Promise<void> {
    this._playIntentAfterEnd = this._ended;
    this.heldAfterEnd = false;
    this.pauseReported = false;
    this.playPending = this._paused;
    return Promise.resolve(this.adapter.play()).then(() => undefined);
  }

  pause(): void {
    this.playPending = false;
    this.attempt(() => this.adapter.pause()).catch(() => undefined);
  }

  /**
   * Subscribe to surface events — satisfies MediaSurface.on() and is used by
   * bridgeSurfaceEvents / BaseMediaEngine.bindSurfaceEvents to forward events
   * onto the shared EventBus.
   */
  on<E extends MediaSurfaceEvent>(
    event: E,
    handler: (payload: MediaSurfaceEventMap[E]) => void,
    _options?: boolean | AddEventListenerOptions
  ): () => void {
    return this.internalBus.on(event as PlayerEvent, handler as Listener);
  }

  // ─── Extra lifecycle (beyond MediaSurface contract) ───────────────────────

  /** Mount the adapter iframe into a DOM container. Resolves once the adapter is ready. */
  async mount(container: HTMLElement): Promise<void> {
    await this.adapter.mount(container);
    // Polling starts in onAdapterReady() after the player signals it is initialized.
  }

  destroy(): void {
    this.stopPolling();
    clearTimeout(this.rateTimer);
    this.adapter.off('ready', this.onAdapterReady);
    this.adapter.off('state', this.onAdapterState);
    this.adapter.off('error', this.onAdapterError);
    this.adapter.destroy();
    this.internalBus.clear();
  }

  // ─── Adapter → internal bus ───────────────────────────────────────────────

  private onAdapterReady(): void {
    this.applyDuration(this.safeNum(this.adapter.getDuration()));
    this.applyTime(this.safeNum(this.adapter.getCurrentTime()));

    // A value sent now is not read back: providers answer with the old one until their iframe has caught up.
    this.ready = true;
    const { volume, muted, rate } = this.pending;
    if (volume !== undefined) this.adapter.setVolume(volume);
    else if (this.adapter.getVolume) this.applyVolume(this.safeNum(this.adapter.getVolume()), this._muted);
    if (muted !== undefined) this.sendMuted(muted);
    else if (this.adapter.isMuted) this.applyVolume(this._volume, !!this.adapter.isMuted());
    if (rate !== undefined) this.adapter.setPlaybackRate(rate);
    else if (this.adapter.getPlaybackRate) this.applyRate(this.safeNum(this.adapter.getPlaybackRate()));
    // The position waits for playback: providers such as YouTube start playing when a cued video is sought.
    this.pending = { time: this.pending.time };

    if (this.adapter.getElement) {
      this.element = this.adapter.getElement();
    }

    this.startPolling();
    this.internalBus.emit('loadedmetadata');
  }

  private onAdapterState(s: IframePlaybackState): void {
    switch (s) {
      case 'loading':
      case 'buffering':
        // Don't surface a loading state after the video has ended — the adapter
        // (e.g. YouTube) buffers as it auto-restarts, which would flicker the
        // loader on top of the ended/restart UI.  Only emit 'waiting' once the
        // user has expressed a new play intent.
        if (this.heldAfterEnd || this.pauseReported) break;
        if (!this._ended || this._playIntentAfterEnd) this.internalBus.emit('waiting');
        break;

      case 'playing': {
        // Some iframe providers fires a spurious PLAYING state immediately after ENDED.
        // Suppress it unless the user explicitly called play() after the video ended.
        if (this._ended && !this._playIntentAfterEnd) break;
        if (this.heldAfterEnd) {
          this.heldAfterEnd = 'pausing';
          this.pause();
          break;
        }
        // It also plays on after buffering, which is no `play`.
        const wasPaused = this._paused;
        this._paused = false;
        this.started = true;
        this.playPending = false;
        this._ended = false;
        this._playIntentAfterEnd = false;
        this.pauseReported = false;
        this.applyPendingTime();
        this.startPolling();
        if (wasPaused) this.internalBus.emit('play');
        this.internalBus.emit('playing');
        break;
      }

      case 'paused':
        // The answer to the pause() sent at the end, below. The viewer paused nothing.
        if (this._ended && !this._playIntentAfterEnd) break;
        if (this.heldAfterEnd) {
          if (this.heldAfterEnd === 'pausing') {
            this.heldAfterEnd = false;
            this.pauseReported = true;
          }
          break;
        }
        // It buffered for a seek, and is paused as before.
        if (this.pauseReported) break;
        this.pauseReported = true;
        this._paused = true;
        this.playPending = false;
        this.stopPolling();
        this.internalBus.emit('pause');
        break;

      case 'ended': {
        // Prevent iframe providers to fire 'ended' spuriously when seekTo() lands within the
        // last ~2 s of the video before playback has actually completed. Only accept 'ended' when
        // the tracked position is close enough to the known duration, or when duration is
        // not yet known (NaN) so we never silently swallow a real end event.
        const ENDED_TOLERANCE_S = 2;
        // The tracked position is as old as the last poll, which browsers delay in background tabs.
        const position = Math.max(this._currentTime, this.safeNum(this.adapter.getCurrentTime()) || 0);
        if (Number.isFinite(this._duration) && position < this._duration - ENDED_TOLERANCE_S) break;

        this._currentTime = position;
        this.applyEnded();
        // Explicitly pause the adapter so it doesn't auto-replay (e.g. YouTube
        // restarts from 0 after firing ENDED when seeking near the end).
        if (this._ended) this.pause();
        break;
      }

      case 'idle':
        // Ready and not starting: the browser refused it.
        if (this.ready) this.playPending = false;
        break;

      case 'error':
        // Error detail arrives via onAdapterError
        break;
    }
  }

  private onAdapterError(err: unknown): void {
    this.playPending = false;
    this.internalBus.emit('error', err as MediaError | null);
  }

  private sendMuted(muted: boolean): void {
    if (muted) this.adapter.mute();
    else this.adapter.unmute();
  }

  private applyPendingTime(): void {
    const { time } = this.pending;
    if (time === undefined) return;
    this.pending.time = undefined;
    // The duration may not have been known when it was set.
    this.attempt(() => this.adapter.seekTo(this.withinDuration(time))).catch(() => undefined);
  }

  /** Calls the adapter at once. It may refuse by throwing as well as by rejecting. */
  private attempt(call: () => Promise<void> | void): Promise<void> {
    try {
      return Promise.resolve(call());
    } catch (e) {
      return Promise.reject(e);
    }
  }

  /** As native media does. Providers may start over instead when sought past the end. */
  private withinDuration(time: number): number {
    return Math.max(0, time > this._duration ? this._duration : time);
  }

  private applyTime(t: number): void {
    if (!Number.isFinite(t) || this.pending.time !== undefined) return;
    this._currentTime = t;
    if (!this._paused && !this._ended) this.internalBus.emit('timeupdate');
  }

  private applyDuration(d: number): void {
    if (!Number.isFinite(d) || d <= 0) return;
    if (d === this._duration) return;
    this._duration = d;
    this.internalBus.emit('durationchange');
  }

  private applyRate(r: number): void {
    if (!Number.isFinite(r) || r <= 0) return;
    if (r === this._playbackRate) return;
    this._playbackRate = r;
    this.internalBus.emit('ratechange');
  }

  /** The provider may refuse a speed without a word, and polling, which would notice, stops while paused. */
  private readRateBack(): void {
    if (!this.ready || this.pollTimer != null || !this.adapter.getPlaybackRate) return;
    clearTimeout(this.rateTimer);
    // Not at once: providers answer with the old one until their iframe has caught up.
    this.rateTimer = window.setTimeout(() => {
      this.applyRate(this.safeNum(this.adapter.getPlaybackRate!()));
    }, this.pollIntervalMs);
  }

  private applyVolume(v: number, muted: boolean): void {
    if (!Number.isFinite(v)) return;
    const clamped = Math.min(1, Math.max(0, v));
    if (clamped === this._volume && !!muted === this._muted) return;
    this._volume = clamped;
    this._muted = !!muted;
    this.internalBus.emit('volumechange');
  }

  private applyEnded(): void {
    // Adapters may report the end both as a state and as an event.
    if (this._ended) return;
    if (this.loop()) {
      this.currentTime = 0;
      this.attempt(() => this.adapter.play()).catch(() => undefined);
      return;
    }
    this._ended = true;
    this._paused = true;
    this.playPending = false;
    this.stopPolling();
    this.internalBus.emit('ended');
  }

  // ─── Polling ──────────────────────────────────────────────────────────────

  private startPolling(): void {
    if (this.pollTimer != null) return;

    const tick = () => {
      // Listeners may pause or destroy the surface, which must end this tick and the polling.
      const timer = this.pollTimer;
      this.applyTime(this.safeNum(this.adapter.getCurrentTime()));
      if (this.pollTimer !== timer) return;
      this.applyDuration(this.safeNum(this.adapter.getDuration()));
      if (this.pollTimer !== timer) return;
      if (this.adapter.getVolume || this.adapter.isMuted) {
        const vol = this.adapter.getVolume ? this.safeNum(this.adapter.getVolume()) : this._volume;
        const mut = this.adapter.isMuted ? !!this.adapter.isMuted() : this._muted;
        this.applyVolume(vol, mut);
      }
      if (this.adapter.getPlaybackRate) this.applyRate(this.safeNum(this.adapter.getPlaybackRate()));
      if (this.pollTimer !== timer) return;
      this.pollTimer = window.setTimeout(tick, this.pollIntervalMs);
    };

    this.pollTimer = window.setTimeout(tick, this.pollIntervalMs);
  }

  private stopPolling(): void {
    if (this.pollTimer != null) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private safeNum(n: unknown): number {
    const v = Number(n);
    return Number.isFinite(v) ? v : NaN;
  }
}
