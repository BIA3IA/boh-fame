import type { ReactNode } from "react";
import { ApiError } from "../../lib/api.ts";
import { Button } from "./Button.tsx";
import { EmptyArt, type EmptyArtKind } from "./EmptyArt.tsx";
import { LogoMark } from "./Logo.tsx";
import styles from "./Status.module.css";

/** Shared page states (spec §5.6): loading, empty, recoverable error, unauthorized. */
export function Loading({ label = "Un attimo…" }: { label?: string }) {
  return (
    <div className={`${styles.box} ${styles.loading}`} role="status" aria-live="polite">
      <LogoMark motion="loop" size={40} />
      <span className={styles.muted}>{label}</span>
    </div>
  );
}

/** `art`: a moving drawing for what the page holds (EmptyArt); without it, the logo. */
export function Empty({ title, art, children }: { title: string; art?: EmptyArtKind; children?: ReactNode }) {
  return (
    <div className={`${styles.box} ${styles.empty}`}>
      {art ? <EmptyArt kind={art} /> : <LogoMark className={styles.emptyMark} size={64} />}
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
