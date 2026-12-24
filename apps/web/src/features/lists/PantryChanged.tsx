import type { AutoChange, Recalculation, ShoppingList } from "@boh/contracts";
import { zonedDate } from "@boh/domain";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
import f from "../forms.module.css";
import styles from "./lists.module.css";
import { fromList, Preview, recalculationOf, useApplyRecalculation } from "./RecipesEditor.tsx";

const TIME = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" });
/** After this the notice is old news: the list is simply the list. */
const FRESH_MS = 12 * 60 * 60 * 1000;

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** «Lista aggiornata da sola alle 18:40: …» (docs/decisions.md, «La lista si ricalcola da sola»). */
export function autoChangeText(change: AutoChange, at: string): string {
  const parts = [
    change.added ? count(change.added, "riga nuova", "righe nuove") : null,
    change.changed ? count(change.changed, "cambiata", "cambiate") : null,
    change.removed ? count(change.removed, "tolta", "tolte") : null,
    change.more ? `${change.more} già ${change.more === 1 ? "presa va integrata" : "prese vanno integrate"}` : null,
  ].filter(Boolean);
  const what = parts.length ? parts.join(", ") : change.recipes ? "ricette alla versione di adesso" : "nessuna riga cambiata";
  return `Lista aggiornata da sola alle ${TIME.format(new Date(at))}: ${what}.`;
}

/** What the list did by itself: a line to read, never a button to press. Rows don't move; new ones go at the bottom. */
export function AutoChanged({ list, now = Date.now() }: { list: ShoppingList; now?: number }) {
  const auto = list.autoChange;
  const key = `boh:auto-change-seen:${list.id}`;
  const [closed, setClosed] = useState<string | null>(() => readSeen(key));
  if (!auto || list.status !== "active" || closed === auto.at || now - Date.parse(auto.at) > FRESH_MS) return null;
  const { added, changed, removed, more, recipes } = auto.change;
  if (!added && !changed && !removed && !more && !recipes) return null;
  const close = () => {
    setClosed(auto.at);
    try {
      window.localStorage.setItem(key, auto.at);
    } catch {
      // A browser that keeps nothing: it is closed on this page only.
    }
  };
  return (
    <div className={`${styles.listNotice} ${styles.noPrint} ${styles.pantryNotice}`} role="status">
      <p className={f.hint}>{autoChangeText(auto.change, auto.at)}</p>
      <Button variant="quiet" onClick={close}>
        Ok
      </Button>
    </div>
  );
}

function readSeen(key: string): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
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
