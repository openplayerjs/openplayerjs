/**
 * OmidSession — IAB OMID (Open Measurement) session for one ad.
 *
 * The page must load the OM SDK service script and the OMID JS Session Client before
 * ads play. The player uses `window.OmidSessionClient`, which the published client
 * fills with its API under `default` and/or a version key.
 *
 * Verification scripts are handed to the SDK, which loads them according to their
 * access mode. The player does not add them to the page.
 *
 * Spec: https://iabtechlab.com/standards/open-measurement-sdk/
 * Client: https://github.com/InteractiveAdvertisingBureau/Open-Measurement-JSClients
 *
 * Usage:
 *   if (OmidSession.isAvailable()) {
 *     const omid = new OmidSession(adVideo, verifications, 'limited');
 *     omid.loaded();
 *     omid.impression();
 *     omid.start(duration, volume);
 *     // … quartile calls …
 *     omid.destroy();
 *   }
 */

import type { AdVerification, OmidAccessMode } from './types';

/** The package version, written in by the Rollup build; source runs (tests) report `dev`. */
declare const __PACKAGE_VERSION__: string | undefined;
const PARTNER_NAME = 'OpenPlayerJS';
const PARTNER_VERSION = typeof __PACKAGE_VERSION__ === 'string' ? __PACKAGE_VERSION__ : 'dev';

/** What the SDK is told about the ad and its page, beyond the verification scripts. */
export type OmidSessionOptions = {
  /** URL that best represents the page's content. Sent only when set. */
  contentUrl?: string;
  /** The creative's VAST `<UniversalAdId>`. */
  universalAdId?: { value: string; idRegistry: string };
  /** `audio` when the ad's media is audio-only, `display` for an ad without media. Default `video`. */
  creativeType?: 'video' | 'audio' | 'display';
};

// ─── Loose typing for the OMID SDK (loaded at runtime) ───────────────────────

type OmidPlayerState = 'normal' | 'minimized' | 'collapsed' | 'expanded' | 'fullscreen' | 'background';
type OmidInteractionType = 'click' | 'invocationCountExceeded' | 'acceptedLinearInvitation' | 'other';

// The IAB OMID Session Client SDK is loaded at runtime and ships no TypeScript types.
// Per the project's documented `any` exception for external, untyped SDK objects, OMID
// instances are modelled as a single aliased `any` rather than scattering `any` inline.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OmidObject = any;

type OmidSessionEvent = { type?: string };

type OmidAdSession = {
  /** False when the client could not reach the OM SDK service script. */
  isSupported?(): boolean;
  setCreativeType(creativeType: string): void;
  setImpressionType(impressionType: string): void;
  registerSessionObserver(observer: (event: OmidSessionEvent) => void): void;
  error(errorType: string, message: string): void;
  start(): void;
  finish(): void;
};

type OmidAdEvents = {
  impressionOccurred(): void;
  loaded(vastProperties: OmidObject | null): void;
};

type OmidMediaEvents = {
  start(duration: number, mediaPlayerVolume: number): void;
  firstQuartile(): void;
  midpoint(): void;
  thirdQuartile(): void;
  complete(): void;
  pause(): void;
  resume(): void;
  bufferStart(): void;
  bufferFinish(): void;
  skipped(): void;
  volumeChange(mediaPlayerVolume: number): void;
  playerStateChange(playerState: OmidPlayerState): void;
  adUserInteraction(interactionType: OmidInteractionType): void;
};

type OmidSessionClientNamespace = {
  AdSession: new (context: OmidObject) => OmidAdSession;
  AdEvents: new (adSession: OmidAdSession) => OmidAdEvents;
  MediaEvents: new (adSession: OmidAdSession) => OmidMediaEvents;
  Context: new (
    partner: OmidObject,
    verificationScriptResources: OmidObject[],
    contentUrl?: string | null,
    customReferenceData?: string | null,
    universalAdId?: OmidObject
  ) => OmidObject;
  UniversalAdId?: new (value: string, idRegistry: string) => OmidObject;
  Partner: new (name: string, version: string) => OmidObject;
  VerificationScriptResource: new (
    scriptUrl: string,
    vendorKey?: string,
    params?: string,
    accessMode?: string
  ) => OmidObject;
  VastProperties: new (isSkippable: boolean, skipOffset: number, isAutoPlay: boolean, position: string) => OmidObject;
  CreativeType?: { VIDEO: string; AUDIO?: string; HTML_DISPLAY?: string };
  ImpressionType?: { BEGIN_TO_RENDER: string };
};

function getOmidClient(): OmidSessionClientNamespace | null {
  const root = (window as { OmidSessionClient?: Record<string, unknown> }).OmidSessionClient;
  if (!root) return null;
  const client = (root.default ?? Object.values(root)[0]) as OmidSessionClientNamespace | undefined;
  return client?.AdSession ? client : null;
}

/** The client's UniversalAdId, or null: older clients lack it, and it rejects empty fields. */
function universalAdIdFor(omid: OmidSessionClientNamespace, id: OmidSessionOptions['universalAdId']): OmidObject {
  if (!id?.value || !id.idRegistry || !omid.UniversalAdId) return null;
  try {
    return new omid.UniversalAdId(id.value, id.idRegistry);
  } catch {
    return null;
  }
}

// ─── OmidSession ──────────────────────────────────────────────────────────────

export class OmidSession {
  private adSession: OmidAdSession | null = null;
  private mediaEvents: OmidMediaEvents | null = null;
  private adEvents: OmidAdEvents | null = null;
  private destroyed = false;
  private running = false;
  /** Events reported before the SDK confirmed the session, which it would reject. */
  private queue: (() => void)[] = [];

  /** Who integrates OMID here, as the `[OMIDPARTNER]` macro wants it. */
  static readonly partner = `${PARTNER_NAME}/${PARTNER_VERSION}`;

  /**
   * Returns true if the IAB OMID Session Client SDK is present on the page.
   * Call this before constructing OmidSession to avoid unnecessary errors.
   */
  static isAvailable(): boolean {
    return getOmidClient() !== null;
  }

  /**
   * Adds a script to the page with the verification parameters as a data attribute.
   *
   * Not used by the player, and best avoided: the script gets full page access,
   * outside OMID. Pass verifications to the constructor and the SDK loads them.
   */
  static injectVerificationScript(scriptUrl: string, params: string): HTMLScriptElement {
    const s = document.createElement('script');
    s.src = scriptUrl;
    s.async = true;
    if (params) s.setAttribute('data-omid-verification-parameters', params);
    document.head.appendChild(s);
    return s;
  }

  constructor(
    /** The ad's video, or the element of a `display` ad. */
    adElement: HTMLElement,
    verifications: AdVerification[],
    accessMode: OmidAccessMode = 'limited',
    options: OmidSessionOptions = {}
  ) {
    const omid = getOmidClient();
    if (!omid) return; // SDK not loaded — session is a no-op

    try {
      const partner = new omid.Partner(PARTNER_NAME, PARTNER_VERSION);
      const resources = verifications.map(
        (v) =>
          new omid.VerificationScriptResource(v.scriptUrl, v.vendor || undefined, v.params || undefined, accessMode)
      );
      const context: OmidObject = new omid.Context(
        partner,
        resources,
        options.contentUrl || null,
        null,
        universalAdIdFor(omid, options.universalAdId)
      );
      const isDisplay = options.creativeType === 'display';
      if (isDisplay) context.setSlotElement(adElement);
      else context.setVideoElement(adElement);

      const adSession = new omid.AdSession(context);
      // No service script to talk to: nothing would reach the verification scripts.
      if (adSession.isSupported?.() === false) return;
      const creativeTypes = {
        video: omid.CreativeType?.VIDEO ?? 'video',
        audio: omid.CreativeType?.AUDIO ?? 'audio',
        display: omid.CreativeType?.HTML_DISPLAY ?? 'htmlDisplay',
      };
      adSession.setCreativeType(creativeTypes[options.creativeType ?? 'video']);
      adSession.setImpressionType(omid.ImpressionType?.BEGIN_TO_RENDER ?? 'beginToRender');
      this.adEvents = new omid.AdEvents(adSession);
      if (!isDisplay) this.mediaEvents = new omid.MediaEvents(adSession);
      this.adSession = adSession;
      adSession.registerSessionObserver((event) => {
        if (event.type === 'sessionStart') this.flush();
      });
      adSession.start();
    } catch (_) {
      // OMID setup failure must not break ad playback.
      this.adSession = null;
      this.mediaEvents = null;
      this.adEvents = null;
    }
  }

  /** Whether there is a session. Without one, such as when the OMID service does not answer, no script runs. */
  get active(): boolean {
    return this.adSession !== null;
  }

  private flush(): void {
    this.running = true;
    for (const report of this.queue.splice(0)) this.safely(report);
  }

  private safely(report: () => void): void {
    try {
      report();
    } catch {
      /* ignore */
    }
  }

  private report(event: () => void): void {
    if (!this.adSession || this.destroyed) return;
    if (this.running) this.safely(event);
    else this.queue.push(event);
  }

  // ─── Session events ──────────────────────────────────────────────────────────

  impression(): void {
    this.report(() => this.adEvents?.impressionOccurred());
  }

  /** `loaded` of a `display` ad, which has none of the properties of a video. */
  displayLoaded(): void {
    this.report(() => this.adEvents?.loaded(null));
  }

  loaded(isSkippable = false, skipOffset = 0, isAutoPlay = false, position = 'preroll'): void {
    this.report(() => {
      const omid = getOmidClient();
      if (!omid) return;
      this.adEvents?.loaded(new omid.VastProperties(isSkippable, skipOffset, isAutoPlay, position));
    });
  }

  start(duration: number, volume: number): void {
    this.report(() => this.mediaEvents?.start(duration, volume));
  }

  firstQuartile(): void {
    this.report(() => this.mediaEvents?.firstQuartile());
  }

  midpoint(): void {
    this.report(() => this.mediaEvents?.midpoint());
  }

  thirdQuartile(): void {
    this.report(() => this.mediaEvents?.thirdQuartile());
  }

  complete(): void {
    this.report(() => this.mediaEvents?.complete());
  }

  pause(): void {
    this.report(() => this.mediaEvents?.pause());
  }

  resume(): void {
    this.report(() => this.mediaEvents?.resume());
  }

  skipped(): void {
    this.report(() => this.mediaEvents?.skipped());
  }

  volumeChange(volume: number): void {
    this.report(() => this.mediaEvents?.volumeChange(volume));
  }

  playerStateChange(state: OmidPlayerState): void {
    this.report(() => this.mediaEvents?.playerStateChange(state));
  }

  adUserInteraction(interactionType: OmidInteractionType): void {
    this.report(() => this.mediaEvents?.adUserInteraction(interactionType));
  }

  bufferStart(): void {
    this.report(() => this.mediaEvents?.bufferStart());
  }

  bufferFinish(): void {
    this.report(() => this.mediaEvents?.bufferFinish());
  }

  /** Tells the verification scripts that the ad's media failed. */
  error(message: string): void {
    this.report(() => this.adSession?.error('media', message));
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.queue = [];
    this.safely(() => this.adSession?.finish());
    this.adSession = null;
    this.mediaEvents = null;
    this.adEvents = null;
  }
}
