/** @jest-environment jsdom */

import { Core } from '@openplayerjs/core';
import { bindCenterOverlay } from '../src/events';
import { createCenterOverlayDom } from '../src/overlay';

describe('ui/events loader on playback errors', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  function setup(config: ConstructorParameters<typeof Core>[1] = { plugins: [] }) {
    const v = document.createElement('video');
    document.body.appendChild(v);
    const p = new Core(v, config);
    const wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    const bindings = createCenterOverlayDom(p);
    const off = bindCenterOverlay(p, wrapper, bindings);
    const loading = () => bindings.loader.getAttribute('aria-hidden') === 'false';
    return { p, off, loading };
  }

  test('hides the loader once the player is in the error state', () => {
    const { p, loading } = setup();
    p.events.emit('waiting');
    expect(loading()).toBe(true);

    p.events.emit('error', null);

    expect(p.state.current).toBe('error');
    expect(loading()).toBe(false);
  });

  test('keeps the loader while the player recovers from the error (source fallback)', () => {
    const { p, loading } = setup();
    p.events.emit('waiting');
    // Core's own error handler leaves the player out of the error state when it can move on.
    jest.spyOn(p.state, 'current', 'get').mockReturnValue('idle');

    p.events.emit('error', null);

    expect(loading()).toBe(true);
  });

  test('stops listening after teardown', () => {
    const { p, off, loading } = setup();
    off();
    p.events.emit('waiting');
    p.events.emit('error', null);
    expect(loading()).toBe(false);
  });
});
