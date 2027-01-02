import { VASTClient, VASTTracker } from '@dailymotion/vast-client';
import type { PluginContext } from '@openplayerjs/core';
import { getOverlayManager, setPlaybackHold } from '@openplayerjs/core';

import { AdDomManager } from '../ad-dom';
import {
  AdRequestTimeoutError,
  applyRequestMacros,
  firePixel,
  hasAdTagHooks,
  isBlockedRequest,
  isNetworkError,
  resolveAdTag,
  withTimeout,
} from '../ad-tag';
import type { RequestMacros } from '../ad-tag';
import { CaptionManager } from '../caption-manager';
import {
  AD_DURATION_TICK_MS,
  END_CARD_DURATION_S,
  AD_REQUEST_TIMEOUT_MS,
  MEDIA_LOAD_TIMEOUT_MS,
  NON_LINEAR_DISMISS_MAX_WAIT_S,
  NON_LINEAR_POLL_INTERVAL_MS,
  VIEWABLE_DISPLAY_MS,
  VIEWABLE_VIDEO_MS,
  SIMID_MAX_EXTENSION_S,
  COMPANION_ERRORS,
  SIMID_UNLOAD_TIMEOUT_MS,
} from '../constants';
import { OmidSession } from '../omid';
import { AdScheduler, getBreakIdFn } from '../schedule';
import { SIMID_STOP_CODE, SimidSession } from '../simid';
import type { SimidStopCode } from '../simid';
import type {
  AdBlockerFallbackConfig,
  AdDeliveryMode,
  AdLifecycleEvent,
  AdSessionStrategy,
  AdsBreakConfig,
  AdsEvent,
  AdsPluginConfig,
  AdsSource,
  AdsSourceType,
  BreakAt,
  CsaiAdConfig,
  OmidConfig,
  PodAd,
  ScteSource,
  VastInput,
  VastParsed,
} from '../types';
import { PluginBus } from '../types';
import {
  collectNonLinearCreatives,
  collectNonLinearFromXml,
  bySequence,
  sequenceOf,
  collectPodAds,
  collectPodAdsFromXml,
  collectUnplayableLinearAds,
  computeSkipAtSeconds,
  extractAdVerifications,
  mayStretch,
  sortAdVerifications,
  extractSimidNonLinear,
  extractSimidUrl,
  findAdElement,
  getVastXmlText,
  type MediaFileEnv,
  toXmlDocument,
  pickNonLinearItems,
} from '../vast-parser';
import { watchViewability } from '../viewability';

/** How close to the end, in seconds, still counts as the end. */
const END_TOLERANCE_S = 0.5;

type BreakMeta = {
  kind: 'preroll' | 'midroll' | 'postroll' | 'auto' | 'manual';
  id: string;
  sourceType?: AdsSourceType;
};

/** Another ad started while this one's VAST was loading. */
class AdAlreadyPlayingError extends Error {}

/**
 * The break's raw VAST XML, fetched lazily for the fallbacks vast-client's parse can't
 * cover (non-linear creatives, SIMID/OMID extensions). Best-effort: a failed load leaves
 * `doc` null and is retried on the next `load()`.
 */
class RawVastDoc {
  doc: XMLDocument | null = null;

  constructor(
    private readonly fetchText: () => Promise<string>,
    private readonly build: (xmlText: string) => XMLDocument | null
  ) {}

  async load(): Promise<XMLDocument | null> {
    if (this.doc) return this.doc;
    try {
      this.doc = this.build(await this.fetchText());
    } catch {
      this.doc = null;
    }
    return this.doc;
  }
}

/** The limits a VMAP sets on the response to a break's tag. */
/** What a VMAP `error` tracker gets: the VAST code of the ad that failed, or VMAP's own for a failed request. */
const BREAK_ERROR_CODES: Record<string, number> = {
  media_error: 405,
  media_timeout: 402,
  required_companion: 602,
  timeout: 1007,
};
const VMAP_RETRIEVAL_ERROR = 1008;

type ResponseLimits = { singleAd: boolean; noWrappers: boolean; nonLinearOnly: boolean };

type PlayBreakOptions = {
  suppressResumeOnError?: boolean;
  suppressResumeOnSuccess?: boolean;
  limits?: ResponseLimits;
};

/** What vast-client's parser reports of one request (`VAST-resolving` and `VAST-resolved`). */
type VastRequestEvent = { wrapperDepth: number; wrapperChainId: number; rawXml?: string; wrapperAd?: VastParsed };

/** Follows one request through vast-client, which keeps to itself what it knows until all of it has settled. */
class VastRequest {
  /** The response to the tag itself, for the raw-XML fallbacks. */
  responseText?: string;
  /** That one, and those of the wrappers after it. */
  readonly responses: string[] = [];
  /** Per chain of wrappers, those followed so far, while the last one's tag has not answered. */
  private waiting = new Map<number, VastParsed[]>();
  private chains = new Map<number, VastParsed[]>();
  /** Those of the tag. vast-client holds on to this object and sends what is in it with every request. */
  private headers: Record<string, string> = {};

  constructor(client: VastParsed, applyMacros: (url: string) => string) {
    const parser = client.getParser();
    client.addURLTemplateFilter(applyMacros);
    parser.on('VAST-resolving', ({ wrapperAd, wrapperChainId }: VastRequestEvent) => {
      if (!wrapperAd) return;
      const chain = [...(this.chains.get(wrapperChainId) ?? []), wrapperAd];
      this.chains.set(wrapperChainId, chain);
      this.waiting.set(wrapperChainId, chain);
    });
    parser.on('VAST-resolved', ({ wrapperDepth, wrapperChainId, rawXml }: VastRequestEvent) => {
      if (rawXml) this.responses.push(rawXml);
      if (wrapperDepth === 0) {
        this.responseText = rawXml;
        // They may hold a token, and wrappers lead to other companies.
        for (const name of Object.keys(this.headers)) delete this.headers[name];
      } else this.waiting.delete(wrapperChainId);
    });
  }

  /** The options for vast-client to send `headers` with the tag, and only with it. */
  withHeaders(headers?: Record<string, string>): { fetchOptions?: RequestInit } {
    if (!headers) return {};
    this.headers = { ...headers };
    return { fetchOptions: { headers: this.headers } };
  }

  /** VAST 301, for the wrappers whose tag did not answer in time. */
  timedOut(): void {
    for (const ad of [...this.waiting.values()].flat()) {
      // Emptied, or vast-client reports it again when the request fails in the end.
      for (const url of (ad.errorURLTemplates as string[] | undefined)?.splice(0) ?? []) firePixel(url, 301);
    }
    this.waiting.clear();
  }
}

class NoPlayableAdsError extends Error {
  /** `reported`: the ads there were have each had their own error sent. */
  constructor(readonly reported: boolean) {
    super('No playable ads found in VAST response');
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** An inline VAST input (XML string, document or element) as an XMLDocument. */
function inlineVastToXmlDocument(value: string | XMLDocument | Element): XMLDocument {
  if (typeof value === 'string') return toXmlDocument(value);
  if (value instanceof XMLDocument) return value;
  return toXmlDocument(new XMLSerializer().serializeToString(value));
}

// ─── Normalized internal config ───────────────────────────────────────────────

export type NormalizedCsaiConfig = {
  sources: AdsSource[];
  breaks: AdsBreakConfig[];
  interceptPlayForPreroll: boolean;
  autoPlayOnReady: boolean;
  allowNativeControls: boolean;
  resumeContent: boolean;
  preferredMediaTypes: string[];
  debug: boolean;
  breakTolerance: number;
  adSourcesMode: 'waterfall' | 'playlist';
  omid: OmidConfig;
  labels: { skip?: string; advertisement?: string; adEnded?: string };
  adDelivery: AdDeliveryMode;
  mountEl?: HTMLElement;
  mountSelector?: string;
  nonLinearContainer?: HTMLElement;
  nonLinearSelector?: string;
  companionContainer?: HTMLElement;
  companionSelector?: string;
  companionSlots?: AdsPluginConfig['companionSlots'];
  requestInterceptor?: AdsPluginConfig['requestInterceptor'];
  eventSink?: AdsPluginConfig['eventSink'];
  scteSource?: ScteSource;
  resolveScteUrl?: AdsPluginConfig['resolveScteUrl'];
  targeting?: AdsPluginConfig['targeting'];
  userId?: AdsPluginConfig['userId'];
  adTagResolver?: AdsPluginConfig['adTagResolver'];
  adBlockerFallback?: AdBlockerFallbackConfig;
  adRequestTimeout: number;
  mediaLoadTimeout: number;
  seekPastMidrolls: 'all' | 'last';
  nonLinearMaxDuration: number;
  simidMaxExtension: number;
  endCardDuration: number;
};

/** Merge flat top-level fields with the `csai` and, for hybrid delivery, `hybrid` sub-configs (the later wins). */
function normalizeCsaiConfig(config: AdsPluginConfig): NormalizedCsaiConfig {
  const hybrid = config.adDelivery === undefined || config.adDelivery === 'hybrid' ? config.hybrid : undefined;
  const merged: AdsPluginConfig & CsaiAdConfig = { ...config, ...config.csai, ...hybrid };

  const sources = normalizeSources(merged);
  const breaks = merged.breaks ?? [];
  const hasExplicitPreroll = breaks.some(
    (b) => b.at === 'preroll' && (b.source?.src || (Array.isArray(b.sources) && b.sources.some((s) => s?.src)))
  );
  const hasSourceVastOrVmap = sources.some((s) => s.type === 'VAST' || s.type === 'VMAP' || s.type === 'NONLINEAR');

  return {
    allowNativeControls: merged.allowNativeControls ?? false,
    resumeContent: merged.resumeContent ?? true,
    preferredMediaTypes: merged.preferredMediaTypes || [
      'video/mp4',
      'video/webm',
      'application/vnd.apple.mpegurl',
      'application/x-mpegURL',
    ],
    debug: config.debug ?? false,
    breakTolerance: merged.breakTolerance ?? 0.25,
    sources,
    breaks,
    interceptPlayForPreroll: merged.interceptPlayForPreroll ?? (Boolean(hasExplicitPreroll) || hasSourceVastOrVmap),
    autoPlayOnReady: merged.autoPlayOnReady || false,
    mountEl: merged.mountEl,
    mountSelector: merged.mountSelector,
    nonLinearContainer: merged.nonLinearContainer,
    nonLinearSelector: merged.nonLinearSelector,
    companionContainer: merged.companionContainer,
    companionSelector: merged.companionSelector,
    companionSlots: merged.companionSlots,
    adSourcesMode: merged.adSourcesMode ?? 'waterfall',
    omid: merged.omid ?? {},
    labels: merged.labels ?? {},
    adDelivery: config.adDelivery ?? 'csai',
    requestInterceptor: merged.requestInterceptor,
    eventSink: merged.eventSink,
    scteSource: config.hybrid?.scteSource,
    resolveScteUrl: config.hybrid?.resolveScteUrl,
    targeting: merged.targeting,
    userId: merged.userId,
    adTagResolver: merged.adTagResolver,
    adBlockerFallback: merged.adBlockerFallback,
    adRequestTimeout: merged.adRequestTimeout ?? AD_REQUEST_TIMEOUT_MS,
    mediaLoadTimeout: merged.mediaLoadTimeout ?? MEDIA_LOAD_TIMEOUT_MS,
    seekPastMidrolls: merged.seekPastMidrolls ?? 'all',
    nonLinearMaxDuration: merged.nonLinearMaxDuration ?? NON_LINEAR_DISMISS_MAX_WAIT_S,
    endCardDuration: merged.endCardDuration ?? END_CARD_DURATION_S,
    simidMaxExtension: merged.simidMaxExtension ?? SIMID_MAX_EXTENSION_S,
  };
}

function normalizeSources(cfg: AdsPluginConfig): AdsSource[] {
  const list: AdsSource[] = [];
  const raw = cfg.sources ? (Array.isArray(cfg.sources) ? cfg.sources : [cfg.sources]) : [];
  raw.forEach((s) => {
    if (!s || typeof s.src !== 'string') return;
    const src = s.src.trim();
    if (!src) return;
    const type = s.type as AdsSourceType;
    if (type === 'VAST' || type === 'VMAP' || type === 'NONLINEAR') list.push({ type, src });
  });
  return list;
}

// ─── CsaiAdStrategy ───────────────────────────────────────────────────────────

/** Whether a wrapper blocks a category of the ad (VAST 4.3 §3.19.2). */
function hasBlockedCategory(ad: VastParsed): boolean {
  type Category = { authority?: string | null; value?: string };
  const codes = (c: Category) => (c.value ?? '').split(/[\s,]+/).filter(Boolean);
  const blocked: Category[] = ad?.blockedAdCategories ?? [];
  const categories: Category[] = ad?.categories ?? [];
  return blocked.some((b) =>
    categories.some(
      (c) =>
        (!b.authority || !c.authority || b.authority === c.authority) &&
        codes(b).some((code) => codes(c).includes(code))
    )
  );
}

/**
 * VAST companions come as their own creative, beside the linear or non-linear one. vast-client puts those of the
 * wrappers first, the outermost before all; the closest to the ad wins (VAST 4.3 §2.3.5.2).
 */
function companionCreativeOf(ad: VastParsed): VastParsed | undefined {
  const creatives: VastParsed[] = ad?.creatives ?? [];
  const isCompanion = (c: VastParsed) => c?.type === 'companion' && !!c.variations?.length;
  const own = creatives.slice(creatives.findIndex((c) => c?.type !== 'companion')).find(isCompanion);
  return own ?? creatives.filter(isCompanion).pop();
}

/**
 * Client-side ad insertion strategy.
 *
 * Owns all CSAI-specific logic: scheduling, VAST fetching, ad video rendering,
 * tracking, OMID/SIMID sessions, and break lifecycle management.
 *
 * `HybridAdStrategy` extends this class and adds SCTE-35 cue bridging on top.
 */
export class CsaiAdStrategy implements AdSessionStrategy {
  readonly mode: AdDeliveryMode = 'csai';

  // ── Internal state (/** @internal */ for AdsPlugin delegate access) ─────

  /** @internal */ ctx!: PluginContext;
  /** @internal */ bus!: PluginBus<AdsEvent>;
  /** @internal */ cfg!: NormalizedCsaiConfig;
  /** @internal */ scheduler!: AdScheduler;
  /** @internal */ captionMgr!: CaptionManager;
  /** @internal */ _dom?: AdDomManager;

  private overlayId = 'ads';
  /** @internal */ overlay!: HTMLDivElement;
  /** Tells screen readers about ads. Beside the overlay, which is emptied and hidden between ads. */
  private announcer?: HTMLElement;
  /** @internal */ adVideo?: HTMLVideoElement;
  private adEndPromise: Promise<void> | null = null;
  private adEngineDetach?: () => void;

  private currentBreakMeta?: { kind: string; id: string };
  /** @internal */ vastClient: VastParsed;
  /** @internal */ tracker?: VastParsed;
  private _lastCreative: VastParsed;
  private adId?: string;
  /** The break `eventSink` reports on; `clean` until one of its ads is skipped or fails. */
  private sinkBreak?: { id: string; clean: boolean };
  /** Bumped by `source:set` and `destroy()`: work started for an earlier source stops at its next `await`. */
  private sourceGeneration = 0;
  /** Bumped by `clearSession()`, so that an ad's delayed cleanup leaves its successor alone. */
  private sessionGeneration = 0;
  /** Settles the playing ad's promise without ending the ad. Set while an ad's media is mounted. */
  private abortAd?: () => void;

  /** @internal */ globalUnsubs: (() => void)[] = [];
  /** @internal */ sessionUnsubs: (() => void)[] = [];
  /** Settles when the non-linear ads of the break that is starting are gone. */
  private nonLinearGone?: Promise<void>;
  /** Per tracker of a non-linear ad on screen, what to do when it goes. */
  private readonly overlayEnds = new Map<VastParsed, () => void>();

  /** @internal */ active = false;
  /** @internal */ resumeAfter = false;
  private contentMedia?: HTMLMediaElement;
  private contentHadControls = false;
  private startingBreak = false;
  private startingBreakAt?: BreakAt;
  private houseAdsActive = false;
  private clientAdsBlocked = false;
  private userPlayIntent = false;
  /**
   * Ads keep the content paused: a pre-roll that is loading, or a linear ad and the breaks of its group still to
   * come. Cleared before the content is resumed.
   */
  private contentHeld = false;
  /** The viewer's play was held until the VMAP response. */
  private playAwaitsVmap = false;
  /** Requests for ads under way, for the current source. */
  private requests = 0;
  /** Paused while ads load: what plays next, an ad or the content, starts paused. Playing takes it back. */
  private pausedWhileLoading = false;
  /** The content was paused already when ads began to load, so a `pause` event that arrives now is about that. */
  private pausedBefore = false;
  /** `cmd:play` and `cmd:pause` that ads send are not the viewer's. */
  private commanding = false;
  /** The mounted ad showed its first frame. */
  private adStarted = false;
  /** The mounted ad's media failed before its first frame. */
  private adFailed = false;
  /** The content ended while a break was loading or playing: its post-rolls come after that break. */
  private endedDuringBreak = false;
  /** The content of the current source has played, so that a pre-roll would come too late. */
  private contentPlayed = false;
  /** The break started last, whose VMAP hears of each error of its ads. */
  private trackedBreak?: { config: AdsBreakConfig; id: string };
  /** For the `ads:error` being sent, when its `reason` does not tell: a code, or `null` when VMAP knows already. */
  private errorCode?: number | null;
  private contentEnded?: () => void;
  /** The source `autoPlayOnReady` already ran for. */
  private autoPlayedGeneration = -1;
  /** @internal */ forcedMuteUntilInteraction = false;
  private syncingVolume = false;
  /** The ad that the player itself muted, until its `volumechange`: nobody muted that ad. */
  private mutedByPlayer?: HTMLVideoElement;

  /**
   * @internal
   * Dispatch proxies — AdsPlugin replaces these after init() so that
   * `jest.spyOn(plugin, 'startBreak')` etc. can intercept scheduler calls.
   */
  _dispatchStartBreak!: (
    b: AdsBreakConfig,
    kind: 'preroll' | 'midroll' | 'postroll' | 'auto',
    opts?: { suppressResume?: boolean; nested?: boolean }
  ) => Promise<boolean>;
  _dispatchStartBreakGroup!: (
    breaks: AdsBreakConfig[],
    kind: 'preroll' | 'midroll' | 'postroll' | 'auto'
  ) => Promise<void>;
  _dispatchPlayBreakFromVast!: (
    input: VastInput,
    meta: { kind: 'preroll' | 'midroll' | 'postroll' | 'auto' | 'manual'; id: string; sourceType?: AdsSourceType },
    opts?: PlayBreakOptions
  ) => Promise<boolean>;
  _dispatchGetVastXmlText!: (input: VastInput) => Promise<string>;
  _dispatchBuildParsedForNonLinear!: (xmlText: string) => XMLDocument | null;
  _dispatchMountAdVideo!: (
    contentMedia: HTMLMediaElement,
    mediaFile: { fileURL: string; type?: string; raw: VastParsed },
    creative?: VastParsed
  ) => void;
  _dispatchStartAdPlayback!: () => void;

  private simidSession?: SimidSession;
  private simidAdSkipped = false;
  /** The `adStopped` code the playing ad's creative gets when the ad ends without a skip. */
  private simidStopCode: SimidStopCode = SIMID_STOP_CODE.MEDIA_PLAYBACK_COMPLETE;
  /**
   * The playing ad's duration as its SIMID creative set it (`requestChangeAdDuration`): seconds, or
   * -2 for unknown, when the ad lasts until the creative's `requestStop`. Once the media ends inside
   * that duration, `mediaEndedAt`/`mediaDuration` are set and a timer runs the rest of the countdown.
   */
  private adDurationChange?: {
    duration: number;
    mediaEndedAt?: number;
    mediaDuration?: number;
    pausedAt?: number;
    pausedByCreative?: boolean;
    /** Who asked for a pause after the media's end but before its `ended` event, when the hold starts. */
    pauseOnHold?: 'creative' | 'viewer';
    /** When `simidMaxExtension` runs out. */
    limitAt?: number;
    timer?: ReturnType<typeof setInterval>;
  };
  /** Ends the playing ad now, whatever its media is doing. Set while an ad's media is mounted. */
  private endAd?: () => void;
  /** SIMID creatives of the non-linear ads on screen; told the ad stopped before they are removed. */
  private nonLinearSimid: { session: SimidSession; iframe: HTMLIFrameElement }[] = [];
  /** Set while a non-linear ad is expanded; collapses it, telling the creative. */
  private nonLinearExpanded?: () => void;
  private omidSession?: OmidSession;
  /** The media of the ad played, to its end or as far as its creative wanted: it did not fail. */
  private adPlayedOut = false;
  /** Of the break that plays. */
  private vastRequest?: VastRequest;
  /**
   * Whether playback (an ad or the content, whichever came first) started from the viewer, for OMID's
   * `isAutoPlay`. Mid-rolls inherit it; a new source clears it.
   */
  private playbackStartedByUser?: boolean;

  // ─── AdSessionStrategy ────────────────────────────────────────────────────

  init(ctx: PluginContext, config: AdsPluginConfig): void {
    this.ctx = ctx;
    this.cfg = normalizeCsaiConfig(config);
    this.bus = new PluginBus<AdsEvent>(ctx.events, (event, payload) => this.reportToSink(event, payload));
    this.vastClient = new VASTClient();

    this.overlay = document.createElement('div');
    this.overlay.className = 'op-ads';
    this.overlay.style.display = 'none';

    this.scheduler = new AdScheduler(this.cfg, ctx, this.warn.bind(this), (err, src) => this.onVmapError(err, src));
    this.scheduler.requestTimeout = this.cfg.adRequestTimeout;

    this.captionMgr = new CaptionManager();
    this.dom = new AdDomManager(
      this.overlay,
      this.cfg,
      () => this.adVideo,
      () => this.tracker,
      () => this.requestSkip('button')
    );

    const playsContent = () => !this.active && !(ctx.core.surface ?? ctx.core.media).paused;
    this.contentPlayed = playsContent();

    this.globalUnsubs.push(
      ctx.events.on('source:set', (src) => {
        this.abandonWork();
        this.contentPlayed = false;
        this.scheduler.reset();
        this.startingBreak = false;
        this.houseAdsActive = false;
        this.clearSession();
        this.active = false;
        this.contentMedia = undefined;
        this.contentHadControls = false;
        this.overlay.style.display = 'none';
        this.ctx.leases.release('playback', 'ads');
        try {
          getOverlayManager(this.ctx.core).deactivate(this.overlayId);
        } catch {
          /* ignore */
        }
        this.userPlayIntent = false;
        this.playAwaitsVmap = false;
        this.requests = 0;
        this.pausedWhileLoading = false;
        this.captionMgr.forgetActiveCaptionTrack();
        this.playbackStartedByUser = undefined;
        // Without a source, no ads are needed until something plays.
        this.scheduler.rebuild(src === '');
      }),
      ctx.events.on('playing', () => {
        if (playsContent()) this.contentPlayed = true;
        if (!this.active) this.playbackStartedByUser ??= !!ctx.core.userInteracted;
      })
    );

    // Default proxies point to own methods; AdsPlugin overrides these after init()
    // so that jest.spyOn(plugin, 'startBreak') etc. intercept scheduler-initiated calls.
    this._dispatchStartBreak = (b, kind, opts) => this.startBreak(b, kind, opts);
    this._dispatchStartBreakGroup = (breaks, kind) => this.startBreakGroup(breaks, kind);
    this._dispatchPlayBreakFromVast = (input, meta, opts) => this.playBreakFromVast(input, meta, opts);
    this._dispatchGetVastXmlText = (input) => Promise.resolve(this.getVastXmlText(input));
    this._dispatchBuildParsedForNonLinear = (xmlText) => this.buildParsedForNonLinearFromXml(xmlText);
    this._dispatchMountAdVideo = (m, mf, c) => this.mountAdVideo(m, mf, c);
    this._dispatchStartAdPlayback = () => this.startAdPlayback();

    this.scheduler.rebuild();
    this.bindPauseWhileLoading();
    this.bindBreakScheduler();

    if (this.cfg.interceptPlayForPreroll) this.bindPrerollInterceptors();
    else this.bindDeferredVmap();
    if (this.cfg.autoPlayOnReady) {
      // `Core.load()` emits it before the engine attaches.
      this.globalUnsubs.push(ctx.events.on('loadstart', () => queueMicrotask(() => void this.autoPlayPrerolls())));
    }

    this.globalUnsubs.push(
      ctx.events.on('player:interacted', () => {
        this.forcedMuteUntilInteraction = false;
        if (this.active && this.adVideo) {
          try {
            this.adVideo.muted = ctx.core.muted;
            this.adVideo.volume = ctx.core.volume;
          } catch {
            /* ignore */
          }
        }
      })
    );
  }

  destroy(): void {
    // Content that an ad paused is resumed; otherwise its playback is left as it is.
    const busy = this.isBusy();
    this.abandonWork();
    this.finish({ resume: this.resumeAfter, suppressResume: !busy });
    for (const off of this.globalUnsubs) off();
    this.globalUnsubs = [];
    this.overlay?.remove();
    this.announcer?.remove();
  }

  private abandonWork(): void {
    this.endedDuringBreak = false;
    this.sourceGeneration++;
    this.contentHeld = false;
    if (this.announcer) this.announcer.textContent = '';
    this.abortAd?.();
  }

  /** Maps the `ads:*` events of client-side breaks to `eventSink` entries. */
  private reportToSink(event: AdsEvent, payload: unknown): void {
    if (event === 'ads:error') {
      const { reason = '', message } = (payload ?? {}) as { reason?: string; message?: string };
      const code = this.errorCode === undefined ? (BREAK_ERROR_CODES[reason] ?? 900) : this.errorCode;
      if (code !== null) this.trackBreakError(code, message ?? reason);
    }
    if (!this.cfg.eventSink) return;
    const p = (payload ?? {}) as {
      break?: { id: string } | null;
      breakId?: string;
      index?: number;
      quartile?: number;
      reason?: string;
      message?: string;
    };
    const brk = this.sinkBreak;
    const { media } = this.ctx.core;
    const base = { breakId: p.break?.id ?? p.breakId ?? brk?.id, contentSrc: media?.currentSrc || media?.src };
    let entry: AdLifecycleEvent | undefined;
    switch (event) {
      case 'ads:requested':
        entry = { type: 'request', ...base, metadata: { url: payload } };
        break;
      case 'ads:impression':
        entry = { type: 'impression', ...base, adId: this.adId, metadata: { index: p.index } };
        break;
      case 'ads:quartile':
        if (!p.quartile) return;
        entry = {
          type: 'quartile',
          ...base,
          adId: this.adId,
          elapsedSec: this.adVideo?.currentTime,
          metadata: { quartile: p.quartile },
        };
        break;
      case 'ads:skip':
        if (brk) brk.clean = false;
        entry = { type: 'skip', ...base, adId: this.adId, metadata: { reason: p.reason } };
        break;
      case 'ads:error': {
        const metadata = { reason: p.reason, message: p.message };
        if (p.reason === 'vmap_parse_failed') {
          entry = { type: 'error', contentSrc: base.contentSrc, metadata };
          break;
        }
        if (brk) brk.clean = false;
        entry = { type: 'error', ...base, metadata };
        break;
      }
      case 'ads:allAdsCompleted':
        if (brk?.clean) entry = { type: 'complete', ...base };
        break;
    }
    if (entry) this.sendToSink(entry);
  }

  private trackBreakError(code: number, message: string): void {
    const { config, id } = this.trackedBreak ?? {};
    // An ad started by the page is no part of the break before it.
    if (config && this.sinkBreak?.id === id) this.scheduler.trackBreak(config, 'error', { code, message });
  }

  private sendToSink(entry: AdLifecycleEvent): void {
    try {
      this.cfg.eventSink?.(entry);
    } catch (err) {
      this.warn('eventSink threw', err);
    }
  }

  /** @internal An SCTE-35 cue that never got as far as a break: `eventSink` gets the error under the cue's id. */
  reportCueError(id: string, error: unknown): void {
    const message = errorMessage(error);
    const { events, core } = this.ctx;
    // Not through `bus`: a listener may start an ad, and the error would be reported as that ad's.
    this.sendToSink({
      type: 'error',
      breakId: id,
      contentSrc: core.media?.currentSrc || core.media?.src,
      metadata: { message },
    });
    events.emit('ads:error', { message, error });
  }

  /** The error of a break that lost the player to another ad, whose `eventSink` state is left alone. */
  private reportBreakError(
    id: string,
    payload: { reason?: string; owner?: string; message?: string; error?: unknown }
  ) {
    const { events, core } = this.ctx;
    const { reason, message } = payload;
    this.sendToSink({
      type: 'error',
      breakId: id,
      contentSrc: core.media?.currentSrc || core.media?.src,
      metadata: { reason, message },
    });
    events.emit('ads:error', payload);
  }

  // ─── Screen reader announcements ──────────────────────────────────────────

  /** In the page before there is something to say: screen readers only report later changes. */
  private ensureAnnouncer(): void {
    if (!this.announcer) {
      this.announcer = document.createElement('div');
      this.announcer.className = 'op-ads__sr-announcer op-player__sr-only';
      this.announcer.setAttribute('role', 'status');
      this.announcer.setAttribute('aria-live', 'polite');
      this.announcer.setAttribute('aria-atomic', 'true');
    }
    const mount = this.overlay.parentElement;
    if (mount && this.announcer.parentElement !== mount) mount.appendChild(this.announcer);
  }

  private announce(what: 'advertisement' | 'adEnded'): void {
    if (!this.announcer) return;
    const fallback = what === 'adEnded' ? 'Advertisement ended' : 'Advertisement';
    this.announcer.textContent = this.cfg.labels?.[what] || fallback;
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  async playAds(vastUrl: string): Promise<boolean> {
    const sourceType = this.scheduler.inferSourceTypeForUrl(vastUrl);
    return this.playBreakFromVast({ kind: 'url', value: vastUrl }, { kind: 'manual', id: 'manual', sourceType });
  }

  async playAdsFromXml(vastXml: string): Promise<boolean> {
    return this.playBreakFromVast({ kind: 'xml', value: vastXml }, { kind: 'manual', id: 'manual' });
  }

  getDueMidrollBreaks(currentTime: number): AdsBreakConfig[] {
    return this.scheduler.getDueMidrollBreaks(currentTime);
  }

  /** What the ad `<video>` can play here, and how wide it renders. */
  private mediaFileEnv(): MediaFileEnv {
    const probe = document.createElement('video');
    const hls = this.ctx.core.getPlugin?.<{ canPlay(s: { src: string; type?: string }): boolean }>('hls-engine');
    const media = this.ctx.core.media;
    const width = (media?.clientWidth || 0) * (globalThis.devicePixelRatio || 1);
    return {
      canPlay: (type) =>
        probe.canPlayType(type) !== '' || (/mpegurl/i.test(type) && !!hls?.canPlay({ src: 'ad.m3u8', type })),
      targetWidth: width > 0 ? width : undefined,
    };
  }

  /** @internal Set by AdsPlugin: the `<video>` is showing an engine-played ad, so its clock and `ended` are not the content's. */
  contentSuspended: () => boolean = () => false;

  /** @internal Set by AdsPlugin: like `contentSuspended`, and also until the content is back at its own position. */
  contentClockSuspended: () => boolean = () => false;

  /** @internal An ad break is playing or about to. */
  isBusy(): boolean {
    return this.active || this.startingBreak;
  }

  /** @internal A pre-roll is due at the next play, or the VMAP that may have one is loading. */
  awaitsPreroll(): boolean {
    return this.playAwaitsVmap || (this.cfg.interceptPlayForPreroll && this.shouldInterceptPreroll());
  }

  getDueMidrollBreak(currentTime: number): AdsBreakConfig | undefined {
    return this.scheduler.getDueMidrollBreak(currentTime);
  }

  requestSkip(reason: 'button' | 'close' | 'api' = 'api'): boolean {
    if (!this.adVideo) return false;
    return this.dom.requestSkip(
      reason,
      this.adVideo,
      this.currentBreakMeta,
      (data) => {
        this.bus.emit('ads:skip', data);
        this.omidSession?.skipped();
        this.simidAdSkipped = true;
        this.cancelAdDurationChange();
      },
      this.log.bind(this)
    );
  }

  // ─── DOM accessor ─────────────────────────────────────────────────────────

  /** @internal */
  get dom(): AdDomManager {
    if (!this._dom) {
      const overlay = document.createElement('div');
      this._dom = new AdDomManager(
        overlay,
        this.cfg,
        () => this.adVideo,
        () => this.tracker,
        () => {}
      );
    }
    return this._dom;
  }

  /** @internal */
  set dom(v: AdDomManager) {
    this._dom = v;
  }

  // ─── Pausing while ads load ────────────────────────────────────────────────

  private command(name: 'cmd:play' | 'cmd:pause'): void {
    this.commanding = true;
    try {
      this.ctx.events.emit(name);
    } finally {
      this.commanding = false;
    }
  }

  private isLoadingAds(): boolean {
    // An ad that starts has no media yet for a pause to reach.
    return (!this.active || !this.adVideo) && (this.requests > 0 || this.startingBreak || this.playAwaitsVmap);
  }

  /** As with any media, the last play or pause before it has loaded decides whether it starts. */
  private bindPauseWhileLoading(): void {
    const { events, core } = this.ctx;
    const { media } = core;
    const onPlay = () => {
      if (!this.commanding) this.pausedWhileLoading = false;
    };
    const onPause = () => {
      if (!this.commanding && this.isLoadingAds()) this.pausedWhileLoading = true;
    };
    // From the page or native controls. Held content is paused by the ads themselves, and content pauses at its end.
    const onNativePause = () => {
      if (!this.contentHeld && !this.playAwaitsVmap && !this.pausedBefore && !media.ended) onPause();
    };
    // These events come late: media that is paused by now was paused after this play.
    const onNativePlay = () => {
      if (media.paused) return;
      this.pausedBefore = false;
      onPlay();
    };
    this.globalUnsubs.push(events.on('cmd:play', onPlay), events.on('cmd:pause', onPause));
    media.addEventListener('play', onNativePlay);
    media.addEventListener('pause', onNativePause);
    this.globalUnsubs.push(() => {
      media.removeEventListener('play', onNativePlay);
      media.removeEventListener('pause', onNativePause);
    });
    this.globalUnsubs.push(
      setPlaybackHold(core, () =>
        !this.active && (this.contentHeld || this.playAwaitsVmap) ? !this.pausedWhileLoading : undefined
      )
    );
  }

  // ─── Preroll interception ──────────────────────────────────────────────────

  private maybeStartDeferredVmap(): void {
    if (this.scheduler.pendingVmapSrc && !this.scheduler.vmapLoadPromise) {
      this.scheduler.vmapPending = true;
      const src = this.scheduler.pendingVmapSrc;
      this.scheduler.pendingVmapSrc = undefined;
      this.scheduler.vmapLoadPromise = this.scheduler.loadVmapAndMerge([...this.scheduler.resolvedBreaks], src);
    }
  }

  /** Without the pre-roll interceptors, which do it otherwise: mid-rolls and post-rolls need the schedule too. */
  private bindDeferredVmap(): void {
    const { events, core } = this.ctx;
    const onPlay = () => this.maybeStartDeferredVmap();
    this.globalUnsubs.push(events.on('cmd:play', onPlay));
    core.media.addEventListener('play', onPlay);
    this.globalUnsubs.push(() => core.media.removeEventListener('play', onPlay));
  }

  private async playPrerolls(generation: number): Promise<void> {
    this.userPlayIntent = !!this.ctx.core.userInteracted;
    let guard = 0;
    while (guard++ < 10 && generation === this.sourceGeneration) {
      const pre = this.scheduler.getPrerollBreak();
      if (!pre) break;
      this.contentHeld = true;
      await this._dispatchStartBreak(pre, 'preroll');
      if (generation === this.sourceGeneration) this.contentHeld = false;
    }
    if (generation === this.sourceGeneration) this.pausedWhileLoading = false;
  }

  /** `autoPlayOnReady`: plays the source's pre-rolls once it loads, without waiting for a play. */
  private async autoPlayPrerolls(): Promise<void> {
    const generation = this.sourceGeneration;
    // The engine bridges the media's own `loadstart` too.
    if (this.autoPlayedGeneration === generation) return;
    this.autoPlayedGeneration = generation;
    this.maybeStartDeferredVmap();
    if (this.scheduler.vmapLoadPromise) await this.scheduler.vmapLoadPromise.catch(() => undefined);
    if (generation !== this.sourceGeneration || !this.shouldInterceptPreroll()) return;
    await this.playPrerolls(generation);
  }

  private bindPrerollInterceptors(): void {
    const { events, core } = this.ctx;
    const media = core.media;

    const onPlayIntent = () => {
      if (!this.isBusy() && !this.contentClockSuspended())
        this.scheduler.contentPlays(media.currentTime || 0, media.ended);
      this.maybeStartDeferredVmap();
      const generation = this.sourceGeneration;
      const vmapWasPending = this.scheduler.vmapPending;
      const shouldInterceptNow = this.shouldInterceptPreroll();

      const held = this.contentHeld && !this.active;
      if (shouldInterceptNow || held || (vmapWasPending && !this.active && !this.startingBreak)) {
        if (vmapWasPending) this.playAwaitsVmap = true;
        try {
          media.pause();
        } catch {
          /* ignore */
        }
      }
      void (async () => {
        if (this.scheduler.vmapLoadPromise) await this.scheduler.vmapLoadPromise.catch(() => undefined);
        if (generation !== this.sourceGeneration) return;
        this.playAwaitsVmap = false;
        if (!this.shouldInterceptPreroll()) {
          if (vmapWasPending && !shouldInterceptNow && !this.active && !this.startingBreak) {
            if (!this.pausedWhileLoading) this.command('cmd:play');
            // Every play that waited for the schedule gets here in the same task.
            else queueMicrotask(() => (this.pausedWhileLoading = false));
          }
          return;
        }
        await this.playPrerolls(generation);
      })();
    };

    this.globalUnsubs.push(events.on('cmd:play', onPlayIntent));
    media.addEventListener('play', onPlayIntent, { capture: true });
    this.globalUnsubs.push(() => media.removeEventListener('play', onPlayIntent, { capture: true }));
  }

  /** @internal */ shouldInterceptPreroll(): boolean {
    const pre = this.scheduler.getPrerollBreak();
    if (!pre) return false;
    if (this.active || this.startingBreak || this.contentClockSuspended()) return false;
    const media = this.ctx.core.media;
    const t = media?.currentTime ?? 0;
    // A `once: false` preroll plays again when ended content is replayed; `getPrerollBreak` holds it until then.
    const repeats = pre.once === false;
    if (this.contentPlayed && t > 0.25 && !(repeats && media.ended)) return false;
    if (this.ctx.state.current === 'ended' && !repeats) return false;
    return true;
  }

  // ─── Break scheduler ───────────────────────────────────────────────────────

  private bindBreakScheduler(): void {
    const content = this.ctx.core.media;
    if (!content) return;

    const onTime = () => {
      if (this.active || this.startingBreak || this.contentClockSuspended()) return;
      const t = content.currentTime || 0;
      this.scheduler.contentAt(t);
      let due = this.scheduler.getDueMidrollBreaks(t);
      if (!due.length) return;
      const tol = this.cfg.breakTolerance ?? 0.25;
      if (this.cfg.seekPastMidrolls === 'last') due = this.skipPassedMidrolls(due, tol);
      const earliestBreak = due[0];
      const earliestAt = earliestBreak.at as number;
      const vmapOffset = earliestBreak.timeOffset;

      const group = vmapOffset
        ? this.scheduler.resolvedBreaks.filter(
            (b) =>
              typeof b.at === 'number' &&
              !this.scheduler.isSpent(b) &&
              b.timeOffset === vmapOffset &&
              Math.abs((b.at as number) - earliestAt) <= Math.max(1.0, tol)
          )
        : due.filter((b) => Math.abs((b.at as number) - earliestAt) <= tol);

      if (!group.length) return;
      if (group.length === 1) void this._dispatchStartBreak(group[0], 'midroll');
      else void this._dispatchStartBreakGroup(group, 'midroll');
    };
    content.addEventListener('timeupdate', onTime);
    this.globalUnsubs.push(() => content.removeEventListener('timeupdate', onTime));

    const onEnded = () => {
      if (this.contentSuspended()) return;
      if (this.active || this.startingBreak) {
        this.endedDuringBreak = true;
        return;
      }
      this.scheduler.contentEnded(content.currentTime || 0);
      const generation = this.sourceGeneration;
      void (async () => {
        if (this.scheduler.vmapLoadPromise) await this.scheduler.vmapLoadPromise.catch(() => undefined);
        while (!this.active && !this.startingBreak && generation === this.sourceGeneration) {
          const post = this.scheduler.getPostrollBreak();
          if (!post) break;
          await this._dispatchStartBreak(post, 'postroll');
        }
      })();
    };
    this.contentEnded = onEnded;
    content.addEventListener('ended', onEnded);
    this.globalUnsubs.push(() => content.removeEventListener('ended', onEnded));
  }

  /**
   * `seekPastMidrolls: 'last'`: of the mid-rolls already due (the viewer seeked or started past
   * them), keeps the latest cue point's group and marks the earlier ones played.
   */
  private skipPassedMidrolls(due: AdsBreakConfig[], tol: number): AdsBreakConfig[] {
    const latest = Math.max(...due.map((b) => b.at as number));
    const window = Math.max(1.0, tol);
    const keep: AdsBreakConfig[] = [];
    for (const b of due) {
      if ((b.at as number) >= latest - window) keep.push(b);
      else this.scheduler.markPlayed(b);
    }
    return keep;
  }

  /** The post-rolls of content that ended while another break was loading or playing. */
  private playPostrollsLeft(): void {
    if (!this.endedDuringBreak) return;
    this.endedDuringBreak = false;
    if (this.ctx.core.media.ended) this.contentEnded?.();
  }

  // ─── Break control ────────────────────────────────────────────────────────

  /** @internal Resolves to whether an ad played. */
  async startBreak(
    b: AdsBreakConfig,
    kind: 'preroll' | 'midroll' | 'postroll' | 'auto',
    opts?: { suppressResume?: boolean; nested?: boolean }
  ): Promise<boolean> {
    if (this.active || this.startingBreak || this.clientAdsBlocked) return false;
    const id = this.scheduler.getBreakId(b);
    if (this.scheduler.isSpent(b, id)) return false;
    let played = false;
    const generation = this.sourceGeneration;

    const limits = this.scheduler.responseLimits(b);
    const waterfallSources = b.sources?.filter((s) => s.type !== 'VMAP');
    if (waterfallSources && waterfallSources.length > 1) {
      this.scheduler.markPlayed(b);
      this.startingBreak = true;
      this.startingBreakAt = b.at;
      this.breakStarts(b, id, kind);
      try {
        for (let i = 0; i < waterfallSources.length; i++) {
          const src = waterfallSources[i];
          const isLastWaterfall = i === waterfallSources.length - 1;
          const input: VastInput = this.scheduler.isXmlString(src.src)
            ? { kind: 'xml', value: src.src }
            : { kind: 'url', value: src.src };
          played = await this._dispatchPlayBreakFromVast(
            input,
            { kind, id, sourceType: src.type as AdsSourceType },
            { suppressResumeOnError: !isLastWaterfall, suppressResumeOnSuccess: opts?.suppressResume }
          );
          if (played || generation !== this.sourceGeneration) break;
        }
      } finally {
        if (generation === this.sourceGeneration) this.startingBreak = false;
        this.breakEnds(b, id, kind);
      }
      if (!opts?.suppressResume && !opts?.nested) this.playPostrollsLeft();
      return played;
    }

    const { input, sourceType } = this.scheduler.getVastInputFromBreak(b);
    if (!input) return false;
    this.scheduler.markPlayed(b);
    this.startingBreak = true;
    this.startingBreakAt = b.at;
    this.breakStarts(b, id, kind);
    try {
      played = await this._dispatchPlayBreakFromVast(
        input,
        { kind, id, sourceType },
        { suppressResumeOnSuccess: opts?.suppressResume, ...(limits && { limits }) }
      );
    } finally {
      if (generation === this.sourceGeneration) this.startingBreak = false;
      this.breakEnds(b, id, kind);
    }
    if (!opts?.suppressResume && !opts?.nested) this.playPostrollsLeft();
    return played;
  }

  private breakStarts(b: AdsBreakConfig, id: string, kind: 'preroll' | 'midroll' | 'postroll' | 'auto'): void {
    this.trackedBreak = { config: b, id };
    this.nonLinearGone = undefined;
    this.scheduler.trackBreak(b, 'breakStart');
    this.bus.emit('ads:break:start', { id, kind, at: b.at });
  }

  private breakEnds(b: AdsBreakConfig, id: string, kind: 'preroll' | 'midroll' | 'postroll' | 'auto'): void {
    // A non-linear ad is still up; the content, and the breaks after this one, do not wait for it.
    const gone = this.nonLinearGone;
    this.nonLinearGone = undefined;
    if (gone) void gone.then(() => this.scheduler.trackBreak(b, 'breakEnd'));
    else this.scheduler.trackBreak(b, 'breakEnd');
    this.bus.emit('ads:break:end', { id, kind, at: b.at });
  }

  /** @internal */ async startBreakGroup(breaks: AdsBreakConfig[], kind: 'preroll' | 'midroll' | 'postroll' | 'auto') {
    let startedMain = false;
    const playable: AdsBreakConfig[] = [];
    const ids = new Set<string>();
    for (const b of breaks) {
      // The last break resumes the content, so one that `startBreak` would refuse can't be in the list.
      const id = this.scheduler.getBreakId(b);
      if (ids.has(id) || this.scheduler.isSpent(b, id)) continue;
      ids.add(id);
      if (kind === 'midroll') {
        const { input } = this.scheduler.getVastInputFromBreak(b);
        const url = input?.kind === 'url' ? input.value : '';
        const isBumper = /bumper/i.test(url) || /bumper/i.test(b.id || '');
        if (isBumper && startedMain) {
          this.scheduler.markPlayed(b);
          continue;
        }
        if (!isBumper) startedMain = true;
      }
      playable.push(b);
    }
    const houseAdsBefore = this.houseAdsActive;
    const generation = this.sourceGeneration;
    for (let i = 0; i < playable.length; i++) {
      await this._dispatchStartBreak(playable[i], kind, { suppressResume: i < playable.length - 1 });
      if (generation !== this.sourceGeneration) return;
      if (this.houseAdsActive && !houseAdsBefore && i < playable.length - 1) {
        // `adBlockerFallback: custom` replaced the schedule mid-group: the rest of the original
        // group is dropped, and the content resumes the house break held back for it.
        for (const rest of playable.slice(i + 1)) this.scheduler.markPlayed(rest);
        this.finishUnplayed({ kind, id: this.scheduler.getBreakId(playable[i]) });
        return;
      }
    }
  }

  // ─── Main ad playback ─────────────────────────────────────────────────────

  /** @internal */ async playBreakFromVast(
    input: VastInput,
    meta: { kind: 'preroll' | 'midroll' | 'postroll' | 'auto' | 'manual'; id: string; sourceType?: AdsSourceType },
    opts?: PlayBreakOptions
  ): Promise<boolean> {
    if (this.active || this.clientAdsBlocked) return false;

    this.dom.ensureOverlayMounted(this.ctx.core.media);
    this.ensureAnnouncer();
    const { media } = this.ctx.core;

    const generation = this.sourceGeneration;
    /** This break took the player; until then, an active ad is another one's. */
    let started = false;
    const anotherAdPlays = () => this.active && !started;
    // Called after every `await`: the catch below drops the break without touching the new source or ad.
    const assertCurrent = () => {
      if (generation !== this.sourceGeneration) throw new Error('The source changed');
      if (anotherAdPlays()) throw new AdAlreadyPlayingError();
    };
    if (this.requests++ === 0) this.pausedBefore = this.ctx.core.media.paused;
    const sinkBreak = { id: meta.id, clean: true };
    this.sinkBreak = sinkBreak;
    this.adId = undefined;
    // A failed ad with others of its waterfall or group still to come leaves the content as it is.
    const suppressResumeOnFailure = opts?.suppressResumeOnError || opts?.suppressResumeOnSuccess;

    const requestPayload = input.kind === 'url' ? input.value : '[xml]';
    this.bus.emit('ads:requested', requestPayload);
    this.log('requested', requestPayload, meta);
    const resumeAfter = this.cfg.resumeContent !== false && meta.kind !== 'postroll';
    this.resumeAfter = resumeAfter;

    // The tag actually requested, once the hooks have rewritten it.
    let request = input;
    let headers: Record<string, string> | undefined;
    let blocked = false;
    let unreachable = false;
    // vast-client keeps the state of a request in the client: breaks that load at the same time must not share it.
    const client = (this.vastClient = new VASTClient());
    const macros = this.requestMacros(meta.kind);
    const applyMacros = (url: string) => applyRequestMacros(url, macros);
    const vastRequest = (this.vastRequest = new VastRequest(client, applyMacros));
    const clientOptions = {
      ...(opts?.limits?.noWrappers && { wrapperLimit: 1 }),
      // `parseVAST()` would otherwise play the stand-alone ads after the pod.
      resolveAll: false,
      // A wrapper of a pod without an ad says whether a stand-alone ad may stand in (`fallbackOnNoAd`).
      keepFailedAdPod: true,
    };
    const raw = new RawVastDoc(
      () => {
        if (vastRequest.responseText !== undefined) return Promise.resolve(vastRequest.responseText);
        if (request.kind !== 'url') return this._dispatchGetVastXmlText(request);
        const text = this._dispatchGetVastXmlText({ ...request, value: applyMacros(request.value) });
        return withTimeout(text, this.cfg.adRequestTimeout);
      },
      (xmlText) => this._dispatchBuildParsedForNonLinear(xmlText)
    );

    try {
      let parsed: VastParsed;
      if (input.kind === 'url') {
        let url = input.value;
        // Only awaited when configured: the waterfall walks sources on microtask timing.
        if (hasAdTagHooks(this.cfg)) {
          const resolved = await withTimeout(
            resolveAdTag(url, this.cfg, {
              breakId: meta.id,
              at: (this.startingBreak ? this.startingBreakAt : undefined) ?? 'preroll',
              adType: meta.sourceType ?? 'VAST',
              contentSrc: media?.currentSrc,
            }),
            this.cfg.adRequestTimeout
          );
          assertCurrent();
          if (resolved === null) {
            this.finishUnplayed(meta, suppressResumeOnFailure);
            return false;
          }
          ({ url, headers } = resolved);
          request = { kind: 'url', value: url, headers };
        }
        try {
          parsed = await withTimeout<VastParsed>(
            client.get(url, { ...clientOptions, ...vastRequest.withHeaders(headers) }),
            this.cfg.adRequestTimeout
          );
        } catch (e) {
          // Fetching the same tag again for the raw-XML fallback would wait just as long.
          if (e instanceof AdRequestTimeoutError) throw e;
          const doc = await raw.load();
          assertCurrent();
          if (!doc) {
            blocked = isNetworkError(e);
            unreachable = true;
            throw e;
          }
          parsed = await client.parseVAST(doc, { ...clientOptions });
        }
      } else {
        const doc = inlineVastToXmlDocument(input.value);
        raw.doc = doc;
        parsed = await client.parseVAST(doc, { ...clientOptions });
      }

      assertCurrent();
      // Another request may have changed them while this one loaded.
      this.sinkBreak = sinkBreak;
      this.resumeAfter = resumeAfter;
      this.log('vast parsed', { ads: parsed?.ads?.length ?? 0, version: parsed?.version });

      const { singleAd, nonLinearOnly } = opts?.limits ?? {};
      const refused = this.refuseAds(parsed);
      let reported = refused.blocked;
      // vast-client drops a stand-alone ad without a creative, and has the next one to offer.
      while (!refused.ofPod && client.hasRemainingAds() && !this.hasPlayableAd(parsed)) {
        reported += this.reportUnplayableAds(parsed).length + this.reportUnsupportedNonLinears(parsed);
        parsed = await withTimeout<VastParsed>(client.getNextAds(false), this.cfg.adRequestTimeout).catch(() => ({
          ads: [],
        }));
        assertCurrent();
        const { blocked } = this.refuseAds(parsed);
        refused.blocked += blocked;
        reported += blocked;
      }
      // The raw XML has the refused ads too.
      const useRawXml = !refused.blocked && !refused.failed;
      // Every `await` below sits exactly where the pre-refactor inline code had it: the
      // waterfall walks sources on microtask timing, so helpers must not add hops.
      if (meta.sourceType === 'NONLINEAR') {
        const nonLinear = this.playParsedNonLinear(parsed, meta, singleAd);
        started = !!nonLinear;
        if (nonLinear) {
          await nonLinear;
          return true;
        }
        const doc = useRawXml ? await raw.load() : null;
        assertCurrent();
        const xmlNonLinear = doc && this.playXmlNonLinear(doc, meta);
        started = !!xmlNonLinear;
        if (xmlNonLinear) {
          await xmlNonLinear;
          return true;
        }
      }

      if (nonLinearOnly) {
        reported += this.reportUnexpectedLinears(parsed) || this.reportUnsupportedNonLinears(parsed);
        throw new NoPlayableAdsError(reported > 0);
      }

      let pod = collectPodAds(parsed, this.cfg.preferredMediaTypes, this.mediaFileEnv());
      this.log('linear pod items', pod.length);
      const unplayable = this.reportUnplayableAds(parsed);
      reported += unplayable.length;
      for (const ad of [...refused.replaceable, ...unplayable.map((u) => u.ad)]) {
        if (!client.hasRemainingAds()) break;
        pod.push(...(await this.nextStandAloneAd(client, sequenceOf(ad))));
        assertCurrent();
        pod.sort(bySequence);
      }

      if (!pod.length) {
        const nonLinear = this.playParsedNonLinear(parsed, meta, singleAd);
        started = !!nonLinear;
        if (nonLinear) {
          await nonLinear;
          return true;
        }
        const doc = useRawXml ? await raw.load() : null;
        assertCurrent();
        if (doc) {
          pod = collectPodAdsFromXml(doc, this.cfg.preferredMediaTypes, this.mediaFileEnv());
          this.log('linear pod items (xml fallback)', pod.length);
          const xmlNonLinear = pod.length ? null : this.playXmlNonLinear(doc, meta);
          started = !!xmlNonLinear;
          if (xmlNonLinear) {
            await xmlNonLinear;
            return true;
          }
        }
      }

      if (!pod.length) {
        reported += this.reportUnsupportedNonLinears(parsed);
        this.warn('no playable ads found in VAST response');
        throw new NoPlayableAdsError(reported > 0);
      }

      if (singleAd) pod = pod.slice(0, 1);
      this.emitLoaded(meta, pod.length);
      // The viewer started the content over while its post-roll loaded.
      if (meta.kind === 'postroll' && (!media.paused || !this.contentAtEnd()))
        this.resumeAfter = this.cfg.resumeContent !== false;
      if (!this.pauseContentAndAcquireLease(media)) {
        // Nothing will finish this break. The content is still held for the next waterfall source or ad of the group.
        if (!suppressResumeOnFailure) {
          this.contentHeld = false;
          this.pausedWhileLoading = false;
        }
        return false;
      }
      this.active = true;
      started = true;
      this.announce('advertisement');

      let played = false;
      for (let i = 0; i < pod.length; i++) {
        await this.startPodItem(pod[i], i, media, raw.doc, meta);
        this.bus.emit('ads:ad:end', { break: meta, index: i, sequence: pod[i].sequence });
        assertCurrent();
        if (!this.adFailed) played = true;
        else if (client.hasRemainingAds()) {
          const standIn = await this.nextStandAloneAd(client, pod[i].sequence);
          assertCurrent();
          pod.splice(i + 1, 0, ...standIn);
        }
      }
      this.announce('adEnded');

      // Every ad's media failed, each with its own `ads:error`: a waterfall tries its next source.
      if (!played) {
        this.finishUnplayed(meta, suppressResumeOnFailure);
        return false;
      }

      this.bus.emit('ads:allAdsCompleted', { break: meta });

      this.finish({
        resume: this.resumeAfter,
        suppressResume: opts?.suppressResumeOnSuccess,
        kind: meta.kind,
      });
      return true;
    } catch (err) {
      if (err instanceof AdRequestTimeoutError) vastRequest.timedOut();
      if (generation !== this.sourceGeneration) return false;
      // Cleaning up here would take down the ad that is playing.
      const reportOnly = () => {
        const reason = err instanceof AdAlreadyPlayingError ? 'playback lease already owned' : undefined;
        this.reportBreakError(meta.id, reason ? { reason, owner: 'ads' } : { message: errorMessage(err), error: err });
        return false;
      };
      if (anotherAdPlays()) return reportOnly();
      const fallback = this.cfg.adBlockerFallback;
      // `suppressResumeOnError` marks a waterfall source with others still to try.
      if (
        blocked &&
        fallback &&
        !this.houseAdsActive &&
        !opts?.suppressResumeOnError &&
        (await isBlockedRequest(request.kind === 'url' ? request.value : ''))
      ) {
        if (generation !== this.sourceGeneration) return false;
        if (anotherAdPlays()) return reportOnly();
        return this.handleAdBlockerFallback(fallback, meta, opts);
      }
      if (generation !== this.sourceGeneration) return false;
      if (anotherAdPlays()) return reportOnly();
      this.sinkBreak = sinkBreak;
      this.resumeAfter = resumeAfter;
      const message = errorMessage(err);
      if (unreachable) this.errorCode = VMAP_RETRIEVAL_ERROR;
      // 303: what vast-client reports of a response without ads.
      else if (err instanceof NoPlayableAdsError) this.errorCode = err.reported ? null : 303;
      this.bus.emit('ads:error', {
        message,
        error: err,
        ...(err instanceof AdRequestTimeoutError && { reason: 'timeout' }),
      });
      this.errorCode = undefined;
      this.finishUnplayed(meta, suppressResumeOnFailure);
      return false;
    } finally {
      if (generation === this.sourceGeneration) this.requests--;
    }
  }

  /**
   * The VMAP request failed. A blocked request gets `adBlockerFallback` (the schedule it would
   * have filled is replaced or dropped); anything else is reported as before.
   */
  private async onVmapError(err: unknown, src: string): Promise<void> {
    const fallback = this.cfg.adBlockerFallback;
    const generation = this.sourceGeneration;
    const blocked = !!fallback && !!src && isNetworkError(err) && (await isBlockedRequest(src));
    if (generation !== this.sourceGeneration) return;
    if (!fallback || !blocked) {
      this.bus.emit('ads:error', { reason: 'vmap_parse_failed', error: err });
      return;
    }
    if (fallback.mode === 'ssai') {
      this.clientAdsBlocked = true;
      this.scheduler.replaceSchedule([]);
      this.scheduler.vmapPending = false;
      // Resume first: AdsPlugin destroys this strategy while handling the event.
      if (this.playAwaitsVmap && !this.pausedWhileLoading) this.command('cmd:play');
      this.playAwaitsVmap = false;
      this.bus.emit('ads:adblocker:ssai_fallback', { break: { id: 'vmap', kind: 'vmap' } });
    } else if (fallback.mode === 'custom') {
      this.houseAdsActive = true;
      this.scheduler.resolvedBreaks = [...this.scheduler.resolvedBreaks, ...fallback.breaks];
    }
  }

  /** An engine can report the end while its media does not say `ended`. */
  private contentAtEnd(): boolean {
    const { ended, currentTime, duration } = this.ctx.core.media;
    return ended || !(currentTime < duration - END_TOLERANCE_S);
  }

  /** Ends a break that never started playing: the content the viewer asked for plays, whatever `resumeContent` says. */
  private finishUnplayed(meta: BreakMeta, suppressResume?: boolean) {
    // After a post-roll there is nothing to resume, unless the viewer started the content over meanwhile.
    const wanted = meta.kind === 'postroll' ? !this.ctx.core.media.paused : this.userPlayIntent || this.resumeAfter;
    const resume = wanted && !this.pausedWhileLoading;
    this.finish({ resume, suppressResume, kind: meta.kind });
  }

  private async handleAdBlockerFallback(
    fallback: AdBlockerFallbackConfig,
    meta: BreakMeta,
    opts?: { suppressResumeOnError?: boolean; suppressResumeOnSuccess?: boolean }
  ): Promise<boolean> {
    if (fallback.mode === 'skip') {
      this.finishUnplayed(meta, opts?.suppressResumeOnError || opts?.suppressResumeOnSuccess);
      return false;
    }

    if (fallback.mode === 'ssai') {
      // Resume first: AdsPlugin destroys this strategy while handling the event.
      this.clientAdsBlocked = true;
      this.scheduler.replaceSchedule([]);
      this.finishUnplayed(meta);
      this.bus.emit('ads:adblocker:ssai_fallback', { break: meta });
      return false;
    }

    this.houseAdsActive = true;
    this.scheduler.replaceSchedule(fallback.breaks);
    const [first] = fallback.breaks;
    const playable = first && this.scheduler.getVastInputFromBreak(first).input && !this.scheduler.isSpent(first);
    if (!playable) {
      this.finishUnplayed(meta);
      return false;
    }
    // The blocked break is over as far as `startBreak`'s re-entrancy guard is concerned.
    const wasStarting = this.startingBreak;
    const generation = this.sourceGeneration;
    this.startingBreak = false;
    try {
      return await this._dispatchStartBreak(first, meta.kind === 'manual' ? 'auto' : meta.kind, {
        suppressResume: opts?.suppressResumeOnSuccess,
        nested: true,
      });
    } finally {
      if (generation === this.sourceGeneration) this.startingBreak = wasStarting;
    }
  }

  private emitLoaded(meta: BreakMeta, count: number) {
    this.bus.emit('ads:loaded', { break: meta, count });
  }

  private pauseContentAndAcquireLease(media: HTMLMediaElement): boolean {
    try {
      media.pause();
    } catch {
      /* ignore */
    }
    this.command('cmd:pause');
    const { leases } = this.ctx;
    if (!leases.acquire('playback', 'ads')) {
      this.bus.emit('ads:error', { reason: 'playback lease already owned', owner: leases.owner('playback') });
      return false;
    }
    this.contentHeld = true;
    return true;
  }

  /** VAST 4.3 §3.3.1: an ad of the response that is in no pod takes the place of one that failed to play. */
  private async nextStandAloneAd(client: VASTClient, sequence?: number): Promise<PodAd[]> {
    while (client.hasRemainingAds()) {
      try {
        const parsed = await withTimeout<VastParsed>(client.getNextAds(false), this.cfg.adRequestTimeout);
        this.refuseAds(parsed);
        const ads = collectPodAds(parsed, this.cfg.preferredMediaTypes, this.mediaFileEnv());
        this.reportUnplayableAds(parsed);
        if (ads.length) return ads.map((ad) => ({ ...ad, sequence }));
      } catch {
        // The next one may do.
      }
    }
    return [];
  }

  /** Reports each kind of companion error once for the current ad, which plays on. */
  private companionErrorReporter(): (code: 601 | 603 | 604) => void {
    const { tracker } = this;
    const reported = new Set<number>();
    return (code) => {
      if (reported.has(code)) return;
      reported.add(code);
      this.trackBreakError(code, COMPANION_ERRORS[code]);
      tracker?.error?.({ ERRORCODE: String(code) });
    };
  }

  /** Reports an ad whose required companions cannot be shown, which must not play; `false` for any other. */
  private lacksRequiredCompanions(companions: VastParsed, endCards = false): boolean {
    if (this.dom.canShowRequiredCompanions(companions, endCards)) return false;
    this.tracker?.error?.({ ERRORCODE: '602' });
    this.bus.emit('ads:error', { reason: 'required_companion', message: 'Required companion cannot be displayed' });
    return true;
  }

  /** VAST verification reason 2: the player has nothing to run the script with. */
  private reportVerificationsNotRun(verifications: VastParsed[] | undefined, tracker: VASTTracker | undefined): void {
    for (const v of verifications ?? []) {
      const urls = v?.trackingEvents?.verificationNotExecuted;
      if (Array.isArray(urls) && urls.length) tracker?.trackURLs(urls, { REASON: 2 });
    }
  }

  /** The non-linear ads to show: one per creative, and only what the player can display. */
  private nonLinearItems(parsed: VastParsed) {
    return pickNonLinearItems(collectNonLinearCreatives(parsed), (i) => i.creative);
  }

  /** Starts the break's non-linear creatives, if vast-client found any; `null` otherwise. */
  private playParsedNonLinear(parsed: VastParsed, meta: BreakMeta, singleAd?: boolean): Promise<void> | null {
    let items = this.nonLinearItems(parsed);
    if (!items.length) return null;
    if (singleAd) {
      parsed = { ...parsed, ads: [items[0].ad] };
      items = this.nonLinearItems(parsed);
    }
    this.emitLoaded(meta, items.length);
    return this.playNonLinearOnlyBreak(parsed, meta);
  }

  /** Same, from the raw XML (creatives vast-client's parse drops); `null` if there are none. */
  private playXmlNonLinear(doc: XMLDocument, meta: BreakMeta): Promise<void> | null {
    const items = pickNonLinearItems(collectNonLinearFromXml(doc), (i) => i.creative);
    if (!items.length) return null;
    this.emitLoaded(meta, items.length);
    return this.playNonLinearOnlyBreakFromXml(items, meta);
  }

  /** One OMID session per ad, with that ad's own verifications, measuring the ad video. */
  private startOmidSession(item: PodAd, rawDoc: XMLDocument | null) {
    const type = /^audio\//i.test(item.mediaFile?.type ?? '') ? 'audio' : 'video';
    const session = this.createOmidSession(item, rawDoc, this.adVideo, type);
    if (!session) return;
    this.omidSession = session;
    this.sessionUnsubs.push(() => {
      session.destroy();
      this.omidSession = undefined;
    });
  }

  /** Undefined when there is nothing to run, or nothing to run it with, which is reported. */
  private createOmidSession(
    item: { ad: VastParsed; creative: VastParsed },
    rawDoc: XMLDocument | null,
    el: HTMLElement | null | undefined,
    creativeType: 'video' | 'audio' | 'display'
  ): OmidSession | undefined {
    if (!OmidSession.isAvailable()) {
      this.reportVerificationsNotRun(item.ad?.adVerifications, this.tracker);
      return undefined;
    }
    if (!el) return undefined;
    const docs = rawDoc ? [rawDoc] : (this.vastRequest?.responses ?? []).map(toXmlDocument);
    const { runnable, others } = sortAdVerifications(item.ad, docs);
    this.reportVerificationsNotRun(others, this.tracker);
    const adDoc = rawDoc && !item.ad?.adVerifications?.length ? findAdElement(rawDoc, item.creative) : null;
    const verifications = adDoc ? extractAdVerifications({}, adDoc) : runnable.map(({ script }) => script);
    if (!verifications.length) return undefined;
    const id = item.creative?.universalAdIds?.[0];
    const session = new OmidSession(el, verifications, this.cfg.omid?.accessMode, {
      contentUrl: this.cfg.omid?.contentUrl,
      universalAdId:
        id?.value && id?.idRegistry ? { value: String(id.value), idRegistry: String(id.idRegistry) } : undefined,
      creativeType,
    });
    if (session.active) return session;
    this.reportVerificationsNotRun(
      runnable.map(({ verification }) => verification),
      this.tracker
    );
    return undefined;
  }

  /** VAST error 403 for each ad that lists media files but none the player can play. */
  private reportUnplayableAds(parsed: VastParsed) {
    const unplayable = collectUnplayableLinearAds(parsed, this.cfg.preferredMediaTypes, this.mediaFileEnv());
    for (const { ad, creative } of unplayable) {
      this.trackBreakError(403, 'No supported media file');
      try {
        new VASTTracker(this.vastClient, ad, creative).error({ ERRORCODE: '403' });
      } catch {
        /* a malformed ad must not stop the break */
      }
    }
    return unplayable;
  }

  /** What the player can tell an ad server in place of the macros of a tag, and of the wrappers after it. */
  private requestMacros(kind: string): RequestMacros {
    const { core } = this.ctx;
    const media = core.media;
    const src = media?.currentSrc || media?.src || '';
    const box = (core.surface?.element ?? media)?.getBoundingClientRect?.();
    const time = Number.isFinite(media?.currentTime) ? media.currentTime : 0;
    const playhead = new Date(time * 1000).toISOString().slice(11, 23);
    const { canPlay } = this.mediaFileEnv();
    const position: Record<string, number> = { preroll: 1, midroll: 2, postroll: 3 };
    return {
      BREAKPOSITION: position[kind] ?? 0,
      MEDIAPLAYHEAD: playhead,
      CONTENTPLAYHEAD: playhead,
      ...(/^https?:/i.test(src) && { CONTENTURI: src }),
      ...(box?.width && { PLAYERSIZE: [Math.round(box.width), Math.round(box.height)] }),
      MEDIAMIME: ['video/mp4', 'video/webm', 'application/x-mpegURL'].filter((type) => canPlay?.(type)),
      // AdCOM's numbers: 7 is OMID 1.0, 8 and 9 are SIMID 1.0 and 1.1.
      APIFRAMEWORKS: [...(OmidSession.isAvailable() ? [7] : []), 8, 9],
      ...(OmidSession.isAvailable() && { OMIDPARTNER: OmidSession.partner }),
      ADTYPE: 'video',
      TRANSACTIONID: globalThis.crypto?.randomUUID?.(),
    };
  }

  /**
   * Takes out of the response the ads of a category that a wrapper blocks (205), and the wrappers of a pod that
   * gave no ad, which vast-client has reported. `replaceable` are those a stand-alone ad may stand in for.
   */
  private refuseAds(parsed: VastParsed) {
    const ads: VastParsed[] = Array.isArray(parsed?.ads) ? parsed.ads : [];
    const failed = ads.filter((ad) => ad?.hasFailed);
    const blocked = ads.filter((ad) => !ad?.hasFailed && hasBlockedCategory(ad));
    if (failed.length || blocked.length) parsed.ads = ads.filter((ad) => !failed.includes(ad) && !blocked.includes(ad));
    for (const ad of blocked) {
      this.trackBreakError(205, 'Blocked ad category');
      try {
        new VASTTracker(this.vastClient, ad, ad.creatives?.[0] ?? {}).error({ ERRORCODE: '205' });
      } catch {
        /* a malformed ad must not stop the break */
      }
    }
    return {
      blocked: blocked.length,
      failed: failed.length,
      ofPod: ads.some((ad) => sequenceOf(ad) !== undefined),
      replaceable: [...failed.filter((ad) => ad.fallbackOnNoAd !== false), ...blocked],
    };
  }

  private hasPlayableAd(parsed: VastParsed): boolean {
    return (
      collectPodAds(parsed, this.cfg.preferredMediaTypes, this.mediaFileEnv()).length > 0 ||
      this.nonLinearItems(parsed).length > 0
    );
  }

  /** VAST error 201 for each linear ad of a break that only takes non-linear ones. */
  private reportUnexpectedLinears(parsed: VastParsed): number {
    const linears = collectPodAds(parsed, this.cfg.preferredMediaTypes, this.mediaFileEnv());
    for (const { ad, creative } of linears) {
      this.trackBreakError(201, 'Linear ad in a non-linear break');
      try {
        new VASTTracker(this.vastClient, ad, creative).error({ ERRORCODE: '201' });
      } catch {
        /* a malformed ad must not stop the break */
      }
    }
    return linears.length;
  }

  /** VAST error 503 for each non-linear creative with nothing the player can display. */
  private reportUnsupportedNonLinears(parsed: VastParsed): number {
    const creatives = collectNonLinearCreatives(parsed);
    for (const { ad, creative } of creatives) {
      this.trackBreakError(503, 'No supported non-linear resource');
      try {
        new VASTTracker(this.vastClient, ad, creative).error({ ERRORCODE: '503' });
      } catch {
        /* a malformed ad must not stop the break */
      }
    }
    return creatives.length;
  }

  /** Mounts and starts one ad of the pod; resolves when that ad ends. */
  private startPodItem(
    item: PodAd,
    index: number,
    media: HTMLMediaElement,
    rawDoc: XMLDocument | null,
    meta: BreakMeta
  ): Promise<void> {
    this.bus.emit('ads:ad:start', { break: meta, index, sequence: item.sequence });
    this.clearSession();
    this.adStarted = false;
    this.adFailed = false;
    this.adPlayedOut = false;
    this.simidAdSkipped = false;

    this.tracker = new VASTTracker(this.vastClient, item.ad, item.creative);
    this._lastCreative = item.creative;
    this.adId = item.ad?.id || undefined;

    const companions = companionCreativeOf(item.ad) ?? item.creative;
    const endCards = this.cfg.endCardDuration > 0;
    if (this.lacksRequiredCompanions(companions, endCards)) {
      this.adFailed = true;
      return Promise.resolve();
    }

    this.log('mount ad video', {
      url: item.mediaFile?.fileURL,
      type: item.mediaFile?.type,
      skipOffset: item.skipOffset,
    });
    this._dispatchMountAdVideo(media, item.mediaFile, item.creative);
    const endPromise = this.waitForAdEnd();

    this.dom.setupSkipUIForPodItem(item, this.log.bind(this));
    this.log('skip ui', { raw: this.dom.skipOffsetRaw, at: this.dom.skipAtSeconds });
    const onCompanionError = this.companionErrorReporter();
    this.dom.mountCompanions(companions, onCompanionError, endCards);
    this.dom.mountNonLinear(item.creative);
    this.dom.mountIcons(item.creative);

    this.startOmidSession(item, rawDoc);

    const simidUrl = extractSimidUrl(item.creative, rawDoc);
    const simid = simidUrl && this.adVideo ? this.mountSimidSession(simidUrl, this.adVideo, item, meta) : undefined;
    if (simid) this.watchSimidStart(simid.session, this.adVideo!);
    else if (!simidUrl && item.creative?.interactiveCreativeFile?.fileURL) this.reportInteractiveFailure();

    if (!this.cfg.allowNativeControls) this.bindAdSurfaceCommands();

    this.bindTrackerAndTelemetry({ kind: meta.kind, id: meta.id }, index);
    this._dispatchStartAdPlayback();
    const ended = simid ? endPromise.finally(() => this.closeSimidSession(simid.session, simid.iframe)) : endPromise;
    const endCard = endCards ? this.dom.endCardOf(companions) : undefined;
    if (!endCard) return ended;
    const session = this.sessionGeneration;
    return ended.then(() => {
      // Who skips the ad wants the content, and gets it.
      if (session === this.sessionGeneration && this.adPlayedOut && !this.simidAdSkipped)
        return this.showEndCard(endCard, onCompanionError);
    });
  }

  /** Resolves once the end-card is gone: closed, or its time is up. Playing the content closes it too. */
  private showEndCard(companion: VastParsed, onError: (code: 603) => void): Promise<void> {
    const { tracker } = this;
    const limit = this.cfg.endCardDuration;
    const from = Date.now();
    return new Promise((resolve) => {
      const cleanups: (() => void)[] = [];
      const done = () => {
        for (const cleanup of cleanups.splice(0)) cleanup();
        resolve();
      };
      const close = () => {
        if (!cleanups.length) return;
        done();
        // VAST wants it for an end-card however it goes away.
        tracker?.close?.();
      };
      const failed = () => {
        done();
        onError(603);
      };
      const timed = Number.isFinite(limit);
      const tick = () => {
        const left = limit - (Date.now() - from) / 1000;
        if (left <= 0) {
          close();
          return;
        }
        getOverlayManager(this.ctx.core).update(this.overlayId, {
          mode: timed ? 'countdown' : 'normal',
          duration: timed ? limit : 0,
          value: timed ? left : 0,
          playing: false,
          fullscreenVideoEl: undefined,
        });
      };
      const timer = timed ? setInterval(tick, AD_DURATION_TICK_MS) : undefined;
      cleanups.push(
        () => clearInterval(timer),
        this.dom.mountEndCard(companion, close, failed),
        this.ctx.events.on('cmd:play', close)
      );
      this.sessionUnsubs.push(done);
      tick();
    });
  }

  /** VAST 409: the interactive file of the ad cannot be run. Its video plays without it. */
  private reportInteractiveFailure(): void {
    this.trackBreakError(409, 'Interactive creative file cannot be run');
    this.tracker?.error?.({ ERRORCODE: '409' });
  }

  /**
   * A file that is missing loads like any other in an iframe: all there is to go by is that no creative answers. SIMID
   * lets one that is late join in, so that is known only when the media has ended.
   */
  private watchSimidStart(session: SimidSession, v: HTMLVideoElement): void {
    const check = () => {
      if (!session.initialized && this.simidSession === session) this.reportInteractiveFailure();
    };
    // Captured, to come before the listener that ends the ad: browsers let promises settle in between.
    v.addEventListener('ended', check, { capture: true, once: true });
    this.sessionUnsubs.push(() => v.removeEventListener('ended', check, true));
  }

  /**
   * Tells the creative how the ad ended and gives it a moment to reply before its iframe
   * goes away. A creative that never started the handshake isn't waited for.
   */
  private async closeSimidSession(session: SimidSession, iframe: HTMLIFrameElement): Promise<void> {
    if (this.simidSession !== session) return;
    await this.unloadSimid(session, iframe, this.simidAdSkipped ? 'skipped' : this.simidStopCode);
  }

  private async unloadSimid(
    session: SimidSession,
    iframe: HTMLIFrameElement,
    reason: SimidStopCode | 'skipped'
  ): Promise<void> {
    if (!session.initialized) return;
    iframe.style.display = 'none';
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      reason === 'skipped' ? session.skip() : session.stop(reason),
      new Promise((resolve) => (timer = setTimeout(resolve, SIMID_UNLOAD_TIMEOUT_MS))),
    ]);
    clearTimeout(timer);
  }

  private mountSimidSession(simidUrl: string, adVideo: HTMLVideoElement, item: PodAd, meta: BreakMeta) {
    const iframe = this.dom.mountSimidIframe(simidUrl);
    this.simidAdSkipped = false;
    this.simidStopCode = SIMID_STOP_CODE.MEDIA_PLAYBACK_COMPLETE;
    const clickThruRaw =
      item.creative?.videoClickThroughURLTemplate?.url ??
      item.creative?.videoClickThroughURLTemplate ??
      item.creative?.videoClicks?.clickThrough ??
      '';
    const simidCreativeInfo = {
      adParameters: String(item.creative?.linear?.adParameters?.value ?? item.creative?.adParameters?.value ?? ''),
      clickThruUri: typeof clickThruRaw === 'string' ? clickThruRaw : String(clickThruRaw || ''),
      // A percentage has no time yet: the media's duration is unknown.
      skippable: this.dom.skipOffsetRaw != null,
    };
    const session = new SimidSession(
      iframe,
      adVideo,
      {
        onSkip: () => this.requestSkip('api'),
        onStop: () => {
          this.simidStopCode = SIMID_STOP_CODE.CREATIVE_INITIATED;
          this.cancelAdDurationChange();
          const v = this.adVideo;
          if (v) {
            try {
              v.dispatchEvent(new Event('ended'));
            } catch {
              /* ignore */
            }
          }
        },
        onPause: () => {
          this.pauseHeldAd(true);
          this.ctx.events.emit('cmd:pause');
        },
        onPlay: () => {
          // A held ad has no media to play: only a paused one can be resumed.
          if (this.heldAfterMedia && !this.heldPaused) return false;
          this.ctx.events.emit('cmd:play');
        },
        onClickThrough: (url) => {
          this.dom.safeWindowOpen(url);
          this.trackSimidClick(url, meta);
        },
        onCreativeClickThrough: (url) => this.trackSimidClick(url, meta),
        onTrackingEvent: (_event, data) => {
          const urls = (data as { trackingUrls?: unknown } | undefined)?.trackingUrls;
          if (!Array.isArray(urls) || !urls.length || !this.tracker) return false;
          this.tracker.trackURLs(urls.map(String));
          return true;
        },
        onFatal: (code, _reason) => {
          this.tracker?.error?.({ ERRORCODE: String(code) });
          this.simidSession?.destroy();
          this.simidSession = undefined;
          iframe.remove();
          this.cancelAdDurationChange();
          // The spec has the ad's media stop too.
          const v = this.adVideo;
          if (v) {
            try {
              v.pause();
              v.dispatchEvent(new Event('ended'));
            } catch {
              /* ignore */
            }
          }
        },
        onChangeVolume: (volume, muted) => {
          const v = this.adVideo;
          if (!v) return false;
          v.volume = volume;
          v.muted = muted;
        },
        onRequestChangeAdDuration: (duration, resolve, reject) => {
          if (!this.adVideo) {
            reject(1200, 'The ad has ended');
            return;
          }
          // With no media duration yet, the limit is left to the clock (`tickAdClock`).
          const limit = this.cfg.simidMaxExtension;
          const mediaDuration = this.adDurationChange?.mediaDuration ?? this.adVideo.duration;
          if (limit > 0 && duration > mediaDuration + limit) {
            reject(1202, `The ad can outlast its media by ${limit} seconds at most`);
            return;
          }
          this.adDurationChange = { ...this.adDurationChange, duration };
          resolve();
          if (duration > 0 && this.currentBreakMeta) {
            this.bus.emit('ads:duration', { break: this.currentBreakMeta, duration });
          }
          this.tickAdClock();
        },
      },
      simidCreativeInfo
    );
    this.simidSession = session;
    // A held ad has only its clock to pause, with native controls (no surface commands) too.
    this.sessionUnsubs.push(this.ctx.events.on('cmd:pause', () => this.pauseHeldAd()));
    this.sessionUnsubs.push(this.ctx.events.on('cmd:play', () => this.resumeHeldAd()));
    this.sessionUnsubs.push(() => {
      this.simidSession?.destroy();
      this.simidSession = undefined;
    });
    return { session, iframe };
  }

  /** From its impression until it is closed or taken down: viewability, and `overlayViewDuration`. */
  private watchOverlay(shown: HTMLElement | null, tracker: VastParsed, omid?: OmidSession): void {
    if (!tracker) return;
    const from = Date.now();
    const stopWatching = watchViewability(shown, tracker.ad, tracker, VIEWABLE_DISPLAY_MS);
    const end = () => {
      if (!this.overlayEnds.delete(tracker)) return;
      stopWatching();
      omid?.destroy();
      const seconds = (Date.now() - from) / 1000;
      tracker.overlayViewDuration?.(tracker.convertToTimecode?.(seconds));
    };
    this.overlayEnds.set(tracker, end);
    this.sessionUnsubs.push(end);
  }

  /**
   * The impression of a non-linear ad: once its image is there to see. One that does not load is VAST error 502,
   * and is taken down.
   */
  private reportNonLinearShown(
    shown: HTMLElement | null,
    index: number,
    meta: BreakMeta,
    tracker?: VastParsed,
    omid?: OmidSession
  ): void {
    const report = () => {
      try {
        tracker?.load?.();
        tracker?.trackImpression?.();
        omid?.displayLoaded();
        omid?.impression();
        this.watchOverlay(shown, tracker, omid);
      } catch {
        /* ignore */
      }
      this.bus.emit('ads:impression', { break: meta, index });
    };
    const img = shown?.querySelector<HTMLImageElement>(':scope > img');
    if (!shown || !img || (img.complete && img.naturalWidth)) {
      report();
      return;
    }
    const session = this.sessionGeneration;
    const settle = (then: () => void) => () => {
      if (session === this.sessionGeneration) then();
    };
    img.addEventListener('load', settle(report), { once: true });
    img.addEventListener(
      'error',
      settle(() => {
        tracker?.error?.({ ERRORCODE: '502' });
        omid?.destroy();
        this.bus.emit('ads:error', { reason: 'media_error', message: 'Non-linear ad image failed' });
        shown.remove();
      }),
      { once: true }
    );
  }

  private mayStretch(nl: VastParsed): boolean {
    return nl?.scalable === true && mayStretch(nl, this.vastRequest?.responses ?? []);
  }

  /** One non-linear ad: its SIMID creative when it has one, else its static, HTML or iframe resource. */
  private showNonLinear(nl: VastParsed, meta: BreakMeta, tracker?: VastParsed): HTMLElement | null {
    const simid = extractSimidNonLinear(nl);
    if (simid) {
      const duration = Math.min(this.dom.nonLinearSuggestedDurationSeconds(nl), this.cfg.nonLinearMaxDuration);
      return this.mountSimidNonLinear(simid.url, simid.adParameters, nl, meta, duration);
    }
    this.dom.ensureNonLinearDom();
    // The viewer can close it: VAST `close` (a non-linear tracker never sends `closeLinear`).
    const el = this.dom.renderNonLinear(
      nl,
      () => {
        tracker?.close?.();
        this.overlayEnds.get(tracker)?.();
      },
      this.mayStretch(nl)
    );
    if (el) this.dom.nonLinearWrap!.appendChild(el);
    return el;
  }

  /**
   * A SIMID non-linear creative over the playing content. It can expand (content pauses, the creative
   * covers the player) and collapse (content resumes); resuming the content collapses it too.
   */
  private mountSimidNonLinear(url: string, adParameters: string, nl: VastParsed, meta: BreakMeta, duration: number) {
    const view = this.dom.mountSimidNonLinear(url, nl, this.mayStretch(nl), () => {
      const { width, height } = dimensions();
      session.resize(width, height).catch(() => undefined);
    });
    const media = this.ctx.core.media as HTMLVideoElement;
    const tracker = this.tracker;
    let expanded = false;
    // Expanding pauses the content; it resumes only if it was playing, not when paused or ended.
    let wasPlaying = false;
    const resumeContent = () => {
      if (wasPlaying) this.ctx.events.emit('cmd:play');
    };

    // VAST 4 renamed `expand` and `collapse`. vast-client's `setExpand()` sends `playerExpand`, about the player, instead.
    const trackExpanded = (open: boolean) => {
      for (const event of open ? ['expand', 'adExpand'] : ['collapse', 'adCollapse']) tracker?.track?.(event);
    };
    const collapse = () => {
      if (!expanded) return;
      expanded = false;
      this.nonLinearExpanded = undefined;
      view.collapse();
      trackExpanded(false);
      resumeContent();
    };
    const remove = () => {
      collapse();
      view.item.remove();
    };
    // The creative asked to stop: it is told the ad stopped (and may reply) before its iframe goes.
    const stop = () => {
      collapse();
      const index = this.nonLinearSimid.findIndex((c) => c.session === session);
      if (index >= 0) this.nonLinearSimid.splice(index, 1);
      void this.unloadSimid(session, view.iframe, SIMID_STOP_CODE.CREATIVE_INITIATED).then(() => view.item.remove());
    };
    const trackClick = (target: string) => {
      const urls = nl?.nonlinearClickTrackingURLTemplates;
      if (Array.isArray(urls) && urls.length) tracker?.trackURLs?.(urls);
      this.bus.emit('ads:clickthrough', { break: meta, url: target });
    };
    const dimensions = () => {
      const r = view.iframe.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
    };

    const clickThrough = nl?.nonlinearClickThroughURLTemplate ?? nl?.nonLinearClickThrough ?? '';
    const session = new SimidSession(
      view.iframe,
      media,
      {
        onSkip: () => false,
        onStop: stop,
        onPause: () => this.ctx.events.emit('cmd:pause'),
        onPlay: () => this.ctx.events.emit('cmd:play'),
        // A non-linear's clicks have their own trackers; `tracker.click()` fires the linear ones.
        onClickThrough: (target) => {
          this.dom.safeWindowOpen(target);
          trackClick(target);
        },
        onCreativeClickThrough: trackClick,
        onTrackingEvent: (_event, data) => {
          const urls = (data as { trackingUrls?: unknown } | undefined)?.trackingUrls;
          if (!Array.isArray(urls) || !urls.length || !tracker) return false;
          tracker.trackURLs(urls.map(String));
          return true;
        },
        onFatal: (code) => {
          tracker?.error?.({ ERRORCODE: String(code) });
          session.destroy();
          remove();
        },
        onExpandNonlinear: () => {
          if (expanded) return dimensions();
          // The spec has the content pause before the creative grows.
          wasPlaying = !(this.ctx.core.surface ?? media).paused;
          this.ctx.events.emit('cmd:pause');
          if (!view.expand()) {
            resumeContent();
            return false;
          }
          expanded = true;
          this.nonLinearExpanded = () => {
            session.collapseNonlinear();
            collapse();
          };
          trackExpanded(true);
          return dimensions();
        },
        onCollapseNonlinear: collapse,
      },
      {
        adParameters,
        clickThruUri: typeof clickThrough === 'string' ? clickThrough : String(clickThrough?.url ?? ''),
        skippable: false,
        nonlinearDuration: duration,
      }
    );
    const creative = { session, iframe: view.iframe };
    this.nonLinearSimid.push(creative);
    // The viewer resuming the content collapses an expanded ad; the creative is told first.
    const offPlay = this.ctx.events.on('play', () => this.nonLinearExpanded?.());
    this.sessionUnsubs.push(() => {
      offPlay();
      session.destroy();
      this.nonLinearSimid = this.nonLinearSimid.filter((c) => c !== creative);
      this.nonLinearExpanded = undefined;
    });
    return view.item;
  }

  private trackSimidClick(url: string, meta: BreakMeta) {
    this.omidSession?.adUserInteraction('click');
    try {
      this.tracker?.click?.();
    } catch {
      /* ignore */
    }
    this.bus.emit('ads:clickthrough', { break: meta, url });
  }

  // ─── Non-linear playback ──────────────────────────────────────────────────

  private async playNonLinearOnlyBreak(
    parsed: VastParsed,
    meta: { kind: 'preroll' | 'midroll' | 'postroll' | 'auto' | 'manual'; id: string }
  ) {
    this.clearSession();
    this.dom.ensureOverlayMounted(this.ctx.core.media);
    this.overlay.style.display = 'block';
    this.announce('advertisement');
    this.active = true;

    const items = this.nonLinearItems(parsed);
    if (!items.length) return;
    let maxDuration = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        this.tracker = new VASTTracker(this.vastClient, item.ad, item.creative);
      } catch {
        this.tracker = undefined;
      }
      this._lastCreative = item.creative;
      this.adId = item.ad?.id || undefined;

      const companions = companionCreativeOf(item.ad) ?? item.creative;
      if (this.lacksRequiredCompanions(companions)) continue;
      this.dom.mountCompanions(companions, this.companionErrorReporter());
      const shown = this.showNonLinear(item.nonLinear, meta, this.tracker);
      const omid = this.createOmidSession(item, null, shown, 'display');
      if (omid) this.sessionUnsubs.push(() => omid.destroy());
      this.reportNonLinearShown(shown, i, meta, this.tracker, omid);
      this.bus.emit('ads:ad:start', { break: meta, index: i, sequence: item.sequence });
      maxDuration = Math.max(maxDuration, this.dom.nonLinearSuggestedDurationSeconds(item.nonLinear));
    }

    this.startContentUnderNonLinear(meta);
    this.nonLinearGone = this.dismissNonLinear(items, meta, maxDuration);
  }

  private async playNonLinearOnlyBreakFromXml(
    items: { nonLinear: VastParsed; companions?: VastParsed[] }[],
    meta: { kind: 'preroll' | 'midroll' | 'postroll' | 'auto' | 'manual'; id: string }
  ) {
    this.clearSession();
    this.dom.ensureOverlayMounted(this.ctx.core.media);
    this.overlay.style.display = 'block';
    this.announce('advertisement');
    this.active = true;
    let maxDuration = 0;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.companions?.length)
        this.dom.mountCompanions({ companions: it.companions, companionAds: { companions: it.companions } });
      this.reportNonLinearShown(this.showNonLinear(it.nonLinear, meta), i, meta);
      maxDuration = Math.max(maxDuration, this.dom.nonLinearSuggestedDurationSeconds(it.nonLinear));
      this.bus.emit('ads:ad:start', { break: meta, index: i });
    }

    this.startContentUnderNonLinear(meta);
    this.nonLinearGone = this.dismissNonLinear(items, meta, maxDuration);
  }

  private startContentUnderNonLinear(meta: { kind: string }): void {
    // Content that ads did not pause is left as it is: the viewer may have paused it.
    const resume = this.contentHeld && meta.kind !== 'postroll' && !this.pausedWhileLoading;
    this.active = false;
    this.userPlayIntent = false;
    this.contentHeld = false;
    // The next pre-roll starts paused too.
    if (meta.kind !== 'preroll') this.pausedWhileLoading = false;
    if (resume) this.command('cmd:play');
  }

  private async dismissNonLinear(items: VastParsed[], meta: VastParsed, maxDuration: number) {
    const session = this.sessionGeneration;
    let start = Date.now();
    const limit = Math.min(maxDuration, this.cfg.nonLinearMaxDuration);
    await new Promise<void>((resolve) => {
      const tick = () => {
        // Another ad or source took over, and removed this one.
        if (session !== this.sessionGeneration) {
          resolve();
          return;
        }
        // An expanded ad has the viewer's attention and the content paused: its time restarts on collapse.
        if (this.nonLinearExpanded) {
          start = Date.now();
          setTimeout(tick, NON_LINEAR_POLL_INTERVAL_MS);
          return;
        }
        const elapsed = (Date.now() - start) / 1000;
        const anyLeft = !!this.dom.nonLinearWrap?.querySelector('.op-ads__nonlinear-item');
        if (!anyLeft || elapsed >= limit) {
          resolve();
          return;
        }
        setTimeout(tick, NON_LINEAR_POLL_INTERVAL_MS);
      };
      tick();
    });
    // Awaited only with creatives to unload: other non-linear ads are taken down without a microtask hop.
    const creatives = session === this.sessionGeneration ? this.nonLinearSimid.splice(0) : [];
    if (creatives.length) {
      await Promise.all(
        creatives.map(({ session, iframe }) =>
          this.unloadSimid(session, iframe, SIMID_STOP_CODE.NON_LINEAR_DURATION_COMPLETE)
        )
      );
    }
    for (let i = 0; i < items.length; i++) this.bus.emit('ads:ad:end', { break: meta, index: i });
    if (session !== this.sessionGeneration) return;
    this.clearSession();
    this.overlay.style.display = 'none';
    this.overlay.replaceChildren();
    this.currentBreakMeta = undefined;
    this.announce('adEnded');
  }

  // ─── Ad video management ──────────────────────────────────────────────────

  private mountAdVideo(
    contentMedia: HTMLMediaElement,
    mediaFile: { fileURL: string; type?: string; raw: VastParsed },
    creative?: VastParsed
  ) {
    this.dom.ensureOverlayMounted(contentMedia);
    const root = this.overlay.parentElement as HTMLElement;
    this.overlay.replaceChildren();
    this.overlay.style.display = 'block';

    this.contentMedia = contentMedia;
    this.captionMgr.captureActiveCaptionTrack(contentMedia);

    const v = document.createElement('video');
    v.className = 'op-ads__media';
    v.playsInline = true;
    const contentPreload = (contentMedia.getAttribute('preload') || contentMedia.preload || '').toLowerCase();
    const isAutoplayPath = !!contentMedia.autoplay;
    const forceMutedForPolicy = isAutoplayPath && !this.ctx.core.userInteracted;

    v.preload = contentPreload === 'none' ? 'metadata' : 'auto';
    v.controls = this.cfg.allowNativeControls;
    v.style.width = '100%';
    v.style.height = '100%';

    const hlsEngine = this.ctx.core.getPlugin?.<{
      canPlay(s: { src: string; type?: string }): boolean;
      attachMedia(v: HTMLVideoElement, src: string): () => void;
    }>('hls-engine');
    const { fileURL: src, type } = mediaFile;
    if (hlsEngine?.canPlay({ src, ...(type && { type }) }) && hlsEngine.attachMedia) {
      this.adEngineDetach = hlsEngine.attachMedia(v, mediaFile.fileURL);
    } else {
      v.src = mediaFile.fileURL;
      try {
        v.load();
      } catch {
        /* ignore */
      }
    }

    const desiredMuted = forceMutedForPolicy ? true : this.ctx.core.muted;
    const desiredVolume = forceMutedForPolicy ? 0 : this.ctx.core.volume;
    v.muted = desiredMuted;
    v.defaultMuted = desiredMuted;
    if (Number.isFinite(desiredVolume)) v.volume = Math.max(0, Math.min(1, desiredVolume));

    this.adEndPromise = new Promise((resolve) => {
      const cleanup = () => {
        if (this.adVideo === v) {
          try {
            v.pause();
          } catch {
            /* ignore */
          }
          v.remove();
          this.adVideo = undefined;
        } else v.remove();
      };
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        this.adPlayedOut = this.adStarted;
        this.cancelAdDurationChange();
        cleanup();
        this.reportAdStopped();
        resolve();
      };
      // Skip, stop and fatal error cancel the SIMID duration first, so their `ended` ends the ad.
      const onEnded = () => {
        if (!this.holdAdAfterMedia(v)) end();
      };
      let loadTimer: ReturnType<typeof setTimeout> | undefined;
      const loaded = () => {
        clearTimeout(loadTimer);
        loadTimer = undefined;
      };
      this.abortAd = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const onError = () => {
        loaded();
        if (done) return;
        done = true;
        this.adFailed = !this.adStarted;
        this.cancelAdDurationChange();
        this.simidStopCode = SIMID_STOP_CODE.UNSPECIFIED;
        // VAST 405: the media file was found but could not be played.
        this.tracker?.error?.({ ERRORCODE: '405' });
        const message = v.error?.message || 'Ad media failed';
        this.omidSession?.error(message);
        this.bus.emit('ads:error', { reason: 'media_error', message });
        cleanup();
        this.reportAdStopped();
        resolve();
      };
      const onLoadTimeout = () => {
        if (this.adVideo !== v || done) return;
        done = true;
        this.adFailed = !this.adStarted;
        this.simidStopCode = SIMID_STOP_CODE.UNSPECIFIED;
        // VAST 402: the media file did not load within the player's timeout.
        this.tracker?.error?.({ ERRORCODE: '402' });
        this.omidSession?.error('Ad media timed out');
        this.bus.emit('ads:error', { reason: 'media_timeout', message: 'Ad media did not load in time' });
        v.removeEventListener('error', onError);
        cleanup();
        resolve();
      };
      const startLoadTimer = () => {
        if (this.cfg.mediaLoadTimeout > 0 && v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
          loadTimer = setTimeout(onLoadTimeout, this.cfg.mediaLoadTimeout);
      };
      // Browsers may load a paused ad no further than its metadata.
      if (this.pausedWhileLoading) v.addEventListener('play', startLoadTimer, { once: true });
      else startLoadTimer();
      this.endAd = end;
      v.addEventListener('ended', onEnded);
      v.addEventListener('error', onError, { once: true });
      v.addEventListener('loadeddata', loaded, { once: true });
      v.addEventListener('playing', loaded, { once: true });
      this.sessionUnsubs.push(() => v.removeEventListener('ended', onEnded));
      this.sessionUnsubs.push(() => v.removeEventListener('error', onError));
      this.sessionUnsubs.push(() => {
        loaded();
        v.removeEventListener('loadeddata', loaded);
        v.removeEventListener('playing', loaded);
      });
    });

    this.overlay.appendChild(v);
    this.adVideo = v;

    // Browsers pause media in a hidden page; the ad goes on when the page is back, unless it was paused on purpose.
    let pausedOnPurpose = this.pausedWhileLoading;
    const onAdPause = () => {
      if (v.controls && !v.ended && document.visibilityState === 'visible') pausedOnPurpose = true;
    };
    const onAdPlay = () => {
      pausedOnPurpose = false;
      this.pausedWhileLoading = false;
    };
    v.addEventListener('pause', onAdPause);
    v.addEventListener('play', onAdPlay);
    this.sessionUnsubs.push(this.ctx.events.on('cmd:pause', () => (pausedOnPurpose = true)));
    this.sessionUnsubs.push(this.ctx.events.on('cmd:play', onAdPlay));
    this.sessionUnsubs.push(() => {
      v.removeEventListener('pause', onAdPause);
      v.removeEventListener('play', onAdPlay);
    });

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const cur = this.adVideo;
      if (!cur || !cur.paused || cur.ended || pausedOnPurpose) return;
      try {
        const p = cur.play?.();
        if (p && typeof p.catch === 'function') p.catch(() => undefined);
      } catch {
        /* ignore */
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.sessionUnsubs.push(() => document.removeEventListener('visibilitychange', onVisibility));

    const captionTracks = this.captionMgr.attachAdCaptionTracks(v, mediaFile.raw, creative);
    this.sessionUnsubs.push(() => {
      captionTracks.forEach((el) => el.remove());
    });

    let overlayMgr: ReturnType<typeof getOverlayManager> | null = null;
    try {
      overlayMgr = getOverlayManager(this.ctx.core);
      overlayMgr.activate({
        id: 'ads',
        priority: 100,
        mode: 'countdown',
        canSeek: false,
        duration: 0,
        value: 0,
        label: 'Ad',
        fullscreenEl: root,
        fullscreenVideoEl: v,
      });
    } catch {
      /* ignore */
    }

    const updateOverlay = () => {
      if (!overlayMgr) return;
      if (this.adDurationChange) {
        this.tickAdClock();
        return;
      }
      const dur = v.duration;
      const cur = v.currentTime;
      if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(cur)) return;
      overlayMgr.update(this.overlayId, {
        duration: dur,
        value: Math.max(0, dur - cur),
        mode: 'countdown',
        canSeek: false,
        fullscreenEl: root,
        fullscreenVideoEl: v,
      });
    };
    v.addEventListener('loadedmetadata', updateOverlay);
    v.addEventListener('timeupdate', updateOverlay);
    this.sessionUnsubs.push(() => v.removeEventListener('loadedmetadata', updateOverlay));
    this.sessionUnsubs.push(() => v.removeEventListener('timeupdate', updateOverlay));
  }

  /** For browsers that only let an ad start without sound. */
  private muteForPolicy(v: HTMLVideoElement): void {
    if (!v.muted && v.volume > 0) this.mutedByPlayer = v;
    v.muted = true;
    v.volume = 0;
  }

  // ─── Ad surface commands ──────────────────────────────────────────────────

  private bindAdSurfaceCommands(): void {
    const { events } = this.ctx;
    const v = () => this.adVideo;

    this.sessionUnsubs.push(
      events.on('cmd:play', () => {
        const wantsAutoplayPath = Boolean(this.contentMedia?.autoplay);
        const shouldForceMute = !this.userPlayIntent && wantsAutoplayPath && !this.ctx.core.userInteracted;
        if (shouldForceMute) {
          this.forcedMuteUntilInteraction = true;
          try {
            const el = v();
            if (el) this.muteForPolicy(el);
          } catch {
            /* ignore */
          }
        } else {
          this.forcedMuteUntilInteraction = false;
          try {
            const el = v();
            if (el) {
              el.muted = this.ctx.core.muted;
              el.volume = this.ctx.core.volume;
            }
          } catch {
            /* ignore */
          }
        }
        // `play()` on ended media starts it over; a held ad only has its clock to restart.
        if (this.heldAfterMedia) return;
        v()
          ?.play()
          .catch(() => {
            /* ignore */
          });
      })
    );
    this.sessionUnsubs.push(events.on('cmd:pause', () => v()?.pause()));
    this.sessionUnsubs.push(
      events.on('cmd:setVolume', (x: number) => {
        const vol = Number(x);
        const el = v();
        if (!Number.isFinite(vol) || !el || this.syncingVolume || this.forcedMuteUntilInteraction) return;
        el.volume = vol;
      })
    );
    this.sessionUnsubs.push(
      events.on('cmd:setMuted', (x: boolean) => {
        const el = v();
        if (!el || this.syncingVolume) return;
        if (this.forcedMuteUntilInteraction && !this.ctx.core.userInteracted) {
          this.muteForPolicy(el);
          return;
        }
        el.muted = Boolean(x);
      })
    );
  }

  // ─── Tracker & telemetry ──────────────────────────────────────────────────

  /** The VAST impression is counted on the ad's first frame (IAB/MRC), not when it is loaded. */
  private bindTrackerAndTelemetry(meta: { kind: string; id: string }, index?: number): void {
    this.currentBreakMeta = meta;
    const v = this.adVideo!;
    // Skipping seeks and pauses the media, whose events arrive while a SIMID creative is being unloaded.
    const over = () => this.adVideo !== v;
    let started = false;
    let lastMuted = v.muted || v.volume === 0;
    let lastVol = Number.isFinite(v.volume) ? v.volume : 1;
    let lastPaused = v.paused;
    let buffering = false;
    const fullscreenState = () => {
      const el = document.fullscreenElement;
      return el && (el === v || el.contains(v)) ? 'fullscreen' : 'normal';
    };
    let playerState: 'normal' | 'fullscreen' = fullscreenState();
    let q25 = false,
      q50 = false,
      q75 = false,
      q100 = false;

    const emitDuration = () => {
      // A SIMID duration change replaces the media's; an unknown one (-2) is not reported.
      const dur = this.adDurationChange ? this.adDurationChange.duration : v.duration;
      if (Number.isFinite(dur) && dur > 0) {
        this.bus.emit('ads:duration', { break: meta, duration: dur });
      }
    };

    const emitQuartile = (quartile: 0 | 25 | 50 | 75 | 100) => {
      this.bus.emit('ads:quartile', { breakId: meta.id, quartile });
      if (quartile === 25) {
        this.omidSession?.firstQuartile();
      }
      if (quartile === 50) {
        this.omidSession?.midpoint();
      }
      if (quartile === 75) {
        this.omidSession?.thirdQuartile();
      }
      if (quartile === 100) {
        this.omidSession?.complete();
      }
    };

    let loaded = false;
    const onLoaded = () => {
      if (loaded || over()) return;
      loaded = true;
      this.tracker?.load?.();
    };

    const onPlaying = () => {
      if (over()) return;
      onLoaded();
      if (buffering) {
        buffering = false;
        this.omidSession?.bufferFinish();
      }
      if (!started) {
        started = true;
        this.adStarted = true;
        this.tracker?.trackImpression?.();
        this.sessionUnsubs.push(watchViewability(v, this.tracker?.ad, this.tracker, VIEWABLE_VIDEO_MS));
        this.bus.emit('ads:impression', { break: meta, index });
        this.ctx.events.emit('play');
        emitQuartile(0);
        emitDuration();
        const dur = v.duration;
        const vol = v.muted ? 0 : Number.isFinite(v.volume) ? v.volume : 1;
        const skipAt = this.dom.skipAtSeconds;
        const position = ['preroll', 'midroll', 'postroll'].includes(meta.kind) ? meta.kind : 'standalone';
        this.playbackStartedByUser ??= !!this.ctx.core.userInteracted;
        this.omidSession?.loaded(skipAt != null, skipAt ?? 0, !this.playbackStartedByUser, position);
        this.omidSession?.impression();
        this.omidSession?.start(Number.isFinite(dur) ? dur : 0, vol);
        if (playerState === 'fullscreen') this.omidSession?.playerStateChange('fullscreen');
        this.simidSession?.progress(v.currentTime, Number.isFinite(dur) ? dur : 0);
      } else if (lastPaused) {
        this.tracker?.track?.('resume');
        this.bus.emit('ads:resume', { break: meta });
        this.omidSession?.resume();
        this.simidSession?.resume();
      }
      this.ctx.events.emit('playing');
      lastPaused = false;
    };

    const onPause = () => {
      if (over()) return;
      lastPaused = true;
      // Media that plays to its end fires `pause` before `ended`; nobody paused it. A pause before
      // the ad's first frame is not reported: the next `playing` is the start, so no resume follows.
      if (!v.ended && started) {
        this.tracker?.track?.('pause');
        this.omidSession?.pause();
        this.simidSession?.pause();
        this.bus.emit('ads:pause', { break: meta });
      }
      this.ctx.events.emit('pause');
    };

    const onTime = () => {
      if (over()) return;
      const dur = v.duration;
      const cur = v.currentTime;
      if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(cur)) return;
      emitDuration();
      this.emitAdTime(meta, cur, dur);
      this.tracker?.setDuration?.(dur);
      // setProgress() fires start/firstQuartile/midpoint/thirdQuartile itself; complete must be explicit.
      this.tracker?.setProgress?.(cur);
      this.simidSession?.progress(cur, dur);

      const pct = cur / dur;
      if (!q25 && pct >= 0.25) {
        q25 = true;
        emitQuartile(25);
      }
      if (!q50 && pct >= 0.5) {
        q50 = true;
        emitQuartile(50);
      }
      if (!q75 && pct >= 0.75) {
        q75 = true;
        emitQuartile(75);
      }
      if (!q100 && pct >= 0.999) {
        q100 = true;
        this.tracker?.complete?.();
        emitQuartile(100);
      }
    };

    const onVolume = () => {
      if (over()) return;
      const vol = v.volume;
      if (Number.isFinite(vol) && vol !== lastVol) lastVol = vol;
      const muted = v.muted || v.volume === 0;
      this.bus.emit('ads:volumeChange', { break: meta, volume: vol, muted });
      this.omidSession?.volumeChange(muted ? 0 : vol);
      this.simidSession?.volumeChange(vol, muted);

      if (muted !== lastMuted) {
        lastMuted = muted;
        if (muted) {
          if (this.mutedByPlayer !== v) {
            this.tracker?.track?.('mute');
            this.bus.emit('ads:mute', { break: meta });
          }
        } else {
          this.tracker?.track?.('unmute');
          this.bus.emit('ads:unmute', { break: meta });
        }
      }

      this.mutedByPlayer = undefined;

      if (this.forcedMuteUntilInteraction && !this.ctx.core.userInteracted) return;
      if (this.syncingVolume) return;
      try {
        this.syncingVolume = true;
        this.ctx.core.muted = muted;
        if (Number.isFinite(vol)) this.ctx.core.volume = Math.max(0, Math.min(1, vol));
      } catch {
        /* ignore */
      } finally {
        this.syncingVolume = false;
      }
    };

    const onClick = (ev: PointerEvent) => {
      if (ev.defaultPrevented) return;
      const c = this._lastCreative;
      const click =
        c?.videoClickThroughURLTemplate || c?.videoClicks?.clickThrough || c?.videoClicks?.clickThroughURLTemplate;
      if (!click) return;
      const url = typeof click === 'string' ? click : click.url;
      this.dom.safeWindowOpen(url);
      this.omidSession?.adUserInteraction('click');
      // VASTTracker.click() fires ClickTracking from the InLine and every Wrapper in the chain.
      this.tracker?.click?.();
      this.bus.emit('ads:clickthrough', { break: meta, url });
    };

    const onWaiting = () => {
      if (!started || v.ended || buffering) return;
      buffering = true;
      this.omidSession?.bufferStart();
    };

    const onFullscreenChange = () => {
      const next = fullscreenState();
      if (next === playerState) return;
      playerState = next;
      // VAST 2/3 report fullscreen/exitFullscreen; VAST 4 renamed them playerExpand/playerCollapse.
      const fullscreen = next === 'fullscreen';
      this.tracker?.setFullscreen?.(fullscreen);
      this.tracker?.track?.(fullscreen ? 'playerExpand' : 'playerCollapse');
      if (started) this.omidSession?.playerStateChange(next);
    };

    v.addEventListener('loadeddata', onLoaded);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('waiting', onWaiting);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    v.addEventListener('pause', onPause);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('volumechange', onVolume);
    v.addEventListener('click', onClick);
    v.addEventListener('loadedmetadata', emitDuration);

    this.sessionUnsubs.push(() => v.removeEventListener('loadeddata', onLoaded));
    this.sessionUnsubs.push(() => v.removeEventListener('playing', onPlaying));
    this.sessionUnsubs.push(() => v.removeEventListener('waiting', onWaiting));
    this.sessionUnsubs.push(() => document.removeEventListener('fullscreenchange', onFullscreenChange));
    this.sessionUnsubs.push(() => v.removeEventListener('pause', onPause));
    this.sessionUnsubs.push(() => v.removeEventListener('timeupdate', onTime));
    this.sessionUnsubs.push(() => v.removeEventListener('volumechange', onVolume));
    this.sessionUnsubs.push(() => v.removeEventListener('click', onClick));
    this.sessionUnsubs.push(() => v.removeEventListener('loadedmetadata', emitDuration));
  }

  // ─── Playback start ───────────────────────────────────────────────────────

  /** @internal */ startAdPlayback(): void {
    const v = this.adVideo;
    if (this.pausedWhileLoading && v) {
      this.ctx.events.emit('pause');
      return;
    }
    this.ctx.events.emit('play');
    if (!v) return;

    const tryPlay = (muted: boolean): Promise<void> | undefined => {
      try {
        if (muted) {
          this.muteForPolicy(v);
          this.forcedMuteUntilInteraction = true;
        }
        const p = v.play?.();
        return p && typeof p.then === 'function' ? (p as Promise<void>) : undefined;
      } catch {
        return undefined;
      }
    };

    let paused = false;
    v.addEventListener('pause', () => (paused = true), { once: true });
    const p = tryPlay(false);
    if (p) {
      p.catch((err: unknown) => {
        // Paused before it started, which is not autoplay being refused.
        const name = (err as { name?: string } | undefined)?.name;
        if (paused && name === 'AbortError') return;
        // Nor is media that failed: forcing mute would leave the next ad's volume stuck.
        if (this.adVideo !== v || name === 'NotSupportedError') return;
        const p2 = tryPlay(true);
        if (p2)
          p2.catch(() => {
            /* both failed */
          });
      });
    }
  }

  private waitForAdEnd(): Promise<void> {
    return this.adEndPromise || Promise.resolve();
  }

  // ─── SIMID ad duration ────────────────────────────────────────────────────

  /**
   * The ad's media ended inside the duration its SIMID creative asked for: the ad goes on (the
   * creative stays up over the last frame) until that duration elapses, or, for -2, until the
   * creative's `requestStop`. Quartiles and `complete` already fired with the media.
   */
  private holdAdAfterMedia(v: HTMLVideoElement): boolean {
    const change = this.adDurationChange;
    if (!change) return false;
    if (this.heldAfterMedia) {
      // Replayed through native controls: the ad's own clock decides, and the viewer wants it to run.
      this.resumeHeldAd();
      return true;
    }
    const mediaDuration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : v.currentTime || 0;
    if (change.duration !== -2 && change.duration <= mediaDuration) return false;
    change.mediaEndedAt = Date.now();
    change.mediaDuration = mediaDuration;
    const limit = this.cfg.simidMaxExtension;
    change.limitAt = limit > 0 ? change.mediaEndedAt + limit * 1000 : Infinity;
    change.timer = setInterval(() => {
      if (!this.heldPaused) this.tickAdClock();
      else if (this.adDurationChange?.pausedByCreative) this.enforceHoldLimit();
    }, AD_DURATION_TICK_MS);
    this.log('SIMID ad outlasts its media', { duration: change.duration, mediaDuration });
    this.setHeldPlaying(true); // the media's end was reported as a pause
    this.tickAdClock();
    if (change.pauseOnHold) this.pauseHeldAd(change.pauseOnHold === 'creative');
    return true;
  }

  /** The ad's media is over and only its SIMID creative keeps the ad up. */
  private get heldAfterMedia(): boolean {
    return this.adDurationChange?.mediaEndedAt !== undefined;
  }

  private get heldPaused(): boolean {
    return this.adDurationChange?.pausedAt !== undefined;
  }

  /** The ad's media has ended, so the player UI can't read from it whether the ad is running. */
  private setHeldPlaying(playing: boolean): void {
    getOverlayManager(this.ctx.core).update(this.overlayId, { playing });
    this.ctx.events.emit(playing ? 'playing' : 'pause');
  }

  /**
   * `simidMaxExtension` keeps running when the creative pauses itself, or it could block the content
   * for good. The VAST and OMID playback events ended with the media, so those trackers are not told.
   */
  private pauseHeldAd(byCreative = false): void {
    const change = this.adDurationChange;
    if (!change || this.heldPaused) return;
    if (!this.heldAfterMedia) {
      if (this.adVideo?.ended) change.pauseOnHold ??= byCreative ? 'creative' : 'viewer';
      return;
    }
    change.pausedAt = Date.now();
    change.pausedByCreative = byCreative;
    this.simidSession?.pause();
    this.bus.emit('ads:pause', { break: this.currentBreakMeta! });
    this.setHeldPlaying(false);
  }

  private resumeHeldAd(): void {
    const change = this.adDurationChange;
    if (change) change.pauseOnHold = undefined;
    if (change?.pausedAt === undefined) return;
    const paused = Date.now() - change.pausedAt;
    change.mediaEndedAt! += paused;
    if (!change.pausedByCreative) change.limitAt! += paused;
    change.pausedAt = undefined;
    this.simidSession?.resume();
    this.bus.emit('ads:resume', { break: this.currentBreakMeta! });
    this.setHeldPlaying(true);
  }

  private enforceHoldLimit(): void {
    const limitAt = this.adDurationChange?.limitAt;
    if (limitAt === undefined || Date.now() < limitAt) return;
    this.simidStopCode = SIMID_STOP_CODE.PLAYER_INITIATED;
    this.endAd?.();
  }

  /**
   * `ads:timeupdate` follows the SIMID duration when there is one. An unknown one (-2) has no
   * remaining time, and its duration is whatever the ad has run for, never less than the media's.
   */
  private emitAdTime(meta: { kind: string; id: string }, mediaTime: number, mediaDuration: number): void {
    const change = this.adDurationChange;
    const elapsed = this.heldAfterMedia ? this.adElapsedSeconds() : mediaTime;
    if (change?.duration === -2) {
      const duration = Math.max(mediaDuration, elapsed);
      this.bus.emit('ads:timeupdate', { break: meta, currentTime: elapsed, duration });
      return;
    }
    const duration = change?.duration ?? mediaDuration;
    const currentTime = Math.min(elapsed, duration);
    const remainingTime = Math.max(0, duration - currentTime);
    this.bus.emit('ads:timeupdate', { break: meta, currentTime, remainingTime, duration });
  }

  /** Time the ad has run: the playhead, then the unpaused time it has been held after its media. */
  private adElapsedSeconds(): number {
    const change = this.adDurationChange;
    if (change?.mediaEndedAt === undefined) return this.adVideo?.currentTime || 0;
    return change.mediaDuration! + ((change.pausedAt ?? Date.now()) - change.mediaEndedAt) / 1000;
  }

  /** Updates the countdown for a SIMID-set duration, and ends the ad when it runs out. */
  private tickAdClock(): void {
    const change = this.adDurationChange;
    const v = this.adVideo;
    if (!change || !v) return;
    const elapsed = this.adElapsedSeconds();
    const unknown = change.duration === -2;
    const remaining = unknown ? 0 : Math.max(0, change.duration - elapsed);
    try {
      // An unknown duration has no countdown: the overlay shows the time elapsed instead.
      getOverlayManager(this.ctx.core).update(this.overlayId, {
        mode: unknown ? 'normal' : 'countdown',
        duration: unknown ? 0 : change.duration,
        value: unknown ? elapsed : remaining,
        canSeek: false,
        fullscreenEl: this.overlay.parentElement ?? undefined,
        fullscreenVideoEl: v,
      });
    } catch {
      /* ignore */
    }
    if (change.mediaEndedAt !== undefined) {
      this.dom.setSkipClock(elapsed);
      this.emitAdTime(this.currentBreakMeta!, elapsed, change.mediaDuration!);
      // A listener may have skipped the ad.
      if (this.adDurationChange !== change) return;
    }
    if (!unknown && remaining <= 0) {
      this.endAd?.();
      return;
    }
    if (!this.heldPaused) this.enforceHoldLimit();
  }

  private cancelAdDurationChange(): void {
    if (this.adDurationChange?.timer) clearInterval(this.adDurationChange.timer);
    this.adDurationChange = undefined;
  }

  // ─── Session cleanup ──────────────────────────────────────────────────────

  /** @internal */ clearSession(): void {
    this.cancelAdDurationChange();
    this.endAd = undefined;
    this.abortAd = undefined;
    this.sessionGeneration++;
    this.dom.clearSession();
    for (const off of this.sessionUnsubs) off();
    this.sessionUnsubs = [];
    this.tracker = undefined;

    if (this.adEngineDetach) {
      this.adEngineDetach();
      this.adEngineDetach = undefined;
    }

    if (this.adVideo) {
      try {
        this.adVideo.pause();
      } catch {
        /* ignore */
      }
      this.adVideo.remove();
      this.adVideo = undefined;
    }

    try {
      this.overlay
        .querySelectorAll('video.op-ads__media')
        .forEach((n) => n?.parentNode?.removeChild?.(n) ?? n.remove?.());
    } catch {
      /* ignore */
    }

    this.adEndPromise = null;
    this.captionMgr.removeAdCaptions();
    this.overlay.replaceChildren();
  }

  /** An ad that was skipped or failed is taken down before its own `pause`, so the player would go on as playing. */
  private reportAdStopped(): void {
    const { state, events } = this.ctx;
    if (this.adStarted && (state.current === 'playing' || state.current === 'waiting')) events.emit('pause');
  }

  private finish(opts: { resume: boolean; suppressResume?: boolean; kind?: string }): void {
    const { leases } = this.ctx;
    // The content had ended, and has said so: its state comes back without a second `ended`, and playing it would
    // start it over. A pre-roll only plays there when the viewer does start it over.
    const contentOver =
      opts.kind === 'postroll'
        ? !opts.resume && this.contentAtEnd()
        : opts.kind !== 'preroll' && this.ctx.core.media.ended;
    this.clearSession();
    if (this.contentMedia && this.contentHadControls) this.contentMedia.setAttribute('controls', '');
    this.contentMedia = undefined;
    this.contentHadControls = false;
    this.overlay.style.display = 'none';
    this.overlay.replaceChildren();
    leases.release('playback', 'ads');
    this.active = false;
    this.userPlayIntent = false;
    this.captionMgr.restoreActiveTextTrack(this.ctx?.core?.media);
    if (contentOver && !opts.suppressResume) this.ctx.state.transition('ended');
    try {
      getOverlayManager(this.ctx.core).deactivate(this.overlayId);
    } catch {
      /* ignore */
    }

    if (!opts.suppressResume) {
      this.contentHeld = false;
      if (opts.kind !== 'preroll') this.pausedWhileLoading = false;
      this.command(opts.resume && !contentOver ? 'cmd:play' : 'cmd:pause');
    }
  }

  // ─── Logging ──────────────────────────────────────────────────────────────

  protected log(...args: unknown[]): void {
    // eslint-disable-next-line no-console
    if (this.cfg?.debug) console.debug('[player][ads]', ...args);
  }

  protected warn(...args: unknown[]): void {
    // eslint-disable-next-line no-console
    if (this.cfg?.debug) console.warn('[player][ads]', ...args);
  }

  // ─── @internal delegates (used by AdsPlugin for test access) ─────────────

  /** @internal */ getVastXmlText(input: VastInput) {
    return getVastXmlText(input);
  }
  /** @internal */ buildParsedForNonLinearFromXml(xmlText: string) {
    return toXmlDocument(xmlText);
  }
  /** @internal */ computeSkipAtSecondsDelegate(skipOffset: string | undefined, duration: number) {
    return computeSkipAtSeconds(skipOffset, duration);
  }
  /** @internal */ collectPodAdsDelegate(parsed: VastParsed) {
    return collectPodAds(parsed, this.cfg?.preferredMediaTypes);
  }
  /** @internal */ getPrerollBreak() {
    return this.scheduler.getPrerollBreak();
  }
  /** @internal */ getBreakId(b: AdsBreakConfig) {
    return this.scheduler ? this.scheduler.getBreakId(b) : getBreakIdFn(b);
  }
  /** @internal */ async loadVmapAndMerge(existing: AdsBreakConfig[], src?: string) {
    return this.scheduler.loadVmapAndMerge(existing, src);
  }
  /** @internal */ get resolvedBreaks() {
    return this.scheduler?.resolvedBreaks;
  }
  /** @internal */ set resolvedBreaks(v: AdsBreakConfig[]) {
    if (this.scheduler) this.scheduler.resolvedBreaks = v;
  }
  /** @internal */ get pendingPercentBreaks() {
    return this.scheduler?.pendingPercentBreaks;
  }
  /** @internal */ set pendingPercentBreaks(v: AdScheduler['pendingPercentBreaks']) {
    if (this.scheduler) this.scheduler.pendingPercentBreaks = v;
  }
  /** @internal */ get playedBreaks() {
    return this.scheduler?.playedBreaks;
  }
  /** @internal */ get vmapPending() {
    return this.scheduler?.vmapPending;
  }
  /** @internal */ get vmapLoadPromise() {
    return this.scheduler?.vmapLoadPromise;
  }
  /** @internal */ get pendingVmapSrc() {
    return this.scheduler?.pendingVmapSrc;
  }
  /** @internal */ isXmlString(src: string) {
    return this.scheduler?.isXmlString(src);
  }
  /** @internal */ ensureOverlayMounted() {
    return this.dom.ensureOverlayMounted(this.ctx.core.media);
  }
  /** @internal */ mountCompanions(creative: VastParsed) {
    return this.dom.mountCompanions(creative);
  }
  /** @internal */ renderCompanion(companion: VastParsed) {
    return this.dom.renderCompanion(companion);
  }
  /** @internal */ renderNonLinear(nl: VastParsed) {
    return this.dom.renderNonLinear(nl);
  }
  /** @internal */ ensureRawCaptions(mediaFileRaw: VastParsed, creative?: VastParsed) {
    return this.captionMgr.ensureRawCaptions(mediaFileRaw, creative);
  }
  /** @internal */ attachAdCaptionTracks(adVideo: HTMLVideoElement, raw: VastParsed, creative?: VastParsed) {
    return this.captionMgr.attachAdCaptionTracks(adVideo, raw, creative);
  }
}
