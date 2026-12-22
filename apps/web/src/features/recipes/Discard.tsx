import type { ImportItem, RecipeDraft } from "@boh/contracts";
import { zonedDate } from "@boh/domain";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { importBatchQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./import.module.css";
import { outcomeOf } from "./importReport.ts";

/** «Non la voglio», «Annulla» and «Rimettila» on a draft to check (docs/algoritmi/import.md §4.3). */

export const DISCARD_LABEL = "Non la voglio";

/** The draft just discarded, carried to the page that opens next. */
export interface DiscardedState {
  discarded?: { id: string; title: string; version: number };
}

export const restoreDraft = (id: string, expectedVersion: number) => api<RecipeDraft>(`/recipe-drafts/${id}/restore`, { method: "POST", body: { expectedVersion } });

/**
 * «Rimettila» on a row, and what the row is now: to check again, or `duplicate` if its page was saved
 * meanwhile. null: its import no longer has it, because the page was imported again later.
 */
export async function restoreRow(qc: QueryClient, item: Pick<ImportItem, "id" | "draftId" | "draftVersion">, batchId: string): Promise<ImportItem | null | undefined> {
  await restoreDraft(item.draftId!, item.draftVersion!);
  await qc.invalidateQueries({ queryKey: queryKeys.imports });
  // Asked again only if it is not on screen: there it has just been. Unknown is not an error: it is back.
  const b = await qc.fetchQuery({ ...importBatchQuery(batchId), staleTime: Infinity }).catch(() => undefined);
  return b && (b.items.find((i) => i.id === item.id) ?? null);
}

/** «28 dicembre», the last day «Rimettila» is sure to work; null when it is past and the draft is still there. */
export function restorableDay(until: string | null): string | null {
  if (!until || until < zonedDate(new Date())) return null;
  return new Date(`${until}T12:00:00`).toLocaleDateString("it-IT", { day: "numeric", month: "long" });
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

/** Its page was saved meanwhile, by you or by someone else: there is nothing to check any more. */
export function AlreadyThere({ item, title, focusRef }: { item: ImportItem; title: string; focusRef?: RefObject<HTMLDivElement | null> }) {
  return (
    <Outcome
      focusRef={focusRef}
      action={
        item.recipeId ? (
          <ButtonLink to={`/ricette/${item.recipeId}`} variant="secondary" aria-label={`Apri la ricetta: ${title}`}>
            Apri la ricetta
          </ButtonLink>
        ) : null
      }
    >
      {outcomeOf(item) === "yours" ? "È già tra le tue ricette" : "È già nel catalogo"}: «{title}».
    </Outcome>
  );
}

/**
 * «Scartata: «Titolo».» with «Annulla», on the page that follows. What it says comes from the
 * import as it is now, so it stays true after a reload, or if the row was used instead.
 */
export function DiscardNotice({ discarded, batchId }: { discarded: NonNullable<DiscardedState["discarded"]>; batchId: string | null }) {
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
  if (item?.status === "duplicate") return <AlreadyThere item={item} title={discarded.title} focusRef={box} />;
  const back = item?.status === "ready" || (item?.status !== "cancelled" && restore.isSuccess);
  if (back && !restore.isSuccess) return null;
  return back ? (
    <Outcome
      focusRef={box}
      action={
        <ButtonLink to={`/importazioni/${discarded.id}`} variant="secondary" aria-label={`Aprila: ${discarded.title}`}>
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
