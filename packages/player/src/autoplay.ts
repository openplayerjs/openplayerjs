/** 0.1 s of silence as WAV. WebKit never settles play() on 1 ms. */
const SILENT_AUDIO = `data:audio/wav;base64,UklGRkYDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSIDAACA${'gICA'.repeat(267)}`;

/**
 * Whether the browser lets media start with sound now. Unlike `core.determineAutoplaySupport()`, it leaves the
 * player's own media alone, which may be playing muted already or be held by an ad.
 */
export async function canAutoplayWithSound(): Promise<boolean> {
  const probe = document.createElement('video');
  probe.setAttribute('playsinline', '');
  probe.src = SILENT_AUDIO;
  try {
    await probe.play();
    return true;
  } catch {
    return false;
  }
}
