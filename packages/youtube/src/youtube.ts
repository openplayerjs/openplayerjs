import type { MediaEngineContext, MediaSource } from '@openplayerjs/core';
import {
  BaseMediaEngine,
  type CaptionTrackProvider,
  IframeMediaSurface,
  setCaptionTrackProvider,
} from '@openplayerjs/core';
import { YouTubeIframeAdapter, type YouTubePlaylist } from './youtubeAdapter';

export type YouTubeEngineConfig = {
  /**
   * When `true`, the YouTube IFrame player is served from
   * `https://www.youtube-nocookie.com` instead of `https://www.youtube.com`,
   * which prevents YouTube from setting cookies on the viewer's browser until
   * they interact with the player.
   *
   * @default false
   */
  noCookie?: boolean;
  /**
   * Plays the playlist a link names (`list`, or the video IDs in `playlist`), one video after the other, and accepts
   * links to a playlist without a video. Otherwise only the video of the link plays.
   *
   * @default false
   */
  playlist?: boolean;
};

/** What `/embed/` URLs of playlists and channels have in place of an ID. Both are as long as one. */
const NOT_VIDEO_IDS = ['videoseries', 'live_stream'];

export class YouTubeMediaEngine extends BaseMediaEngine {
  public readonly name = 'youtube';
  public readonly version = '1.0.0';
  public readonly capabilities: string[] = ['media-engine'];
  public readonly priority = 100;

  private readonly noCookie: boolean;
  private readonly playlist: boolean;
  private shuffle = false;
  private ctx: MediaEngineContext | null = null;
  private ytSurface: IframeMediaSurface | null = null;
  private ytAdapter: YouTubeIframeAdapter | null = null;
  private ytCleanups: (() => void)[] = [];

  constructor(config: YouTubeEngineConfig = {}) {
    super();
    this.noCookie = config.noCookie ?? false;
    this.playlist = config.playlist ?? false;
  }

  canPlay(source: MediaSource): boolean {
    const url = source.src;
    if (!url) return false;
    // Explicit MIME type declared on a <source> element takes precedence.
    if (source.type === 'video/youtube') return true;
    if (this.looksLikeYouTubeId(url)) return true;
    // Channels, playlists, etc. are left to the next engine or source.
    return this.isYouTubeUrl(url) && (this.extractVideoId(url) !== null || this.extractList(url) !== undefined);
  }

  // ─── Playlist ─────────────────────────────────────────────────────────────

  /** The IDs of the videos of the playlist. Empty until YouTube has loaded it, and without the `playlist` option. */
  getPlaylist(): string[] {
    return this.ytAdapter?.getPlaylist() ?? [];
  }

  /** Where in the playlist it plays, from 0. */
  getPlaylistIndex(): number {
    return this.ytAdapter?.getPlaylistIndex() ?? 0;
  }

  /** Plays the video at that place of the playlist. Does nothing if there is none, or while an ad plays. */
  playVideoAt(index: number): void {
    if (!this.getPlaylist()[index]) return;
    this.playSelected((adapter) => adapter.selectPlaylistItem(index));
  }

  private playSelected(select: (adapter: YouTubeIframeAdapter) => void): void {
    if (!this.ctx || !this.ytAdapter || !this.canHandlePlayback(this.ctx)) return;
    select(this.ytAdapter);
    // Through the player, so that an ad before the content still comes first. Its outcome shows in the player's events.
    this.ctx.core.play().catch(() => undefined);
  }

  /**
   * Plays playlists in random order, or in their own again. It can be set at any time, and counts for later playlists
   * too. The video that plays goes on, and `getPlaylist()` has the new order from the next video, pause or play on.
   */
  setShuffle(shuffle: boolean): void {
    this.shuffle = shuffle;
    this.ytAdapter?.setShuffle(shuffle);
  }

  /** After the last video, the first one follows only if the `loop` attribute is set. */
  nextVideo(): void {
    this.step(1);
  }

  previousVideo(): void {
    this.step(-1);
  }

  private step(by: 1 | -1): void {
    if (this.ytAdapter?.isOrderKnown() === false) this.playSelected((adapter) => adapter.selectPlaylistStep(by));
    else this.playVideoAt(this.wrap(this.getPlaylistIndex() + by));
  }

  private wrap(index: number): number {
    const { length } = this.getPlaylist();
    return this.ctx?.media.loop && length ? (index + length) % length : index;
  }

  async attach(ctx: MediaEngineContext): Promise<void> {
    const urlOrId = ctx.activeSource?.src ?? '';
    if (!urlOrId) return this.fail(ctx, 'YouTubeMediaEngine: missing source URL');

    const videoId = this.extractVideoId(urlOrId, ctx.activeSource?.type);
    const playlist = this.extractPlaylist(urlOrId);
    if (!videoId && !this.extractList(urlOrId))
      return this.fail(ctx, 'YouTubeMediaEngine: cannot parse videoId from source');

    const adapter = new YouTubeIframeAdapter({
      videoId: videoId ?? undefined,
      playlist,
      loop: () => ctx.media.loop,
      shuffle: this.shuffle,
      noCookie: this.noCookie,
      ...this.extractRange(urlOrId),
      ...this.extractLanguages(urlOrId),
    });
    // Before the surface subscribes, so that `core.isLive` is right when `playing` is emitted.
    adapter.on('state', (state) => {
      if (state === 'playing') ctx.core.isLive = adapter.isLive();
    });
    const surface = new IframeMediaSurface(adapter, { pollIntervalMs: 250, loop: () => ctx.media.loop });

    ctx.setSurface(surface);
    this.bindSurfaceEvents(surface, ctx.events);
    this.bindCommands(ctx);

    const { display } = ctx.media.style;
    const { aspectRatio, position } = ctx.container.style;
    this.ytCleanups.push(() => {
      ctx.media.style.display = display;
      Object.assign(ctx.container.style, { aspectRatio, position });
    });

    // Use display:none to remove the native element from layout; give the container an
    // explicit aspect ratio so its height is determined by CSS inheritance, not the video.
    // Its current ratio is kept only if hiding the video leaves its height as it was; a container
    // sized by its content would otherwise shrink to whatever else it holds.
    const heightWithVideo = ctx.container.offsetHeight;
    ctx.media.style.display = 'none';
    const containerWidth = ctx.container.offsetWidth;
    const containerHeight = ctx.container.offsetHeight;
    ctx.container.style.aspectRatio =
      containerWidth > 0 && containerHeight > 0 && containerHeight === heightWithVideo
        ? `${containerWidth} / ${containerHeight}`
        : '16 / 9';

    // Caption preference helpers — persisted under a YouTube-specific key so the
    // player package stays agnostic about storage.
    const CAPTION_PREFERENCE_KEY = 'op:yt:caption:track';
    const readCaptionPreference = (): string | null | undefined => {
      try {
        const v = localStorage.getItem(CAPTION_PREFERENCE_KEY);
        if (v === null) return undefined; // key absent = no preference
        if (v === '') return null; // '' = explicitly off
        return v; // non-empty string = track id
      } catch {
        return undefined;
      }
    };
    const saveCaptionPreference = (id: string | null): void => {
      try {
        localStorage.setItem(CAPTION_PREFERENCE_KEY, id ?? '');
      } catch {
        /* ignore */
      }
    };

    // Register the caption provider BEFORE mount() so it is available when
    // the IframeMediaSurface emits 'loadedmetadata' during onAdapterReady().
    // subscribe() tells the UI once the YouTube captions module has loaded its
    // tracklist (lazy, post-onReady).
    // Local state — getOption('captions','track') doesn't reflect setOption() synchronously,
    // so we maintain the active track id ourselves. null = captions off.
    // Initialized to undefined until findTracks() confirms tracks are available;
    // at that point cc_load_policy:1 means captions are on, so we prime with the first track.
    // Possible values: undefined: not initialized, null: captions off, string: active track id
    let activeTrackId: string | null | undefined = undefined;
    // The track YouTube chose for this viewer.
    let defaultTrackId: string | null = null;
    // undefined until the UI reports a change; the controls are already on screen when it is created.
    let controlsVisible: boolean | undefined = undefined;
    const areControlsVisible = (): boolean => {
      if (controlsVisible !== undefined) return controlsVisible;
      const playerEl = ctx.container.closest('.op-player__video');
      return !!playerEl && !playerEl.classList.contains('op-controls--hidden');
    };

    const DEFAULT_CONTROLS_HEIGHT = '48px';

    // Shrinks the iframe so YouTube's caption overlay stays above the controls bar,
    // but only when both conditions are true: controls are currently visible AND
    // a caption track is active. Restores full height otherwise.
    const updateIframeHeight = (): void => {
      const iframe = this.ytAdapter?.getElement() as HTMLIFrameElement | null;
      if (!iframe) return;
      if (areControlsVisible() && activeTrackId != null) {
        const playerEl = ctx.container.closest('.op-player') as HTMLElement | null;
        const raw = playerEl ? getComputedStyle(playerEl).getPropertyValue('--op-controls-height').trim() : '';
        iframe.style.height = `calc(100% - ${raw || DEFAULT_CONTROLS_HEIGHT})`;
      } else {
        iframe.style.height = '100%';
      }
    };

    const subscribers = new Set<() => void>();
    const captionProvider: CaptionTrackProvider = {
      // The default comes first, since that is the one the UI turns on when the viewer has chosen none.
      getTracks: () => {
        const tracks = adapter.getAvailableCaptionTracks();
        const index = tracks.findIndex((t) => t.id === defaultTrackId);
        return index > 0 ? [tracks[index], ...tracks.filter((_, i) => i !== index)] : tracks;
      },
      getActiveTrack: () => activeTrackId ?? null,
      setTrack: (id) => {
        activeTrackId = id;
        adapter.setCaptionTrack(id);
        saveCaptionPreference(id);
        // Re-evaluate height immediately when captions are toggled on/off.
        updateIframeHeight();
      },
      subscribe: (notify) => {
        subscribers.add(notify);
        return () => subscribers.delete(notify);
      },
    };

    // Not left to subscribers: the stored preference and the iframe height apply without a captions control too.
    const MAX_POLL_ATTEMPTS = 10;
    const POLL_INTERVAL_MS = 500;
    let attempts = 0;
    let found = false;
    let timer: number | undefined;
    const findTracks = (): void => {
      const tracks = adapter.getAvailableCaptionTracks();
      if (!tracks.length) {
        if (++attempts < MAX_POLL_ATTEMPTS) timer = window.setTimeout(findTracks, POLL_INTERVAL_MS);
        return;
      }
      found = true;
      if (activeTrackId === undefined) {
        defaultTrackId = adapter.getActiveCaptionTrack();
        // Apply persisted preference. Stored '' means user explicitly turned
        // captions off — override cc_load_policy:1 by calling setCaptionTrack(null).
        // Stored non-empty string = preferred track id. No key = honour YouTube default.
        const storedPref = readCaptionPreference();
        if (storedPref === null) {
          activeTrackId = null;
          adapter.setCaptionTrack(null);
        } else if (storedPref && tracks.some((t) => t.id === storedPref)) {
          activeTrackId = storedPref;
          // cc_load_policy:1 may already show it; ensure consistency.
          adapter.setCaptionTrack(storedPref);
        } else {
          // No stored preference — honour whatever YouTube is showing.
          activeTrackId = defaultTrackId ?? tracks[0]?.id ?? null;
        }
      }
      updateIframeHeight();
      subscribers.forEach((notify) => notify());
    };
    const startFinding = (): void => {
      if (found) return;
      window.clearTimeout(timer);
      attempts = 0;
      timer = window.setTimeout(findTracks, POLL_INTERVAL_MS);
    };
    adapter.on('ready', startFinding);
    // Each video of a playlist has its own tracks.
    const currentItem = () => adapter.getPlaylist()[adapter.getPlaylistIndex()];
    let item: string | undefined;
    adapter.on('ready', () => (item = adapter.getPlaylist()[0]));
    adapter.on('state', (state) => {
      if (state !== 'playing' || currentItem() === item) return;
      item = currentItem();
      found = false;
      activeTrackId = undefined;
    });
    // YouTube loads its captions module when playback starts, which may be long after onReady.
    const offPlaying = ctx.events.on('playing', startFinding);
    this.ytCleanups.push(() => {
      offPlaying();
      window.clearTimeout(timer);
      subscribers.clear();
    });
    setCaptionTrackProvider(ctx.core, captionProvider);

    this.ytSurface = surface;
    this.ytAdapter = adapter;
    this.ctx = ctx;

    const offShow = ctx.events.on('ui:controls:show', () => {
      controlsVisible = true;
      updateIframeHeight();
    });
    const offHide = ctx.events.on('ui:controls:hide', () => {
      controlsVisible = false;
      updateIframeHeight();
    });
    this.ytCleanups.push(offShow, offHide);

    // Last: this engine may have been detached by the time it resolves.
    await surface.mount(ctx.container);
  }

  detach(ctx?: MediaEngineContext): void {
    this.ytCleanups.forEach((off) => off());
    this.ytCleanups = [];
    this.ytAdapter = null;
    this.ctx = null;

    this.unbindCommands();
    this.unbindSurfaceEvents();

    try {
      this.ytSurface?.destroy();
    } finally {
      this.ytSurface = null;
    }

    if (ctx) {
      setCaptionTrackProvider(ctx.core, null);
      ctx.resetSurface();
    }
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /** Core does not await attach(), so a rejection would neither reach `error` nor the next source. */
  private fail(ctx: MediaEngineContext, message: string): void {
    ctx.events.emit('error', new Error(message) as unknown as MediaError);
  }

  private isYouTubeUrl(url: string): boolean {
    try {
      const u = new URL(url, 'https://example.com');
      const host = u.hostname.toLowerCase();
      return (
        host === 'youtube.com' ||
        host.endsWith('.youtube.com') || // www., m., music., etc.
        host === 'youtu.be' ||
        host.endsWith('.youtu.be') ||
        host === 'youtube-nocookie.com' ||
        host.endsWith('.youtube-nocookie.com')
      );
    } catch {
      return false;
    }
  }

  private looksLikeYouTubeId(s: string): boolean {
    return /^[a-zA-Z0-9_-]{11}$/.test(s) && !NOT_VIDEO_IDS.includes(s);
  }

  /** Languages of the interface (`hl`) and of the captions (`cc_lang_pref`) that a link asks for. */
  private extractLanguages(urlOrId: string): { language?: string; captionsLanguage?: string } {
    if (!this.isYouTubeUrl(urlOrId)) return {};
    const { searchParams } = new URL(urlOrId, 'https://example.com');
    return {
      language: searchParams.get('hl') || undefined,
      captionsLanguage: searchParams.get('cc_lang_pref') || undefined,
    };
  }

  /**
   * Seconds at which a link starts and ends: `t` in shared links (`90`, `90s`, `1m30s`), `start` and `end` in embed
   * URLs. Both count from the beginning of the video.
   */
  private extractRange(urlOrId: string): { start?: number; end?: number } {
    if (!this.isYouTubeUrl(urlOrId)) return {};
    const { searchParams } = new URL(urlOrId, 'https://example.com');
    const seconds = (value: string | null): number | undefined => {
      const [, h = 0, m = 0, s = 0] = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value ?? '') ?? [];
      return Number(h) * 3600 + Number(m) * 60 + Number(s) || undefined;
    };
    const start = seconds(searchParams.get('t') ?? searchParams.get('start'));
    const end = seconds(searchParams.get('end'));
    return { start, end: end && end > (start ?? 0) ? end : undefined };
  }

  private extractPlaylist(urlOrId: string): YouTubePlaylist | undefined {
    const list = this.extractList(urlOrId);
    if (list) return list;
    if (!this.playlist || !this.isYouTubeUrl(urlOrId)) return undefined;
    const ids = new URL(urlOrId, 'https://example.com').searchParams.get('playlist')?.split(',') ?? [];
    const following = ids.filter((id) => this.looksLikeYouTubeId(id));
    // With the video of the link, which YouTube would otherwise play the others instead of, whatever its docs say.
    return following.length ? { playlist: [this.extractVideoId(urlOrId), ...following].join(',') } : undefined;
  }

  /** The playlist of YouTube that a link names. It can play without a video in the link. */
  private extractList(urlOrId: string): { list: string; listType: string } | undefined {
    if (!this.playlist || !this.isYouTubeUrl(urlOrId)) return undefined;
    const { searchParams } = new URL(urlOrId, 'https://example.com');
    const list = searchParams.get('list');
    return list ? { list, listType: searchParams.get('listType') || 'playlist' } : undefined;
  }

  private extractVideoId(urlOrId: string, type?: string): string | null {
    if (this.looksLikeYouTubeId(urlOrId)) return urlOrId;

    try {
      const u = new URL(urlOrId, 'https://example.com');

      const parts = u.pathname.split('/').filter(Boolean);
      const candidates: (string | null | undefined)[] = [];

      // youtu.be/<id>
      if (u.hostname.toLowerCase().includes('youtu.be')) candidates.push(parts[0]);

      // ?v=<id>
      candidates.push(u.searchParams.get('v'));

      // /embed/<id>, /shorts/<id>, /live/<id> or /v/<id>
      const pivotIdx = parts.findIndex((p) => ['embed', 'shorts', 'live', 'v'].includes(p));
      if (pivotIdx >= 0) candidates.push(parts[pivotIdx + 1]);

      // Last-resort: only when the source was explicitly declared as YouTube via
      // type="video/youtube". A bare ID used as <source src="<id>"> gets resolved
      // by the browser to an absolute URL whose last path segment is the raw ID value.
      // e.g. http://localhost/dQw4w9WgXcQ → last segment = 'dQw4w9WgXcQ'
      // We guard on the explicit type to avoid false positives from non-YouTube paths
      // whose last segment happens to match the 11-character pattern.
      if (type === 'video/youtube') candidates.push(parts[parts.length - 1]);

      // The address of the page may contain any of the above, so what is not an ID is skipped.
      return candidates.find((c): c is string => !!c && this.looksLikeYouTubeId(c)) ?? null;
    } catch {
      return null;
    }
  }
}
