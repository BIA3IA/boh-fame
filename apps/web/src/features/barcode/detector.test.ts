import { describe, expect, it, vi } from "vitest";
import { type Detector, type DetectorClass, makeDetector, pickReader, ReaderUnavailable, readerMightWork, RETAIL } from "./detector.ts";

/** A reader with the same interface as `BarcodeDetector`, answering the given formats. */
function fakeReaderClass(formats: readonly string[] | Error) {
  const made: { formats: string[] }[] = [];
  class Fake implements Detector {
    readonly options: { formats: string[] };
    constructor(options: { formats: string[] }) {
      this.options = options;
      made.push(options);
    }
    static getSupportedFormats(): Promise<readonly string[]> {
      return formats instanceof Error ? Promise.reject(formats) : Promise.resolve(formats);
    }
    detect() {
      return Promise.resolve([]);
    }
  }
  return { Class: Fake as DetectorClass, made };
}

const WASM = {};

describe("choosing the reader (codice-a-barre.md §2.2)", () => {
  it("uses the browser's reader when it reads every retail format", async () => {
    const native = fakeReaderClass(["qr_code", "ean_13", "ean_8", "upc_a", "upc_e", "code_128"]);
    expect(await pickReader({ BarcodeDetector: native.Class, WebAssembly: WASM })).toBe("native");
    const load = vi.fn();
    const got = await makeDetector({ BarcodeDetector: native.Class, WebAssembly: WASM }, load);
    expect(got.kind).toBe("native");
    expect(got.detector).toBeInstanceOf(native.Class);
    expect(native.made).toEqual([{ formats: [...RETAIL] }]);
    // The library is never downloaded.
    expect(load).not.toHaveBeenCalled();
  });

  it("loads the ponyfill when the browser's reader misses a retail format (presence is not support)", async () => {
    const native = fakeReaderClass(["qr_code", "ean_13", "upc_a"]);
    const pony = fakeReaderClass(["ean_13", "ean_8", "upc_a", "upc_e"]);
    const load = vi.fn(() => Promise.resolve(pony.Class));
    const got = await makeDetector({ BarcodeDetector: native.Class, WebAssembly: WASM }, load);
    expect(got.kind).toBe("ponyfill");
    expect(load).toHaveBeenCalledTimes(1);
    expect(got.detector).toBeInstanceOf(pony.Class);
    expect(pony.made).toEqual([{ formats: [...RETAIL] }]);
    expect(native.made).toEqual([]);
  });

  it("loads the ponyfill when the browser's reader cannot say what it reads, or there is none (iPhone, Firefox)", async () => {
    const broken = fakeReaderClass(new Error("NotSupportedError"));
    expect(await pickReader({ BarcodeDetector: broken.Class, WebAssembly: WASM })).toBe("ponyfill");
    expect(await pickReader({ WebAssembly: WASM })).toBe("ponyfill");
  });

  it("has no reader without a native one and without WebAssembly: only the field", async () => {
    expect(readerMightWork({})).toBe(false);
    expect(await pickReader({})).toBe("none");
    const load = vi.fn();
    await expect(makeDetector({}, load)).rejects.toBeInstanceOf(ReaderUnavailable);
    expect(load).not.toHaveBeenCalled();
    // A native reader without the retail formats and no WebAssembly: none either.
    const qrOnly = fakeReaderClass(["qr_code"]);
    expect(readerMightWork({ BarcodeDetector: qrOnly.Class })).toBe(true);
    expect(await pickReader({ BarcodeDetector: qrOnly.Class })).toBe("none");
  });

  it("says the reader is unavailable when the library does not download", async () => {
    const load = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const err = await makeDetector({ WebAssembly: WASM }, load).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReaderUnavailable);
    expect((err as ReaderUnavailable).cause).toBeInstanceOf(TypeError);
  });
});

describe("the library is prepared once per page", () => {
  it("reuses the loaded reader, and tries again after a failed download", async () => {
    vi.resetModules();
    const prepare = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(undefined);
    class Pony {
      static getSupportedFormats() {
        return Promise.resolve([...RETAIL]);
      }
    }
    vi.doMock("barcode-detector/ponyfill", () => ({ BarcodeDetector: Pony, prepareZXingModule: prepare }));
    const { loadPonyfill } = await import("./detector.ts");
    await expect(loadPonyfill()).rejects.toThrow("offline");
    const first = await loadPonyfill();
    const again = await loadPonyfill();
    expect(first).toBe(Pony);
    expect(again).toBe(first);
    // Once for the failure, once for the success: never again (it would compile the .wasm anew).
    expect(prepare).toHaveBeenCalledTimes(2);
    vi.doUnmock("barcode-detector/ponyfill");
    vi.resetModules();
  });
});

describe("zxing-wasm and barcode-detector stay in step", () => {
  // The .wasm we serve comes from our direct `zxing-wasm`; the JavaScript that loads it is the
  // copy bundled in `barcode-detector`. Updating only one of them would load a wrong module.
  it("pins zxing-wasm to the version barcode-detector bundles, byte for byte", async () => {
    const [bundled, direct] = await Promise.all([import("barcode-detector/ponyfill"), import("zxing-wasm/reader")]);
    expect(direct.ZXING_WASM_VERSION).toBe(bundled.ZXING_WASM_VERSION);
    expect(direct.ZXING_WASM_SHA256).toBe(bundled.ZXING_WASM_SHA256);
  });

  it("serves the reader's .wasm from our own assets, not from a CDN", async () => {
    const { default: url } = await import("zxing-wasm/reader/zxing_reader.wasm?url");
    expect(url).toMatch(/zxing_reader\.wasm$/);
    expect(url).not.toMatch(/^https?:/);
  });
});
