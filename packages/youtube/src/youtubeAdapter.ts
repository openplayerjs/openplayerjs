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
  videoId: string;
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
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
  getIframe(): HTMLIFrameElement;
  getVideoData?(): { isLive?: boolean };
  getOption?(module: string, option: string): unknown;
  setOption?(module: string, option: string, value: unknown): void;
};

type YTCaptionTrack = { kind?: string; languageCode?: string; vss_id?: string; displayName?: string };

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

let apiLoadPromise: Promise<void> | null = null;

function loadYouTubeAPI(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (apiLoadPromise) return apiLoadPromise;

  apiLoadPromise = new Promise<void>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    const stopWaiting = () => {
      window.clearTimeout(timer);
      document.removeEventListener('error', onScriptError, true);
    };
    const onApiReady = () => {
      stopWaiting();
      prev?.();
      resolve();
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

export class YouTubeIframeAdapter implements IframeMediaAdapter {
  private player: YTPlayer | null = null;
  private readonly videoId: string;
  private readonly noCookie: boolean;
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

  /** YT adds most methods to its player object only once it is ready; calling them earlier throws. */
  private get readyPlayer(): YTPlayer | null {
    return this._ready ? this.player : null;
  }

  constructor(options: { videoId: string; noCookie?: boolean }) {
    this.videoId = options.videoId;
    this.noCookie = options.noCookie ?? false;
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
        videoId: this.videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          controls: 0,
          disablekb: 1,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          cc_load_policy: 1,
        },
        events: {
          onReady: () => {
            window.clearTimeout(this.readyTimer);
            this._ready = true;
            this.failed = false;
            if (this._pendingPlay) {
              this._pendingPlay = false;
              this.player?.playVideo();
            }
            this.emit('ready');
            resolve();
          },
          onStateChange: (e) => {
            const state: IframePlaybackState = YT_STATE_MAP[e.data] ?? 'idle';
            if (state === 'ended') this.ended = true;
            else if (state === 'playing') this.ended = false;
            this.emit('state', state);
          },
          onError: (e) => {
            this.emit('error', e.data);
          },
          onPlaybackRateChange: (e) => {
            this.emit('ratechange', e.data);
          },
          // Mobile browsers do this when the video took too long to load after the tap. YouTube has
          // reported buffering by then and reports no other state, so the player would wait forever.
          onAutoplayBlocked: () => {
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
      this.player = new window.YT!.Player(div, opts);

      // Stretch the iframe YT created to fill the container absolutely so it overlays the hidden native
      // media element regardless of its size. Not left for onReady: one that fails to load would take the
      // clicks meant for the player, such as those that retry.
      this.iframeEl = this.player.getIframe();
      this.iframeEl.style.cssText =
        'position:absolute;top:0;left:0;width:100%;height:100%;border:0;pointer-events:none;';
      this.iframeEl.classList.add('op-youtube-iframe');
    });
  }

  private fail(err: unknown): void {
    this.failed = true;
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
    this.ended = false;
  }

  destroy(): void {
    this.destroyed = true;
    this.removePlayer();
    this._pendingPlay = false;

    for (const key of Object.keys(this.handlers) as (keyof IframeMediaAdapterEvents)[]) {
      (this.handlers[key] as Set<unknown> | undefined)?.clear();
    }
  }

  getElement(): HTMLElement | null {
    return this.iframeEl;
  }

  // ─── Playback ───────────────────────────────────────────────────────────

  play(): void {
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
    // YouTube only pauses when told to play at the end. Native media starts over.
    if (this.ended) this.seekTo(0);
    this.player?.playVideo();
  }

  pause(): void {
    this._pendingPlay = false;
    this.readyPlayer?.pauseVideo();
  }

  seekTo(seconds: number): void {
    this.ended = false;
    this.readyPlayer?.seekTo(seconds, true);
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

  // ─── Time ────────────────────────────────────────────────────────────────

  getCurrentTime(): number {
    return this.readyPlayer?.getCurrentTime() ?? 0;
  }

  getDuration(): number {
    return this.readyPlayer?.getDuration() ?? NaN;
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

  /** Returns available YouTube caption tracks (best-effort; undocumented API). */
  getAvailableCaptionTracks(): { id: string; label: string; language: string }[] {
    try {
      let tracklist = (this.player?.getOption?.('captions', 'tracklist') ?? []) as YTCaptionTrack[];
      if (!tracklist.length) {
        // YouTube turns auto-generated captions on without listing them. Kept, as it may forget them once off.
        const track = this.player?.getOption?.('captions', 'track') as YTCaptionTrack | undefined;
        if (track?.kind === 'asr') this.autoCaptions = track;
        if (this.autoCaptions) tracklist = [this.autoCaptions];
      }
      return tracklist.map((t) => ({
        id: String(t.languageCode ?? t.vss_id ?? ''),
        label: String(t.displayName ?? t.languageCode ?? ''),
        language: String(t.languageCode ?? ''),
      }));
    } catch {
      return [];
    }
  }

  /** Returns the active caption track language code, or null if captions are off. */
  getActiveCaptionTrack(): string | null {
    try {
      const track = this.player?.getOption?.('captions', 'track') as { languageCode?: string } | undefined;
      const code = track?.languageCode;
      return code && String(code).length > 0 ? String(code) : null;
    } catch {
      return null;
    }
  }

  /** Sets the active caption track by language code, or disables captions when null. */
  setCaptionTrack(languageCode: string | null): void {
    try {
      this.player?.setOption?.('captions', 'track', languageCode ? { languageCode } : {});
    } catch {
      // ignore — undocumented API, may not be available
    }
  }
}
