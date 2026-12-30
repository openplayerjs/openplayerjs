import { DisposableStore, EVENT_OPTIONS } from '@openplayerjs/core';
import { setA11yLabel } from '../a11y';
import { resolveUIConfig } from '../configuration';
import type { Control } from '../control';
import { isAdActive } from '../playback';
import { getSettingsRegistry, type SettingsSubmenu } from '../settings';
import { BaseControl } from './base';

/** Space kept between the menu and the top of the player. */
const MENU_MARGIN_PX = 5;

export class SettingsControl extends BaseControl {
  id = 'settings';
  placement: Control['placement'] = { v: 'bottom', h: 'right' };

  private root!: HTMLDivElement;
  private button!: HTMLButtonElement;
  private panel!: HTMLDivElement;
  private view!: HTMLDivElement;

  private isOpen = false;
  private activeSubmenuId: string | null = null;
  /** Listeners of the rows on display, replaced on every render. */
  private viewDispose = new DisposableStore();

  protected build(): HTMLElement {
    const labels = resolveUIConfig(this.core).labels;

    // The control may have been destroyed with its menu open.
    this.isOpen = false;
    this.activeSubmenuId = null;

    this.root = document.createElement('div');
    this.root.className = 'op-menu--container';

    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'op-controls__settings';
    this.button.title = labels.settings;
    this.button.setAttribute('aria-haspopup', 'menu');
    this.button.setAttribute('aria-expanded', 'false');
    setA11yLabel(this.button, labels.settings);

    this.panel = document.createElement('div');
    this.panel.className = 'op-menu';
    this.panel.setAttribute('role', 'menu');
    this.panel.tabIndex = -1;
    this.panel.style.display = 'none';

    this.view = document.createElement('div');
    this.view.className = 'op-menu__submenu';
    this.panel.appendChild(this.view);

    this.root.appendChild(this.button);
    this.root.appendChild(this.panel);

    this.listen(
      this.button,
      'click',
      (e: Event) => {
        const me = e as MouseEvent;
        this.toggle();
        me.preventDefault();
        me.stopPropagation();
      },
      EVENT_OPTIONS
    );

    this.listen(
      document,
      'click',
      (e: Event) => {
        if (!this.isOpen) return;
        const t = e.target as HTMLElement;
        if (!t.closest('.op-menu--container')) this.close();
      },
      EVENT_OPTIONS
    );

    this.listen(
      document,
      'keydown',
      (e: Event) => {
        if (!this.isOpen) return;
        const ke = e as KeyboardEvent;
        if (ke.key === 'Escape') this.close();
      },
      EVENT_OPTIONS
    );

    this.listen(this.root, 'keydown', (e: Event) => this.moveFocus(e as KeyboardEvent), EVENT_OPTIONS);

    // Close the menu when focus moves outside the player (matching YouTube behaviour).
    this.listen(
      document,
      'focusout',
      () => {
        if (!this.isOpen) return;
        window.setTimeout(() => {
          const playerEl = this.button.closest('.op-player');
          if (playerEl && !playerEl.contains(document.activeElement)) this.close();
        }, 0);
      },
      EVENT_OPTIONS
    );

    let knownOverlayId: string | null = null;
    this.dispose.add(
      this.overlayMgr.bus.on('overlay:changed', (ov?: { id?: string | null }) => {
        const newId: string | null = ov?.id ?? null;
        // Only reset submenu navigation when the overlay identity changes
        // (e.g. ad starts or ends). update() fires overlay:changed on every
        // timeupdate — we must not reset the user's submenu position then.
        if (newId !== knownOverlayId) {
          knownOverlayId = newId;
          this.activeSubmenuId = null;
          // Dismiss the menu on any context switch (ad↔content) so the user
          // never sees a stale track list from the previous context. It is safe
          // to rebuild here because the ad / content transition has completed.
          if (this.isOpen) this.close();
          else this.listAvailable();
        } else if (!this.isOpen) {
          // Periodic timeupdate ticks: only refresh visibility, and only when closed;
          // open() builds the rows.
          this.listAvailable();
        }
      })
    );

    this.dispose.add(() => this.viewDispose.dispose());

    // Also when entering or leaving fullscreen.
    this.listen(window, 'resize', () => this.fitHeight());

    getSettingsRegistry(this.core).register({
      id: 'speed',
      label: labels.speed,
      getSubmenu: (core) => {
        if (isAdActive(core)) return null;

        const { speed, labels: resolvedLabels } = resolveUIConfig(this.core);
        const available = core.surface?.playbackRates;
        // By their range: YouTube also plays at speeds between those it lists.
        const rates = available?.length
          ? speed.rates.filter((r) => r >= Math.min(...available) && r <= Math.max(...available))
          : speed.rates;
        if (available?.length === 1) return null;
        const current = core.playbackRate || 1;
        const rateLabel = (r: number) => (r === 1 ? resolvedLabels.speedNormal : `${r}x`);
        const matched = rates.find((r) => Math.abs(current - r) < 1e-6);
        const currentLabel = matched !== undefined ? rateLabel(matched) : `${current}x`;
        return {
          id: 'speed',
          label: resolvedLabels.speed,
          currentLabel,
          currentChecked: matched !== undefined && Math.abs(current - 1) > 1e-6,
          items: rates.map((r) => ({
            id: String(r),
            label: rateLabel(r),
            checked: Math.abs(current - r) < 1e-6,
            onSelect: () => {
              core.playbackRate = r;
            },
          })),
        };
      },
    });

    // Re-render on readiness (tracks/rates may appear)
    this.onPlayer('loadedmetadata', () => {
      if (this.isOpen) this.render();
      else this.listAvailable();
    });
    // The videos of a playlist can differ in speeds.
    this.onPlayer('playing', () => {
      if (!this.isOpen) this.listAvailable();
    });

    return this.root;
  }

  private toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  private open() {
    this.isOpen = true;
    this.button.setAttribute('aria-expanded', 'true');
    this.panel.style.display = 'block';
    this.fitHeight();
    this.render();
    this.core.events.emit('ui:menu:open');
  }

  private close() {
    this.isOpen = false;
    this.activeSubmenuId = null;
    this.button.setAttribute('aria-expanded', 'false');
    // Hiding the focused row would send focus to the page, away from the player's keys.
    if (this.panel.contains(document.activeElement)) this.button.focus({ preventScroll: true });
    this.panel.style.display = 'none';
    this.core.events.emit('ui:menu:close');
  }

  /** Over a video, a menu taller than the player scrolls instead of reaching out of it. */
  private fitHeight() {
    const player = this.root.closest('.op-player__video');
    if (!this.isOpen || !player) return;
    // The menu grows upwards, so its bottom does not depend on its height.
    const space = this.panel.getBoundingClientRect().bottom - player.getBoundingClientRect().top - MENU_MARGIN_PX;
    this.panel.style.maxHeight = space > 0 ? `${space}px` : '';
  }

  /** Up, Down, Home and End go through the open menu. */
  private moveFocus(e: KeyboardEvent) {
    if (!this.isOpen || e.ctrlKey || e.metaKey || e.altKey) return;
    const rows = Array.from(this.view.querySelectorAll('button'));
    const current = rows.indexOf(document.activeElement as HTMLButtonElement);
    const last = rows.length - 1;
    const next: Record<string, number> = {
      ArrowDown: current < last ? current + 1 : 0,
      ArrowUp: current > 0 ? current - 1 : last,
      Home: 0,
      End: last,
    };
    const row = rows[next[e.key]];
    if (!row) return;
    row.focus({ preventScroll: true });
    // Scrolls the menu only, not the page.
    const [menu, focused] = [this.panel.getBoundingClientRect(), row.getBoundingClientRect()];
    if (focused.top < menu.top) this.panel.scrollTop -= menu.top - focused.top;
    else if (focused.bottom > menu.bottom) this.panel.scrollTop += focused.bottom - menu.bottom;
    // Tells the player's own keys, which would change the volume or seek, that this one is taken.
    e.preventDefault();
  }

  /** Submenus with something to offer; hides the control when there are none. */
  private listAvailable(): SettingsSubmenu[] {
    const available = getSettingsRegistry(this.core)
      .list()
      .map((p) => p.getSubmenu(this.core))
      .filter((submenu): submenu is SettingsSubmenu => !!submenu?.items.length);
    this.root.style.display = available.length ? '' : 'none';
    return available;
  }

  private render() {
    // If focus is inside the menu container, move it to the panel before clearing
    // the DOM so the browser doesn't relocate focus to <body>, which would cause
    // the focusout handler to close the menu mid-navigation.
    if (this.isOpen && this.root.contains(document.activeElement)) {
      this.panel.focus({ preventScroll: true });
    }

    const available = this.listAvailable();

    // Clear view
    this.viewDispose.dispose();
    this.viewDispose = new DisposableStore();
    while (this.view.firstChild) this.view.removeChild(this.view.firstChild);

    const active = this.activeSubmenuId ? (available.find((x) => x.id === this.activeSubmenuId) ?? null) : null;

    if (!active) {
      // Root menu listing submenus
      for (const submenu of available) {
        this.view.appendChild(
          this.makeRow(
            submenu.label,
            () => {
              this.activeSubmenuId = submenu.id;
              this.render();
            },
            submenu.currentChecked,
            false,
            submenu.currentLabel
          )
        );
      }
      return;
    }

    const header = document.createElement('div');
    header.className = 'op-menu__header';

    const { labels } = resolveUIConfig(this.core);
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'op-submenu__back';
    setA11yLabel(back, labels.back);
    this.viewDispose.addEventListener(
      back,
      'click',
      (e: Event) => {
        const me = e as MouseEvent;
        this.activeSubmenuId = null;
        this.render();
        me.preventDefault();
        me.stopPropagation();
      },
      EVENT_OPTIONS
    );

    const title = document.createElement('div');
    title.className = 'op-controls__settings-title';
    title.textContent = active.label;

    header.append(back, title);
    this.view.appendChild(header);

    for (const item of active.items) {
      const row = this.makeRow(
        item.label,
        () => {
          if (item.disabled) return;
          item.onSelect();
          // Recompute submenu after selection
          this.render();
        },
        item.checked,
        item.disabled
      );
      // A plain `menuitem` has no checked state.
      if (item.checked !== undefined) {
        row.setAttribute('role', 'menuitemradio');
        row.setAttribute('aria-checked', String(item.checked));
      }
      this.view.appendChild(row);
    }
  }

  private makeRow(label: string, onClick: () => void, checked = false, disabled = false, value?: string): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'op-controls__menu-item';
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('aria-disabled', disabled ? 'true' : 'false');

    const text = document.createElement('span');
    text.className = 'op-controls__menu-item-label';
    text.textContent = label;

    const mark = document.createElement('span');
    mark.className = `op-menu__item-check ${checked ? 'checked' : ''}`;

    if (value !== undefined) {
      const val = document.createElement('span');
      val.className = 'op-controls__menu-item-value';
      val.textContent = value;
      btn.append(mark, text, val);
    } else {
      btn.append(mark, text);
    }

    this.viewDispose.addEventListener(
      btn,
      'click',
      (e: Event) => {
        const me = e as MouseEvent;
        onClick();
        me.preventDefault();
        me.stopPropagation();
      },
      EVENT_OPTIONS
    );

    return btn;
  }
}

export default function createSettingsControl(placement?: Control['placement']): Control {
  const ctrl = new SettingsControl();
  if (placement) ctrl.placement = placement;
  return ctrl;
}
