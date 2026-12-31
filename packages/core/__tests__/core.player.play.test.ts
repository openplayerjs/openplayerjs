/** @jest-environment jsdom */

import { Core } from '../src/core';
import type { MediaEngineContext } from '../src/core/media';
import { BaseMediaEngine } from '../src/engines/base';
import type { IframeMediaAdapter } from '../src/engines/iframe';
import { IframeMediaSurface } from '../src/engines/iframe';

const A = 'https://example.com/a.mp4';
const B = 'https://example.com/b.mp4';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** How a promise stands once pending microtasks have run. */
async function outcome(promise: Promise<unknown>): Promise<string> {
  let result = 'pending';
  promise.then(
    () => (result = 'resolved'),
    (e: unknown) => (result = `rejected: ${e instanceof Error ? e.name : String(e)}`)
  );
  await flush();
  return result;
}

const makeCore = async (preload = '') => {
  const media = document.createElement('video');
  media.src = A;
  if (preload) media.preload = preload as HTMLMediaElement['preload'];
  document.body.appendChild(media);
  const core = new Core(media, { plugins: [] });
  await flush();
  return { core, media, play: media.play as jest.Mock };
};

const domError = (name: string) => Object.assign(new Error(name), { name });

describe('Core playback requests', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  describe('play()', () => {
    test('rejects when the browser blocks playback', async () => {
      const { core, play } = await makeCore();
      core.events.emit('loadedmetadata');
      play.mockRejectedValueOnce(domError('NotAllowedError'));
      expect(await outcome(core.play())).toBe('rejected: NotAllowedError');
      expect(await outcome(core.play())).toBe('resolved');
    });

    test('rejects at once when blocked before the metadata, which may never come', async () => {
      const { core, play } = await makeCore('none');
      play.mockRejectedValueOnce(domError('NotAllowedError'));
      expect(await outcome(core.play())).toBe('rejected: NotAllowedError');
    });

    test('waits until the media plays', async () => {
      const { core, play } = await makeCore();
      core.events.emit('loadedmetadata');
      let start: () => void = () => undefined;
      play.mockReturnValueOnce(new Promise<void>((resolve) => (start = resolve)));
      const playing = core.play();
      expect(await outcome(playing)).toBe('pending');
      start();
      expect(await outcome(playing)).toBe('resolved');
    });

    test('does not reject when a pause or a new source interrupts it', async () => {
      const { core, play } = await makeCore();
      core.events.emit('loadedmetadata');
      play.mockRejectedValueOnce(domError('AbortError'));
      expect(await outcome(core.play())).toBe('resolved');
    });

    test('is not answered by an earlier request that core made itself', async () => {
      const { core, play } = await makeCore();
      core.events.emit('loadedmetadata');
      play.mockRejectedValueOnce(domError('NotAllowedError'));
      core.emit('cmd:play');
      core.leases.acquire('playback', 'ads'); // the engine leaves the next one alone
      expect(await outcome(core.play())).toBe('resolved');
    });

    test('rejects when the provider throws', async () => {
      class ThrowingEngine extends BaseMediaEngine {
        name = 'throwing-engine';
        version = '0';
        capabilities = ['media-engine'];
        priority = 100;
        canPlay() {
          return true;
        }
        attach(ctx: MediaEngineContext) {
          const noop = () => undefined;
          const adapter = {
            on: noop,
            setVolume: noop,
            unmute: noop,
            setPlaybackRate: noop,
            play: () => {
              throw domError('ProviderError');
            },
          } as unknown as IframeMediaAdapter;
          ctx.setSurface(new IframeMediaSurface(adapter));
          this.bindCommands(ctx);
        }
        detach() {
          this.unbindCommands();
        }
      }
      const media = document.createElement('video');
      media.src = A;
      const core = new Core(media, { plugins: [new ThrowingEngine()] });
      await flush();
      core.events.emit('loadedmetadata');
      expect(await outcome(core.play())).toBe('rejected: ProviderError');
    });
  });

  describe('whenReady()', () => {
    test.each([
      ['waiting', ['waiting']],
      ['pause', ['waiting', 'pause']],
    ] as const)('is not resolved by a %s that comes before the metadata', async (_name, events) => {
      const { core } = await makeCore();
      void core.play();
      events.forEach((event) => core.events.emit(event));
      expect(core.state.current).toBe('loading');
      const ready = core.whenReady();
      expect(await outcome(ready)).toBe('pending');
      core.events.emit('loadedmetadata');
      expect(await outcome(ready)).toBe('resolved');
    });

    test('waiting and pause still set the state once loaded', async () => {
      const { core } = await makeCore();
      core.events.emit('loadedmetadata');
      core.events.emit('waiting');
      expect(core.state.current).toBe('waiting');
      core.events.emit('pause');
      expect(core.state.current).toBe('paused');
    });
  });

  describe('determineAutoplaySupport() with preload="none"', () => {
    test('answers without loading the media or playing it', async () => {
      const { core, media } = await makeCore('none');
      const ownPlay = jest.fn(() => Promise.resolve());
      media.play = ownPlay;
      let result: unknown;
      void core.determineAutoplaySupport().then((r) => (result = r));
      await flush();
      expect(result).toEqual({ autoplay: true, muted: false });
      expect(ownPlay).not.toHaveBeenCalled();
      expect(media.preload).toBe('none');
    });

    test('probes the media itself once that has loaded', async () => {
      const { core, media } = await makeCore('none');
      const ownPlay = jest.fn(() => Promise.resolve());
      media.play = ownPlay;
      core.events.emit('loadedmetadata');
      await core.determineAutoplaySupport();
      expect(ownPlay).toHaveBeenCalledTimes(1);
    });
  });

  describe('clearing src', () => {
    test.each([undefined, ''])('%p unloads the media', async (empty) => {
      const { core, media } = await makeCore();
      core.src = B;
      await flush();
      core.events.emit('loadedmetadata');
      core.events.emit('playing');
      core.currentTime = 5;
      const onSource = jest.fn();
      const onError = jest.fn();
      core.on('source:set', onSource);
      core.on('error', onError);

      core.src = empty;
      await flush();
      expect(media.getAttribute('src')).toBeNull();
      expect(core.state.current).toBe('idle');
      expect(core.currentTime).toBe(0);
      expect(core.duration).toBeNaN();
      expect(onSource).toHaveBeenCalledWith('');
      expect(onError).not.toHaveBeenCalled();
      expect(await outcome(core.play())).toContain('rejected');

      core.src = A;
      await flush();
      expect(media.src).toBe(A);
    });

    test('right after setting one loads nothing', async () => {
      const media = document.createElement('video');
      const core = new Core(media, { plugins: [] });
      const onError = jest.fn();
      core.on('error', onError);
      core.src = A;
      core.src = undefined;
      await flush();
      expect(media.getAttribute('src')).toBeNull();
      expect(onError).not.toHaveBeenCalled();
    });

    test('before anything has loaded leaves the markup and the start position alone', async () => {
      const media = document.createElement('video');
      media.src = A;
      const core = new Core(media, { plugins: [], startTime: 30 });
      core.src = undefined;
      await flush();
      expect(core.state.current).toBe('loading');
      expect(core.currentTime).toBe(30);
    });
  });
});

describe('startTime with a source set on the player', () => {
  const setup = (markup = '') => {
    const media = document.createElement('video');
    if (markup) media.src = markup;
    const core = new Core(media, { plugins: [], startTime: 30 });
    const seeks: number[] = [];
    core.on('cmd:seek', (time) => seeks.push(time));
    return { core, seeks };
  };

  test.each(['', A])('applies when it is set right after the player is created (markup: "%s")', async (markup) => {
    const { core, seeks } = setup(markup);
    core.src = B;
    expect(core.currentTime).toBe(30);
    await flush();
    expect(seeks).toEqual([30]);
  });

  test('applies when it is set later, or changed before it has loaded', async () => {
    const { core, seeks } = setup();
    await flush();
    core.src = A;
    core.src = B;
    await flush();
    expect(seeks).toEqual([30]);
  });

  test('does not apply to the sources after the first', async () => {
    const { core, seeks } = setup();
    core.src = A;
    await flush();
    core.src = B;
    await flush();
    core.src = '';
    core.src = A;
    await flush();
    expect(core.currentTime).toBe(0);
    expect(seeks).toEqual([30]);
  });

  test('the position of what the page was playing is not carried over', async () => {
    const media = document.createElement('video');
    Object.defineProperty(media, 'currentTime', { value: 50, writable: true, configurable: true });
    const core = new Core(media, { plugins: [] });
    core.src = B;
    expect(core.currentTime).toBe(0);
  });
});
