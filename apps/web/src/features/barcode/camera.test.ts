import { describe, expect, it, vi } from "vitest";
import { fakeStream, fakeTrack } from "./fakes.ts";
import { CAMERA_CONSTRAINTS, CameraError, cameraFailure, hasCamera, openCamera, setTorch, stopCamera, torchTrack } from "./camera.ts";

const domError = (name: string) => Object.assign(new Error(name), { name });

describe("camera (codice-a-barre.md §2.1, §2.4)", () => {
  it("asks for the back camera, video only", async () => {
    const stream = fakeStream();
    const getUserMedia = vi.fn(() => Promise.resolve(stream));
    expect(await openCamera({ getUserMedia })).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith(CAMERA_CONSTRAINTS);
    expect(CAMERA_CONSTRAINTS.audio).toBe(false);
    expect(CAMERA_CONSTRAINTS.video).toMatchObject({ facingMode: { ideal: "environment" } });
  });

  it("is unavailable without the camera API (an insecure page)", async () => {
    await expect(openCamera(undefined)).rejects.toMatchObject({ reason: "unavailable" });
    expect(await hasCamera(undefined)).toBe(false);
  });

  it.each([
    ["NotAllowedError", "denied"],
    ["SecurityError", "denied"],
    ["NotFoundError", "no_camera"],
    ["OverconstrainedError", "no_camera"],
    ["NotReadableError", "failed"],
    ["AbortError", "failed"],
  ] as const)("tells %s apart as %s", async (name, reason) => {
    const err = await openCamera({ getUserMedia: () => Promise.reject(domError(name)) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CameraError);
    expect((err as CameraError).reason).toBe(reason);
    expect(cameraFailure(domError(name))).toBe(reason);
  });

  it("stops every track, and does not mind nothing to stop", () => {
    const stream = fakeStream([fakeTrack(), fakeTrack()]);
    stopCamera(stream);
    for (const t of stream.tracks) expect(t.stop).toHaveBeenCalledTimes(1);
    expect(() => stopCamera(null)).not.toThrow();
  });

  it("knows whether there is a camera before asking permission, or that the browser does not say", async () => {
    const getUserMedia = vi.fn();
    const list = (kinds: string[]) => () => Promise.resolve(kinds.map((kind) => ({ kind }) as MediaDeviceInfo));
    expect(await hasCamera({ getUserMedia, enumerateDevices: list(["audioinput", "videoinput"]) })).toBe(true);
    expect(await hasCamera({ getUserMedia, enumerateDevices: list(["audioinput"]) })).toBe(false);
    expect(await hasCamera({ getUserMedia })).toBeNull();
    expect(await hasCamera({ getUserMedia, enumerateDevices: () => Promise.reject(new Error("x")) })).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("offers the torch only when the track has one", async () => {
    expect(torchTrack(fakeStream([fakeTrack()]))).toBeNull();
    const track = fakeTrack({ torch: true });
    expect(torchTrack(fakeStream([track]))).toBe(track);
    expect(await setTorch(track, true)).toBe(true);
    expect(track.applyConstraints).toHaveBeenCalledWith({ advanced: [{ torch: true }] });
  });
});
