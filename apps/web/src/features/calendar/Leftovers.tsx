import type { Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS, MEAL_SLOTS } from "@boh/contracts";
import { addDays, defaultLeftoversPlace, leftoversPlaceProblem } from "@boh/domain";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Stepper } from "../../components/ui/Controls.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api } from "../../lib/api.ts";
import f from "../forms.module.css";
import { houseLabel } from "../houses/data.ts";
import { dayLong, daysQuery, portionsLabel, SLOT_IN_SENTENCE, SLOT_LABEL } from "./data.ts";
import { useDraft } from "./draft.ts";
import { useIdempotencyKey } from "./idempotency.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { mealWhenLong, originProblemText, originText } from "./leftovers-text.ts";
import styles from "./calendar.module.css";

/** «Avanzi» on the page (docs/algoritmi/calendario.md §5): where they come from, where they go, «Mangiati». */

const SLOT_OPTIONS = MEAL_SLOTS.map((s) => ({ value: s, label: SLOT_LABEL[s] }));

/** Under the title of some leftovers: the meal they come from or why the shopping doesn't count them. */
export function LeftoversLine({ meal, writable, from = "Modifica" }: { meal: Meal; writable: boolean; from?: "Modifica" | "Altro" }) {
  if (meal.kind !== "leftovers" || meal.leftoversProblem === undefined) return null;
  const problem = originProblemText(meal);
  if (!problem) return meal.leftoversOf ? <p className={f.hint}>{originText(meal.leftoversOf)}</p> : null;
  return (
    <div role="note">
      <p className={styles.warn}>{problem}</p>
      {writable && !meal.cooked ? <p className={f.hint}>Da «{from}» li colleghi a un altro pasto o ne fai una voce libera.</p> : null}
    </div>
  );
}

/** «Cucina anche per un altro pasto»: a day, a place and how many people; the leftovers are born there. */
export function CookForAnother({ meal, window, onNotice, onChanged, onDraft }: { meal: Meal; window: { from: string; to: string }; onNotice: (n: PanelNotice | null) => void; onChanged: () => Promise<unknown>; onDraft: (dirty: boolean) => void }) {
  const last = addDays(meal.date, CALENDAR_LIMITS.leftoversDays);
  const max = last < window.to ? last : window.to;
  const first = defaultLeftoversPlace(meal);
  const [start, setStart] = useState({ date: first.date <= max ? first.date : meal.date, slot: first.slot, servings: Math.max(CALENDAR_LIMITS.servingsMin, meal.servings ?? 2) });
  const [date, setDate] = useState(start.date);
  const [slot, setSlot] = useState<MealSlot>(start.slot);
  const [servings, setServings] = useState(start.servings);
  useDraft(date !== start.date || slot !== start.slot || servings !== start.servings, onDraft);
  const idem = useIdempotencyKey();
  const body = { kind: "leftovers", date, slot, leftoversOfMealId: meal.id, servings };
  const add = useMutation({
    mutationFn: () => api<Meal>(`/calendars/${meal.calendarId}/meals`, { method: "POST", body, idempotencyKey: idem.keyFor(body) }),
    onSuccess: () => {
      idem.done();
      setStart({ date, slot, servings });
      onNotice({ tone: "success", text: `Avanzi messi ${SLOT_IN_SENTENCE[slot]} di ${dayLong(date)}.` });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const inside = !!date && date >= window.from && date <= max;
  const early = inside && leftoversPlaceProblem({ date, slot }, meal) === "after";
  const mine = meal.leftovers ?? [];
  return (
    <form
      className={styles.moveForm}
      onSubmit={(e) => {
        e.preventDefault();
        if (inside && !early && !add.isPending) add.mutate();
      }}
      noValidate
    >
      {mine.length ? (
        <ul className={styles.leftoversList} aria-label="Avanzi già messi">
          {mine.map((l) => (
            <li key={l.id} className="num">
              {dayLong(l.date)}, {SLOT_IN_SENTENCE[l.slot]}: {portionsLabel(l.servings)}
            </li>
          ))}
        </ul>
      ) : null}
      <p className={f.hint}>{meal.cooked ? "Hai già cucinato: la spesa e la dispensa non cambiano." : "Compri e cucini tutto qui. Lì restano gli avanzi, che non comprano niente."}</p>
      <DateField label="Giorno" value={date} onChange={setDate} min={meal.date > window.from ? meal.date : window.from} max={max} className={styles.dateField} />
      <Select label="Pasto" value={slot} onChange={(v) => setSlot(v as MealSlot)} options={SLOT_OPTIONS} className={styles.slotField} />
      <Stepper label="Persone" value={servings} min={CALENDAR_LIMITS.servingsMin} max={CALENDAR_LIMITS.servingsMax} onChange={setServings} />
      {early ? <p className={styles.warn}>Gli avanzi si mangiano dopo il pasto d'origine: scegli un posto dopo.</p> : null}
      {!inside ? <p className={styles.warn}>Scegli un giorno entro il {dayLong(max)}.</p> : null}
      <div className={`${styles.formActions} fill-rows`}>
        <Button type="submit" variant="secondary" disabled={!inside || early || add.isPending}>
          {add.isPending ? "Metto…" : "Metti gli avanzi"}
        </Button>
      </div>
    </form>
  );
}

/** The meals some leftovers may come from: the recipes of the seven days before, in this calendar only. */
export function OriginPicker({ calendarId, houseName, place, not, picked, onPick }: { calendarId: string; houseName: string | null; place: { date: string; slot: MealSlot }; not?: string | undefined; picked: string | null; onPick: (meal: Meal) => void }) {
  const days = useQuery(daysQuery(calendarId, addDays(place.date, -CALENDAR_LIMITS.leftoversDays), place.date));
  if (days.isPending) return <p className={f.hint}>Cerco i pasti…</p>;
  if (days.isError && !days.data) return <p className={f.hint}>Non riusciamo a leggere i pasti adesso. Riprova tra poco.</p>;
  const where = houseName ? `nel calendario di ${houseLabel(houseName)}` : "nel tuo calendario";
  // The nearest first.
  const meals = days.data.days
    .flatMap((d) => d.meals)
    .filter((m) => !m.readOnly && m.kind === "recipe" && (m.recipe?.available || m.cooked) && !m.skipped && m.id !== not && leftoversPlaceProblem(place, m) === null)
    .reverse();
  if (meals.length === 0) return <p className={f.hint}>Nessuna ricetta {where} nei {CALENDAR_LIMITS.leftoversDays} giorni prima: gli avanzi vengono da un pasto già in calendario.</p>;
  return (
    <>
      <p className={f.hint}>Le ricette {where}, fino a {CALENDAR_LIMITS.leftoversDays} giorni prima.</p>
      <ul className={styles.results} aria-label="Pasti d'origine">
        {meals.map((m) => (
          <li key={m.id}>
            <button type="button" className={styles.result} aria-pressed={picked === m.id} onClick={() => onPick(m)}>
              {m.title}
              <span className={`${styles.resultTag} num`}>{mealWhenLong(m)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** «Avanzi di un altro pasto» in «Aggiungi»: the meal, then how many people eat them. */
export function AddLeftovers({ calendarId, houseName, place, people, busy, onAdd }: { calendarId: string; houseName: string | null; place: { date: string; slot: MealSlot }; people: number; busy: boolean; onAdd: (body: { kind: "leftovers"; leftoversOfMealId: string; servings: number }) => void }) {
  const [chosen, setChosen] = useState<Meal | null>(null);
  const [servings, setServings] = useState(people);
  // Another place chosen on top may come before the meal picked.
  const picked = chosen && leftoversPlaceProblem(place, chosen) === null ? chosen : null;
  return (
    <>
      <OriginPicker calendarId={calendarId} houseName={houseName} place={place} picked={picked?.id ?? null} onPick={setChosen} />
      {picked ? (
        <form
          className={styles.editForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) onAdd({ kind: "leftovers", leftoversOfMealId: picked.id, servings });
          }}
        >
          <p className={styles.mealName}>Avanzi di {picked.title}</p>
          <Stepper label="Persone" value={servings} min={CALENDAR_LIMITS.servingsMin} max={CALENDAR_LIMITS.servingsMax} onChange={setServings} />
          <p className={f.hint}>{picked.cooked ? "È già cucinato: la spesa e la dispensa non cambiano." : `Si comprano e si cucinano con il pasto di ${mealWhenLong(picked)}.`}</p>
          <div className={`${styles.formActions} fill-rows`}>
            <Button type="submit" disabled={busy}>
              {busy ? "Metto…" : "Metti in calendario"}
            </Button>
          </div>
        </form>
      ) : null}
    </>
  );
}

/** «Collega a un altro pasto», in the place of the actions of «Modifica». */
export function LinkForm({ meal, onNotice, onLinked, onCancel, onChanged, onDraft }: { meal: Meal; onNotice: (n: PanelNotice | null) => void; onLinked: () => void; onCancel: () => void; onChanged: () => Promise<unknown>; onDraft: (dirty: boolean) => void }) {
  const [chosen, setChosen] = useState<Meal | null>(null);
  useDraft(chosen !== null, onDraft);
  const link = useMutation({
    mutationFn: (origin: Meal) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, leftoversOfMealId: origin.id } }),
    onSuccess: (_res, origin) => {
      onLinked();
      onNotice({ tone: "success", text: `Collegati al pasto di ${mealWhenLong(origin)}.` });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  return (
    <>
      {/* Its own one is left out, unless it is what no longer counts. */}
      <OriginPicker calendarId={meal.calendarId} houseName={meal.houseName} place={meal} not={meal.leftoversProblem ? undefined : meal.leftoversOf?.id} picked={chosen?.id ?? null} onPick={setChosen} />
      <div className={`${styles.actionRow} fill-rows`}>
        <Button variant="secondary" disabled={!chosen || link.isPending} onClick={() => chosen && link.mutate(chosen)}>
          Collega
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Lascia stare
        </Button>
      </div>
    </>
  );
}

/** «Mangiati» (§5): it closes the meal and touches nothing else. */
export function EatenSection({ meal, onNotice, onChanged, onDone }: { meal: Meal; onNotice: (n: PanelNotice | null) => void; onChanged: () => Promise<unknown>; onDone: () => void }) {
  const eaten = !!meal.cooked;
  const change = useMutation({
    mutationFn: (undo: boolean) => (undo ? api(`/meals/${meal.id}/cooked?expectedVersion=${meal.version}`, { method: "DELETE" }) : api(`/meals/${meal.id}/eaten`, { method: "POST" })),
    onSuccess: async (_res, undo) => {
      await onChanged();
      onNotice({ tone: "success", text: undo ? "Tolto: gli avanzi sono di nuovo da mangiare." : "Segnati come mangiati." });
      onDone();
    },
    onError: (err) => {
      onNotice(noticeOf(err));
      void onChanged();
    },
  });
  return (
    <div className={styles.cookState}>
      <p className={f.hint}>{eaten ? "Se è stato uno sbaglio, riaprili." : "La dispensa non cambia, e non va nello storico."}</p>
      <Button variant="secondary" className="fill-narrow" onClick={() => change.mutate(eaten)} disabled={change.isPending}>
        {eaten ? (meal.houseId ? "Non li abbiamo mangiati" : "Non li ho mangiati") : "Segna come mangiati"}
      </Button>
    </div>
  );
}
