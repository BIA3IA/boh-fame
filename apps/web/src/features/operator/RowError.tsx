import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { ApiError } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./OperatorCatalog.module.css";

/** Someone else settled it, or it is gone: what is on screen is old, and trying again can't work. */
export const isStale = (error: unknown) => error instanceof ApiError && ((error.code === "VERSION_CONFLICT" && error.retryable) || error.code === "GONE");

/**
 * The error of an operator's action, with «Ricarica» when the page is behind (409, 410).
 * `main`: nothing else can go on, so «Ricarica» is the main button. `focus`: the button pressed
 * is disabled or gone, so the focus comes here.
 */
export function RowError({ error, onReload, main = false, focus = false }: { error: Error | null; onReload: () => void; main?: boolean; focus?: boolean }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && focus) ref.current?.focus();
  }, [error, focus]);
  if (!error) return null;
  return (
    <div ref={ref} tabIndex={-1} className={styles.rowError}>
      <p className={f.error} role="alert">
        {error.message}
      </p>
      {isStale(error) ? (
        <Button
          variant={main ? "primary" : "secondary"}
          onClick={() => {
            onReload();
            void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
          }}
        >
          Ricarica
        </Button>
      ) : null}
    </div>
  );
}
