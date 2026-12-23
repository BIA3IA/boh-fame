import { ScanBarcode } from "lucide-react";
import { Component, type FormEvent, lazy, type ReactNode, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import f from "../forms.module.css";
import { cameraApiPresent, hasCamera } from "./camera.ts";
import { manualCode, type ScannedCode } from "./code.ts";
import { readerMightWork } from "./detector.ts";
import type { ScanEnd } from "./ScannerDialog.tsx";
import styles from "./barcode.module.css";

// The camera view and its reader are a chunk of their own: nobody downloads them before
// pressing «Scansiona» (codice-a-barre.md §8).
const ScannerDialog = lazy(() => import("./ScannerDialog.tsx").then((m) => ({ default: m.ScannerDialog })));

/** What the person sees when the camera route ends without a code (§2.4). */
export const END_TEXT: Partial<Record<ScanEnd, string>> = {
  denied: "Per leggere il codice serve la fotocamera. Puoi riattivarla dalle impostazioni del browser, o scrivere il numero qui sotto.",
  no_camera: "Non trovo una fotocamera: scrivi il numero qui sotto.",
  unavailable: "Qui il browser non apre la fotocamera: scrivi il numero qui sotto.",
  failed: "La fotocamera non si è accesa: forse la sta usando un'altra app. Riprova, o scrivi il numero qui sotto.",
  reader: "Non riesco a caricare il lettore: scrivi il numero qui sotto.",
};

type CameraState = "checking" | "yes" | "no";

/**
 * The camera view's own chunk did not download (offline): the field and «Non riesco a caricare il
 * lettore», instead of the page's error screen.
 */
class ChunkFailed extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onFail();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * «Scansiona» and, always next to it, the field to type the number (§2.3). Without a camera, or
 * where no reader can run, only the field. The code reaches `onCode` already checked by
 * `parseBarcode`, in its single form.
 */
export function BarcodeButton({ onCode, onStart }: { onCode: (code: ScannedCode) => void; /** A new try began (typing, «Scansiona»): the last result is old news. */ onStart?: () => void }) {
  const [camera, setCamera] = useState<CameraState>(() => (cameraApiPresent() && readerMightWork() ? "checking" : "no"));
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // A code from the camera waits until the dialog is gone: closing a modal dialog gives the
  // focus back to «Scansiona», which would undo wherever `onCode` sends it.
  const [fromCamera, setFromCamera] = useState<ScannedCode | null>(null);
  const onCodeRef = useRef(onCode);
  useLayoutEffect(() => {
    onCodeRef.current = onCode;
  });
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scanRef = useRef<HTMLButtonElement>(null);
  const inputId = useId();
  const errorId = useId();
  const noticeId = useId();

  useEffect(() => {
    if (camera !== "checking") return;
    let live = true;
    void hasCamera().then((has) => {
      // `null`: the browser does not say; the button stays and getUserMedia will tell.
      if (live) setCamera(has === false ? "no" : "yes");
    });
    return () => {
      live = false;
    };
  }, [camera]);

  useEffect(() => {
    if (!fromCamera || scanning) return;
    setFromCamera(null);
    onCodeRef.current(fromCamera);
  }, [fromCamera, scanning]);

  const onEnd = (why: ScanEnd) => {
    setScanning(false);
    setNotice(END_TEXT[why] ?? null);
    if (why === "no_camera" || why === "unavailable") setCamera("no");
    // Closed by hand: back to the button that opened it. Otherwise to the field.
    if (why === "closed") requestAnimationFrame(() => scanRef.current?.focus());
    else requestAnimationFrame(() => inputRef.current?.focus());
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const result = manualCode(value);
    if (!result.ok) {
      setError(result.message);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setNotice(null);
    setValue("");
    onCode(result.code);
  };

  const canScan = camera !== "no";

  return (
    <div className={styles.entry}>
      {canScan ? (
        <Button
          ref={scanRef}
          className={styles.scan}
          disabled={camera === "checking" || scanning}
          onClick={() => {
            setNotice(null);
            setScanning(true);
            onStart?.();
          }}
        >
          <Icon as={ScanBarcode} />
          Scansiona
        </Button>
      ) : null}
      {notice ? (
        <p id={noticeId} className={styles.notice} role="alert">
          {notice}
        </p>
      ) : null}
      <form className={styles.manual} onSubmit={submit} noValidate aria-label="Codice a barre scritto a mano">
        <div className={`${f.field} ${styles.codeField}`}>
          <label htmlFor={inputId} className={f.label}>
            {canScan ? "Oppure scrivi il numero" : "Numero del codice a barre"}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            className={`${f.input} num`}
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="done"
            maxLength={24}
            placeholder="Solo le cifre"
            value={value}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
              onStart?.();
            }}
          />
        </div>
        <Button type="submit" variant="secondary" className="fill-narrow">
          Usa il numero
        </Button>
      </form>
      {error ? (
        <p id={errorId} className={f.error} role="alert">
          {error}
        </p>
      ) : null}
      {scanning ? (
        <ChunkFailed onFail={() => onEnd("reader")}>
          <Suspense fallback={null}>
          <ScannerDialog
            onEnd={onEnd}
            onCode={(code) => {
              setScanning(false);
              setNotice(null);
              setFromCamera(code);
            }}
          />
          </Suspense>
        </ChunkFailed>
      ) : null}
    </div>
  );
}
