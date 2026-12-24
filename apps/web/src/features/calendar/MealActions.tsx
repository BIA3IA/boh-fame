import type { Meal, MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { useMutation } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowLeftRight, ArrowUpToLine, CalendarDays, Copy, Link2, type LucideIcon, Replace, Trash2, Type } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { ActionMenu, type MenuAction } from "../../components/ui/Menu.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api } from "../../lib/api.ts";
import { copyDefault, copyNeedsChoice, deleteLines, stillCopyable } from "./choice.ts";
import { CopyOptions } from "./CopyOptions.tsx";
import { dayLong, SLOT_IN_SENTENCE, SLOT_LABEL } from "./data.ts";
import { useDraft } from "./draft.ts";
import { useIdempotencyKey } from "./idempotency.ts";
import { LinkForm } from "./Leftovers.tsx";
import { canLeavePlace, moveMeal, movedNotice, reorderedText } from "./move.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { SlotSuggestions } from "./SlotSuggestions.tsx";
import styles from "./calendar.module.css";
import own from "./MealPanel.module.css";

/** The one whose form takes the place of the actions. */
export type EditAction = "recipe" | "link" | "free" | "move" | "copy" | "delete";

const SLOT_OPTIONS = MEAL_SLOTS.map((s) => ({ value: s, label: SLOT_LABEL[s] }));

/**
 * What can be done to a meal (docs/algoritmi/calendario-giornaliero.md §4.2). In a card of the day, inside
 * its «Modifica», a short grid of soft buttons; in the panel (`more`) a row always in sight, an icon
 * over a word: moving, changing the recipe, deleting, and «Altro» for what one needs now and then.
 * The one pressed gives its place to its form (a title, the fields, «Lascia stare»), so nothing
 * opens out of sight below; closed, the buttons are back and the focus goes to the one pressed.
 */
export function MealActions({
  meal,
  slotSize,
  window,
  today,
  action,
  onAction,
  onNotice,
  onChanged,
  onDeleted,
  onSwap,
  onDraft,
  more,
  moreRef,
}: {
  meal: Meal;
  slotSize: number;
  window: { from: string; to: string };
  today: string;
  action: EditAction | null;
  onAction: (a: EditAction | null) => void;
  onNotice: (n: PanelNotice | null) => void;
  onChanged: () => Promise<unknown>;
  onDeleted: (meal: Meal) => void;
  onSwap: (meal: Meal) => void;
  /** A day or a place chosen, not moved or copied to yet. */
  onDraft: (dirty: boolean) => void;
  /** In the panel: what else goes in «Altro», before the rest. */
  more?: MenuAction[] | undefined;
  moreRef?: RefObject<HTMLButtonElement | null>;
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
    // The button pressed is gone, with the grid: the form says where one is.
    if (action) title.current?.focus();
    if (before && !action && document.activeElement === document.body) (buttons.current.get(before) ?? moreRef?.current)?.focus({ preventScroll: true });
  }, [action]);

  const patch = (body: Record<string, unknown>) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, ...body } });
  const reorder = useMutation({
    mutationFn: (position: number) => moveMeal(meal, { date: meal.date, slot: meal.slot, position }),
    // No «Annulla»: the button next to this one takes it back.
    onSuccess: (_, position) => onNotice({ tone: "success", text: reorderedText(meal, position) }),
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
  const remove = useRemoveMeal(meal, { onNotice, onChanged, onDeleted });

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
  if (action) {
    return (
      <div id={formId} className={styles.actionPanel} role="group" aria-labelledby={titleId}>
        <p ref={title} id={titleId} tabIndex={-1} className={styles.actionTitle}>
          {TITLE[action]}
        </p>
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
        {action === "delete" ? <DeleteChoice lines={goesWithIt} pending={remove.isPending} onDelete={() => remove.mutate()} onCancel={() => onAction(null)} /> : null}
      </div>
    );
  }

  // Two to a row, even on a phone; an odd one out takes the whole row.
  // What was cooked stays what and when it was (calendario.md §4.4).
  const cooked = !!meal.cooked;
  if (more) {
    const button = (a: EditAction, icon: LucideIcon, label: string, name: string, onPress = () => onAction(a)) => (
      <button
        type="button"
        ref={(el) => {
          if (el) buttons.current.set(a, el);
          else buttons.current.delete(a);
        }}
        className={own.act}
        data-danger={a === "delete" || undefined}
        disabled={a === "delete" && remove.isPending}
        aria-label={name}
        title={name}
        onClick={onPress}
      >
        <Icon as={icon} />
        {label}
      </button>
    );
    const canLeave = canLeavePlace(meal);
    const order = (id: string, label: string, icon: LucideIcon, position: number, possible: boolean): MenuAction => ({
      id,
      label: `${label} ${SLOT_IN_SENTENCE[meal.slot]}`,
      icon,
      disabled: !possible || reorder.isPending,
      onAction: () => reorder.mutate(position),
    });
    const items: MenuAction[] = [
      ...more,
      ...(meal.kind === "leftovers" && !cooked
        ? [
            { id: "link", label: TITLE.link, icon: Link2, onAction: () => onAction("link") },
            { id: "free", label: TITLE.free, icon: Type, onAction: () => onAction("free") },
          ]
        : []),
      ...(canLeave ? [{ id: "swap", label: "Scambia con un altro pasto", icon: ArrowLeftRight, onAction: () => onSwap(meal) }] : []),
      { id: "copy", label: "Copia in un altro giorno", icon: Copy, onAction: () => onAction("copy") },
      ...(slotSize > 1
        ? [
            order("before", "Metti prima", ArrowUpToLine, meal.position - 1, meal.position > 0),
            order("after", "Metti dopo", ArrowDownToLine, meal.position + 1, meal.position < slotSize - 1),
          ]
        : []),
    ];
    return (
      <div className={own.quiet}>
        {canLeave ? button("move", CalendarDays, "Sposta", "Sposta in un altro giorno") : null}
        {meal.kind === "recipe" && !cooked ? button("recipe", Replace, "Cambia", "Cambia ricetta") : null}
        {button("delete", Trash2, "Elimina", DELETE_LABEL, () => (goesWithIt.length ? onAction("delete") : remove.mutate()))}
        <ActionMenu label="Altre azioni sul pasto" text="Altro" buttonRef={moreRef} items={items} className={own.act} />
      </div>
    );
  }
  const pairs = [
    ...(meal.kind === "recipe" && !cooked ? [opener("recipe", "Cambia ricetta")] : []),
    ...(!canLeavePlace(meal) ? [] : [opener("move", "Sposta", "quiet", "Sposta in un altro giorno"), swap]),
    opener("copy", "Copia", "quiet", "Copia in un altro giorno"),
  ];
  return (
    <div className={styles.actions}>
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
          opener("delete", DELETE_LABEL, "danger")
        ) : (
          <Button variant="danger" className={styles.action} onClick={() => remove.mutate()} disabled={remove.isPending}>
            {DELETE_LABEL}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The words of the removal of a meal, the same in the panel and in a card of the day. */
const DELETE_LABEL = "Elimina il pasto";
const DELETE_QUESTION = "Eliminare questo pasto?";

const TITLE: Record<EditAction, string> = {
  recipe: "Cambia ricetta",
  link: "Collega a un altro pasto",
  free: "Trasforma in voce libera",
  move: "Sposta",
  copy: "Copia",
  delete: DELETE_QUESTION,
};

/** The removal; the page says «Hai eliminato…» with «Annulla» (`onDeleted`, §4.4). */
function useRemoveMeal(
  meal: Meal,
  { onNotice, onChanged, onDeleted }: { onNotice: (n: PanelNotice | null) => void; onChanged: () => Promise<unknown>; onDeleted: (meal: Meal) => void },
) {
  return useMutation({
    mutationFn: () => api(`/meals/${meal.id}?expectedVersion=${meal.version}`, { method: "DELETE" }),
    onSuccess: () => onDeleted(meal),
    onError: (err) => {
      onNotice(noticeOf(err));
      void onChanged();
    },
  });
}

/** What goes away with the meal, and the two answers (§7.3). */
function DeleteChoice({ lines, pending, onDelete, onCancel }: { lines: string[]; pending: boolean; onDelete: () => void; onCancel: () => void }) {
  return (
    <>
      {lines.length ? <p className={styles.readOnlyLine}>{lines.join(" ")}</p> : null}
      <div className={`${styles.actionRow} fill-rows`}>
        <Button variant="danger" onClick={onDelete} disabled={pending}>
          {lines.length ? "Elimina comunque" : "Elimina"}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Lascia stare
        </Button>
      </div>
    </>
  );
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
        ? moveMeal(meal, { date, slot })
        : api<Meal>(`/meals/${meal.id}/copy`, { method: "POST", body: copyBody, idempotencyKey: idem.keyFor(copyBody) }),
    onSuccess: (saved) => {
      idem.done();
      const where = `${SLOT_IN_SENTENCE[slot]} di ${dayLong(date)}`;
      // Copied there: until another day is chosen, nothing is half done.
      setStart({ date, slot });
      if (mode === "copy") return onNotice({ tone: "success", text: `Copiato ${where}${meal.leftovers?.length ? ", senza gli avanzi" : ""}.` });
      onMoved();
      onNotice(movedNotice(meal, saved, { onNotice, onChanged: onDone }));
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
