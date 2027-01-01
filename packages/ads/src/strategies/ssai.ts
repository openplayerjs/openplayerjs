import type { PluginContext } from '@openplayerjs/core';
import { getOverlayManager } from '@openplayerjs/core';

import type { AdLifecycleEvent, AdSessionStrategy, AdsPluginConfig } from '../types';
import { SsaiBeaconTracker } from './ssai-tracking';
import { decodeSplice, isAdSegmentationEnd, isAdSegmentationStart, type SpliceCommand } from './scte35';

type SsaiBreak = {
  id: string;
  /** splice_event_id / segmentation_event_id, when the cue was decoded. */
  eventId?: number;
  /** segmentation_type_id of a time_signal break. */
  typeId?: number;
  startTimeSec: number;
  durationSec: number | null;
  firedQuartiles: Set<number>;
  /** Ads seen so far in the break (segmentation types 0x30/0x32). */
  adCount: number;
  /** The ad on screen: its index and segmentation_event_id. */
  ad?: { index: number; eventId?: number };
  /** segmentation_event_ids of the ads started so far. */
  adEvents: Set<number>;
};

type EndReason = 'complete' | 'seek' | 'cancel' | 'source';

/** Segmentation types that mark one advertisement inside a break (provider / distributor ad). */
const AD_SEGMENT_START = new Set([0x30, 0x32]);
const AD_SEGMENT_END = new Set([0x31, 0x33]);

/** A seek further than this from a break's span leaves the break. */
const SEEK_SLACK_S = 0.5;
/** An IN cue this close to the announced end of a break ends it as played in full. */
const COMPLETE_SLACK_S = 0.5;
const OVERLAY_ID = 'ads-ssai';

/**
 * Resolves a SCTE35-IN cue's id back to its open break's id. Some hls.js builds/tests mint a
 * `-in` suffix on the end-cue id instead of reusing the start-cue id verbatim.
 */
function resolveEndBreakId(activeBreaks: ReadonlyMap<string, SsaiBreak>, id: string): string {
  return activeBreaks.has(id) ? id : id.endsWith('-in') ? id.slice(0, -3) : id;
}

/** Non-standard SCTE-35 fields hls.js attaches to metadata cues (DataCue / VTTCue / legacy). */
type RawCue = TextTrackCue & {
  data?: ArrayBuffer;
  value?: { key?: string; data?: ArrayBuffer | string } | ArrayBuffer | Uint8Array | string;
  scte35Out?: unknown;
  scte35In?: unknown;
  scte35Cmd?: unknown;
  attr?: Record<string, unknown>;
};

function cueDuration(cue: TextTrackCue): number | null {
  return Number.isFinite(cue.endTime) && cue.endTime > cue.startTime ? cue.endTime - cue.startTime : null;
}

function asSpliceSource(v: unknown): ArrayBuffer | Uint8Array | string | null {
  return v instanceof ArrayBuffer || v instanceof Uint8Array || typeof v === 'string' ? v : null;
}

/**
 * Server-side ad insertion strategy.
 *
 * Responsibilities:
 *  - Discover hls.js metadata TextTrack objects created by
 *    `enableDateRangeMetadataCues` / `enableID3MetadataCues`.
 *  - Subscribe to DOM `cuechange` events; parse SCTE-35 splice_insert and time_signal
 *    (segmentation descriptor) commands from active cues.
 *  - Track active ad breaks, the ads inside them, and emit IAB quartiles via `timeupdate`.
 *  - Show the break on the player's overlay (ad label, countdown, no seeking).
 *  - Report all lifecycle events through the configured `AdEventSink`.
 *
 * What this strategy does NOT do:
 *  - Fetch VAST/VMAP (no outbound ad-tagged network requests — ad-blocker-proof).
 *  - Render an ad <video> element (the content stream IS the ad stream).
 *  - Acquire a playback lease (the stream is continuous).
 *  - Fire ad-server beacons from the cues: with `ssai.tracking` set, `SsaiBeaconTracker` fires
 *    them from the stitcher's tracking metadata on its own timeline; otherwise the stitching
 *    service reports server-side, or the integrator does it from `eventSink`.
 */
export class SsaiAdStrategy implements AdSessionStrategy {
  readonly mode = 'ssai' as const;

  private ctx!: PluginContext;
  private sink: (e: AdLifecycleEvent) => void = () => undefined;
  private label = 'Ad';

  private boundTracks = new Set<TextTrack>();
  private activeBreaks = new Map<string, SsaiBreak>();
  /** Breaks already shown: a cue seen again (seek back, cue re-entry) is not a new impression. */
  private finishedBreaks = new Set<string>();
  /** Event ids withdrawn by a cancel before (or while) their cue was active. */
  private cancelledEvents = new Set<number>();
  /** Cue segments already reported as an ad of a break: every `cuechange` lists all the active cues again. */
  private adSegments = new Set<string>();
  private cleanups: (() => void)[] = [];
  private overlayShown = false;
  /** Between `seeking` and `seeked`. */
  private seeking = false;
  private beacons?: SsaiBeaconTracker;

  init(ctx: PluginContext, config: AdsPluginConfig): void {
    this.ctx = ctx;
    this.sink = config.ssai?.eventSink ?? config.eventSink ?? (() => undefined);
    this.label = config.labels?.advertisement || 'Ad';

    const { media } = ctx.core;
    if (config.ssai?.tracking) {
      const beacons = new SsaiBeaconTracker(config.ssai.tracking);
      this.beacons = beacons;
      this.cleanups.push(() => beacons.destroy());
      beacons.load(media.currentSrc || media.src || '');
    }

    // Scan tracks already present (e.g. when hls.js loaded before setup()).
    this.scanTracks(media);

    // Watch for future metadata tracks (added as hls.js parses the manifest).
    const onAddTrack = (e: Event) => {
      const track = (e as TrackEvent).track;
      if (track?.kind === 'metadata') this.bindTrack(track);
    };
    media.textTracks.addEventListener('addtrack', onAddTrack);
    this.cleanups.push(() => media.textTracks.removeEventListener('addtrack', onAddTrack));

    // Belt-and-suspenders: also react to the bus event fired by HlsMediaEngine
    // after subtitle/metadata track list changes.
    this.cleanups.push(ctx.on('texttrack:listchange', () => this.scanTracks(media)));

    // Browsers fire timeupdate at the seek target before seeked; progress waits for seeked,
    // which decides whether the seek left the break or jumped quartiles.
    const onSeeking = () => {
      this.seeking = true;
      this.beacons?.onSeeking();
    };
    media.addEventListener('seeking', onSeeking);
    this.cleanups.push(() => media.removeEventListener('seeking', onSeeking));

    const onTimeUpdate = () => {
      this.beacons?.onTimeUpdate(media.currentTime);
      if (!this.seeking) this.checkProgress(media.currentTime);
    };
    media.addEventListener('timeupdate', onTimeUpdate);
    this.cleanups.push(() => media.removeEventListener('timeupdate', onTimeUpdate));

    const onPlaying = () => this.beacons?.onPlaying(media.currentTime);
    media.addEventListener('playing', onPlaying);
    this.cleanups.push(() => media.removeEventListener('playing', onPlaying));

    const onSeeked = () => {
      this.seeking = false;
      this.beacons?.onSeeked(media.currentTime);
      this.onSeeked(media.currentTime);
    };
    media.addEventListener('seeked', onSeeked);
    this.cleanups.push(() => media.removeEventListener('seeked', onSeeked));

    this.cleanups.push(
      ctx.on('source:set', (src) => {
        this.beacons?.load(src);
        // A seek in progress is dropped with the old source, without a `seeked`.
        this.seeking = false;
        for (const id of [...this.activeBreaks.keys()]) this.endBreak(id, 'source');
        this.finishedBreaks.clear();
        this.cancelledEvents.clear();
        this.adSegments.clear();
      })
    );
  }

  destroy(): void {
    for (const off of this.cleanups) off();
    this.cleanups = [];
    this.beacons = undefined;
    this.boundTracks.clear();
    this.activeBreaks.clear();
    this.finishedBreaks.clear();
    this.cancelledEvents.clear();
    this.adSegments.clear();
    this.seeking = false;
    this.hideOverlay();
  }

  // ─── Private ────────────────────────────────────────────────────────────────

  private scanTracks(media: HTMLMediaElement): void {
    for (const t of media.textTracks) {
      if (t.kind === 'metadata') this.bindTrack(t);
    }
  }

  private bindTrack(track: TextTrack): void {
    if (this.boundTracks.has(track)) return;
    this.boundTracks.add(track);
    // 'hidden' activates cue timing without rendering anything.
    track.mode = 'hidden';

    const onCueChange = () => this.handleActiveCues(track);
    track.addEventListener('cuechange', onCueChange);
    this.cleanups.push(() => track.removeEventListener('cuechange', onCueChange));
  }

  private handleActiveCues(track: TextTrack): void {
    const cues = track.activeCues;
    if (!cues) return;
    for (const cue of cues) this.processCue(cue);
  }

  private processCue(cue: TextTrackCue): void {
    const raw = cue as RawCue;
    const id = cue.id || String(cue.startTime);

    // ── ID3 / DataCue path (enableID3MetadataCues) ───────────────────────────
    if (raw.data instanceof ArrayBuffer) {
      const cmd = decodeSplice(raw.data);
      if (cmd) this.applyCommand(cmd, cue, id, cmd.type === 'splice_insert' ? cmd.durationSecs : null);
      return;
    }

    // ── EXT-X-DATERANGE / VTTCue path (enableDateRangeMetadataCues) ─────────
    // hls.js 1.x creates one cue per SCTE35 attribute via createCueWithDataFields,
    // setting cue.value = { key: 'SCTE35-OUT'|'SCTE35-IN'|'SCTE35-CMD', data }.
    const value = raw.value;
    const keyed = value && typeof value === 'object' && 'key' in value ? value : undefined;
    if (keyed?.key === 'SCTE35-OUT' || keyed?.key === 'SCTE35-IN' || keyed?.key === 'SCTE35-CMD') {
      const src = asSpliceSource(keyed.data);
      this.applyDateRange(keyed.key, src ? decodeSplice(src) : null, cue, id);
      return;
    }

    // ── Legacy direct-property path (older hls.js builds) ───────────────────
    const legacy: [string, unknown][] = [
      ['SCTE35-OUT', raw.scte35Out ?? raw.attr?.['SCTE35-OUT']],
      ['SCTE35-IN', raw.scte35In ?? raw.attr?.['SCTE35-IN']],
      ['SCTE35-CMD', raw.scte35Cmd ?? raw.attr?.['SCTE35-CMD']],
    ];
    for (const [key, v] of legacy) {
      if (v == null) continue;
      const src = asSpliceSource(v);
      this.applyDateRange(key, src ? decodeSplice(src) : null, cue, id);
      return;
    }

    // ── Raw-value path (dash.js, shaka-player, any engine that sets cue.value ─
    // ── directly to the SCTE-35 payload without a wrapper key) ──────────────
    const src = asSpliceSource(value);
    if (src) {
      const cmd = decodeSplice(src);
      if (cmd)
        this.applyCommand(cmd, cue, id, cueDuration(cue) ?? (cmd.type === 'splice_insert' ? cmd.durationSecs : null));
    }
  }

  /**
   * An EXT-X-DATERANGE SCTE-35 attribute. `SCTE35-OUT` opens a break whatever command it carries
   * (streams put time_signals there too), unless it decodes to a splice_insert that isn't an OUT.
   */
  private applyDateRange(key: string, cmd: SpliceCommand | null, cue: TextTrackCue, id: string): void {
    const duration = cueDuration(cue) ?? (cmd?.type === 'splice_insert' ? cmd.durationSecs : null);
    if (key === 'SCTE35-CMD') {
      if (cmd) this.applyCommand(cmd, cue, id, duration);
      return;
    }
    if (cmd?.type === 'splice_insert' && cmd.cancelled) {
      this.cancel(cmd.eventId);
      return;
    }
    const eventId =
      cmd?.type === 'splice_insert'
        ? cmd.eventId
        : cmd?.type === 'time_signal'
          ? cmd.segmentations?.[0]?.eventId
          : undefined;
    if (key === 'SCTE35-OUT') {
      if (cmd?.type === 'splice_insert' && !cmd.outOfNetwork) return;
      this.startBreak({ id, eventId, durationSec: duration, startTimeSec: cue.startTime });
      return;
    }
    this.endMatching(resolveEndBreakId(this.activeBreaks, id), eventId);
  }

  private applyCommand(cmd: SpliceCommand, cue: TextTrackCue, id: string, duration: number | null): void {
    if (cmd.type === 'splice_insert') {
      if (cmd.cancelled) this.cancel(cmd.eventId);
      else if (cmd.outOfNetwork)
        this.startBreak({ id, eventId: cmd.eventId, durationSec: duration, startTimeSec: cue.startTime });
      else this.endMatching(resolveEndBreakId(this.activeBreaks, id), cmd.eventId);
      return;
    }
    if (cmd.type !== 'time_signal') return;

    for (const seg of cmd.segmentations ?? []) {
      if (seg.cancelled) {
        this.cancel(seg.eventId);
        continue;
      }
      const segment = `${id}:${seg.eventId}`;
      if (AD_SEGMENT_START.has(seg.typeId) && this.adSegments.has(segment)) continue;
      const open = this.latestBreak();
      if (AD_SEGMENT_START.has(seg.typeId) && open && open.eventId !== seg.eventId) {
        this.adSegments.add(segment);
        if (!open.adEvents.has(seg.eventId)) this.startAd(open, seg.eventId);
      } else if (AD_SEGMENT_END.has(seg.typeId) && open?.ad && open.eventId !== seg.eventId) {
        // The end of an earlier ad, seen again, is not the end of this one.
        if (open.ad.eventId === seg.eventId || !open.adEvents.has(seg.eventId)) this.endAd(open);
      } else if (isAdSegmentationStart(seg.typeId)) {
        const breakId = cmd.segmentations!.length > 1 ? `${id}:${seg.eventId}` : id;
        this.startBreak({
          id: breakId,
          eventId: seg.eventId,
          typeId: seg.typeId,
          durationSec: seg.durationSecs ?? duration,
          startTimeSec: cue.startTime,
        });
      } else if (isAdSegmentationEnd(seg.typeId)) {
        this.endMatching(undefined, seg.eventId, seg.typeId);
      }
    }
  }

  private latestBreak(): SsaiBreak | undefined {
    let last: SsaiBreak | undefined;
    for (const b of this.activeBreaks.values()) last = b;
    return last;
  }

  private startBreak(b: Pick<SsaiBreak, 'id' | 'eventId' | 'typeId' | 'durationSec' | 'startTimeSec'>): void {
    const { id } = b;
    if (this.activeBreaks.has(id) || this.finishedBreaks.has(id)) return;
    if (b.eventId !== undefined && this.cancelledEvents.has(b.eventId)) return;
    for (const open of this.activeBreaks.values()) if (b.eventId !== undefined && open.eventId === b.eventId) return;

    const brk: SsaiBreak = { ...b, firedQuartiles: new Set(), adCount: 0, adEvents: new Set() };
    this.activeBreaks.set(id, brk);

    this.ctx.events.emit('ads:break:start', { id, kind: 'ssai', at: b.startTimeSec });
    this.sink({ type: 'impression', breakId: id, contentSrc: this.ctx.core.media?.src });
    // A splice_insert, or a time_signal that is itself one ad, is a break of one ad. A placement
    // opportunity announces its ads with their own segmentation descriptors.
    if (b.typeId === undefined || AD_SEGMENT_START.has(b.typeId)) this.startAd(brk, b.eventId);
    this.showOverlay(brk, this.ctx.core.media.currentTime);
  }

  private startAd(brk: SsaiBreak, eventId?: number): void {
    if (brk.ad) this.endAd(brk);
    brk.ad = { index: brk.adCount++, eventId };
    if (eventId !== undefined) brk.adEvents.add(eventId);
    const ref = { id: brk.id, kind: 'ssai' };
    this.ctx.events.emit('ads:ad:start', { break: ref, index: brk.ad.index });
    this.ctx.events.emit('ads:impression', { break: ref, index: brk.ad.index });
  }

  private endAd(brk: SsaiBreak): void {
    if (!brk.ad) return;
    this.ctx.events.emit('ads:ad:end', { break: { id: brk.id, kind: 'ssai' }, index: brk.ad.index });
    brk.ad = undefined;
  }

  /** Ends the break an IN cue closes: by event id, else by cue id, else by segmentation type. */
  private endMatching(id: string | undefined, eventId?: number, typeId?: number): void {
    for (const b of this.activeBreaks.values()) {
      if (eventId !== undefined && b.eventId === eventId) return this.returnFrom(b);
    }
    const byId = id !== undefined && this.activeBreaks.get(id);
    if (byId) return this.returnFrom(byId);
    if (typeId !== undefined) {
      for (const b of [...this.activeBreaks.values()].reverse()) {
        if (b.typeId === typeId - 1) return this.returnFrom(b);
      }
    }
  }

  /** An IN cue usually comes before the `timeupdate` that would report the last quartiles. */
  private returnFrom(brk: SsaiBreak): void {
    if (!this.seeking) this.reportQuartiles(brk, this.ctx.core.media.currentTime, COMPLETE_SLACK_S);
    this.endBreak(brk.id, 'complete');
  }

  private cancel(eventId: number | undefined): void {
    if (eventId === undefined) return;
    this.cancelledEvents.add(eventId);
    for (const b of this.activeBreaks.values()) if (b.eventId === eventId) this.endBreak(b.id, 'cancel');
  }

  private endBreak(id: string, reason: EndReason): void {
    const brk = this.activeBreaks.get(id);
    if (!brk) return;

    this.endAd(brk);
    this.activeBreaks.delete(id);
    this.finishedBreaks.add(id);
    const ref = { id, kind: 'ssai' };
    this.ctx.events.emit('ads:break:end', { id, kind: 'ssai', at: brk.startTimeSec });
    if (reason === 'complete') {
      this.ctx.events.emit('ads:allAdsCompleted', { break: ref });
      this.sink({ type: 'complete', breakId: id });
    } else {
      this.sink({ type: 'skip', breakId: id, metadata: { reason } });
    }
    const next = this.latestBreak();
    if (next) this.showOverlay(next, this.ctx.core.media.currentTime);
    else this.hideOverlay();
  }

  private checkProgress(currentTime: number): void {
    for (const brk of [...this.activeBreaks.values()]) {
      const elapsed = currentTime - brk.startTimeSec;
      if (brk.durationSec === null || brk.durationSec <= 0) continue;

      const ref = { id: brk.id, kind: 'ssai' };
      const clamped = Math.max(0, Math.min(elapsed, brk.durationSec));
      this.ctx.events.emit('ads:timeupdate', {
        break: ref,
        currentTime: clamped,
        remainingTime: brk.durationSec - clamped,
        duration: brk.durationSec,
      });
      this.showOverlay(brk, currentTime);

      this.reportQuartiles(brk, currentTime);
      if (elapsed >= brk.durationSec) this.endBreak(brk.id, 'complete');
    }
  }

  /** Reports the quartiles reached and not reported yet. 100 is reached `slack` seconds before the end. */
  private reportQuartiles(brk: SsaiBreak, currentTime: number, slack = 0): void {
    if (brk.durationSec === null || brk.durationSec <= 0) return;
    const elapsed = currentTime - brk.startTimeSec;
    const pct = elapsed >= brk.durationSec - slack ? 100 : (elapsed / brk.durationSec) * 100;
    for (const q of [25, 50, 75, 100] as const) {
      if (pct < q || brk.firedQuartiles.has(q)) continue;
      brk.firedQuartiles.add(q);
      this.ctx.events.emit('ads:quartile', { breakId: brk.id, quartile: q });
      this.sink({ type: 'quartile', breakId: brk.id, elapsedSec: elapsed, metadata: { quartile: q } });
    }
  }

  /**
   * A seek out of a break ends it unfinished; a seek within one marks the quartiles it jumped
   * over as passed, so they are not reported as watched.
   */
  private onSeeked(currentTime: number): void {
    for (const brk of [...this.activeBreaks.values()]) {
      const end = brk.durationSec !== null && brk.durationSec > 0 ? brk.startTimeSec + brk.durationSec : Infinity;
      if (currentTime < brk.startTimeSec - SEEK_SLACK_S || currentTime > end + SEEK_SLACK_S) {
        this.endBreak(brk.id, 'seek');
        continue;
      }
      if (end === Infinity) continue;
      const pct = ((currentTime - brk.startTimeSec) / (brk.durationSec as number)) * 100;
      for (const q of [25, 50, 75, 100]) if (pct >= q) brk.firedQuartiles.add(q);
    }
  }

  private showOverlay(brk: SsaiBreak, currentTime: number): void {
    const known = brk.durationSec !== null && brk.durationSec > 0;
    const duration = known ? (brk.durationSec as number) : 0;
    const remaining = known ? Math.max(0, duration - Math.max(0, currentTime - brk.startTimeSec)) : 0;
    try {
      const mgr = getOverlayManager(this.ctx.core);
      if (this.overlayShown) mgr.update(OVERLAY_ID, { duration, value: remaining });
      else
        mgr.activate({
          id: OVERLAY_ID,
          priority: 100,
          mode: 'countdown',
          canSeek: false,
          duration,
          value: remaining,
          label: this.label,
        });
      this.overlayShown = true;
    } catch {
      /* overlay is cosmetic */
    }
  }

  private hideOverlay(): void {
    if (!this.overlayShown) return;
    this.overlayShown = false;
    try {
      getOverlayManager(this.ctx.core).deactivate(OVERLAY_ID);
    } catch {
      /* ignore */
    }
  }
}
