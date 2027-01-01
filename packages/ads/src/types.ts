import type { EventBus, PluginContext } from '@openplayerjs/core';

// ─── Public event union ──────────────────────────────────────────────────────

export type AdsEvent =
  | 'ads:requested'
  | 'ads:break:start'
  | 'ads:break:end'
  | 'ads:ad:start'
  | 'ads:ad:end'
  | 'ads:loaded'
  | 'ads:impression'
  | 'ads:quartile'
  | 'ads:clickthrough'
  | 'ads:error'
  | 'ads:timeupdate'
  | 'ads:duration'
  | 'ads:allAdsCompleted'
  | 'ads:adblocker:ssai_fallback'
  | 'ads:skip'
  | 'ads:pause'
  | 'ads:resume'
  | 'ads:mute'
  | 'ads:unmute'
  | 'ads:volumeChange';

// ─── Internal VAST input ─────────────────────────────────────────────────────

export type VastInput =
  | { kind: 'url'; value: string; headers?: Record<string, string> }
  | { kind: 'xml'; value: string | XMLDocument | Element };

// ─── Break timing ────────────────────────────────────────────────────────────

export type BreakAt = 'preroll' | 'postroll' | number;

// ─── Caption types ───────────────────────────────────────────────────────────

export type VastClosedCaption = {
  type?: string;
  language?: string;
  fileURL?: string;
};

export type CaptionResource = {
  src: string;
  kind: 'captions' | 'subtitles';
  srclang?: string;
  label?: string;
  type?: string;
};

// ─── SCTE-35 cue types (CSAI + SSAI shared) ──────────────────────────────────

/** A SCTE-35 splice-out cue surfaced by an HLS (or DASH) engine. */
export type ScteOutCue = {
  id: string;
  /** The splice_info_section (hex or base64); empty for a bare `EXT-X-CUE-OUT`. */
  scte35Out: string;
  /** Seconds the break lasts; the content skips this far ahead after the ad. */
  plannedDuration?: number;
  startDate?: Date;
  /** Where the break starts on the media timeline. Without it the ad plays as soon as the cue arrives. */
  startTime?: number;
};

/**
 * Duck-typed interface for any engine that fires SCTE-35 cues.
 * Satisfied by `HlsMediaEngine` without importing that package.
 */
export type ScteSource = {
  onCue?: ((cue: ScteOutCue) => void) | undefined;
};

/** Playback position inside an HLS Interstitial asset (mirrors `HlsInterstitialProgress` in `@openplayerjs/hls`). */
export type InterstitialProgress = {
  currentTime: number;
  duration: number;
  breakTime: number;
  breakDuration: number;
};

/** What an engine reports while it plays an HLS Interstitial (mirrors `HlsInterstitialSignal`). */
export type InterstitialSignal =
  | {
      type: 'start';
      id: string;
      startTime: number;
      duration: number;
      assetCount: number;
      restrictions: { skip: boolean; jump: boolean };
    }
  | {
      type: 'asset:start';
      id: string;
      index: number;
      assetCount: number;
      uri: string;
      progress: () => InterstitialProgress;
    }
  | { type: 'asset:end'; id: string; index: number; progress: InterstitialProgress }
  | { type: 'asset:error'; id: string; index: number; message: string }
  | { type: 'end'; id: string; skipped?: boolean };

/** An engine that plays HLS Interstitials itself (`HlsMediaEngine` with `enableInterstitialPlayback: true`). */
export type InterstitialSource = {
  onInterstitial?: ((signal: InterstitialSignal) => void) | undefined;
};

// ─── Strategy abstraction ─────────────────────────────────────────────────────

/** Selects which ad delivery path AdsPlugin uses. */
export type AdDeliveryMode = 'csai' | 'ssai' | 'hybrid';

/**
 * Shared contract for CSAI, SSAI, and hybrid delivery strategies.
 * AdsPlugin is a thin dispatcher; the strategy owns all delivery-specific logic.
 */
export type AdSessionStrategy = {
  readonly mode: AdDeliveryMode;
  /** Called once when the plugin receives a PluginContext. */
  init(ctx: PluginContext, config: AdsPluginConfig): void;
  /** Mirror of PlayerPlugin.destroy — release all subscriptions and DOM state. */
  destroy(): void;
  /** Fetch and play a VAST/VMAP URL as an ad break. */
  playAds?(vastUrl: string): Promise<boolean>;
  /** Parse and play inline VAST XML as an ad break. */
  playAdsFromXml?(vastXml: string): Promise<boolean>;
  /** Return all midroll breaks whose cue point is at or before currentTime. */
  getDueMidrollBreaks?(currentTime: number): AdsBreakConfig[];
  /** Return the earliest unplayed midroll break at or before currentTime. */
  getDueMidrollBreak?(currentTime: number): AdsBreakConfig | undefined;
  /** Skip the currently playing ad. */
  requestSkip?(reason?: 'button' | 'close' | 'api'): void;
};

// ─── Public configuration ────────────────────────────────────────────────────

export type AdsSourceType = 'VAST' | 'VMAP' | 'NONLINEAR';

export type AdsSource = { type: AdsSourceType; src: string };

export type AdsBreakConfig = {
  id?: string;
  at: BreakAt;
  source?: AdsSource;
  sources?: AdsSource[];
  once?: boolean;
  timeOffset?: string;
};

/**
 * `limited` (default) runs verification scripts in a sandboxed iframe. `domain` is no longer supported by the
 * OM SDK, which treats it as `limited`. `full` runs them in your page with access to all of it: opt in only for
 * vendors you trust.
 */
export type OmidAccessMode = 'limited' | 'domain' | 'full';

export type OmidConfig = {
  accessMode?: OmidAccessMode;
  /**
   * URL that best represents the content of the page showing the ad, for verification vendors. Not sent unless
   * set; leave out anything personal (IAB's guidance).
   */
  contentUrl?: string;
};

// ─── Strategy sub-configs ─────────────────────────────────────────────────────

export type AdTagResolverContext = {
  /** Tag URL with targeting macros applied, before `requestInterceptor`. */
  url: string;
  breakId?: string;
  /** The break's timing; `'preroll'` for `playAds()`. */
  at: BreakAt;
  adType: AdsSourceType;
};

/** What to do when a VAST tag request cannot reach the ad server. */
export type AdBlockerFallbackConfig =
  /** Skip the break without an `ads:error`. */
  | { mode: 'skip' }
  /** Stop client-side ads and watch for SSAI cues for the rest of the session. */
  | { mode: 'ssai' }
  /** Replace the break schedule, e.g. with house ads, and play the first break now. */
  | { mode: 'custom'; breaks: AdsBreakConfig[] };

/** Options specific to CSAI (client-side ad insertion) delivery. */
export type CsaiAdConfig = {
  breaks?: AdsBreakConfig[];
  interceptPlayForPreroll?: boolean;
  autoPlayOnReady?: boolean;
  mountEl?: HTMLElement;
  mountSelector?: string;
  nonLinearContainer?: HTMLElement;
  nonLinearSelector?: string;
  companionContainer?: HTMLElement;
  companionSelector?: string;
  /**
   * Where companions with an `adSlotId` go, by that id: elements or CSS selectors. The others, and those of a slot
   * that is not listed, go to `companionContainer`. A companion wider than its slot is not shown.
   */
  companionSlots?: Record<string, HTMLElement | string>;
  allowNativeControls?: boolean;
  resumeContent?: boolean;
  preferredMediaTypes?: string[];
  breakTolerance?: number;
  adSourcesMode?: 'waterfall' | 'playlist';
  omid?: OmidConfig;
  labels?: { skip?: string; advertisement?: string; adEnded?: string; closeAd?: string };
  requestInterceptor?: (req: AdTagRequest) => AdTagRequest | null | Promise<AdTagRequest | null>;
  /** Replaces `{KEY}` macros in tag URLs; other entries are appended as query parameters. */
  targeting?: Record<string, string>;
  /** Publisher-provided ID: replaces `{USER_ID}`, else appended as `ppid`. */
  userId?: string | (() => string | Promise<string>);
  /** Returns the tag URL to fetch (e.g. after header bidding); `''` skips the request. */
  adTagResolver?: (ctx: AdTagResolverContext) => string | Promise<string>;
  adBlockerFallback?: AdBlockerFallbackConfig;
  /** Milliseconds to wait for the ad server's VAST response before giving up on the source (default 8000; 0: no limit). */
  adRequestTimeout?: number;
  /** Milliseconds for an ad's media file to load before it is abandoned with VAST error 402 (default 8000; 0: no limit). */
  mediaLoadTimeout?: number;
  /**
   * Mid-rolls the viewer seeks (or starts) past: `'all'` (default) plays every one, back to back;
   * `'last'` plays only the latest and marks the others played.
   */
  seekPastMidrolls?: 'all' | 'last';
  /** Longest a non-linear ad stays up when the tag suggests longer, in seconds (default 30). */
  nonLinearMaxDuration?: number;
  /** Longest a SIMID creative can keep a linear ad up after its media ends, in seconds (default 30; 0: no limit). */
  simidMaxExtension?: number;
  /**
   * Seconds a companion with `renderingMode="end-card"` covers the player after its video ad, unless the viewer closes
   * it before (default 10). `Infinity` leaves it to the viewer; `0` shows it beside the ad, like other companions.
   */
  endCardDuration?: number;
  eventSink?: (event: AdLifecycleEvent) => void;
};

/** A beacon point in SSAI client-side tracking metadata. */
export type SsaiTrackingEventName =
  'impression' | 'start' | 'firstQuartile' | 'midpoint' | 'thirdQuartile' | 'complete' | 'breakStart' | 'breakEnd';

export type SsaiTrackingEvent = {
  event: SsaiTrackingEventName;
  beaconUrls: string[];
  /** Media-timeline seconds; overrides the time derived from `event` and the ad's (or avail's) span. */
  startTime?: number;
};

export type SsaiTrackedAd = {
  id?: string;
  /** Media-timeline seconds (`media.currentTime`). */
  startTime: number;
  duration: number;
  trackingEvents: SsaiTrackingEvent[];
};

export type SsaiAvail = {
  id: string;
  /** Media-timeline seconds (`media.currentTime`). */
  startTime: number;
  duration: number;
  ads: SsaiTrackedAd[];
  /** Break-level beacons (`breakStart`, `breakEnd`). */
  trackingEvents?: SsaiTrackingEvent[];
};

/** Vendor-neutral client-side tracking metadata for a stitched session. */
export type SsaiAvailList = { avails: SsaiAvail[] };

/**
 * Client-side beaconing for SSAI. The plugin loads the tracking metadata for each source and fires
 * each event's `beaconUrls` as playback crosses its time. Give `url` (returns `SsaiAvailList` JSON)
 * or `fetch` (maps a vendor response to it); `fetch` wins when both are set.
 */
export type SsaiTrackingConfig = {
  /** Tracking metadata URL, or a function of the content source; `''` skips the request. */
  url?: string | ((ctx: { src: string }) => string);
  fetch?: (ctx: { src: string }) => Promise<SsaiAvailList>;
  /** Seconds between re-fetches for live streams (default 0: fetch once per source). */
  refreshInterval?: number;
};

/** Options specific to SSAI (server-side ad stitching) delivery. */
export type SsaiAdConfig = {
  eventSink?: (event: AdLifecycleEvent) => void;
  /** Opt-in client-side ad-server beacons. */
  tracking?: SsaiTrackingConfig;
};

/**
 * Options for CSAI + SCTE-35 hybrid delivery.
 * Inherits all CSAI options; `scteSource` and `resolveScteUrl` are required
 * (the hybrid bridge only activates when both are provided).
 */
export type HybridAdConfig = CsaiAdConfig & {
  scteSource: ScteSource;
  resolveScteUrl: (cue: ScteOutCue) => string | null | undefined | Promise<string | null | undefined>;
};

// ─── Top-level plugin config ──────────────────────────────────────────────────

export type AdsPluginConfig = {
  /** Ad sources to play at the top level (VAST/VMAP/NONLINEAR). */
  sources?: AdsSource | AdsSource[];
  /** Enable verbose debug logging. */
  debug?: boolean;
  /**
   * 'csai' (default) — client-side ad insertion: plugin fetches VAST/VMAP
   *   and renders an ad <video> element. Ad blockers can intercept requests.
   *
   * 'ssai' — server-side ad stitching: ads are baked into the HLS/DASH stream.
   *   No VAST fetch; ad boundaries detected via SCTE-35 TextTrack cues.
   *
   * 'hybrid' — CSAI triggered by SCTE-35 OUT cues from the engine. Provide
   *   `hybrid.scteSource` and `hybrid.resolveScteUrl` (or the flat aliases).
   */
  adDelivery?: AdDeliveryMode;

  /**
   * CSAI-specific options. When provided, fields here take precedence over
   * their flat top-level equivalents (kept for backward compatibility).
   */
  csai?: CsaiAdConfig;

  /** SSAI-specific options. */
  ssai?: SsaiAdConfig;

  /**
   * CSAI + SCTE-35 hybrid options. Use when `adDelivery` is `'hybrid'`.
   * `scteSource` and `resolveScteUrl` are required in this sub-config.
   */
  hybrid?: HybridAdConfig;

  // ── Flat CSAI fields (backward compatible; prefer csai.* when adding new) ─

  breaks?: AdsBreakConfig[];
  interceptPlayForPreroll?: boolean;
  autoPlayOnReady?: boolean;
  mountEl?: HTMLElement;
  mountSelector?: string;
  nonLinearContainer?: HTMLElement;
  nonLinearSelector?: string;
  companionContainer?: HTMLElement;
  companionSelector?: string;
  /**
   * Where companions with an `adSlotId` go, by that id: elements or CSS selectors. The others, and those of a slot
   * that is not listed, go to `companionContainer`. A companion wider than its slot is not shown.
   */
  companionSlots?: Record<string, HTMLElement | string>;
  allowNativeControls?: boolean;
  resumeContent?: boolean;
  preferredMediaTypes?: string[];
  breakTolerance?: number;
  adSourcesMode?: 'waterfall' | 'playlist';
  omid?: OmidConfig;
  labels?: { skip?: string; advertisement?: string; adEnded?: string; closeAd?: string };

  /** Optional interceptor called before every ad tag fetch. */
  requestInterceptor?: (req: AdTagRequest) => AdTagRequest | null | Promise<AdTagRequest | null>;
  /** Replaces `{KEY}` macros in tag URLs; other entries are appended as query parameters. */
  targeting?: Record<string, string>;
  /** Publisher-provided ID: replaces `{USER_ID}`, else appended as `ppid`. */
  userId?: string | (() => string | Promise<string>);
  /** Returns the tag URL to fetch (e.g. after header bidding); `''` skips the request. */
  adTagResolver?: (ctx: AdTagResolverContext) => string | Promise<string>;
  adBlockerFallback?: AdBlockerFallbackConfig;
  /** Milliseconds to wait for the ad server's VAST response before giving up on the source (default 8000; 0: no limit). */
  adRequestTimeout?: number;
  /** Milliseconds for an ad's media file to load before it is abandoned with VAST error 402 (default 8000; 0: no limit). */
  mediaLoadTimeout?: number;
  /**
   * Mid-rolls the viewer seeks (or starts) past: `'all'` (default) plays every one, back to back;
   * `'last'` plays only the latest and marks the others played.
   */
  seekPastMidrolls?: 'all' | 'last';
  /** Longest a non-linear ad stays up when the tag suggests longer, in seconds (default 30). */
  nonLinearMaxDuration?: number;
  /** Longest a SIMID creative can keep a linear ad up after its media ends, in seconds (default 30; 0: no limit). */
  simidMaxExtension?: number;
  /**
   * Seconds a companion with `renderingMode="end-card"` covers the player after its video ad, unless the viewer closes
   * it before (default 10). `Infinity` leaves it to the viewer; `0` shows it beside the ad, like other companions.
   */
  endCardDuration?: number;

  /** Optional sink for structured ad lifecycle events. */
  eventSink?: (event: AdLifecycleEvent) => void;

  // ── Flat SCTE-35 / hybrid fields (backward compat; prefer hybrid.*) ───────

  /** CSAI + SCTE-35 hybrid: duck-typed engine reference that exposes `onCue` */
  scteSource?: ScteSource;

  /** Called for every SCTE-35 OUT cue when `scteSource` is configured */
  resolveScteUrl?: (cue: ScteOutCue) => string | null | undefined | Promise<string | null | undefined>;
};

// ─── Internal media/creative types ──────────────────────────────────────────

/**
 * Objects parsed by `@dailymotion/vast-client` (Ad, Creative, MediaFile, CompanionAd,
 * NonLinearAd). The library does not re-export its per-object types from its package
 * entry, and these objects are accessed via many vendor-specific, deeply-nested,
 * alternately-named fields. Per the project's documented `any` exception for
 * "external library outputs with no shipped types", they are modelled as a single
 * aliased `any` so call sites stay readable without scattering `any` across the code.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type VastParsed = any;

export type NormalizedMediaFile = {
  type: string;
  fileURL: string;
  bitrate: number;
  width: number;
  height: number;
  raw: VastParsed;
};

export type PodAd = {
  creativeIndex?: number;
  ad: VastParsed;
  creative: VastParsed;
  mediaFile: NormalizedMediaFile;
  sequence?: number;
  skipOffset?: string;
  companions?: VastParsed[];
  nonLinears?: VastParsed[];
};

export type XmlNonLinearItem = {
  nonLinear: VastParsed;
  companions?: VastParsed[];
  /** The `<NonLinearAds>` it is in: elements that share one are alternatives. */
  creative?: Node | null;
};

export type AdVerification = {
  vendor: string;
  scriptUrl: string;
  params: string;
};

// ─── PluginBus ───────────────────────────────────────────────────────────────

export class PluginBus<E extends string> {
  constructor(
    private bus: EventBus,
    private onEmit?: (event: E, payload?: unknown) => void
  ) {}

  // `never` payload accepts a callback with any concrete payload type (contravariance).
  on(event: E, cb: (payload: never) => void) {
    return this.bus.on(event, cb);
  }

  emit(event: E, payload?: unknown) {
    // First: a listener may start another ad, which changes what `onEmit` would report this event under.
    this.onEmit?.(event, payload);
    this.bus.emit(event, payload);
  }
}

export type AdTagRequest = {
  url: string;
  /** Sent with the ad tag, but not with the tags of the wrappers it may return. */
  headers: Record<string, string>;
  /** 'vast' | 'vmap' — so the server can route by type */
  adType: 'vast' | 'vmap';
  /** The content source URL playing when this request is made */
  contentSrc?: string;
};

export type AdLifecycleEvent = {
  type: 'request' | 'impression' | 'quartile' | 'complete' | 'skip' | 'error';
  adId?: string;
  breakId?: string;
  contentSrc?: string;
  elapsedSec?: number;
  metadata?: Record<string, unknown>;
};
