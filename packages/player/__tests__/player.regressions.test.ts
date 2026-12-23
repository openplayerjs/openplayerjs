/** @jest-environment jsdom */

import {
  Core,
  getOverlayManager,
  setCaptionTrackProvider,
  type MediaSurface,
  type OverlayState,
} from '@openplayerjs/core';
import type { PlayerUIConfig } from '../src/configuration';
import { buildControls, type Control } from '../src/control';
import type { ControlPlacement as UmdPlacement } from '../src/controls/base';
import createCaptionsControl from '../src/controls/captions';
import createSettingsControl from '../src/controls/settings';
import createTimeControl from '../src/controls/time';
import { extendControls } from '../src/extend';
import '../src/index';
import { togglePlayback } from '../src/playback';
import { createUI } from '../src/ui';

type FakeTrack = { kind: string; label: string; language: string; mode: string };
type VendorVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

const nn = <T>(v: T | null | undefined): T => {
  expect(v).toBeTruthy();
  return v as T;
};

const define = (target: object, prop: string, value: unknown) =>
  Object.defineProperty(target, prop, { value, configurable: true, writable: true });

function makeCore(config: PlayerUIConfig = {}) {
  const host = document.createElement('div');
  const media = document.createElement('video');
  host.appendChild(media);
  document.body.appendChild(host);
  return new Core(media, { plugins: [], ...config });
}

function makePlayer(config: PlayerUIConfig = {}, duration = 100) {
  const core = makeCore(config);
  define(core.media, 'duration', duration);
  const { wrapper } = createUI(core, core.media, buildControls());
  core.events.emit('durationchange');
  const q = <T extends HTMLElement>(selector: string) => nn(wrapper.querySelector<T>(selector));
  const press = (key: string, init: KeyboardEventInit = {}, target: HTMLElement = wrapper) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { core, wrapper, q, press };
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
  define(
    document,
    'exitFullscreen',
    jest.fn(async () => setFullscreen(null))
  );
});

describe('keyboard', () => {
  test.each([{ ctrlKey: true }, { metaKey: true }, { altKey: true }])('leaves browser shortcuts alone: %p', (mod) => {
    const { core, wrapper, press } = makePlayer();
    const request = jest.fn();
    define(wrapper, 'requestFullscreen', request);
    core.currentTime = 50;

    expect(['f', 'ArrowLeft', 'l', 'm', 'k'].map((key) => press(key, mod))).toEqual(Array(5).fill(false));
    expect(request).not.toHaveBeenCalled();
    expect(core.currentTime).toBe(50);
    expect(core.muted).toBe(false);
  });

  test('leaves typing in a field and Enter on a link alone', () => {
    const { wrapper, press } = makePlayer();
    const input = document.createElement('input');
    const link = document.createElement('a');
    link.href = '#next';
    wrapper.append(input, link);

    expect(press('k', {}, input)).toBe(false);
    expect(press(' ', {}, input)).toBe(false);
    expect(press('Enter', {}, link)).toBe(false);
    expect(press('k', {}, link)).toBe(true);
  });

  test('does not seek the content during an ad', () => {
    const { core, press } = makePlayer();
    core.currentTime = 50;
    getOverlayManager(core).activate(linearAd());
    ['ArrowLeft', 'ArrowRight', 'j', 'l', 'Home', 'End', ',', '.'].forEach((key) => press(key));
    expect(core.currentTime).toBe(50);

    getOverlayManager(core).deactivate('ads');
    press('End');
    expect(core.currentTime).toBe(100);
  });

  test('does not lose the start time when a seek key comes before the duration', () => {
    const { core, press } = makePlayer({ startTime: 20 }, NaN);
    ['ArrowRight', 'End', 'l', '.'].forEach((key) => press(key));
    expect(core.currentTime).toBe(20);
  });

  test('J and L seek by twice the step', () => {
    const { core, press } = makePlayer({ step: 3 });
    core.currentTime = 50;
    press('l');
    expect(core.currentTime).toBe(56);
    press('J');
    expect(core.currentTime).toBe(50);
  });

  test(', and . step one frame, only while paused', () => {
    const { core, press } = makePlayer();
    core.currentTime = 50;
    press('.');
    expect(core.currentTime).toBeCloseTo(50 + 1 / 30, 5);
    press(',');
    expect(core.currentTime).toBeCloseTo(50, 5);

    define(core.media, 'paused', false);
    press('.');
    expect(core.currentTime).toBeCloseTo(50, 5);
  });

  test('0-9 on the progress bar seek to that tenth, within what the bar allows', () => {
    const { core, q, press } = makePlayer({ allowRewind: false });
    const slider = q<HTMLInputElement>('.op-controls__progress--seek');
    press('7', {}, slider);
    expect(core.currentTime).toBe(70);

    define(core.media, 'currentTime', 70);
    press('2', {}, slider);
    expect(core.currentTime).toBe(70);

    getOverlayManager(core).activate(linearAd());
    press('9', {}, slider);
    expect(core.currentTime).toBe(70);
  });

  test('> goes up to the highest configured rate and never slows down', () => {
    const { core, press } = makePlayer({ speed: { rates: [1, 3] } });
    core.playbackRate = 2.9;
    press('>');
    expect(core.playbackRate).toBe(3);
    core.playbackRate = 4;
    press('>');
    expect(core.playbackRate).toBe(4);
  });

  test('F enters and leaves fullscreen', () => {
    const { wrapper, press } = makePlayer();
    define(
      wrapper,
      'requestFullscreen',
      jest.fn(async () => setFullscreen(wrapper))
    );
    press('f');
    expect(document.fullscreenElement).toBe(wrapper);
    // Held down, the key repeats.
    expect(press('f', { repeat: true })).toBe(true);
    expect(document.fullscreenElement).toBe(wrapper);
    press('f');
    expect(document.fullscreenElement).toBeNull();
  });
});

describe('volume', () => {
  test('M unmutes at the volume the mute button left', () => {
    const { core, q, press } = makePlayer();
    const slider = q<HTMLInputElement>('.op-controls__volume--input');
    slider.value = '0.3';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    q('.op-controls__mute').click();
    expect(core.volume).toBe(0);
    press('m');
    expect(core.volume).toBeCloseTo(0.3, 5);
    expect(core.muted).toBe(false);
  });

  test('M unmutes at the volume the page set, without a volume control', () => {
    const core = makeCore();
    const { wrapper } = createUI(core, core.media, []);
    core.volume = 0.3;
    core.muted = true;
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    expect(core.volume).toBeCloseTo(0.3, 5);
    expect(core.muted).toBe(false);
  });

  test.each([false, true])('the mute button says what it will do (during an ad: %p)', (ad) => {
    const { core, q } = makePlayer();
    if (ad) getOverlayManager(core).activate(linearAd({ fullscreenVideoEl: document.createElement('video') }));
    const btn = q<HTMLButtonElement>('.op-controls__mute');
    const state = () => [btn.title, btn.textContent, btn.hasAttribute('aria-pressed')];
    expect(state()).toEqual(['Mute', 'Mute', false]);
    btn.click();
    expect(state()).toEqual(['Unmute', 'Unmute', false]);
    btn.click();
    expect(state()).toEqual(['Mute', 'Mute', false]);
  });

  test('shows the starting volume before any media event', () => {
    const { q } = makePlayer({ startVolume: 0.3 });
    expect(q<HTMLInputElement>('.op-controls__volume--input').value).toBe('0.3');
    expect(q('.op-controls__volume').getAttribute('aria-valuenow')).toBe('30');

    document.body.innerHTML = '';
    const muted = makePlayer({ startVolume: 0 });
    expect(muted.q('.op-controls__mute').title).toBe('Unmute');
    expect(muted.q<HTMLInputElement>('.op-controls__volume--input').value).toBe('0');
  });
});

describe('fullscreen', () => {
  test('keeps the width and height options, also after leaving fullscreen', () => {
    const { wrapper } = makePlayer({ width: 300, height: '50%' });
    const size = () => [wrapper.style.width, wrapper.style.getPropertyPriority('width'), wrapper.style.height];
    expect(size()).toEqual(['300px', 'important', '50%']);
    setFullscreen(wrapper);
    expect(size()).toEqual(['100%', '', '100%']);
    setFullscreen(null);
    expect(size()).toEqual(['300px', 'important', '50%']);
  });

  test('uses the video where nothing else can go fullscreen (iPhone)', () => {
    const { core, q, press } = makePlayer();
    const enter = jest.fn();
    (core.media as VendorVideo).webkitEnterFullscreen = enter;
    q('.op-controls__fullscreen').click();
    press('f');
    expect(enter).toHaveBeenCalledTimes(2);
  });

  test('is not offered where the content cannot go fullscreen (YouTube on iPhone)', async () => {
    const { core, q } = makePlayer();
    const media = core.media as VendorVideo;
    media.webkitEnterFullscreen = jest.fn();
    const shown = () => q('.op-controls__fullscreen').style.display !== 'none';
    const load = async (surface: MediaSurface) => {
      (core as unknown as { activeSurface: MediaSurface }).activeSurface = surface;
      core.events.emit('loadstart');
      await Promise.resolve();
    };
    const native = core.surface;
    await load(native);
    expect(shown()).toBe(true);
    await load({ ...native, element: null } as unknown as MediaSurface);
    expect(shown()).toBe(false);

    // An ad over it is a video of its own.
    const adVideo: VendorVideo = document.createElement('video');
    adVideo.webkitEnterFullscreen = jest.fn();
    getOverlayManager(core).activate(linearAd({ fullscreenVideoEl: adVideo }));
    expect(shown()).toBe(true);
    getOverlayManager(core).deactivate('ads');
    expect(shown()).toBe(false);

    await load(native);
    expect(shown()).toBe(true);
  });

  test('is offered for any content where elements can go fullscreen', () => {
    define(HTMLElement.prototype, 'requestFullscreen', jest.fn());
    try {
      expect(makePlayer().q('.op-controls__fullscreen').style.display).toBe('');
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).requestFullscreen;
    }
  });

  test('a video that cannot go fullscreen yet does not throw', async () => {
    const { core, press } = makePlayer();
    (core.media as VendorVideo).webkitEnterFullscreen = () => {
      throw new Error('InvalidStateError');
    };
    expect(() => press('f')).not.toThrow();
  });

  test('a second player keeps the page marked as fullscreen', () => {
    const { wrapper } = makePlayer();
    makePlayer();
    setFullscreen(wrapper);
    expect(document.body.classList.contains('op-fullscreen__on')).toBe(true);
    setFullscreen(null);
    expect(document.body.classList.contains('op-fullscreen__on')).toBe(false);
  });

  test('announces entering and leaving', () => {
    const { wrapper } = makePlayer();
    const said = () => Array.from(wrapper.querySelectorAll('.op-player__announcer'), (el) => el.textContent).join('');
    setFullscreen(wrapper);
    expect(said()).toBe('Enter Fullscreen');
    setFullscreen(null);
    expect(said()).toBe('Exit Fullscreen');
  });
});

describe('captions', () => {
  const setup = (labels: string[], showing = -1) => {
    const core = makeCore();
    const tracks: FakeTrack[] = labels.map((label, i) => ({
      kind: 'captions',
      label,
      language: '',
      mode: i === showing ? 'showing' : 'disabled',
    }));
    define(core.media, 'textTracks', tracks);
    const button = createCaptionsControl().create(core);
    return { core, tracks, button, modes: () => tracks.map((t) => t.mode) };
  };

  test('turning captions off and on keeps the language', () => {
    const { button, modes } = setup(['English', 'Spanish'], 1);
    button.click();
    expect(modes()).toEqual(['disabled', 'disabled']);
    button.click();
    expect(modes()).toEqual(['disabled', 'showing']);
  });

  test('falls back to the first track when a new source lacks the last one', () => {
    const { tracks, button, modes } = setup(['English', 'Spanish'], 1);
    button.click();
    tracks.pop();
    button.click();
    expect(modes()).toEqual(['showing']);
  });

  test('keeps the language of an ad', async () => {
    const { core, button } = setup([]);
    const adVideo = document.createElement('video');
    const adTracks = ['disabled', 'showing'].map((mode, i) => ({
      kind: 'captions',
      label: `${i}`,
      language: '',
      mode,
    }));
    define(adVideo, 'textTracks', adTracks);
    getOverlayManager(core).activate(linearAd({ fullscreenVideoEl: adVideo }));
    button.click();
    button.click();
    expect(adTracks.map((t) => t.mode)).toEqual(['hidden', 'showing']);
  });

  test('keeps the language of a provider, and subscribes to it once', () => {
    const core = makeCore();
    let active: string | null = 'es';
    let subscriptions = 0;
    setCaptionTrackProvider(core, {
      getTracks: () => ['en', 'es'].map((id) => ({ id, label: id, language: id })),
      getActiveTrack: () => active,
      setTrack: (id) => {
        active = id;
      },
      subscribe: () => {
        subscriptions++;
        return () => subscriptions--;
      },
    });
    const control = createCaptionsControl();
    const button = control.create(core);
    core.events.emit('loadedmetadata');
    core.events.emit('loadedmetadata');
    expect(subscriptions).toBe(1);
    button.click();
    expect(active).toBeNull();
    button.click();
    expect(active).toBe('es');
    control.destroy?.();
    expect(subscriptions).toBe(0);
  });

  test('the button appears when captions are added after load', () => {
    const { core, tracks, button } = setup([]);
    core.events.emit('loadedmetadata');
    expect(button.style.display).toBe('none');
    tracks.push({ kind: 'captions', label: 'English', language: 'en', mode: 'disabled' });
    core.events.emit('texttrack:listchange');
    expect(button.style.display).toBe('');
  });
});

describe('other controls', () => {
  test('a refused seek puts the thumb back while paused', () => {
    const { core, q } = makePlayer({ allowSkip: false });
    const slider = q<HTMLInputElement>('.op-controls__progress--seek');
    slider.value = '80';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(slider.value).toBe('0');
    expect(core.currentTime).toBe(0);
  });

  test('the tooltip stays by the pointer at the end of the bar, wherever the player is', () => {
    const { wrapper, q } = makePlayer();
    const rect = (left: number, width: number) => () => ({ left, width, top: 0, right: left + width }) as DOMRect;
    const progress = q('.op-controls__progress');
    const tooltip = q('.op-controls__tooltip');
    wrapper.getBoundingClientRect = rect(400, 640);
    progress.getBoundingClientRect = rect(405, 630);
    q('.op-controls__progress--seek').getBoundingClientRect = rect(405, 630);
    define(wrapper, 'offsetWidth', 640);
    define(progress, 'offsetWidth', 630);
    define(tooltip, 'offsetWidth', 40);
    const move = new MouseEvent('pointermove', { bubbles: true });
    define(move, 'pageX', 1030);
    progress.dispatchEvent(move);
    expect(tooltip.style.left).toBe('585px');
  });

  test('the seek announcement uses the `of` label', () => {
    const { core, wrapper } = makePlayer({ labels: { seekTo: 'Ir a %s', of: 'de' } });
    core.events.emit('seeked');
    expect(wrapper.textContent).toContain('Ir a 00:00 de 01:40');
  });

  test('the center button follows the surface, not the hidden video of an iframe engine', () => {
    const { core, q } = makePlayer();
    define(core.media, 'paused', true);
    Object.defineProperty(core, 'surface', { configurable: true, get: () => ({ paused: false, ended: false }) });
    core.events.emit('playing');
    core.events.emit('seeked');
    expect(q('.op-player__play').getAttribute('aria-hidden')).toBe('true');
  });

  test('settings hold no listeners for rows nobody can see', () => {
    const core = makeCore();
    const control = createSettingsControl();
    control.create(core);
    const add = jest.spyOn(HTMLButtonElement.prototype, 'addEventListener');
    const mgr = getOverlayManager(core);
    mgr.activate(linearAd({ id: 'ads-ssai' }));
    for (let value = 9; value > 0; value--) mgr.update('ads-ssai', { value });
    expect(add).not.toHaveBeenCalled();
    add.mockRestore();
  });

  test('a destroyed time control leaves no listeners', () => {
    const core = makeCore();
    const before = core.events.listenerCount('timeupdate');
    const control = createTimeControl();
    const el = control.create(core);
    control.destroy?.();
    expect(core.events.listenerCount('timeupdate')).toBe(before);
    const text = nn(el.querySelector<HTMLElement>('.op-controls__current')).innerText;
    getOverlayManager(core).activate(linearAd({ value: 7 }));
    expect(nn(el.querySelector<HTMLElement>('.op-controls__current')).innerText).toBe(text);
  });

  test('toggling a source that failed does not reject', async () => {
    const { core } = makePlayer();
    core.play = () => Promise.reject(new Error('nope'));
    await expect(togglePlayback(core)).resolves.toBeUndefined();
  });

  test('`center` is the middle row, as in the slot keys', () => {
    const { core, q } = makePlayer();
    const el = document.createElement('i');
    const placement: UmdPlacement = { v: 'center', h: 'left' };
    extendControls(core).addElement(el, placement as unknown as Control['placement']);
    expect(q('.op-controls-layer__center').contains(el)).toBe(true);
  });
});
