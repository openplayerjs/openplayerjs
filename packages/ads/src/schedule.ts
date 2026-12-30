import VMAP from '@dailymotion/vmap';
import type { PluginContext } from '@openplayerjs/core';
import type {
  AdsBreakConfig,
  AdsPluginConfig,
  AdsSource,
  AdsSourceType,
  BreakAt,
  VastInput,
  VastParsed,
} from './types';
import { applyRequestMacros, firePixel, withTimeout } from './ad-tag';
import { parseTimecodeToSeconds } from './vast-parser';

// ─── Standalone utility exports (no class state needed) ───────────────────────

export function normalizeVmapAdSourceFn(adSource: unknown): VastParsed {
  if (!adSource) return undefined;
  if (Array.isArray(adSource)) {
    const arr = adSource as Record<string, unknown>[];
    return arr.find((s) => s?.adTagURI || s?.vastAdData) || arr[0];
  }
  return adSource;
}

export function extractVastTagUriFn(adTagURI: unknown): string | undefined {
  if (!adTagURI) return undefined;
  if (typeof adTagURI === 'string') return adTagURI.trim() || undefined;
  if (typeof adTagURI === 'object') {
    const o = adTagURI as Record<string, unknown>;
    const uri = (o.uri || o.URI || o.value || o.text || o['#text']) as string | undefined;
    if (typeof uri === 'string' && uri.trim()) return uri.trim();
  }
  return undefined;
}

/** An offset of zero is a pre-roll: as a mid-roll it would only start once the content plays. */
export function parseVmapTimeOffsetFn(timeOffset: unknown): {
  at: 'preroll' | 'postroll' | number;
  pendingPercent?: number | null;
} {
  const s = String(timeOffset || '').trim();
  if (!s || s === 'start') return { at: 'preroll' };
  if (s === 'end') return { at: 'postroll' };

  if (s.endsWith('%')) {
    const p = Number(s.slice(0, -1));
    if (Number.isFinite(p) && p >= 0 && p <= 100)
      return p === 0 ? { at: 'preroll' } : { at: 0, pendingPercent: p / 100 };
  }

  const timecode = parseTimecodeToSeconds(s);
  if (timecode !== null) return { at: timecode || 'preroll' };

  const n = Number(s);
  if (Number.isFinite(n) && n > 0) return { at: n };

  return { at: 'preroll' };
}

/** A break plays VAST: a VMAP document is a schedule of its own, and only works in the top-level `sources`. */
export function getVastInputFromBreakFn(b: AdsBreakConfig): { input?: VastInput; sourceType?: AdsSourceType } {
  const isXml = (src: string) => src.trim().startsWith('<');
  if (b.source && b.source.type !== 'VMAP' && typeof b.source.src === 'string' && b.source.src.trim()) {
    const src = b.source.src.trim();
    const t = b.source.type as AdsSourceType;
    return isXml(src)
      ? { input: { kind: 'xml', value: src }, sourceType: t }
      : { input: { kind: 'url', value: src }, sourceType: t };
  }
  const firstSource = Array.isArray(b.sources) ? b.sources.find((s) => s.type !== 'VMAP') : undefined;
  if (firstSource && typeof firstSource.src === 'string' && firstSource.src.trim()) {
    const src = firstSource.src.trim();
    const t = firstSource.type as AdsSourceType;
    return isXml(src)
      ? { input: { kind: 'xml', value: src }, sourceType: t }
      : { input: { kind: 'url', value: src }, sourceType: t };
  }
  return { input: undefined, sourceType: undefined };
}

/** Whether a VMAP `timeOffset` names an ad opportunity (`#1`, `#2`…), which only content with its own ad positions has. */
function isPositionOffset(timeOffset: string): boolean {
  return timeOffset.startsWith('#');
}

const splitBreakType = (breakType: unknown): string[] =>
  String(breakType || '')
    .toLowerCase()
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

/**
 * The source type for a VMAP `breakType`, which may list several (`linear,nonlinear`), preferred first.
 * Undefined when none of them can be played here (`display`).
 */
function sourceTypeForBreakType(breakType: unknown): 'VAST' | 'NONLINEAR' | undefined {
  const types = splitBreakType(breakType);
  if (!types.length) return 'VAST';
  const first = types.find((t) => t === 'linear' || t === 'nonlinear' || t === 'non-linear');
  if (!first) return undefined;
  return first === 'linear' ? 'VAST' : 'NONLINEAR';
}

/** Derives a break's id from an already-computed VAST input, skipping a redundant re-derivation. */
function breakIdFromInput(b: AdsBreakConfig, input?: VastInput, sourceType?: AdsSourceType): string {
  if (b.id) return b.id;
  const key = input?.kind === 'url' ? input.value : 'xml';
  return `${String(b.at)}:${sourceType || 'VAST'}:${key}`;
}

export function getBreakIdFn(b: AdsBreakConfig): string {
  if (b.id) return b.id;
  const { input, sourceType } = getVastInputFromBreakFn(b);
  return breakIdFromInput(b, input, sourceType);
}

type PendingPercentBreak = {
  id: string;
  percent: number;
  once: boolean;
  source?: AdsSource;
  rules?: VmapRules;
};

type VmapBreakEvent = 'breakStart' | 'breakEnd' | 'error';

/** What a VMAP asks of a break besides its ads. */
type VmapRules = {
  tracking: { event: string; url: string }[];
  /** Seconds of content after which the break is due again. */
  repeatAfter?: number;
  allowMultipleAds: boolean;
  followRedirects: boolean;
  /** `breakType` lists `nonlinear` without `linear`. */
  nonLinearOnly: boolean;
  /** Why the break cannot play here, as VMAP's error code. */
  unsupported?: { code: number; message: string };
};

function readVmapRules(el: Element | undefined): VmapRules {
  // Not by tag name: inline VAST has `TrackingEvents` too.
  const childrenOf = (parent: Element | undefined, name: string) =>
    Array.from(parent?.children ?? []).filter((c) => c.localName === name || c.nodeName === `vmap:${name}`);
  const [adSource] = childrenOf(el, 'AdSource');
  const breakType = el?.getAttribute('breakType');
  // XML Schema booleans are also written as 0 and 1.
  const allows = (attribute: string) => !/^\s*(false|0)\s*$/i.test(adSource?.getAttribute(attribute) ?? '');
  return {
    tracking: childrenOf(el, 'TrackingEvents')
      .flatMap((events) => childrenOf(events, 'Tracking'))
      .map((t) => ({ event: t.getAttribute('event') ?? '', url: (t.textContent ?? '').trim() }))
      .filter(({ url }) => url),
    repeatAfter: parseTimecodeToSeconds(el?.getAttribute('repeatAfter') ?? '') || undefined,
    allowMultipleAds: allows('allowMultipleAds'),
    followRedirects: allows('followRedirects'),
    nonLinearOnly: sourceTypeForBreakType(breakType) === 'NONLINEAR' && !splitBreakType(breakType).includes('linear'),
    unsupported: !sourceTypeForBreakType(breakType)
      ? { code: 1003, message: 'Break type not supported' }
      : childrenOf(adSource, 'CustomAdData').length
        ? { code: 1005, message: 'Ad response template not supported' }
        : undefined,
  };
}

/** Ad break as produced by `@dailymotion/vmap`; the library ships no types, so fields stay `unknown`. */
type VmapAdBreak = { breakType?: unknown; timeOffset?: unknown; breakId?: unknown; adSource?: unknown };

/** A namespace-aware DOM query root. `ParentNode` alone lacks `getElementsByTagName*` in the TS lib. */
type DOMQuerier = ParentNode & {
  getElementsByTagNameNS?(ns: string, name: string): HTMLCollectionOf<Element>;
  getElementsByTagName(name: string): HTMLCollectionOf<Element>;
};

function elementsByTag(root: DOMQuerier, localName: string): Element[] {
  try {
    const ns = root.getElementsByTagNameNS?.('*', localName);
    if (ns && ns.length) return Array.from(ns);
  } catch {
    /* ignore */
  }
  try {
    return Array.from(root.getElementsByTagName(localName));
  } catch {
    return [];
  }
}

export class AdScheduler {
  resolvedBreaks: AdsBreakConfig[] = [];
  pendingPercentBreaks: PendingPercentBreak[] = [];
  playedBreaks = new Set<string>();
  vmapPending = false;
  vmapLoadPromise: Promise<void> | null = null;
  pendingVmapSrc?: string;

  /** VMAP breaks without an ad source, which are only reported when the content gets to them. */
  private emptyBreaks: AdsBreakConfig[] = [];
  private vmapRules = new WeakMap<AdsBreakConfig, VmapRules>();

  /** `once: false` breaks played in the current pass over the content, with their cue points. */
  private playedThisPass = new Map<string, BreakAt>();
  /** Where the content ended, until it is played again from the start. */
  private endedAt?: number;
  /** An ad-blocker fallback replaced the schedule: the configured breaks and sources no longer count. */
  private replaced = false;
  /** Bumped by `reset()`: a VMAP response for an earlier source is dropped. */
  private generation = 0;

  // resolvedBreaks/cfg.breaks entries are never mutated after creation (source/sources/id
  // are fixed at construction), so the derived input/sourceType/id triple is safe to cache
  // by object identity. getDueMidrollBreaks runs on every native `timeupdate` while content
  // plays, so recomputing this per break on every tick is pure waste once a break has been
  // seen; the WeakMap keeps this from leaking should a break object ever be dropped.
  private breakMetaCache = new WeakMap<AdsBreakConfig, { input?: VastInput; sourceType?: AdsSourceType; id: string }>();

  /** Inline VAST behind each derived id: breaks with different XML at one cue point are different breaks. */
  private inlineXmlIds = new Map<string, string[]>();

  constructor(
    private cfg: Pick<
      Required<
        Omit<
          AdsPluginConfig,
          | 'mountEl'
          | 'mountSelector'
          | 'nonLinearContainer'
          | 'nonLinearSelector'
          | 'companionContainer'
          | 'companionSelector'
        >
      >,
      'sources' | 'breaks' | 'adSourcesMode' | 'breakTolerance' | 'debug'
    > & { sources: AdsSource[] },
    private ctx: PluginContext,
    private warn: (...args: unknown[]) => void,
    private onVmapError: (err: unknown, src: string) => void | Promise<void>
  ) {}

  /** Limit on the VMAP request, in milliseconds (0: none). */
  requestTimeout = 0;

  isXmlString(src: string): boolean {
    return src.trim().startsWith('<');
  }

  getSource(type: AdsSourceType): AdsSource | undefined {
    return (this.cfg.sources || []).find((s) => s.type === type && typeof s.src === 'string' && s.src.trim());
  }

  getPrimaryVastLikeSource(): AdsSource | undefined {
    return this.getSource('VAST') || this.getSource('NONLINEAR');
  }

  inferSourceTypeForUrl(url: string): 'NONLINEAR' | undefined {
    const sources = this.cfg.sources || [];
    const exact = sources.find((s) => s.src === url);
    if (exact?.type === 'NONLINEAR') return 'NONLINEAR';
    if (sources.length > 0 && sources.every((s) => s.type === 'NONLINEAR')) return 'NONLINEAR';
    return undefined;
  }

  getVastInputFromBreak(b: AdsBreakConfig): { input?: VastInput; sourceType?: AdsSourceType } {
    return getVastInputFromBreakFn(b);
  }

  private resolveBreakMeta(b: AdsBreakConfig): { input?: VastInput; sourceType?: AdsSourceType; id: string } {
    const cached = this.breakMetaCache.get(b);
    if (cached) return cached;
    const { input, sourceType } = this.getVastInputFromBreak(b);
    if (b.source?.type === 'VMAP' || b.sources?.some((s) => s.type === 'VMAP'))
      this.warn('VMAP sources only work in the top-level `sources`; skipped in break', b.id ?? b.at);
    let id = breakIdFromInput(b, input, sourceType);
    if (!b.id && input?.kind === 'xml') id = this.distinctXmlId(id, String(input.value));
    const meta = { input, sourceType, id };
    this.breakMetaCache.set(b, meta);
    return meta;
  }

  /** The first inline document keeps the plain id; others with that id get a number. */
  private distinctXmlId(id: string, xml: string): string {
    const known = this.inlineXmlIds.get(id) ?? [];
    this.inlineXmlIds.set(id, known);
    let index = known.indexOf(xml);
    if (index < 0) index = known.push(xml) - 1;
    return index === 0 ? id : `${id}:${index + 1}`;
  }

  getBreakId(b: AdsBreakConfig): string {
    if (b.id) return b.id;
    return this.resolveBreakMeta(b).id;
  }

  /** Whether a break has had its turn: for good, or with `once: false` until the content reaches it again. */
  isSpent(b: AdsBreakConfig, id = this.getBreakId(b)): boolean {
    return b.once !== false ? this.playedBreaks.has(id) : this.playedThisPass.has(id);
  }

  markPlayed(b: AdsBreakConfig): void {
    const id = this.getBreakId(b);
    if (!this.isSpent(b, id)) this.scheduleRepeat(b, id);
    if (b.once !== false) this.playedBreaks.add(id);
    else this.playedThisPass.set(id, b.at);
  }

  /** VMAP `repeatAfter`. Repeats that the playhead is already past are left out. */
  private scheduleRepeat(b: AdsBreakConfig, id: string): void {
    const rules = this.vmapRules.get(b);
    if (!rules?.repeatAfter || b.at === 'postroll') return;
    const { currentTime, duration } = this.ctx.core.media;
    const from = typeof b.at === 'number' ? b.at : 0;
    const passed = ((currentTime || 0) + (this.cfg.breakTolerance ?? 0.25) - from) / rules.repeatAfter;
    const at = from + rules.repeatAfter * (Math.max(0, Math.floor(passed)) + 1);
    if (at >= duration) return;
    this.addVmapBreak({ ...b, id: `${id}+${rules.repeatAfter}`, at }, rules);
  }

  private addVmapBreak(b: AdsBreakConfig, rules?: VmapRules, list = this.resolvedBreaks): void {
    if (rules) this.vmapRules.set(b, rules);
    (b.source ? list : this.emptyBreaks).push(b);
  }

  /** Sends the trackers the VMAP has for this break, if it comes from one. */
  trackBreak(b: AdsBreakConfig, event: VmapBreakEvent, error?: { code: number; message?: string }): void {
    for (const t of this.vmapRules.get(b)?.tracking ?? [])
      if (t.event === event) firePixel(t.url, error?.code, error?.message);
  }

  /** The limits a VMAP sets on the ad response; undefined without any. */
  responseLimits(b: AdsBreakConfig): { singleAd: boolean; noWrappers: boolean; nonLinearOnly: boolean } | undefined {
    const rules = this.vmapRules.get(b);
    if (!rules || (rules.allowMultipleAds && rules.followRedirects && !rules.nonLinearOnly)) return undefined;
    return {
      singleAd: !rules.allowMultipleAds,
      noWrappers: !rules.followRedirects,
      nonLinearOnly: rules.nonLinearOnly,
    };
  }

  private reportEmptyBreaks(isDue: (at: BreakAt) => boolean): void {
    for (const b of this.emptyBreaks.filter((b) => isDue(b.at) && !this.isSpent(b))) {
      this.markPlayed(b);
      this.trackBreak(b, 'breakStart');
      const unsupported = this.vmapRules.get(b)?.unsupported;
      if (unsupported) this.trackBreak(b, 'error', unsupported);
      this.trackBreak(b, 'breakEnd');
    }
  }

  /** The content's playhead moved: `once: false` breaks it is now before can play again. */
  contentAt(time: number): void {
    const tolerance = this.cfg.breakTolerance ?? 0.25;
    this.resolvePercentBreaks();
    this.reportEmptyBreaks((at) => at === 'preroll' || (typeof at === 'number' && time + tolerance >= at));
    const afterEnd = this.endedAt !== undefined && time < this.endedAt - tolerance;
    if (afterEnd && time <= tolerance) {
      this.contentRestarted();
      return;
    }
    // Back in the middle, the breaks before the playhead stay played.
    for (const [id, at] of this.playedThisPass) {
      const ahead = typeof at === 'number' ? time < at - tolerance : afterEnd && at === 'postroll';
      if (ahead) this.playedThisPass.delete(id);
    }
  }

  /**
   * The content is asked to play. Replaying it starts a new pass, whether it is still at its end or, as with
   * the play button, was rewound just before: no `timeupdate` has reported that yet.
   */
  contentPlays(time: number, ended: boolean): void {
    if (ended && this.endedAt !== undefined) this.contentRestarted();
    else this.contentAt(time);
  }

  contentEnded(time: number): void {
    this.endedAt = time;
    this.reportEmptyBreaks((at) => at === 'postroll');
  }

  private contentRestarted(): void {
    this.endedAt = undefined;
    this.playedThisPass.clear();
  }

  /** Swaps the whole schedule, the configured breaks and sources included, for `breaks`. */
  replaceSchedule(breaks: AdsBreakConfig[]): void {
    this.resolvedBreaks = [...breaks];
    this.pendingPercentBreaks = [];
    this.emptyBreaks = [];
    this.replaced = true;
  }

  getPrerollBreak(): AdsBreakConfig | undefined {
    for (const b of this.resolvedBreaks) {
      if (b.at !== 'preroll') continue;
      const { input, id } = this.resolveBreakMeta(b);
      if (!input) continue;
      if (this.isSpent(b, id)) continue;
      return b;
    }

    if (this.replaced) return undefined;

    for (const b of this.cfg.breaks) {
      if (b.at !== 'preroll') continue;
      const { input, id } = this.resolveBreakMeta(b);
      if (!input) continue;
      if (this.isSpent(b, id)) continue;
      return b;
    }

    // `rebuild()` already made prerolls of the sources, a waterfall's backups included.
    const madeFromSources = !this.cfg.breaks.length && this.resolvedBreaks.some((b) => b.at === 'preroll');
    const hasExplicitPrerolls = this.cfg.breaks.some((b) => b.at === 'preroll');
    if (!hasExplicitPrerolls && !madeFromSources) {
      const primary = this.getPrimaryVastLikeSource();
      if (primary?.src) {
        const b: AdsBreakConfig = { at: 'preroll', source: { type: primary.type, src: primary.src }, once: true };
        const id = this.getBreakId(b);
        if (!this.playedBreaks.has(id)) return b;
      }
    }
    return undefined;
  }

  getPostrollBreak(): AdsBreakConfig | undefined {
    for (const b of this.resolvedBreaks) {
      if (b.at !== 'postroll') continue;
      const { input, id } = this.resolveBreakMeta(b);
      if (!input) continue;
      if (this.isSpent(b, id)) continue;
      return b;
    }
    return undefined;
  }

  /** Percentages get their time once the duration is known. */
  private resolvePercentBreaks(): void {
    const { duration } = this.ctx.core.media;
    if (!this.pendingPercentBreaks.length || !Number.isFinite(duration) || duration <= 0) return;
    for (const { id, percent, once, source, rules } of this.pendingPercentBreaks.splice(0))
      this.addVmapBreak({ id, at: duration * percent, once, source }, rules);
  }

  getDueMidrollBreaks(currentTime: number): AdsBreakConfig[] {
    this.resolvePercentBreaks();
    const due: AdsBreakConfig[] = [];
    for (const b of this.resolvedBreaks) {
      if (typeof b.at !== 'number') continue;
      const { input, id } = this.resolveBreakMeta(b);
      if (!input) continue;
      if (this.isSpent(b, id)) continue;
      if (currentTime + (this.cfg.breakTolerance ?? 0.25) >= b.at) due.push(b);
    }
    due.sort((a, b) => (a.at as number) - (b.at as number));
    return due;
  }

  getDueMidrollBreak(currentTime: number): AdsBreakConfig | undefined {
    return this.getDueMidrollBreaks(currentTime)[0];
  }

  /** `deferVmap`: the VMAP is requested when the content plays, as with `preload="none"`. */
  rebuild(deferVmap = false) {
    const combined: AdsBreakConfig[] = [...(this.cfg.breaks || [])];

    if (combined.length === 0) {
      const vastLikeSources = this.cfg.sources.filter(
        (s) => (s.type === 'VAST' || s.type === 'NONLINEAR') && s.src?.trim()
      );

      if (vastLikeSources.length > 0) {
        if (this.cfg.adSourcesMode === 'playlist') {
          for (const src of vastLikeSources) {
            combined.push({ at: 'preroll', source: { type: src.type, src: src.src }, once: true });
          }
        } else if (vastLikeSources.length > 1) {
          combined.push({ at: 'preroll', source: vastLikeSources[0], sources: vastLikeSources, once: true });
        } else {
          combined.push({ at: 'preroll', source: vastLikeSources[0], once: true });
        }
      }
    }

    // Before the VMAP: an inline document is merged before `loadVmapAndMerge` returns.
    this.resolvedBreaks = combined;

    const vmap = this.getSource('VMAP');
    if (vmap?.src) {
      const media = this.ctx?.core?.media;
      const preload = media ? (media.getAttribute('preload') || media.preload || '').toLowerCase() : '';
      if (preload === 'none' || deferVmap) {
        this.pendingVmapSrc = vmap.src;
      } else {
        this.vmapPending = true;
        this.vmapLoadPromise = this.loadVmapAndMerge(combined, vmap.src);
      }
    }
  }

  normalizeVmapAdSource(adSource: unknown): VastParsed {
    return normalizeVmapAdSourceFn(adSource);
  }

  extractVastTagUri(adTagURI: unknown): string | undefined {
    return extractVastTagUriFn(adTagURI);
  }

  parseVmapTimeOffset(timeOffset: unknown): { at: 'preroll' | 'postroll' | number; pendingPercent?: number | null } {
    return parseVmapTimeOffsetFn(timeOffset);
  }

  async loadVmapAndMerge(existing: AdsBreakConfig[], vmapSrc?: string) {
    const { generation } = this;
    let requestedSrc = '';
    try {
      const src = (vmapSrc || this.getSource('VMAP')?.src || '').trim();
      if (!src) return;

      requestedSrc = src;
      const xmlText = this.isXmlString(src)
        ? src
        : await withTimeout(
            fetch(applyRequestMacros(src)).then((r) => {
              if (!r.ok) throw new Error(`VMAP request failed: ${r.status}`);
              return r.text();
            }),
            this.requestTimeout
          );
      if (generation !== this.generation) return;

      const xmlDoc = new DOMParser().parseFromString(xmlText, 'text/xml');
      const vmapBreaks: AdsBreakConfig[] = [];
      const prevPendingCount = this.pendingPercentBreaks.length;

      let breaks: VmapAdBreak[] = [];
      try {
        const vmap = new VMAP(xmlDoc);
        breaks = Array.isArray(vmap?.adBreaks) ? (vmap.adBreaks as VmapAdBreak[]) : [];
      } catch (err) {
        this.warn('VMAP library parse failed, falling back to XML parser', err);
        this.parseVmapFallback(xmlDoc, vmapBreaks, prevPendingCount);
        this.resolvedBreaks = [...existing, ...vmapBreaks];
        return;
      }

      const adBreakEls = elementsByTag(xmlDoc, 'AdBreak');

      for (let i = 0; i < breaks.length; i++) {
        const b = breaks[i];
        const type = sourceTypeForBreakType(b?.breakType);
        if (!type) continue;

        const rawOffset = String(b?.timeOffset || '').trim();
        if (isPositionOffset(rawOffset)) continue;
        const id = `${b?.breakId || 'vmap'}:${rawOffset || 'start'}:${i}`;
        const { at, pendingPercent } = this.parseVmapTimeOffset(rawOffset);

        const adSource = this.normalizeVmapAdSource(b?.adSource);
        const vastInline = adSource?.vastAdData;
        const vastTag = adSource?.adTagURI;
        const url = this.extractVastTagUri(vastTag);
        let xml: string | undefined;

        if (vastInline) {
          if (typeof vastInline === 'string') xml = vastInline;
          else if (vastInline?.nodeType) xml = new XMLSerializer().serializeToString(vastInline);
        }

        if (!url && !xml) continue;

        const source: AdsSource = { type, src: url ? url : xml! };
        const rules = readVmapRules(adBreakEls[i]);

        if (pendingPercent != null) {
          this.pendingPercentBreaks.push({ id, percent: pendingPercent, once: true, source, rules });
          continue;
        }

        const timeOffset = rawOffset || (at === 'postroll' ? 'end' : 'start');
        this.addVmapBreak({ id, at, once: true, timeOffset, source }, rules, vmapBreaks);
      }

      const libBreakCount = vmapBreaks.length + (this.pendingPercentBreaks.length - prevPendingCount);
      const libraryUnderCounted = libBreakCount < adBreakEls.length;
      if (libraryUnderCounted) {
        vmapBreaks.length = 0;
        this.pendingPercentBreaks.splice(prevPendingCount);
      }

      if (vmapBreaks.length === 0 && this.pendingPercentBreaks.length === prevPendingCount) {
        this.parseVmapFallback(xmlDoc, vmapBreaks, prevPendingCount);
      }

      this.resolvedBreaks = [...existing, ...vmapBreaks];
    } catch (err) {
      if (generation !== this.generation) return;
      this.warn('VMAP load/parse failed', err);
      await this.onVmapError(err, requestedSrc);
    } finally {
      if (generation === this.generation) this.vmapPending = false;
    }
  }

  private parseVmapFallback(xmlDoc: XMLDocument, vmapBreaks: AdsBreakConfig[], _prevPendingCount: number) {
    const adBreakEls = elementsByTag(xmlDoc, 'AdBreak');
    for (let i = 0; i < adBreakEls.length; i++) {
      const el = adBreakEls[i];
      // Without one, the break is only reported.
      const type = sourceTypeForBreakType(el.getAttribute('breakType'));

      const rawOffset = String(el.getAttribute('timeOffset') || '').trim();
      if (isPositionOffset(rawOffset)) {
        this.warn('VMAP position offsets are not supported; break skipped', rawOffset);
        continue;
      }
      const breakId = el.getAttribute('breakId') || el.getAttribute('id') || 'vmap-fb';
      const id = `${breakId}:${rawOffset || 'start'}:${i}`;
      const { at, pendingPercent } = this.parseVmapTimeOffset(rawOffset);

      const adSourceEls = elementsByTag(el, 'AdSource');
      const adSrc = adSourceEls[0];
      let url: string | undefined;
      let xml: string | undefined;

      if (adSrc) {
        const uriEls = elementsByTag(adSrc, 'AdTagURI');
        if (uriEls.length) url = (uriEls[0].textContent || '').trim() || undefined;
        if (!url) {
          const dataEls = elementsByTag(adSrc, 'VASTAdData');
          if (dataEls.length) {
            // Inline VAST is either child elements or CDATA; textContent would strip the former's tags.
            const vastEl = dataEls[0].firstElementChild;
            xml = vastEl ? new XMLSerializer().serializeToString(vastEl) : dataEls[0].textContent?.trim() || undefined;
          }
        }
      }

      const src = url ?? xml;
      const source: AdsSource | undefined = src && type ? { type, src } : undefined;
      const rules = readVmapRules(el);

      if (pendingPercent != null) {
        this.pendingPercentBreaks.push({ id, percent: pendingPercent, once: true, source, rules });
        continue;
      }

      const timeOffset = rawOffset || (at === 'postroll' ? 'end' : 'start');
      this.addVmapBreak({ id, at, once: true, timeOffset, ...(source && { source }) }, rules, vmapBreaks);
    }
  }

  reset() {
    this.generation++;
    this.replaced = false;
    this.contentRestarted();
    this.playedBreaks.clear();
    this.vmapLoadPromise = null;
    this.vmapPending = false;
    this.pendingVmapSrc = undefined;
    this.pendingPercentBreaks = [];
    this.emptyBreaks = [];
    this.resolvedBreaks = [];
  }
}
