import type { Core } from './index';

/** Whether the held media plays once its holder lets go; `undefined` while nothing is held. */
type HoldProbe = () => boolean | undefined;

const probes = new WeakMap<Core, HoldProbe>();

/**
 * For a plugin that keeps the media paused while it loads something to play first, such as a pre-roll. The media
 * says `paused` whatever the viewer asked for, so the plugin tells instead. Returns a function that removes the probe.
 */
export function setPlaybackHold(core: Core, probe: HoldProbe): () => void {
  probes.set(core, probe);
  return () => {
    if (probes.get(core) === probe) probes.delete(core);
  };
}

/** Whether media that a plugin holds plays once let go; `undefined` when none is held. */
export function getPlaybackHold(core: Core): boolean | undefined {
  return probes.get(core)?.();
}
