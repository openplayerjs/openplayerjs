import { EVENT_OPTIONS, isMobile } from '@openplayerjs/core';
import { getSharedAnnouncer, setA11yLabel } from '../a11y';
import { resolveUIConfig } from '../configuration';
import type { Control } from '../control';
import { getActiveMedia } from '../playback';
import { applyVolume, rememberVolume, toggleMute } from '../volume';
import { BaseControl } from './base';

export class VolumeControl extends BaseControl {
  id = 'volume';
  placement: Control['placement'] = { v: 'bottom', h: 'right' };

  protected build(): HTMLElement {
    const core = this.core;
    const labels = resolveUIConfig(core).labels;
    const labelsMap = labels as Record<string, string>;
    const muteLabel = labels.mute;
    const unmuteLabel = labels.unmute;
    const volumeLabel = labels.volume;
    const volumeControlLabel = labels.volumeControl;
    const volumeSliderLabel = labels.volumeSlider;

    const { announce, destroy } = getSharedAnnouncer(this.resolvePlayerRoot());
    this.dispose.add(destroy);
    const fmt = (key: string, value?: string) => {
      const t = labelsMap[key] ?? key;
      return value != null ? t.replace('%s', value) : t;
    };
    let volTimer: ReturnType<typeof setTimeout> | null = null;
    this.dispose.add(() => {
      if (volTimer) clearTimeout(volTimer);
    });

    const wrapper = document.createElement('div');
    wrapper.className = 'op-controls__volume';
    wrapper.tabIndex = 0;
    wrapper.setAttribute('aria-valuemin', '0');
    wrapper.setAttribute('aria-valuemax', '100');
    setA11yLabel(wrapper, volumeControlLabel);
    wrapper.setAttribute('aria-orientation', 'vertical');
    wrapper.setAttribute('role', 'slider');

    const slider = document.createElement('input');
    slider.className = 'op-controls__volume--input';
    slider.tabIndex = -1;
    slider.type = 'range';
    // The range goes first: the browser rounds the value to the range it has at that moment.
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.1';
    setA11yLabel(slider, volumeSliderLabel, { container: wrapper });

    const display = document.createElement('progress');
    display.className = 'op-controls__volume--display';
    display.max = 10;

    wrapper.appendChild(slider);
    wrapper.appendChild(display);

    const btn = document.createElement('button');
    btn.tabIndex = 0;
    btn.type = 'button';
    btn.className = 'op-controls__mute';

    rememberVolume(core, core.volume);

    const formatVolume = (vol: number) => {
      if (vol >= 1) return 1;
      if (vol <= 0) return 0;
      return vol;
    };

    const updateSlider = (vol: number) => {
      const v = formatVolume(vol);
      display.value = v * 10;
      const formattedVol = Math.round(v * 100);
      wrapper.setAttribute('aria-valuenow', `${formattedVol}`);
      wrapper.setAttribute('aria-valuetext', `${volumeLabel}: ${formattedVol}`);
    };

    // The label says what the button does; a pressed state on top of it would contradict it.
    const updateBtn = (vol: number) => {
      const v = formatVolume(vol);
      const muted = v === 0;
      const label = muted ? unmuteLabel : muteLabel;
      btn.classList.toggle('op-controls__mute--muted', muted);
      btn.classList.toggle('op-controls__mute--half', !muted && v <= 0.5);
      btn.title = label;
      setA11yLabel(btn, label);
    };

    /** Shows core's volume; returns it. */
    const refresh = () => {
      const muted = core.muted || core.volume === 0;
      const vol = formatVolume(core.volume);
      const shown = muted ? 0 : vol;

      rememberVolume(core, vol);
      slider.value = shown.toString();
      updateSlider(shown);
      updateBtn(shown);
      return { muted, vol };
    };

    this.listen(
      slider,
      'input',
      (e: Event) => {
        const vol = Number((e.target as HTMLInputElement).value);
        const v = formatVolume(vol);
        // Dragged to silence, there is no volume to go back to: unmuting uses the full one.
        rememberVolume(core, v || 1);
        applyVolume(core, v);

        updateSlider(v);
        updateBtn(v);

        if (volTimer) clearTimeout(volTimer);
        volTimer = setTimeout(() => {
          announce(fmt('volumePercent', String(Math.round(v * 100))));
          volTimer = null;
        }, 400);
      },
      EVENT_OPTIONS
    );

    this.listen(
      btn,
      'click',
      (e: Event) => {
        const me = e as MouseEvent;
        const volume = toggleMute(core);
        refresh();
        if (volTimer) clearTimeout(volTimer);
        volTimer = null;
        announce(fmt('volumePercent', String(Math.round(volume * 100))));
        me.preventDefault();
        me.stopPropagation();
      },
      EVENT_OPTIONS
    );

    // Re-entrancy guard: writing el.volume/el.muted fires a DOM volumechange which
    // bridges back to core.events, re-triggering this handler. The ads plugin also
    // writes core.volume/core.muted from its own volumechange listener on the ad
    // video element, creating a cross-handler loop. The flag breaks the cycle.
    let syncingVolume = false;

    const syncActiveMedia = (muted: boolean, vol: number) => {
      if (syncingVolume) return;
      const el = getActiveMedia(core);
      if (!el || el === core.surface) return;
      syncingVolume = true;
      try {
        if (el.muted !== muted) el.muted = muted;
        if (!muted && el.volume !== vol) el.volume = vol;
      } catch {
        // ignore
      } finally {
        syncingVolume = false;
      }
    };

    this.onPlayer('loadedmetadata', () => {
      const { muted, vol } = refresh();
      syncActiveMedia(muted, vol);
    });

    this.onPlayer('volumechange', () => {
      if (syncingVolume) return;
      const { muted, vol } = refresh();
      syncActiveMedia(muted, vol);
    });

    refresh();

    const container = document.createElement('div');
    container.className = 'op-controls__volume--container';
    container.appendChild(btn);
    container.appendChild(wrapper);

    return container;
  }
}

export default function createVolumeControl(placement?: Control['placement']): Control | null {
  if (isMobile()) return null;
  const ctrl = new VolumeControl();
  if (placement) ctrl.placement = placement;
  return ctrl;
}
