import type { PluginContext } from '@openplayerjs/core';

import type { ScteOutCue, ScteSource } from './types';

type ResolveUrl = (cue: ScteOutCue) => string | null | undefined | Promise<string | null | undefined>;

export type ScteBridgeDeps = {
  /** True while an ad break is playing or starting. */
  isBusy(): boolean;
  /** True while a pre-roll, or the schedule that may have one, is still to come before the content. */
  awaitsPreroll(): boolean;
  /** `autoPlayOnReady`: breaks at the start do not wait for a play. */
  autoPlay: boolean;
  /** Plays the VAST tag as the break `cue.id`; resolves true when an ad played. */
  play(url: string, cue: ScteOutCue): Promise<boolean>;
  /** The cue's URL could not be resolved, or playing it threw. */
  onError(error: unknown, cue: ScteOutCue): void;
  /** Seconds of slack around a cue's start time. */
  tolerance: number;
};

/** How long after its start a cue with no planned duration may still play. */
const LATE_START_S = 1;

/**
 * Hybrid delivery: turns SCTE-35 splice-out cues from the engine into client-side ad breaks.
 *
 * Engines announce cues as soon as the playlist lists them, ahead of the playhead (on VOD, all of
 * them at load). Each cue with a `startTime` waits until the content reaches it; one the playhead
 * is already past is dropped. None starts before playback of the source was requested: the playhead is
 * at a cue at 0 from the start. Cues that come due while an ad plays wait for it to finish. After the
 * ad, the content moves past the break (`plannedDuration`) so viewers don't also see the
 * broadcaster's own break.
 */
export class ScteBridge {
  private readonly seen = new Set<string>();
  private pending: ScteOutCue[] = [];
  private playing = false;
  /** The last of play and pause was a play. Until the content has played, a pause takes the play back. */
  private playRequested = false;
  private contentPlayed = false;
  /** Bumped by a new source and `destroy()`: a cue being resolved for an earlier one is dropped. */
  private generation = 0;
  private readonly unsubs: (() => void)[] = [];

  constructor(
    private readonly ctx: PluginContext,
    source: ScteSource,
    private readonly resolveUrl: ResolveUrl,
    private readonly deps: ScteBridgeDeps
  ) {
    const prev = source.onCue;
    source.onCue = (cue) => {
      prev?.(cue);
      this.add(cue);
    };
    this.unsubs.push(() => {
      source.onCue = prev;
    });

    const media = ctx.core.media;
    const onPause = () => {
      this.playRequested = false;
    };
    if (media) {
      const check = () => this.check();
      const checked = ['timeupdate', 'seeked', 'play'];
      const onPlaying = () => {
        this.contentPlayed = true;
      };
      // The event comes late: media that plays by now was played after this pause.
      const onNativePause = () => {
        if (media.paused) onPause();
      };
      for (const type of checked) media.addEventListener(type, check);
      media.addEventListener('playing', onPlaying);
      media.addEventListener('pause', onNativePause);
      this.unsubs.push(() => {
        for (const type of checked) media.removeEventListener(type, check);
        media.removeEventListener('playing', onPlaying);
        media.removeEventListener('pause', onNativePause);
      });
    }
    this.unsubs.push(
      ctx.events.on('cmd:play', () => {
        this.playRequested = true;
        this.check();
      }),
      ctx.events.on('cmd:pause', onPause),
      ctx.events.on('source:set', () => {
        this.generation++;
        this.playing = false;
        this.playRequested = false;
        this.contentPlayed = false;
        this.seen.clear();
        this.pending = [];
      })
    );
  }

  destroy(): void {
    this.generation++;
    for (const off of this.unsubs.splice(0)) off();
    this.pending = [];
  }

  private add(cue: ScteOutCue): void {
    if (this.seen.has(cue.id)) return;
    this.seen.add(cue.id);
    this.pending.push(cue);
    this.pending.sort((a, b) => (a.startTime ?? -Infinity) - (b.startTime ?? -Infinity));
    this.check();
  }

  private check(): void {
    if (this.playing || this.deps.isBusy()) return;
    const now = this.ctx.core.media?.currentTime;
    const { tolerance } = this.deps;

    while (this.pending.length) {
      const cue = this.pending[0];
      const start = cue.startTime;
      if (start === undefined || now === undefined || !Number.isFinite(now)) break;
      const lastStart = start + Math.max(cue.plannedDuration ?? LATE_START_S, tolerance);
      if (now > lastStart) {
        this.pending.shift(); // the playhead is past the whole break
        continue;
      }
      if (now < start - tolerance || !this.mayStart()) return;
      break;
    }
    const cue = this.pending.shift();
    if (cue) void this.trigger(cue);
  }

  private mayStart(): boolean {
    if (this.deps.awaitsPreroll()) return false;
    const { media } = this.ctx.core;
    return this.playRequested || this.contentPlayed || !media.paused || this.deps.autoPlay;
  }

  private async trigger(cue: ScteOutCue): Promise<void> {
    const { generation } = this;
    this.playing = true;
    try {
      const url = await this.resolveUrl(cue);
      if (!url || generation !== this.generation) return;
      const played = await this.deps.play(url, cue);
      if (played && generation === this.generation) this.skipBreak(cue);
    } catch (error) {
      if (generation !== this.generation) return;
      this.deps.onError(error, cue);
    } finally {
      if (generation === this.generation) {
        this.playing = false;
        this.check();
      }
    }
  }

  /** Moves the content to the end of the break the ad replaced, as far as it is seekable. */
  private skipBreak(cue: ScteOutCue): void {
    const media = this.ctx.core.media;
    if (!media || cue.startTime === undefined || !cue.plannedDuration) return;
    let target = cue.startTime + cue.plannedDuration;
    const ranges = media.seekable;
    if (ranges?.length) target = Math.min(target, ranges.end(ranges.length - 1));
    if (target > media.currentTime + this.deps.tolerance) media.currentTime = target;
  }
}
