/** @jest-environment jsdom */

/**
 * Targets uncovered branches in controls/play.ts:
 *  - `labels[key] ?? key` right branch in fmt (key not in labels)
 *  - `labels['pause'] ? fmt('play') : 'Playing'` false branch (labels.pause undefined)
 *  - `labels['pause'] ?? 'Paused'` right branch (labels.pause undefined)
 *  - `if (!core.media.seeking) announce(...)` false branch (seeking = true)
 */

import { Core, getOverlayManager } from '@openplayerjs/core';
import type { PlayerUIConfig } from '../src/configuration';
import createPlayControl from '../src/controls/play';

jest.useFakeTimers();

function makeCore(labelOverrides?: Record<string, string | undefined>) {
  const v = document.createElement('video');
  v.src = 'https://example.com/video.mp4';
  document.body.appendChild(v);
  const core = new Core(v, { labels: labelOverrides } as PlayerUIConfig);
  return core;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('PlayControl: uncovered fmt and playing-event branches', () => {
  test('playing event with seeking=true skips announce call', () => {
    const p = makeCore();
    // Wrap in .op-player so createAnnouncer appends live regions to a container
    const opPlayer = document.createElement('div');
    opPlayer.className = 'op-player';
    document.body.appendChild(opPlayer);
    opPlayer.appendChild(p.media);

    const c = createPlayControl();
    const el = c.create(p);
    opPlayer.appendChild(el);

    // seeking=true → the `if (!core.media.seeking)` branch is false → announce NOT called
    Object.defineProperty(p.media, 'seeking', { configurable: true, value: true });
    p.events.emit('playing');

    // No exception and button still has correct state
    expect(el.classList.contains('op-controls__playpause--pause')).toBe(true);
  });

  test('playing event with labels.pause undefined uses "Playing" fallback', () => {
    // Override pause to undefined so labels['pause'] is falsy
    const p = makeCore({ pause: undefined });

    const opPlayer = document.createElement('div');
    opPlayer.className = 'op-player';
    document.body.appendChild(opPlayer);
    opPlayer.appendChild(p.media);

    const c = createPlayControl();
    const el = c.create(p);
    opPlayer.appendChild(el);

    Object.defineProperty(p.media, 'seeking', { configurable: true, value: false });

    // labels['pause'] is falsy → `'Playing'` literal branch is taken
    p.events.emit('playing');
    expect(el.classList.contains('op-controls__playpause--pause')).toBe(true);
  });

  test('pause event with labels.pause undefined uses "Paused" fallback', () => {
    // Override pause to undefined so `labels['pause'] ?? 'Paused'` uses the fallback
    const p = makeCore({ pause: undefined });

    const opPlayer = document.createElement('div');
    opPlayer.className = 'op-player';
    document.body.appendChild(opPlayer);
    opPlayer.appendChild(p.media);

    const c = createPlayControl();
    const el = c.create(p);
    opPlayer.appendChild(el);

    p.events.emit('play');
    // Now emit pause — labels['pause'] is undefined → ?? 'Paused' fallback
    p.events.emit('pause');
    expect(el.classList.contains('op-controls__playpause--pause')).toBe(false);
  });

  test('playing event with labels.play undefined triggers ?? key fallback in fmt', () => {
    // Override play to undefined → fmt('play') falls back to key ('play')
    const p = makeCore({ play: undefined });

    const opPlayer = document.createElement('div');
    opPlayer.className = 'op-player';
    document.body.appendChild(opPlayer);
    opPlayer.appendChild(p.media);

    const c = createPlayControl();
    const el = c.create(p);
    opPlayer.appendChild(el);

    Object.defineProperty(p.media, 'seeking', { configurable: true, value: false });
    // labels['pause'] defaults to 'Pause' (truthy), labels['play'] is undefined → fmt uses ?? fallback
    p.events.emit('playing');
    expect(el.classList.contains('op-controls__playpause--pause')).toBe(true);
  });
});

describe('PlayControl: source:set resets play button to paused state', () => {
  test('button reverts to play icon on source:set while playing', () => {
    const p = makeCore();

    const opPlayer = document.createElement('div');
    opPlayer.className = 'op-player';
    document.body.appendChild(opPlayer);
    opPlayer.appendChild(p.media);

    const c = createPlayControl();
    const el = c.create(p);
    opPlayer.appendChild(el);

    // Simulate the player entering playing state.
    p.events.emit('playing');
    expect(el.classList.contains('op-controls__playpause--pause')).toBe(true);

    // Switching source: engine detaches without emitting 'pause'. The button
    // must still reset to the "play" icon via the source:set handler.
    p.events.emit('source:set');
    expect(el.classList.contains('op-controls__playpause--pause')).toBe(false);
    expect(el.title).toBe('Play');
  });

  test('source:set clears the ended/replay state as well', () => {
    const p = makeCore();

    const opPlayer = document.createElement('div');
    opPlayer.className = 'op-player';
    document.body.appendChild(opPlayer);
    opPlayer.appendChild(p.media);

    const c = createPlayControl();
    const el = c.create(p);
    opPlayer.appendChild(el);

    // Reach ended state.
    p.events.emit('ended');
    expect(el.classList.contains('op-controls__playpause--replay')).toBe(true);

    // Switch source → button should show play icon, not replay.
    p.events.emit('source:set');
    expect(el.classList.contains('op-controls__playpause--replay')).toBe(false);
    expect(el.classList.contains('op-controls__playpause--pause')).toBe(false);
  });
});

describe('PlayControl: seeking after the end', () => {
  function makeEnded() {
    const p = makeCore();
    Object.defineProperty(p.media, 'duration', { value: 60, configurable: true });
    const el = createPlayControl().create(p);
    document.body.appendChild(el);
    p.media.currentTime = 60;
    p.events.emit('ended');
    expect(el.title).toBe('Restart');
    return { p, el };
  }

  test('a seek back into the content makes the button play from there', () => {
    const { p, el } = makeEnded();
    p.media.currentTime = 40;
    p.events.emit('seeking');
    expect(el.title).toBe('Play');
    expect(el.classList.contains('op-controls__playpause--replay')).toBe(false);

    el.click();
    expect(p.media.currentTime).toBe(40);
  });

  test('a seek that stays at the end keeps the restart button', () => {
    const { p, el } = makeEnded();
    p.events.emit('seeking');
    expect(el.title).toBe('Restart');

    el.click();
    expect(p.media.currentTime).toBe(0);
  });
});

describe('PlayControl: after a post-roll', () => {
  const afterOverlay = (state: 'ended' | 'paused') => {
    const core = makeCore();
    const el = createPlayControl().create(core);
    document.body.appendChild(el);
    const overlays = getOverlayManager(core);
    overlays.activate({ id: 'ads', priority: 100, mode: 'countdown', duration: 5, value: 5, canSeek: false });
    core.events.emit('playing');
    core.events.emit('pause');
    core.state.transition(state);
    overlays.deactivate('ads');
    return el;
  };

  test('offers to restart the content, which had ended before it', () => {
    expect(afterOverlay('ended').classList.contains('op-controls__playpause--replay')).toBe(true);
  });

  test('offers to play when the content has not ended', () => {
    expect(afterOverlay('paused').classList.contains('op-controls__playpause--replay')).toBe(false);
  });
});
