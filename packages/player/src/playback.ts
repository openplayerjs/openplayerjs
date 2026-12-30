import type { Core, MediaSurface } from '@openplayerjs/core';
import { getOverlayManager, getPlaybackHold } from '@openplayerjs/core';

export function getActiveMedia(core: Core): MediaSurface {
  try {
    const hasOverlayMgr = typeof getOverlayManager === 'function';
    if (!hasOverlayMgr) return core.surface;

    const active = getOverlayManager(core)?.active;
    const v = active?.fullscreenVideoEl as MediaSurface | undefined;
    return v && typeof v.play === 'function' ? v : core.surface;
  } catch {
    return core.surface;
  }
}

/** Whether what is on screen is playing: the overlay's word when it gives one, else its media. */
export function isActivePlaying(core: Core): boolean {
  const playing = getOverlayManager(core).active?.playing;
  if (playing !== undefined) return playing;
  const media = getActiveMedia(core);
  // Content that waits for an ad to load is paused, whatever was asked for.
  const held = media === core.surface ? getPlaybackHold(core) : undefined;
  if (held !== undefined) return held;
  // Browsers can leave a source that failed as not paused. What HLS had buffered still plays, though.
  const { error, readyState } = core.media;
  if (media === core.surface && core.state.current === 'error' && (error || readyState < 3)) return false;
  return !media.paused && !media.ended;
}

/**
 * Whether a client-side ad or an HLS interstitial is on. Its speed is not the viewer's to change, and core would
 * apply a rate set during a client-side one to the content.
 */
export function isAdActive(core: Core): boolean {
  const id = getOverlayManager(core).active?.id;
  return id === 'ads' || id === 'ads-interstitial';
}

export async function togglePlayback(core: Core): Promise<void> {
  if (isActivePlaying(core)) {
    core.pause();
    return;
  }

  try {
    await core.play();
  } catch {
    // Core already reports a source that cannot be played as `error`.
  }
}
