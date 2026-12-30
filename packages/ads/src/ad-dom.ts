import { EVENT_OPTIONS } from '@openplayerjs/core';
import { NON_LINEAR_DEFAULT_DURATION_S, SEEK_NEAR_END_DELTA_S, SKIP_NEAR_END_THRESHOLD_S } from './constants';
import type { AdsPluginConfig, VastParsed } from './types';
import {
  computeSkipAtSeconds,
  extractSkipOffsetFromCreative,
  displayResource,
  parseTimecodeToSeconds,
  pickNonLinear,
  type DisplayResource,
} from './vast-parser';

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

const isEndCard = (companion: VastParsed): boolean =>
  String(companion?.renderingMode ?? '').toLowerCase() === 'end-card';

/** How much a scalable ad is larger than its own size. */
type Scale = { x: number; y: number };

export class AdDomManager {
  private skipWrap?: HTMLDivElement;
  private skipBtn?: HTMLButtonElement;
  skipOffsetRaw?: string;
  skipAtSeconds?: number;

  private companionWraps: HTMLDivElement[] = [];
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
      | 'companionSlots'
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
    // A percentage of a duration that is not known yet. An offset that means nothing never blocks a skip.
    if (adVideo && this.skipAtSeconds == null && computeSkipAtSeconds(this.skipOffsetRaw, 100) != null) {
      log('skip requested before the ad duration is known', { offset: this.skipOffsetRaw, reason });
      return false;
    }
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
    for (const wrap of this.companionWraps) wrap.remove();
    this.nonLinearWrap?.remove();
    this.companionWraps = [];
    this.nonLinearWrap = undefined;
  }

  // ─── Companions ───────────────────────────────────────────────────────────────

  private companionsOf(creative: VastParsed): VastParsed {
    return (
      (creative?.type === 'companion' ? creative?.variations : undefined) ||
      creative?.companionAds?.companions ||
      creative?.companions
    );
  }

  /** The slot of the page a companion names with its `adSlotId`. */
  private slotOf(companion: VastParsed): HTMLElement | null | undefined {
    const slots = this.cfg.companionSlots ?? {};
    const id = String(companion?.adSlotId ?? '');
    const slot = Object.hasOwn(slots, id) ? slots[id] : undefined;
    return typeof slot === 'string' ? document.querySelector<HTMLElement>(slot) : slot;
  }

  /** Whether a companion can be shown: `undefined`, or VAST's error code for why not. */
  private companionError(companion: VastParsed): 601 | 604 | undefined {
    if (!displayResource(companion)) return 604;
    // The room in height is not known: a slot without content usually has none yet.
    const room = this.slotOf(companion)?.clientWidth;
    return room && Number(companion.width) > room ? 601 : undefined;
  }

  /** The end-card of an ad: of several, the one that fills the player best. */
  endCardOf(creative: VastParsed): VastParsed | undefined {
    const companions = this.companionsOf(creative);
    if (!Array.isArray(companions)) return undefined;
    const { clientWidth, clientHeight } = this.overlay;
    const filled = (c: VastParsed) => {
      const [width, height] = [Number(c.width) || 0, Number(c.height) || 0];
      const scale = Math.min(clientWidth / width, clientHeight / height);
      return Number.isFinite(scale) ? width * scale * height * scale : 0;
    };
    return companions
      .filter((c: VastParsed) => isEndCard(c) && displayResource(c))
      .sort((a: VastParsed, b: VastParsed) => filled(b) - filled(a))[0];
  }

  /**
   * `<CompanionAds required>`: whether an ad may play, given the companions that can be shown with it. `endCards`:
   * whether those have a place of their own, after the ad.
   */
  canShowRequiredCompanions(creative: VastParsed, endCards = false): boolean {
    const required = String(creative?.required ?? '').toLowerCase();
    const companions = this.companionsOf(creative);
    if ((required !== 'all' && required !== 'any') || !Array.isArray(companions) || !companions.length) return true;
    const displayable = (c: VastParsed) =>
      endCards && isEndCard(c)
        ? !!displayResource(c)
        : !!(this.slotOf(c) ?? this.getCompanionContainer()) && !this.companionError(c);
    return required === 'all' ? companions.every(displayable) : companions.some(displayable);
  }

  /**
   * The companions that fit their place come first, the largest of them at the top: with `required="any"` one is shown,
   * the one that fits the page best (VAST 4.3, 3.13.1).
   */
  private bestFirst(companions: VastParsed[]): VastParsed[] {
    const room = (c: VastParsed) => (this.slotOf(c) ?? this.getCompanionContainer())?.clientWidth || Infinity;
    const excess = (c: VastParsed) => Math.max(0, (Number(c?.width) || 0) - room(c));
    const area = (c: VastParsed) => (Number(c?.width) || 0) * (Number(c?.height) || 0);
    return [...companions].sort((a, b) => excess(a) - excess(b) || area(b) - area(a));
  }

  /**
   * `onError` gets VAST's code for each companion that cannot be shown: 601, 603 or 604. `endCards`: whether those are
   * left out, to be shown after the ad.
   */
  mountCompanions(creative: VastParsed, onError?: (code: 601 | 603 | 604) => void, endCards = false) {
    let companions = this.companionsOf(creative);
    if (!Array.isArray(companions)) return;
    if (endCards) companions = companions.filter((c: VastParsed) => !isEndCard(c));

    const wraps = new Map<HTMLElement, HTMLDivElement>();
    const show = (c: VastParsed, onFailed: () => void): 'shown' | 601 | 604 | undefined => {
      const slot = this.slotOf(c);
      const container = slot ?? this.getCompanionContainer();
      if (!container) return undefined;
      const error = this.companionError(c);
      const el = error ? null : this.renderCompanion(c);
      if (!el) return error;
      if (slot) this.fitToSize(el, c);
      el.querySelector(':scope > img')?.addEventListener('error', onFailed, { once: true });
      const wrap = wraps.get(container) ?? this.createCompanionWrap(slot ? '100%' : '40%');
      wrap.appendChild(el);
      if (!wraps.has(container)) {
        wraps.set(container, wrap);
        container.appendChild(wrap);
        this.companionWraps.push(wrap);
        this.sessionUnsubs.push(() => wrap.remove());
      }
      this.trackCompanionView(c);
      return 'shown';
    };

    // Of those, one is enough.
    if (String(creative?.required ?? '').toLowerCase() === 'any') {
      const left = this.bestFirst(companions);
      const showNext = (): boolean => {
        for (let c = left.shift(); c; c = left.shift()) {
          const shown = show(c, () => {
            wraps.forEach((wrap) => wrap.replaceChildren());
            if (!showNext()) onError?.(603);
          });
          if (shown === 'shown') return true;
        }
        return false;
      };
      showNext();
      return;
    }

    for (const c of companions) {
      const result = show(c, () => onError?.(603));
      if (typeof result === 'number') onError?.(result);
    }
  }

  /** A companion's creativeView is its own tracker: the active tracker belongs to the linear creative. */
  private trackCompanionView(companion: VastParsed) {
    const urls = companion?.trackingEvents?.creativeView;
    if (Array.isArray(urls) && urls.length) this.getTracker()?.trackURLs?.(urls);
  }

  /**
   * An end-card, over the whole player. `onClose` is for the viewer's close button, `onFailed` for an image that does
   * not load. Returns what takes it down.
   */
  mountEndCard(companion: VastParsed, onClose: () => void, onFailed: () => void): () => void {
    const el = this.renderCompanion(companion)!;
    const wrap = document.createElement('div');
    wrap.className = 'op-ads__end-card';
    Object.assign(wrap.style, {
      position: 'absolute',
      inset: '0',
      zIndex: '4',
      background: '#000',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      pointerEvents: 'auto',
    });
    const content = el.firstElementChild as HTMLElement;
    const [width, height] = [Number(companion.width) || 0, Number(companion.height) || 0];
    if (content instanceof HTMLImageElement) {
      Object.assign(el.style, { width: '100%', height: '100%' });
      Object.assign(content.style, { width: '100%', height: '100%', objectFit: 'contain' });
      content.addEventListener('load', () => this.trackCompanionView(companion), { once: true });
      content.addEventListener('error', onFailed, { once: true });
    } else {
      Object.assign(el.style, {
        width: width ? `${width}px` : '100%',
        height: height ? `${height}px` : '100%',
        maxWidth: '100%',
        maxHeight: '100%',
      });
      this.trackCompanionView(companion);
    }
    const close = this.createCloseButton((e) => {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    });
    // The stylesheet puts it outside the corner, for ads smaller than the player.
    Object.assign(close.style, { top: '12px', right: '12px' });
    wrap.append(el, close);
    this.overlay.appendChild(wrap);
    return () => wrap.remove();
  }

  private createCloseButton(onClick: (e: MouseEvent) => void): HTMLButtonElement {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'op-ads__nonlinear-close';
    close.setAttribute('aria-label', this.cfg.labels?.closeAd || 'Close ad');
    close.textContent = '\u00d7';
    close.addEventListener('click', onClick);
    this.sessionUnsubs.push(() => close.removeEventListener('click', onClick));
    return close;
  }

  /** In a slot, a frame takes the size of its companion: without one it would be as tall as an empty slot. */
  private fitToSize(el: HTMLElement, companion: VastParsed) {
    const frame = el.querySelector<HTMLIFrameElement>(':scope > iframe');
    if (!frame) return;
    if (Number(companion.width) > 0) frame.style.width = `${Number(companion.width)}px`;
    if (Number(companion.height) > 0) frame.style.height = `${Number(companion.height)}px`;
  }

  private createCompanionWrap(maxWidth: string): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = 'op-ads__companions';
    wrap.style.zIndex = '2';
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    wrap.style.maxWidth = maxWidth;
    wrap.style.pointerEvents = 'auto';
    return wrap;
  }

  private renderResource(resource: DisplayResource, alt = ''): HTMLElement {
    if (resource.kind === 'image') {
      const img = document.createElement('img');
      img.src = resource.url;
      img.alt = alt;
      img.style.maxWidth = '100%';
      img.style.height = 'auto';
      return img;
    }
    if (resource.kind === 'iframe') {
      const ifr = document.createElement('iframe');
      ifr.src = resource.url;
      ifr.style.border = '0';
      ifr.style.width = '100%';
      ifr.style.height = '100%';
      return ifr;
    }
    const div = document.createElement('div');
    this.setSafeHTML(div, resource.html);
    return div;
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

    const resource = displayResource(companion);
    if (!resource) return null;
    wrap.appendChild(this.renderResource(resource, String(companion.altText ?? '')));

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

  // ─── Icons ────────────────────────────────────────────────────────────────────

  /** The icons of a linear ad (AdChoices), over it from its first frame. One per program: the InLine's comes first. */
  mountIcons(creative: VastParsed) {
    const v = this.getAdVideo();
    const icons: VastParsed[] = Array.isArray(creative?.icons) ? creative.icons : [];
    const programs = new Set<string>();
    for (const icon of icons) {
      const resource = displayResource(icon);
      const program = String(icon?.program || '');
      if (!v || !resource || programs.has(program)) continue;
      if (program) programs.add(program);
      this.mountIcon(v, icon, resource);
    }
  }

  /** Moves an icon sideways, away from its edge, past the ones already shown where it would go. */
  private avoidOtherIcons(el: HTMLElement, side: 'left' | 'right', position: number) {
    const others = [...this.overlay.querySelectorAll('.op-ads__icon')].filter((o) => o !== el);
    let offset = position;
    el.style[side] = `${offset}px`;
    // Each move clears one of them for good, so there are never more moves than icons.
    let moves = others.length;
    while (moves-- > 0) {
      const box = el.getBoundingClientRect();
      const hit = others
        .map((o) => o.getBoundingClientRect())
        .find((r) => r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top);
      if (!hit) return;
      offset += side === 'left' ? hit.right - box.left : box.right - hit.left;
      el.style[side] = `${offset}px`;
    }
  }

  private mountIcon(v: HTMLVideoElement, icon: VastParsed, resource: DisplayResource) {
    const click = String(icon.iconClickThroughURLTemplate || '');
    const text = String(icon.altText || icon.hoverText || icon.program || '');
    const el = document.createElement(click ? 'button' : 'div');
    el.className = 'op-ads__icon';
    if (icon.hoverText) el.title = String(icon.hoverText);
    if (el instanceof HTMLButtonElement) {
      el.type = 'button';
      if (text) el.setAttribute('aria-label', text);
    }
    Object.assign(el.style, {
      position: 'absolute',
      zIndex: '3',
      padding: '0',
      border: '0',
      background: 'none',
      lineHeight: '0',
      pointerEvents: 'auto',
      cursor: click ? 'pointer' : 'default',
    });
    if (icon.width > 0) el.style.width = `${icon.width}px`;
    if (icon.height > 0) el.style.height = `${icon.height}px`;
    const side = icon.xPosition === 'right' ? 'right' : 'left';
    if (icon.yPosition === 'bottom') el.style.bottom = '0';
    else el.style.top = `${Number(icon.yPosition) || 0}px`;

    // Requested when the icon is due, not before: the viewer may never get that far.
    let content: HTMLElement | undefined;
    const render = () => {
      content = this.renderResource(resource);
      if (content instanceof HTMLImageElement) content.alt = text;
      else if (content instanceof HTMLIFrameElement) content.title = text;
      // An iframe would keep the clicks for itself.
      if (click) content.style.pointerEvents = 'none';
      el.appendChild(content);
    };

    const track = (urls: VastParsed[]) => {
      const valid = urls.map((u) => u?.url ?? u).filter(Boolean);
      if (valid.length) this.getTracker()?.trackURLs?.(valid);
    };
    const onView = () => track([icon.iconViewTrackingURLTemplate]);
    const from = Math.max(0, Number(icon.offset) || 0);
    const until = icon.duration > 0 ? from + icon.duration : Infinity;
    let viewed = false;
    const update = () => {
      if (v.currentTime < from || v.currentTime >= until) {
        el.remove();
        return;
      }
      if (!content) render();
      if (!el.isConnected) {
        this.overlay.appendChild(el);
        this.avoidOtherIcons(el, side, Number(icon.xPosition) || 0);
      }
      if (viewed) return;
      viewed = true;
      if (content instanceof HTMLImageElement && !content.complete)
        content.addEventListener('load', onView, { once: true });
      else onView();
    };
    const onClick = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      this.safeWindowOpen(click);
      track(icon.iconClickTrackingURLTemplates ?? []);
    };
    v.addEventListener('playing', update);
    v.addEventListener('timeupdate', update);
    if (click) el.addEventListener('click', onClick);
    this.sessionUnsubs.push(() => {
      v.removeEventListener('playing', update);
      v.removeEventListener('timeupdate', update);
      content?.removeEventListener('load', onView);
      el.removeEventListener('click', onClick);
      el.remove();
    });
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

  /**
   * Calls `apply` now and whenever the player changes size, if the ad is `scalable`: with how much the player has grown
   * since. Not in a container of the page, which has a size of its own. Without its own size an ad cannot be scaled.
   */
  private scaleWithPlayer(nl: VastParsed, stretch: boolean, apply: (scale: Scale) => void) {
    if (nl?.scalable !== true || !(Number(nl.width) > 0) || !(Number(nl.height) > 0)) return;
    if (this.getNonLinearContainer() || typeof ResizeObserver === 'undefined') return;
    const player = this.overlay.parentElement;
    if (!player) return;
    let first: { width: number; height: number } | undefined;
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = player;
      if (!width || !height) return;
      first ??= { width, height };
      const x = width / first.width;
      apply({ x, y: stretch ? height / first.height : x });
    });
    observer.observe(player);
    this.sessionUnsubs.push(() => observer.disconnect());
  }

  /** `onClose`, when given, adds a close button that removes the ad and then calls it. */
  renderNonLinear(nl: VastParsed, onClose?: () => void, stretch = false): HTMLElement | null {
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

    const resource = displayResource(nl);
    if (!resource) return null;
    const content = this.renderResource(resource);
    container.appendChild(content);
    this.scaleWithPlayer(nl, stretch, ({ x, y }) => {
      content.style.width = `${Number(nl.width) * x}px`;
      // An image keeps its proportions by itself, also where it is too wide.
      if (stretch || resource.kind === 'iframe') content.style.height = `${Number(nl.height) * y}px`;
      content.style.maxWidth = '100%';
    });

    if (onClose) {
      const close = this.createCloseButton((e) => {
        e.preventDefault();
        e.stopPropagation();
        container.remove();
        onClose();
      });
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
    const el = this.renderNonLinear(pickNonLinear(nonLinears));
    if (!el) return;
    this.ensureNonLinearDom();
    this.nonLinearWrap!.appendChild(el);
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
  /** `onScaled`: the ad took another size because the player did. */
  mountSimidNonLinear(url: string, nl: VastParsed, stretch = false, onScaled?: () => void) {
    this.ensureNonLinearDom();
    const wrap = this.nonLinearWrap!;
    const item = document.createElement('div');
    item.className = 'op-ads__nonlinear-item op-ads__simid-nonlinear';
    item.style.position = 'relative';
    item.style.maxWidth = '100%';
    const iframe = this.createSimidIframe(url);
    const width = Number(nl?.width) || 0;
    const height = Number(nl?.height) || 0;
    let scale: Scale = { x: 1, y: 1 };
    let isExpanded = false;
    const collapsedSize = () => {
      iframe.style.width = width ? `${width * scale.x}px` : '100%';
      iframe.style.height = height ? `${height * scale.y}px` : '';
      iframe.style.maxWidth = '100%';
      iframe.style.maxHeight = '';
    };
    collapsedSize();
    this.scaleWithPlayer(nl, stretch, (next) => {
      const isChanged = next.x !== scale.x || next.y !== scale.y;
      scale = next;
      if (!isExpanded) collapsedSize();
      if (isChanged) onScaled?.();
    });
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
        Object.assign(item.style, { display: 'flex', alignItems: 'center', justifyContent: 'center' });
        // The whole video, unless the ad has a largest size.
        const [maxWidth, maxHeight] = [Number(nl?.expandedWidth) || 0, Number(nl?.expandedHeight) || 0];
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        iframe.style.maxWidth = maxWidth ? `min(100%, ${maxWidth}px)` : '100%';
        iframe.style.maxHeight = maxHeight ? `min(100%, ${maxHeight}px)` : '';
        isExpanded = true;
        return true;
      },
      collapse: () => {
        wrap.style.removeProperty('bottom');
        Object.assign(wrap.style, collapsedWrap);
        wrap.classList.remove('op-ads__nonlinear--expanded');
        Object.assign(item.style, { width: '', height: '', display: '', alignItems: '', justifyContent: '' });
        isExpanded = false;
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
