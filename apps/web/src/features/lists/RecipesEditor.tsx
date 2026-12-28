import type { QuoteRecipeInput, Recalculation, RecalculationChange, SelectionMeal, ShoppingList } from "@boh/contracts";
import { isPast, zonedDate } from "@boh/domain";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Stepper } from "../../components/ui/Controls.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { calendarKeys, SLOT_IN_SENTENCE, dayTitle, weekdayOf } from "../calendar/data.ts";
import { splitText } from "../calendar/leftovers-text.ts";
import { usePantryOptions } from "../houses/data.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro, qtyLabel } from "../pricing/format.ts";
import { contextName } from "../pricing/labels.ts";
import styles from "./lists.module.css";

export interface DraftSelection {
  key: string;
  title: string;
  recipeId: string | null;
  yieldKind: "servings" | "pieces" | "weight" | "unknown";
  originalYield: string | null;
  input: QuoteRecipeInput;
  /** The calendar meal it is for; missing for one added by hand. */
  meal?: SelectionMeal | null;
}

interface Draft {
  selections: DraftSelection[];
  salesContextId: string | null;
  pantryId: string | null;
  /** The day of the shopping, for the offers; null: today. */
  shoppingDate: string | null;
  /** The meals before the shopping told to keep nothing aside (spesa.md §4.4); undefined from an older server. */
  releasedMealIds?: string[] | undefined;
}

/** A recipe to add, handed over by the recipe page through navigation state (never the URL). */
export type PendingAdd = Omit<DraftSelection, "key">;

export const fromList = (list: ShoppingList, today: string): Draft => ({
  selections: list.selections.map((s, i) => ({
    key: `${i}:${s.recipeVersionId ?? s.title}`,
    title: s.title,
    recipeId: s.recipeId,
    yieldKind: s.yieldKind,
    originalYield: s.originalYield,
    input: s.input,
    meal: s.meal ?? null,
  })),
  salesContextId: list.context.salesContextId,
  pantryId: list.context.pantryId,
  // A page left open past that day: it is over, so the shopping is today.
  shoppingDate: list.context.shoppingDate && list.context.shoppingDate >= today ? list.context.shoppingDate : null,
  releasedMealIds: list.calendar?.reserved?.filter((m) => m.released).map((m) => m.id),
});

/** What the server gets: each recipe with the meal it is for, null when added by hand. */
export const recipesOf = (d: Pick<Draft, "selections">) => d.selections.map((s) => ({ ...s.input, mealId: s.meal?.id ?? null }));

/** The body of a request for a preview. */
export const recalculationOf = (d: Draft, loyaltyEligibility: boolean) => ({
  recipes: recipesOf(d),
  pantryId: d.pantryId,
  salesContextId: d.salesContextId,
  shoppingDate: d.salesContextId ? d.shoppingDate : null,
  loyaltyEligibility,
  ...(d.releasedMealIds ? { releasedMealIds: d.releasedMealIds } : {}),
});

const sameDraft = (a: Draft, b: Draft) => JSON.stringify([recipesOf(a), a.salesContextId, a.pantryId, a.shoppingDate, [...(a.releasedMealIds ?? [])].sort()]) === JSON.stringify([recipesOf(b), b.salesContextId, b.pantryId, b.shoppingDate, [...(b.releasedMealIds ?? [])].sort()]);

/** «Giovedì 24, a cena» */
const mealPlace = (m: Pick<SelectionMeal, "date" | "slot">) => `${dayTitle(m.date)}, ${SLOT_IN_SENTENCE[m.slot]}`;

/** «, 2 + 2 per martedì», while the people are those of the meal and of its leftovers (calendario.md §5). */
const splitOf = (m: SelectionMeal, people: number) =>
  m.split && m.split.leftovers.reduce((sum, l) => sum + l.servings, m.split.own) === people ? `, ${splitText(m.split, weekdayOf)}` : "";

/** The same quantity to buy: what changes is the price, or the product. */
const sameAmount = (c: RecalculationChange) => c.kind === "update" && !!c.before && !!c.after && qtyLabel(c.before) === qtyLabel(c.after);

const CHANGE_GROUPS: Array<{ kinds: RecalculationChange["kind"][]; title: string; sameAmount?: boolean }> = [
  { kinds: ["add"], title: "Da aggiungere" },
  { kinds: ["update"], title: "Quantità cambiate", sameAmount: false },
  { kinds: ["update"], title: "Prezzi o prodotti cambiati", sameAmount: true },
  { kinds: ["top_up"], title: "Già presi, da integrare" },
  { kinds: ["top_up_done"], title: "Già presi, non c'è più niente da integrare" },
  { kinds: ["to_check"], title: "Già presi, ma non sappiamo quanto ne resta: controlla se bastano" },
  { kinds: ["not_needed"], title: "Già presi, non più necessari" },
  { kinds: ["remove"], title: "Da togliere" },
];

export function costText({ beforeCents, afterCents, indicative }: NonNullable<RecalculationChange["cost"]>): string {
  const about = indicative ? "circa " : "";
  if (afterCents === null) return "senza prezzo";
  return beforeCents === null ? `${about}${euro(afterCents)}, prima senza prezzo` : `da ${about}${euro(beforeCents)} a ${euro(afterCents)}`;
}

function changeText(c: RecalculationChange): string {
  const b = c.before ? qtyLabel(c.before) : null;
  const a = c.after ? qtyLabel(c.after) : null;
  const name = cap(c.name);
  if (sameAmount(c)) return c.cost ? `${name}: ${costText(c.cost)}` : name;
  if (c.kind === "update" && b && a) return `${name}: da ${b} a ${a}`;
  if (c.kind === "top_up" && a) return `${name}: ne mancano ${a} in tutto`; // all that is missing, not on top of the row's «+1,2 kg»
  if (c.kind === "add" && a) return `${name} · ${a}`;
  return name;
}

export function Preview({
  preview,
  onApply,
  onCancel,
  applying,
}: {
  preview: Recalculation;
  onApply: () => void;
  onCancel: () => void;
  applying: boolean;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => ref.current?.focus(), [preview.recalculationId]);
  const kept = preview.changes.filter((c) => c.kind === "unchanged_checked").length;
  const real = preview.changes.filter((c) => c.kind !== "unchanged_checked");
  return (
    <section className={styles.preview} aria-labelledby={titleId}>
      <h3 id={titleId} ref={ref} tabIndex={-1} className={styles.previewTitle}>
        Ecco cosa cambia
      </h3>
      <p className={f.hint}>
        {preview.selections.map((s) => `${s.title}${s.targetYield ? ` (${s.targetYield})` : ""}`).join(" · ")}
      </p>
      {real.length === 0 ? <p>Nessuna riga cambia.</p> : null}
      {CHANGE_GROUPS.map((g) => {
        const items = real.filter((c) => g.kinds.includes(c.kind) && (g.sameAmount === undefined || g.sameAmount === sameAmount(c)));
        if (items.length === 0) return null;
        return (
          <div key={g.title} className={styles.changeGroup} data-kind={g.kinds[0]}>
            <p className={styles.changeTitle}>{g.title}</p>
            <ul>
              {items.map((c, i) => (
                <li key={`${c.itemId ?? c.name}-${i}`}>{changeText(c)}</li>
              ))}
            </ul>
          </div>
        );
      })}
      <p className={f.hint}>
        {kept > 0 ? `${kept === 1 ? "1 riga già presa resta" : `${kept} righe già prese restano`} com'è. ` : ""}
        {preview.manualKept > 0 ? `${preview.manualKept === 1 ? "La riga aggiunta a mano resta" : `Le ${preview.manualKept} righe aggiunte a mano restano`}.` : ""}
      </p>
      <div className={f.actions}>
        <Button onClick={onApply} disabled={applying}>
          {applying ? "Aggiorno…" : "Aggiorna la lista"}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={applying}>
          Annulla
        </Button>
      </div>
    </section>
  );
}

/** Apply a preview by its id; the rows as they are now keep their ticks (spec §15.3). */
export function useApplyRecalculation(list: ShoppingList, onDone: (next: ShoppingList) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: Recalculation) =>
      api<ShoppingList>(`/shopping-lists/${list.id}/apply-recalculation`, {
        method: "POST",
        body: { recalculationId: p.recalculationId, expectedVersion: p.baseListVersion },
        idempotencyKey: `apply-${p.recalculationId}`,
      }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(list.id), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      // The calendar says which list each meal is in.
      if (list.calendar) void qc.invalidateQueries({ queryKey: calendarKeys.all });
      onDone(next);
    },
  });
}

/**
 * Recipes, portions, store and pantry of a list. A change is a server preview
 * first, then an explicit apply of that preview id (spec §15.3).
 */
export function RecipesEditor({ list, pendingAdd, onAddConsumed }: { list: ShoppingList; pendingAdd: PendingAdd | null; onAddConsumed: () => void }) {
  const qc = useQueryClient();
  const places = useResolvedPlaces();
  // A house list uses only its house's pantries; a personal one any of the person's (§7.4).
  const pantryOptions = usePantryOptions(list.owner);
  const today = zonedDate(new Date());
  const base = fromList(list, today);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<Recalculation | null>(null);
  const current = draft ?? base;
  // A list may stay with no recipes: its rows written by hand and «Da ricomprare» stay (spesa.md §3.6).
  const dirty = draft !== null && !sameDraft(draft, base);

  // They are of the list's own pantry: with another one, the server says which are.
  const reserved = current.pantryId && current.pantryId === base.pantryId ? (list.calendar?.reserved ?? []) : [];
  const released = new Set(current.releasedMealIds);

  const pastDay = current.salesContextId !== null && current.shoppingDate !== null && current.shoppingDate < today;

  const recalc = useMutation({
    mutationFn: (d: Draft) =>
      api<Recalculation>(`/shopping-lists/${list.id}/recalculate`, {
        method: "POST",
        body: recalculationOf(d, places.loyalty),
      }),
    onSuccess: setPreview,
  });
  const section = useRef<HTMLElement>(null);
  const [resets, setResets] = useState(0);
  /** Back to the list as it is. The button pressed goes away: the focus stays in this panel. */
  const reset = () => {
    setPreview(null);
    setDraft(null);
    // A new date field: digits typed halfway are its own, and would stay.
    setResets((n) => n + 1);
    section.current?.focus({ preventScroll: true });
  };
  const apply = useApplyRecalculation(list, reset);

  // A recipe handed over from its page: add it and preview at once.
  const consumed = useRef(false);
  useEffect(() => {
    if (!pendingAdd || consumed.current) return;
    consumed.current = true;
    const next: Draft = { ...base, selections: [...base.selections, { ...pendingAdd, key: `new:${newIdempotencyKey()}` }] };
    setDraft(next);
    recalc.mutate(next);
    onAddConsumed();
  }, [pendingAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (fn: (d: Draft) => Draft) => {
    setPreview(null);
    apply.reset();
    setDraft(fn(current));
  };
  const setYield = (key: string, v: number) =>
    edit((d) => ({
      ...d,
      selections: d.selections.map((s) =>
        s.key !== key || s.yieldKind === "unknown"
          ? s
          : { ...s, input: { ...s.input, targetYield: String(v) === s.originalYield ? null : { kind: s.yieldKind, value: String(v) } } },
      ),
    }));

  const error = (recalc.error ?? apply.error) as Error | null;
  const stale = apply.error instanceof ApiError && (apply.error.status === 409 || apply.error.status === 410);

  return (
    <section ref={section} tabIndex={-1} className={styles.recipes} aria-label="Ricette, negozio e dispensa">
      {current.selections.length === 0 ? <p className={f.hint}>Nessuna ricetta. Per aggiungerne una, aprila e premi «In lista».</p> : null}
      <ul className={styles.selections}>
        {current.selections.map((s) => {
          const value = Number(s.input.targetYield?.value ?? s.originalYield ?? "1");
          return (
            <li key={s.key} className={styles.selection}>
              <div className={styles.selectionHead}>
                {s.recipeId ? (
                  <Link to={`/ricette/${s.recipeId}`} className={styles.selectionTitle}>
                    {s.title}
                  </Link>
                ) : (
                  <span className={styles.selectionTitle}>
                    {s.title} <span className={styles.muted}>· non più disponibile</span>
                  </span>
                )}
                <Button
                  variant="secondary"
                  onClick={() => edit((d) => ({ ...d, selections: d.selections.filter((x) => x.key !== s.key) }))}
                >
                  Togli<span className="visually-hidden"> {s.title}{s.meal ? `, ${mealPlace(s.meal).toLowerCase()}` : ""}</span>
                </Button>
              </div>
              {s.meal ? <p className={f.hint}>{mealPlace(s.meal)}{splitOf(s.meal, value)}{s.meal.cooked ? ". Già cucinato: non conta più nella spesa" : isPast(s.meal.date, today) ? ". Già passato: non conta più nella spesa" : ""}</p> : null}
              {s.yieldKind === "servings" || s.yieldKind === "pieces" ? (
                <Stepper
                  hideLabel
                  label={`${s.yieldKind === "servings" ? "Persone" : "Pezzi"} per ${s.title}${s.meal ? `, ${mealPlace(s.meal).toLowerCase()}` : ""}`}
                  value={Number.isFinite(value) && value > 0 ? value : 1}
                  min={1}
                  max={100}
                  onChange={(v) => setYield(s.key, v)}
                  unit={(n) => (s.yieldKind === "servings" ? (n === 1 ? "persona" : "persone") : "pezzi")}
                />
              ) : (
                <p className={f.hint}>{s.yieldKind === "weight" ? "Questa ricetta va a peso: le dosi restano quelle scritte." : "La ricetta non dice un numero preciso di persone: le dosi restano quelle scritte."}</p>
              )}
            </li>
          );
        })}
      </ul>

      <div className={styles.places}>
        <Select
          label="Negozio"
          value={current.salesContextId ?? ""}
          onChange={(v) => edit((d) => ({ ...d, salesContextId: v || null }))}
          options={[
            { value: "", label: "Nessuno: niente prezzi" },
            ...places.contexts.map((c) => ({ value: c.id, label: `${contextName(c)}${c.dataMode === "demo" ? " (demo)" : ""}` })),
          ]}
        />
        <Select
          label="Dispensa"
          value={current.pantryId ?? ""}
          onChange={(v) => edit((d) => ({ ...d, pantryId: v || null }))}
          options={[{ value: "", label: "Nessuna: compro tutto" }, ...pantryOptions]}
        />
        {current.salesContextId ? (
          <DateField
            key={resets}
            label="Giorno della spesa"
            value={current.shoppingDate ?? ""}
            onChange={(v) => edit((d) => ({ ...d, shoppingDate: v || null }))}
            min={today}
            invalid={pastDay}
            clearable
          >
            {pastDay ? <p className={f.error}>È un giorno già passato.</p> : <p className={f.hint}>Contano le offerte valide quel giorno. Vuoto vuol dire oggi.</p>}
          </DateField>
        ) : null}
      </div>

      {reserved.length > 0 ? (
        <fieldset className={f.fieldset}>
          <legend>Tenuto da parte per i pasti prima della spesa</legend>
          <p className={f.hint}>Quello che serve a questi pasti resta in dispensa e non conta qui. Togli la spunta per contarlo.</p>
          {reserved.map((m) => (
            <label key={m.id} className={f.radio}>
              <input type="checkbox" checked={!released.has(m.id)} onChange={() => edit((d) => ({ ...d, releasedMealIds: released.has(m.id) ? [...released].filter((id) => id !== m.id) : [...released, m.id] }))} />
              <span>
                {mealPlace(m)}: {m.title}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}

      {dirty && !preview ? (
        <div className={styles.dirtyBar} role="status">
          <span>Hai cambiato qualcosa: prima vedi cosa cambia nella lista.</span>
          <div className={f.actions}>
            <Button onClick={() => recalc.mutate(current)} disabled={recalc.isPending || pastDay}>
              {recalc.isPending ? "Calcolo…" : "Vedi cosa cambia"}
            </Button>
            <Button variant="secondary" onClick={reset}>
              Lascia com'era
            </Button>
          </div>
        </div>
      ) : null}
      {recalc.isPending && !dirty ? <p role="status">Calcolo…</p> : null}

      {preview ? (
        <Preview
          preview={preview}
          applying={apply.isPending}
          onApply={() => apply.mutate(preview)}
          onCancel={() => {
            reset();
            apply.reset();
          }}
        />
      ) : null}
      {error ? (
        <div className={styles.errorBox} role="alert">
          <p>{error.message}</p>
          {stale ? (
            <Button
              variant="secondary"
              onClick={() => {
                apply.reset();
                setPreview(null);
                void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) });
                recalc.mutate(current);
              }}
            >
              Rifai l'anteprima
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
