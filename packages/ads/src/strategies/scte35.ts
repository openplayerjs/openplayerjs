/**
 * SCTE-35 splice_info_section decoder (ANSI/SCTE 35, §9).
 *
 * Accepts the forms a splice_info_section arrives in:
 *   - ArrayBuffer / Uint8Array (DataCue.data, hls.js DATERANGE cue `value.data`)
 *   - `0x`-prefixed hex string (EXT-X-DATERANGE `SCTE35-OUT`/`SCTE35-IN`/`SCTE35-CMD`)
 *   - base64 string (DASH `<Event>` bodies, `#EXT-OATCLS-SCTE35`)
 *
 * Decodes splice_insert (0x05) and time_signal (0x06) with its segmentation descriptors.
 * Encrypted sections and other command types come back as `{ type: 'unknown' }`.
 */

/** A `segmentation_descriptor` (§10.3.3) carried in the descriptor loop. */
export type SegmentationDescriptor = {
  eventId: number;
  cancelled: boolean;
  /** `segmentation_type_id` (Table 23), e.g. 0x34 provider placement opportunity start. */
  typeId: number;
  durationSecs: number | null;
  segmentNum: number;
  segmentsExpected: number;
};

export type SpliceCommand =
  | {
      type: 'splice_insert';
      outOfNetwork: boolean;
      durationSecs: number | null;
      autoReturn: boolean;
      /** `splice_event_id`: an OUT and its IN carry the same one. */
      eventId?: number;
      /** `splice_event_cancel_indicator`: a previously sent event with this id is withdrawn. */
      cancelled?: boolean;
    }
  | { type: 'time_signal'; segmentations?: SegmentationDescriptor[] }
  | { type: 'unknown'; commandType: number };

const TICKS_PER_SECOND = 90_000;
/** `CUEI`, the identifier of every SCTE-35 descriptor. */
const CUEI = 0x43554549;

/** segmentation_type_id values that open an ad opportunity (Table 23). */
const SEGMENTATION_AD_STARTS = new Set([0x22, 0x30, 0x32, 0x34, 0x36, 0x38, 0x3a, 0x3c, 0x44, 0x46]);
/** The type that closes each of the above. */
const SEGMENTATION_AD_ENDS = new Set([0x23, 0x31, 0x33, 0x35, 0x37, 0x39, 0x3b, 0x3d, 0x45, 0x47]);

export function isAdSegmentationStart(typeId: number): boolean {
  return SEGMENTATION_AD_STARTS.has(typeId);
}

export function isAdSegmentationEnd(typeId: number): boolean {
  return SEGMENTATION_AD_ENDS.has(typeId);
}

function toBytes(source: ArrayBufferLike | Uint8Array | string): Uint8Array | null {
  if (typeof source !== 'string') return source instanceof Uint8Array ? source : new Uint8Array(source);
  const s = source.trim();
  if (/^0x/i.test(s)) {
    const hex = s.slice(2);
    if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  try {
    const binary = atob(s);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Bounds-checked big-endian reader; reads past the end throw `RangeError`. */
class Reader {
  constructor(
    readonly buf: Uint8Array,
    public pos: number
  ) {}

  u8(): number {
    if (this.pos >= this.buf.length) throw new RangeError('scte35: truncated');
    return this.buf[this.pos++];
  }

  u16(): number {
    return this.u8() * 2 ** 8 + this.u8();
  }

  u32(): number {
    return this.u8() * 2 ** 24 + this.u8() * 2 ** 16 + this.u8() * 2 ** 8 + this.u8();
  }

  /** A 33-bit 90 kHz value whose top bit is the low bit of `first`. */
  ticks33(first: number): number {
    return (first & 0x01) * 2 ** 32 + this.u32();
  }

  skip(n: number): void {
    if (this.pos + n > this.buf.length) throw new RangeError('scte35: truncated');
    this.pos += n;
  }
}

/** splice_time() (§9.4.1): 5 bytes when time_specified_flag is set, else 1. */
function skipSpliceTime(r: Reader): void {
  if (r.u8() & 0x80) r.skip(4);
}

function readSpliceInsert(r: Reader): Extract<SpliceCommand, { type: 'splice_insert' }> {
  const eventId = r.u32();
  const cancelled = !!(r.u8() & 0x80);
  if (cancelled)
    return { type: 'splice_insert', outOfNetwork: false, durationSecs: null, autoReturn: false, eventId, cancelled };

  const flags = r.u8();
  const outOfNetwork = !!(flags & 0x80);
  const programSplice = !!(flags & 0x40);
  const hasDuration = !!(flags & 0x20);
  const immediate = !!(flags & 0x10);

  if (programSplice && !immediate) skipSpliceTime(r);
  if (!programSplice) {
    const count = r.u8();
    for (let i = 0; i < count; i++) {
      r.skip(1); // component_tag
      if (!immediate) skipSpliceTime(r);
    }
  }

  let durationSecs: number | null = null;
  let autoReturn = false;
  if (hasDuration) {
    const first = r.u8();
    autoReturn = !!(first & 0x80);
    durationSecs = r.ticks33(first) / TICKS_PER_SECOND;
  }
  r.skip(4); // unique_program_id, avail_num, avails_expected
  return { type: 'splice_insert', outOfNetwork, durationSecs, autoReturn, eventId, cancelled: false };
}

/** Reads one descriptor body; `r` is bounded to it, so an overrun throws rather than reading the next one. */
function readSegmentation(r: Reader): SegmentationDescriptor | null {
  if (r.u32() !== CUEI) return null;
  const eventId = r.u32();
  const cancelled = !!(r.u8() & 0x80);
  if (cancelled) return { eventId, cancelled, typeId: 0, durationSecs: null, segmentNum: 0, segmentsExpected: 0 };

  const flags = r.u8();
  const programSegmentation = !!(flags & 0x80);
  const hasDuration = !!(flags & 0x40);
  if (!programSegmentation) r.skip(r.u8() * 6); // component_tag + reserved + pts_offset

  let durationSecs: number | null = null;
  if (hasDuration) durationSecs = r.ticks33(r.u8()) / TICKS_PER_SECOND;

  r.skip(1); // segmentation_upid_type
  r.skip(r.u8()); // segmentation_upid
  const typeId = r.u8();
  const segmentNum = r.u8();
  const segmentsExpected = r.u8();
  return { eventId, cancelled, typeId, durationSecs, segmentNum, segmentsExpected };
}

function readSegmentations(r: Reader): SegmentationDescriptor[] {
  const out: SegmentationDescriptor[] = [];
  const loopEnd = r.u16() + r.pos;
  while (r.pos + 2 <= loopEnd) {
    const tag = r.u8();
    const len = r.u8();
    const end = r.pos + len;
    if (tag === 0x02) {
      try {
        const seg = readSegmentation(new Reader(r.buf.subarray(r.pos, end), 0));
        if (seg) out.push(seg);
      } catch {
        /* a malformed descriptor doesn't hide the others */
      }
    }
    r.pos = end;
  }
  return out;
}

/**
 * Decode a SCTE-35 splice_info_section.
 * Returns `null` if the input cannot be parsed as a section.
 */
export function decodeSplice(source: ArrayBufferLike | Uint8Array | string): SpliceCommand | null {
  const buf = toBytes(source);
  if (!buf) return null;

  // Locate the splice_info_section — table_id must be 0xFC. ID3 frames prefix it with a header.
  let start = 0;
  while (start < buf.length && buf[start] !== 0xfc) start++;
  if (start + 14 > buf.length) return null;

  const encrypted = !!(buf[start + 4] & 0x80);
  const commandType = buf[start + 13];
  if (encrypted) return { type: 'unknown', commandType };

  const r = new Reader(buf, start + 14);
  try {
    if (commandType === 0x05) return readSpliceInsert(r);
    if (commandType === 0x06) {
      skipSpliceTime(r);
      let segmentations: SegmentationDescriptor[] = [];
      try {
        segmentations = readSegmentations(r);
      } catch {
        /* a section without a readable descriptor loop still carries the time_signal */
      }
      return { type: 'time_signal', segmentations };
    }
  } catch {
    return null;
  }
  return { type: 'unknown', commandType };
}
