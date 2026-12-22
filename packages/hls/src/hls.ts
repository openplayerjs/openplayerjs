import type { IEngine, MediaEngineContext, MediaSource } from '@openplayerjs/core';
import { BaseMediaEngine } from '@openplayerjs/core';
import type { ErrorData, HlsConfig, LevelLoadedData, LevelUpdatedData } from 'hls.js';
import Hls from 'hls.js';

const ERROR_RECOVERY_THROTTLE_MS = 3000;
/** How often a `<video>` that says it is playing is checked for a frozen clock, and how many times. */
const FROZEN_CLOCK_CHECK_MS = 500;
const FROZEN_CLOCK_CHECKS = 4;

// hls.js types `.on`/`.off` per-event via its `Events` enum. The generic forwarder is
// event-agnostic, so handlers use a `never[]` param list: by parameter contravariance this
// accepts callbacks with any concrete per-event payload signature, without `any`.
type HlsEventHandler = (...args: never[]) => void;

type AdapterListener = {
  event: string;
  handler: HlsEventHandler;
};

/** hls.js `.on`/`.off` narrowed to a string-keyed event API for the generic forwarder. */
type HlsStringEventApi = {
  on(event: string, listener: HlsEventHandler): void;
  off(event: string, listener: HlsEventHandler): void;
};

/** Engine config = hls.js config plus an optional injectable Hls class (for tests). */
type HlsEngineConfig = Partial<HlsConfig> & { hlsClass?: typeof Hls };

export class HlsMediaEngine extends BaseMediaEngine implements IEngine {
  name = 'hls-engine';
  version = '1.0.0';
  capabilities = ['media-engine'];
  priority = 50;

  private adapter: Hls | null = null;
  private attemptedErrorRecovery: number | null = null;
  private recoverSwapAudioCodecTimestamp: number | null = null;
  private startedLoad = false;
  private adapterListeners: AdapterListener[] = [];
  private HlsClass: typeof Hls;
  private hlsConfig: Partial<HlsConfig>;
  private seenCueIds = new Set<string>();
  /** Bumped on detach so a deferred report from a previous source is dropped. */
  private session = 0;
  private airPlaySource: HTMLSourceElement | null = null;
  /** The page's own `disableRemotePlayback`, held while attached. */
  private remotePlaybackDisabled: boolean | null = null;

  constructor(config: HlsEngineConfig = {}) {
    super();
    const { hlsClass, ...hlsConfig } = config;
    this.HlsClass = hlsClass ?? Hls;
    this.hlsConfig = hlsConfig;
  }

  /**
   * SCTE-35 splice-out points for the ads plugin's hybrid mode: `EXT-X-DATERANGE` with `SCTE35-OUT`, and
   * `EXT-X-CUE-OUT` (with its `EXT-OATCLS-SCTE35` payload when present). Fired when the playlist lists them,
   * which is ahead of the playhead; `startTime` is where they sit on the media timeline.
   */
  onCue?: (cue: {
    id: string;
    scte35Out: string;
    plannedDuration?: number;
    startDate?: Date;
    startTime?: number;
  }) => void;

  private emitScteCues(details: LevelUpdatedData['details']): void {
    const onCue = this.onCue;
    if (!onCue) return;
    const finite = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : undefined);
    for (const [id, range] of Object.entries(details.dateRanges ?? {})) {
      if (!range || this.seenCueIds.has(id)) continue;
      const scte35Out = range.attr?.['SCTE35-OUT'];
      if (!scte35Out) continue;
      this.seenCueIds.add(id);
      onCue({
        id,
        scte35Out,
        plannedDuration: finite(range.plannedDuration),
        startDate: range.startDate instanceof Date ? range.startDate : undefined,
        startTime: finite(range.startTime),
      });
    }
    // EXT-X-CUE-OUT[:[DURATION=]<seconds>] is not a date range; hls.js keeps it in the segment's tagList.
    for (const frag of details.fragments ?? []) {
      const tags = frag.tagList ?? [];
      const out = tags.find(([tag]) => tag === 'EXT-X-CUE-OUT');
      if (!out) continue;
      const id = `cue-out-${frag.sn}`;
      if (this.seenCueIds.has(id)) continue;
      this.seenCueIds.add(id);
      const duration = Number(/(?:DURATION=)?([\d.]+)/i.exec(out[1] ?? '')?.[1]);
      onCue({
        id,
        scte35Out: tags.find(([tag]) => tag === 'EXT-OATCLS-SCTE35')?.[1] ?? '',
        plannedDuration: duration > 0 ? duration : undefined,
        startDate: frag.programDateTime ? new Date(frag.programDateTime) : undefined,
        startTime: finite(frag.start),
      });
    }
  }

  /**
   * WebKit can fire `playing` with data buffered and never start its clock, when `play()` came before any data and
   * hls.js then seeks over the gap at the start of the stream (seen when several players start at once). Seeking
   * to the same position starts it.
   */
  private watchFrozenClock(media: HTMLMediaElement): void {
    clearTimeout(this.frozenClockTimer);
    const from = media.currentTime;
    let checks = 0;
    const check = () => {
      if (media.paused || media.ended || media.currentTime !== from || ++checks > FROZEN_CLOCK_CHECKS) return;
      if (!media.seeking && media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) media.currentTime = from;
      this.frozenClockTimer = setTimeout(check, FROZEN_CLOCK_CHECK_MS);
    };
    this.frozenClockTimer = setTimeout(check, FROZEN_CLOCK_CHECK_MS);
  }

  private frozenClockTimer?: ReturnType<typeof setTimeout>;

  getAdapter<T = Hls>(): T | undefined {
    return this.adapter as T;
  }

  canPlay(source: MediaSource) {
    if (!this.HlsClass.isSupported()) return false;
    // MIME types are case-insensitive.
    const type = source.type?.toLowerCase();
    if (type === 'application/x-mpegurl' || type === 'application/vnd.apple.mpegurl') return true;
    try {
      const u = new URL(source.src, window.location.href);
      return u.pathname.endsWith('.m3u8');
    } catch /* istanbul ignore next */ {
      return source.src.split('?')[0].endsWith('.m3u8');
    }
  }

  attach(ctx: MediaEngineContext) {
    this.bindMediaEvents(ctx.media, ctx.events);
    this.bindCommands(ctx);

    const autoStartLoad = ctx.media.autoplay || ctx.media.preload !== 'none';
    // Read before hls.js touches it: it disables remote playback under ManagedMediaSource.
    this.remotePlaybackDisabled = ctx.media.disableRemotePlayback;

    this.adapter = new this.HlsClass({
      autoStartLoad,
      lowLatencyMode: true,
      backBufferLength: 90,
      renderTextTracksNatively: true,
      enableWebVTT: true,
      // Surface EXT-X-DATERANGE tags and ID3 frames as metadata TextTrack cues so
      // consumers can detect SCTE-35 splice points via the standard DOM cuechange API without
      // any engine-specific event coupling.
      enableDateRangeMetadataCues: true,
      enableID3MetadataCues: true,
      // hls.js would otherwise schedule in-stream interstitial ads on its own, outside the
      // player's controls and ads plugin. Opt in through the engine config.
      enableInterstitialPlayback: false,
      ...this.hlsConfig,
    });
    this.adapter.loadSource(ctx.activeSource?.src || '');
    this.adapter.attachMedia(ctx.media);

    for (const e of Object.values(this.HlsClass.Events) as string[]) {
      this.onAdapterEvent(e, (...args: unknown[]) => {
        const data = args.length > 1 ? args[1] : args[0];
        ctx.events.emit(e, data);
      });
    }

    const onPlay = () => {
      if (!this.ensurePlaybackOwnership(ctx)) return;
      this.maybeStartLoad(autoStartLoad);
    };

    const onPause = () => {
      if (!autoStartLoad && this.adapter) {
        this.adapter.stopLoad();
        this.startedLoad = false;
      }
    };

    this.addMediaListener(ctx.media, 'play', onPlay);
    this.addMediaListener(ctx.media, 'pause', onPause);
    this.addMediaListener(ctx.media, 'playing', () => this.watchFrozenClock(ctx.media));

    this.commands.push(
      ctx.events.on('cmd:startLoad', () => {
        this.maybeStartLoad(autoStartLoad);
      })
    );

    this.onAdapterEvent(this.HlsClass.Events.MANIFEST_PARSED, () => ctx.events.emit('loadedmetadata'));
    this.onAdapterEvent(this.HlsClass.Events.MEDIA_ATTACHED, () => {
      this.addAirPlaySource(ctx.media, ctx.activeSource?.src);
      if (ctx.media.autoplay && this.canHandlePlayback(ctx)) {
        ctx.surface.muted = true;
        void ctx.surface.play();
      }
    });
    // LEVEL_LOADED fires once per level load — keep `core.isLive` in sync.
    // Duration itself reaches the player via the native `durationchange` event
    // (bridged by bindMediaEvents) which updates `core.duration`.
    this.onAdapterEvent(this.HlsClass.Events.LEVEL_LOADED, (_: unknown, { details }: LevelLoadedData) => {
      ctx.core.isLive = details.live;
    });
    // LEVEL_UPDATED fires on every playlist refresh (frequent on live streams).
    // Keep its work minimal: only sync isLive and process EXT-X-DATERANGE SCTE-35
    // cues for the hybrid ad strategy.
    this.onAdapterEvent(this.HlsClass.Events.LEVEL_UPDATED, (_, { details }: LevelUpdatedData) => {
      ctx.core.isLive = details.live;
      if (this.onCue && details) this.emitScteCues(details);
    });
    this.onAdapterEvent(this.HlsClass.Events.SUBTITLE_TRACKS_UPDATED, () => ctx.events.emit('texttrack:listchange'));
    this.onAdapterEvent(this.HlsClass.Events.ERROR, (_: unknown, data: ErrorData) => {
      if (data.fatal) {
        switch (data.type) {
          case this.HlsClass.ErrorTypes.MEDIA_ERROR: {
            const now = Date.now();
            if (!this.attemptedErrorRecovery || now - this.attemptedErrorRecovery > ERROR_RECOVERY_THROTTLE_MS) {
              this.attemptedErrorRecovery = now;
              this.adapter?.recoverMediaError();
            } else if (
              !this.recoverSwapAudioCodecTimestamp ||
              now - this.recoverSwapAudioCodecTimestamp > ERROR_RECOVERY_THROTTLE_MS
            ) {
              this.recoverSwapAudioCodecTimestamp = now;
              this.adapter?.swapAudioCodec();
              this.adapter?.recoverMediaError();
            } else {
              this.reportFailure(ctx);
            }
            break;
          }
          case this.HlsClass.ErrorTypes.NETWORK_ERROR:
            // hls.js has exhausted its retries (manifestLoadPolicy, playlistLoadPolicy,
            // fragLoadPolicy). Restarting here could loop; report it and leave the adapter
            // alive so an integrator can still call startLoad().
            this.reportFailure(ctx);
            break;
          default:
            this.adapter?.destroy();
            this.adapter = null;
            this.reportFailure(ctx);
            break;
        }
      }
    });
  }

  /**
   * Surfaces an unrecoverable error as the player's `error` event, which drives the error
   * state and source fallback. Deferred: fallback detaches this adapter, which must not
   * happen while hls.js is still dispatching to its own listeners.
   */
  private reportFailure(ctx: MediaEngineContext): void {
    const session = this.session;
    queueMicrotask(() => {
      if (session === this.session) ctx.events.emit('error', null);
    });
  }

  /**
   * AirPlay needs a URL the receiver can load, which a ManagedMediaSource object URL is not.
   * WebKit's pattern is a second, native HLS `<source>`, which also lets remote playback be
   * turned back on. Re-applied on every attach, because hls.js replaces the source children.
   */
  private addAirPlaySource(media: HTMLMediaElement, src: string | undefined): void {
    if (!src || this.remotePlaybackDisabled || !media.disableRemotePlayback) return;
    this.airPlaySource?.remove();
    const source = document.createElement('source');
    source.type = 'application/x-mpegURL';
    source.src = src;
    media.appendChild(source);
    media.disableRemotePlayback = false;
    this.airPlaySource = source;
  }

  private ensurePlaybackOwnership(ctx: MediaEngineContext): boolean {
    if (this.canHandlePlayback(ctx)) {
      return true;
    }
    // If another surface owns playback (ads/cast/etc), force content back to paused.
    try {
      ctx.surface.pause();
    } catch {
      //
    }
    return false;
  }
  private maybeStartLoad(autoStartLoad: boolean): void {
    if (!this.adapter) return;
    if (autoStartLoad) return;
    if (this.startedLoad) return;
    this.startedLoad = true;
    this.adapter.startLoad();
  }

  /**
   * Attach a separate hls.js instance to an arbitrary video element without
   * touching the main engine state. Intended for ad creatives that are HLS
   * streams — the caller owns the returned dispose function and must call it
   * when the ad ends (or on any teardown path).
   */
  attachMedia(video: HTMLVideoElement, src: string): () => void {
    const hls = new this.HlsClass({ autoStartLoad: true, enableInterstitialPlayback: false, ...this.hlsConfig });
    hls.loadSource(src);
    hls.attachMedia(video);
    return () => {
      try {
        hls.stopLoad();
      } catch {
        /* ignore */
      }
      hls.detachMedia();
      hls.destroy();
    };
  }

  detach(ctx?: MediaEngineContext): void {
    this.unbindCommands();
    this.unbindMediaEvents();
    this.unbindAdapterEvents();
    this.adapter?.detachMedia();
    this.adapter?.destroy();
    this.adapter = null;
    this.startedLoad = false;
    this.seenCueIds.clear();
    this.airPlaySource?.remove();
    this.airPlaySource = null;
    // hls.js leaves this set, which the next attach would mistake for the page's choice.
    if (ctx && this.remotePlaybackDisabled !== null) {
      ctx.media.disableRemotePlayback = this.remotePlaybackDisabled;
      this.remotePlaybackDisabled = null;
    }
    this.attemptedErrorRecovery = null;
    this.recoverSwapAudioCodecTimestamp = null;
    this.session++;
    clearTimeout(this.frozenClockTimer);
  }

  private onAdapterEvent(event: string, handler: HlsEventHandler) {
    if (!this.adapter) return;
    // hls.js types `.on`/`.off` per-event via its `Events` enum; the generic forwarder
    // works structurally, so narrow the adapter to a string-keyed event API.
    const adapter = this.adapter as unknown as HlsStringEventApi;
    adapter.on(event, handler);
    this.adapterListeners.push({ event, handler });
  }

  private unbindAdapterEvents() {
    if (!this.adapter) {
      this.adapterListeners = [];
      return;
    }

    const adapter = this.adapter as unknown as HlsStringEventApi;
    for (const l of this.adapterListeners) {
      adapter.off(l.event, l.handler);
    }
    this.adapterListeners = [];
  }
}
