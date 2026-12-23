import type { PluginContext } from '@openplayerjs/core';
import { getOverlayManager } from '@openplayerjs/core';

import type { AdLifecycleEvent, InterstitialProgress, InterstitialSignal, InterstitialSource } from './types';

const OVERLAY_ID = 'ads-interstitial';
const KIND = 'interstitial';
/** An asset that ends this close to its duration played to the end. */
const COMPLETE_SLACK_S = 0.5;
/** The content may resume this far before the interstitial's start. */
const RESUME_SLACK_S = 0.5;

type OpenAd = {
  index: number;
  progress: () => InterstitialProgress;
  impression: boolean;
  quartiles: Set<number>;
};

type OpenBreak = { id: string; startTime: number; ad?: OpenAd; played: boolean };

export type InterstitialBridgeDeps = {
  label: string;
  sink: (e: AdLifecycleEvent) => void;
};

/**
 * Reports HLS Interstitials that the engine's hls.js plays (`enableInterstitialPlayback: true`) as ad
 * breaks. hls.js owns the ad media: it plays each asset in the content `<video>`, enforces
 * `X-RESTRICT`, and falls back to the primary content when an asset fails. This bridge only maps its
 * signals to the `ads:*` lifecycle and shows the overlay (`canSeek: false`, countdown) meanwhile.
 *
 * Each interstitial is a break (`kind: 'interstitial'`, id = the date range `ID`); each asset is an ad.
 * The impression fires on the asset's first frame (its playhead moving), quartiles on content
 * `timeupdate` from the asset player's position.
 */
export class InterstitialBridge {
  private open?: OpenBreak;
  private overlayShown = false;
  /** Start of the interstitial that just ended, until the content is seen to have the `<video>` back. */
  private returningTo?: number;
  private readonly unsubs: (() => void)[] = [];

  constructor(
    private readonly ctx: PluginContext,
    source: InterstitialSource,
    private readonly deps: InterstitialBridgeDeps
  ) {
    const prev = source.onInterstitial;
    source.onInterstitial = (signal) => {
      prev?.(signal);
      this.handle(signal);
    };
    this.unsubs.push(() => {
      source.onInterstitial = prev;
    });

    const media = ctx.core.media;
    if (media) {
      const tick = () => this.tick();
      media.addEventListener('timeupdate', tick);
      media.addEventListener('playing', tick);
      const returned = () => (this.returningTo = undefined);
      for (const type of ['seeked', 'playing', 'ended']) media.addEventListener(type, returned);
      this.unsubs.push(() => {
        media.removeEventListener('timeupdate', tick);
        media.removeEventListener('playing', tick);
        for (const type of ['seeked', 'playing', 'ended']) media.removeEventListener(type, returned);
      });
    }
    this.unsubs.push(
      ctx.events.on('source:set', () => {
        this.endBreak('source');
        this.returningTo = undefined;
      })
    );
  }

  destroy(): void {
    for (const off of this.unsubs.splice(0)) off();
    this.open = undefined;
    this.hideOverlay();
  }

  /** True while an interstitial plays: the `<video>`'s clock may be the ad's, not the content's. */
  isPlaying(): boolean {
    return !!this.open;
  }

  /**
   * True while the `<video>`'s clock is not the content's. hls.js ends an interstitial before it attaches the
   * content again, which then plays from 0 until it is moved to where it was.
   */
  hasOwnClock(): boolean {
    if (this.open) return true;
    if (this.returningTo === undefined) return false;
    return (this.ctx.core.media?.currentTime ?? 0) < this.returningTo - RESUME_SLACK_S;
  }

  private handle(signal: InterstitialSignal): void {
    switch (signal.type) {
      case 'start':
        if (this.open?.id === signal.id) return;
        this.endBreak('skip');
        this.open = { id: signal.id, startTime: signal.startTime, played: false };
        this.ctx.events.emit('ads:break:start', { id: signal.id, kind: KIND, at: signal.startTime });
        this.showOverlay(0, signal.duration);
        return;
      case 'asset:start': {
        const brk = this.open;
        if (brk?.id !== signal.id) return;
        this.endAd(false);
        brk.ad = { index: signal.index, progress: signal.progress, impression: false, quartiles: new Set() };
        this.ctx.events.emit('ads:ad:start', { break: this.ref(), index: signal.index });
        return;
      }
      case 'asset:end': {
        if (this.open?.id !== signal.id || this.open.ad?.index !== signal.index) return;
        const { currentTime, duration } = signal.progress;
        this.endAd(duration > 0 && currentTime >= duration - COMPLETE_SLACK_S);
        return;
      }
      case 'asset:error':
        // An asset list can fail while the content still plays, before its break would open.
        this.ctx.events.emit('ads:error', { reason: 'interstitial', message: signal.message, owner: KIND });
        this.deps.sink({
          type: 'error',
          breakId: signal.id,
          metadata: { index: signal.index, message: signal.message },
        });
        if (this.open?.id !== signal.id) return;
        // hls.js does not always end a break that was waiting for the list.
        if (signal.index < 0) this.endBreak('error');
        else if (this.open.ad?.index === signal.index) this.endAd(false);
        return;
      case 'end':
        if (this.open?.id !== signal.id) return;
        if (signal.skipped) this.endBreak('skip');
        else this.endBreak(this.open.played ? 'complete' : 'error');
        return;
    }
  }

  private ref() {
    return { id: this.open?.id ?? '', kind: KIND };
  }

  private tick(): void {
    const ad = this.open?.ad;
    if (!this.open || !ad) return;
    const p = ad.progress();
    if (!ad.impression && p.currentTime > 0) {
      ad.impression = true;
      this.open.played = true;
      this.ctx.events.emit('ads:impression', { break: this.ref(), index: ad.index });
      this.deps.sink({ type: 'impression', breakId: this.open.id, metadata: { index: ad.index } });
    }
    if (p.duration > 0) {
      this.ctx.events.emit('ads:timeupdate', {
        break: this.ref(),
        currentTime: p.currentTime,
        remainingTime: Math.max(0, p.duration - p.currentTime),
        duration: p.duration,
      });
      const pct = (p.currentTime / p.duration) * 100;
      for (const q of [25, 50, 75] as const) if (pct >= q) this.quartile(ad, q);
    }
    this.showOverlay(p.breakTime, p.breakDuration);
  }

  private quartile(ad: OpenAd, q: 25 | 50 | 75 | 100): void {
    if (ad.quartiles.has(q) || !this.open) return;
    ad.quartiles.add(q);
    this.ctx.events.emit('ads:quartile', { breakId: this.open.id, quartile: q });
    this.deps.sink({ type: 'quartile', breakId: this.open.id, metadata: { quartile: q, index: ad.index } });
  }

  private endAd(completed: boolean): void {
    const ad = this.open?.ad;
    if (!this.open || !ad) return;
    if (completed && ad.impression) {
      for (const q of [25, 50, 75, 100] as const) this.quartile(ad, q);
    }
    this.open.ad = undefined;
    this.ctx.events.emit('ads:ad:end', { break: this.ref(), index: ad.index });
  }

  private endBreak(reason: 'complete' | 'skip' | 'source' | 'error'): void {
    const brk = this.open;
    if (!brk) return;
    this.endAd(false);
    this.open = undefined;
    this.returningTo = brk.startTime;
    const ref = { id: brk.id, kind: KIND };
    this.ctx.events.emit('ads:break:end', { id: brk.id, kind: KIND, at: brk.startTime });
    if (reason === 'complete') {
      this.ctx.events.emit('ads:allAdsCompleted', { break: ref });
      this.deps.sink({ type: 'complete', breakId: brk.id });
    } else {
      this.deps.sink({ type: 'skip', breakId: brk.id, metadata: { reason } });
    }
    this.hideOverlay();
  }

  private showOverlay(elapsed: number, duration: number): void {
    const value = duration > 0 ? Math.max(0, duration - elapsed) : 0;
    try {
      const mgr = getOverlayManager(this.ctx.core);
      if (this.overlayShown) mgr.update(OVERLAY_ID, { duration, value });
      else
        mgr.activate({
          id: OVERLAY_ID,
          priority: 100,
          mode: 'countdown',
          canSeek: false,
          duration,
          value,
          label: this.deps.label,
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
