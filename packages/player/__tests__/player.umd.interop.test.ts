/** @jest-environment jsdom */

import * as Core from '@openplayerjs/core';
import type { registerControl as register } from '../src/control';
import OpenPlayerJS from '../src/umd';

describe('UMD interop: OpenPlayer exposes @openplayerjs/core statics', () => {
  test('exposes getOverlayManager and EVENT_OPTIONS for add-on UMD bundles', () => {
    const ctor = OpenPlayerJS as unknown as Record<string, unknown>;
    expect(typeof ctor).toBe('function');
    expect(typeof ctor['getOverlayManager']).toBe('function');
    const coreStatics = Core as unknown as Record<string, unknown>;
    expect(ctor['getOverlayManager']).toBe(coreStatics['getOverlayManager']);
    expect(ctor['EVENT_OPTIONS']).toBe(coreStatics['EVENT_OPTIONS']);
  });

  test('a control registered by the page replaces the built-in one with its name', () => {
    document.body.innerHTML = '<div><video></video></div>';
    const { registerControl } = OpenPlayerJS as unknown as { registerControl: typeof register };
    const el = document.createElement('button');
    registerControl('play', () => ({ id: 'play', placement: { v: 'bottom', h: 'left' }, create: () => el }));

    new OpenPlayerJS(document.querySelector('video')!).init();

    expect(document.querySelector('.op-controls')?.contains(el)).toBe(true);
    expect(document.querySelector('.op-controls__playpause')).toBeNull();
    expect(document.querySelector('.op-controls__volume')).not.toBeNull();
  });
});
