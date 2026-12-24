import type { CalendarDays, Meal, MealSlot, MealTable } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { api } from "../../lib/api.ts";
import { DEADLINE_LOST, deadlineLost } from "./choice.ts";
import { dayLong, SLOT_IN_SENTENCE, weekdayOf } from "./data.ts";
import { leftoversLost } from "./leftovers-text.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";

/**
 * Moving a meal (docs/algoritmi/calendario.md §4.4), the same by «Sposta», by «Prima» and «Dopo»
 * and by dragging it: which moves can be asked, the request, what is said after and «Annulla».
 */

/** `position`: its order among the meals of the place; without, the end of it. */
export type Place = { date: string; slot: MealSlot; position?: number };
export type WriteWindow = { from: string; to: string };

const samePlace = (a: Place, b: Place) => a.date === b.date && a.slot === b.slot;
const inWindow = (date: string, window: WriteWindow) => date >= window.from && date <= window.to;
const whereSaid = (p: Place) => `${SLOT_IN_SENTENCE[p.slot]} di ${dayLong(p.date)}`;

/** What was cooked stays where it was, and a house meal is moved in the house's calendar; only the order may change. */
export const canLeavePlace = (meal: Meal) => !meal.readOnly && !meal.cooked;

/** Whether a meal can go to a place that has these meals; to its own one only to change order. */
export function canMoveTo(meal: Meal, to: Place, there: readonly Meal[], window: WriteWindow): boolean {
  if (meal.readOnly || !inWindow(meal.date, window) || !inWindow(to.date, window)) return false;
  const others = there.filter((m) => !m.readOnly && m.id !== meal.id).length;
  if (samePlace(meal, to)) return others > 0;
  return canLeavePlace(meal) && others < CALENDAR_LIMITS.mealsPerSlot;
}

export const moveMeal = (meal: Meal, to: Place) =>
  api<Meal>(`/meals/${meal.id}`, {
    method: "PATCH",
    body: { expectedVersion: meal.version, ...(samePlace(meal, to) ? {} : { date: to.date, slot: to.slot }), ...(to.position === undefined ? {} : { position: to.position }) },
  });

export const reorderedText = (before: Meal, position: number) => (position < before.position ? "Spostato prima." : "Spostato dopo.");

/** «Marco e Sara», «Luca e un ospite», «2 ospiti»: the guests a move takes along (§4.4). */
export function guestsPhrase(guests: ReadonlyArray<{ name: string | null }>): string {
  const named = guests.flatMap((g) => (g.name ? [g.name] : []));
  const unnamed = guests.length - named.length;
  const parts = [...named, ...(unnamed === 1 ? ["un ospite"] : unnamed > 1 ? [`${unnamed} ospiti`] : [])];
  const phrase = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}` : (parts[0] ?? "");
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** Who has the meal on screen: told where it goes before the server answers, and where it is after (null: refused). */
export type MoveScreen = { going: (meal: Meal, to: Place) => void; settled: (now: Meal | null) => void };

type Said = {
  onNotice: (n: PanelNotice | null) => void;
  onChanged: () => Promise<unknown>;
  screen?: MoveScreen;
};

/** After a move: where the meal is, what the move changed, the question about the guests, «Annulla». */
export function movedNotice(before: Meal, saved: Meal, said: Said): PanelNotice {
  const undo = undoRunner(before, saved, said);
  if (samePlace(before, saved)) return { tone: "success", text: reorderedText(before, saved.position), undo };
  const where = whereSaid(saved);
  // Who is at the table is a fact of the day: on another day everyone is back, and the guests
  // come along with a question (§4.4).
  const table: MealTable | null = saved.date !== before.date ? before.table : null;
  const text =
    (table && table.absent.length > 0 ? `Spostato ${where}: a tavola tornano tutti, controlla chi c'è.` : `Spostato ${where}.`) +
    (deadlineLost(before, saved) ? ` ${DEADLINE_LOST}` : "") +
    (leftoversLost(before, saved) ? " I suoi avanzi restano dov'erano, e la spesa non li conta più." : "");
  const guests = table?.guests ?? [];
  if (guests.length === 0) return { tone: "success", text, undo };
  return {
    tone: "success",
    text: `${text} ${guestsPhrase(guests)} ${guests.length > 1 ? "vengono" : "viene"} anche ${weekdayOf(saved.date)}?`,
    action: {
      label: guests.length > 1 ? "Toglili" : "Togli l'ospite",
      run: () => {
        said.onNotice(null);
        void Promise.all(guests.map((g) => api(`/meals/${before.id}/guests/${g.id}`, { method: "DELETE" })))
          .then(() => said.onNotice({ tone: "success", text: guests.length > 1 ? "Ospiti tolti." : "Ospite tolto." }))
          .catch((err: unknown) => said.onNotice(noticeOf(err)))
          .finally(() => void said.onChanged());
      },
    },
    undo,
  };
}

/**
 * Back as it was: the place and the order, and what a change of day takes away (§4.4): who had
 * said «Non ci sono», «Saltato», the deadline of the vote unless it is past by now. The version is
 * the one the move left: if someone changed the meal meanwhile, the server refuses.
 * `whole`: false when the meal is back but not all of the rest.
 */
async function undoMove(before: Meal, saved: Meal): Promise<{ meal: Meal; whole: boolean }> {
  const vote = before.vote;
  const deadline = vote?.closeRule && vote.closeRule !== saved.vote?.closeRule && vote.closesAt && new Date(vote.closesAt) > new Date() ? { closeRule: vote.closeRule } : {};
  let meal = await api<Meal>(`/meals/${before.id}`, {
    method: "PATCH",
    body: { expectedVersion: saved.version, ...(samePlace(before, saved) ? {} : { date: before.date, slot: before.slot }), position: before.position, ...deadline },
  });
  if (before.date === saved.date) return { meal, whole: true };
  try {
    for (const p of before.table?.absent ?? []) meal = await api<Meal>(`/meals/${before.id}/table/${p.memberId}`, { method: "PUT", body: { present: false } });
    if (before.skipped) meal = await api<Meal>(`/meals/${before.id}/skip`, { method: "POST" });
    return { meal, whole: true };
  } catch {
    return { meal, whole: false };
  }
}

function undoRunner(before: Meal, saved: Meal, { onNotice, onChanged, screen }: Said) {
  return () => {
    onNotice(null);
    screen?.going(saved, before);
    void undoMove(before, saved)
      .then(({ meal, whole }) => {
        screen?.settled(meal);
        const text = samePlace(before, saved) ? "Annullato: l'ordine è quello di prima." : `Annullato: il pasto è di nuovo ${whereSaid(before)}.`;
        const lost = deadlineLost(before, meal) ? ` ${DEADLINE_LOST}` : "";
        onNotice(whole ? { tone: "success", text: text + lost } : { tone: "error", text: `${text}${lost} Il resto non è tornato com'era: controlla ${before.skipped ? "se era saltato" : "chi c'è a tavola"}.` });
      })
      .catch((err: unknown) => {
        screen?.settled(null);
        onNotice(noticeOf(err));
      })
      .finally(() => void onChanged());
  };
}

/**
 * The days with a meal in another place, before the server says so and until they are read again.
 * Days that don't have that date just lose it: it went to another week.
 */
export function placeMeal(data: CalendarDays, meal: Meal, to: Place): CalendarDays {
  const days = data.days.map((d) => {
    const rest = d.meals.filter((m) => m.id !== meal.id);
    if (d.date !== to.date) return rest.length === d.meals.length ? d : { ...d, meals: inOrder(rest) };
    const next = rest.filter((m) => m.slot === to.slot && !m.readOnly)[to.position ?? Infinity];
    const at = next ? rest.indexOf(next) : rest.findLastIndex((m) => m.slot === to.slot && !m.readOnly) + 1;
    return { ...d, meals: inOrder([...rest.slice(0, at), { ...meal, date: to.date, slot: to.slot }, ...rest.slice(at)]) };
  });
  return { ...data, days };
}

/** The positions of one's own meals after one came or went: 0, 1, 2 in each place. */
function inOrder(meals: Meal[]): Meal[] {
  const next = new Map<MealSlot, number>();
  return meals.map((m) => {
    if (m.readOnly) return m;
    const position = next.get(m.slot) ?? 0;
    next.set(m.slot, position + 1);
    return m.position === position ? m : { ...m, position };
  });
}
