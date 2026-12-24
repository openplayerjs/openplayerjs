import type { SsaiAvail, SsaiAvailList, SsaiTrackingConfig, SsaiTrackingEvent, SsaiTrackingEventName } from '../types';

/** A seek this close before an ad or avail's start still counts as inside it. */
const SEEK_SLACK_S = 0.5;

/**
 * The playhead has already moved when playback is first seen (Chromium's first `timeupdate` comes up to
 * 0.25 s in), so points this close before it, such as those of a pre-roll at 0, were still crossed.
 */
const START_SLACK_S = 0.5;

/** Where each event sits in its ad (or avail), as a fraction of the duration. */
const EVENT_OFFSET: Partial<Record<string, number>> & Record<SsaiTrackingEventName, number> = {
  impression: 0,
  start: 0,
  firstQuartile: 0.25,
  midpoint: 0.5,
  thirdQuartile: 0.75,
  complete: 1,
  breakStart: 0,
  breakEnd: 1,
};

type Span = { start: number; end: number };

type BeaconPoint = {
  /** Stable across refreshes, so a re-fetched avail does not fire twice. */
  key: string;
  time: number;
  urls: string[];
  avail: Span;
  /** The ad the point belongs to; break-level points have none. */
  ad?: Span;
};

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function sendBeacon(url: string): void {
  if (typeof fetch !== 'function') return;
  fetch(url, { mode: 'no-cors', keepalive: true, credentials: 'include', cache: 'no-store' }).catch(() => undefined);
}

function pointsFor(
  events: SsaiTrackingEvent[] | undefined,
  span: Span,
  prefix: string,
  avail: Span,
  ad?: Span
): BeaconPoint[] {
  if (!Array.isArray(events)) return [];
  const out: BeaconPoint[] = [];
  events.forEach((ev, i) => {
    if (!ev || !Array.isArray(ev.beaconUrls)) return;
    const offset: number | undefined = EVENT_OFFSET[ev.event as string];
    const time = finite(ev.startTime)
      ? ev.startTime
      : offset !== undefined
        ? span.start + offset * (span.end - span.start)
        : NaN;
    if (!finite(time)) return;
    const urls = ev.beaconUrls.filter((u): u is string => typeof u === 'string' && u !== '');
    out.push({ key: `${prefix}/${ev.event}/${i}`, time, urls, avail, ad });
  });
  return out;
}

/** Flattens network JSON into beacon points, dropping malformed avails and ads. */
function toPoints(list: SsaiAvailList | null | undefined): BeaconPoint[] {
  const avails: SsaiAvail[] = Array.isArray(list?.avails) ? list.avails : [];
  const points: BeaconPoint[] = [];
  avails.forEach((avail, ai) => {
    if (!avail || !finite(avail.startTime) || !finite(avail.duration)) return;
    const availId = avail.id ?? String(ai);
    const span = { start: avail.startTime, end: avail.startTime + avail.duration };
    points.push(...pointsFor(avail.trackingEvents, span, `${availId}/`, span));
    const seen = new Map<string, number>();
    (Array.isArray(avail.ads) ? avail.ads : []).forEach((ad, i) => {
      if (!ad || !finite(ad.startTime) || !finite(ad.duration)) return;
      const adSpan = { start: ad.startTime, end: ad.startTime + ad.duration };
      // One ad can run several times in an avail; each showing has its own beacons.
      const adId = String(ad.id ?? i);
      const nth = seen.get(adId) ?? 0;
      seen.set(adId, nth + 1);
      const key = nth ? `${availId}/${adId}#${nth + 1}` : `${availId}/${adId}`;
      points.push(...pointsFor(ad.trackingEvents, adSpan, key, span, adSpan));
    });
  });
  return points.sort((a, b) => a.time - b.time);
}

/**
 * Fires SSAI client-side tracking beacons on the content timeline.
 *
 * A point fires once, when continuous playback crosses its time. Everything a seek jumps over is
 * marked passed (never fired later); leaving an ad or avail by a seek marks the rest of it passed,
 * so an ad left early is not complete and an avail already seen does not report again.
 */
export class SsaiBeaconTracker {
  private points: BeaconPoint[] = [];
  /** Keys of points fired or passed. Survives refreshes; cleared per source. */
  private done = new Set<string>();
  /** Where continuous playback began (source load or last seek). */
  private playedFrom: number | undefined;
  private lastTime: number | undefined;
  private seeking = false;
  /** Playback has been seen: before that, seeks only choose where it begins, and no point is crossed. */
  private started = false;
  private generation = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly config: SsaiTrackingConfig) {}

  /** Starts tracking a source: forgets the previous one and loads its metadata. */
  load(src: string): void {
    this.reset();
    if (!src) return;
    const gen = this.generation;
    void this.refresh(src, gen);
    const every = this.config.refreshInterval;
    if (finite(every) && every > 0) {
      this.timer = setInterval(() => void this.refresh(src, gen), every * 1000);
    }
  }

  onPlaying(t: number): void {
    if (this.seeking) return;
    this.started = true;
    this.playedFrom ??= t - START_SLACK_S;
  }

  onTimeUpdate(t: number): void {
    if (this.seeking) return;
    this.onPlaying(t);
    if (this.lastTime !== undefined && t < this.lastTime) {
      // Went backwards without a seek (loop, live window reset): restart the crossing window.
      this.playedFrom = t;
    }
    this.lastTime = t;
    for (const p of this.points) {
      if (p.time > t) break;
      if (p.time < this.playedFrom! || this.done.has(p.key)) continue;
      this.done.add(p.key);
      for (const url of p.urls) sendBeacon(url);
    }
  }

  onSeeking(): void {
    this.seeking = true;
  }

  onSeeked(target: number): void {
    this.seeking = false;
    const from = this.lastTime;
    // Before anything played, this is an engine or `startTime` choosing where playback begins.
    this.playedFrom = this.started ? target : target - START_SLACK_S;
    this.lastTime = target;
    if (!this.started || from === undefined) return;
    const left = (s: Span | undefined) =>
      s !== undefined && from >= s.start && from < s.end && (target < s.start - SEEK_SLACK_S || target >= s.end);
    for (const p of this.points) {
      if (this.done.has(p.key)) continue;
      const jumpedOver = target > from && p.time > from && p.time < target;
      if (jumpedOver || left(p.avail) || left(p.ad)) this.done.add(p.key);
    }
  }

  destroy(): void {
    this.reset();
  }

  private reset(): void {
    this.generation++;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.points = [];
    this.done.clear();
    this.playedFrom = undefined;
    this.lastTime = undefined;
    this.seeking = false;
    this.started = false;
  }

  private async refresh(src: string, gen: number): Promise<void> {
    let list: SsaiAvailList | null;
    try {
      list = await this.fetchList(src);
    } catch {
      return;
    }
    if (gen !== this.generation || !list) return;
    this.points = toPoints(list);
    if (this.started && this.lastTime !== undefined) this.onTimeUpdate(this.lastTime);
  }

  private async fetchList(src: string): Promise<SsaiAvailList | null> {
    if (this.config.fetch) return this.config.fetch({ src });
    const { url } = this.config;
    const resolved = typeof url === 'function' ? url({ src }) : url;
    if (!resolved || typeof fetch !== 'function') return null;
    const res = await fetch(resolved);
    if (!res.ok) return null;
    return (await res.json()) as SsaiAvailList;
  }
}
