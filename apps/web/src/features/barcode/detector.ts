/**
 * Which barcode reader to use (`docs/algoritmi/codice-a-barre.md` §2.2 and «Per chi scrive il
 * codice» B): the browser's own `BarcodeDetector` when it reads every retail format, otherwise
 * the `barcode-detector` ponyfill (ZXing-C++ in WebAssembly), loaded only when someone presses
 * «Scansiona», from our own /assets, in a chunk of its own.
 *
 * Both have the same interface, so the rest of the reader never knows which one it has.
 */

/** The formats on food packs: EAN-13, EAN-8, UPC-A, UPC-E. */
export const RETAIL = ["ean_13", "ean_8", "upc_a", "upc_e"] as const;

export interface DetectedCode {
  rawValue: string;
  /** In the `BarcodeDetector` spelling: "ean_13", "upc_e", "qr_code"… */
  format: string;
}

/** What both readers offer. `detect` never runs twice at once (scan.ts). */
export interface Detector {
  detect(source: HTMLVideoElement): Promise<DetectedCode[]>;
}

export interface DetectorClass {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats(): Promise<readonly string[]>;
}

export type ReaderKind = "native" | "ponyfill" | "none";

/** The parts of the page the choice looks at; tests pass their own. */
export interface ReaderEnv {
  BarcodeDetector?: DetectorClass;
  WebAssembly?: unknown;
}

const pageEnv = (): ReaderEnv => globalThis as unknown as ReaderEnv;

/**
 * Whether some reader could work here, without loading anything: a native reader (whose
 * formats are checked later) or WebAssembly for the ponyfill. When neither, there is no
 * «Scansiona», only the field.
 */
export function readerMightWork(env: ReaderEnv = pageEnv()): boolean {
  return typeof env.BarcodeDetector === "function" || typeof env.WebAssembly === "object";
}

/**
 * The presence of `BarcodeDetector` is not enough (Chrome: «The presence of an interface doesn't
 * tell you whether the underlying platform supports the feature»): its supported formats decide.
 */
export async function pickReader(env: ReaderEnv = pageEnv()): Promise<ReaderKind> {
  const Native = env.BarcodeDetector;
  if (typeof Native === "function") {
    const supported = await Native.getSupportedFormats().catch((): readonly string[] => []);
    if (RETAIL.every((f) => supported.includes(f))) return "native";
  }
  return typeof env.WebAssembly === "object" ? "ponyfill" : "none";
}

let ponyfill: Promise<DetectorClass> | null = null;

/**
 * Loaded and compiled once per page: `prepareZXingModule` compares its overrides by identity, so
 * a fresh `locateFile` on every «Scansiona» would compile the WebAssembly again. A failed load is
 * forgotten, so the next «Scansiona» tries again (offline, then back online).
 */
export function loadPonyfill(): Promise<DetectorClass> {
  ponyfill ??= downloadPonyfill().catch((err: unknown) => {
    ponyfill = null;
    throw err;
  });
  return ponyfill;
}

/**
 * The ponyfill, never the polyfill: it leaves `globalThis` alone and never replaces a partial
 * native reader. The `.wasm` comes from `zxing-wasm` (a direct dependency at the same version
 * `barcode-detector` bundles: detector.test.ts), copied by Vite to /assets with a hash in its
 * name, instead of the library's default download from jsDelivr.
 */
async function downloadPonyfill(): Promise<DetectorClass> {
  const [{ BarcodeDetector, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
    import("barcode-detector/ponyfill"),
    import("zxing-wasm/reader/zxing_reader.wasm?url"),
  ]);
  await prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) },
    fireImmediately: true,
  });
  return BarcodeDetector as unknown as DetectorClass;
}

export class ReaderUnavailable extends Error {
  constructor(cause?: unknown) {
    super("No barcode reader could be loaded", { cause });
    this.name = "ReaderUnavailable";
  }
}

/**
 * A ready reader for the retail formats. Throws `ReaderUnavailable` when there is none or the
 * library does not download (§2.4: «Non riesco a caricare il lettore»).
 */
export async function makeDetector(
  env: ReaderEnv = pageEnv(),
  load: () => Promise<DetectorClass> = loadPonyfill,
): Promise<{ kind: Exclude<ReaderKind, "none">; detector: Detector }> {
  const kind = await pickReader(env);
  if (kind === "none") throw new ReaderUnavailable();
  try {
    const Reader = kind === "native" ? env.BarcodeDetector! : await load();
    return { kind, detector: new Reader({ formats: [...RETAIL] }) };
  } catch (err) {
    throw new ReaderUnavailable(err);
  }
}
