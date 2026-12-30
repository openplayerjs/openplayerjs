/** @jest-environment jsdom */

import { Core } from '../src/core';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(attributes: Partial<Record<'paused' | 'ended' | 'autoplay' | 'error', unknown>> = {}) {
  document.body.innerHTML = '<video><source src="https://example.com/a.mp4" type="video/mp4"></video>';
  const media = document.querySelector('video')!;
  const set = (key: string, value: unknown) =>
    Object.defineProperty(media, key, { value, configurable: true, writable: true });
  Object.entries(attributes).forEach(([key, value]) => set(key, value));
  // As browsers do: loading stops playback and forgets the error.
  const load = jest.fn(() => {
    set('paused', true);
    set('error', null);
  });
  media.load = load;
  return { media, set, load };
}

const commands = (core: Core) => {
  const seen: string[] = [];
  core.on('cmd:play', () => seen.push('play'));
  core.on('cmd:pause', () => seen.push('pause'));
  core.on('cmd:seek', (t) => seen.push(`seek ${t}`));
  return seen;
};

describe('A player created on media that plays already', () => {
  test('goes on from the same position', async () => {
    const { media } = setup({ paused: false });
    media.currentTime = 7;
    const seen = commands(new Core(media, { plugins: [] }));
    await flush();
    expect(seen).toEqual(['seek 7', 'play']);
  });

  test('also when whenReady() loads it, and once with `autoplay`', async () => {
    const waited = new Core(setup({ paused: false }).media, { plugins: [] });
    const seenWaited = commands(waited);
    waited.whenReady().catch(() => {});
    await flush();
    const autoplay = commands(new Core(setup({ paused: false, autoplay: true }).media, { plugins: [] }));
    await flush();
    expect([seenWaited, autoplay]).toEqual([['play'], ['play']]);
  });

  test('`autoplay` also applies to another source set at once', async () => {
    const core = new Core(setup({ paused: false, autoplay: true }).media, { plugins: [] });
    const seen = commands(core);
    core.src = 'https://example.com/b.mp4';
    await flush();
    expect(seen).toEqual(['play']);
  });

  test.each(['play', 'pause'] as const)('%s() right after creation has the last word', async (method) => {
    const core = new Core(setup({ paused: false }).media, { plugins: [] });
    const seen = commands(core);
    core.load();
    void core[method]();
    await flush();
    expect(seen).toEqual([method]);
  });

  test('media that is paused, has ended, or gets another source does not start', async () => {
    const paused = commands(new Core(setup({ paused: true }).media, { plugins: [] }));
    await flush();
    const ended = commands(new Core(setup({ paused: false, ended: true }).media, { plugins: [] }));
    await flush();
    const other = new Core(setup({ paused: false }).media, { plugins: [] });
    const seen = commands(other);
    other.src = 'https://example.com/b.mp4';
    await flush();
    expect([...paused, ...ended, ...seen]).toEqual([]);
  });
});

describe('play() after the source failed', () => {
  const fail = async () => {
    const t = setup({ paused: true });
    const core = new Core(t.media, { plugins: [] });
    await flush();
    core.emit('loadedmetadata');
    core.playbackRate = 1.5;
    t.media.currentTime = 7;
    core.emit('timeupdate');
    t.set('error', { code: 2 });
    core.emit('error', t.media.error);
    expect(core.state.current).toBe('error');
    t.load.mockClear();
    return { ...t, core };
  };

  test('loads it again, within the same task, and goes on where it was', async () => {
    const { core, media, load } = await fail();
    (media.play as jest.Mock).mockClear();
    const played = core.play();
    played.catch(() => {});
    expect(load).toHaveBeenCalled();
    expect(media.play).toHaveBeenCalledTimes(1);
    expect([core.state.current, media.src, media.currentTime, media.playbackRate]).toEqual([
      'loading',
      'https://example.com/a.mp4',
      7,
      1.5,
    ]);
    core.emit('loadedmetadata');
    await expect(played).resolves.toBeUndefined();
  });

  test('rejects and reports the error when it fails again', async () => {
    const { core, set, media } = await fail();
    const errors = jest.fn();
    core.on('error', errors);
    const played = core.play();
    played.catch(() => {});
    set('error', { code: 4 });
    core.emit('error', media.error);
    await expect(played).rejects.toEqual({ code: 4 });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(core.state.current).toBe('error');
  });

  test('an error that did not come from the element does not reload it', async () => {
    const { core, set, load } = await fail();
    set('error', null);
    core.play().catch(() => {});
    expect(load).not.toHaveBeenCalled();
  });
});
