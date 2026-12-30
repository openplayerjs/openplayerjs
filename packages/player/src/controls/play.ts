import { EVENT_OPTIONS, getPlaybackHold, type OverlayState } from '@openplayerjs/core';
import { getSharedAnnouncer, setA11yLabel } from '../a11y';
import { resolveUIConfig } from '../configuration';
import type { Control } from '../control';
import { getActiveMedia, isActivePlaying, togglePlayback } from '../playback';
import { BaseControl } from './base';

/** How close to the end, in seconds, still counts as the end. */
const END_TOLERANCE_S = 0.1;

export class PlayControl extends BaseControl {
  id = 'play';
  placement: Control['placement'] = { v: 'bottom', h: 'left' };

  protected build(): HTMLElement {
    const core = this.core;
    const labels = resolveUIConfig(core).labels as Record<string, string>;
    const playLabel = labels.play;
    const pauseLabel = labels.pause;
    const restartLabel = labels.restart;

    const { announce, destroy } = getSharedAnnouncer(this.resolvePlayerRoot());
    this.dispose.add(destroy);
    const fmt = (key: string, value?: string) => {
      const t = labels[key] ?? key;
      return value != null ? t.replace('%s', value) : t;
    };

    let isEnded = false;

    const btn = document.createElement('button');
    btn.tabIndex = 0;
    btn.type = 'button';
    btn.className = 'op-controls__playpause';
    btn.title = playLabel;
    setA11yLabel(btn, playLabel);

    this.listen(
      btn,
      'click',
      async (e: Event) => {
        const me = e as MouseEvent;
        me.preventDefault();
        me.stopPropagation();
        if (isEnded) {
          const media = getActiveMedia(core);
          media.currentTime = 0;
        }
        await togglePlayback(core);
      },
      EVENT_OPTIONS
    );

    const setPlaying = (playing: boolean) => {
      btn.classList.toggle('op-controls__playpause--pause', playing);
      btn.classList.toggle('op-controls__playpause--replay', isEnded && !playing);
      const newLabel = isEnded && !playing ? restartLabel : playing ? pauseLabel : playLabel;
      btn.title = newLabel;
      setA11yLabel(btn, newLabel);
    };

    // Back in the content, the button plays from there instead of restarting. Compares positions because an engine
    // can report the end (HLS after a post-roll) while its media does not say `ended`.
    this.onPlayer('seeking', () => {
      const { currentTime, duration } = core.surface;
      if (!isEnded || !(currentTime < duration - END_TOLERANCE_S)) return;
      isEnded = false;
      setPlaying(false);
    });
    this.onPlayer('source:set', () => {
      isEnded = false;
      setPlaying(false);
    });
    this.onPlayer('play', () => {
      isEnded = false;
      setPlaying(true);
    });
    this.onPlayer('playing', () => {
      isEnded = false;
      setPlaying(true);
      if (!core.media.seeking) announce(labels['pause'] ? fmt('play') : 'Playing');
    });
    this.onPlayer('pause', () => {
      // The content only waits for an ad to load.
      if (getPlaybackHold(core)) return;
      // An ad that starts paused is played, not replayed.
      if (getActiveMedia(core) !== core.surface) isEnded = false;
      setPlaying(false);
      announce(labels['pause'] ?? 'Paused');
    });
    this.onPlayer('ended', () => {
      isEnded = true;
      setPlaying(false);
    });
    // While something loads, media may send no event for a play or a pause, or only much later.
    const showAsked = () => queueMicrotask(() => setPlaying(isActivePlaying(core)));
    this.onPlayer('cmd:play', showAsked);
    this.onPlayer('cmd:pause', showAsked);
    // Neither fires a `pause`: loading a source over one that was playing, and running out of sources.
    this.onPlayer('loadstart', () => queueMicrotask(() => setPlaying(isActivePlaying(core))));
    this.onPlayer('error', () => {
      if (core.state.current === 'error') setPlaying(isActivePlaying(core));
    });

    // The content had ended before a post-roll: only its state says so again, there is no second `ended`.
    this.dispose.add(
      this.overlayMgr.bus.on('overlay:changed', (ov: OverlayState | null) => {
        if (ov || core.state.current !== 'ended') return;
        isEnded = true;
        setPlaying(false);
      })
    );

    // Added, or the UI created, during playback.
    if (isActivePlaying(core)) setPlaying(true);

    return btn;
  }
}

export default function createPlayControl(placement?: Control['placement']): Control {
  const ctrl = new PlayControl();
  if (placement) ctrl.placement = placement;
  return ctrl;
}
