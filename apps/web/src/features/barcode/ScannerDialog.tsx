import { Flashlight, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { CameraError, type CameraFailure, openCamera, setTorch, stopCamera, torchTrack } from "./camera.ts";
import type { ScannedCode } from "./code.ts";
import { type Detector, makeDetector } from "./detector.ts";
import { startScanLoop } from "./scan.ts";
import styles from "./barcode.module.css";

/** Why the dialog closed without a code: a camera failure, the reader, or «Scrivi il numero». */
export type ScanEnd = CameraFailure | "reader" | "manual" | "closed";

/** After this long without a reading, a hint (§2.4). */
export const SLOW_AFTER_MS = 20_000;

type Phase = "camera" | "reader" | "scanning";

const PHASE_TEXT: Record<Phase, string> = {
  camera: "Accendo la fotocamera…",
  reader: "Preparo il lettore…",
  scanning: "Tieni il codice dentro il riquadro: lo leggo da solo.",
};

export interface ScannerDialogProps {
  onCode: (code: ScannedCode) => void;
  onEnd: (why: ScanEnd) => void;
  /** Tests pass a fake reader and camera. */
  loadDetector?: () => Promise<{ detector: Detector }>;
  open?: () => Promise<MediaStream>;
}

/**
 * The camera view (`codice-a-barre.md` §2 and «Per chi scrive il codice» B). The camera and the
 * reader start together, so the library downloads while the picture comes up. Every track stops
 * after a reading, on close, on unmount and when the page is hidden (another app, a locked
 * phone). No frame leaves this component.
 *
 * Loaded on demand (BarcodeButton imports it with lazy()).
 */
export function ScannerDialog({ onCode, onEnd, loadDetector = makeDetector, open = openCamera }: ScannerDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const titleId = useId();
  const [phase, setPhase] = useState<Phase>("camera");
  const [slow, setSlow] = useState(false);
  const [torch, setTorchTrack] = useState<MediaStreamTrack | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  // The latest callbacks, so a parent re-render never restarts the camera.
  const handlers = useRef({ onCode, onEnd });
  useLayoutEffect(() => {
    handlers.current = { onCode, onEnd };
  });
  // The one way out without a code, shared by the buttons, Esc and a hidden page: it also stops a
  // camera that is still starting and the reading loop.
  const endRef = useRef<(why: ScanEnd) => void>(() => undefined);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal?.();
    return () => dialog?.close?.();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let stopLoop: (() => void) | null = null;
    const end = (why: ScanEnd) => {
      if (cancelled) return;
      cancelled = true;
      stopLoop?.();
      stopCamera(streamRef.current);
      streamRef.current = null;
      handlers.current.onEnd(why);
    };
    endRef.current = end;
    const detectorReady = loadDetector();
    // Rejections are handled below; this keeps an early camera failure from leaving one unhandled.
    detectorReady.catch(() => undefined);

    void (async () => {
      let stream: MediaStream;
      try {
        stream = await open();
      } catch (err) {
        end(err instanceof CameraError ? err.reason : "failed");
        return;
      }
      if (cancelled) {
        stopCamera(stream);
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        // Autoplay with muted + playsinline normally starts it; a refusal here is not fatal.
        await Promise.resolve()
          .then(() => video.play())
          .catch(() => undefined);
      }
      if (cancelled) return;
      setTorchTrack(torchTrack(stream));
      setPhase("reader");
      let detector: Detector;
      try {
        ({ detector } = await detectorReady);
      } catch {
        end("reader");
        return;
      }
      if (cancelled || !video) return;
      setPhase("scanning");
      stopLoop = startScanLoop({
        video,
        detector,
        onCode: (code) => {
          if (cancelled) return;
          cancelled = true;
          stopCamera(streamRef.current);
          streamRef.current = null;
          navigator.vibrate?.(50);
          handlers.current.onCode(code);
        },
      });
    })();

    const onVisibility = () => {
      if (document.visibilityState === "hidden") end("closed");
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      cancelled = true;
      stopLoop?.();
      stopCamera(streamRef.current);
      streamRef.current = null;
    };
  }, [loadDetector, open]);

  useEffect(() => {
    if (phase !== "scanning") return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  const close = (why: ScanEnd) => endRef.current(why);

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      // Esc closes the camera only, not a window it was opened from (react-aria listens on its overlay).
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
      }}
      onCancel={(e) => {
        // Esc: we close it ourselves, so the camera stops with it.
        e.preventDefault();
        close("closed");
      }}
      // Closed by the browser without a «cancel» (Android back, some Esc): the same way out.
      onClose={() => close("closed")}
    >
      <div className={styles.dialogHead}>
        <h2 id={titleId} className={styles.dialogTitle}>
          Inquadra il codice a barre
        </h2>
        <Button variant="secondary" className={styles.iconButton} aria-label="Chiudi" onClick={() => close("closed")}>
          <Icon as={X} />
        </Button>
      </div>
      <div className={styles.viewport}>
        <video ref={videoRef} className={styles.video} playsInline muted autoPlay aria-hidden="true" />
        <div className={styles.finder} aria-hidden="true">
          <span className={styles.window} />
        </div>
      </div>
      <p role="status" className={styles.status}>
        {slow && phase === "scanning" ? "Non riesco ancora a leggerlo. Avvicina il telefono, inclinalo un po' per togliere i riflessi, oppure scrivi il numero." : PHASE_TEXT[phase]}
      </p>
      <div className={styles.dialogActions}>
        {torch ? (
          <Button
            variant="secondary"
            aria-pressed={torchOn}
            onClick={() => {
              const next = !torchOn;
              void setTorch(torch, next).then((ok) => {
                if (ok) setTorchOn(next);
              });
            }}
          >
            <Icon as={Flashlight} />
            Torcia
          </Button>
        ) : null}
        <Button variant="secondary" onClick={() => close("manual")}>
          Scrivi il numero
        </Button>
      </div>
    </dialog>
  );
}
