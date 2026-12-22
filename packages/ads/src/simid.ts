/**
 * SimidSession — IAB SIMID 1.2 (Secure Interactive Media Interface Definition) implementation.
 *
 * SIMID 1.2 session initialization sequence:
 *  1. Creative → Player : createSession  (with sessionId)
 *  2. Player  → Creative: resolve        (acks createSession)
 *  3. Player  → Creative: SIMID:Player:init (environmentData + creativeData)
 *  4. Creative → Player : resolve        (acks init)
 *  5. Creative → Player : SIMID:Creative:ready
 *  6. Player  → Creative: SIMID:Player:startCreative
 *  7. Creative → Player : resolve        (acks startCreative)
 *
 * The low-level postMessage wire protocol (message counter, format detection,
 * origin pinning, send/resolve/reject, inbound parsing) lives in the
 * `SimidRpcChannel` base class; this file owns the higher-level session logic
 * (init handshake, creative-ready, media bridging, lifecycle).
 *
 * Message format notes:
 *  - Some SIMID creatives post messages as JSON-encoded strings rather than plain objects.
 *    SimidRpcChannel handles both and auto-detects the outgoing format.
 *  - Older creatives may skip createSession and go straight to SIMID:Creative:ready.
 *    onCreativeReady() falls back to sending init + startCreative in that case.
 *
 * Spec: https://iabtechlab.com/standards/simid/
 */

import { SIMID_DEFAULT_HEIGHT_PX, SIMID_DEFAULT_WIDTH_PX } from './constants';
import { SIMID_CREATIVE, SIMID_MEDIA, SIMID_PLAYER } from './simid-protocol';
import type { SimidMessage } from './simid-protocol';
import { SimidRpcChannel } from './simid-rpc';

// Re-export the protocol constants so consumers importing from '@openplayerjs/ads'
// (via index.ts) keep working after the transport split.
export { SIMID_CREATIVE, SIMID_MEDIA, SIMID_PLAYER } from './simid-protocol';

// ─── Types ───────────────────────────────────────────────────────────────────

// Player error codes used in `reject` replies (SIMID "Error Codes").
const ERROR_UNSPECIFIED = 1200;
const ERROR_DURATION = 1202;
const ERROR_NAVIGATION = 1214;

/** `SIMID:Player:adStopped` codes (SIMID "StopCode"). */
export const SIMID_STOP_CODE = {
  UNSPECIFIED: 0,
  USER_INITIATED: 1,
  MEDIA_PLAYBACK_COMPLETE: 2,
  PLAYER_INITIATED: 3,
  CREATIVE_INITIATED: 4,
  NON_LINEAR_DURATION_COMPLETE: 5,
} as const;
export type SimidStopCode = (typeof SIMID_STOP_CODE)[keyof typeof SIMID_STOP_CODE];

/** Position and size of an element, in the viewport's coordinates. */
export type SimidDimensions = { x: number; y: number; width: number; height: number };

export type SimidCallbacks = {
  /** Return `false` if the ad cannot be skipped now; the creative's request is rejected. */
  onSkip: () => boolean | void;
  onStop: () => void;
  onPause: () => void;
  /** Return `false` if the ad's media cannot play now; the creative's request is rejected. */
  onPlay: () => boolean | void;
  onClickThrough: (url: string) => void;
  /** A click-through the creative already opened itself; only tracking is needed. */
  onCreativeClickThrough?: (url: string) => void;
  /** Return `false` if the trackers were not sent; the creative's request is rejected. */
  onTrackingEvent: (event: string, data?: unknown) => boolean | void;
  onFatal: (errorCode: number, reason: string) => void;
  /** Apply the volume the creative asked for; return `false` if it was not applied. */
  onChangeVolume?: (volume: number, muted: boolean) => boolean | void;
  onLog?: (data: unknown) => void;
  /**
   * Non-linear ads: the creative asked to expand. Pause the content, enlarge the creative, and
   * return where it now is; return `false` to refuse. Without this callback every request is refused.
   */
  onExpandNonlinear?: () => SimidDimensions | false;
  /** Non-linear ads: the creative asked to collapse. Restore its size and resume the content. */
  onCollapseNonlinear?: () => void;
  /**
   * Called when the creative requests a duration change (SIMID:Creative:requestChangeAdDuration).
   * The handler receives the new ad duration in seconds (-2 = unknown: the ad lasts until the
   * creative's `requestStop`) and resolve/reject callbacks. Providing it advertises
   * `variableDurationAllowed: true`, under which the player must also honour pause, play and stop
   * requests. If omitted the player auto-rejects the request.
   */
  onRequestChangeAdDuration?: (
    duration: number,
    resolve: () => void,
    reject: (errorCode: number, reason: string) => void
  ) => void;
};

/** Creative-specific metadata extracted from the VAST creative object. */
export type SimidCreativeInfo = {
  /** VAST <AdParameters> content (required by spec, use '' when absent). */
  adParameters?: string;
  /** VAST <ClickThrough> URL for the ad. */
  clickThruUri?: string;
  /** The player shows its own skip control for this ad. */
  skippable?: boolean;
  /** Set for a non-linear ad: how long, in seconds, the player intends to show it. */
  nonlinearDuration?: number;
};

// ─── SimidSession ─────────────────────────────────────────────────────────────

export class SimidSession extends SimidRpcChannel {
  private initSent = false;
  private initPromise: Promise<unknown> | null = null;
  private started = false;
  private destroyed = false;
  private mediaListeners: { event: string; handler: EventListener }[] = [];
  private visibilityHandler: (() => void) | null = null;

  constructor(
    iframe: HTMLIFrameElement,
    private adVideo: HTMLVideoElement,
    private callbacks: SimidCallbacks,
    private creativeInfo?: SimidCreativeInfo
  ) {
    super(iframe, (data) => {
      if (!this.destroyed) this.handleMessage(data);
    });
    this.bindMediaEvents();
  }

  /** True once the handshake began, i.e. there is a creative to tell the ad ended. */
  get initialized(): boolean {
    return this.initSent && !this.destroyed;
  }

  // ─── Message dispatch ─────────────────────────────────────────────────────

  private handleMessage(data: SimidMessage) {
    // Let the RPC layer settle any pending resolve/reject first.
    if (this.resolvePending(data)) return;

    // Support both SIMID 1.2 (messageId) and legacy (msgId) fields.
    const incomingId = data.messageId ?? data.msgId ?? 0;

    switch (data.type) {
      // ── SIMID 1.2 session init ───────────────────────────────────────────

      case 'createSession':
        this.onCreateSession(incomingId, data.sessionId || '');
        break;

      case SIMID_CREATIVE.GET_MEDIA_STATE:
        this.sendResolve(incomingId, this.getMediaState());
        break;

      case SIMID_CREATIVE.READY:
        void this.onCreativeReady();
        break;

      // ── Creative → Player commands ───────────────────────────────────────

      case SIMID_CREATIVE.REQUEST_SKIP:
        if (this.callbacks.onSkip() === false) this.sendReject(incomingId, ERROR_UNSPECIFIED, 'Ad cannot be skipped');
        else this.sendResolve(incomingId);
        break;

      case SIMID_CREATIVE.REQUEST_STOP:
        this.callbacks.onStop();
        this.sendResolve(incomingId);
        break;

      case SIMID_CREATIVE.REQUEST_PAUSE:
        this.callbacks.onPause();
        this.sendResolve(incomingId);
        break;

      case SIMID_CREATIVE.REQUEST_PLAY:
        if (this.callbacks.onPlay() === false) this.sendReject(incomingId, ERROR_UNSPECIFIED, 'The ad media has ended');
        else this.sendResolve(incomingId);
        break;

      case SIMID_CREATIVE.CLICK_THROUGH:
      case 'SIMID:Creative:clickThrough': // pre-spec name
        this.onClickThru(incomingId, data.args);
        break;

      case SIMID_CREATIVE.REPORT_TRACKING: {
        const trackingEvent = String(data.args?.event || data.args?.trackingEvent || '');
        if (this.callbacks.onTrackingEvent(trackingEvent, data.args) === false) {
          this.sendReject(incomingId, ERROR_UNSPECIFIED, 'Trackers were not sent');
        } else {
          this.sendResolve(incomingId);
        }
        break;
      }

      case SIMID_CREATIVE.REQUEST_CHANGE_VOLUME: {
        const volume = data.args?.volume;
        const muted = data.args?.muted;
        const valid = typeof volume === 'number' && volume >= 0 && volume <= 1 && typeof muted === 'boolean';
        if (!valid || !this.callbacks.onChangeVolume || this.callbacks.onChangeVolume(volume, muted) === false) {
          this.sendReject(incomingId, ERROR_UNSPECIFIED, 'Volume was not changed');
        } else {
          this.sendResolve(incomingId);
        }
        break;
      }

      case SIMID_CREATIVE.REQUEST_NAVIGATION:
        // On the web the creative opens the landing page itself (`navigationSupport: 'adHandles'`).
        this.sendReject(incomingId, ERROR_NAVIGATION, 'The creative handles navigation');
        break;

      case SIMID_CREATIVE.REQUEST_EXIT_FULLSCREEN:
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().then(
            () => this.sendResolve(incomingId),
            () => this.sendReject(incomingId, ERROR_UNSPECIFIED, 'Exiting fullscreen was denied')
          );
        } else {
          this.sendReject(incomingId, ERROR_UNSPECIFIED, 'Not in fullscreen');
        }
        break;

      case SIMID_CREATIVE.REQUEST_FULLSCREEN: {
        if (document.fullscreenElement) {
          this.sendReject(incomingId, ERROR_UNSPECIFIED, 'Already in fullscreen');
          break;
        }
        const container = (this.iframe.closest('.op-ads') as HTMLElement) ?? this.iframe.parentElement;
        if (container?.requestFullscreen) {
          container.requestFullscreen().then(
            () => this.sendResolve(incomingId),
            () => this.sendReject(incomingId, 403, 'Fullscreen denied')
          );
        } else {
          this.sendReject(incomingId, 403, 'Fullscreen not supported');
        }
        break;
      }

      case SIMID_CREATIVE.REQUEST_RESIZE:
        this.sendResolve(incomingId);
        this.resize(this.iframe.offsetWidth || window.innerWidth, this.iframe.offsetHeight || window.innerHeight).catch(
          () => undefined
        );
        break;

      case SIMID_CREATIVE.EXPAND_NONLINEAR: {
        const dimensions = this.callbacks.onExpandNonlinear?.();
        if (dimensions) this.sendResolve(incomingId, { creativeDimensions: dimensions });
        else this.sendReject(incomingId, ERROR_UNSPECIFIED, 'The ad cannot be expanded');
        break;
      }

      case SIMID_CREATIVE.COLLAPSE_NONLINEAR:
        if (this.callbacks.onCollapseNonlinear) {
          this.callbacks.onCollapseNonlinear();
          this.sendResolve(incomingId);
        } else {
          this.sendReject(incomingId, ERROR_UNSPECIFIED, 'The ad is not expanded');
        }
        break;

      case SIMID_CREATIVE.REQUEST_CHANGE_AD_DURATION: {
        // Seconds, or -2 for an unknown duration.
        const duration = Number(data.args?.duration ?? data.args?.durationChange ?? 0);
        if (duration !== -2 && !(Number.isFinite(duration) && duration > 0)) {
          this.sendReject(incomingId, ERROR_DURATION, 'Invalid ad duration');
        } else if (this.callbacks.onRequestChangeAdDuration) {
          this.callbacks.onRequestChangeAdDuration(
            duration,
            () => this.sendResolve(incomingId, {}),
            (errorCode, reason) => this.sendReject(incomingId, errorCode, reason)
          );
        } else {
          this.sendReject(incomingId, ERROR_DURATION, 'requestChangeAdDuration not supported');
        }
        break;
      }

      case SIMID_CREATIVE.FATAL:
      case 'SIMID:Creative:fatal': // pre-spec name
        this.callbacks.onFatal(
          Number(data.args?.errorCode ?? data.errorCode ?? 901),
          String(data.args?.errorMessage ?? data.reason ?? 'Creative fatal error')
        );
        break;

      case SIMID_CREATIVE.LOG:
        this.callbacks.onLog?.(data.args);
        break;

      default:
        break;
    }
  }

  /** `playerHandles: false` means the creative opens the landing page itself. */
  private onClickThru(messageId: number, args: SimidMessage['args']): void {
    const url = String(args?.url || args?.uri || args?.clickThroughUrl || '');
    if (args?.playerHandles === false) {
      this.callbacks.onCreativeClickThrough?.(url);
      this.sendResolve(messageId);
    } else if (url) {
      this.sendResolve(messageId); // the spec wants the reply before navigating
      this.callbacks.onClickThrough(url);
    } else {
      this.sendReject(messageId, ERROR_NAVIGATION, 'Invalid URI');
    }
  }

  // ─── Session initialization ───────────────────────────────────────────────

  /**
   * SIMID 1.2: creative sends createSession first.
   * Player responds with resolve, then immediately sends init.
   */
  private onCreateSession(messageId: number, sessionId: string): void {
    if (sessionId) this.sessionId = sessionId;
    this.sendResolve(messageId);
    if (!this.initSent) {
      this.initSent = true;
      this.initPromise = this.send(SIMID_PLAYER.INIT, {
        creativeData: this.buildCreativeData(),
        environmentData: this.buildEnvironmentData(),
      })
        .then(() => {
          // Creative resolved SIMID:Player:init → send startCreative immediately.
          // Creatives that never send SIMID:Creative:ready (e.g. Google's compiled sample)
          // rely on this path to trigger the interactive content.
          if (!this.started && !this.destroyed) {
            this.started = true;
            return this.send(SIMID_PLAYER.START_CREATIVE).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
  }

  /**
   * Creative signals it is ready for startCreative.
   * If no createSession was received (older creatives), init is sent here as a fallback.
   */
  private async onCreativeReady(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      if (!this.initSent) {
        // Fallback: older creatives that skip createSession.
        this.initSent = true;
        await this.send(SIMID_PLAYER.INIT, {
          creativeData: this.buildCreativeData(),
          environmentData: this.buildEnvironmentData(),
        });
      } else if (this.initPromise) {
        // Wait for the in-flight init to be acknowledged before startCreative.
        await this.initPromise;
      }
      await this.send(SIMID_PLAYER.START_CREATIVE);
    } catch {
      /* Creative may reject — continue ad playback regardless */
    }
  }

  // ─── Data builders ────────────────────────────────────────────────────────

  private buildEnvironmentData(): Record<string, unknown> {
    const v = this.adVideo;
    const playerRect = this.iframe.getBoundingClientRect();
    const videoRect = v.getBoundingClientRect();
    const pw = Math.round(playerRect.width) || v.offsetWidth || SIMID_DEFAULT_WIDTH_PX;
    const ph = Math.round(playerRect.height) || v.offsetHeight || SIMID_DEFAULT_HEIGHT_PX;
    const vw = Math.round(videoRect.width) || pw;
    const vh = Math.round(videoRect.height) || ph;
    const vol = v.muted ? 0 : Number.isFinite(v.volume) ? v.volume : 1;

    return {
      // ── SIMID 1.2 required fields ────────────────────────────────────────
      videoDimensions: {
        x: Math.round(videoRect.left),
        y: Math.round(videoRect.top),
        width: vw,
        height: vh,
      },
      creativeDimensions: {
        x: Math.round(playerRect.left),
        y: Math.round(playerRect.top),
        width: pw,
        height: ph,
      },
      fullscreen: !!document.fullscreenElement,
      fullscreenAllowed: true,
      navigationSupport: 'adHandles',
      variableDurationAllowed: typeof this.callbacks.onRequestChangeAdDuration === 'function',
      skippableState: this.creativeInfo?.skippable ? 'playerHandles' : 'notSkippable',
      version: '1.2',
      // A non-linear ad has no close control from the player: the creative draws its own.
      ...(this.creativeInfo?.nonlinearDuration === undefined
        ? {}
        : { nonlinearDuration: this.creativeInfo.nonlinearDuration, closeButtonSupport: 'adHandles' }),
      // ── SIMID 1.2 optional fields ────────────────────────────────────────
      siteUrl: typeof window !== 'undefined' ? window.location.href : '',
      muted: v.muted,
      volume: vol,
      // ── Legacy compatibility (older SIMID creatives) ─────────────────────
      playerWidth: pw,
      playerHeight: ph,
      videoDuration: Number.isFinite(v.duration) ? v.duration : 0,
      videoVolume: vol,
    };
  }

  private buildCreativeData(): Record<string, unknown> {
    return {
      adParameters: this.creativeInfo?.adParameters ?? '',
      clickThruUrl: this.creativeInfo?.clickThruUri ?? '',
      clickThruUri: this.creativeInfo?.clickThruUri ?? '',
    };
  }

  /** Current media state snapshot, used to respond to SIMID:Creative:getMediaState. */
  private getMediaState(): Record<string, unknown> {
    const v = this.adVideo;
    return {
      currentSrc: v.currentSrc || v.src || '',
      currentTime: v.currentTime,
      duration: Number.isFinite(v.duration) ? v.duration : 0,
      ended: v.ended,
      muted: v.muted,
      paused: v.paused,
      volume: v.volume,
      fullscreen: !!document.fullscreenElement,
    };
  }

  // ─── Player → Creative public API ─────────────────────────────────────────

  /** Manually send SIMID:Player:init (e.g. when not using the automatic handshake). */
  init(creativeData: Record<string, unknown>, environmentData: Record<string, unknown>): Promise<unknown> {
    return this.send(SIMID_PLAYER.INIT, { creativeData, environmentData });
  }

  /** Manually send SIMID:Player:startCreative. */
  start(): Promise<unknown> {
    return this.send(SIMID_PLAYER.START_CREATIVE);
  }

  progress(currentTime: number, duration: number): void {
    if (this.destroyed) return;
    try {
      this.postMsg({
        type: SIMID_PLAYER.AD_PROGRESS,
        messageId: this.nextMsgId(),
        sessionId: this.sessionId || undefined,
        timestamp: Date.now(),
        args: { currentTime, duration, remainingTime: Math.max(0, duration - currentTime) },
      });
    } catch {
      /* ignore */
    }
  }

  pause(): void {
    if (this.destroyed) return;
    try {
      this.postMsg({
        type: SIMID_PLAYER.AD_PAUSED,
        messageId: this.nextMsgId(),
        sessionId: this.sessionId || undefined,
        timestamp: Date.now(),
        args: {},
      });
    } catch {
      /* ignore */
    }
  }

  resume(): void {
    if (this.destroyed) return;
    try {
      this.postMsg({
        type: SIMID_PLAYER.AD_PLAYING,
        messageId: this.nextMsgId(),
        sessionId: this.sessionId || undefined,
        timestamp: Date.now(),
        args: {},
      });
    } catch {
      /* ignore */
    }
  }

  /**
   * Tells the creative the ad stopped. Resolves once the creative replies. `code` is the spec's
   * stop reason: 0 unspecified, 1 user close, 2 the ad ran its course, 3 player-initiated close,
   * 4 the creative asked to stop, 5 non-linear duration complete.
   */
  stop(code: SimidStopCode = SIMID_STOP_CODE.UNSPECIFIED): Promise<unknown> {
    if (this.destroyed) return Promise.resolve();
    return this.send(SIMID_PLAYER.AD_STOPPED, { code }).catch(() => undefined);
  }

  /** Like `stop()`, for an ad the user skipped. Resolves once the creative replies. */
  skip(): Promise<unknown> {
    if (this.destroyed) return Promise.resolve();
    return this.send(SIMID_PLAYER.AD_SKIPPED).catch(() => undefined);
  }

  volumeChange(volume: number, muted: boolean): void {
    if (this.destroyed) return;
    try {
      this.postMsg({
        type: SIMID_PLAYER.AD_VOLUME,
        messageId: this.nextMsgId(),
        sessionId: this.sessionId || undefined,
        timestamp: Date.now(),
        args: { volume, muted },
      });
    } catch {
      /* ignore */
    }
  }

  adDurationChange(duration: number): void {
    if (this.destroyed) return;
    try {
      this.postMsg({
        type: SIMID_PLAYER.AD_DURATION_CHANGE,
        messageId: this.nextMsgId(),
        sessionId: this.sessionId || undefined,
        timestamp: Date.now(),
        args: { duration },
      });
    } catch {
      /* ignore */
    }
  }

  /** Tells the creative the ad's components changed size. `width`/`height` are kept for older creatives. */
  resize(width: number, height: number): Promise<unknown> {
    const { videoDimensions, creativeDimensions } = this.buildEnvironmentData();
    return this.send(SIMID_PLAYER.RESIZE, {
      videoDimensions,
      creativeDimensions,
      fullscreen: !!document.fullscreenElement,
      width,
      height,
    });
  }

  /** Non-linear ads: the player collapsed the ad itself. Sent before the iframe is resized. */
  collapseNonlinear(): void {
    if (this.destroyed) return;
    try {
      this.postMsg({
        type: SIMID_PLAYER.COLLAPSE_NONLINEAR,
        messageId: this.nextMsgId(),
        sessionId: this.sessionId || undefined,
        timestamp: Date.now(),
        args: {},
      });
    } catch {
      /* ignore */
    }
  }

  fatal(errorCode: number, reason: string): void {
    if (this.destroyed) return;
    try {
      this.postMsg({
        type: SIMID_PLAYER.FATAL,
        messageId: this.nextMsgId(),
        sessionId: this.sessionId || undefined,
        timestamp: Date.now(),
        args: { errorCode, reason },
      });
    } catch {
      /* ignore */
    }
  }

  // ─── Media event bridging ─────────────────────────────────────────────────

  /**
   * Bridge ad video DOM events to SIMID:Media:* postMessages and
   * document visibility changes to SIMID:Player:appBackgrounded/Foregrounded.
   * Called once from the constructor; listeners are cleaned up in destroy().
   */
  private bindMediaEvents(): void {
    const v = this.adVideo;
    const mediaEventMap: [string, string][] = [
      ['durationchange', SIMID_MEDIA.DURATION_CHANGE],
      ['ended', SIMID_MEDIA.ENDED],
      ['error', SIMID_MEDIA.ERROR],
      ['pause', SIMID_MEDIA.PAUSE],
      ['play', SIMID_MEDIA.PLAY],
      ['playing', SIMID_MEDIA.PLAYING],
      ['seeked', SIMID_MEDIA.SEEKED],
      ['seeking', SIMID_MEDIA.SEEKING],
      ['stalled', SIMID_MEDIA.STALLED],
      ['timeupdate', SIMID_MEDIA.TIME_UPDATE],
      ['volumechange', SIMID_MEDIA.VOLUME_CHANGE],
    ];
    for (const [domEvent, simidType] of mediaEventMap) {
      const handler: EventListener = () => {
        if (this.destroyed || !this.sessionId) return;
        try {
          this.postMsg({
            type: simidType,
            messageId: this.nextMsgId(),
            sessionId: this.sessionId || undefined,
            timestamp: Date.now(),
            args: this.getMediaState(),
          });
        } catch {
          /* ignore */
        }
      };
      v.addEventListener(domEvent, handler);
      this.mediaListeners.push({ event: domEvent, handler });
    }

    this.visibilityHandler = () => {
      if (this.destroyed || !this.sessionId) return;
      const type = document.hidden ? SIMID_PLAYER.APP_BACKGROUNDED : SIMID_PLAYER.APP_FOREGROUNDED;
      try {
        this.postMsg({
          type,
          messageId: this.nextMsgId(),
          sessionId: this.sessionId || undefined,
          timestamp: Date.now(),
          args: {},
        });
      } catch {
        /* ignore */
      }
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.destroyChannel();
    for (const { event, handler } of this.mediaListeners) {
      this.adVideo.removeEventListener(event, handler);
    }
    this.mediaListeners = [];
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
  }
}
