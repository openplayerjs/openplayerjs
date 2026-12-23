import type { Core, MediaSurface } from '@openplayerjs/core';
import { getOverlayManager } from '@openplayerjs/core';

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
  return !media.paused && !media.ended;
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
