import { EVENT_OPTIONS } from '@openplayerjs/core';
import { NON_LINEAR_DEFAULT_DURATION_S, SEEK_NEAR_END_DELTA_S, SKIP_NEAR_END_THRESHOLD_S } from './constants';
import type { AdsPluginConfig, VastParsed } from './types';
import { computeSkipAtSeconds, extractSkipOffsetFromCreative, frameUrl, parseTimecodeToSeconds } from './vast-parser';

// ─── Standalone export (no class state needed) ────────────────────────────────

// Static blocklist, never varies per call — hoisted so setSafeHTMLFn (called once per
// rendered companion/non-linear ad resource) doesn't rebuild this Set every invocation.
const SAFE_HTML_BLOCKED_TAGS = new Set([
  'SCRIPT',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'LINK',
  'STYLE',
  'SVG',
  'MATH',
  'FORM',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'META',
  'BASE',
]);

export function setSafeHTMLFn(el: HTMLElement, html: string) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');

  const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_ELEMENT);
  const toRemove: Element[] = [];

  while (walker.nextNode()) {
    const node = walker.currentNode as Element;
    // SVG and MathML elements keep the case they were written in.
    if (SAFE_HTML_BLOCKED_TAGS.has(node.tagName.toUpperCase())) {
      toRemove.push(node);
      continue;
    }
    Array.from(node.attributes).forEach((attr) => {
      const name = attr.name.toLowerCase();
      const value = (attr.value || '').trim();
      if (name.startsWith('on')) {
        node.removeAttribute(attr.name);
      }
      if (name === 'href' || name === 'src' || name === 'xlink:href') {
        const v = value.toLowerCase();
        const isJs = v.startsWith('javascript:');
        const isVbscript = v.startsWith('vbscript:');
        const isData = v.startsWith('data:');
        const isHttp = v.startsWith('http://') || v.startsWith('https://') || v.startsWith('/') || v.startsWith('./');
        const isSafeDataImage = isData && /^data:image\/(png|gif|jpe?g|webp|svg\+xml);/i.test(value);
        if (isJs || isVbscript || (!isHttp && !isSafeDataImage)) node.removeAttribute(attr.name);
      }
      if (name === 'srcdoc' || name === 'formaction') node.removeAttribute(attr.name);
    });
  }
  toRemove.forEach((n) => n.remove());
  el.replaceChildren(tpl.content.cloneNode(true));
}

type SkipCallback = () => void;

export class AdDomManager {
  private skipWrap?: HTMLDivElement;
  private skipBtn?: HTMLButtonElement;
  skipOffsetRaw?: string;
  skipAtSeconds?: number;

  companionWrap?: HTMLDivElement;
  nonLinearWrap?: HTMLDivElement;

  private resolvedNonLinearContainer?: HTMLElement;
  private resolvedCompanionContainer?: HTMLElement;

  private sessionUnsubs: (() => void)[] = [];

  constructor(
    private overlay: HTMLDivElement,
    private cfg: Pick<
      AdsPluginConfig,
      | 'nonLinearContainer'
      | 'nonLinearSelector'
      | 'companionContainer'
      | 'companionSelector'
      | 'mountEl'
      | 'mountSelector'
      | 'labels'
    >,
    private getAdVideo: () => HTMLVideoElement | undefined,
    private getTracker: () => VastParsed,
    private onSkipCallback: SkipCallback
  ) {}

  // ─── Session lifecycle ──────────────────────────────────────────────────────

  addSessionUnsub(fn: () => void) {
    this.sessionUnsubs.push(fn);
  }

  clearSession() {
    for (const off of this.sessionUnsubs) off();
    this.sessionUnsubs = [];
    this.clearAdOverlays();
  }

  // ─── Container resolution ────────────────────────────────────────────────────

  resolveContainer(el?: HTMLElement, selector?: string): HTMLElement | undefined {
    if (el && el.nodeType === 1) return el;
    if (selector) {
      const found = document.querySelector(selector);
      if (found instanceof HTMLElement) return found;
    }
    return undefined;
  }

  getNonLinearContainer(): HTMLElement | undefined {
    if (this.resolvedNonLinearContainer) return this.resolvedNonLinearContainer;
    this.resolvedNonLinearContainer = this.resolveContainer(this.cfg.nonLinearContainer, this.cfg.nonLinearSelector);
    return this.resolvedNonLinearContainer;
  }

  getCompanionContainer(): HTMLElement | undefined {
    if (this.resolvedCompanionContainer) return this.resolvedCompanionContainer;
    this.resolvedCompanionContainer = this.resolveContainer(this.cfg.companionContainer, this.cfg.companionSelector);
    return this.resolvedCompanionContainer;
  }

  resolveMount(media: HTMLMediaElement): HTMLElement {
    if (this.cfg.mountEl) return this.cfg.mountEl as HTMLElement;
    if (this.cfg.mountSelector) {
      const el = document.querySelector(this.cfg.mountSelector) as HTMLElement | null;
      if (el) return el;
    }
    return media.closest('.op-player') || media.parentElement || document.body;
  }

  ensureOverlayMounted(media: HTMLMediaElement) {
    const mount = this.resolveMount(media);
    if (mount instanceof HTMLElement) {
      const cs = window.getComputedStyle(mount);
      if (!cs.position || cs.position === 'static') mount.style.position = 'relative';
    }
    this.overlay.style.position = 'absolute';
    this.overlay.style.inset = '0';
    this.overlay.style.width = '100%';
    this.overlay.style.height = '100%';
    this.overlay.style.zIndex = this.overlay.style.zIndex || '3';
    this.overlay.style.pointerEvents = 'auto';
    if (this.overlay.parentElement !== mount) mount.appendChild(this.overlay);
  }

  // ─── Safety ──────────────────────────────────────────────────────────────────

  setSafeHTML(el: HTMLElement, html: string) {
    return setSafeHTMLFn(el, html);
  }

  safeWindowOpen(rawUrl: string) {
    try {
      const url = new URL(rawUrl, window.location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      window.open(url.toString(), '_blank', 'noopener,noreferrer');
    } catch {
      /* ignore */
    }
  }

  // ─── Skip UI ─────────────────────────────────────────────────────────────────

  private ensureSkipDom() {
    if (this.skipWrap && this.skipBtn) return;
    const wrap = document.createElement('div');
    wrap.className = 'op-ads__skip';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'op-ads__skip-btn';
    btn.textContent = this.cfg.labels?.skip || 'Skip Ad';
    wrap.appendChild(btn);
    this.overlay.appendChild(wrap);

    const onClick = (e: PointerEvent) => {
      this.onSkipCallback();
      e.preventDefault();
      e.stopPropagation();
    };
    btn.addEventListener('click', onClick, EVENT_OPTIONS);
    this.skipWrap = wrap;
    this.skipBtn = btn;
    this.sessionUnsubs.push(() => btn.removeEventListener('click', onClick));
    this.sessionUnsubs.push(() => wrap.remove());
  }

  /** Set while the ad outlasts its media: the skip countdown runs on the ad's clock, not the playhead. */
  private skipClock?: number;
  private refreshSkipUi?: () => void;

  setSkipClock(seconds: number) {
    this.skipClock = seconds;
    this.refreshSkipUi?.();
  }

  hideSkipUi() {
    if (this.skipWrap) this.skipWrap.style.display = 'none';
    this.skipOffsetRaw = undefined;
    this.skipAtSeconds = undefined;
    this.skipClock = undefined;
    this.refreshSkipUi = undefined;
  }

  setupSkipUIForPodItem(
    item: { skipOffset?: string; creative: VastParsed; sequence?: number },
    log: (...a: unknown[]) => void
  ) {
    this.hideSkipUi();
    const v = this.getAdVideo();
    if (!v) return;

    const skipOffset = item.skipOffset ?? extractSkipOffsetFromCreative(item.creative);
    if (!skipOffset) {
      log('creative not skippable (no skipOffset/skipDelay)', { sequence: item.sequence });
      return;
    }
    log('creative skippable', skipOffset);
    this.skipOffsetRaw = skipOffset;
    this.ensureSkipDom();

    const update = () => {
      const dur = v.duration;
      const skipAt = computeSkipAtSeconds(skipOffset, dur);
      if (skipAt == null) return;
      this.skipAtSeconds = skipAt;
      const cur = this.skipClock ?? (v.currentTime || 0);
      const remaining = Math.max(0, skipAt - cur);
      if (this.skipWrap) this.skipWrap.style.display = 'block';
      if (this.skipBtn) {
        this.skipBtn.textContent =
          remaining <= SKIP_NEAR_END_THRESHOLD_S ? this.cfg.labels?.skip || 'Skip Ad' : Math.ceil(remaining).toString();
        this.skipBtn.style.pointerEvents = remaining <= SKIP_NEAR_END_THRESHOLD_S ? 'auto' : 'none';
      }
    };

    this.refreshSkipUi = update;
    v.addEventListener('timeupdate', update);
    v.addEventListener('loadedmetadata', update);
    update();
    this.sessionUnsubs.push(() => v.removeEventListener('timeupdate', update));
    this.sessionUnsubs.push(() => v.removeEventListener('loadedmetadata', update));
  }

  requestSkip(
    reason: 'button' | 'close' | 'api',
    adVideo: HTMLVideoElement | undefined,
    currentBreakMeta: { kind: string; id: string } | undefined,
    emitSkip: (meta: { break: { id: string; kind: string } | null; reason: string }) => void,
    log: (...a: unknown[]) => void
  ): boolean {
    if (this.skipOffsetRaw && this.skipAtSeconds != null && adVideo) {
      const cur = this.skipClock ?? (adVideo.currentTime || 0);
      if (cur + 0.01 < this.skipAtSeconds) {
        log('skip requested too early', { cur, skipAt: this.skipAtSeconds, reason });
        return false;
      }
    }

    try {
      this.getTracker()?.skip?.();
    } catch {
      /* ignore */
    }

    const brk = currentBreakMeta ? { kind: currentBreakMeta.kind, id: currentBreakMeta.id } : null;
    emitSkip({ break: brk, reason });

    const v = adVideo;
    if (v) {
      try {
        if (Number.isFinite(v.duration) && v.duration > 0)
          v.currentTime = Math.max(0, v.duration - SEEK_NEAR_END_DELTA_S);
        v.dispatchEvent(new Event('ended'));
      } catch {
        /* ignore */
      }
    }
    return true;
  }

  // ─── Overlay cleanup ──────────────────────────────────────────────────────────

  clearAdOverlays() {
    this.hideSkipUi();
    this.skipWrap?.remove();
    this.skipWrap = undefined;
    this.skipBtn = undefined;
    this.companionWrap?.remove();
    this.nonLinearWrap?.remove();
    this.companionWrap = undefined;
    this.nonLinearWrap = undefined;
  }

  // ─── Companions ───────────────────────────────────────────────────────────────

  mountCompanions(creative: VastParsed) {
    const container = this.getCompanionContainer();
    if (!container) return;

    const companions =
      (creative?.type === 'companion' ? creative?.variations : undefined) ||
      creative?.companionAds?.companions ||
      creative?.companions;
    if (!Array.isArray(companions) || companions.length === 0) return;

    const wrap = document.createElement('div');
    wrap.className = 'op-ads__companions';
    wrap.style.zIndex = '2';
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    wrap.style.maxWidth = '40%';
    wrap.style.pointerEvents = 'auto';

    const shown: VastParsed[] = [];
    for (const c of companions) {
      const el = this.renderCompanion(c);
      if (el) {
        wrap.appendChild(el);
        shown.push(c);
      }
    }

    if (!wrap.childElementCount) return;
    container.appendChild(wrap);
    this.companionWrap = wrap;
    this.sessionUnsubs.push(() => wrap.remove());
    // A companion's creativeView is its own tracker: the active tracker belongs to the linear creative.
    for (const c of shown) {
      const urls = c?.trackingEvents?.creativeView;
      if (Array.isArray(urls) && urls.length) this.getTracker()?.trackURLs?.(urls);
    }
  }

  renderCompanion(companion: VastParsed): HTMLElement | null {
    const click =
      companion?.companionClickThroughURLTemplate ||
      companion?.clickThroughURLTemplate ||
      companion?.companionClickThrough ||
      companion?.clickThrough;

    const wrap = document.createElement('div');
    wrap.className = 'op-ads__companion';
    wrap.style.position = 'relative';
    wrap.style.cursor = click ? 'pointer' : 'default';

    const staticRes =
      companion?.staticResource ||
      companion?.StaticResource ||
      companion?.staticResources?.[0] ||
      companion?.StaticResources?.[0];
    const iframeRes =
      companion?.iFrameResource ||
      companion?.IFrameResource ||
      companion?.iframeResources?.[0] ||
      companion?.iFrameResources?.[0] ||
      companion?.IFrameResources?.[0];
    const htmlRes =
      companion?.htmlResource ||
      companion?.HTMLResource ||
      companion?.htmlResources?.[0] ||
      companion?.HTMLResources?.[0];

    let node: HTMLElement | null = null;
    if (staticRes) {
      const img = document.createElement('img');
      img.src = String(staticRes?.url || staticRes?.uri || staticRes?.value || staticRes);
      img.style.maxWidth = '100%';
      img.style.height = 'auto';
      node = img;
    } else if (iframeRes) {
      const url = frameUrl(iframeRes?.url || iframeRes?.uri || iframeRes?.value || iframeRes);
      if (!url) return null;
      const ifr = document.createElement('iframe');
      ifr.src = url;
      ifr.style.border = '0';
      ifr.style.width = '100%';
      ifr.style.height = '100%';
      node = ifr;
    } else if (htmlRes) {
      const div = document.createElement('div');
      this.setSafeHTML(div, String(htmlRes?.value || htmlRes));
      node = div;
    }

    if (!node) return null;
    wrap.appendChild(node);

    if (click) {
      const onClick = (e: PointerEvent) => {
        const url = typeof click === 'string' ? click : click.url;
        this.safeWindowOpen(url);
        try {
          // The active tracker belongs to the linear creative, so companion URLs are fired explicitly.
          const urls = companion?.companionClickTrackingURLTemplates;
          if (Array.isArray(urls) && urls.length) this.getTracker()?.trackURLs?.(urls);
        } catch {
          /* ignore */
        }
        e.preventDefault();
        e.stopPropagation();
      };
      wrap.addEventListener('click', onClick);
      this.sessionUnsubs.push(() => wrap.removeEventListener('click', onClick));
    }
    return wrap;
  }

  // ─── Non-linear ───────────────────────────────────────────────────────────────

  nonLinearSuggestedDurationSeconds(nl: VastParsed): number {
    const raw =
      nl?.minSuggestedDuration ?? nl?.minSuggestedDurationSeconds ?? nl?.attributes?.minSuggestedDuration ?? undefined;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
    if (typeof raw === 'string') {
      const timecode = parseTimecodeToSeconds(raw);
      if (timecode !== null && timecode > 0) return timecode;
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return NON_LINEAR_DEFAULT_DURATION_S;
  }

  ensureNonLinearDom() {
    if (this.nonLinearWrap) return;
    const wrap = document.createElement('div');
    wrap.className = 'op-ads__nonlinear';
    wrap.style.position = 'absolute';
    wrap.style.left = '12px';
    wrap.style.right = '12px';
    wrap.style.bottom = '12px';
    wrap.style.zIndex = '2';
    wrap.style.display = 'flex';
    wrap.style.justifyContent = 'center';
    wrap.style.pointerEvents = 'auto';

    const parent = this.getNonLinearContainer() || this.getAdVideo()?.parentElement || this.overlay;
    parent.appendChild(wrap);
    this.nonLinearWrap = wrap;
    this.sessionUnsubs.push(() => wrap.remove());
  }

  /** `onClose`, when given, adds a close button that removes the ad and then calls it. */
  renderNonLinear(nl: VastParsed, onClose?: () => void): HTMLElement | null {
    const click =
      nl?.nonlinearClickThroughURLTemplate ||
      nl?.nonLinearClickThroughURLTemplate ||
      nl?.clickThroughURLTemplate ||
      nl?.nonLinearClickThrough ||
      nl?.clickThrough;

    const container = document.createElement('div');
    container.className = 'op-ads__nonlinear-item';
    container.style.position = 'relative';
    container.style.maxWidth = '100%';
    container.style.cursor = click ? 'pointer' : 'default';

    const pickFirst = (v: VastParsed) => (Array.isArray(v) ? v[0] : v);
    const staticRes = pickFirst(nl?.staticResource ?? nl?.StaticResource ?? nl?.staticResources ?? nl?.StaticResources);
    const iframeRes = pickFirst(
      nl?.iframeResource ?? nl?.iFrameResource ?? nl?.IFrameResource ?? nl?.iFrameResources ?? nl?.IFrameResources
    );
    const htmlRes = pickFirst(nl?.htmlResource ?? nl?.HTMLResource ?? nl?.htmlResources ?? nl?.HTMLResources);

    let node: HTMLElement | null = null;
    if (staticRes) {
      const img = document.createElement('img');
      img.src = String(staticRes?.url || staticRes?.uri || staticRes?.value || staticRes);
      img.style.maxWidth = '100%';
      img.style.height = 'auto';
      node = img;
    } else if (iframeRes) {
      const url = frameUrl(iframeRes?.url || iframeRes?.uri || iframeRes?.value || iframeRes);
      if (!url) return null;
      const ifr = document.createElement('iframe');
      ifr.src = url;
      ifr.style.border = '0';
      ifr.style.width = '100%';
      ifr.style.height = '100%';
      node = ifr;
    } else if (htmlRes) {
      const div = document.createElement('div');
      this.setSafeHTML(div, String(htmlRes?.value || htmlRes));
      node = div;
    }

    if (!node) return null;
    container.appendChild(node);

    if (onClose) {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'op-ads__nonlinear-close';
      close.setAttribute('aria-label', this.cfg.labels?.closeAd || 'Close ad');
      close.textContent = '\u00d7';
      const onCloseClick = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        container.remove();
        onClose();
      };
      close.addEventListener('click', onCloseClick);
      this.sessionUnsubs.push(() => close.removeEventListener('click', onCloseClick));
      container.appendChild(close);
    }

    if (click) {
      const onClick = (e: PointerEvent) => {
        if ((e.target as HTMLElement)?.tagName === 'BUTTON') return;
        const url = typeof click === 'string' ? click : click.url;
        this.safeWindowOpen(url);
        try {
          const urls = nl?.nonlinearClickTrackingURLTemplates;
          if (Array.isArray(urls) && urls.length) this.getTracker()?.trackURLs?.(urls);
        } catch {
          /* ignore */
        }
        e.preventDefault();
        e.stopPropagation();
      };
      container.addEventListener('click', onClick);
      this.sessionUnsubs.push(() => container.removeEventListener('click', onClick));
    }
    return container;
  }

  mountNonLinear(creative: VastParsed) {
    const raw =
      (creative?.type === 'nonlinear' ? creative?.variations : undefined) ??
      creative?.nonLinearAds?.nonLinears ??
      creative?.nonLinearAds?.nonLinear ??
      creative?.NonLinearAds?.NonLinear ??
      creative?.nonLinears ??
      creative?.NonLinears ??
      undefined;
    const nonLinears = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (nonLinears.length === 0) return;
    this.ensureNonLinearDom();
    for (const nl of nonLinears) {
      const el = this.renderNonLinear(nl);
      if (el) this.nonLinearWrap!.appendChild(el);
    }
  }

  // ─── SIMID layer ──────────────────────────────────────────────────────────────

  mountSimidIframe(url: string): HTMLIFrameElement {
    let wrap = this.overlay.querySelector('.op-ads__simid') as HTMLDivElement | null;
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'op-ads__simid';
      wrap.style.position = 'absolute';
      wrap.style.inset = '0';
      wrap.style.pointerEvents = 'auto';
      this.overlay.appendChild(wrap);
    } else {
      wrap.innerHTML = '';
    }

    const iframe = this.createSimidIframe(url);
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    wrap.appendChild(iframe);
    return iframe;
  }

  /**
   * A SIMID non-linear creative in the non-linear area, at its VAST size. `expand()` makes it cover
   * the player (false where it is mounted in a custom container, outside the player); `collapse()`
   * puts it back.
   */
  mountSimidNonLinear(url: string, nl: VastParsed) {
    this.ensureNonLinearDom();
    const wrap = this.nonLinearWrap!;
    const item = document.createElement('div');
    item.className = 'op-ads__nonlinear-item op-ads__simid-nonlinear';
    item.style.position = 'relative';
    item.style.maxWidth = '100%';
    const iframe = this.createSimidIframe(url);
    const width = Number(nl?.width) || 0;
    const height = Number(nl?.height) || 0;
    const collapsedSize = () => {
      iframe.style.width = width ? `${width}px` : '100%';
      iframe.style.height = height ? `${height}px` : '';
      iframe.style.maxWidth = '100%';
    };
    collapsedSize();
    item.appendChild(iframe);
    wrap.appendChild(item);

    const collapsedWrap = {
      top: wrap.style.top,
      left: wrap.style.left,
      right: wrap.style.right,
      bottom: wrap.style.bottom,
    };
    return {
      item,
      iframe,
      expand: (): boolean => {
        if (this.getNonLinearContainer()) return false;
        Object.assign(wrap.style, { top: '0', left: '0', right: '0' });
        // The player stylesheet lifts the non-linear area over the controls with !important;
        // expanded, the creative takes the whole video, whether or not the controls show.
        wrap.style.setProperty('bottom', '0', 'important');
        wrap.classList.add('op-ads__nonlinear--expanded');
        item.style.width = '100%';
        item.style.height = '100%';
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        return true;
      },
      collapse: () => {
        wrap.style.removeProperty('bottom');
        Object.assign(wrap.style, collapsedWrap);
        wrap.classList.remove('op-ads__nonlinear--expanded');
        item.style.width = '';
        item.style.height = '';
        collapsedSize();
      },
    };
  }

  private createSimidIframe(url: string): HTMLIFrameElement {
    const iframe = document.createElement('iframe');
    iframe.src = url;
    iframe.setAttribute('title', 'SIMID');
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
    iframe.style.border = '0';
    return iframe;
  }
}
