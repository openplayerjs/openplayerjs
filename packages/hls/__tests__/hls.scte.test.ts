/** @jest-environment jsdom */
/**
 * packages/hls/__tests__/hls.scte.test.ts
 *
 * Tests for SCTE-35 OUT cue detection via HlsMediaEngine.onCue.
 *
 * Covers:
 *  - HlsMediaEngine.onCue fires for #EXT-X-DATERANGE tags with SCTE35-OUT
 *  - Deduplication: the same cue ID is not fired more than once per session
 *  - seenCueIds is cleared on detach() so re-attach starts fresh
 *
 * Note: ServerAdsBridge has been absorbed into AdsPlugin (scteSource /
 * resolveScteUrl config). Bridge behaviour tests live in
 * packages/ads/__tests__/ads.scte.test.ts.
 */

import { EventBus, HtmlMediaSurface, Core } from '@openplayerjs/core';
import type { MediaEngineContext, MediaSurface } from '@openplayerjs/core';
import { HlsMediaEngine } from '../src/hls';

type ScteOutCue = { id: string; scte35Out: string; plannedDuration?: number; startDate?: Date };

// ─── hls.js mock ────────────────────────────────────────────────────────────

let capturedLevelUpdatedHandler: ((event: string, data: unknown) => void) | undefined;

jest.mock('hls.js', () => ({
  __esModule: true,
  default: class HlsMock {
    static isSupported() {
      return true;
    }
    static Events: Record<string, string> = {
      MEDIA_ATTACHED: 'MEDIA_ATTACHED',
      MANIFEST_PARSED: 'MANIFEST_PARSED',
      LEVEL_UPDATED: 'LEVEL_UPDATED',
      LEVEL_LOADED: 'LEVEL_LOADED',
      FRAG_PARSING_METADATA: 'FRAG_PARSING_METADATA',
      SUBTITLE_TRACKS_UPDATED: 'SUBTITLE_TRACKS_UPDATED',
      ERROR: 'ERROR',
    };
    on = jest.fn((event: string, handler: (...a: unknown[]) => void) => {
      if (event === 'LEVEL_UPDATED') capturedLevelUpdatedHandler = handler;
    });
    off = jest.fn();
    loadSource = jest.fn();
    attachMedia = jest.fn();
    detachMedia = jest.fn();
    destroy = jest.fn();
    startLoad = jest.fn();
    stopLoad = jest.fn();
    recoverMediaError = jest.fn();
  },
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeCtx() {
  const media = document.createElement('video');
  media.src = 'https://example.com/live.m3u8';
  document.body.appendChild(media);
  const events = new EventBus();
  const core = new Core(media, { plugins: [] });
  const surface = new HtmlMediaSurface(media);
  return {
    media,
    container: media.parentElement ?? media,
    events,
    core,
    surface,
    setSurface(s: MediaSurface) {
      return s;
    },
    resetSurface() {
      return surface;
    },
    activeSource: { src: 'https://example.com/live.m3u8', type: 'application/x-mpegURL' },
  } as unknown as MediaEngineContext;
}

function makeDateRange(id: string, scte35Out: string, extras: Record<string, unknown> = {}) {
  return {
    attr: { 'SCTE35-OUT': scte35Out },
    plannedDuration: 30,
    startDate: new Date('2024-01-01T00:00:00.000Z'),
    ...extras,
  };
}

function emitLevelUpdated(dateRanges: Record<string, unknown>) {
  capturedLevelUpdatedHandler?.('LEVEL_UPDATED', { details: { dateRanges } });
}

beforeEach(() => {
  document.body.innerHTML = '';
  capturedLevelUpdatedHandler = undefined;
});

// ─── onCue callback tests ─────────────────────────────────────────────────────

describe('HlsMediaEngine — SCTE-35 OUT cue detection', () => {
  test('onCue fires when LEVEL_UPDATED contains a SCTE35-OUT dateRange', () => {
    const engine = new HlsMediaEngine();
    const ctx = makeCtx();
    const cues: ScteOutCue[] = [];
    engine.onCue = (c) => cues.push(c);

    engine.attach(ctx);
    emitLevelUpdated({ 'ad-1': makeDateRange('ad-1', '0xFC302F000000000000FFFFF01401000000027EEEEEE') });

    expect(cues).toHaveLength(1);
    expect(cues[0].id).toBe('ad-1');
    expect(cues[0].scte35Out).toBe('0xFC302F000000000000FFFFF01401000000027EEEEEE');
    expect(cues[0].plannedDuration).toBe(30);
    expect(cues[0].startDate).toEqual(new Date('2024-01-01T00:00:00.000Z'));
    engine.detach();
  });

  test('onCue is not fired for dateRanges without SCTE35-OUT', () => {
    const engine = new HlsMediaEngine();
    const ctx = makeCtx();
    const cues: ScteOutCue[] = [];
    engine.onCue = (c) => cues.push(c);

    engine.attach(ctx);
    emitLevelUpdated({ 'metadata-1': { attr: { 'X-CUSTOM': 'value' }, plannedDuration: 10 } });

    expect(cues).toHaveLength(0);
    engine.detach();
  });

  test('onCue deduplicates: same cue ID is not fired twice', () => {
    const engine = new HlsMediaEngine();
    const ctx = makeCtx();
    const cues: ScteOutCue[] = [];
    engine.onCue = (c) => cues.push(c);

    engine.attach(ctx);
    const range = makeDateRange('ad-2', '0xFC302F');
    emitLevelUpdated({ 'ad-2': range });
    emitLevelUpdated({ 'ad-2': range }); // same cue, second manifest refresh

    expect(cues).toHaveLength(1);
    engine.detach();
  });

  test('seenCueIds resets after detach so re-attach can fire the same ID again', () => {
    const engine = new HlsMediaEngine();
    const cues: ScteOutCue[] = [];
    engine.onCue = (c) => cues.push(c);

    const ctx1 = makeCtx();
    engine.attach(ctx1);
    emitLevelUpdated({ 'ad-3': makeDateRange('ad-3', '0xFC302F') });
    engine.detach();

    const ctx2 = makeCtx();
    engine.attach(ctx2);
    emitLevelUpdated({ 'ad-3': makeDateRange('ad-3', '0xFC302F') });
    engine.detach();

    expect(cues).toHaveLength(2); // fired once per session
  });

  test('onCue fires for each distinct cue in the same LEVEL_UPDATED', () => {
    const engine = new HlsMediaEngine();
    const ctx = makeCtx();
    const ids: string[] = [];
    engine.onCue = (c) => ids.push(c.id);

    engine.attach(ctx);
    emitLevelUpdated({
      'break-a': makeDateRange('break-a', '0xAA'),
      'break-b': makeDateRange('break-b', '0xBB'),
    });

    expect(ids).toEqual(['break-a', 'break-b']);
    engine.detach();
  });

  test('onCue is not called when no handler is registered', () => {
    const engine = new HlsMediaEngine(); // no onCue set
    const ctx = makeCtx();
    // Should not throw
    expect(() => {
      engine.attach(ctx);
      emitLevelUpdated({ 'ad-x': makeDateRange('ad-x', '0xFC') });
      engine.detach();
    }).not.toThrow();
  });

  test('startDate is undefined in cue when dateRange.startDate is not a Date', () => {
    const engine = new HlsMediaEngine();
    const ctx = makeCtx();
    const cues: ScteOutCue[] = [];
    engine.onCue = (c) => cues.push(c);

    engine.attach(ctx);
    // Pass a dateRange where startDate is a string (not a Date instance)
    emitLevelUpdated({
      'no-date': {
        attr: { 'SCTE35-OUT': '0xFC302F' },
        plannedDuration: 15,
        startDate: '2024-01-01T00:00:00Z', // string, not a Date
      },
    });

    expect(cues).toHaveLength(1);
    expect(cues[0].startDate).toBeUndefined();
    engine.detach();
  });
});

describe('HlsMediaEngine — cue position and EXT-X-CUE-OUT', () => {
  test('a date range cue carries its media-timeline start', () => {
    const engine = new HlsMediaEngine();
    const cues: { id: string; startTime?: number }[] = [];
    engine.onCue = (c) => cues.push(c);
    engine.attach(makeCtx());
    emitLevelUpdated({ 'ad-t': makeDateRange('ad-t', '0xFC', { startTime: 42.5 }) });
    expect(cues[0].startTime).toBe(42.5);
    engine.detach();
  });

  test('EXT-X-CUE-OUT on a segment fires once with its duration, position and OATCLS payload', () => {
    const engine = new HlsMediaEngine();
    const cues: { id: string; scte35Out: string; plannedDuration?: number; startTime?: number }[] = [];
    engine.onCue = (c) => cues.push(c);
    engine.attach(makeCtx());
    const details = {
      dateRanges: {},
      fragments: [
        {
          sn: 7,
          start: 60,
          tagList: [
            ['INF', '6'],
            ['EXT-OATCLS-SCTE35', '/DAlAAAA'],
            ['EXT-X-CUE-OUT', '30'],
          ],
        },
        { sn: 8, start: 66, tagList: [['EXT-X-CUE-OUT', 'DURATION=15.5']] },
        { sn: 9, start: 72, tagList: [['EXT-X-CUE-IN']] },
      ],
    };
    capturedLevelUpdatedHandler?.('LEVEL_UPDATED', { details });
    capturedLevelUpdatedHandler?.('LEVEL_UPDATED', { details });
    expect(cues).toEqual([
      { id: 'cue-out-7', scte35Out: '/DAlAAAA', plannedDuration: 30, startDate: undefined, startTime: 60 },
      { id: 'cue-out-8', scte35Out: '', plannedDuration: 15.5, startDate: undefined, startTime: 66 },
    ]);
    engine.detach();
  });

  const cuesOf = (...updates: Record<string, unknown>[]) => {
    const engine = new HlsMediaEngine();
    const cues: { id: string; plannedDuration?: number; startTime?: number }[] = [];
    engine.onCue = (c) => cues.push(c);
    engine.attach(makeCtx());
    for (const details of updates) capturedLevelUpdatedHandler?.('LEVEL_UPDATED', { details });
    engine.detach();
    return cues.map(({ id, plannedDuration, startTime }) => ({ id, plannedDuration, startTime }));
  };
  const cueOut = (value: string, start = 60, sn = 10) => ({ sn, start, tagList: [['EXT-X-CUE-OUT', value]] });
  const dateRange = (id: string, startTime: number, plannedDuration?: number) => ({
    [id]: makeDateRange(id, '0xFC', { startTime, plannedDuration }),
  });

  test.each([
    ['ID=7,DURATION=30', 30],
    ['DURATION=15.5,ID=7', 15.5],
    ['4.000,SpliceType=VOD_DAI', 4],
    ['ID=7', undefined],
  ])('EXT-X-CUE-OUT:%s lasts %p', (value, expected) => {
    expect(cuesOf({ fragments: [cueOut(value)] })[0].plannedDuration).toBe(expected);
  });

  test('a splice marked with both tags is one cue, with the duration either gives', () => {
    const fragments = [cueOut('30')];
    expect(cuesOf({ dateRanges: dateRange('s1', 60.2), fragments })).toEqual([
      { id: 's1', plannedDuration: 30, startTime: 60.2 },
    ]);
  });

  test('also when the second tag comes with a later playlist refresh', () => {
    const fragments = [cueOut('30')];
    const dateRanges = dateRange('s1', 60, 30);
    expect(cuesOf({ fragments }, { dateRanges, fragments }).map((c) => c.id)).toEqual(['cue-out-10']);
    expect(cuesOf({ dateRanges }, { dateRanges, fragments }).map((c) => c.id)).toEqual(['s1']);
  });

  test('separate splices with different tags are separate cues', () => {
    expect(cuesOf({ dateRanges: dateRange('s1', 60, 30), fragments: [cueOut('30', 120, 20)] })).toHaveLength(2);
  });
});
