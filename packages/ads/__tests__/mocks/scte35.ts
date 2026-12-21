/**
 * Builds SCTE-35 splice_info_sections laid out as ANSI/SCTE 35 §9 defines them, so decoder and
 * SSAI tests exercise real byte positions rather than a layout of their own.
 */

const CUEI = [0x43, 0x55, 0x45, 0x49];

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

/** A 33-bit tick value in 5 bytes; `high7` fills the 7 bits above it. */
function ticks40(ticks: number, high7 = 0): number[] {
  const hi = Math.floor(ticks / 2 ** 32) & 0x01;
  return [(high7 << 1) | hi, ...u32(ticks >>> 0)];
}

function section(commandType: number, command: number[], descriptors: number[] = []): Uint8Array {
  const body = [
    0x00, // protocol_version
    0x00,
    0x00,
    0x00,
    0x00,
    0x00, // encrypted_packet, encryption_algorithm, pts_adjustment
    0x00, // cw_index
    0xff,
    0xf0 | ((command.length >> 8) & 0x0f),
    command.length & 0xff, // tier, splice_command_length
    commandType,
    ...command,
    (descriptors.length >> 8) & 0xff,
    descriptors.length & 0xff,
    ...descriptors,
    0x00,
    0x00,
    0x00,
    0x00, // CRC_32 (not checked)
  ];
  const sectionLength = body.length;
  return new Uint8Array([0xfc, 0x30 | ((sectionLength >> 8) & 0x0f), sectionLength & 0xff, ...body]);
}

export type SpliceInsertOptions = {
  eventId?: number;
  outOfNetwork?: boolean;
  durationTicks?: number;
  autoReturn?: boolean;
  immediate?: boolean;
  cancelled?: boolean;
  /** Write a component-level splice instead of a program splice. */
  components?: number;
};

export function spliceInsert(opts: SpliceInsertOptions = {}): Uint8Array {
  const {
    eventId = 1,
    outOfNetwork = true,
    durationTicks,
    autoReturn = false,
    immediate = false,
    cancelled = false,
    components,
  } = opts;
  const cmd = [...u32(eventId)];
  if (cancelled) return section(0x05, [...cmd, 0xff]);
  cmd.push(0x7f);
  const programSplice = components === undefined;
  cmd.push(
    (outOfNetwork ? 0x80 : 0) |
      (programSplice ? 0x40 : 0) |
      (durationTicks !== undefined ? 0x20 : 0) |
      (immediate ? 0x10 : 0) |
      0x0f
  );
  const spliceTime = [0xfe, ...u32(0x12345678)]; // time_specified_flag + pts_time
  if (programSplice && !immediate) cmd.push(...spliceTime);
  if (!programSplice) {
    cmd.push(components);
    for (let i = 0; i < components; i++) {
      cmd.push(i);
      if (!immediate) cmd.push(...spliceTime);
    }
  }
  if (durationTicks !== undefined) cmd.push(...ticks40(durationTicks, autoReturn ? 0x7f : 0x3f));
  cmd.push(0x00, 0x01, 0x00, 0x00); // unique_program_id, avail_num, avails_expected
  return section(0x05, cmd);
}

export type SegmentationOptions = {
  eventId?: number;
  typeId: number;
  durationTicks?: number;
  cancelled?: boolean;
  upid?: number[];
};

export function timeSignal(segmentations: SegmentationOptions[] = []): Uint8Array {
  const descriptors: number[] = [];
  for (const s of segmentations) {
    const body = [...CUEI, ...u32(s.eventId ?? 1)];
    if (s.cancelled) body.push(0xff);
    else {
      body.push(0x7f);
      body.push(0x80 | (s.durationTicks !== undefined ? 0x40 : 0) | 0x3f); // program, duration, not restricted
      if (s.durationTicks !== undefined) body.push(...ticks40(s.durationTicks, 0x7f));
      const upid = s.upid ?? [];
      body.push(upid.length ? 0x0c : 0x00, upid.length, ...upid);
      body.push(s.typeId, 0x01, 0x01);
    }
    descriptors.push(0x02, body.length, ...body);
  }
  return section(0x06, [0xfe, ...u32(0x12345678)], descriptors);
}

export function toBase64(buf: Uint8Array): string {
  let binary = '';
  for (const b of buf) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function toHex(buf: Uint8Array): string {
  return (
    '0x' +
    Array.from(buf, (b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/** ANSI/SCTE 35 §14.2: splice_insert OUT, event 0x4800008F, auto-return, 0x0052CCF5 ticks. */
export const SPEC_SPLICE_INSERT_B64 = '/DAvAAAAAAAA///wFAVIAACPf+/+c2nALv4AUsz1AAAAAAAKAAhDVUVJAAABNWLbowo=';
/** ANSI/SCTE 35 §14.1: time_signal with a provider placement opportunity start (0x34). */
export const SPEC_TIME_SIGNAL_B64 = '/DA0AAAAAAAA///wBQb+cr0AUAAeAhxDVUVJSAAAjn/PAAGlmbAICAAAAAAsoKGKNAIAmsnRfg==';
