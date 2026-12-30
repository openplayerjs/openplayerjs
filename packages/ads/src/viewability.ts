import type { VastParsed } from './types';

/**
 * Reports `<ViewableImpression>` (VAST 4.3 §3.5) by the MRC's measure: half of the ad on screen for `duration`
 * milliseconds in a row, playing if it is a video. An ad that ends before that was not viewable. Returns the end.
 */
export function watchViewability(
  el: HTMLElement | null,
  ad: VastParsed,
  tracker: VastParsed,
  duration: number
): () => void {
  const nothing = () => undefined;
  if (!ad?.viewableImpression?.length || !tracker) return nothing;
  if (!el || typeof IntersectionObserver === 'undefined') {
    tracker.trackUndeterminedImpression?.({}, true);
    return nothing;
  }

  let onScreen = false;
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    const inView = onScreen && !document.hidden && !(el instanceof HTMLMediaElement && el.paused);
    if (!inView) {
      clearTimeout(timer);
      timer = undefined;
    } else timer ??= setTimeout(() => settle(true), duration);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      onScreen = entries[entries.length - 1].intersectionRatio >= 0.5;
      update();
    },
    { threshold: 0.5 }
  );
  const settle = (viewable: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    for (const event of ['play', 'pause']) el.removeEventListener(event, update);
    if (viewable) tracker.trackViewableImpression?.({}, true);
    else tracker.trackNotViewableImpression?.({}, true);
  };
  observer.observe(el);
  document.addEventListener('visibilitychange', update);
  for (const event of ['play', 'pause']) el.addEventListener(event, update);
  return () => settle(false);
}
