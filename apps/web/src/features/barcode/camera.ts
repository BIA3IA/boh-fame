/**
 * Opening and closing the camera for the barcode reader (`docs/algoritmi/codice-a-barre.md`
 * §2.1, §2.4 and «Per chi scrive il codice» B). Frames never leave the page: the stream goes to
 * a <video> and to the reader, nothing else.
 */

/**
 * - `unavailable`: no camera API here (an insecure context such as `http://` on a LAN, an old
 *   browser): only the field is shown.
 * - `denied`: the person or the browser said no.
 * - `no_camera`: no camera, or none that fits.
 * - `failed`: anything else (camera busy in another app…).
 */
export type CameraFailure = "unavailable" | "denied" | "no_camera" | "failed";

export class CameraError extends Error {
  readonly reason: CameraFailure;
  constructor(reason: CameraFailure, cause?: unknown) {
    super(`Camera: ${reason}`, { cause });
    this.name = "CameraError";
    this.reason = reason;
  }
}

/** The back camera when there is one, at a size that reads a barcode without heating the phone. */
export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
};

type Media = Pick<MediaDevices, "getUserMedia"> & Partial<Pick<MediaDevices, "enumerateDevices">>;

const pageMedia = (): Media | undefined =>
  typeof navigator === "undefined" ? undefined : (navigator.mediaDevices as MediaDevices | undefined);

/** Whether this page can ask for the camera at all (secure context, API present). */
export function cameraApiPresent(media: Media | undefined = pageMedia()): media is Media {
  return typeof media?.getUserMedia === "function";
}

/**
 * Whether there is a camera, asked before any permission prompt: browsers list the kinds of
 * devices (not their names) without permission. `null` when the browser does not say.
 */
export async function hasCamera(media: Media | undefined = pageMedia()): Promise<boolean | null> {
  if (!cameraApiPresent(media)) return false;
  if (typeof media.enumerateDevices !== "function") return null;
  try {
    const devices = await media.enumerateDevices();
    return devices.some((d) => d.kind === "videoinput");
  } catch {
    return null;
  }
}

export function cameraFailure(err: unknown): CameraFailure {
  const name = err instanceof Error || (typeof err === "object" && err !== null && "name" in err) ? String((err as { name: unknown }).name) : "";
  // SecurityError: a Permissions-Policy or an insecure context forbids it, which to the
  // person looks the same as a refusal.
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return "no_camera";
  return "failed";
}

export async function openCamera(media: Media | undefined = pageMedia()): Promise<MediaStream> {
  if (!cameraApiPresent(media)) throw new CameraError("unavailable");
  try {
    return await media.getUserMedia(CAMERA_CONSTRAINTS);
  } catch (err) {
    throw new CameraError(cameraFailure(err), err);
  }
}

/** Stops every track: the camera light goes off. Safe to call twice or with null. */
export function stopCamera(stream: MediaStream | null | undefined): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

type TorchCapabilities = MediaTrackCapabilities & { torch?: boolean };

/** Only when the track says it has one: in practice Android. */
export function torchTrack(stream: MediaStream): MediaStreamTrack | null {
  const [track] = stream.getVideoTracks();
  if (!track || typeof track.getCapabilities !== "function") return null;
  return (track.getCapabilities() as TorchCapabilities).torch === true ? track : null;
}

export async function setTorch(track: MediaStreamTrack, on: boolean): Promise<boolean> {
  try {
    await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
    return true;
  } catch {
    return false;
  }
}
