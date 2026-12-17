import type { ReactNode } from "react";
import { ApiError } from "../../lib/api.ts";
import { Button } from "./Button.tsx";
import styles from "./Status.module.css";

/** Shared page states (spec §5.6): loading, empty, recoverable error, unauthorized. */
export function Loading({ label = "Un attimo…" }: { label?: string }) {
  return (
    <div className={`${styles.box} ${styles.loading}`} role="status" aria-live="polite">
      <span className={styles.dots} aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className={styles.muted}>{label}</span>
    </div>
  );
}

/** A plate with a question mark: "nothing here yet", in the brand colours. */
function EmptyArt() {
  return (
    <svg className={styles.emptyArt} viewBox="0 0 72 72" aria-hidden="true" focusable="false">
      <circle className={styles.artPlate} cx="36" cy="38" r="27" strokeWidth="2" />
      <circle className={styles.artRim} cx="36" cy="38" r="18" fill="none" strokeWidth="2" strokeDasharray="4 5" />
      <path className={styles.artMark} d="M30.5 32.5a5.5 5.5 0 1 1 7.8 5c-1.5.7-2.3 1.8-2.3 3.3v1.2" fill="none" strokeWidth="3.5" strokeLinecap="round" />
      <circle className={styles.artDot} cx="36" cy="48" r="2.3" />
    </svg>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={`${styles.box} ${styles.empty}`}>
      <EmptyArt />
      <p className={styles.title}>{title}</p>
      {children ? <div className={styles.muted}>{children}</div> : null}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message =
    error instanceof ApiError ? error.message : "Qualcosa è andato storto. Riprova tra poco; i dati che hai inserito restano qui.";
  return (
    <div className={`${styles.box} ${styles.error}`} role="alert">
      <p className={styles.title}>Non ci siamo riusciti</p>
      <p className={styles.muted}>{message}</p>
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          Riprova
        </Button>
      ) : null}
    </div>
  );
}
