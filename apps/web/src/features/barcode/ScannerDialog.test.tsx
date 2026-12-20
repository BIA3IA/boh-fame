import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../../test-utils.tsx";
import { CameraError } from "./camera.ts";
import type { DetectedCode, Detector } from "./detector.ts";
import { fakeStream, fakeTrack, stubDialog, syntheticCode } from "./fakes.ts";
import { ScannerDialog, SLOW_AFTER_MS } from "./ScannerDialog.tsx";

const CODE = syntheticCode(7);

/** A reader that answers what the test pushes, then nothing. */
function fakeDetector() {
  const queue: DetectedCode[][] = [];
  const detector: Detector = { detect: vi.fn(() => Promise.resolve(queue.shift() ?? [])) };
  return { detector, see: (...readings: DetectedCode[][]) => queue.push(...readings) };
}

let unstubDialog = () => undefined as void;
beforeEach(() => {
  unstubDialog = stubDialog();
  // jsdom plays no video: a frame is "there" and play() resolves.
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 4 });
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as Navigator, { vibrate: vi.fn(() => true) }));
});

afterEach(() => {
  unstubDialog();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLMediaElement.prototype, "readyState");
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

function setup(over: { open?: () => Promise<MediaStream>; loadDetector?: () => Promise<{ detector: Detector }> } = {}) {
  const stream = fakeStream([fakeTrack()]);
  const reader = fakeDetector();
  const open = over.open ?? vi.fn(() => Promise.resolve(stream));
  const loadDetector = over.loadDetector ?? vi.fn(() => Promise.resolve({ detector: reader.detector }));
  const onCode = vi.fn();
  const onEnd = vi.fn();
  const utils = render(<ScannerDialog onCode={onCode} onEnd={onEnd} open={open} loadDetector={loadDetector} />);
  const stopped = () => stream.tracks.every((t) => t.stop.mock.calls.length > 0);
  return { ...utils, stream, reader, open, loadDetector, onCode, onEnd, stopped };
}

describe("ScannerDialog: the camera's life (codice-a-barre.md §2.1)", () => {
  it("starts the camera and the reader together, reads a code twice, then switches the camera off", async () => {
    const { reader, open, loadDetector, onCode, stopped } = setup();
    expect(open).toHaveBeenCalledTimes(1);
    expect(loadDetector).toHaveBeenCalledTimes(1);
    reader.see([{ rawValue: CODE, format: "ean_13" }], [{ rawValue: CODE, format: "ean_13" }]);
    expect(await screen.findByText(/Tieni il codice dentro il riquadro/)).toBeInTheDocument();
    await vi.waitFor(() => expect(onCode).toHaveBeenCalledWith({ gtin: CODE, kind: "gtin", format: "ean_13", via: "camera" }));
    expect(stopped()).toBe(true);
    expect(navigator.vibrate).toHaveBeenCalledWith(50);
  });

  it("switches the camera off when closed with the button or with Esc", async () => {
    const user = userEvent.setup();
    const a = setup();
    await screen.findByText(/Tieni il codice/);
    await user.click(screen.getByRole("button", { name: "Chiudi" }));
    expect(a.stopped()).toBe(true);
    expect(a.onEnd).toHaveBeenCalledWith("closed");
    a.unmount();

    const b = setup();
    await screen.findByText(/Tieni il codice/);
    const dialog = b.container.querySelector("dialog")!;
    act(() => {
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    });
    expect(b.stopped()).toBe(true);
    expect(b.onEnd).toHaveBeenCalledWith("closed");
  });

  it("switches the camera off when the page is unmounted or hidden (another app, a locked phone)", async () => {
    const a = setup();
    await screen.findByText(/Tieni il codice/);
    a.unmount();
    expect(a.stopped()).toBe(true);

    const b = setup();
    await screen.findByText(/Tieni il codice/);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(b.stopped()).toBe(true);
    expect(b.onEnd).toHaveBeenCalledWith("closed");
  });

  it("stops a camera that turns on after the dialog was closed", async () => {
    const late = deferred<MediaStream>();
    const stream = fakeStream([fakeTrack()]);
    const { unmount } = setup({ open: () => late.promise });
    unmount();
    await act(async () => late.resolve(stream));
    expect(stream.tracks[0]!.stop).toHaveBeenCalled();
  });

  it("«Chiudi» while the camera is still starting: it stays off, no reading starts, one end only", async () => {
    const user = userEvent.setup();
    const late = deferred<MediaStream>();
    const stream = fakeStream([fakeTrack()]);
    const reader = fakeDetector();
    const onEnd = vi.fn();
    // The parent does not unmount it: the dialog itself must not go on.
    render(<ScannerDialog onCode={vi.fn()} onEnd={onEnd} open={() => late.promise} loadDetector={() => Promise.resolve({ detector: reader.detector })} />);
    await user.click(screen.getByRole("button", { name: "Chiudi" }));
    await act(async () => late.resolve(stream));
    expect(stream.tracks[0]!.stop).toHaveBeenCalled();
    expect(reader.detector.detect).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Chiudi" }));
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("treats the browser closing the dialog by itself (Android back) as «Chiudi»", async () => {
    const { container, onEnd, stopped } = setup();
    await screen.findByText(/Tieni il codice/);
    act(() => {
      container.querySelector("dialog")!.dispatchEvent(new Event("close"));
    });
    expect(onEnd).toHaveBeenCalledWith("closed");
    expect(stopped()).toBe(true);
  });

  it("ends with the reason when the camera is refused or missing", async () => {
    const denied = setup({ open: () => Promise.reject(new CameraError("denied")) });
    await vi.waitFor(() => expect(denied.onEnd).toHaveBeenCalledWith("denied"));
    denied.unmount();
    const none = setup({ open: () => Promise.reject(new CameraError("no_camera")) });
    await vi.waitFor(() => expect(none.onEnd).toHaveBeenCalledWith("no_camera"));
  });

  it("ends with «reader» and switches the camera off when the library does not load", async () => {
    const { onEnd, stopped } = setup({ loadDetector: () => Promise.reject(new Error("offline")) });
    await vi.waitFor(() => expect(onEnd).toHaveBeenCalledWith("reader"));
    expect(stopped()).toBe(true);
  });

  it("hands over to the field with «Scrivi il numero»", async () => {
    const user = userEvent.setup();
    const { onEnd, stopped } = setup();
    await user.click(screen.getByRole("button", { name: "Scrivi il numero" }));
    expect(onEnd).toHaveBeenCalledWith("manual");
    expect(stopped()).toBe(true);
  });

  it("offers the torch only when the camera has one", async () => {
    const plain = setup();
    await screen.findByText(/Tieni il codice/);
    expect(screen.queryByRole("button", { name: "Torcia" })).toBeNull();
    plain.unmount();

    const user = userEvent.setup();
    const track = fakeTrack({ torch: true });
    setup({ open: () => Promise.resolve(fakeStream([track])) });
    const torch = await screen.findByRole("button", { name: "Torcia" });
    expect(torch).toHaveAttribute("aria-pressed", "false");
    await user.click(torch);
    expect(track.applyConstraints).toHaveBeenCalledWith({ advanced: [{ torch: true }] });
    await vi.waitFor(() => expect(torch).toHaveAttribute("aria-pressed", "true"));
  });

  it("gives a hint after 20 seconds without a reading", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      setup();
      await vi.waitFor(() => expect(screen.getByText(/Tieni il codice/)).toBeInTheDocument());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS);
      });
      expect(screen.getByRole("status")).toHaveTextContent("Non riesco ancora a leggerlo. Avvicina il telefono");
    } finally {
      vi.useRealTimers();
    }
  });
});
