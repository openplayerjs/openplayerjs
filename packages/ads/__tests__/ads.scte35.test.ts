/** @jest-environment jsdom */

/**
 * decodeSplice() against the ANSI/SCTE 35 §9 layout: the standard's own samples (§14) and
 * sections built field by field in `mocks/scte35.ts`.
 */

import { decodeSplice, isAdSegmentationEnd, isAdSegmentationStart } from '../src/strategies/scte35';
import {
  SPEC_SPLICE_INSERT_B64,
  SPEC_TIME_SIGNAL_B64,
  spliceInsert,
  timeSignal,
  toBase64,
  toHex,
} from './mocks/scte35';

describe('decodeSplice — SCTE 35 §14 samples', () => {
  test('splice_insert OUT with a 60.29 s auto-return break', () => {
    const cmd = decodeSplice(SPEC_SPLICE_INSERT_B64);
    expect(cmd).toMatchObject({
      type: 'splice_insert',
      outOfNetwork: true,
      autoReturn: true,
      eventId: 0x4800008f,
      cancelled: false,
    });
    expect((cmd as { durationSecs: number }).durationSecs).toBeCloseTo(0x0052ccf5 / 90_000, 4);
  });

  test('the same section as a 0x-prefixed hex string (EXT-X-DATERANGE SCTE35-OUT)', () => {
    const bytes = Uint8Array.from(atob(SPEC_SPLICE_INSERT_B64), (c) => c.charCodeAt(0));
    expect(decodeSplice(toHex(bytes))).toMatchObject({
      type: 'splice_insert',
      outOfNetwork: true,
      eventId: 0x4800008f,
    });
  });

  test('time_signal with a provider placement opportunity start', () => {
    const cmd = decodeSplice(SPEC_TIME_SIGNAL_B64);
    expect(cmd?.type).toBe('time_signal');
    const [seg] = (cmd as { segmentations: { typeId: number; eventId: number; durationSecs: number }[] }).segmentations;
    expect(seg).toMatchObject({ typeId: 0x34, eventId: 0x4800008e, cancelled: false });
    expect(seg.durationSecs).toBeCloseTo(307, 3);
  });
});

describe('decodeSplice — splice_insert fields', () => {
  test('OUT without duration', () => {
    expect(decodeSplice(spliceInsert({ eventId: 7 }))).toEqual({
      type: 'splice_insert',
      outOfNetwork: true,
      durationSecs: null,
      autoReturn: false,
      eventId: 7,
      cancelled: false,
    });
  });

  test('IN carries the OUT event id', () => {
    expect(decodeSplice(spliceInsert({ eventId: 7, outOfNetwork: false }))).toMatchObject({
      outOfNetwork: false,
      eventId: 7,
    });
  });

  test('break_duration after a timed splice_time', () => {
    const cmd = decodeSplice(spliceInsert({ durationTicks: 30 * 90_000, autoReturn: true }));
    expect(cmd).toMatchObject({ durationSecs: 30, autoReturn: true });
  });

  test('break_duration of an immediate splice (no splice_time)', () => {
    expect(decodeSplice(spliceInsert({ durationTicks: 15 * 90_000, immediate: true }))).toMatchObject({
      durationSecs: 15,
    });
  });

  test('break_duration after component-level splice times', () => {
    expect(decodeSplice(spliceInsert({ durationTicks: 20 * 90_000, components: 2 }))).toMatchObject({
      durationSecs: 20,
    });
  });

  test('33-bit durations', () => {
    const ticks = 2 ** 32 + 90_000;
    expect((decodeSplice(spliceInsert({ durationTicks: ticks })) as { durationSecs: number }).durationSecs).toBeCloseTo(
      ticks / 90_000,
      4
    );
  });

  test('a cancelled event', () => {
    expect(decodeSplice(spliceInsert({ eventId: 9, cancelled: true }))).toMatchObject({
      outOfNetwork: false,
      cancelled: true,
      eventId: 9,
    });
  });

  test('a truncated command is rejected', () => {
    expect(decodeSplice(spliceInsert({ durationTicks: 90_000 }).subarray(0, 24))).toBeNull();
  });
});

describe('decodeSplice — time_signal segmentation', () => {
  test('reads every segmentation descriptor', () => {
    const cmd = decodeSplice(
      timeSignal([
        { eventId: 1, typeId: 0x30, durationTicks: 30 * 90_000, upid: [1, 2, 3] },
        { eventId: 2, typeId: 0x35 },
      ])
    );
    expect(cmd).toEqual({
      type: 'time_signal',
      segmentations: [
        { eventId: 1, cancelled: false, typeId: 0x30, durationSecs: 30, segmentNum: 1, segmentsExpected: 1 },
        { eventId: 2, cancelled: false, typeId: 0x35, durationSecs: null, segmentNum: 1, segmentsExpected: 1 },
      ],
    });
  });

  test('a cancelled segmentation event', () => {
    const cmd = decodeSplice(timeSignal([{ eventId: 4, typeId: 0x34, cancelled: true }]));
    expect((cmd as { segmentations: unknown[] }).segmentations).toEqual([
      expect.objectContaining({ eventId: 4, cancelled: true }),
    ]);
  });

  test('a section with no descriptor loop still decodes', () => {
    const buf = new Uint8Array(16);
    buf[0] = 0xfc;
    buf[13] = 0x06;
    expect(decodeSplice(buf)).toEqual({ type: 'time_signal', segmentations: [] });
  });

  test('ad start and end segmentation types', () => {
    expect([0x22, 0x30, 0x34, 0x36].every(isAdSegmentationStart)).toBe(true);
    expect([0x23, 0x31, 0x35, 0x37].every(isAdSegmentationEnd)).toBe(true);
    expect(isAdSegmentationStart(0x10)).toBe(false); // program start
    expect(isAdSegmentationEnd(0x34)).toBe(false);
  });
});

describe('decodeSplice — input formats', () => {
  test('Uint8Array, ArrayBuffer and base64', () => {
    const buf = spliceInsert();
    expect(decodeSplice(buf)?.type).toBe('splice_insert');
    expect(decodeSplice(buf.slice().buffer)?.type).toBe('splice_insert');
    expect(decodeSplice(toBase64(buf))?.type).toBe('splice_insert');
  });

  test('hex with 0X prefix', () => {
    expect(decodeSplice(toHex(spliceInsert()).replace('0x', '0X'))?.type).toBe('splice_insert');
  });

  test('scans past an ID3 frame header to find 0xFC', () => {
    const splice = spliceInsert();
    const withPrefix = new Uint8Array(10 + splice.length);
    withPrefix.set([0x49, 0x44, 0x33, 0, 0, 0, 0, 0, 0, 0]);
    withPrefix.set(splice, 10);
    expect(decodeSplice(withPrefix)?.type).toBe('splice_insert');
  });

  test('encrypted sections are not decoded', () => {
    const buf = spliceInsert();
    buf[4] |= 0x80;
    expect(decodeSplice(buf)).toEqual({ type: 'unknown', commandType: 0x05 });
  });

  test('unrecognised command type', () => {
    const buf = new Uint8Array(16);
    buf[0] = 0xfc;
    buf[13] = 0xff;
    expect(decodeSplice(buf)).toEqual({ type: 'unknown', commandType: 0xff });
  });
});

describe('decodeSplice — null cases', () => {
  test.each([
    ['empty buffer', new Uint8Array(0)],
    ['shorter than the header', Uint8Array.from([0xfc, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
    ['no table_id', Uint8Array.from([0, 1, 2, 3])],
  ])('%s', (_, buf) => {
    expect(decodeSplice(buf)).toBeNull();
  });

  test('invalid base64 and invalid hex', () => {
    expect(decodeSplice('not-valid-base64!!!')).toBeNull();
    expect(decodeSplice('0xFC3')).toBeNull();
    expect(decodeSplice('0xZZ')).toBeNull();
  });
});
