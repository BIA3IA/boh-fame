import { ImportLimits, type ImportItem, type RecipeDraft } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useRef } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { importBatchQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./import.module.css";

/** «Non la voglio», «Annulla» and «Rimettila» on a draft to check (docs/algoritmi/import.md §4.3). */

export const DISCARD_LABEL = "Non la voglio";

/** The draft just discarded, carried to the page that opens next. */
export interface DiscardedState {
  discarded?: { id: string; title: string; version: number };
}

export const restoreDraft = (id: string, expectedVersion: number) => api<RecipeDraft>(`/recipe-drafts/${id}/restore`, { method: "POST", body: { expectedVersion } });

/** The last day «Rimettila» is sure to work: the cleanup runs the night after. */
export function restorableUntil(discardedAt: string): string {
  const d = new Date(discardedAt);
  d.setDate(d.getDate() + ImportLimits.discardedDraftDays);
  return d.toLocaleDateString("it-IT", { day: "numeric", month: "long" });
}

/** What just happened, with its way back. It takes the focus when it appears: the button pressed is gone. */
export function Outcome({ children, action, error, focusRef }: { children: ReactNode; action?: ReactNode; error?: Error | null; focusRef?: RefObject<HTMLDivElement | null> }) {
  const own = useRef<HTMLDivElement>(null);
  const ref = focusRef ?? own;
  useEffect(() => {
    // After the page's title, which takes the focus on arrival.
    const frame = requestAnimationFrame(() => ref.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [ref]);
  return (
    <div ref={ref} tabIndex={-1} role="status" className={styles.outcome}>
      <p>{children}</p>
      {action}
      {error ? (
        <p className={f.error} role="alert">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * «Scartata: «Titolo».» with «Annulla», on the page that follows. What it says comes from the
 * import as it is now, so it stays true after a reload, or if the row was used instead.
 */
export function DiscardNotice({
  discarded,
  batchId,
  onOpen,
}: {
  discarded: NonNullable<DiscardedState["discarded"]>;
  batchId: string | null;
  /** Before «Aprila» leaves the page (a form with changes asks first). */
  onOpen?: (e: MouseEvent) => void;
}) {
  const qc = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const batch = useQuery({ ...importBatchQuery(batchId ?? ""), enabled: !!batchId });
  const item: ImportItem | undefined = batch.data?.items.find((i) => i.draftId === discarded.id);
  const restore = useMutation({
    mutationFn: () => restoreDraft(discarded.id, item?.draftVersion ?? discarded.version),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: queryKeys.imports });
      box.current?.focus();
    },
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.imports }),
  });
  // Not loaded yet, or deleted by the cleanup: nothing to say.
  if (batchId && !item) return null;
  const back = item?.status === "ready" || (item?.status !== "cancelled" && restore.isSuccess);
  if (back && !restore.isSuccess) return null;
  return back ? (
    <Outcome
      focusRef={box}
      action={
        <ButtonLink to={`/importazioni/${discarded.id}`} variant="secondary" onClick={onOpen} aria-label={`Aprila: ${discarded.title}`}>
          Aprila
        </ButtonLink>
      }
    >
      Rimessa tra quelle da controllare: «{discarded.title}».
    </Outcome>
  ) : (
    <Outcome
      focusRef={box}
      error={restore.error}
      action={
        <Button variant="secondary" disabled={restore.isPending} onClick={() => restore.mutate()} aria-label={`Annulla: rimetti ${discarded.title} tra quelle da controllare`}>
          {restore.isPending ? "La rimetto…" : "Annulla"}
        </Button>
      }
    >
      Scartata: «{discarded.title}».
    </Outcome>
  );
}
