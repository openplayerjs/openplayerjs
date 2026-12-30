/** @jest-environment jsdom */

import { Core } from '../src/core';
import { EventBus } from '../src/core/events';
import type { MediaEngineContext } from '../src/core/media';
import type { PlayerPlugin } from '../src/core/plugin';

const A = 'https://example.com/a.mp4';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

class RecordingEngine {
  name = 'recording-engine';
  version = '0';
  capabilities = ['media-engine'];
  priority = 100;
  attached: string[] = [];
  detach = jest.fn();
  onEvent = jest.fn();
  canPlay() {
    return true;
  }
  attach(ctx: MediaEngineContext) {
    this.attached.push(ctx.activeSource!.src);
  }
}

const makePlugin = (parts: Partial<PlayerPlugin>): PlayerPlugin => ({ name: 'plugin', version: '0', ...parts });

const boom = () => {
  throw new Error('boom');
};

describe('Core plugin isolation', () => {
  const originalReportError = window.reportError;
  let reported: jest.Mock;

  const makeCore = async (...plugins: PlayerPlugin[]) => {
    const media = document.createElement('video');
    media.src = A;
    document.body.appendChild(media);
    const core = new Core(media, { plugins });
    await flush();
    return core;
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    reported = jest.fn();
    window.reportError = reported;
  });
  afterEach(() => {
    window.reportError = originalReportError;
  });

  test('a listener that throws is reported and does not keep the others from running', () => {
    const bus = new EventBus();
    const after = jest.fn();
    bus.on('playing', boom);
    bus.on('playing', after);
    expect(() => bus.emit('playing')).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(new Error('boom'));
  });

  test('without reportError(), the error is thrown on its own', () => {
    window.reportError = undefined as unknown as typeof window.reportError;
    const later = jest.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => undefined);
    const bus = new EventBus();
    bus.on('playing', boom);
    expect(() => bus.emit('playing')).not.toThrow();
    const [rethrow] = later.mock.calls[0];
    later.mockRestore();
    expect(rethrow).toThrow('boom');
  });

  test('a plugin listener that throws does not keep the player from becoming ready', async () => {
    const core = await makeCore(
      new RecordingEngine(),
      makePlugin({ setup: ({ on }) => void on('loadedmetadata', boom) })
    );
    const ready = core.whenReady();
    core.events.emit('loadedmetadata');
    expect(core.state.current).toBe('ready');
    await expect(ready).resolves.toBeUndefined();
  });

  test('a plugin whose setup() throws does not keep the player from loading', async () => {
    const engine = new RecordingEngine();
    await makeCore(makePlugin({ setup: boom }), engine);
    expect(engine.attached).toEqual([A]);
    expect(reported).toHaveBeenCalledWith(new Error('boom'));
  });

  test('a plugin whose onEvent() throws does not affect the engine or other plugins', async () => {
    const engine = new RecordingEngine();
    const onEvent = jest.fn();
    const core = await makeCore(engine, makePlugin({ onEvent: boom }), makePlugin({ onEvent }));
    expect(engine.attached).toEqual([A]);
    expect(core.state.current).toBe('loading');
    expect(onEvent).toHaveBeenCalledWith('loadstart', undefined);
  });

  test('a player:destroy listener that throws does not keep the player from being destroyed', async () => {
    const engine = new RecordingEngine();
    const destroy = jest.fn();
    const core = await makeCore(engine, makePlugin({ destroy }));
    core.on('player:destroy', boom);
    expect(() => core.destroy()).not.toThrow();
    expect(engine.detach).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  test('onEvent() hears media events once each, after the listeners, and engines do not', async () => {
    const heard: string[] = [];
    const engine = new RecordingEngine();
    const core = await makeCore(engine, makePlugin({ onEvent: (event) => void heard.push(`plugin ${event}`) }));
    core.on('playing', () => heard.push('listener playing'));
    heard.length = 0;
    core.events.emit('playing');
    core.events.emit('ended');
    core.emit('cmd:pause');
    expect(heard).toEqual(['listener playing', 'plugin playing', 'plugin ended', 'plugin cmd:pause']);
    expect(engine.onEvent).not.toHaveBeenCalled();
  });

  test('destroying twice destroys plugins and announces it once', async () => {
    const destroy = jest.fn();
    const onDestroy = jest.fn();
    const core = await makeCore(makePlugin({ destroy }));
    core.on('player:destroy', onDestroy);
    core.destroy();
    core.on('player:destroy', onDestroy);
    core.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(onDestroy).toHaveBeenCalledTimes(1);
  });
});
