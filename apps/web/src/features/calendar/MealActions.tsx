import type { Meal, MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { useMutation } from "@tanstack/react-query";
import { type Ref, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api } from "../../lib/api.ts";
import { copyDefault, copyNeedsChoice, DEADLINE_LOST, deadlineLost, deleteLines, stillCopyable } from "./choice.ts";
import { CopyOptions } from "./CopyOptions.tsx";
import { dayLong, SLOT_IN_SENTENCE, SLOT_LABEL, weekdayOf } from "./data.ts";
import { useDraft } from "./draft.ts";
import { useIdempotencyKey } from "./idempotency.ts";
import { LinkForm } from "./Leftovers.tsx";
import { leftoversLost } from "./leftovers-text.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { SlotSuggestions } from "./SlotSuggestions.tsx";
import styles from "./calendar.module.css";

/** The one whose form takes the place of the actions. */
export type EditAction = "recipe" | "alternative" | "link" | "free" | "move" | "copy" | "delete";

const SLOT_OPTIONS = MEAL_SLOTS.map((s) => ({ value: s, label: SLOT_LABEL[s] }));

/**
 * What can be done to a meal, inside its «Modifica» (docs/algoritmi/calendario-giornaliero.md §4.2):
 * a short grid of soft buttons. The one pressed gives its place to its form (a title, the fields,
 * «Lascia stare»), so nothing opens out of sight below; closed, the grid is back and the focus
 * goes to the button that was pressed.
 */
export function MealActions({
  meal,
  slotSize,
  window,
  today,
  alternative,
  action,
  onAction,
  pickerRef,
  onNotice,
  onChanged,
  onDeleted,
  onSwap,
  onDraft,
}: {
  meal: Meal;
  slotSize: number;
  window: { from: string; to: string };
  today: string;
  /** «Proponi un'alternativa», when one can. */
  alternative: string | null;
  action: EditAction | null;
  onAction: (a: EditAction | null) => void;
  /** Where `MealChoice` puts the form of the alternative. */
  pickerRef: Ref<HTMLDivElement>;
  onNotice: (n: PanelNotice | null) => void;
  onChanged: () => Promise<unknown>;
  onDeleted: (meal: Meal) => void;
  onSwap: (meal: Meal) => void;
  /** A day or a place chosen, not moved or copied to yet. */
  onDraft: (dirty: boolean) => void;
}) {
  const formId = useId();
  const titleId = useId();
  const title = useRef<HTMLParagraphElement>(null);
  const buttons = useRef(new Map<EditAction, HTMLButtonElement>());
  // Comments and options go with the meal: it asks before (§7.3).
  const goesWithIt = deleteLines(meal);
  const last = useRef(action);
  useEffect(() => {
    const before = last.current;
    last.current = action;
    // The button pressed is gone, with the grid: the form says where one is. The alternative has its own title.
    if (action && action !== "alternative") title.current?.focus();
    if (before && !action && document.activeElement === document.body) buttons.current.get(before)?.focus({ preventScroll: true });
  }, [action]);

  const patch = (body: Record<string, unknown>) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, ...body } });
  const reorder = useMutation({
    mutationFn: (position: number) => patch({ position }),
    onSuccess: (_, position) => onNotice({ tone: "success", text: position < meal.position ? "Spostato prima." : "Spostato dopo." }),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const changeRecipe = useMutation({
    mutationFn: (recipeId: string) => patch({ recipeId }),
    onSuccess: () => {
      onAction(null);
      onNotice({ tone: "success", text: "Ricetta cambiata." });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const toFree = useMutation({
    mutationFn: () => patch({ kind: "free" }),
    onSuccess: () => {
      onAction(null);
      onNotice({ tone: "success", text: "Ora è una voce libera." });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const remove = useMutation({
    mutationFn: () => api(`/meals/${meal.id}?expectedVersion=${meal.version}`, { method: "DELETE" }),
    onSuccess: () => onDeleted(meal),
    onError: (err) => {
      onNotice(noticeOf(err));
      void onChanged();
    },
  });

  /** `name`: what a screen reader says; it starts with the words on the button. */
  const opener = (a: EditAction, label: string, variant: "quiet" | "danger" = "quiet", name?: string) => (
    <Button
      variant={variant}
      ref={(el) => {
        if (el) buttons.current.set(a, el);
        else buttons.current.delete(a);
      }}
      className={styles.action}
      aria-label={name}
      onClick={() => onAction(a)}
    >
      {label}
    </Button>
  );
  // Off without `disabled`: at the end of the row the one just pressed would drop the focus.
  const step = (label: string, position: number, possible: boolean) => (
    <Button variant="quiet" className={styles.action} aria-disabled={!possible || reorder.isPending || undefined} onClick={() => possible && !reorder.isPending && reorder.mutate(position)}>
      {label}
    </Button>
  );

  const swap = (
    <Button variant="quiet" className={styles.action} aria-label="Scambia con un altro pasto" onClick={() => onSwap(meal)}>
      Scambia
    </Button>
  );
  const title_ = TITLE[action ?? "move"];
  if (action) {
    return (
      <div id={formId} className={styles.actionPanel} role="group" aria-labelledby={action === "alternative" ? undefined : titleId} aria-label={action === "alternative" ? "Proponi un'alternativa" : undefined}>
        {action === "alternative" ? null : (
          <p ref={title} id={titleId} tabIndex={-1} className={styles.actionTitle}>
            {title_}
          </p>
        )}
        {action === "recipe" && meal.kind === "recipe" ? (
          <>
            <SlotSuggestions
              key={`${meal.date}:${meal.slot}:${meal.id}`}
              calendarId={meal.calendarId}
              date={meal.date}
              slot={meal.slot}
              mealId={meal.id}
              busy={changeRecipe.isPending}
              onPick={(recipe) => changeRecipe.mutate(recipe.id)}
            />
            <div className={`${styles.actionRow} fill-rows`}>
              <Button variant="secondary" onClick={() => onAction(null)}>
                Lascia stare
              </Button>
            </div>
          </>
        ) : null}
        {action === "link" ? <LinkForm meal={meal} onNotice={onNotice} onLinked={() => onAction(null)} onCancel={() => onAction(null)} onChanged={onChanged} onDraft={onDraft} /> : null}
        {action === "free" ? (
          <>
            <p className={styles.readOnlyLine}>Restano il titolo e la nota. Non hanno più porzioni né pasto d'origine.</p>
            <div className={`${styles.actionRow} fill-rows`}>
              <Button variant="secondary" onClick={() => toFree.mutate()} disabled={toFree.isPending}>
                Trasforma
              </Button>
              <Button variant="secondary" onClick={() => onAction(null)}>
                Lascia stare
              </Button>
            </div>
          </>
        ) : null}
        {action === "alternative" ? <div ref={pickerRef} /> : null}
        {action === "move" || action === "copy" ? (
          <MoveForm
            key={action}
            meal={meal}
            mode={action}
            window={meal.kind === "undecided" && action === "copy" ? { from: today, to: window.to } : window}
            onNotice={onNotice}
            onMoved={() => onAction(null)}
            onCancel={() => onAction(null)}
            onDone={onChanged}
            onDraft={onDraft}
          />
        ) : null}
        {/* It stays also when what went with the meal is gone meanwhile: never a question without answers. */}
        {action === "delete" ? (
          <>
            {goesWithIt.length ? <p className={styles.readOnlyLine}>{goesWithIt.join(" ")}</p> : null}
            <div className={`${styles.actionRow} fill-rows`}>
              <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
                {goesWithIt.length ? "Elimina comunque" : "Elimina"}
              </Button>
              <Button variant="secondary" onClick={() => onAction(null)}>
                Lascia stare
              </Button>
            </div>
          </>
        ) : null}
      </div>
    );
  }

  // Two to a row, even on a phone; an odd one out, and the alternative, take the whole row.
  // What was cooked stays what and when it was (calendario.md §4.4).
  const cooked = !!meal.cooked;
  const pairs = [
    ...(meal.kind === "recipe" && !cooked ? [opener("recipe", "Cambia ricetta")] : []),
    ...(cooked ? [] : [opener("move", "Sposta", "quiet", "Sposta in un altro giorno"), swap]),
    opener("copy", "Copia", "quiet", "Copia in un altro giorno"),
  ];
  return (
    <div className={styles.actions}>
      {alternative ? <div className={styles.actionWide}>{opener("alternative", alternative)}</div> : null}
      {meal.kind === "leftovers" && !cooked ? (
        <>
          <div className={styles.actionWide}>{opener("link", "Collega a un altro pasto")}</div>
          <div className={styles.actionWide}>{opener("free", "Trasforma in voce libera")}</div>
        </>
      ) : null}
      {pairs.map((b, i) => (
        <div key={i} className={i === pairs.length - 1 && pairs.length % 2 === 1 ? styles.actionWide : undefined}>
          {b}
        </div>
      ))}
      {slotSize > 1 ? (
        <div className={`${styles.order} ${styles.actionWide}`} role="group" aria-label={`Ordine ${SLOT_IN_SENTENCE[meal.slot]}`}>
          {step("Prima", meal.position - 1, meal.position > 0)}
          {step("Dopo", meal.position + 1, meal.position < slotSize - 1)}
        </div>
      ) : null}
      <div className={styles.actionWide}>
        {goesWithIt.length ? (
          opener("delete", "Elimina", "danger")
        ) : (
          <Button variant="danger" className={styles.action} onClick={() => remove.mutate()} disabled={remove.isPending}>
            Elimina
          </Button>
        )}
      </div>
    </div>
  );
}

const TITLE: Record<EditAction, string> = {
  recipe: "Cambia ricetta",
  alternative: "Proponi un'alternativa",
  link: "Collega a un altro pasto",
  free: "Trasforma in voce libera",
  move: "Sposta",
  copy: "Copia",
  delete: "Eliminare questo pasto?",
};

/** «Marco e Sara», «Luca e un ospite», «2 ospiti»: the guests a move takes along (§4.4). */
export function guestsPhrase(guests: ReadonlyArray<{ name: string | null }>): string {
  const named = guests.flatMap((g) => (g.name ? [g.name] : []));
  const unnamed = guests.length - named.length;
  const parts = [...named, ...(unnamed === 1 ? ["un ospite"] : unnamed > 1 ? [`${unnamed} ospiti`] : [])];
  const phrase = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}` : (parts[0] ?? "");
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** «Sposta» and «Copia in…»: a day and a place; the meal goes at the end of it (§4.4). */
function MoveForm({
  meal,
  mode,
  window,
  onNotice,
  onMoved,
  onCancel,
  onDone,
  onDraft,
}: {
  meal: Meal;
  mode: "move" | "copy";
  window: { from: string; to: string };
  onNotice: (n: PanelNotice | null) => void;
  /** Moved: the form has nothing more to do. After a copy it stays, for another day. */
  onMoved: () => void;
  onCancel: () => void;
  onDone: () => Promise<unknown>;
  onDraft: (dirty: boolean) => void;
}) {
  const [start, setStart] = useState({ date: meal.date < window.from ? window.from : meal.date, slot: meal.slot });
  const [date, setDate] = useState(start.date);
  const [slot, setSlot] = useState<MealSlot>(start.slot);
  useDraft(date !== start.date || slot !== start.slot, onDraft);
  const idem = useIdempotencyKey();
  // Which options a copy of a meal to be decided takes along, only when not all of them can (§7.3).
  // Once touched it keeps asking, even if the others' withdrawals make them all fit.
  const [ticked, setTicked] = useState<string[] | null>(null);
  const asksOptions = mode === "copy" && (ticked !== null || copyNeedsChoice(meal));
  const optionIds = stillCopyable(meal, ticked ?? copyDefault(meal));
  const nothingToCopy = asksOptions && optionIds.length === 0;
  const copyBody = { date, slot, ...(asksOptions ? { optionIds } : {}) };
  const run = useMutation({
    mutationFn: () =>
      mode === "move"
        ? api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, date, slot } })
        : api<Meal>(`/meals/${meal.id}/copy`, { method: "POST", body: copyBody, idempotencyKey: idem.keyFor(copyBody) }),
    onSuccess: (saved) => {
      idem.done();
      const where = `${SLOT_IN_SENTENCE[slot]} di ${dayLong(date)}`;
      // Copied there: until another day is chosen, nothing is half done.
      setStart({ date, slot });
      if (mode === "copy") return onNotice({ tone: "success", text: `Copiato ${where}${meal.leftovers?.length ? ", senza gli avanzi" : ""}.` });
      onMoved();
      // Who is at the table is a fact of the day: on another day everyone is back, and the guests
      // come along with a question (§4.4).
      const table = date !== meal.date ? meal.table : null;
      const left = leftoversLost(meal, saved) ? " I suoi avanzi restano dov'erano, e la spesa non li conta più." : "";
      const lost = (deadlineLost(meal, saved) ? ` ${DEADLINE_LOST}` : "") + left;
      if (!table) return onNotice({ tone: "success", text: `Spostato ${where}.${lost}` });
      const back = (table.absent.length > 0 ? `Spostato ${where}: a tavola tornano tutti, controlla chi c'è.` : `Spostato ${where}.`) + lost;
      const guests = table.guests;
      if (guests.length === 0) return onNotice({ tone: "success", text: back });
      onNotice({
        tone: "success",
        text: `${back} ${guestsPhrase(guests)} ${guests.length > 1 ? "vengono" : "viene"} anche ${weekdayOf(date)}?`,
        action: {
          label: guests.length > 1 ? "Toglili" : "Togli l'ospite",
          run: () => {
            onNotice(null);
            void Promise.all(guests.map((g) => api(`/meals/${meal.id}/guests/${g.id}`, { method: "DELETE" })))
              .then(() => onNotice({ tone: "success", text: guests.length > 1 ? "Ospiti tolti." : "Ospite tolto." }))
              .catch((err: unknown) => onNotice(noticeOf(err)))
              .finally(() => void onDone());
          },
        },
      });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onDone,
  });
  const same = mode === "move" && date === meal.date && slot === meal.slot;
  const valid = !!date && date >= window.from && date <= window.to;
  return (
    <form
      className={styles.moveForm}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !same && !nothingToCopy) run.mutate();
      }}
      noValidate
    >
      <DateField label="Giorno" value={date} onChange={setDate} min={window.from} max={window.to} className={styles.dateField} />
      <Select label="Pasto" value={slot} onChange={(v) => setSlot(v as MealSlot)} options={SLOT_OPTIONS} className={styles.slotField} />
      {asksOptions ? <CopyOptions meal={meal} chosen={optionIds} onChange={setTicked} /> : null}
      <div className={`${styles.formActions} fill-rows`}>
        <Button type="submit" variant="secondary" disabled={!valid || same || nothingToCopy || run.isPending}>
          {mode === "move" ? "Sposta qui" : "Copia qui"}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Lascia stare
        </Button>
      </div>
    </form>
  );
}
