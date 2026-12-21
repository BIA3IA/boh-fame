import type { Recalculation, ShoppingList } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { changeLines, freeEntryText, needsNumbers } from "../calendar/shopping.ts";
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
  const recalc = useMutation({
    mutationFn: () => api<Recalculation>(`/shopping-lists/${list.id}/recalculate-from-calendar`, { method: "POST" }),
    onSuccess: (p) => {
      apply.reset();
      setPreview(p);
    },
  });
  const apply = useApplyRecalculation(list, () => {
    setPreview(null);
    setDone(true);
  });
  const error = (apply.error ?? recalc.error) as Error | null;
  const changes = list.calendar?.changes ?? [];

  if (changes.length === 0) {
    return done ? (
      <p className={styles.bought} role="status">
        Fatto: la lista è aggiornata con il calendario.
      </p>
    ) : null;
  }
  const again = () => {
    setPreview(null);
    void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) });
    recalc.mutate();
  };
  return (
    <section className={styles.listNotice} aria-labelledby="calendar-changed">
      <h2 id="calendar-changed" className={styles.previewTitle}>
        Il calendario è cambiato
      </h2>
      <ul className={styles.calendarChanges}>
        {changeLines(changes, needsNumbers(list.calendar!.days)).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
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
