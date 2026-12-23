import type { Core, PlayerEvent } from '@openplayerjs/core';
import { DisposableStore, getOverlayManager, type OverlayState } from '@openplayerjs/core';
import type { Control } from '../control';

export type ControlPlacementV = 'top' | 'middle' | 'center' | 'bottom';
export type ControlPlacementH = 'left' | 'center' | 'right';

export type ControlPlacement = {
  v: ControlPlacementV;
  h: ControlPlacementH;
};

export abstract class BaseControl implements Control {
  abstract id: string;
  abstract placement: Control['placement'];

  protected core!: Core;

  protected overlayMgr!: ReturnType<typeof getOverlayManager>;
  protected activeOverlay: OverlayState | null = null;

  protected dispose = new DisposableStore();

  protected abstract build(): HTMLElement;

  protected onOverlayChanged(_ov: OverlayState | null): void {
    // ignore
  }

  create(core: Core): HTMLElement {
    // Guard against re-use: tear down any previous subscriptions so that the
    // same control instance can be safely passed to a second createUI() call
    // without cross-wiring events or leaking listeners from the previous core.
    this.dispose.dispose();
    this.dispose = new DisposableStore();

    this.core = core;
    this.overlayMgr = getOverlayManager(core);
    this.activeOverlay = this.overlayMgr.active ?? null;

    this.dispose.add(
      this.overlayMgr.bus.on('overlay:changed', (ov: OverlayState | null) => {
        this.activeOverlay = ov;
        this.onOverlayChanged(ov);
      })
    );

    return this.build();
  }

  destroy(): void {
    this.dispose.dispose();
  }

  protected onPlayer(event: PlayerEvent | string, cb: (payload?: unknown) => void) {
    return this.dispose.add(this.core.events.on(event, cb));
  }

  protected listen(
    target: EventTarget,
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    return this.dispose.addEventListener(target, type, handler, options);
  }

  protected resolvePlayerRoot(): HTMLElement {
    const media = this.core.media as unknown as HTMLElement | null;
    if (!media) return document.body;

    return media.closest('.op-player') || media.parentElement || document.body;
  }

  protected resolveFullscreenContainer(): HTMLElement {
    return (this.activeOverlay?.fullscreenEl as HTMLElement | undefined) || this.resolvePlayerRoot();
  }

  protected resolveFullscreenVideoEl(): HTMLElement | null {
    return (
      (this.activeOverlay?.fullscreenVideoEl as HTMLElement | undefined) ||
      ((this.core.media as HTMLMediaElement) ?? null)
    );
  }
}
