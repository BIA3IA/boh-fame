import { VOICE_LIMITS } from "@boh/contracts";

/**
 * Checks an uploaded recording without decoding it (docs/algoritmi/voce-cucina.md): an MP4 with one
 * mono AAC-LC track and nothing else, whose length is counted from its own tables. Whoever sends it
 * is not believed, and no tool runs on the file: only its header is read, never past its end.
 */
export type VoiceFile = { ok: true; durationMs: number } | { ok: false; reason: string };

class BadFile extends Error {}
const bad = (reason: string): never => {
  throw new BadFile(reason);
};

interface Box {
  type: string;
  /** First byte after the header, and first byte after the box. */
  start: number;
  end: number;
}

/** ISO/IEC 14496-3, table 1.18. */
const SAMPLE_RATES = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000, 7_350];
/** Samples in one AAC-LC frame. */
const FRAME = 1024;
/** A real file has about twenty boxes: more than this at one level is no recording of ours. */
const MAX_BOXES = 64;

export function readVoiceFile(data: Uint8Array): VoiceFile {
  try {
    return { ok: true, durationMs: read(data) };
  } catch (err) {
    if (err instanceof BadFile) return { ok: false, reason: err.message };
    // Any read outside the file.
    if (err instanceof RangeError) return { ok: false, reason: "file troncato" };
    throw err;
  }
}

function read(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (at: number) => view.getUint16(at);
  const u32 = (at: number) => view.getUint32(at);
  const u64 = (at: number) => {
    const n = view.getBigUint64(at);
    return n > BigInt(Number.MAX_SAFE_INTEGER) ? bad("numero fuori misura") : Number(n);
  };
  const text = (at: number) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

  const boxes = (start: number, end: number): Box[] => {
    const out: Box[] = [];
    let at = start;
    while (at < end) {
      if (out.length >= MAX_BOXES || end - at < 8) bad("struttura non valida");
      let size = u32(at);
      let header = 8;
      if (size === 1) {
        size = u64(at + 8);
        header = 16;
      } else if (size === 0) size = end - at;
      if (size < header || size > end - at) bad("struttura non valida");
      out.push({ type: text(at + 4), start: at + header, end: at + size });
      at += size;
    }
    return out;
  };
  const inside = (box: Box) => boxes(box.start, box.end);
  const one = (all: Box[], type: string): Box => {
    const found = all.filter((b) => b.type === type);
    return found.length === 1 ? found[0]! : bad(`serve un solo «${type}»`);
  };
  /** A box long enough for its fixed fields: what follows never reads a neighbour's bytes. */
  const least = (box: Box, bytes: number): Box => (box.end - box.start >= bytes ? box : bad("struttura non valida"));

  const top = boxes(0, data.byteLength);
  if (top[0]?.type !== "ftyp") bad("non è un file MP4");
  if (top.some((b) => b.type === "moof")) bad("i file a frammenti non vanno bene");
  const moov = inside(one(top, "moov"));
  if (moov.some((b) => b.type === "mvex")) bad("i file a frammenti non vanno bene");
  const mdia = inside(one(inside(one(moov, "trak")), "mdia"));
  if (text(least(one(mdia, "hdlr"), 12).start + 8) !== "soun") bad("la traccia non è audio");
  const stbl = inside(one(inside(one(mdia, "minf")), "stbl"));

  const rate = aacRate(least(one(stbl, "stsd"), 8));

  // How long it lasts, three ways: a header can lie, and the longest is the one that counts.
  const mdhd = least(one(mdia, "mdhd"), 20);
  const long = view.getUint8(mdhd.start) === 1;
  if (long) least(mdhd, 32);
  const timescale = u32(mdhd.start + (long ? 20 : 12));
  if (timescale === 0) bad("durata non valida");
  const declared = long ? u64(mdhd.start + 24) : u32(mdhd.start + 16);

  const stts = least(one(stbl, "stts"), 8);
  const runs = u32(stts.start + 4);
  if (runs * 8 > stts.end - stts.start - 8) bad("durata non valida");
  let timed = 0;
  let ticks = 0;
  for (let i = 0; i < runs; i++) {
    const count = u32(stts.start + 8 + i * 8);
    timed += count;
    ticks += count * u32(stts.start + 12 + i * 8);
  }

  const stsz = least(one(stbl, "stsz"), 12);
  const each = u32(stsz.start + 4);
  const frames = u32(stsz.start + 8);
  let bytes = each * frames;
  if (each === 0) {
    if (frames * 4 > stsz.end - stsz.start - 12) bad("struttura non valida");
    for (let i = 0; i < frames; i++) bytes += u32(stsz.start + 12 + i * 4);
  }
  if (frames === 0 || bytes === 0) bad("non c'è audio");
  if (timed !== frames) bad("durata non valida");
  const audio = top.filter((b) => b.type === "mdat").reduce((sum, b) => sum + (b.end - b.start), 0);
  if (bytes > audio) bad("file troncato");

  const seconds = Math.max(declared / timescale, ticks / timescale, (frames * FRAME) / rate);
  if (seconds > VOICE_LIMITS.fileSeconds) bad(`dura più di ${VOICE_LIMITS.fileSeconds} secondi`);
  return Math.max(1, Math.round(seconds * 1000));

  /** The sample rate, once the track is known to be mono AAC-LC. */
  function aacRate(stsd: Box): number {
    const entries = boxes(stsd.start + 8, stsd.end);
    const mp4a = least(one(entries, "mp4a"), 28);
    if (entries.length !== 1) bad("serve un solo formato audio");
    if (u16(mp4a.start + 8) !== 0) bad("struttura non valida");
    // The channel count here is often 2 whatever the truth: the decoder reads the one below.
    const esds = least(one(boxes(mp4a.start + 28, mp4a.end), "esds"), 4);
    const es = descriptor(esds.start + 4, esds.end, 0x03);
    const flags = view.getUint8(es.start + 2);
    let at = es.start + 3;
    if (flags & 0x80) at += 2;
    if (flags & 0x40) at += 1 + view.getUint8(at);
    if (flags & 0x20) at += 2;
    const decoder = least(descriptor(at, es.end, 0x04), 13);
    if (view.getUint8(decoder.start) !== 0x40) bad("l'audio non è AAC");
    const config = least(descriptor(decoder.start + 13, decoder.end, 0x05), 2);
    // AudioSpecificConfig: 5 bits of object type, 4 of sample rate, 4 of channels.
    const bits = u16(config.start);
    if (bits >> 11 !== 2) bad("l'audio non è AAC-LC");
    const sampleRate = SAMPLE_RATES[(bits >> 7) & 15];
    if (sampleRate === undefined) return bad("frequenza non valida");
    if (((bits >> 3) & 15) !== 1) bad("l'audio non è mono");
    return sampleRate;
  }

  /** An MPEG-4 descriptor: a tag, a length in groups of 7 bits, the content. */
  function descriptor(start: number, end: number, tag: number): Box {
    if (start >= end || view.getUint8(start) !== tag) bad("struttura non valida");
    let at = start + 1;
    let length = 0;
    for (let i = 0; ; i++) {
      if (i === 4 || at >= end) bad("struttura non valida");
      const byte = view.getUint8(at++);
      length = length * 128 + (byte & 127);
      if (!(byte & 128)) break;
    }
    if (length > end - at) bad("struttura non valida");
    return { type: String(tag), start: at, end: at + length };
  }
}
