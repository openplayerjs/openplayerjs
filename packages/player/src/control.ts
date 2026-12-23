import type { Core } from '@openplayerjs/core';

export type VerticalSlot = 'top' | 'middle' | 'bottom';

export type HorizontalSlot = 'left' | 'center' | 'right';

export type ControlPlacement = {
  v: VerticalSlot;
  h: HorizontalSlot;
  region?: 'main';
};

export type Control = {
  id: string;
  placement: ControlPlacement;

  create(core: Core): HTMLElement;
  destroy?(): void;
};

/** Payload for the `ui:addElement` event. */
export type AddElementPayload = { el: HTMLElement; placement?: ControlPlacement };

/** Payload for the `ui:addControl` event; the UI listener writes back the created `el`. */
export type AddControlPayload = { control: Control; el?: HTMLElement };

const registry = new Map<string, () => Control | null>();

export const DEFAULT_CONTROLS: Record<string, string[]> = {
  top: ['progress'],
  'bottom-left': ['play', 'time', 'volume'],
  'bottom-right': ['captions', 'settings', 'fullscreen'],
};

/**
 * Normalises any controls configuration shape into a flat slot → id[] map.
 *
 * Accepted formats:
 * - **Omitted / empty** (`undefined`, `null`, `{}`) → returns the default layout.
 * - **Flat** (`{ top: [...], 'bottom-left': [...] }`) → used as-is; non-array
 *   properties (e.g. `alwaysVisible`) are silently ignored.
 * - **Layers** (`{ layers: { left, middle, right } }`) → mapped to
 *   `bottom-left`, `top`, and `bottom-right` respectively.
 */
export function normalizeControlsConfig(cfg: unknown): Record<string, string[]> {
  if (!cfg || typeof cfg !== 'object') return { ...DEFAULT_CONTROLS };

  const obj = cfg as Record<string, unknown>;

  if (obj.layers && typeof obj.layers === 'object') {
    const result: Record<string, string[]> = {};
    const { left, middle, right } = obj.layers as Record<string, unknown>;
    if (Array.isArray(left)) result['bottom-left'] = left;
    if (Array.isArray(middle)) result['top'] = middle;
    if (Array.isArray(right)) result['bottom-right'] = right;
    return Object.keys(result).length > 0 ? result : { ...DEFAULT_CONTROLS };
  }

  const result: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (Array.isArray(val)) result[key] = val as string[];
  }
  return Object.keys(result).length > 0 ? result : { ...DEFAULT_CONTROLS };
}

function parsePlacement(key: string): ControlPlacement {
  if (key === 'main') {
    return { v: 'middle', h: 'center', region: 'main' };
  }

  const parts = key.split('-');

  let v: VerticalSlot = 'middle';
  let h: HorizontalSlot = 'center';

  for (const part of parts) {
    if (part === 'top' || part === 'bottom') v = part;
    if (part === 'left' || part === 'right') h = part;
    if (part === 'middle' || part === 'center') h = 'center';
  }

  return { v, h };
}

function createSection(name: string) {
  const section = document.createElement('div');
  section.className = `op-controls__layer op-controls-layer__${name}`;

  const left = document.createElement('div');
  left.className = 'op-controls__left';

  const center = document.createElement('div');
  center.className = 'op-controls__middle';

  const right = document.createElement('div');
  right.className = 'op-controls__right';

  section.append(left, center, right);

  return { section, left, center, right };
}

export function createControlGrid(controlsRoot: HTMLElement, mainRoot?: HTMLElement) {
  const top = createSection('top');
  const middle = createSection('center');
  const bottom = createSection('bottom');

  controlsRoot.append(top.section, middle.section, bottom.section);

  return {
    place(placement: Control['placement'], el: HTMLElement) {
      // Special "main" region lives in the media container, not in the controls bar.
      const region = placement.region?.trim();
      if (region === 'main' && mainRoot) {
        mainRoot.appendChild(el);
        return;
      }

      // The UMD wrapper and the `controls` slot keys also name the middle row `center`.
      const v: string = placement.v;
      const row = v === 'top' ? top : v === 'middle' || v === 'center' ? middle : bottom;
      const col = placement.h === 'left' ? row.left : placement.h === 'center' ? row.center : row.right;

      col.appendChild(el);
    },
  };
}

export function registerControl(name: string, factory: () => Control | null) {
  registry.set(name, factory);
}

export function hasControl(name: string): boolean {
  return registry.has(name);
}

export function getControl(name: string): Control | null {
  const factory = registry.get(name);
  return factory?.() || null;
}

export function buildControls(config?: unknown) {
  const controls: Control[] = [];
  const normalized = normalizeControlsConfig(config);

  Object.entries(normalized).forEach(([key, names]) => {
    if (!Array.isArray(names)) return;

    const placement = parsePlacement(key);

    names.forEach((name) => {
      const control = getControl(name);
      if (!control) return;

      control.placement = placement;
      controls.push(control);
    });
  });

  return controls;
}
