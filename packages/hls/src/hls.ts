import type { IEngine, MediaEngineContext, MediaSource, MediaSurface } from '@openplayerjs/core';
import { BaseMediaEngine } from '@openplayerjs/core';
import type {
  ErrorData,
  HlsConfig,
  InterstitialAssetEndedData,
  InterstitialAssetErrorData,
  InterstitialAssetStartedData,
  InterstitialEndedData,
  InterstitialStartedData,
  InterstitialsUpdatedData,
  LevelLoadedData,
  LevelUpdatedData,
} from 'hls.js';
import Hls from 'hls.js';
import { metadataTrackConfig } from './metadata-track';

const ERROR_RECOVERY_THROTTLE_MS = 3000;
/** A decode error this close to the last one is the same spot of the stream: recovering did not get past it. */
const SAME_SPOT_S = 1;
/** `EXT-X-DATERANGE` and `EXT-X-CUE-OUT` cues starting this close together mark the same splice. */
const SAME_SPLICE_S = 1;
const HLS_MIME_TYPES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
]);
/** How often a `<video>` that says it is playing is checked for a frozen clock, and how many times. */
const FROZEN_CLOCK_CHECK_MS = 500;
const FROZEN_CLOCK_CHECKS = 4;
/** How long a seek may take once its data is there, how far it is then moved, and how many times. */
const STUCK_SEEK_MS = 1000;
const STUCK_SEEK_NUDGE_S = 0.001;
const STUCK_SEEK_NUDGES = 4;
/** How long the content may take to be back after a post-roll before `ended` is reported anyway. */
const POSTROLL_SETTLE_MS = 1000;

/** Media events that describe the ad, not the content, while an interstitial has the `<video>` to itself. */
const AD_CLOCK_EVENTS = new Set([
  'loadstart',
  'loadedmetadata',
  'durationchange',
  'timeupdate',
  'seeking',
  'seeked',
  'ended',
]);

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

/** Playback position inside an interstitial asset, read from hls.js's asset player. */
export type HlsInterstitialProgress = {
  /** Seconds into the asset. */
  currentTime: number;
  /** Asset duration in seconds (0 while unknown). */
  duration: number;
  /** Seconds into the interstitial, counting the assets before this one. */
  breakTime: number;
  /** Interstitial duration in seconds (0 while unknown). */
  breakDuration: number;
};

/**
 * What `onInterstitial` reports while hls.js plays an HLS Interstitial
 * (`EXT-X-DATERANGE` with `CLASS="com.apple.hls.interstitial"`). Only fired when the engine is
 * created with `enableInterstitialPlayback: true`. `id` is the date range's `ID`.
 */
export type HlsInterstitialSignal =
  | {
      type: 'start';
      id: string;
      /** Where the interstitial sits on the primary timeline. */
      startTime: number;
      /** Seconds (0 while unknown). */
      duration: number;
      /** Assets known so far (0 while an `X-ASSET-LIST` is still loading). */
      assetCount: number;
      /** `X-RESTRICT`: the viewer may not skip (`SKIP`) or seek across (`JUMP`) it. */
      restrictions: { skip: boolean; jump: boolean };
    }
  | {
      type: 'asset:start';
      id: string;
      index: number;
      assetCount: number;
      uri: string;
      progress: () => HlsInterstitialProgress;
    }
  | { type: 'asset:end'; id: string; index: number; progress: HlsInterstitialProgress }
  /** hls.js gave up on an asset, or on the whole `X-ASSET-LIST` (`index` -1, possibly before any `start`). */
  | { type: 'asset:error'; id: string; index: number; message: string }
  /** `skipped`: the viewer sought out of it. */
  | { type: 'end'; id: string; skipped?: boolean };

/** Engine config = hls.js config plus an optional injectable Hls class (for tests). */
type HlsEngineConfig = Partial<HlsConfig> & { hlsClass?: typeof Hls };

/** Seconds between which a media fragment plays: `#t=90`, `#t=npt:1:30`, `#t=90,120`, `#t=,120`. */
function mediaFragment(src = ''): { start?: number; end?: number } {
  const [, hash = ''] = src.split('#');
  const [from, to] = (new URLSearchParams(hash).get('t') ?? '').replace(/^npt:/, '').split(',');
  const seconds = (time = ''): number | undefined => {
    const [, h = 0, m = 0, s] = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d+)?)/.exec(time) ?? [];
    return s === undefined ? undefined : Number(h) * 3600 + Number(m) * 60 + Number(s) || undefined;
  };
  const start = seconds(from);
  const end = seconds(to);
  return { start, end: end && end > (start ?? 0) ? end : undefined };
}

export class HlsMediaEngine extends BaseMediaEngine implements IEngine {
  name = 'hls-engine';
  version = '1.0.0';
  capabilities = ['media-engine'];
  priority = 50;

  private adapter: Hls | null = null;
  private attemptedErrorRecovery: number | null = null;
  private recoverSwapAudioCodecTimestamp: number | null = null;
  private startedLoad = false;
  /** Where the address says to start (`#t=`), until playback has got there. */
  private fragmentStart?: number;
  /** Where the address says to pause (`#t=,`), once, as browsers do with a file. */
  private fragmentEnd?: number;
  private adapterListeners: AdapterListener[] = [];
  private HlsClass: typeof Hls;
  private hlsConfig: Partial<HlsConfig>;
  private seenCueIds = new Set<string>();
  /** Where the cues sent so far start, per tag, to tell when both tags mark one splice. */
  private cueStarts: Record<'dateRange' | 'cueOut', number[]> = { dateRange: [], cueOut: [] };
  /** The content was playing when last heard of. Loading a new resource pauses a `<video>` without a `pause` event. */
  private wantsPlay = false;
  /** hls.js gave up after a network error, and nothing has asked it to go on. */
  private networkFailed = false;
  /** Position of the last decode error that was recovered from. */
  private decodeErrorAt: number | null = null;
  /** Loading goes on while paused, until the seek under way has its frame. */
  private loadingSeek = false;
  /** Last position of the `<video>` while it had data, to go back to after media error recovery. */
  private position = 0;
  /** An interstitial had the `<video>` since the content was last attached, so `position` may be the ad's. */
  private interstitialPlayed = false;
  /** The page's `autoplay` was turned off until detach. */
  private autoplayHeld = false;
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
    const near = (time: number | undefined) => (other: number | undefined) =>
      time !== undefined && other !== undefined && Math.abs(time - other) < SAME_SPLICE_S;

    // EXT-X-CUE-OUT[:[DURATION=]<seconds>] is not a date range; hls.js keeps it in the segment's tagList.
    const cueOuts = (details.fragments ?? []).flatMap((frag) => {
      const tags = frag.tagList ?? [];
      const out = tags.find(([tag]) => tag === 'EXT-X-CUE-OUT');
      if (!out) return [];
      const value = out[1] ?? '';
      const duration = Number((/(?:^|,)\s*DURATION="?([\d.]+)/i.exec(value) ?? /^\s*([\d.]+)/.exec(value))?.[1]);
      return [
        {
          id: `cue-out-${frag.sn}`,
          scte35Out: tags.find(([tag]) => tag === 'EXT-OATCLS-SCTE35')?.[1] ?? '',
          plannedDuration: duration > 0 ? duration : undefined,
          startDate: frag.programDateTime ? new Date(frag.programDateTime) : undefined,
          startTime: finite(frag.start),
        },
      ];
    });

    for (const [id, range] of Object.entries(details.dateRanges ?? {})) {
      if (!range || this.seenCueIds.has(id)) continue;
      const scte35Out = range.attr?.['SCTE35-OUT'];
      if (!scte35Out) continue;
      this.seenCueIds.add(id);
      const startTime = finite(range.startTime);
      if (this.cueStarts.cueOut.some(near(startTime))) continue;
      if (startTime !== undefined) this.cueStarts.dateRange.push(startTime);
      const sameSplice = cueOuts.find((cue) => near(startTime)(cue.startTime));
      onCue({
        id,
        scte35Out,
        plannedDuration: finite(range.plannedDuration) ?? sameSplice?.plannedDuration,
        startDate: range.startDate instanceof Date ? range.startDate : undefined,
        startTime,
      });
    }
    for (const cue of cueOuts) {
      if (this.seenCueIds.has(cue.id)) continue;
      this.seenCueIds.add(cue.id);
      if (this.cueStarts.dateRange.some(near(cue.startTime))) continue;
      if (cue.startTime !== undefined) this.cueStarts.cueOut.push(cue.startTime);
      onCue(cue);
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

  /**
   * WebKit can leave a seek pending for good, with its data buffered, when several come before the clock has started.
   * hls.js waits for it. Seeking a little further gets it done; the same position does not always. The `seeking` of
   * that starts the next watch.
   */
  private watchStuckSeek(media: HTMLMediaElement): void {
    clearTimeout(this.stuckSeekTimer);
    const check = () => {
      if (!media.seeking || this.seekNudges >= STUCK_SEEK_NUDGES) return;
      if (media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
        this.seekNudges++;
        media.currentTime += STUCK_SEEK_NUDGE_S;
        return;
      }
      this.stuckSeekTimer = setTimeout(check, STUCK_SEEK_MS);
    };
    this.stuckSeekTimer = setTimeout(check, STUCK_SEEK_MS);
  }

  private endSeekWatch(): void {
    clearTimeout(this.stuckSeekTimer);
    this.seekNudges = 0;
  }

  private stuckSeekTimer?: ReturnType<typeof setTimeout>;
  private seekNudges = 0;

  /**
   * HLS Interstitials played by hls.js (`enableInterstitialPlayback: true`): the ads plugin sets this to
   * report them as ad breaks. Nullable like `onCue`; one listener.
   */
  onInterstitial?: (signal: HlsInterstitialSignal) => void;

  /** The interstitial hls.js is playing, from its first asset until it hands the `<video>` back. */
  private playingInterstitial: InterstitialStartedData['event'] | null = null;
  /** hls.js's player for the asset that started last. */
  private assetPlayer: InterstitialAssetStartedData['player'] | null = null;

  /**
   * An asset that is not appended in place replaces the content in the `<video>`: its clock, duration and
   * `ended` are the ad's. Keep those off the player's bus, so the content is not taken to be over.
   */
  protected override createMediaSurfaceShim(media: HTMLMediaElement): MediaSurface {
    const shim = super.createMediaSurfaceShim(media);
    const on = shim.on.bind(shim);
    shim.on = ((event: string, handler: (payload?: unknown) => void, options?: AddEventListenerOptions) =>
      on(
        event as Parameters<MediaSurface['on']>[0],
        (payload?: unknown) => {
          const adOwnsVideo = this.playingInterstitial?.appendInPlace === false;
          if (event === 'error' && (adOwnsVideo ? this.failAsset(media) : this.recoverDecodeError(media))) return;
          if (adOwnsVideo && (AD_CLOCK_EVENTS.has(event) || (event === 'pause' && media.ended))) return;
          handler(payload);
        },
        options
      )) as MediaSurface['on'];
    return shim;
  }

  /**
   * hls.js only logs a media error of the `<video>`, which would freeze the ad for good. Reported as a fatal error
   * of the asset, it moves on to the next asset or back to the content.
   */
  private failAsset(media: HTMLMediaElement): boolean {
    const hls = this.assetPlayer?.hls;
    if (!hls) return false;
    const { ErrorDetails, ErrorTypes, Events } = this.HlsClass;
    hls.trigger(Events.ERROR, {
      type: ErrorTypes.MEDIA_ERROR,
      details: ErrorDetails.MEDIA_SOURCE_REQUIRES_RESET,
      fatal: true,
      error: new Error(`Media error ${media.error?.code}: ${media.error?.message}`),
    });
    return true;
  }

  /**
   * While an ad has the `<video>` to itself, a seek is still meant for the content. hls.js leaves the ad for it,
   * or refuses under `X-RESTRICT="SKIP"`.
   */
  protected override seekImpl(surface: MediaSurface, time: number): void {
    const manager = this.adapter?.interstitialsManager;
    if (this.restoringPosition) return;
    if (!manager || this.playingInterstitial?.appendInPlace !== false) {
      super.seekImpl(surface, time);
      return;
    }
    this.seekingOut = true;
    try {
      manager.primary.currentTime = time;
    } finally {
      this.seekingOut = false;
    }
    if (!this.playingInterstitial || !this.core) return;
    // Refused: the player already reports the requested position, and gets no `timeupdate` until the ad is over.
    this.restoringPosition = true;
    this.core.currentTime = manager.primary.currentTime;
    this.restoringPosition = false;
  }

  private restoringPosition = false;
  private core: MediaEngineContext['core'] | null = null;

  /** hls.js is ending an interstitial because of a seek. */
  private seekingOut = false;

  /**
   * hls.js 1.7 loses track of the content it is playing when the interstitial after it leaves the schedule
   * (its asset list failed): at the old boundary it replays the previous interstitial and rewinds. Bring the
   * item it holds up to date with the new schedule.
   */
  private realignSchedule(schedule: InterstitialsUpdatedData['schedule']): void {
    const item = this.adapter?.interstitialsManager?.playingItem;
    if (!item || item.event || !item.nextEvent || schedule.includes(item)) return;
    const next = item.nextEvent.identifier;
    if (schedule.some((s) => s.event?.identifier === next)) return;
    const previous = item.previousEvent?.identifier;
    const current = schedule.find((s) => !s.event && s.previousEvent?.identifier === previous);
    if (current) Object.assign(item, current);
  }

  private bindInterstitials({ media, core }: MediaEngineContext): void {
    const { Events } = this.HlsClass;
    // Older hls.js builds (and minimal mocks) have no interstitial events.
    if (!Events.INTERSTITIAL_STARTED) return;
    const send = (signal: HlsInterstitialSignal) => this.onInterstitial?.(signal);
    const progressOf = (data: InterstitialAssetStartedData | InterstitialAssetEndedData): HlsInterstitialProgress => {
      const { player, asset, event } = data;
      const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
      const currentTime = num(player?.currentTime);
      return {
        currentTime,
        duration: num(player?.duration) || num(asset?.duration),
        breakTime: num(asset?.startOffset) + currentTime,
        breakDuration: num(event?.duration),
      };
    };

    // hls.js handles a failed asset list before this engine hears of it, and may already have ended the break.
    const failedLists = new WeakSet<object>();

    // hls.js reports every asset error as non-fatal, and marks the asset it gives up on (`asset.error`) only
    // afterwards. It may end the ad and the break in the same task, so settle errors before those signals.
    let failures: InterstitialAssetErrorData[] = [];
    const flushFailures = () => {
      const pending = failures;
      failures = [];
      for (const { asset, event, assetListIndex } of pending) {
        if (!asset?.error || !event) continue;
        // hls.js empties the list of a break whose assets all failed. That is not a failed list as well.
        failedLists.add(event);
        send({ type: 'asset:error', id: event.identifier, index: assetListIndex, message: asset.error.message });
      }
    };

    const listFailed = (event: InterstitialStartedData['event'], error: Error) => {
      if (failedLists.has(event)) return;
      failedLists.add(event);
      send({ type: 'asset:error', id: event.identifier, index: -1, message: error.message });
    };

    this.onAdapterEvent(Events.INTERSTITIALS_UPDATED, (_: unknown, { schedule }: InterstitialsUpdatedData) =>
      this.realignSchedule(schedule)
    );
    this.onAdapterEvent(Events.INTERSTITIAL_STARTED, (_: unknown, { event }: InterstitialStartedData) => {
      flushFailures();
      send({
        type: 'start',
        id: event.identifier,
        startTime: event.startTime,
        duration: Number.isFinite(event.duration) ? event.duration : 0,
        assetCount: event.assetList?.length ?? 0,
        restrictions: { skip: !!event.restrictions?.skip, jump: !!event.restrictions?.jump },
      });
    });
    this.onAdapterEvent(Events.INTERSTITIAL_ASSET_STARTED, (_: unknown, data: InterstitialAssetStartedData) => {
      flushFailures();
      this.playingInterstitial = data.event;
      this.assetPlayer = data.player;
      this.interstitialPlayed = true;
      // hls.js took the pause at the end of the content for the viewer's, and would leave the post-roll paused.
      if (this.endHeld) queueMicrotask(() => void media.play()?.catch(() => undefined));
      send({
        type: 'asset:start',
        id: data.event.identifier,
        index: data.assetListIndex,
        assetCount: data.event.assetList?.length ?? 0,
        uri: data.asset.uri,
        // The asset player is created per asset; read it live for quartiles and the countdown.
        progress: () => progressOf(data),
      });
    });
    this.onAdapterEvent(Events.INTERSTITIAL_ASSET_ENDED, (_: unknown, data: InterstitialAssetEndedData) => {
      flushFailures();
      send({ type: 'asset:end', id: data.event.identifier, index: data.assetListIndex, progress: progressOf(data) });
    });
    this.onAdapterEvent(Events.INTERSTITIAL_ASSET_ERROR, (_: unknown, data: InterstitialAssetErrorData) => {
      failures.push(data);
      const session = this.session;
      queueMicrotask(() => {
        if (session === this.session) flushFailures();
      });
    });
    this.onAdapterEvent(Events.ERROR, (_: unknown, data: ErrorData) => {
      if (!data.interstitial) return;
      const { ASSET_LIST_LOAD_ERROR, ASSET_LIST_LOAD_TIMEOUT, ASSET_LIST_PARSING_ERROR } = this.HlsClass.ErrorDetails;
      const lists: string[] = [ASSET_LIST_LOAD_ERROR, ASSET_LIST_LOAD_TIMEOUT, ASSET_LIST_PARSING_ERROR];
      if (!lists.includes(data.details)) return;
      listFailed(data.interstitial, data.error);
      // A post-roll that fails this late may never open, let alone end.
      queueMicrotask(() => {
        if (this.endHeld && !this.playingInterstitial) this.endContent(media, data.interstitial);
      });
    });
    this.onAdapterEvent(Events.INTERSTITIAL_ENDED, (_: unknown, data: InterstitialEndedData) => {
      const { event, schedule, scheduleIndex } = data;
      flushFailures();
      if (event.error && !event.assetList?.length) listFailed(event, event.error);
      const ownedVideo = this.playingInterstitial?.appendInPlace === false;
      // A live stream goes on after an interstitial at its edge.
      const last = !core.isLive && !schedule[scheduleIndex] && schedule.at(-1)?.event === event;
      this.playingInterstitial = null;
      this.assetPlayer = null;
      send({ type: 'end', id: event.identifier, ...(this.seekingOut && { skipped: true }) });
      if (this.endHeld || (ownedVideo && last)) this.endContent(media, event);
    });

    // The browser may end the content just before hls.js starts a post-roll. The content is over after it.
    const holdEnd = (e: Event) => {
      const due = this.adapter?.interstitialsManager?.schedule.at(-1)?.event;
      if (this.playingInterstitial || !due || due.hasPlayed || due.error) return;
      this.endHeld = true;
      e.stopImmediatePropagation();
    };
    // The viewer went back into the content instead of waiting for the post-roll.
    const releaseEnd = () => {
      if (!this.playingInterstitial) this.endHeld = false;
    };
    if (this.hlsConfig.enableInterstitialPlayback) {
      this.addMediaListener(media, 'ended', holdEnd, { capture: true });
      this.addMediaListener(media, 'playing', releaseEnd);
    }
  }

  /** Set while an `ended` waits for the post-roll that follows it. */
  private endHeld = false;

  /** hls.js re-attaches the content after a post-roll without playing it, so the browser fires no `ended`. */
  private endContent(media: HTMLMediaElement, postroll?: InterstitialStartedData['event']): void {
    this.endHeld = false;
    const session = this.session;
    const settle = () => {
      clearTimeout(timer);
      media.removeEventListener('durationchange', onDuration);
      if (session !== this.session) return;
      // It comes back at 0 with nothing loaded at its end, so the browser neither shows it as ended nor rewinds it.
      if (media.duration > 0 && Number.isFinite(media.duration)) {
        media.currentTime = media.duration;
        media.dispatchEvent(new Event('timeupdate'));
      }
      this.leaveEndOnPlay(media, postroll);
      media.dispatchEvent(new Event('ended'));
    };
    // hls.js leaves the content detached after a post-roll with CUE="ONCE", which is no longer in its schedule.
    queueMicrotask(() => {
      if (session === this.session && this.adapter && !this.adapter.media) this.adapter.attachMedia(media);
    });
    const onDuration = () => {
      if (media.duration > 0) settle();
    };
    const timer = setTimeout(settle, POSTROLL_SETTLE_MS);
    media.addEventListener('durationchange', onDuration);
  }

  /**
   * After a post-roll hls.js still counts it as playing: it loads nothing and ignores the `<video>`'s position.
   * When the viewer plays again, hand it the position they chose, or the start. The `<video>` has no data then,
   * so a seek before that fires no `seeking` to act on.
   */
  private leaveEndOnPlay(media: HTMLMediaElement, postroll?: InterstitialStartedData['event']): void {
    const onPlay = () => {
      const { adapter } = this;
      const manager = adapter?.interstitialsManager;
      if (!adapter || media.ended) return;
      const time = media.currentTime < media.duration - 0.1 ? media.currentTime : 0;
      media.currentTime = time;
      if (!postroll || manager?.playingItem?.event !== postroll) {
        adapter.startLoad(time);
        return;
      }
      // Its X-RESTRICT no longer applies: it has been watched.
      const { restrictions } = postroll;
      postroll.restrictions = { skip: false, jump: false };
      manager.primary.currentTime = time;
      postroll.restrictions = restrictions;
      // It is due again at the end. hls.js marks it as played while leaving it.
      postroll.hasPlayed = false;
    };
    this.addMediaListener(media, 'play', onPlay, { once: true });
  }

  getAdapter<T = Hls>(): T | undefined {
    return this.adapter as T;
  }

  canPlay(source: MediaSource) {
    if (!this.HlsClass.isSupported()) return false;
    // MIME types are case-insensitive and may carry parameters (`; codecs="…"`).
    const type = source.type?.split(';')[0].trim().toLowerCase();
    if (type && HLS_MIME_TYPES.has(type)) return true;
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

    const autoStartLoad = this.hlsConfig.autoStartLoad ?? (ctx.media.autoplay || ctx.media.preload !== 'none');
    // Read before hls.js touches it: it disables remote playback under ManagedMediaSource.
    this.remotePlaybackDisabled = ctx.media.disableRemotePlayback;

    // As with a file, a position set on the player wins over the one in the address.
    const fragment = mediaFragment(ctx.activeSource?.src);
    this.fragmentEnd = fragment.end;
    this.fragmentStart =
      ctx.core.currentTime > 0 || this.hlsConfig.startPosition !== undefined ? undefined : fragment.start;
    this.adapter = new this.HlsClass({
      lowLatencyMode: true,
      backBufferLength: 90,
      renderTextTracksNatively: true,
      enableWebVTT: true,
      // Surface EXT-X-DATERANGE tags and ID3 frames as metadata TextTrack cues so
      // consumers can detect SCTE-35 splice points via the standard DOM cuechange API without
      // any engine-specific event coupling.
      enableDateRangeMetadataCues: true,
      enableID3MetadataCues: true,
      ...metadataTrackConfig(this.HlsClass),
      // hls.js would otherwise schedule in-stream interstitial ads on its own, outside the
      // player's controls and ads plugin. Opt in through the engine config.
      enableInterstitialPlayback: false,
      // hls.js 1.7 freezes on live streams when it appends an ad to the content's buffer and the resume point
      // is not at a segment boundary.
      interstitialAppendInPlace: false,
      ...(this.fragmentStart !== undefined && { startPosition: this.fragmentStart }),
      ...this.hlsConfig,
      autoStartLoad,
    });

    // Before loading starts, which fires MANIFEST_LOADING and MEDIA_ATTACHING at once.
    for (const e of Object.values(this.HlsClass.Events) as string[]) {
      this.onAdapterEvent(e, (...args: unknown[]) => {
        const data = args.length > 1 ? args[1] : args[0];
        ctx.events.emit(e, data);
      });
    }

    if (!autoStartLoad) this.ignoreStaleSeeks(ctx.media);
    this.adapter.loadSource(ctx.activeSource?.src || '');
    this.adapter.attachMedia(ctx.media);

    const onPlay = () => {
      this.wantsPlay = true;
      if (!this.ensurePlaybackOwnership(ctx)) return;
      this.maybeStartLoad(autoStartLoad);
    };

    const onPause = () => {
      this.wantsPlay = false;
      // hls.js runs loading itself around an interstitial, whose assets pause the video as they end.
      if (!autoStartLoad && this.adapter && !this.playingInterstitial) {
        if (ctx.media.seeking && this.outOfBuffer(ctx.media)) {
          this.loadingSeek = true;
          return;
        }
        this.adapter.stopLoad();
        this.startedLoad = false;
      }
    };

    this.addMediaListener(ctx.media, 'play', onPlay);
    this.addMediaListener(ctx.media, 'pause', onPause);
    if (!autoStartLoad) this.loadWhileSeekingPaused(ctx.media);
    const trackPosition = () => {
      // An emptied `<video>` reports 0.
      if (ctx.media.readyState === 0) return;
      this.position = ctx.media.currentTime;
      if (this.position > 0) this.fragmentStart = undefined;
    };
    const pauseAtFragmentEnd = () => {
      // The `<video>` may be playing an interstitial.
      if (this.fragmentEnd === undefined || this.playingInterstitial || ctx.media.readyState === 0) return;
      if (ctx.media.currentTime < this.fragmentEnd) return;
      this.fragmentEnd = undefined;
      if (!ctx.media.paused) ctx.surface.pause();
    };
    this.addMediaListener(ctx.media, 'timeupdate', trackPosition);
    this.addMediaListener(ctx.media, 'timeupdate', pauseAtFragmentEnd);
    this.addMediaListener(ctx.media, 'seeking', trackPosition);
    this.addMediaListener(ctx.media, 'playing', () => this.watchFrozenClock(ctx.media));
    this.addMediaListener(ctx.media, 'seeking', () => this.watchStuckSeek(ctx.media));
    this.addMediaListener(ctx.media, 'seeked', () => this.endSeekWatch());
    // The buffer outlasted the failure. The network may be back by now.
    this.addMediaListener(ctx.media, 'waiting', () => this.retryNetwork(ctx));

    // As with native media, a pause before there is anything to play calls `autoplay` off.
    let pausedMeanwhile = false;
    this.commands.push(
      ctx.events.on('cmd:startLoad', () => {
        this.maybeStartLoad(autoStartLoad);
      }),
      ctx.events.on('cmd:play', () => {
        pausedMeanwhile = false;
        this.retryNetwork(ctx);
      }),
      // While a source reloads the `<video>` is paused already, so this fires no `pause`.
      ctx.events.on('cmd:pause', () => {
        this.wantsPlay = false;
        pausedMeanwhile = true;
      })
    );

    this.onAdapterEvent(this.HlsClass.Events.MANIFEST_PARSED, () => ctx.events.emit('loadedmetadata'));
    let attached = false;
    this.onAdapterEvent(this.HlsClass.Events.MEDIA_ATTACHED, () => {
      this.addAirPlaySource(ctx.media, ctx.activeSource?.src);
      if (attached) {
        this.restorePlayback(ctx, autoStartLoad);
        return;
      }
      attached = true;
      if (ctx.media.autoplay && !pausedMeanwhile && this.canHandlePlayback(ctx)) this.autoplay(ctx);
    });
    // LEVEL_LOADED fires once per level load — keep `core.isLive` in sync.
    // Duration itself reaches the player via the native `durationchange` event
    // (bridged by bindMediaEvents) which updates `core.duration`.
    this.onAdapterEvent(this.HlsClass.Events.LEVEL_LOADED, (_: unknown, { details }: LevelLoadedData) => {
      this.setLive(ctx, details.live);
    });
    // LEVEL_UPDATED fires on every playlist refresh (frequent on live streams).
    // Keep its work minimal: only sync isLive and process EXT-X-DATERANGE SCTE-35
    // cues for the hybrid ad strategy.
    this.onAdapterEvent(this.HlsClass.Events.LEVEL_UPDATED, (_, { details }: LevelUpdatedData) => {
      this.setLive(ctx, details.live);
      if (this.onCue && details) this.emitScteCues(details);
    });
    this.core = ctx.core;
    this.bindInterstitials(ctx);
    this.onAdapterEvent(this.HlsClass.Events.SUBTITLE_TRACKS_UPDATED, () => ctx.events.emit('texttrack:listchange'));
    this.onAdapterEvent(this.HlsClass.Events.ERROR, (_: unknown, data: ErrorData) => {
      if (data.fatal) {
        switch (data.type) {
          case this.HlsClass.ErrorTypes.MEDIA_ERROR:
            if (!this.recoverMedia()) this.reportFailure(ctx);
            break;
          case this.HlsClass.ErrorTypes.NETWORK_ERROR:
            // hls.js has exhausted its retries (manifestLoadPolicy, playlistLoadPolicy,
            // fragLoadPolicy). Restarting here could loop; report it and leave the adapter
            // alive so that the next play() can go on, or an integrator call startLoad().
            this.networkFailed = true;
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

  /** hls.js loads nothing more after a fatal network error. Goes on from there, once per failure. */
  private retryNetwork(ctx: MediaEngineContext): void {
    const { adapter } = this;
    if (!this.networkFailed || !adapter || !this.canHandlePlayback(ctx)) return;
    this.networkFailed = false;
    // Leaves the error state. A `<video>` that was not paused fires no event for this play().
    ctx.events.emit('waiting');
    if (!adapter.levels?.length) adapter.loadSource(ctx.activeSource?.src || '');
    this.startedLoad = true;
    adapter.startLoad();
  }

  private setLive({ core, media, events }: MediaEngineContext, live: boolean): void {
    const changed = core.isLive !== live;
    core.isLive = live;
    // With `preload="none"` no media follows yet, and the UI would offer to seek a live stream until it plays.
    if (changed && media.readyState === 0) events.emit('durationchange');
  }

  /** Tries the next media error recovery step. False once both were used up. */
  private recoverMedia(sameSpot = false): boolean {
    const now = Date.now();
    const due = (last: number | null) => !last || (!sameSpot && now - last > ERROR_RECOVERY_THROTTLE_MS);
    if (due(this.attemptedErrorRecovery)) {
      this.attemptedErrorRecovery = now;
    } else if (due(this.recoverSwapAudioCodecTimestamp)) {
      this.recoverSwapAudioCodecTimestamp = now;
      this.adapter?.swapAudioCodec();
    } else {
      return false;
    }
    this.adapter?.recoverMediaError();
    return true;
  }

  /**
   * hls.js only logs a decode error of the `<video>`. The same spot may take longer than the throttle to load
   * and fail again, so it counts as a repeat however long that took.
   */
  private recoverDecodeError(media: HTMLMediaElement): boolean {
    // 3 = MediaError.MEDIA_ERR_DECODE
    if (!this.adapter || media.error?.code !== 3) return false;
    const last = this.decodeErrorAt;
    this.decodeErrorAt = media.currentTime;
    return this.recoverMedia(last !== null && Math.abs(media.currentTime - last) < SAME_SPOT_S);
  }

  /** Autoplays with sound where the browser allows it, muted otherwise. */
  private autoplay(ctx: MediaEngineContext): void {
    const session = this.session;
    const play = () => Promise.resolve(ctx.surface.play());
    play().catch((e: unknown) => {
      if ((e as Error | undefined)?.name !== 'NotAllowedError') return;
      if (session !== this.session || !this.canHandlePlayback(ctx)) return;
      ctx.surface.muted = true;
      play().catch(() => undefined);
    });
  }

  /**
   * Re-attaching (media error recovery, also when hls.js does it by itself) leaves the `<video>` paused, and ready
   * to autoplay again. Go on as before instead. hls.js handles playback itself while an interstitial plays.
   */
  private restorePlayback(ctx: MediaEngineContext, autoStartLoad: boolean): void {
    const { media } = ctx;
    if (this.playingInterstitial) return;
    const afterInterstitial = this.interstitialPlayed;
    this.interstitialPlayed = false;
    if (!this.wantsPlay) {
      if (media.autoplay) {
        media.autoplay = false;
        this.autoplayHeld = true;
      }
      // With loading stopped by a pause, hls.js would leave the `<video>` empty, at 0, until the next play.
      const stopped = !autoStartLoad && !this.startedLoad && media.readyState === 0;
      if (stopped && !afterInterstitial && this.position > 0) this.loadForSeek(this.position);
      return;
    }
    if (media.paused && this.canHandlePlayback(ctx)) Promise.resolve(ctx.surface.play()).catch(() => undefined);
  }

  private outOfBuffer({ buffered, currentTime }: HTMLMediaElement): boolean {
    for (let i = 0; i < buffered.length; i++) {
      if (currentTime >= buffered.start(i) && currentTime < buffered.end(i)) return false;
    }
    return true;
  }

  /**
   * WebKit's own HLS player opens the source first, and its events can arrive once hls.js has the emptied `<video>`.
   * hls.js would take their 0 for the position and never start its interstitial schedule, and the engine would load
   * despite `preload="none"`.
   */
  private ignoreStaleSeeks(media: HTMLMediaElement): void {
    const ignore = (e: Event) => {
      if (!this.startedLoad && media.readyState === 0) e.stopImmediatePropagation();
    };
    for (const type of ['seeking', 'seeked', 'timeupdate']) {
      this.addMediaListener(media, type, ignore, { capture: true });
    }
  }

  /** Loads while paused, until `seeked`. */
  private loadForSeek(time: number): void {
    this.loadingSeek = true;
    this.startedLoad = true;
    this.adapter?.startLoad(time);
  }

  /**
   * With loading stopped by a pause, a seek out of the buffer would never finish. Load until its frame is there,
   * also when the pause comes after the seek (see `onPause`).
   */
  private loadWhileSeekingPaused(media: HTMLMediaElement): void {
    this.addMediaListener(media, 'seeking', () => {
      if (!media.paused || this.startedLoad || this.playingInterstitial || !this.adapter) return;
      if (this.outOfBuffer(media)) this.loadForSeek(media.currentTime);
    });
    this.addMediaListener(media, 'seeked', () => {
      if (!this.loadingSeek) return;
      this.loadingSeek = false;
      if (!media.paused || this.playingInterstitial) return;
      this.adapter?.stopLoad();
      this.startedLoad = false;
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
    // A deferred start does not read `startPosition` from the config.
    if (this.fragmentStart !== undefined && !this.core?.currentTime) this.adapter.startLoad(this.fragmentStart);
    // hls.js places its interstitial schedule from the start position, which a bare startLoad() discards.
    else if (this.hlsConfig.enableInterstitialPlayback) this.adapter.startLoad(this.adapter.startPosition);
    else this.adapter.startLoad();
  }

  /**
   * Attach a separate hls.js instance to an arbitrary video element without
   * touching the main engine state. Intended for ad creatives that are HLS
   * streams — the caller owns the returned dispose function and must call it
   * when the ad ends (or on any teardown path). When hls.js gives up, the video
   * fires `error`, as it would for a file it cannot play.
   */
  attachMedia(video: HTMLVideoElement, src: string): () => void {
    const hls = new this.HlsClass({
      ...metadataTrackConfig(this.HlsClass),
      ...this.hlsConfig,
      // These are about the content.
      autoStartLoad: true,
      startPosition: -1,
      // An ad creative must not open ad breaks of its own.
      enableInterstitialPlayback: false,
    });
    let done = false;
    hls.on(this.HlsClass.Events.ERROR, (_, { fatal }) => {
      if (!fatal) return;
      // Deferred: the caller may dispose of hls.js, which must not happen while it is still dispatching.
      queueMicrotask(() => {
        if (done) return;
        done = true;
        video.dispatchEvent(new Event('error'));
      });
    });
    hls.loadSource(src);
    hls.attachMedia(video);
    return () => {
      done = true;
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
    this.playingInterstitial = null;
    this.assetPlayer = null;
    this.endHeld = false;
    this.core = null;
    this.seenCueIds.clear();
    this.cueStarts = { dateRange: [], cueOut: [] };
    this.wantsPlay = false;
    this.networkFailed = false;
    this.decodeErrorAt = null;
    this.loadingSeek = false;
    this.position = 0;
    this.interstitialPlayed = false;
    if (ctx && this.autoplayHeld) ctx.media.autoplay = true;
    this.autoplayHeld = false;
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
    this.endSeekWatch();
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
