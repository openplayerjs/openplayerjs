import { EVENT_OPTIONS } from '@openplayerjs/core';
import { getSharedAnnouncer, setA11yLabel } from '../a11y';
import { resolveUIConfig } from '../configuration';
import type { Control } from '../control';
import { canFullscreen, exitFullscreen, getFullscreenElement, requestFullscreen } from '../fullscreen';
import { BaseControl } from './base';

// `lock()` is an experimental API not yet in TypeScript's ScreenOrientation lib.
type LockableOrientation = ScreenOrientation & { lock?(orientation: string): Promise<void> };

type InlineSize = Record<'width' | 'height', { value: string; priority: string }>;

const SIZE_PROPS = ['width', 'height'] as const;

export class FullscreenControl extends BaseControl {
  id = 'fullscreen';
  placement: Control['placement'] = { v: 'bottom', h: 'right' };
  private isFullscreen = false;
  /** Inline sizes replaced while in fullscreen, to put back on exit. */
  private readonly sizes = new Map<HTMLElement, InlineSize>();

  private button!: HTMLButtonElement;
  private sync?: () => void;

  protected build(): HTMLElement {
    const core = this.core;
    const labels = resolveUIConfig(core).labels;
    const btn = document.createElement('button');

    const { announce, destroy } = getSharedAnnouncer(this.resolvePlayerRoot());
    this.dispose.add(destroy);

    btn.tabIndex = 0;
    btn.type = 'button';
    btn.className = 'op-controls__fullscreen';
    btn.title = labels.fullscreen;
    setA11yLabel(btn, labels.fullscreen);
    btn.setAttribute('aria-pressed', 'false');

    const setFullscreenData = (on: boolean) => {
      if (on) btn.classList.add('op-controls__fullscreen--out');
      else btn.classList.remove('op-controls__fullscreen--out');
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = on ? labels.exitFullscreen : labels.fullscreen;
    };

    const fill = () => {
      const video = this.resolveFullscreenVideoEl();
      // For iframe engines the video element is hidden; also resize its parent (.op-media)
      // so the iframe (position:absolute inside it) fills the fullscreen viewport.
      for (const el of [this.resolveFullscreenContainer(), video, video?.parentElement]) {
        if (!el || this.sizes.has(el)) continue;
        const read = (prop: string) => ({
          value: el.style.getPropertyValue(prop),
          priority: el.style.getPropertyPriority(prop),
        });
        this.sizes.set(el, { width: read('width'), height: read('height') });
        for (const prop of SIZE_PROPS) el.style.setProperty(prop, '100%');
      }
    };

    const restore = () => {
      for (const [el, size] of this.sizes) {
        for (const prop of SIZE_PROPS) el.style.setProperty(prop, size[prop].value, size[prop].priority);
      }
      this.sizes.clear();
    };
    this.dispose.add(restore);
    // The browser leaves fullscreen when the player is removed, with nobody left to hear it.
    this.dispose.add(() => {
      if (this.isFullscreen) document.body.classList.remove('op-fullscreen__on');
    });

    const sync = () => {
      const fsEl = getFullscreenElement();
      const container = this.resolveFullscreenContainer();
      const now = !!fsEl && (fsEl === container || fsEl.contains(container));

      setFullscreenData(now);
      // Every player on the page runs this, so it must not depend on whether it's this one in fullscreen.
      const anyPlayer = now || !!(fsEl?.closest('.op-player') || fsEl?.querySelector('.op-player'));
      document.body.classList.toggle('op-fullscreen__on', anyPlayer);

      if (now) fill();
      else restore();

      if (now !== this.isFullscreen) announce(now ? labels.enterFullscreen : labels.exitFullscreen);
      this.isFullscreen = now;
    };

    this.sync = sync;

    ['fullscreenchange', 'mozfullscreenchange', 'webkitfullscreenchange', 'msfullscreenchange'].forEach((evt) => {
      this.listen(document, evt, sync, EVENT_OPTIONS);
    });

    this.listen(
      document,
      'keydown',
      (e: Event) => {
        const ke = e as KeyboardEvent;
        if (ke.key === 'Escape' && this.isFullscreen) exitFullscreen();
      },
      EVENT_OPTIONS
    );

    this.listen(
      btn,
      'click',
      async (e: Event) => {
        const me = e as MouseEvent;
        if (getFullscreenElement()) {
          exitFullscreen();
          return;
        }

        requestFullscreen(this.resolveFullscreenContainer(), this.resolveFullscreenVideoEl());

        try {
          await (window.screen.orientation as LockableOrientation)?.lock('landscape');
        } catch {
          // ignore
        }

        me.preventDefault();
        me.stopPropagation();
      },
      EVENT_OPTIONS
    );

    // Engines swap the surface while attaching, right after this event.
    this.onPlayer('loadstart', () => queueMicrotask(() => this.updateAvailability()));

    this.button = btn;
    this.updateAvailability();
    this.isFullscreen = false;
    sync();
    return btn;
  }

  /** On iPhone only a `<video>` can go fullscreen, so content in an iframe cannot. */
  private updateAvailability(): void {
    const { media, surface } = this.core;
    const video = this.activeOverlay?.fullscreenVideoEl ?? (surface.element === media ? media : null);
    this.button.style.display = canFullscreen(this.resolveFullscreenContainer(), video) ? '' : 'none';
  }

  protected onOverlayChanged(): void {
    this.updateAvailability();
    // The ad's video has to fill the screen too.
    if (getFullscreenElement()) this.sync?.();
  }
}

export default function createFullscreenControl(placement?: Control['placement']): Control {
  const ctrl = new FullscreenControl();
  if (placement) ctrl.placement = placement;
  return ctrl;
}
