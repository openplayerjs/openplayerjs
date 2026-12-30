import type { Core, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, Lease, StateManager } from '@openplayerjs/core';
import { AdsPlugin } from '../../src/ads';
import type { AdsPluginConfig } from '../../src/types';

export const flush = async (times = 80) => {
  for (let i = 0; i < times; i++) await Promise.resolve();
  if (imagesLoad) for (const img of adImages()) img.dispatchEvent(new Event('load'));
};

/** Images of non-linear ads load by the end of a `flush()`, unless a test sees to that itself. */
let imagesLoad = true;
export const holdImages = (held: boolean) => void (imagesLoad = !held);
export const adImages = () => document.querySelectorAll<HTMLImageElement>('.op-ads__nonlinear-item > img');

/** The linear ad on screen, if any. */
export const adVideo = () => document.querySelector<HTMLVideoElement>('video.op-ads__media');

/** An AdsPlugin on a real event bus and lease, with every emitted event recorded. */
export function setupAds(config: AdsPluginConfig, core: { userInteracted?: boolean; getPlugin?: () => unknown } = {}) {
  document.body.innerHTML = '';
  const media = document.createElement('video');
  document.body.appendChild(media);
  const bus = new EventBus();
  const seen: [string, unknown][] = [];
  const emit = bus.emit.bind(bus) as (event: string, payload?: unknown) => void;
  bus.emit = ((event: string, payload?: unknown) => {
    seen.push([event, payload]);
    emit(event, payload);
  }) as typeof bus.emit;
  const dispose = new DisposableStore();
  const ctx: PluginContext = {
    core: { media, muted: false, volume: 1, userInteracted: false, ...core } as unknown as Core,
    events: bus,
    state: new StateManager('playing'),
    leases: new Lease(),
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  const plugin = new AdsPlugin(config);
  plugin.setup(ctx);

  return {
    plugin,
    bus,
    media,
    ctx,
    names: () => seen.map(([event]) => event),
    payloads: (event: string) => seen.filter(([e]) => e === event).map(([, payload]) => payload),
    commands: () => seen.map(([event]) => event).filter((event) => event === 'cmd:play' || event === 'cmd:pause'),
    clear: () => (seen.length = 0),
    /** The content reaches `time`. */
    contentAt: async (time: number) => {
      media.currentTime = time;
      media.dispatchEvent(new Event('timeupdate'));
      await flush();
    },
    endContent: async (time = 60) => {
      media.currentTime = time;
      media.dispatchEvent(new Event('ended'));
      await flush();
    },
    /** Plays the ad on screen to its end; false when there is none. */
    endAd: async () => {
      const ad = adVideo();
      ad?.dispatchEvent(new Event('ended'));
      await flush();
      return !!ad;
    },
  };
}

export const linearVast = (fileURL = 'https://ads.test/ad.mp4', creative: Record<string, unknown> = {}) => ({
  ads: [
    {
      id: 'linear-ad',
      creatives: [{ type: 'linear', mediaFiles: [{ type: 'video/mp4', fileURL, width: 640 }], ...creative }],
    },
  ],
});

export const nonLinearVast = () => ({
  ads: [
    {
      id: 'banner-ad',
      creatives: [
        { type: 'nonlinear', variations: [{ staticResource: 'https://ads.test/b.png', minSuggestedDuration: 10 }] },
      ],
    },
  ],
});
