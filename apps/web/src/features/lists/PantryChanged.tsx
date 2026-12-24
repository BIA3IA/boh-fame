import type { ListPantryChange, Recalculation, ShoppingItem, ShoppingList } from "@boh/contracts";
import { zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
import f from "../forms.module.css";
import styles from "./lists.module.css";
import { PricesChanged } from "./PricesChanged.tsx";
import { fromList, Preview, recalculationOf, useApplyRecalculation } from "./RecipesEditor.tsx";

interface Props {
  list: ShoppingList;
  isChecked: (i: ShoppingItem) => boolean;
  saving: boolean;
}

/** Rows of the list that ask for something else with the pantry of now; 0 while it is not known. */
function useRowsMoved({ list, isChecked }: Props): number {
  const toBuy = list.items.filter((i) => i.origin === "recipe" && i.state === "needed");
  // Everything taken: the shopping is done, and what is eaten since is not for this list.
  const shopped = toBuy.length > 0 && toBuy.every(isChecked);
  // One thing to press at a time: the calendar's notice counts the pantry of now too.
  const asks = list.status === "active" && !!list.context.pantryId && (!list.context.salesContextId || list.context.storeUsable) && !shopped && !list.calendar?.changes.length;
  // An answer about the pantry changes what is to buy, but not the version of the list.
  const answers = list.items.flatMap((i) => (i.content?.pantryCheck?.answer ? [`${i.id} ${i.content.pantryCheck.answer}`] : [])).join();
  const change = useQuery({
    queryKey: [...queryKeys.list(list.id), "pantry-change", list.version, answers],
    queryFn: ({ signal }) => api<ListPantryChange>(`/shopping-lists/${list.id}/pantry-change`, { signal }),
    enabled: asks,
    // The pantry has just been touched, a tap away: an answer of half a minute ago is the wrong one.
    staleTime: 0,
    // The whole list is computed again: when it opens, not each time the window is looked at.
    refetchOnWindowFocus: false,
    placeholderData: (before) => before,
    // Nobody asked for it: when it fails the list is still good.
    retry: false,
  });
  return asks && change.data?.version === list.version ? change.data.rows : 0;
}

/** What moved around a list since it was computed: the pantry first, because its preview brings the new prices too. */
export function ListChanged(props: Props) {
  const rows = useRowsMoved(props);
  return (
    <>
      <PantryChanged list={props.list} rows={rows} saving={props.saving} />
      {rows === 0 ? <PricesChanged {...props} /> : null}
    </>
  );
}

/** «La dispensa è cambiata» (docs/algoritmi/spesa.md §8): the same preview and apply of a change by hand. The list never changes by itself. */
function PantryChanged({ list, rows, saving }: { list: ShoppingList; rows: number; saving: boolean }) {
  return (
    <RecalcNotice
      list={list}
      saving={saving}
      show={rows > 0}
      id="pantry-changed"
      title="La dispensa è cambiata"
      hint={rows === 1 ? "Una riga della lista non torna più." : `${rows} righe della lista non tornano più.`}
      done="Fatto: la lista conta la dispensa di adesso."
    />
  );
}

/**
 * «Dosi da rifare»: a list computed before #209 went live (24/12/2026) with a bare number taken for people
 * (docs/decisions.md, «Lista: dosi scritte e pezzi interi»). Applying it takes the notice away.
 */
export function DosesChanged({ list, saving }: { list: ShoppingList; saving: boolean }) {
  return (
    <RecalcNotice
      list={list}
      saving={saving}
      show={list.notice === "doses_changed" && list.status === "active"}
      id="doses-changed"
      title="Dosi da rifare"
      hint="Calcolata con la regola di prima, che prendeva per persone una ricetta che scrive solo un numero, come «400»: le sue dosi qui sono sbagliate."
      done="Fatto: le dosi sono quelle di adesso."
    />
  );
}

function RecalcNotice({ list, saving, show, id, title, hint, done: doneText }: { list: ShoppingList; saving: boolean; show: boolean; id: string; title: string; hint: string; done: string }) {
  const qc = useQueryClient();
  const online = useOnline();
  const places = useResolvedPlaces();
  const [made, setPreview] = useState<Recalculation | null>(null);
  // The list has moved since: that preview can't be applied any more.
  const preview = made?.baseListVersion === list.version ? made : null;
  /** The version the button left. */
  const [done, setDone] = useState<number | null>(null);
  const recalc = useMutation({
    mutationFn: () => api<Recalculation>(`/shopping-lists/${list.id}/recalculate`, { method: "POST", body: recalculationOf(fromList(list, zonedDate(new Date())), places.loyalty) }),
    onSuccess: (p) => {
      apply.reset();
      setPreview(p);
    },
    // Somebody else may have changed the list meanwhile.
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) }),
  });
  const apply = useApplyRecalculation(list, (next) => {
    setPreview(null);
    setDone(next.version);
  });
  const said = done === list.version && !show;
  // The button pressed is gone: the focus goes to the outcome.
  const outcome = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (said) outcome.current?.focus();
  }, [said]);
  const opener = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  useEffect(() => {
    if (!closed.current) return;
    closed.current = false;
    opener.current?.focus();
  });

  if (said) {
    return (
      <p ref={outcome} tabIndex={-1} className={styles.bought} role="status">
        {doneText}
      </p>
    );
  }
  if (!show) return null;
  const error = (apply.error ?? recalc.error) as Error | null;
  const again = () => {
    setPreview(null);
    if (error) void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) });
    recalc.mutate();
  };
  return (
    <section className={`${styles.listNotice} ${styles.noPrint}`} aria-labelledby={id}>
      <div className={styles.pantryNotice}>
        <div>
          <h2 id={id} className={styles.previewTitle}>
            {title}
          </h2>
          <p className={f.hint}>{hint}</p>
        </div>
        {preview && !error ? null : (
          <Button ref={opener} variant="secondary" onClick={again} disabled={recalc.isPending || saving || !online}>
            {recalc.isPending ? "Calcolo…" : error ? "Rifai l'anteprima" : "Vedi cosa cambia"}
          </Button>
        )}
      </div>
      {preview && !error ? (
        <Preview
          preview={preview}
          applying={apply.isPending}
          onApply={() => apply.mutate(preview)}
          onCancel={() => {
            closed.current = true;
            setPreview(null);
          }}
        />
      ) : null}
      {error ? (
        <p className={f.error} role="alert">
          {error.message}
        </p>
      ) : null}
    </section>
  );
}
