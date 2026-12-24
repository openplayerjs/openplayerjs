/** @jest-environment jsdom */

import { Core, getOverlayManager, type OverlayState, type PlayerPlugin } from '@openplayerjs/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlayerUIConfig } from '../src/configuration';
import { buildControls, type Control } from '../src/control';
import '../src/index';
import { getSettingsRegistry } from '../src/settings';
import { createUI } from '../src/ui';
import Player from '../src/umd';

type FakeTrack = { kind: string; label: string; language: string; mode: string };

const nn = <T>(v: T | null | undefined): T => {
  expect(v).toBeTruthy();
  return v as T;
};

const define = (target: object, prop: string, value: unknown) =>
  Object.defineProperty(target, prop, { value, configurable: true, writable: true });

function makePlayer(config: PlayerUIConfig = {}, duration = 100, media = document.createElement('video')) {
  document.body.appendChild(media);
  const core = new Core(media, { plugins: [], ...config });
  define(media, 'duration', duration);
  const { wrapper } = createUI(core, media, buildControls());
  core.events.emit('durationchange');
  const q = <T extends HTMLElement>(selector: string) => nn(wrapper.querySelector<T>(selector));
  const press = (key: string, target: HTMLElement = wrapper, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { core, media, wrapper, q, press };
}

/** With a source, so that an engine is attached and commands reach the media. */
function makeLoadedPlayer() {
  const media = document.createElement('video');
  media.src = 'https://example.com/video.mp4';
  const player = makePlayer({}, 100, media);
  player.core.load();
  return player;
}

const linearAd = (over: Partial<OverlayState> = {}): OverlayState => ({
  id: 'ads',
  priority: 100,
  mode: 'countdown',
  duration: 10,
  value: 10,
  canSeek: false,
  ...over,
});

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  delete window.OpenPlayerPlugins;
});

describe('keyboard volume', () => {
  test('ten steps down from full volume reach silence, and unmuting is audible', () => {
    const { core, q, press } = makeLoadedPlayer();
    for (let i = 0; i < 10; i++) press('ArrowDown');
    core.events.emit('volumechange');
    expect(core.volume).toBe(0);
    expect(core.muted).toBe(true);
    const mute = q('.op-controls__mute');
    expect(mute.title).toBe('Unmute');
    mute.click();
    expect(core.muted).toBe(false);
    expect(core.volume).toBe(0.1);
  });

  test('volume down keeps a muted player muted; volume up unmutes it', () => {
    const { core, press } = makePlayer();
    core.muted = true;
    expect(press('ArrowDown')).toBe(true);
    expect(core.muted).toBe(true);
    expect(core.volume).toBe(1);
    press('ArrowUp');
    expect(core.muted).toBe(false);
  });

  test('left and right on the volume slider change the volume, not the position', () => {
    const { core, q, press } = makePlayer();
    core.currentTime = 50;
    press('ArrowLeft', q('.op-controls__volume--input'));
    expect(core.volume).toBe(0.9);
    press('ArrowRight', q('.op-controls__volume'));
    expect(core.volume).toBe(1);
    expect(core.currentTime).toBe(50);
  });
});

describe('seeking', () => {
  test.each([
    [{ allowSkip: false }, ['ArrowRight', 'l', 'End', '.'], ['ArrowLeft', 45]],
    [{ allowRewind: false }, ['ArrowLeft', 'j', 'Home', ','], ['ArrowRight', 55]],
  ] as const)('keys on the progress bar respect %j', (config, refused, [allowed, time]) => {
    const { core, q, press } = makePlayer(config);
    const slider = q('.op-controls__progress--seek');
    core.currentTime = 50;
    // Cancelled too, or the browser would move the thumb.
    for (const key of refused) expect(press(key, slider)).toBe(true);
    expect(core.currentTime).toBe(50);
    press(allowed, slider);
    expect(core.currentTime).toBe(time);
  });

  test('keys away from the progress bar are not limited by allowSkip', () => {
    const { core, press } = makePlayer({ allowSkip: false });
    press('ArrowRight');
    expect(core.currentTime).toBe(5);
  });

  test.each(['change', 'input'])('%s on the bar before the duration is known does not seek', (type) => {
    const { core, q } = makePlayer({}, NaN);
    const onSeek = jest.fn();
    core.on('cmd:seek', onSeek);
    const slider = q<HTMLInputElement>('.op-controls__progress--seek');
    slider.dispatchEvent(new Event('pointerdown'));
    slider.value = '50';
    slider.dispatchEvent(new Event(type, { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onSeek).not.toHaveBeenCalled();
    expect(slider.value).toBe('0');
  });
});

describe('other keys', () => {
  test('< and > do nothing during an ad', () => {
    const { core, press } = makePlayer();
    getOverlayManager(core).activate(linearAd());
    press('>');
    press('<');
    press('<');
    expect(core.playbackRate).toBe(1);
    getOverlayManager(core).deactivate('ads');
    press('>');
    expect(core.playbackRate).toBe(1.25);
  });

  test.each([' ', 'k', 'Enter'])('holding %p toggles playback once', (key) => {
    const { core, press } = makeLoadedPlayer();
    const onPlay = jest.fn();
    core.on('cmd:play', onPlay);
    press(key);
    for (let i = 0; i < 3; i++) expect(press(key, undefined, { repeat: true })).toBe(true);
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  test('holding M, or Space on a button, acts once', () => {
    const { core, q, press } = makePlayer();
    press('m');
    press('m', undefined, { repeat: true });
    expect(core.muted).toBe(true);
    const button = q('.op-controls__mute');
    button.focus();
    press(' ', button);
    expect(press(' ', button, { repeat: true })).toBe(true);
    expect(core.muted).toBe(false);
  });
});

describe('settings and captions', () => {
  test('Escape gives focus back to the settings button', () => {
    const { q, press } = makePlayer();
    const button = q('.op-controls__settings');
    button.click();
    const item = q('.op-controls__menu-item');
    item.focus();
    press('Escape', item);
    expect(document.activeElement).toBe(button);
  });

  test('closing the menu leaves focus alone when it is elsewhere', () => {
    const { q, press } = makePlayer();
    q('.op-controls__settings').click();
    const play = q('.op-controls__playpause');
    play.focus();
    press('Escape', play);
    expect(document.activeElement).toBe(play);
  });

  test.each(['content', 'ad'])('Off in the menu remembers the %s track that was showing', (kind) => {
    const tracks: FakeTrack[] = [
      { kind: 'captions', label: 'English', language: 'en', mode: 'disabled' },
      { kind: 'captions', label: 'Spanish', language: 'es', mode: 'showing' },
    ];
    const media = document.createElement('video');
    const adVideo = document.createElement('video');
    define(kind === 'ad' ? adVideo : media, 'textTracks', tracks);
    const { core, wrapper, q } = makePlayer({}, 100, media);
    if (kind === 'ad') getOverlayManager(core).activate(linearAd({ fullscreenVideoEl: adVideo }));
    const choose = (label: string) =>
      nn(
        [...wrapper.querySelectorAll<HTMLElement>('.op-controls__menu-item')].find((x) => x.textContent === label)
      ).click();
    q('.op-controls__settings').click();
    choose('CC/Subtitles');
    choose('Off');
    expect(tracks[1].mode).not.toBe('showing');
    q('.op-controls__captions').click();
    expect(tracks.map((t) => t.mode === 'showing')).toEqual([false, true]);
  });
});

describe('teardown', () => {
  test.each(['video', 'audio'] as const)('destroy gives the original <%s> back', (tag) => {
    const media = document.createElement(tag) as HTMLVideoElement;
    media.controls = true;
    media.className = 'mine';
    const { core } = makePlayer({}, 100, media);
    expect(media.controls).toBe(false);
    core.destroy();
    expect(media.controls).toBe(true);
    expect(media.hasAttribute('tabindex')).toBe(false);
    expect(media.className).toBe('mine');
  });

  test('destroy keeps a tabindex and a class the page had set', () => {
    const media = document.createElement('video');
    media.tabIndex = 3;
    media.className = 'op-player__media';
    const { core } = makePlayer({}, 100, media);
    core.destroy();
    expect(media.tabIndex).toBe(3);
    expect(media.controls).toBe(false);
    expect(media.className).toBe('op-player__media');
  });

  test.each(['video', 'audio'])('a control that fails to clean up does not stop the others (%s)', (tag) => {
    const media = document.createElement(tag) as HTMLMediaElement;
    document.body.appendChild(media);
    const core = new Core(media, { plugins: [] });
    const destroy = jest.fn();
    const control = (id: string, onDestroy: () => void): Control => ({
      id,
      placement: { v: 'bottom', h: 'left' },
      create: () => document.createElement('i'),
      destroy: onDestroy,
    });
    const broken = control('broken', () => {
      throw new Error('broken');
    });
    createUI(core, media, [broken, control('fine', destroy)]);
    core.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe('speed during ads', () => {
  test.each(['ads', 'ads-interstitial'])('neither the keys nor the menu change it (%s)', (id) => {
    const { core, press } = makePlayer();
    const speedMenu = () =>
      getSettingsRegistry(core)
        .list()
        .find((p) => p.id === 'speed')
        ?.getSubmenu(core);
    expect(speedMenu()).toBeTruthy();

    const mgr = getOverlayManager(core);
    mgr.activate(linearAd({ id }));
    press('>');
    expect(core.playbackRate).toBe(1);
    expect(speedMenu()).toBeNull();

    mgr.deactivate(id);
    press('>');
    expect(core.playbackRate).toBe(1.25);
  });
});

describe('display', () => {
  test('the time separator hides with the current time on live streams', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(join(__dirname, '../src/style.css'), 'utf8');
    document.head.appendChild(style);
    const { media, core, q } = makePlayer();
    const delimiter = q('.op-controls__time-delimiter');
    expect(getComputedStyle(delimiter).display).not.toBe('none');
    define(media, 'duration', Infinity);
    core.events.emit('durationchange');
    expect(getComputedStyle(delimiter).display).toBe('none');
  });

  test('the buffered bar shows before playback when the media starts just after 0', () => {
    const { media, core, q } = makePlayer();
    // As with MPEG-TS segments in HLS
    define(media, 'buffered', { length: 1, start: () => 0.023, end: () => 40 });
    core.events.emit('timeupdate');
    expect(media.currentTime).toBe(0);
    expect(q<HTMLProgressElement>('.op-controls__progress--buffer').value).toBe(40);
  });

  test('the buffered bar follows the content, and the overlay while there is one', () => {
    const { core, media, q } = makePlayer();
    const buffer = q<HTMLProgressElement>('.op-controls__progress--buffer');
    const ranges = [
      [0, 20],
      [40, 70],
    ];
    define(media, 'buffered', { length: 2, start: (i: number) => ranges[i][0], end: (i: number) => ranges[i][1] });
    media.dispatchEvent(new Event('progress'));
    expect(buffer.value).toBe(20);

    media.currentTime = 50;
    core.events.emit('timeupdate');
    expect(buffer.value).toBe(70);

    const mgr = getOverlayManager(core);
    mgr.activate(linearAd({ bufferedPct: 35 }));
    expect(buffer.value).toBe(35);
    mgr.update('ads', { bufferedPct: undefined });
    expect(buffer.value).toBe(0);
    mgr.deactivate('ads');
    expect(buffer.value).toBe(70);
  });
});

describe('UMD Player', () => {
  test('config.plugins are registered along with the detected ones', () => {
    const plugin = (name: string): PlayerPlugin => ({ name, version: '1', setup: jest.fn() });
    const mine = plugin('mine');
    const detected = plugin('detected');
    window.OpenPlayerPlugins = { detected: { name: 'detected', factory: () => detected } };
    const media = document.createElement('video');
    document.body.appendChild(media);
    const core = new Player(media, { plugins: [mine] }).init();
    expect(core.getPlugin('mine')).toBe(mine);
    expect(core.getPlugin('detected')).toBe(detected);
    expect(mine.setup).toHaveBeenCalledTimes(1);
  });
});
