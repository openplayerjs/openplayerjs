/** @jest-environment jsdom */

import { Core } from '@openplayerjs/core';
import { buildControls, registerControl } from '../src/control';
import type { Control } from '../src/control';
import createFullscreenControl from '../src/controls/fullscreen';
import createPlayControl from '../src/controls/play';
import createSettingsControl from '../src/controls/settings';
import { createUI } from '../src/ui';

const PAUSE_ICON = 'op-controls__playpause--pause';
const HIDDEN_CENTER = 'op-player__play--paused';

function setup() {
  const media = document.createElement('video');
  document.body.appendChild(media);
  const core = new Core(media, { plugins: [] });
  return { core, media };
}

function withUI(core: Core, media: HTMLMediaElement, controls: Control[] = [createPlayControl()]) {
  const { wrapper } = createUI(core, media, controls);
  const find = (selector: string) => wrapper.querySelector<HTMLElement>(selector)!;
  return { wrapper, play: find('.op-controls__playpause'), center: find('.op-player__play'), find };
}

const define = (target: object, props: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(props)) Object.defineProperty(target, key, { value, configurable: true });
};

const rect = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 0, width: 0 }) as DOMRect;

beforeEach(() => {
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('a source that failed', () => {
  test('offers to play, although the browser does not say paused', () => {
    const { core, media } = setup();
    const { wrapper, play, center } = withUI(core, media);
    define(media, { paused: false });
    core.events.emit('play');
    wrapper.classList.add('op-controls--hidden');
    core.events.emit('error', null);
    expect(core.state.current).toBe('error');
    expect(play.classList.contains(PAUSE_ICON)).toBe(false);
    expect(center.classList.contains(HIDDEN_CENTER)).toBe(false);
    expect(wrapper.classList.contains('op-controls--hidden')).toBe(false);
  });

  test('pressing play then plays instead of pausing', () => {
    const { core, media } = setup();
    const { play } = withUI(core, media);
    define(media, { paused: false });
    core.events.emit('error', null);
    const start = jest.fn(async () => undefined);
    core.play = start as unknown as Core['play'];
    play.click();
    expect(start).toHaveBeenCalledTimes(1);
  });

  test('is still playing while it has data', () => {
    const { core, media } = setup();
    const { play, center } = withUI(core, media);
    define(media, { paused: false, readyState: 4 });
    core.events.emit('play');
    core.events.emit('error', null);
    expect(play.classList.contains(PAUSE_ICON)).toBe(true);
    expect(center.classList.contains(HIDDEN_CENTER)).toBe(true);
  });
});

describe('a UI created over content that plays', () => {
  test('starts as playing', () => {
    const { core, media } = setup();
    define(media, { paused: false });
    const { play, center } = withUI(core, media);
    expect(play.classList.contains(PAUSE_ICON)).toBe(true);
    expect(center.classList.contains(HIDDEN_CENTER)).toBe(true);
  });

  test('offers to play once loading the source has stopped it', async () => {
    const { core, media } = setup();
    define(media, { paused: false });
    const { play, center } = withUI(core, media);
    core.events.emit('loadstart');
    define(media, { paused: true });
    await Promise.resolve();
    expect(play.classList.contains(PAUSE_ICON)).toBe(false);
    expect(center.classList.contains(HIDDEN_CENTER)).toBe(false);
  });
});

describe('a press on a control that ends over the video', () => {
  test('does not toggle playback, and the next click does', () => {
    const { core, media } = setup();
    const { wrapper, play } = withUI(core, media);
    const start = jest.fn(async () => undefined);
    core.play = start as unknown as Core['play'];
    play.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    wrapper.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(start).not.toHaveBeenCalled();
    media.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    wrapper.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe('the settings menu', () => {
  test('does not reach out of the player, also after a resize', () => {
    const { core, media } = setup();
    const { wrapper, find } = withUI(core, media, [createSettingsControl()]);
    const menu = find('.op-menu');
    wrapper.getBoundingClientRect = rect(100, 330);
    menu.getBoundingClientRect = rect(0, 280);
    find('.op-controls__settings').click();
    expect(menu.style.maxHeight).toBe('175px');
    menu.getBoundingClientRect = rect(0, 480);
    window.dispatchEvent(new Event('resize'));
    expect(menu.style.maxHeight).toBe('375px');
  });

  test('scrolls to the row the arrows reach', () => {
    const { core, media } = setup();
    const { find } = withUI(core, media, [createSettingsControl()]);
    const menu = find('.op-menu');
    find('.op-controls__settings').click();
    find('.op-controls__menu-item').click();
    menu.getBoundingClientRect = rect(0, 100);
    const rows = Array.from(menu.querySelectorAll('button'));
    rows.at(-1)!.getBoundingClientRect = rect(150, 180);
    rows[0].getBoundingClientRect = rect(-80, -50);
    const press = (key: string) => menu.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press('End');
    expect(menu.scrollTop).toBe(80);
    press('Home');
    expect(menu.scrollTop).toBe(0);
  });
});

test('destroy() in fullscreen takes its class off the page', () => {
  registerControl('fullscreen', createFullscreenControl);
  const { core, media } = setup();
  const { wrapper } = withUI(core, media, buildControls({ 'bottom-right': ['fullscreen'] }));
  define(document, { fullscreenElement: wrapper });
  document.dispatchEvent(new Event('fullscreenchange'));
  expect(document.body.classList.contains('op-fullscreen__on')).toBe(true);
  core.destroy();
  define(document, { fullscreenElement: null });
  expect(document.body.classList.contains('op-fullscreen__on')).toBe(false);
});
