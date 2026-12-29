/** @jest-environment jsdom */

import { Core } from '../src/core';
import type { MediaEngineContext } from '../src/core/media';
import type { IframeMediaAdapter } from '../src/engines/iframe';
import { IframeMediaSurface } from '../src/engines/iframe';

const A = 'https://example.com/a.mp4';
const B = 'https://example.com/b.mp4';

// Attaches without ever becoming ready; the test emits what it needs.
class RecordingEngine {
  name = 'recording-engine';
  version = '0';
  capabilities = ['media-engine'];
  priority = 100;
  attached: string[] = [];
  canPlay() {
    return true;
  }
  attach(ctx: MediaEngineContext) {
    this.attached.push(ctx.activeSource!.src);
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  detach() {}
}

function makeMedia(src?: string): HTMLVideoElement {
  const media = document.createElement('video');
  if (src) media.src = src;
  document.body.appendChild(media);
  return media;
}

const canPlayType = () => HTMLMediaElement.prototype.canPlayType as jest.Mock;

describe('Core loading', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    canPlayType().mockReturnValue('probably');
  });

  test('play() reaches the engine again after a blocked attempt while loading', async () => {
    const media = makeMedia(A);
    media.preload = 'none';
    const p = new Core(media);
    await Promise.resolve();

    const play = media.play as jest.Mock;
    play.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    p.play().catch(() => undefined);
    await Promise.resolve();
    void p.play();
    expect(play).toHaveBeenCalledTimes(2);
  });

  test('pause() while loading calls off an earlier play()', async () => {
    const media = makeMedia(A);
    const p = new Core(media);
    await Promise.resolve();

    void p.play();
    p.pause();
    expect(p.state.current).toBe('loading');
    expect(media.pause).toHaveBeenCalledTimes(1);
  });

  test('src set right after construction wins over the markup', async () => {
    const engine = new RecordingEngine();
    const p = new Core(makeMedia(A), { plugins: [engine] });
    p.src = B;
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.attached).toEqual([B]);
  });

  test.each([
    ['autoload', A, undefined],
    ['src', undefined, B],
  ])('destroy() cancels a queued load (%s)', async (_name, markup, src) => {
    const engine = new RecordingEngine();
    const media = makeMedia(markup);
    const p = new Core(media, { plugins: [engine] });
    if (src) p.src = src;
    p.destroy();
    await Promise.resolve();
    expect(engine.attached).toEqual([]);
    expect(media.getAttribute('src')).toBe(markup ?? null);
  });

  test.each([
    ['autoload', A, undefined],
    ['src', undefined, B],
  ])('reports an error when no engine can play the source (%s)', async (_name, markup, src) => {
    canPlayType().mockReturnValue('');
    const p = new Core(makeMedia(markup));
    const onError = jest.fn();
    p.on('error', onError);
    if (src) p.src = src;
    await Promise.resolve();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(p.state.current).toBe('error');
    await expect(p.play()).rejects.toThrow('No compatible media engine found');
  });

  test('an engine registered after a failed load can still play the source', async () => {
    canPlayType().mockReturnValue('');
    const p = new Core(makeMedia(A));
    await Promise.resolve();
    expect(p.state.current).toBe('error');

    const engine = new RecordingEngine();
    p.registerPlugin(engine);
    const playing = p.play();
    expect(engine.attached).toEqual([A]);
    p.events.emit('loadedmetadata');
    await expect(playing).resolves.toBeUndefined();
  });

  test('a play() pending when src changes settles with the new source', async () => {
    const p = new Core(makeMedia(A), { plugins: [new RecordingEngine()] });
    await Promise.resolve();
    const playing = p.play();
    p.src = B;
    await Promise.resolve();
    p.events.emit('loadedmetadata');
    await expect(playing).resolves.toBeUndefined();
  }, 1000);

  test('determineAutoplaySupport() leaves running playback alone', async () => {
    const media = makeMedia(A);
    const p = new Core(media);
    await Promise.resolve();
    p.events.emit('loadedmetadata');
    Object.defineProperty(media, 'paused', { value: false, configurable: true });

    await expect(p.determineAutoplaySupport()).resolves.toEqual({ autoplay: true, muted: false });
    expect(media.pause).not.toHaveBeenCalled();
  });

  test('initial volume, mute, rate and position all reach a surface that reports changes at once', async () => {
    const adapter = {
      on: jest.fn(),
      off: jest.fn(),
      setVolume: jest.fn(),
      mute: jest.fn(),
      unmute: jest.fn(),
      setPlaybackRate: jest.fn(),
      seekTo: jest.fn(),
    };
    const surface = new IframeMediaSurface(adapter as unknown as IframeMediaAdapter);
    const engine = new RecordingEngine();
    engine.attach = (ctx) => {
      ctx.setSurface(surface);
      surface.on('volumechange', () => ctx.events.emit('volumechange'));
      surface.on('ratechange', () => ctx.events.emit('ratechange'));
      ctx.events.on('cmd:setVolume', (v) => (surface.volume = v));
      ctx.events.on('cmd:setMuted', (m) => (surface.muted = m));
      ctx.events.on('cmd:setRate', (r) => (surface.playbackRate = r));
      ctx.events.on('cmd:seek', (t) => (surface.currentTime = t));
    };
    new Core(makeMedia(A), { startTime: 30, startVolume: 0, startPlaybackRate: 1.5, plugins: [engine] });
    await Promise.resolve();

    expect(adapter.setVolume).toHaveBeenLastCalledWith(0);
    expect(adapter.mute).toHaveBeenCalledTimes(1);
    expect(adapter.setPlaybackRate).toHaveBeenLastCalledWith(1.5);
    expect(adapter.seekTo).toHaveBeenCalledWith(30);
  });
});
