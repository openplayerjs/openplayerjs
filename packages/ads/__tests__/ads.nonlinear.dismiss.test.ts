/** @jest-environment jsdom */

import type { Core, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, Lease, StateManager } from '@openplayerjs/core';
import { AdsPlugin } from '../src/ads';

const nonLinearXml = (minSuggestedDuration: string) => `<?xml version="1.0" encoding="UTF-8"?>
<VAST version="3.0">
  <Ad id="1"><InLine><Creatives><Creative><NonLinearAds>
    <NonLinear width="480" height="70" minSuggestedDuration="${minSuggestedDuration}">
      <StaticResource creativeType="image/png">https://example.com/overlay.png</StaticResource>
    </NonLinear>
  </NonLinearAds></Creative></Creatives></InLine></Ad>
</VAST>`;

function setup(config: { nonLinearMaxDuration?: number } = {}) {
  const bus = new EventBus();
  const media = document.createElement('video');
  document.body.appendChild(media);
  const dispose = new DisposableStore();
  const ctx: PluginContext = {
    core: { media } as unknown as Core,
    events: bus,
    state: new StateManager('playing'),
    leases: new Lease(),
    dispose,
    add: (d) => dispose.add(d),
    on: (event, cb) => dispose.add(bus.on(event, cb)),
    listen: (target, type, handler, options) => dispose.addEventListener(target, type, handler, options),
  };
  const plugin = new AdsPlugin({ allowNativeControls: true, breaks: [], ...config });
  plugin.setup(ctx);
  const ended: number[] = [];
  bus.on('ads:ad:end', ({ index }) => ended.push(index));
  return { plugin, ended };
}

const overlayShown = () => !!document.querySelector('.op-ads__nonlinear-item');

beforeEach(() => jest.useFakeTimers());

afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

describe('non-linear ad dismissal', () => {
  test('stays up for the duration the tag suggests', async () => {
    const { plugin, ended } = setup();
    await plugin.playAdsFromXml(nonLinearXml('00:00:05'));
    expect(overlayShown()).toBe(true);

    await jest.advanceTimersByTimeAsync(4_000);
    expect(ended).toEqual([]);

    await jest.advanceTimersByTimeAsync(1_500);
    expect(ended).toEqual([0]);
    expect(overlayShown()).toBe(false);
  });

  test('is taken down after 30 seconds by default, whatever the tag suggests', async () => {
    const { plugin, ended } = setup();
    await plugin.playAdsFromXml(nonLinearXml('00:10:00'));

    await jest.advanceTimersByTimeAsync(29_000);
    expect(ended).toEqual([]);
    expect(overlayShown()).toBe(true);

    await jest.advanceTimersByTimeAsync(1_500);
    expect(ended).toEqual([0]);
    expect(overlayShown()).toBe(false);
  });

  test('nonLinearMaxDuration lets a longer suggested duration through', async () => {
    const { plugin, ended } = setup({ nonLinearMaxDuration: 120 });
    await plugin.playAdsFromXml(nonLinearXml('00:01:00'));

    await jest.advanceTimersByTimeAsync(59_000);
    expect(ended).toEqual([]);

    await jest.advanceTimersByTimeAsync(1_500);
    expect(ended).toEqual([0]);
  });
});
