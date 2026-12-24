import type { AutoChange, Recalculation, ShoppingList } from "@boh/contracts";
import { zonedDate } from "@boh/domain";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { api } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
import f from "../forms.module.css";
import styles from "./lists.module.css";
import { fromList, Preview, recalculationOf, useApplyRecalculation } from "./RecipesEditor.tsx";

const TIME = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" });
/** After this it is old news: the list is simply the list. */
const FRESH_MS = 12 * 60 * 60 * 1000;

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** What moved, a line each, with the names when the server says them: «2 righe nuove: zucca, ceci». */
export function autoChangeLines(change: AutoChange): string[] {
  const line = (text: string, names?: string[]) => (names?.length ? `${text}: ${names.map(cap).join(", ")}` : text);
  const lines = [
    change.added ? line(count(change.added, "riga nuova", "righe nuove"), change.names?.added) : null,
    change.changed ? line(count(change.changed, "riga cambiata", "righe cambiate"), change.names?.changed) : null,
    change.removed ? line(count(change.removed, "riga tolta", "righe tolte"), change.names?.removed) : null,
    change.more ? line(change.more === 1 ? "1 riga già presa va integrata" : `${change.more} righe già prese vanno integrate`, change.names?.more) : null,
  ].filter((x) => x !== null);
  return lines.length > 0 ? lines : change.recipes ? ["Le ricette sono alla versione di adesso: nessuna riga è cambiata."] : [];
}

/** What the list did by itself (docs/decisions.md, «La lista si ricalcola da sola»): one quiet line, and what changed for who asks. */
export function AutoChanged({ list, now = Date.now() }: { list: ShoppingList; now?: number }) {
  const [open, setOpen] = useState(false);
  const auto = list.autoChange;
  const lines = auto && list.status === "active" && now - Date.parse(auto.at) <= FRESH_MS ? autoChangeLines(auto.change) : [];
  const said = auto && lines.length > 0 ? `Aggiornata da sola alle ${TIME.format(new Date(auto.at))}` : null;
  return (
    <div className={`${styles.autoChanged} ${styles.noPrint}`}>
      {/* Always here, so that a change with the page open is announced; what changed only to who opens it. */}
      <span aria-live="polite" className="visually-hidden">
        {said}
      </span>
      {said ? (
        <button type="button" className={styles.autoChangedLine} aria-expanded={open} aria-controls="auto-changed" onClick={() => setOpen((v) => !v)}>
          {said}
          <Icon as={ChevronDown} size={16} className="disclosure-chevron" />
        </button>
      ) : null}
      <ul id="auto-changed" hidden={!open || lines.length === 0}>
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </div>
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
