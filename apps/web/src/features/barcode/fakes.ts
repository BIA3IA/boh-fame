import { gs1CheckDigit } from "@boh/domain";
import { vi } from "vitest";

/** Test doubles for the barcode reader: tracks, streams and synthetic codes. Tests only. */

/**
 * A synthetic EAN-13 with prefix 952, which GS1 keeps for examples (codice-a-barre.md §G), and
 * the right check digit. Never a real product's code.
 */
export function syntheticCode(n: number): string {
  const body = `952${String(n).padStart(9, "0")}`;
  return `${body}${gs1CheckDigit(body)}`;
}

/** The same code with its last digit off by one: the check digit no longer matches. */
export function wrongCheck(code: string): string {
  return `${code.slice(0, -1)}${(Number(code.at(-1)) + 1) % 10}`;
}

export function fakeTrack(capabilities: Record<string, unknown> = {}) {
  return {
    kind: "video",
    stop: vi.fn(),
    getCapabilities: () => capabilities,
    applyConstraints: vi.fn(() => Promise.resolve()),
  } as unknown as MediaStreamTrack & { stop: ReturnType<typeof vi.fn>; applyConstraints: ReturnType<typeof vi.fn> };
}

export function fakeStream(tracks = [fakeTrack()]) {
  return { getTracks: () => tracks, getVideoTracks: () => tracks, tracks } as unknown as MediaStream & { tracks: typeof tracks };
}

/** jsdom has no modal dialogs: showModal() and close() only toggle `open`. */
export function stubDialog() {
  const proto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  const had = { showModal: proto.showModal, close: proto.close };
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  return () => {
    proto.showModal = had.showModal;
    proto.close = had.close;
  };
}
