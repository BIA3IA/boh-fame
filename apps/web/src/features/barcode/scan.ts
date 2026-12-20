import { cameraCode, type ScannedCode } from "./code.ts";
import type { DetectedCode, Detector } from "./detector.ts";

/** At most 5 readings a second (`codice-a-barre.md`, «Per chi scrive il codice» B, «Lettura»). */
export const MIN_INTERVAL_MS = 200;

/**
 * A code counts when the same reading arrives twice in a row and `parseBarcode` accepts it: one
 * frame can misread a bar, two equal ones in a row almost never do. Frames with nothing readable
 * in between do not break the pair; a different code does.
 */
export function createConfirmer(): (codes: readonly DetectedCode[]) => ScannedCode | null {
  let pending: ScannedCode | null = null;
  return (codes) => {
    const code = codes.map((c) => cameraCode(c.rawValue, c.format)).find((c) => c !== null) ?? null;
    if (!code) return null;
    if (pending && pending.gtin === code.gtin && pending.format === code.format) {
      pending = null;
      return code;
    }
    pending = code;
    return null;
  };
}

type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (h: number) => void };

export interface ScanLoopOptions {
  video: HTMLVideoElement;
  detector: Detector;
  onCode: (code: ScannedCode) => void;
  now?: () => number;
}

/**
 * Reads the video until a code is confirmed or `stop()` is called. One `detect()` at a time: the
 * next frame is asked for only after the last reading answered. Uses
 * `requestVideoFrameCallback` where the browser has it (a new frame, not the same one twice),
 * otherwise a timer.
 */
export function startScanLoop({ video, detector, onCode, now = () => performance.now() }: ScanLoopOptions): () => void {
  const v = video as FrameVideo;
  const confirm = createConfirmer();
  let stopped = false;
  let last = -Infinity;
  let frameHandle: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = (wait: number) => {
    if (stopped) return;
    if (typeof v.requestVideoFrameCallback === "function") {
      frameHandle = v.requestVideoFrameCallback(() => void tick());
    } else {
      timer = setTimeout(() => void tick(), wait);
    }
  };

  const tick = async () => {
    frameHandle = null;
    timer = null;
    if (stopped) return;
    const elapsed = now() - last;
    if (elapsed < MIN_INTERVAL_MS) {
      schedule(MIN_INTERVAL_MS - elapsed);
      return;
    }
    last = now();
    let codes: DetectedCode[] = [];
    try {
      // A video with no frame yet answers with an error or nothing: try again on the next one.
      if (v.readyState >= 2) codes = await detector.detect(v);
    } catch {
      codes = [];
    }
    if (stopped) return;
    const code = confirm(codes);
    if (code) {
      stopped = true;
      onCode(code);
      return;
    }
    schedule(MIN_INTERVAL_MS);
  };

  schedule(0);
  return () => {
    stopped = true;
    if (frameHandle !== null) v.cancelVideoFrameCallback?.(frameHandle);
    if (timer !== null) clearTimeout(timer);
  };
}
