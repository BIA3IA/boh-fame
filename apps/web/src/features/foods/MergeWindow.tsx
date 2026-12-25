import type { OwnFood, OwnMergeRequest, OwnMergeResponse } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Loading } from "../../components/ui/Status.tsx";
import { Window, WindowActions } from "../../components/ui/Window.tsx";
import { api } from "../../lib/api.ts";
import { ownMergePreviewQuery, ownUnmergePreviewQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { isStale, RowError } from "../operator/RowError.tsx";
import { type Fact, mergeFacts, quoted, undoFacts } from "./copy.ts";
import { FoodName } from "./FoodName.tsx";
import styles from "./foods.module.css";
import { type Merge, undoMerge } from "./undo.ts";

function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className={styles.facts}>
      {facts.map((fact) => (
        <div key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>{fact.text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the window tells before the button: it takes the focus back when it is read again. */
function useChanges() {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  const changes = (title: string, children: ReactNode) => (
    <section ref={ref} tabIndex={-1} className={styles.changes} aria-labelledby={id} aria-live="polite">
      <h3 id={id} className={styles.changesTitle}>
        {title}
      </h3>
      {children}
    </section>
  );
  return { ref, changes };
}

/** Closing after something went wrong: what the page shows may be old too. */
const useLeave = (failed: boolean, onClose: () => void) => {
  const qc = useQueryClient();
  return () => {
    onClose();
    if (failed) void qc.invalidateQueries({ queryKey: queryKeys.ownFoods });
  };
};

/**
 * Two of one's own foods into one: which name stays, what changes, and the button that does it. The
 * preview of the other choice is asked for together, so changing one's mind moves nothing.
 */
export function MergeWindow({ first, second, onDone, onClose }: { first: OwnFood; second: OwnFood; onDone: (merge: Merge) => void; onClose: () => void }) {
  const name = useId();
  const { ref, changes } = useChanges();
  // The id: the list may be read again meanwhile, and its foods be other objects.
  const [staysId, setStaysId] = useState(first.id);
  const [stays, goes] = staysId === first.id ? [first, second] : [second, first];
  const previews = { [first.id]: useQuery(ownMergePreviewQuery(second.id, first.id)), [second.id]: useQuery(ownMergePreviewQuery(first.id, second.id)) };
  const preview = previews[stays.id]!;
  const merge = useMutation({
    // The fingerprint is of the preview on screen: if it is no longer true the answer is 409.
    mutationFn: (fingerprint: string) =>
      api<OwnMergeResponse>("/ingredients/own/merges", { method: "POST", body: { sourceId: goes.id, targetId: stays.id, fingerprint } satisfies OwnMergeRequest }),
    onSuccess: ({ mergeId }) => onDone({ id: mergeId, source: goes, target: stays }),
  });
  const leave = useLeave(preview.isError || merge.isError, onClose);
  const reload = () => {
    ref.current?.focus();
    merge.reset();
    for (const p of Object.values(previews)) void p.refetch();
  };
  const ready = preview.isSuccess && preview.data.allowed && !isStale(merge.error) ? preview.data : null;
  const busy = merge.isPending;
  return (
    <Window title="Unisci due alimenti" busy={busy} onClose={leave}>
      <fieldset className={styles.choice} disabled={busy}>
        <legend className={f.label}>Quale nome resta?</legend>
        {[first, second].map((food) => (
          <label key={food.id} className={styles.option}>
            <input
              type="radio"
              name={name}
              checked={staysId === food.id}
              onChange={() => {
                setStaysId(food.id);
                merge.reset();
              }}
            />
            <FoodName food={food} />
          </label>
        ))}
      </fieldset>
      {changes(
        "Che cosa cambia",
        preview.isPending ? (
          <Loading label="Guardo che cosa cambia…" />
        ) : preview.isError ? (
          <RowError error={preview.error} onReload={reload} />
        ) : preview.data.allowed ? (
          <Facts facts={mergeFacts(preview.data.outcome)} />
        ) : (
          <p className={f.error}>{preview.data.message}</p>
        ),
      )}
      <RowError error={merge.error} onReload={reload} main focus />
      <WindowActions>
        {ready || preview.isPending ? (
          // aria-disabled, not disabled: the button keeps the focus while the two are merged.
          <Button aria-disabled={busy || !ready || preview.isFetching || undefined} onClick={() => (ready && !busy && !preview.isFetching ? merge.mutate(ready.fingerprint) : undefined)}>
            {busy ? "Unisco…" : "Unisci"}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={busy} onClick={leave}>
          Annulla
        </Button>
      </WindowActions>
    </Window>
  );
}

/** Undoing a merge: what comes back, and what doesn't. */
export function UndoWindow({ merge, onDone, onClose }: { merge: Merge; onDone: () => void; onClose: () => void }) {
  const { ref, changes } = useChanges();
  const preview = useQuery(ownUnmergePreviewQuery(merge.id));
  const undo = useMutation({ mutationFn: (fingerprint: string) => undoMerge(merge.id, fingerprint), onSuccess: onDone });
  const leave = useLeave(preview.isError || undo.isError, onClose);
  const reload = () => {
    ref.current?.focus();
    undo.reset();
    void preview.refetch();
  };
  const ready = preview.isSuccess && !isStale(undo.error) ? preview.data : null;
  const busy = undo.isPending;
  return (
    <Window title="Annulla l'unione" busy={busy} onClose={leave}>
      <p>
        {quoted(merge.source)} e {quoted(merge.target)} tornano due alimenti.
      </p>
      {changes(
        "Che cosa cambia",
        preview.isPending ? (
          <Loading label="Guardo che cosa torna…" />
        ) : preview.isError ? (
          <RowError error={preview.error} onReload={reload} />
        ) : (
          <Facts facts={undoFacts(preview.data.outcome)} />
        ),
      )}
      <RowError error={undo.error} onReload={reload} main focus />
      <WindowActions>
        {ready || preview.isPending ? (
          <Button aria-disabled={busy || !ready || preview.isFetching || undefined} onClick={() => (ready && !busy && !preview.isFetching ? undo.mutate(ready.fingerprint) : undefined)}>
            {busy ? "Annullo…" : "Annulla l'unione"}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={busy} onClick={leave}>
          Lascia uniti
        </Button>
      </WindowActions>
    </Window>
  );
}
