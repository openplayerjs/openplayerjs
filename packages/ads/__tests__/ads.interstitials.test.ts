/** @jest-environment jsdom */

/**
 * HLS Interstitials played by the engine's hls.js, reported by AdsPlugin's InterstitialBridge as ad
 * breaks (`kind: 'interstitial'`). The engine is a duck-typed stub registered as `hls-engine`.
 */

import type { Core, Lease, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, StateManager, getOverlayManager } from '@openplayerjs/core';
import { AdsPlugin } from '../src/ads';
import type {
  AdLifecycleEvent,
  InterstitialProgress,
  InterstitialSignal,
  InterstitialSource,
  ScteSource,
} from '../src/types';

type Engine = InterstitialSource & { name: string; fire(s: InterstitialSignal): void };

function makeEngine(): Engine {
  const engine: Engine = {
    name: 'hls-engine',
    onInterstitial: undefined,
    fire(s) {
      engine.onInterstitial?.(s);
    },
  };
  return engine;
}

function makeCtx(engine?: Engine) {
  const bus = new EventBus();
  const video = document.createElement('video');
  document.body.appendChild(video);
  const dispose = new DisposableStore();
  const plugins: { name: string }[] = [];
  const core = {
    media: video,
    muted: false,
    volume: 1,
    userInteracted: false,
    getPlugin: (name: string) => plugins.find((p) => p.name === name),
  } as unknown as Core;
  if (engine) plugins.push(engine);
  const ctx: PluginContext = {
    core,
    events: bus,
    state: new StateManager('ready'),
    leases: { acquire: () => true, release: () => undefined, owner: () => undefined } as unknown as Lease,
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  return { ctx, bus, video, core, plugins };
}

function record(bus: EventBus) {
  const log: [string, unknown][] = [];
  for (const e of [
    'ads:break:start',
    'ads:break:end',
    'ads:ad:start',
    'ads:ad:end',
    'ads:impression',
    'ads:quartile',
    'ads:allAdsCompleted',
    'ads:error',
  ]) {
    bus.on(e, (p: never) => log.push([e, p]));
  }
  return log;
}

const names = (log: [string, unknown][]) => log.map(([e]) => e);

function start(id = 'ad-1', extra: Partial<Extract<InterstitialSignal, { type: 'start' }>> = {}): InterstitialSignal {
  return {
    type: 'start',
    id,
    startTime: 10,
    duration: 20,
    assetCount: 2,
    restrictions: { skip: false, jump: false },
    ...extra,
  };
}

/** An asset whose position the test moves. */
function asset(id: string, index: number, duration = 10) {
  const pos = { currentTime: 0 };
  const progress = (): InterstitialProgress => ({
    currentTime: pos.currentTime,
    duration,
    breakTime: index * duration + pos.currentTime,
    breakDuration: 20,
  });
  const signal: InterstitialSignal = {
    type: 'asset:start',
    id,
    index,
    assetCount: 2,
    uri: `https://ads.example/${index}.m3u8`,
    progress,
  };
  const end = (): InterstitialSignal => ({ type: 'asset:end', id, index, progress: progress() });
  return { signal, pos, end };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('AdsPlugin — HLS Interstitials', () => {
  test('a played interstitial is a break of ads with impressions and quartiles', () => {
    const engine = makeEngine();
    const { ctx, bus, video } = makeCtx(engine);
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(start());
    const a0 = asset('ad-1', 0);
    engine.fire(a0.signal);
    for (const t of [0.5, 3, 5.5, 8, 10]) {
      a0.pos.currentTime = t;
      video.dispatchEvent(new Event('timeupdate'));
    }
    engine.fire(a0.end());
    engine.fire({ type: 'end', id: 'ad-1' });

    expect(names(log)).toEqual([
      'ads:break:start',
      'ads:ad:start',
      'ads:impression',
      'ads:quartile',
      'ads:quartile',
      'ads:quartile',
      'ads:quartile',
      'ads:ad:end',
      'ads:break:end',
      'ads:allAdsCompleted',
    ]);
    expect(log[0][1]).toEqual({ id: 'ad-1', kind: 'interstitial', at: 10 });
    expect(log[1][1]).toEqual({ break: { id: 'ad-1', kind: 'interstitial' }, index: 0 });
    expect(log.filter(([e]) => e === 'ads:quartile').map(([, p]) => p)).toEqual([
      { breakId: 'ad-1', quartile: 25 },
      { breakId: 'ad-1', quartile: 50 },
      { breakId: 'ad-1', quartile: 75 },
      { breakId: 'ad-1', quartile: 100 },
    ]);
    plugin.destroy();
  });

  test('no impression before the asset plays; an asset cut short is not complete', () => {
    const engine = makeEngine();
    const { ctx, bus, video } = makeCtx(engine);
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(start());
    const a0 = asset('ad-1', 0);
    engine.fire(a0.signal);
    video.dispatchEvent(new Event('timeupdate'));
    expect(names(log)).not.toContain('ads:impression');

    a0.pos.currentTime = 4;
    video.dispatchEvent(new Event('timeupdate'));
    engine.fire(a0.end());
    expect(log.filter(([e]) => e === 'ads:quartile').map(([, p]) => (p as { quartile: number }).quartile)).toEqual([
      25,
    ]);
    plugin.destroy();
  });

  test('the next asset starting ends the previous one; each asset is its own ad', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(start());
    engine.fire(asset('ad-1', 0).signal);
    engine.fire(asset('ad-1', 1).signal);
    engine.fire({ type: 'end', id: 'ad-1' });

    expect(log.filter(([e]) => e === 'ads:ad:start' || e === 'ads:ad:end')).toEqual([
      ['ads:ad:start', { break: { id: 'ad-1', kind: 'interstitial' }, index: 0 }],
      ['ads:ad:end', { break: { id: 'ad-1', kind: 'interstitial' }, index: 0 }],
      ['ads:ad:start', { break: { id: 'ad-1', kind: 'interstitial' }, index: 1 }],
      ['ads:ad:end', { break: { id: 'ad-1', kind: 'interstitial' }, index: 1 }],
    ]);
    plugin.destroy();
  });

  test('a failed asset reports ads:error and ends its ad', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const sink = jest.fn<void, [AdLifecycleEvent]>();
    const plugin = new AdsPlugin({ eventSink: sink });
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(start());
    engine.fire(asset('ad-1', 0).signal);
    engine.fire({ type: 'asset:error', id: 'ad-1', index: 0, message: 'boom' });

    expect(log.slice(2)).toEqual([
      ['ads:error', { reason: 'interstitial', message: 'boom', owner: 'interstitial' }],
      ['ads:ad:end', { break: { id: 'ad-1', kind: 'interstitial' }, index: 0 }],
    ]);
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', breakId: 'ad-1' }));
    plugin.destroy();
  });

  test('the overlay blocks seeking and counts down the break', () => {
    const engine = makeEngine();
    const { ctx, video, core } = makeCtx(engine);
    const plugin = new AdsPlugin({ labels: { advertisement: 'Anuncio' } });
    plugin.setup(ctx);

    engine.fire(start());
    const mgr = getOverlayManager(core);
    expect(mgr.active).toMatchObject({ id: 'ads-interstitial', canSeek: false, label: 'Anuncio', value: 20 });

    const a1 = asset('ad-1', 1);
    engine.fire(a1.signal);
    a1.pos.currentTime = 4;
    video.dispatchEvent(new Event('timeupdate'));
    expect(mgr.active).toMatchObject({ value: 6, duration: 20 });

    engine.fire({ type: 'end', id: 'ad-1' });
    expect(mgr.active).toBeNull();
    plugin.destroy();
  });

  test('source:set and a new interstitial end the open break as skipped', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const sink = jest.fn<void, [AdLifecycleEvent]>();
    const plugin = new AdsPlugin({ eventSink: sink });
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(start('a'));
    engine.fire(start('a'));
    engine.fire(start('b'));
    bus.emit('source:set', 'next.m3u8');

    expect(log.filter(([e]) => e.startsWith('ads:break'))).toEqual([
      ['ads:break:start', { id: 'a', kind: 'interstitial', at: 10 }],
      ['ads:break:end', { id: 'a', kind: 'interstitial', at: 10 }],
      ['ads:break:start', { id: 'b', kind: 'interstitial', at: 10 }],
      ['ads:break:end', { id: 'b', kind: 'interstitial', at: 10 }],
    ]);
    expect(names(log)).not.toContain('ads:allAdsCompleted');
    expect(sink).toHaveBeenCalledWith({ type: 'skip', breakId: 'b', metadata: { reason: 'source' } });
    plugin.destroy();
  });

  test('signals for another interstitial are ignored', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(asset('x', 0).signal);
    engine.fire({ type: 'end', id: 'x' });
    engine.fire(start('a'));
    engine.fire(asset('x', 0).end());
    engine.fire({ type: 'end', id: 'x' });

    expect(names(log)).toEqual(['ads:break:start']);
    plugin.destroy();
  });

  test('works in SSAI mode too', () => {
    const engine = makeEngine();
    const { ctx, bus, video } = makeCtx(engine);
    // jsdom has no TextTrackList events, which the SSAI strategy listens to.
    Object.defineProperty(video, 'textTracks', {
      value: Object.assign(new EventTarget(), { length: 0, [Symbol.iterator]: [][Symbol.iterator] }),
      configurable: true,
    });
    const plugin = new AdsPlugin({ adDelivery: 'ssai' });
    plugin.setup(ctx);
    const log = record(bus);
    engine.fire(start());
    expect(names(log)).toEqual(['ads:break:start']);
    plugin.destroy();
  });

  test('an engine registered after the plugin is bound once registration finishes', async () => {
    const engine = makeEngine();
    const { ctx, bus, plugins } = makeCtx();
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    plugins.push(engine);
    expect(engine.onInterstitial).toBeUndefined();
    await Promise.resolve();
    const log = record(bus);
    engine.fire(start());
    expect(names(log)).toEqual(['ads:break:start']);
    plugin.destroy();
  });

  test('without an HLS engine nothing is bound', async () => {
    const { ctx } = makeCtx();
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    await Promise.resolve();
    expect(() => plugin.destroy()).not.toThrow();
  });

  test('destroy() restores the previous handler and hides the overlay', () => {
    const engine = makeEngine();
    const prev = jest.fn();
    engine.onInterstitial = prev;
    const { ctx, bus, core } = makeCtx(engine);
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(start());
    expect(prev).toHaveBeenCalledTimes(1);
    plugin.destroy();
    expect(engine.onInterstitial).toBe(prev);
    expect(getOverlayManager(core).active).toBeNull();

    engine.fire(start('b'));
    expect(names(log)).toEqual(['ads:break:start']);
  });

  test('a break whose ads all failed is not reported as completed', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const sink = jest.fn<void, [AdLifecycleEvent]>();
    const plugin = new AdsPlugin({ eventSink: sink });
    plugin.setup(ctx);
    const log = record(bus);

    engine.fire(start());
    engine.fire(asset('ad-1', 0).signal);
    engine.fire({ type: 'asset:error', id: 'ad-1', index: 0, message: '404' });
    engine.fire({ type: 'end', id: 'ad-1' });

    expect(names(log)).toEqual(['ads:break:start', 'ads:ad:start', 'ads:error', 'ads:ad:end', 'ads:break:end']);
    expect(sink).toHaveBeenLastCalledWith({ type: 'skip', breakId: 'ad-1', metadata: { reason: 'error' } });
    plugin.destroy();
  });

  test('a break the viewer seeks out of is skipped, not completed', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const sink = jest.fn<void, [AdLifecycleEvent]>();
    const plugin = new AdsPlugin({ eventSink: sink });
    plugin.setup(ctx);
    const log = record(bus);
    engine.fire(start());
    engine.fire({ type: 'end', id: 'ad-1', skipped: true });
    expect(names(log)).toEqual(['ads:break:start', 'ads:break:end']);
    expect(sink).toHaveBeenLastCalledWith({ type: 'skip', breakId: 'ad-1', metadata: { reason: 'skip' } });
    plugin.destroy();
  });

  test('an asset list that fails before its break opens is still an error', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    const log = record(bus);
    engine.fire({ type: 'asset:error', id: 'later', index: -1, message: '404' });
    expect(log).toEqual([['ads:error', { reason: 'interstitial', message: '404', owner: 'interstitial' }]]);
    plugin.destroy();
  });

  test('an asset list that fails while its break waits for it ends the break', () => {
    const engine = makeEngine();
    const { ctx, bus } = makeCtx(engine);
    const plugin = new AdsPlugin({});
    plugin.setup(ctx);
    const log = record(bus);
    engine.fire(start());
    engine.fire({ type: 'asset:error', id: 'ad-1', index: -1, message: '404' });
    engine.fire({ type: 'end', id: 'ad-1' });
    expect(names(log)).toEqual(['ads:break:start', 'ads:error', 'ads:break:end']);
    plugin.destroy();
  });

  test('the ad clock starts no client-side break; a mid-roll due meanwhile plays afterwards', () => {
    const engine = makeEngine();
    const { ctx, video } = makeCtx(engine);
    const source = { type: 'VAST' as const, src: 'https://ads.example/v.xml' };
    const plugin = new AdsPlugin({
      breaks: [
        { id: 'mid', at: 3, source },
        { id: 'post', at: 'postroll', source },
      ],
    });
    plugin.setup(ctx);
    const startBreak = jest.spyOn(plugin, 'startBreak').mockResolvedValue(false);

    engine.fire(start());
    video.currentTime = 3.5;
    video.dispatchEvent(new Event('timeupdate'));
    video.dispatchEvent(new Event('ended'));
    expect(startBreak).not.toHaveBeenCalled();

    engine.fire({ type: 'end', id: 'ad-1' });
    video.dispatchEvent(new Event('seeked')); // hls.js moves the content back to its position
    video.dispatchEvent(new Event('timeupdate'));
    expect(startBreak).toHaveBeenCalledWith(expect.objectContaining({ id: 'mid' }), 'midroll', undefined);
    plugin.destroy();
  });

  test('a SCTE-35 cue due during an interstitial waits for it', async () => {
    const engine = makeEngine();
    const { ctx, video } = makeCtx(engine);
    const scteSource: ScteSource = {};
    const resolveScteUrl = jest.fn(() => null);
    const plugin = new AdsPlugin({ adDelivery: 'hybrid', hybrid: { scteSource, resolveScteUrl } });
    plugin.setup(ctx);
    video.dispatchEvent(new Event('playing'));
    scteSource.onCue?.({ id: 'cue', scte35Out: '', startTime: 2, plannedDuration: 30 });

    engine.fire(start());
    video.currentTime = 3;
    video.dispatchEvent(new Event('timeupdate'));
    expect(resolveScteUrl).not.toHaveBeenCalled();
    engine.fire({ type: 'end', id: 'ad-1' });
    video.dispatchEvent(new Event('timeupdate'));
    expect(resolveScteUrl).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    plugin.destroy();
  });
});
