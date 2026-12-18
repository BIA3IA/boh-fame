import type { ReactNode } from "react";
import { ApiError } from "../../lib/api.ts";
import { Button } from "./Button.tsx";
import { LogoMark } from "./Logo.tsx";
import styles from "./Status.module.css";

/** Shared page states (spec §5.6): loading, empty, recoverable error, unauthorized. */
export function Loading({ label = "Un attimo…" }: { label?: string }) {
  return (
    <div className={`${styles.box} ${styles.loading}`} role="status" aria-live="polite">
      <LogoMark className={styles.loadingMark} motion="loop" />
      <span className={styles.muted}>{label}</span>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={`${styles.box} ${styles.empty}`}>
      <LogoMark className={styles.emptyMark} />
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
