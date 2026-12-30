/** @jest-environment jsdom */

import { Core, getOverlayManager, setCaptionTrackProvider, type OverlayState } from '@openplayerjs/core';
import type { PlayerUIConfig } from '../src/configuration';
import { buildControls } from '../src/control';
import createPlayControl from '../src/controls/play';
import createSettingsControl from '../src/controls/settings';
import { extendControls } from '../src/extend';
import '../src/index';
import { createUI } from '../src/ui';
import Player from '../src/umd';

const nn = <T>(v: T | null | undefined): T => {
  expect(v).toBeTruthy();
  return v as T;
};

const define = (target: object, prop: string, value: unknown) =>
  Object.defineProperty(target, prop, { value, configurable: true, writable: true });

function makeVideo() {
  const media = document.createElement('video');
  document.body.appendChild(media);
  return media;
}

function makePlayer(config: PlayerUIConfig = {}, duration = 100, media = makeVideo()) {
  const core = new Core(media, { plugins: [], ...config });
  define(media, 'duration', duration);
  const { wrapper } = createUI(core, media, buildControls());
  core.events.emit('durationchange');
  const q = <T extends HTMLElement>(selector: string) => nn(wrapper.querySelector<T>(selector));
  const press = (key: string, target: HTMLElement = wrapper) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { core, media, wrapper, q, press };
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

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

let fullscreenElement: Element | null = null;
const setFullscreen = (el: Element | null) => {
  fullscreenElement = el;
  document.dispatchEvent(new Event('fullscreenchange'));
};

beforeEach(() => {
  document.body.innerHTML = '';
  document.body.className = '';
  fullscreenElement = null;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement });
  delete window.OpenPlayerPlugins;
});

afterEach(() => jest.restoreAllMocks());

describe('a new source', () => {
  test('brings back the play button and the control bar, and ends the loader', () => {
    jest.useFakeTimers();
    try {
      const { core, media, wrapper, q } = makePlayer();
      define(media, 'paused', false);
      core.events.emit('playing');
      jest.advanceTimersByTime(3100);
      core.events.emit('waiting');
      expect(q('.op-controls').getAttribute('aria-hidden')).toBe('true');
      expect(q('.op-player__loader').getAttribute('aria-hidden')).toBe('false');

      core.src = 'https://example.com/next.mp4';

      expect(q('.op-player__loader').getAttribute('aria-hidden')).toBe('true');
      expect(q('.op-player__play').getAttribute('aria-hidden')).toBe('false');
      expect(q('.op-controls').getAttribute('aria-hidden')).toBe('false');
      expect(wrapper.classList.contains('op-controls--hidden')).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  test('clearing the source resets the bar and the times', async () => {
    const media = makeVideo();
    media.src = 'https://example.com/video.mp4';
    const { core, q } = makePlayer({}, 60, media);
    core.load();
    media.currentTime = 20;
    core.events.emit('timeupdate');
    const slider = q<HTMLInputElement>('.op-controls__progress--seek');
    expect(slider.value).toBe('20');
    expect(q('.op-controls__duration').textContent).toBe('01:00');

    define(media, 'load', () => {
      media.currentTime = 0;
      define(media, 'duration', NaN);
    });
    core.src = '';
    await flush();

    expect(slider.value).toBe('0');
    expect(q<HTMLProgressElement>('.op-controls__progress--played').value).toBe(0);
    expect(q('.op-controls__current').innerText).toBe('00:00');
    expect(q('.op-controls__duration').textContent).toBe('00:00');
  });
});

describe('keyboard', () => {
  test('starting playback from the center button keeps focus in the player', () => {
    const { core, wrapper, q } = makePlayer();
    q('.op-player__play').focus();
    core.events.emit('playing');
    expect(document.activeElement).toBe(wrapper);
  });

  test('Home and End on the volume slider set the volume, not the position', () => {
    const { core, q, press } = makePlayer({ startVolume: 0.5 });
    core.currentTime = 30;
    const volume = q('.op-controls__volume');

    expect(press('End', volume)).toBe(true);
    expect([core.volume, core.muted, core.currentTime]).toEqual([1, false, 30]);
    expect(press('Home', volume)).toBe(true);
    expect([core.volume, core.muted, core.currentTime]).toEqual([0, true, 30]);
  });

  test('arrows, Home and End move through the open menu', () => {
    const { core, q, press } = makePlayer({ startVolume: 0.5 });
    const button = q('.op-controls__settings');
    button.focus();
    button.click();
    press('ArrowDown', button);
    nn(document.activeElement as HTMLElement).click();

    const rows = Array.from(q('.op-menu').querySelectorAll('button'));
    expect(rows.length).toBeGreaterThan(3);
    const go = (key: string) => {
      expect(press(key, document.activeElement as HTMLElement)).toBe(true);
      return rows.indexOf(document.activeElement as HTMLButtonElement);
    };
    expect(['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'End', 'Home'].map(go)).toEqual([
      0,
      1,
      0,
      rows.length - 1,
      0,
      rows.length - 1,
      0,
    ]);
    expect(core.volume).toBe(0.5);
  });

  test('arrows on the settings button change the volume while the menu is closed', () => {
    const { core, q, press } = makePlayer({ startVolume: 0.5 });
    press('ArrowUp', q('.op-controls__settings'));
    expect(core.volume).toBe(0.6);
  });
});

describe('settings menu', () => {
  test('only the choices of a submenu have a checked state', () => {
    const { q } = makePlayer();
    q('.op-controls__settings').click();
    const row = q('.op-controls__menu-item');
    expect(row.getAttribute('role')).toBe('menuitem');
    expect(row.hasAttribute('aria-checked')).toBe(false);

    row.click();
    const checked = Array.from(q('.op-menu').querySelectorAll('[role="menuitemradio"]'), (el) =>
      el.getAttribute('aria-checked')
    );
    expect(checked.filter((value) => value === 'true')).toHaveLength(1);
    expect(checked).toHaveLength(6);
  });

  test('a control destroyed with its menu open opens at the first click when used again', () => {
    const control = createSettingsControl();
    const first = new Core(makeVideo(), { plugins: [] });
    createUI(first, first.media, [control]);
    nn(document.querySelector<HTMLElement>('.op-controls__settings')).click();
    first.destroy();
    document.body.innerHTML = '';

    const second = new Core(makeVideo(), { plugins: [] });
    createUI(second, second.media, [control]);
    nn(document.querySelector<HTMLElement>('.op-controls__settings')).click();
    expect(nn(document.querySelector<HTMLElement>('.op-menu')).style.display).toBe('block');
  });
});

describe('autoplay', () => {
  const notAllowed = () => Promise.reject(new DOMException('blocked', 'NotAllowedError'));

  function autoplay(play: (this: HTMLMediaElement) => Promise<void>, setup: (v: HTMLVideoElement) => void = () => {}) {
    jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
    const media = makeVideo();
    media.src = 'https://example.com/video.mp4';
    media.autoplay = true;
    media.volume = 0.8;
    setup(media);
    const core = new Core(media, { plugins: [] });
    createUI(core, media, []);
    return { core, prompt: () => document.querySelector('.op-player__unmute') };
  }

  test('keeps the sound where the browser allows it', async () => {
    const { core, prompt } = autoplay(async () => undefined);
    await flush();
    core.events.emit('loadedmetadata');
    await flush();
    expect([core.muted, core.volume]).toEqual([false, 0.8]);
    expect(prompt()).toBeNull();
  });

  test('is muted, with a prompt, where only that is allowed', async () => {
    const { core, prompt } = autoplay(function () {
      return this.muted ? Promise.resolve() : notAllowed();
    });
    await flush();
    core.events.emit('loadedmetadata');
    await flush();
    expect([core.muted, core.volume]).toEqual([true, 0]);
    expect(prompt()).not.toBeNull();
  });

  test('gives the sound back where it is not allowed at all', async () => {
    const { core, prompt } = autoplay(notAllowed);
    await flush();
    core.events.emit('loadedmetadata');
    await flush();
    expect([core.muted, core.volume]).toEqual([false, 0.8]);
    expect(prompt()).toBeNull();
  });

  test('does not unmute what the page muted', async () => {
    const { core, prompt } = autoplay(
      async () => undefined,
      (v) => (v.muted = true)
    );
    await flush();
    core.events.emit('loadedmetadata');
    await flush();
    expect(core.muted).toBe(true);
    expect(prompt()).not.toBeNull();
  });
});

describe('fullscreen', () => {
  test('ad progress sends no fullscreenchange to the page, and still sizes the ad', () => {
    const { core, wrapper } = makePlayer();
    setFullscreen(wrapper);
    const heard = jest.fn();
    document.addEventListener('fullscreenchange', heard);
    const ad = document.createElement('video');
    const overlays = getOverlayManager(core);
    overlays.activate(linearAd({ fullscreenVideoEl: ad }));
    overlays.update('ads', { value: 9 });
    document.removeEventListener('fullscreenchange', heard);

    expect(heard).not.toHaveBeenCalled();
    expect(ad.style.width).toBe('100%');
  });

  test('a page in fullscreen leaves the player as it is, and the player can still enter it', () => {
    const { wrapper, q, press } = makePlayer({ width: 400 });
    const request = jest.fn();
    define(wrapper, 'requestFullscreen', request);
    setFullscreen(document.documentElement);

    expect(wrapper.style.width).toBe('400px');
    expect(q('.op-controls__fullscreen').getAttribute('aria-pressed')).toBe('false');
    q('.op-controls__fullscreen').click();
    press('f');
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('controls', () => {
  test('the captions button hides when the provider has no tracks, whatever the video has', () => {
    const { core, media, q } = makePlayer();
    define(media, 'textTracks', [{ kind: 'captions', label: 'English', language: 'en', mode: 'disabled' }]);
    setCaptionTrackProvider(core, { getTracks: () => [], getActiveTrack: () => null, setTrack: () => undefined });
    core.events.emit('loadedmetadata');
    expect(q('.op-controls__captions').style.display).toBe('none');
  });

  test('a play control added during playback offers to pause', () => {
    const { core, media } = makePlayer();
    define(media, 'paused', false);
    const el = nn(extendControls(core).addControl(createPlayControl()));
    expect(el.title).toBe('Pause');
  });

  test('the progress bar shows for an ad over a stream that was live from the start', () => {
    const media = makeVideo();
    define(media, 'duration', Infinity);
    const { core, q } = makePlayer({}, Infinity, media);
    core.isLive = true;
    const progress = q('.op-controls__progress');
    expect(progress.getAttribute('aria-hidden')).toBe('true');
    getOverlayManager(core).activate(linearAd());
    expect(progress.getAttribute('aria-hidden')).toBe('false');
  });

  test('sizes given as numeric strings are pixels', () => {
    const { wrapper } = makePlayer({ width: '640', height: '360.5' });
    expect([wrapper.style.width, wrapper.style.height]).toEqual(['640px', '360.5px']);
  });
});

describe('UMD player before init()', () => {
  test('says which method was called too early', () => {
    const player = new Player(makeVideo());
    expect(() => player.pause()).toThrow('OpenPlayer.pause() called before init()');
    expect(() => player.addElement(document.createElement('div'))).toThrow(
      'OpenPlayer.addElement() called before init()'
    );
  });
});
