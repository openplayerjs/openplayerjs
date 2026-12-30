/** @jest-environment jsdom */

import { Core } from '../src/core';
import type { MediaEngineContext } from '../src/core/media';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** Feeds the element itself, like hls.js, and leaves it empty. */
class FeedingEngine {
  name = 'feeding-engine';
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
  detach = jest.fn();
}

describe('Core.destroy() and the source of the element', () => {
  let media: HTMLVideoElement;

  const create = async () => {
    const engine = new FeedingEngine();
    const core = new Core(media, { plugins: [engine] });
    await flush();
    return { core, engine };
  };
  const markup = () => Array.from(media.querySelectorAll('source')).map(({ src, type }) => ({ src, type }));

  beforeEach(() => {
    document.body.innerHTML = '';
    media = document.createElement('video');
    media.innerHTML =
      '<source src="https://example.com/a.m3u8" type="application/x-mpegURL"><source src="https://example.com/a.mp4" type="video/mp4">';
    document.body.appendChild(media);
  });

  test('a new player on the same element finds the sources again', async () => {
    const before = markup();
    for (let i = 0; i < 2; i++) {
      const { core, engine } = await create();
      expect(engine.attached).toEqual(['https://example.com/a.m3u8']);
      expect(markup()).toEqual([]);
      core.destroy();
      expect(markup()).toEqual(before);
    }
  });

  test('the source in use is given back, not the one of the markup', async () => {
    const { core } = await create();
    core.src = 'https://example.com/b.m3u8';
    await flush();
    core.destroy();
    expect(markup().map(({ src }) => src)).toEqual(['https://example.com/b.m3u8']);
  });

  test('a cleared source stays cleared', async () => {
    const { core } = await create();
    core.src = '';
    core.destroy();
    expect(markup()).toEqual([]);
  });

  test('markup that was not loaded yet is not doubled', () => {
    const before = markup();
    new Core(media, { plugins: [new FeedingEngine()] }).destroy();
    expect(markup()).toEqual(before);
  });

  test('a native source stays on the element', async () => {
    media.innerHTML = '';
    media.src = 'https://example.com/a.mp4';
    jest.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    const core = new Core(media, { plugins: [] });
    await flush();
    core.destroy();
    expect(media.src).toBe('https://example.com/a.mp4');
    expect(markup()).toEqual([]);
  });
});
