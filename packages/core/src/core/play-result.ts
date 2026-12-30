import type { Core } from './index';

/** What became of the last `play()` an engine sent to its surface. Internal: `Core.play()` answers with it. */
const results = new WeakMap<Core, Promise<void>>();

/**
 * Only a refusal by the browser is passed on. Native media also rejects when a pause or a new source gets in the
 * way, which is no failure, and when the source cannot be played, which `error` and the fallback deal with.
 */
export function setPlayResult(core: Core, playing: void | Promise<void>): void {
  const result = Promise.resolve(playing).catch((e: unknown) => {
    if ((e as Error | null)?.name === 'NotAllowedError') throw e;
  });
  // Nobody may be waiting for it, as with playback that core or a plugin asked for.
  result.catch(() => undefined);
  results.set(core, result);
}

export function setPlayFailure(core: Core, error: unknown): void {
  const result = Promise.reject<void>(error);
  result.catch(() => undefined);
  results.set(core, result);
}

export function takePlayResult(core: Core): Promise<void> | undefined {
  const result = results.get(core);
  results.delete(core);
  return result;
}
