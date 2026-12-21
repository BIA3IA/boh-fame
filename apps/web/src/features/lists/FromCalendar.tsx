import type { Recalculation, RecalculateFromCalendar, ShoppingList } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { changeLines, freeEntryText, mealName, needsNumbers } from "../calendar/shopping.ts";
import f from "../forms.module.css";
import styles from "./lists.module.css";
import { Preview, useApplyRecalculation } from "./RecipesEditor.tsx";

/**
 * «Il calendario è cambiato» (docs/algoritmi/calendario.md §8.3): what differs, then «Aggiorna la
 * lista», the same preview and apply of a change by hand. The list never changes by itself.
 */
export function CalendarChanged({ list }: { list: ShoppingList }) {
  const qc = useQueryClient();
  const [preview, setPreview] = useState<Recalculation | null>(null);
  const [done, setDone] = useState(false);
  /** The meals said to be already in the list, when it can't tell by itself. */
  const [listed, setListed] = useState<ReadonlySet<string>>(new Set());
  const changes = list.calendar?.changes ?? [];
  const unclear = changes.flatMap((c) => (c.kind === "unclear" && c.meal.id ? [{ ...c.meal, id: c.meal.id }] : []));
  const recalc = useMutation({
    mutationFn: () => {
      const answer: RecalculateFromCalendar = { listedMealIds: unclear.map((m) => m.id).filter((id) => listed.has(id)) };
      return api<Recalculation>(`/shopping-lists/${list.id}/recalculate-from-calendar`, { method: "POST", ...(unclear.length ? { body: answer } : {}) });
    },
    onSuccess: (p) => {
      apply.reset();
      setPreview(p);
    },
  });
  // The button pressed goes away with the preview: the focus goes to the outcome, or to what is still to do.
  const outcome = useRef<HTMLParagraphElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const focusNext = useRef<"outcome" | "title" | null>(null);
  useEffect(() => {
    const target = focusNext.current === "outcome" ? outcome.current : focusNext.current === "title" ? title.current : null;
    if (!target) return;
    focusNext.current = null;
    target.focus();
  });
  const apply = useApplyRecalculation(list, (next) => {
    focusNext.current = next.calendar?.changes.length ? "title" : "outcome";
    setPreview(null);
    setDone(true);
  });
  const error = (apply.error ?? recalc.error) as Error | null;

  if (changes.length === 0) {
    return done ? (
      <p ref={outcome} tabIndex={-1} className={styles.bought} role="status">
        Fatto: la lista è aggiornata con il calendario.
      </p>
    ) : null;
  }
  const numbered = needsNumbers(list.calendar!.days);
  const lines = changeLines(changes, numbered);
  const again = () => {
    setPreview(null);
    void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) });
    recalc.mutate();
  };
  return (
    <section className={styles.listNotice} aria-labelledby="calendar-changed">
      <h2 id="calendar-changed" ref={title} tabIndex={-1} className={styles.previewTitle}>
        Il calendario è cambiato
      </h2>
      {lines.length > 0 ? (
        <ul className={styles.calendarChanges}>
          {lines.map((line) => (
            <li key={line.id}>{line.text}</li>
          ))}
        </ul>
      ) : null}
      {unclear.length > 0 && !preview ? (
        <fieldset className={styles.unclearMeals}>
          <legend>Non sappiamo più per quali pasti sono alcune ricette. Segna i pasti che la lista ha già: quelli non segnati si aggiungono alla spesa.</legend>
          {unclear.map((m) => (
            <label key={m.id} className={f.radio}>
              <input
                type="checkbox"
                checked={listed.has(m.id)}
                onChange={(e) => {
                  const next = new Set(listed);
                  if (e.target.checked) next.add(m.id);
                  else next.delete(m.id);
                  setListed(next);
                }}
              />
              <span>{mealName(m, numbered)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {preview && !error ? (
        <Preview preview={preview} applying={apply.isPending} onApply={() => apply.mutate(preview)} onCancel={() => setPreview(null)} />
      ) : (
        <div className={f.actions}>
          <Button variant="secondary" onClick={again} disabled={recalc.isPending}>
            {recalc.isPending ? "Calcolo…" : error ? "Rifai l'anteprima" : "Aggiorna la lista"}
          </Button>
        </div>
      )}
      {error ? (
        <p className={f.error} role="alert">
          {error.message}
        </p>
      ) : null}
    </section>
  );
}

/** «Non nella spesa: sabato, pizza fuori» (spesa.md §3.1): seen, not forgotten. */
export function NotInShopping({ list }: { list: ShoppingList }) {
  const entries = list.freeEntries ?? [];
  if (entries.length === 0) return null;
  const numbered = needsNumbers(list.calendar?.days ?? entries.map((e) => e.date));
  return (
    <p className={styles.covered}>
      <strong>Non nella spesa:</strong> {entries.map((e) => freeEntryText(e, numbered)).join("; ")}.
    </p>
  );
}
