/**
 * Synthetic recordings for the tests of «Una voce personale»: a minimal .m4a written by hand, mono
 * AAC-LC at 44.1 kHz, whose frames are all digital silence. Nobody's voice, and no tool to run.
 */

/** One AAC-LC frame of mono silence. */
const SILENCE = [0x00, 0xc8, 0x00, 0x80, 0x23, 0x80];
const RATE = 44_100;

const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
const zeros = (n: number) => new Array<number>(n).fill(0);
const box = (type: string, ...content: number[][]) => {
  const body = content.flat();
  return [...u32(body.length + 8), ...text(type), ...body];
};
const matrix = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);
const descriptor = (tag: number, body: number[]) => [tag, body.length, ...body];

export interface VoiceFileOptions {
  seconds?: number;
  channels?: number;
  /** 2 is AAC-LC. */
  objectType?: number;
  handler?: string;
  /** What the header says it lasts, when it lies. */
  declaredSeconds?: number;
  tracks?: number;
  /** Bytes of a `free` box at the end, to make it heavy. */
  padding?: number;
}

export function voiceFile(options: VoiceFileOptions = {}): Uint8Array<ArrayBuffer> {
  const { seconds = 1, channels = 1, objectType = 2, handler = "soun", tracks = 1, padding = 0 } = options;
  const frames = Math.max(1, Math.round((seconds * RATE) / 1024));
  const ticks = options.declaredSeconds === undefined ? frames * 1024 : options.declaredSeconds * RATE;
  const ftyp = box("ftyp", text("M4A "), u32(512), text("M4A isomiso2"));
  const audio = Array.from({ length: frames }, () => SILENCE).flat();

  const config = [(objectType << 3) | (4 >> 1), ((4 & 1) << 7) | (channels << 3)];
  const decoder = descriptor(4, [0x40, 0x15, 0, 0, 0, ...u32(64_000), ...u32(64_000), ...descriptor(5, config)]);
  const esds = box("esds", u32(0), descriptor(3, [...u16(1), 0, ...decoder, ...descriptor(6, [2])]));
  const mp4a = box("mp4a", zeros(6), u16(1), zeros(8), u16(channels), u16(16), zeros(4), u32(RATE * 65_536), esds);
  const moov = (offset: number) => {
    const stbl = box(
      "stbl",
      box("stsd", u32(0), u32(1), mp4a),
      box("stts", u32(0), u32(1), u32(frames), u32(1024)),
      box("stsc", u32(0), u32(1), u32(1), u32(frames), u32(1)),
      box("stsz", u32(0), u32(SILENCE.length), u32(frames)),
      box("stco", u32(0), u32(1), u32(offset)),
    );
    const minf = box("minf", box("smhd", zeros(8)), box("dinf", box("dref", u32(0), u32(1), box("url ", u32(1)))), stbl);
    const mdia = box("mdia", box("mdhd", zeros(12), u32(RATE), u32(ticks), u16(0x55c4), u16(0)), box("hdlr", u32(0), u32(0), text(handler), zeros(12), [0]), minf);
    const tkhd = box("tkhd", u32(3), zeros(8), u32(1), zeros(4), u32(ticks), zeros(8), u16(0), u16(0), u16(0x0100), u16(0), matrix, zeros(8));
    const mvhd = box("mvhd", zeros(12), u32(RATE), u32(ticks), u32(0x00010000), u16(0x0100), zeros(10), matrix, zeros(24), u32(tracks + 1));
    return box("moov", mvhd, ...Array.from({ length: tracks }, () => box("trak", tkhd, mdia)));
  };
  // The offset of the audio does not change the size of `moov`.
  const at = ftyp.length + moov(0).length + 8;
  return Uint8Array.from([...ftyp, ...moov(at), ...box("mdat", audio), ...(padding ? box("free", zeros(padding)) : [])]);
}
