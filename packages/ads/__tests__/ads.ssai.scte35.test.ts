/** @jest-environment jsdom */

/**
 * SsaiAdStrategy with SCTE-35 laid out as the standard defines it: real payloads, time_signal
 * segmentation breaks, cancels, seeks, source changes and the player overlay.
 */

import type { Core, Lease, PluginContext } from '@openplayerjs/core';
import { DisposableStore, EventBus, StateManager, getOverlayManager } from '@openplayerjs/core';

import { SsaiAdStrategy } from '../src/strategies/ssai';
import type { AdLifecycleEvent } from '../src/types';
import { SPEC_SPLICE_INSERT_B64, spliceInsert, timeSignal, toHex } from './mocks/scte35';

type FakeTrack = EventTarget & { kind: string; mode: string; activeCues: TextTrackCue[] | null };
type FakeMedia = EventTarget & { currentTime: number; src: string; textTracks: FakeTrack[] & EventTarget };

function makeMedia(): { media: FakeMedia; track: FakeTrack } {
  const track = Object.assign(new EventTarget(), { kind: 'metadata', mode: 'disabled', activeCues: null });
  const list = Object.assign([track], {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  }) as unknown as FakeTrack[] & EventTarget;
  const media = Object.assign(new EventTarget(), {
    currentTime: 0,
    src: 'https://example.com/live.m3u8',
    textTracks: list,
  });
  return { media, track };
}

function makeStrategy(config: Parameters<SsaiAdStrategy['init']>[1] = {}) {
  const { media, track } = makeMedia();
  const bus = new EventBus();
  const dispose = new DisposableStore();
  const core = { media } as unknown as Core;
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
  const sink = jest.fn<void, [AdLifecycleEvent]>();
  const strategy = new SsaiAdStrategy();
  strategy.init(ctx, { ssai: { eventSink: sink }, ...config });

  const log: string[] = [];
  for (const e of [
    'ads:break:start',
    'ads:break:end',
    'ads:ad:start',
    'ads:ad:end',
    'ads:impression',
    'ads:allAdsCompleted',
  ] as const) {
    bus.on(e, () => log.push(e.slice(4)));
  }
  const quartiles: number[] = [];
  bus.on('ads:quartile', (p) => quartiles.push(p.quartile));

  const cues = (...active: TextTrackCue[]) => {
    track.activeCues = active;
    track.dispatchEvent(new Event('cuechange'));
  };
  const time = (t: number, event: 'timeupdate' | 'seeking' | 'seeked' = 'timeupdate') => {
    media.currentTime = t;
    media.dispatchEvent(new Event(event));
  };
  return { strategy, bus, core, media, sink, log, quartiles, cues, time };
}

function cue(id: string, start: number, end: number, props: Record<string, unknown>): TextTrackCue {
  return { id, startTime: start, endTime: end, ...props } as unknown as TextTrackCue;
}

const dateRange = (id: string, key: string, data: ArrayBuffer | string, start = 10, end = 40) =>
  cue(id, start, end, { value: { key, data } });
const id3 = (id: string, data: Uint8Array, start = 10) => cue(id, start, start, { data: data.slice().buffer });

describe('SSAI — real SCTE-35 payloads', () => {
  test('a DATERANGE SCTE35-OUT carrying the standard splice_insert sample opens a break', () => {
    const t = makeStrategy();
    const bytes = Uint8Array.from(atob(SPEC_SPLICE_INSERT_B64), (c) => c.charCodeAt(0));
    t.cues(dateRange('dr-1', 'SCTE35-OUT', bytes.slice().buffer));
    expect(t.log).toEqual(['break:start', 'ad:start', 'impression']);
  });

  test('the legacy hex attribute form opens a break too', () => {
    const t = makeStrategy();
    t.cues(cue('dr-hex', 10, 40, { attr: { 'SCTE35-OUT': toHex(spliceInsert({ eventId: 3 })) } }));
    expect(t.log[0]).toBe('break:start');
  });

  test('an ID3 IN closes the OUT with the same splice_event_id, whatever the cue ids', () => {
    const t = makeStrategy();
    t.cues(id3('out-cue', spliceInsert({ eventId: 42, durationTicks: 30 * 90_000 })));
    t.cues(id3('another-cue', spliceInsert({ eventId: 42, outOfNetwork: false }), 40));
    expect(t.log).toEqual(['break:start', 'ad:start', 'impression', 'ad:end', 'break:end', 'allAdsCompleted']);
    expect(t.sink.mock.calls.map(([e]) => e.type)).toEqual(['impression', 'complete']);
  });

  test('a SCTE35-OUT DATERANGE with a time_signal opens a break', () => {
    const t = makeStrategy();
    t.cues(dateRange('dr-ts', 'SCTE35-OUT', timeSignal([{ eventId: 5, typeId: 0x34 }]).slice().buffer));
    expect(t.log[0]).toBe('break:start');
  });

  test('SCTE35-CMD is decoded and applied', () => {
    const t = makeStrategy();
    t.cues(dateRange('dr-cmd', 'SCTE35-CMD', timeSignal([{ eventId: 6, typeId: 0x34 }]).slice().buffer));
    t.cues(dateRange('dr-cmd-end', 'SCTE35-CMD', timeSignal([{ eventId: 6, typeId: 0x35 }]).slice().buffer));
    expect(t.log).toEqual(['break:start', 'break:end', 'allAdsCompleted']);
  });
});

describe('SSAI — time_signal segmentation', () => {
  test('a placement opportunity with two provider ads', () => {
    const t = makeStrategy();
    t.cues(id3('po', timeSignal([{ eventId: 1, typeId: 0x34, durationTicks: 60 * 90_000 }]), 0));
    t.cues(id3('ad1', timeSignal([{ eventId: 2, typeId: 0x30 }]), 0));
    t.cues(id3('ad1-end', timeSignal([{ eventId: 2, typeId: 0x31 }]), 30));
    t.cues(id3('ad2', timeSignal([{ eventId: 3, typeId: 0x30 }]), 30));
    t.cues(id3('po-end', timeSignal([{ eventId: 1, typeId: 0x35 }]), 60));
    expect(t.log).toEqual([
      'break:start',
      'ad:start',
      'impression',
      'ad:end',
      'ad:start',
      'impression',
      'ad:end',
      'break:end',
      'allAdsCompleted',
    ]);
  });

  test('the segmentation duration drives quartiles', () => {
    const t = makeStrategy();
    t.cues(id3('po', timeSignal([{ eventId: 1, typeId: 0x34, durationTicks: 40 * 90_000 }]), 0));
    for (const s of [10, 20, 30, 40]) t.time(s);
    expect(t.quartiles).toEqual([25, 50, 75, 100]);
    expect(t.log.slice(-2)).toEqual(['break:end', 'allAdsCompleted']);
  });

  test('non-ad segmentation types are ignored', () => {
    const t = makeStrategy();
    t.cues(id3('prog', timeSignal([{ eventId: 1, typeId: 0x10 }])));
    expect(t.log).toEqual([]);
  });
});

describe('SSAI — quartiles of a break its IN cue ends', () => {
  const open = (end = 50) => {
    const t = makeStrategy();
    const out = dateRange('b', 'SCTE35-OUT', 'not-decodable', 10, end);
    t.cues(out);
    /** The IN cue comes first, as in browsers: `timeupdate` is rarer. */
    const back = (at: number) => {
      t.media.currentTime = at;
      t.cues(dateRange('b-in', 'SCTE35-IN', 'not-decodable', at, Infinity));
      t.time(at);
    };
    return { ...t, back };
  };

  test('100 is reported, once, before the break ends', () => {
    const t = open();
    const order: string[] = [];
    t.bus.on('ads:quartile', (p) => order.push(`${p.quartile}`));
    t.bus.on('ads:break:end', () => order.push('end'));
    for (const s of [20, 30, 49.8]) t.time(s);
    t.back(50.02);
    expect(order).toEqual(['25', '50', '75', '100', 'end']);
    expect(t.log.filter((e) => e === 'allAdsCompleted')).toHaveLength(1);
    expect(t.sink.mock.calls.map(([e]) => e.type)).toEqual([
      'impression',
      'quartile',
      'quartile',
      'quartile',
      'quartile',
      'complete',
    ]);
  });

  test('an IN slightly before the announced end still counts as 100', () => {
    const t = open();
    t.time(41);
    t.back(49.7);
    expect(t.quartiles).toEqual([25, 50, 75, 100]);
  });

  test('a break the stream returns from early reports only what was played', () => {
    const t = open();
    t.time(20);
    t.back(31);
    expect(t.quartiles).toEqual([25, 50]);
    expect(t.log).toContain('break:end');
  });

  test('an IN reached by seeking past the break reports nothing', () => {
    const t = open();
    t.time(15);
    t.time(120, 'seeking');
    t.back(120);
    t.time(120, 'seeked');
    expect(t.quartiles).toEqual([]);
  });

  test('a break of unknown duration has no quartiles', () => {
    const t = open(Infinity);
    t.time(20);
    t.back(50);
    expect(t.quartiles).toEqual([]);
    expect(t.log).toContain('break:end');
  });
});

describe('SSAI — cancels', () => {
  test('a cancel before the OUT suppresses the break', () => {
    const t = makeStrategy();
    t.cues(id3('cancel', spliceInsert({ eventId: 8, cancelled: true }), 5));
    t.cues(id3('out', spliceInsert({ eventId: 8 })));
    expect(t.log).toEqual([]);
  });

  test('a cancel during a break ends it as skipped', () => {
    const t = makeStrategy();
    t.cues(id3('out', spliceInsert({ eventId: 8 })));
    t.cues(id3('cancel', timeSignal([{ eventId: 8, typeId: 0, cancelled: true }]), 12));
    expect(t.log).toContain('break:end');
    expect(t.log).not.toContain('allAdsCompleted');
    expect(t.sink).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'skip', metadata: { reason: 'cancel' } }));
  });
});

describe('SSAI — seeking', () => {
  const open = () => {
    const t = makeStrategy();
    t.cues(dateRange('b', 'SCTE35-OUT', 'not-decodable', 10, 50));
    return t;
  };

  test('seeking into the middle of a break does not report the quartiles jumped over', () => {
    const t = open();
    t.time(32, 'seeked');
    t.time(32);
    t.time(50);
    expect(t.quartiles).toEqual([75, 100]);
  });

  // Browsers fire timeupdate at the seek target before seeked.
  test('the timeupdate a forward seek fires before seeked does not report the quartiles it jumped', () => {
    const t = open();
    t.time(12);
    t.time(32, 'seeking');
    t.time(32);
    t.time(32, 'seeked');
    t.time(50);
    expect(t.quartiles).toEqual([75, 100]);
  });

  test('the timeupdate a seek past a break fires before seeked does not complete it', () => {
    const t = open();
    t.time(15);
    t.time(120, 'seeking');
    t.time(120);
    t.time(120, 'seeked');
    expect(t.log).not.toContain('allAdsCompleted');
    expect(t.quartiles).toEqual([]);
    expect(t.sink).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'skip', metadata: { reason: 'seek' } }));
  });

  test('seeking out of a break ends it unfinished', () => {
    const t = open();
    t.time(15);
    t.time(120, 'seeked');
    expect(t.log).toEqual(['break:start', 'ad:start', 'impression', 'ad:end', 'break:end']);
    expect(t.sink).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'skip', metadata: { reason: 'seek' } }));
  });

  test('seeking back into a finished break is not a new impression', () => {
    const t = open();
    t.time(120, 'seeked');
    t.cues(dateRange('b', 'SCTE35-OUT', 'not-decodable', 10, 50));
    expect(t.log.filter((e) => e === 'break:start')).toHaveLength(1);
  });

  test('ads:timeupdate reports the time within the break', () => {
    const t = open();
    const updates: unknown[] = [];
    t.bus.on('ads:timeupdate', (p) => updates.push(p));
    t.time(20);
    expect(updates).toEqual([{ break: { id: 'b', kind: 'ssai' }, currentTime: 10, remainingTime: 30, duration: 40 }]);
  });
});

describe('SSAI — lifecycle', () => {
  test('source:set ends an open break', () => {
    const t = makeStrategy();
    t.cues(dateRange('b', 'SCTE35-OUT', 'x'));
    t.bus.emit('source:set', { src: 'next.m3u8' } as never);
    expect(t.log).toContain('break:end');
    expect(t.sink).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'skip', metadata: { reason: 'source' } }));
  });

  // Loading a new source drops the seek in progress: no `seeked` comes.
  test('a source set in the middle of a seek has its breaks followed', () => {
    const t = makeStrategy();
    t.time(5, 'seeking');
    t.bus.emit('source:set', 'next.m3u8');
    t.cues(dateRange('b', 'SCTE35-OUT', 'x', 10, 40));
    t.time(25);
    t.time(40);
    expect(t.quartiles).toEqual([25, 50, 75, 100]);
    expect(t.log).toContain('allAdsCompleted');
  });

  test('the overlay shows the break with seeking disabled, and goes away after it', () => {
    const t = makeStrategy({ labels: { advertisement: 'Anuncio' } });
    const mgr = getOverlayManager(t.core);
    t.cues(dateRange('b', 'SCTE35-OUT', 'x', 10, 40));
    expect(mgr.active).toMatchObject({
      id: 'ads-ssai',
      canSeek: false,
      mode: 'countdown',
      label: 'Anuncio',
      duration: 30,
    });
    t.time(25);
    expect(mgr.active?.value).toBe(15);
    t.time(40);
    expect(mgr.active).toBeNull();
  });

  test('destroy removes the overlay', () => {
    const t = makeStrategy();
    t.cues(dateRange('b', 'SCTE35-OUT', 'x'));
    t.strategy.destroy();
    expect(getOverlayManager(t.core).active).toBeNull();
  });
});

describe('SSAI — cues listed again while still active', () => {
  const start = (id: string, eventId: number, typeId: number) =>
    dateRange(id, 'SCTE35-CMD', timeSignal([{ eventId, typeId }]).slice().buffer);

  test('an ad is one impression, however often its cue is listed', () => {
    const t = makeStrategy();
    const break_ = start('po', 1, 0x34);
    const ad1 = start('ad1', 2, 0x30);
    const other = cue('id3', 12, 13, { value: { key: 'TIT2', data: 'x' } });
    t.cues(break_, ad1);
    t.cues(break_, ad1, other);
    t.cues(break_, ad1);
    expect(t.log).toEqual(['break:start', 'ad:start', 'impression']);
  });

  test('the first ad starting and ending again does not touch the second', () => {
    const t = makeStrategy();
    const break_ = start('po', 1, 0x34);
    const ad1 = [start('ad1', 2, 0x30), start('ad1-end', 2, 0x31)];
    t.cues(break_, ad1[0]);
    t.cues(break_, ...ad1);
    t.cues(break_, ...ad1, start('ad2', 3, 0x30));
    t.cues(break_, ...ad1, start('ad2', 3, 0x30));
    expect(t.log.filter((e) => e === 'impression')).toHaveLength(2);
    expect(t.log.filter((e) => e === 'ad:end')).toHaveLength(1);
  });

  test('an ad cue still active after its break ended does not open a break', () => {
    const t = makeStrategy();
    const ad1 = start('ad1', 2, 0x30);
    t.cues(start('po', 1, 0x34), ad1);
    t.cues(ad1, start('po-end', 1, 0x35));
    t.cues(ad1);
    expect(t.log.filter((e) => e === 'break:start')).toHaveLength(1);
  });
});
