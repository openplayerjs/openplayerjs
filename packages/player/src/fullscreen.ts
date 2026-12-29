type VendorDocument = Document & {
  webkitFullscreenElement?: Element;
  mozFullScreenElement?: Element;
  msFullscreenElement?: Element;
  mozCancelFullScreen?: () => void;
  webkitCancelFullScreen?: () => void;
  msExitFullscreen?: () => void;
};

type VendorElement = HTMLElement & {
  mozRequestFullScreen?: () => void | Promise<void>;
  webkitRequestFullScreen?: () => void | Promise<void>;
  msRequestFullscreen?: () => void | Promise<void>;
  webkitEnterFullscreen?: () => void;
};

/** The browser may refuse (no user gesture, no media loaded yet); there is nothing else to do then. */
function attempt(action: () => void | Promise<void>): void {
  try {
    void Promise.resolve(action()).catch(() => undefined);
  } catch {
    // ignore
  }
}

/** What is in fullscreen, unless it is the page itself: a player in it keeps its size and can still go fullscreen. */
export function getFullscreenElement(): Element | null {
  const d = document as VendorDocument;
  const el =
    document.fullscreenElement || d.webkitFullscreenElement || d.mozFullScreenElement || d.msFullscreenElement || null;
  return el === document.documentElement ? null : el;
}

/** Whether `requestFullscreen(el, video)` has anything to call. */
export function canFullscreen(el: HTMLElement, video?: HTMLElement | null): boolean {
  const ve = el as VendorElement;
  return !!(
    ve.requestFullscreen ||
    ve.mozRequestFullScreen ||
    ve.webkitRequestFullScreen ||
    ve.msRequestFullscreen ||
    (video as VendorElement | null | undefined)?.webkitEnterFullscreen
  );
}

/** Puts `el` in fullscreen or, where only videos can be (iPhone), `video`. */
export function requestFullscreen(el: HTMLElement, video?: HTMLElement | null): void {
  attempt(() => {
    const ve = el as VendorElement;
    if (ve.requestFullscreen) return ve.requestFullscreen();
    if (ve.mozRequestFullScreen) return ve.mozRequestFullScreen();
    if (ve.webkitRequestFullScreen) return ve.webkitRequestFullScreen();
    if (ve.msRequestFullscreen) return ve.msRequestFullscreen();
    if (ve.webkitEnterFullscreen) return ve.webkitEnterFullscreen();
    return (video as VendorElement | null | undefined)?.webkitEnterFullscreen?.();
  });
}

export function exitFullscreen(): void {
  attempt(() => {
    const d = document as VendorDocument;
    if (document.exitFullscreen) return document.exitFullscreen();
    if (d.mozCancelFullScreen) return d.mozCancelFullScreen();
    if (d.webkitCancelFullScreen) return d.webkitCancelFullScreen();
    return d.msExitFullscreen?.();
  });
}
