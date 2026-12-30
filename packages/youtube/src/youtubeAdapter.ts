import type { IframeMediaAdapter, IframeMediaAdapterEvents, IframePlaybackState } from '@openplayerjs/core';

declare global {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface Window {
    YT?: {
      Player: new (el: HTMLElement, opts: YTPlayerOptions) => YTPlayer;
      PlayerState: { ENDED: 0; PLAYING: 1; PAUSED: 2; BUFFERING: 3; CUED: 5 };
      /** While set, `iframe_api` does not request its second script. */
      loading?: number;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

type YTPlayerOptions = {
  /** Left out for a playlist that starts with its own first video: YT throws on `undefined` too. */
  videoId?: string;
  width?: number | string;
  height?: number | string;
  /**
   * Override the player host. Pass `'https://www.youtube-nocookie.com'` to
   * embed without setting cookies on the viewer's browser.
   */
  host?: string;
  playerVars?: Record<string, string | number>;
  events?: {
    onReady?: (e: { target: YTPlayer }) => void;
    onStateChange?: (e: { data: number }) => void;
    onError?: (e: { data: number }) => void;
    onPlaybackRateChange?: (e: { data: number }) => void;
    onAutoplayBlocked?: () => void;
  };
};

type YTPlayer = {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(volume: number): void;
  getVolume(): number;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setPlaybackRate(rate: number): void;
  getPlaybackRate(): number;
  getAvailablePlaybackRates?(): number[];
  getVideoLoadedFraction?(): number;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
  getIframe(): HTMLIFrameElement;
  getVideoData?(): { isLive?: boolean };
  playVideoAt(index: number): void;
  nextVideo(): void;
  previousVideo(): void;
  setShuffle?(shuffle: boolean): void;
  /** `null` without a playlist. */
  getPlaylist?(): string[] | null;
  getPlaylistIndex?(): number;
  getOption?(module: string, option: string): unknown;
  setOption?(module: string, option: string, value: unknown): void;
};

type YTCaptionTrack = { kind?: string; languageCode?: string; vss_id?: string; displayName?: string };

const isSameTrack = (a: YTCaptionTrack, b: YTCaptionTrack): boolean =>
  a.vss_id && b.vss_id
    ? a.vss_id === b.vss_id
    : a.languageCode === b.languageCode && a.displayName === b.displayName && (a.kind ?? '') === (b.kind ?? '');

// ─── YT player-state → adapter state ─────────────────────────────────────────

const YT_STATE_MAP: Record<number, IframePlaybackState> = {
  '-1': 'idle', // unstarted
  0: 'ended',
  1: 'playing',
  2: 'paused',
  3: 'buffering',
  5: 'idle', // video cued
};

// ─── API loader (shared singleton) ───────────────────────────────────────────

const API_SCRIPT = 'script[src*="youtube.com/iframe_api"]';
/** The API comes in two parts: `iframe_api` only inserts the script that defines `YT.Player`. */
const API_SCRIPTS = `${API_SCRIPT}, script#www-widgetapi-script`;

/**
 * Limit for the API, and then for the video's iframe. For what fires no `error`: a stalled request, a blocked
 * iframe, or a script of the page that failed before the player existed.
 */
const LOAD_TIMEOUT_MS = 15_000;
const API_POLL_INTERVAL_MS = 250;

let apiLoadPromise: Promise<void> | null = null;

function loadYouTubeAPI(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (apiLoadPromise) return apiLoadPromise;

  apiLoadPromise = new Promise<void>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    const stopWaiting = () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      document.removeEventListener('error', onScriptError, true);
    };
    const onApiReady = () => {
      stopWaiting();
      resolve();
      // Last: it belongs to the page and may throw.
      prev?.();
    };
    const fail = () => {
      stopWaiting();
      // Leave nothing behind, so that the next mount() requests both scripts again. A script that is only
      // late still runs without its tag, and the next mount() then finds the API loaded.
      document.querySelectorAll(API_SCRIPTS).forEach((script) => script.remove());
      if (window.YT) window.YT.loading = 0;
      apiLoadPromise = null;
      if (window.onYouTubeIframeAPIReady === onApiReady) window.onYouTubeIframeAPIReady = prev;
      reject(new Error('YouTubeIframeAdapter: the YouTube IFrame API could not be loaded'));
    };
    // `error` does not bubble. Captured here, it also covers the second script, which the first one inserts.
    const onScriptError = (e: Event) => {
      if (e.target instanceof HTMLScriptElement && e.target.matches(API_SCRIPTS)) fail();
    };
    const timer = window.setTimeout(fail, LOAD_TIMEOUT_MS);
    // The page may replace the callback with its own, in which case ours is never called.
    const poll = window.setInterval(() => {
      if (!window.YT?.Player) return;
      stopWaiting();
      resolve();
    }, API_POLL_INTERVAL_MS);
    window.onYouTubeIframeAPIReady = onApiReady;
    document.addEventListener('error', onScriptError, true);

    if (!document.querySelector(API_SCRIPT)) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(script);
    }
  });

  return apiLoadPromise;
}

// ─── Simple typed event emitter ───────────────────────────────────────────────

type HandlerSets = {
  [K in keyof IframeMediaAdapterEvents]?: Set<NonNullable<IframeMediaAdapterEvents[K]>>;
};

// ─── YouTubeIframeAdapter ─────────────────────────────────────────────────────

/** A playlist of YouTube by its ID, or the IDs of its videos, the first one included. */
export type YouTubePlaylist = { list: string; listType?: string } | { playlist: string };

export class YouTubeIframeAdapter implements IframeMediaAdapter {
  private player: YTPlayer | null = null;
  private readonly videoId?: string;
  private readonly playlist?: YouTubePlaylist;
  private readonly loop: () => boolean;
  private readonly noCookie: boolean;
  private readonly start?: number;
  private readonly language?: string;
  private readonly captionsLanguage?: string;
  private readonly end?: number;
  private readonly handlers: HandlerSets = {};
  private iframeEl: HTMLIFrameElement | null = null;
  private mountEl: HTMLElement | null = null;
  private _ready = false;
  private _pendingPlay = false;
  private destroyed = false;
  /** Loading failed. The next play() starts over. */
  private failed = false;
  private container: HTMLElement | null = null;
  private autoCaptions: YTCaptionTrack | null = null;
  private readyTimer: number | undefined;
  private ended = false;
  /** Where in the playlist it plays, and where the next play() goes instead. */
  private index = 0;
  private item: string | undefined;
  private nextIndex: number | undefined;
  /** The same, for the one after (1) or before (-1) it in an order YouTube has yet to tell. */
  private nextStep: 1 | -1 | undefined;
  private shuffled: boolean;
  /** Shuffled, or put back in order, since YouTube last told the order. It only does so when its state changes. */
  private orderChanged = false;
  /** Sent back from the end. YouTube says it paused before it plays again, which nobody asked for. */
  private restarting = false;
  /** YouTube's last word was that it plays. */
  private playing = false;
  /** A play() that waits for YouTube to say what became of it. */
  private awaitedPlay: { promise: Promise<void>; resolve(): void; reject(e: unknown): void } | null = null;

  /** YT adds most methods to its player object only once it is ready; calling them earlier throws. */
  private get readyPlayer(): YTPlayer | null {
    return this._ready ? this.player : null;
  }

  constructor(options: {
    /** Optional with a `playlist`. */
    videoId?: string;
    playlist?: YouTubePlaylist;
    /** Whether a playlist starts over after its last video. Asked each time it ends. */
    loop?: () => boolean;
    /** Plays a playlist in random order. */
    shuffle?: boolean;
    noCookie?: boolean;
    start?: number;
    end?: number;
    language?: string;
    captionsLanguage?: string;
  }) {
    this.videoId = options.videoId;
    this.playlist = options.playlist;
    this.loop = options.loop ?? (() => false);
    this.shuffled = options.shuffle ?? false;
    this.noCookie = options.noCookie ?? false;
    this.start = options.start;
    this.end = options.end;
    this.language = options.language;
    this.captionsLanguage = options.captionsLanguage;
  }

  // ─── Event emitter ──────────────────────────────────────────────────────

  on<E extends keyof IframeMediaAdapterEvents>(evt: E, cb: NonNullable<IframeMediaAdapterEvents[E]>): void {
    if (!this.handlers[evt]) {
      this.handlers[evt] = new Set() as HandlerSets[E];
    }
    (this.handlers[evt] as Set<NonNullable<IframeMediaAdapterEvents[E]>>).add(cb);
  }

  off<E extends keyof IframeMediaAdapterEvents>(evt: E, cb: NonNullable<IframeMediaAdapterEvents[E]>): void {
    (this.handlers[evt] as Set<NonNullable<IframeMediaAdapterEvents[E]>> | undefined)?.delete(cb);
  }

  private emit<E extends keyof IframeMediaAdapterEvents>(
    evt: E,
    ...args: Parameters<NonNullable<IframeMediaAdapterEvents[E]>>
  ): void {
    (this.handlers[evt] as Set<(...a: unknown[]) => void> | undefined)?.forEach((cb) => cb(...args));
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────

  mount(container: HTMLElement): Promise<void> {
    this.container = container;
    return this.load(container);
  }

  private async load(container: HTMLElement): Promise<void> {
    try {
      await loadYouTubeAPI();
    } catch (err) {
      this.fail(err);
      return;
    }
    // The source may have changed while the API was loading.
    if (this.destroyed) return;

    // Ensure the container can act as a positioning context for the iframe.
    if (getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }

    // YT.Player replaces the given element with the iframe.
    const div = document.createElement('div');
    container.appendChild(div);
    this.mountEl = div;

    return new Promise<void>((resolve) => {
      const opts: YTPlayerOptions = {
        ...(this.videoId && { videoId: this.videoId }),
        width: '100%',
        height: '100%',
        playerVars: {
          controls: 0,
          disablekb: 1,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          cc_load_policy: 1,
          // YouTube asks for it whenever its API is used, to know which page may control the player.
          ...(/^https?:$/.test(location.protocol) && { origin: location.origin }),
          ...this.playlist,
          ...(this.start && { start: this.start }),
          ...(this.end && { end: this.end }),
          ...(this.language && { hl: this.language }),
          ...(this.captionsLanguage && { cc_lang_pref: this.captionsLanguage }),
        },
        events: {
          onReady: () => {
            window.clearTimeout(this.readyTimer);
            this._ready = true;
            this.failed = false;
            this.item = this.getPlaylist()[0];
            if (this.shuffled) this.setShuffle(true);
            if (this._pendingPlay) {
              this._pendingPlay = false;
              this.requestPlay();
            }
            this.emit('ready');
            resolve();
          },
          onStateChange: (e) => {
            const state: IframePlaybackState = YT_STATE_MAP[e.data] ?? 'idle';
            this.orderChanged = false;
            if (state === 'ended' && this.playlist && this.loop()) {
              this.goTo(0);
              return;
            }
            if (state === 'ended') this.ended = true;
            else if (state === 'playing') this.ended = false;
            if (state === 'paused' && this.restarting) return;
            if (state === 'playing') this.restarting = false;
            const isNewItem = state === 'playing' && this.noteItem();
            this.playing = state === 'playing';
            if (state === 'playing' || state === 'paused' || state === 'ended') this.settlePlay();
            if (state === 'ended' && this.isAtEndOfLink()) {
              // Not as a state, which counts only close to the end of the whole video.
              this.player?.pauseVideo();
              this.emit('ended');
            } else this.emit('state', state);
            // After it: the surface tells nobody of the time while paused.
            if (isNewItem) this.emit('timeupdate', this.getCurrentTime());
          },
          onError: (e) => {
            this.settlePlay();
            this.emit('error', e.data);
          },
          onPlaybackRateChange: (e) => {
            this.emit('ratechange', e.data);
          },
          // Mobile browsers do this when the video took too long to load after the tap. YouTube has
          // reported buffering by then and reports no other state, so the player would wait forever.
          onAutoplayBlocked: () => {
            this.settlePlay(new DOMException('YouTube: the browser blocked playback', 'NotAllowedError'));
            this.emit('state', 'paused');
          },
        },
      };

      if (this.noCookie) {
        opts.host = 'https://www.youtube-nocookie.com';
      }

      // The player is kept: one that is only late still becomes ready, unless the error moved on to another source.
      this.readyTimer = window.setTimeout(() => {
        this.fail(new Error('YouTubeIframeAdapter: the YouTube player could not be loaded'));
      }, LOAD_TIMEOUT_MS);
      try {
        this.player = new window.YT!.Player(div, opts);
        this.iframeEl = this.player.getIframe();
      } catch (err) {
        // YT throws on IDs it considers invalid.
        this.removePlayer();
        this.fail(err);
        resolve();
        return;
      }

      // Stretch the iframe YT created to fill the container absolutely so it overlays the hidden native
      // media element regardless of its size. Not left for onReady: one that fails to load would take the
      // clicks meant for the player, such as those that retry.
      this.iframeEl.style.cssText =
        'position:absolute;top:0;left:0;width:100%;height:100%;border:0;pointer-events:none;';
      this.iframeEl.classList.add('op-youtube-iframe');
    });
  }

  private fail(err: unknown): void {
    this.failed = true;
    this.settlePlay();
    this.emit('error', err);
  }

  private removePlayer(): void {
    window.clearTimeout(this.readyTimer);
    try {
      this.player?.destroy();
    } catch {
      // ignore
    }
    // YT puts the element it replaced back in the container.
    this.mountEl?.remove();
    this.mountEl = null;
    this.player = null;
    this.iframeEl = null;
    this._ready = false;
    this.index = 0;
    this.item = undefined;
    this.orderChanged = false;
    this.ended = false;
    this.restarting = false;
    this.playing = false;
  }

  destroy(): void {
    this.destroyed = true;
    this.removePlayer();
    this._pendingPlay = false;
    this.settlePlay();

    for (const key of Object.keys(this.handlers) as (keyof IframeMediaAdapterEvents)[]) {
      (this.handlers[key] as Set<unknown> | undefined)?.clear();
    }
  }

  getElement(): HTMLElement | null {
    return this.iframeEl;
  }

  // ─── Playback ───────────────────────────────────────────────────────────

  /** Resolves once the video plays, or something else came in between, and rejects when the browser blocks it. */
  play(): Promise<void> {
    if (!this.playing) this.awaitedPlay ??= this.createAwaitedPlay();
    const playing = this.awaitedPlay?.promise ?? Promise.resolve();
    this.requestPlay();
    return playing;
  }

  private createAwaitedPlay(): NonNullable<YouTubeIframeAdapter['awaitedPlay']> {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Nobody may be waiting for it.
    promise.catch(() => undefined);
    return { promise, resolve, reject };
  }

  private settlePlay(blocked?: DOMException): void {
    const pending = this.awaitedPlay;
    this.awaitedPlay = null;
    if (blocked) pending?.reject(blocked);
    else pending?.resolve();
  }

  /** YouTube may stop a little before the time the link gives. */
  private isAtEndOfLink(): boolean {
    if (!this.end || this.getCurrentTime() < this.end - 1) return false;
    // In a playlist it is that of the linked video, wherever its place in the order is.
    return !this.playlist || (this.videoId && this.item ? this.item === this.videoId : this.index === 0);
  }

  private requestPlay(): void {
    if (!this._ready) {
      this._pendingPlay = true;
      if (this.failed && this.container) {
        this.failed = false;
        this.removePlayer();
        this.emit('state', 'loading');
        void this.load(this.container);
      }
      return;
    }
    if (this.nextIndex !== undefined || this.nextStep || (this.ended && this.playlist)) {
      this.goTo(this.nextIndex ?? 0);
      return;
    }
    // YouTube only pauses when told to play at the end. Native media starts over.
    if (this.ended) this.seekTo(0);
    this.player?.playVideo();
  }

  pause(): void {
    this._pendingPlay = false;
    this.restarting = false;
    this.settlePlay();
    this.readyPlayer?.pauseVideo();
  }

  seekTo(seconds: number): void {
    // The beginning, for a playlist that has ended, is that of its first video. The next play() goes there.
    if (this.ended && this.playlist && seconds === 0) {
      this.nextIndex = 0;
      this.ended = false;
      return;
    }
    this.restarting ||= this.ended;
    this.ended = false;
    this.readyPlayer?.seekTo(seconds, true);
  }

  // ─── Playlist ───────────────────────────────────────────────────────────

  /** The IDs of the videos of the playlist. Empty until it is ready, and without a playlist. */
  getPlaylist(): string[] {
    return this.readyPlayer?.getPlaylist?.() ?? [];
  }

  /** Where in the playlist it plays, from 0. */
  getPlaylistIndex(): number {
    return this.nextIndex ?? Math.max(0, this.readyPlayer?.getPlaylistIndex?.() ?? 0);
  }

  /** The next play() goes there. YouTube starts what it is sent to, which may have to wait for an ad. */
  selectPlaylistItem(index: number): void {
    this.nextStep = undefined;
    this.nextIndex = index;
  }

  /** Same, for the next or the previous one when `isOrderKnown()` is false. */
  selectPlaylistStep(step: 1 | -1): void {
    this.nextStep = step;
  }

  isOrderKnown(): boolean {
    return !this.orderChanged;
  }

  /** The video that plays goes on. `getPlaylist()` has the new order once YouTube tells it, at its next change of state. */
  setShuffle(shuffle: boolean): void {
    this.shuffled = shuffle;
    if (!this.playlist || !this.readyPlayer?.setShuffle) return;
    this.readyPlayer.setShuffle(shuffle);
    this.orderChanged = true;
  }

  private goTo(index: number): void {
    const step = this.nextStep;
    this.nextStep = undefined;
    this.nextIndex = undefined;
    // YouTube says that it paused, as it does on the way back from the end.
    this.restarting = true;
    this.ended = false;
    if (step) this.player?.[step > 0 ? 'nextVideo' : 'previousVideo']();
    else this.player?.playVideoAt(index);
  }

  /** YouTube goes on by itself, without a word but the states of the next video. */
  private noteItem(): boolean {
    const index = this.playlist ? this.getPlaylistIndex() : 0;
    const item = this.getPlaylist()[index];
    // Shuffling moves the video that plays to another place.
    const isSame = item === this.item && (index === this.index || !!item);
    this.index = index;
    this.item = item;
    if (isSame) return false;
    this.emit('durationchange', this.getDuration());
    return true;
  }

  // ─── Volume ─────────────────────────────────────────────────────────────

  /** Accepts 0..1; YT API uses 0..100. */
  setVolume(volume01: number): void {
    this.readyPlayer?.setVolume(volume01 * 100);
  }

  /** Returns 0..1. */
  getVolume(): number {
    return (this.readyPlayer?.getVolume() ?? 100) / 100;
  }

  mute(): void {
    this.readyPlayer?.mute();
  }

  unmute(): void {
    this.readyPlayer?.unMute();
  }

  isMuted(): boolean {
    return this.readyPlayer?.isMuted() ?? false;
  }

  // ─── Rate ────────────────────────────────────────────────────────────────

  setPlaybackRate(rate: number): void {
    this.readyPlayer?.setPlaybackRate(rate);
  }

  getPlaybackRate(): number {
    return this.readyPlayer?.getPlaybackRate() ?? 1;
  }

  /** Empty until it is ready. */
  getAvailablePlaybackRates(): number[] {
    return this.readyPlayer?.getAvailablePlaybackRates?.() ?? [];
  }

  // ─── Time ────────────────────────────────────────────────────────────────

  getCurrentTime(): number {
    return this.readyPlayer?.getCurrentTime() ?? 0;
  }

  getDuration(): number {
    return this.readyPlayer?.getDuration() ?? NaN;
  }

  /** YouTube only tells how far, not from where: a single range from the beginning. */
  getBuffered(): TimeRanges | null {
    const end = (this.readyPlayer?.getVideoLoadedFraction?.() ?? 0) * this.getDuration();
    if (!(end > 0)) return null;
    return { length: 1, start: () => 0, end: () => end };
  }

  /** Known only once the video plays (best-effort; undocumented API). YouTube gives live streams a finite duration. */
  isLive(): boolean {
    try {
      return this.readyPlayer?.getVideoData?.().isLive === true;
    } catch {
      return false;
    }
  }

  // ─── Captions ────────────────────────────────────────────────────────────

  /**
   * YouTube's own track objects by id (best-effort; undocumented API). The id is the language, or the `vss_id` for
   * further tracks in the same one.
   */
  private listCaptionTracks(): Map<string, YTCaptionTrack> {
    const byId = new Map<string, YTCaptionTrack>();
    try {
      const listed = this.player?.getOption?.('captions', 'tracklist');
      const tracks = Array.isArray(listed) ? [...(listed as YTCaptionTrack[])] : [];
      // YouTube turns auto-generated captions on without listing them. Kept, as it may forget them once off.
      const active = this.player?.getOption?.('captions', 'track') as YTCaptionTrack | undefined;
      if (active?.kind === 'asr') this.autoCaptions = active;
      const auto = this.autoCaptions;
      if (auto && !tracks.some((t) => isSameTrack(t, auto))) tracks.push(auto);

      tracks.forEach((track, index) => {
        const language = String(track.languageCode ?? track.vss_id ?? '');
        const ids = [language, track.vss_id, `${language}#${index}`];
        byId.set(
          ids.find((id) => id !== undefined && !byId.has(id))!,
          track
        );
      });
    } catch {
      // ignore
    }
    return byId;
  }

  /** Returns available YouTube caption tracks. */
  getAvailableCaptionTracks(): { id: string; label: string; language: string }[] {
    return [...this.listCaptionTracks()].map(([id, t]) => ({
      id,
      label: String(t.displayName ?? t.languageCode ?? ''),
      language: String(t.languageCode ?? ''),
    }));
  }

  /** Returns the id of the active caption track, or null if captions are off. */
  getActiveCaptionTrack(): string | null {
    try {
      const track = this.player?.getOption?.('captions', 'track') as YTCaptionTrack | undefined;
      if (!track?.languageCode) return null;
      const listed = [...this.listCaptionTracks()].find(([, t]) => isSameTrack(t, track));
      return listed?.[0] ?? String(track.languageCode);
    } catch {
      return null;
    }
  }

  /** Sets the active caption track by id, or disables captions when null. */
  setCaptionTrack(id: string | null): void {
    try {
      // Sent whole: by language alone, YouTube takes the first track in it.
      const track = id ? (this.listCaptionTracks().get(id) ?? { languageCode: id }) : {};
      this.player?.setOption?.('captions', 'track', track);
    } catch {
      // ignore — undocumented API, may not be available
    }
  }
}
