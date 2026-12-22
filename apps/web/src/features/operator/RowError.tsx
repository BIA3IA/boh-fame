import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../../components/ui/Button.tsx";
import { ApiError } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./OperatorCatalog.module.css";

/** Someone else settled it, or it is gone: what is on screen is old, and trying again can't work. */
const isStale = (error: unknown) => error instanceof ApiError && ((error.code === "VERSION_CONFLICT" && error.retryable) || error.code === "GONE");

/** The error of an operator's action, with «Ricarica» when the page is behind (409, 410). */
export function RowError({ error, onReload }: { error: Error | null; onReload: () => void }) {
  const qc = useQueryClient();
  if (!error) return null;
  return (
    <div className={styles.rowError}>
      <p className={f.error} role="alert">
        {error.message}
      </p>
      {isStale(error) ? (
        <Button
          variant="secondary"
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
