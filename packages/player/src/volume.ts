import type { Core } from '@openplayerjs/core';
import { getActiveMedia } from './playback';

/** Shared by the volume control and the keyboard, so either one can undo the other's mute. */
const lastVolumes = new WeakMap<Core, number>();

/** Keeps `volume` as the one to go back to on unmute; silence is not one. */
export function rememberVolume(core: Core, volume: number): void {
  if (volume > 0) lastVolumes.set(core, volume);
}

/** Sets the volume, muting at 0, on the content and on the ad over it, if any. */
export function applyVolume(core: Core, volume: number): void {
  const muted = !(volume > 0);
  core.volume = volume;
  core.muted = muted;

  const el = getActiveMedia(core);
  if (!el || el === core.surface) return;
  try {
    el.volume = volume;
    el.muted = muted;
  } catch {
    // ignore
  }
}

/** Mutes, or unmutes at the last audible volume. Returns the resulting volume. */
export function toggleMute(core: Core): number {
  let volume = 0;
  // The volume may have been set while muted, or by the page; muting from here leaves it at 0.
  if (core.muted) volume = core.volume || (lastVolumes.get(core) ?? 1);
  else rememberVolume(core, core.volume);
  applyVolume(core, volume);
  return volume;
}
