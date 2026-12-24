import type { CalendarShoppingPreview, FreeEntry, Meal, MealSlot, ShoppingCalendarChange } from "@boh/contracts";
import { addDays, mondayOf } from "@boh/domain";
import { cap } from "../../lib/text.ts";
import { dayTitle, SLOT_IN_SENTENCE, SLOT_LABEL, weekdayOf } from "./data.ts";

/** What «Crea la lista della spesa» and «Il calendario è cambiato» say (docs/algoritmi/calendario.md §8). */

/** The page's button and its dialog: one word, «lista della spesa», everywhere. */
export const SHOP_BUTTON = "Crea la lista della spesa";
export const SHOP_TITLE = "Lista della spesa dai pasti";

/** The days it starts from (§8.1): the week on screen from today on; for a week already past, this one. */
export function defaultDays(monday: string, today: string): { from: string; to: string } {
  const sunday = addDays(monday, 6);
  if (sunday < today) return { from: today, to: addDays(mondayOf(today), 6) };
  return { from: monday > today ? monday : today, to: sunday };
}

type When = { date: string; slot: MealSlot };
/** «giovedì cena»; with the number when the days are more than a week and a name is not enough. */
export const mealWhen = (m: When, numbered = false): string => `${numbered ? dayTitle(m.date).toLowerCase() : weekdayOf(m.date)} ${SLOT_LABEL[m.slot].toLowerCase()}`;

/** «Nessuna ricetta per venerdì a cena», «Nessun dolce per venerdì»: a place left empty, in a sentence. */
export function nothingFor(m: When, { numbered = false, still = false } = {}): string {
  const day = numbered ? dayTitle(m.date).toLowerCase() : weekdayOf(m.date);
  const none = still ? "Ancora ness" : "Ness";
  return m.slot === "dessert" ? `${none}un dolce per ${day}` : `${none}una ricetta per ${day} ${SLOT_IN_SENTENCE[m.slot]}`;
}

/** Two of these days may share a name. */
export const needsNumbers = (days: readonly string[]): boolean => new Set(days.map(weekdayOf)).size < new Set(days).size;

const mealsLabel = (n: number) => (n === 1 ? "1 pasto" : `${n} pasti`);
/** «"A"», «"A" e "B"» */
export const listNames = (lists: readonly { name: string }[]): string => new Intl.ListFormat("it").format(lists.map((l) => `«${l.name}»`));

/** «8 pasti, 2 voci non nella spesa, 1 pasto già in un'altra lista». `included`: those put in all the same. */
export function shoppingSummary(p: CalendarShoppingPreview, included: number): string {
  const parts = [mealsLabel(p.mealCount + included)];
  if (p.freeEntries.length) parts.push(p.freeEntries.length === 1 ? "1 voce non nella spesa" : `${p.freeEntries.length} voci non nella spesa`);
  const out = p.alreadyListed.length - included;
  if (out > 0) parts.push(`${mealsLabel(out)} già in un'altra lista`);
  if (p.inThisList > 0) parts.push(`${mealsLabel(p.inThisList)} già in questa lista`);
  return parts.join(", ");
}

/**
 * The first line of the dialog: «Gli ingredienti di 8 pasti, da lunedì 21 a domenica 27, vanno in una
 * nuova lista.» `count` null while it is still counting; `list`: the name of an open list chosen.
 */
export function shoppingLead({ from, to, count, list }: { from: string; to: string; count: number | null; list: string | null }): string {
  const where = list ? `nella lista «${list}»` : "in una nuova lista";
  if (!from || !to || to < from) return `Gli ingredienti dei pasti dei giorni scelti vanno ${where}.`;
  const days = from === to ? `di ${dayTitle(from).toLowerCase()}` : `da ${dayTitle(from).toLowerCase()} a ${dayTitle(to).toLowerCase()}`;
  // While counting, and with none to put in: the summary below says how many.
  if (!count) return `Gli ingredienti dei pasti ${days} vanno ${where}.`;
  return `Gli ingredienti ${count === 1 ? "di 1 pasto" : `di ${count} pasti`}, ${days}, vanno ${where}.`;
}

/** «In lista: Spesa di sabato» on a meal (§8.3). */
export const inListsLabel = (m: Pick<Meal, "inLists">): string | null => (m.inLists?.length ? `In lista: ${m.inLists.map((l) => l.name).join(", ")}` : null);

const WHY: Record<FreeEntry["reason"], string> = {
  free: "",
  gone: " (ricetta non più disponibile)",
  not_shared: " (ricetta non più condivisa)",
  other: "",
};
/** «sabato, pizza fuori» */
export const freeEntryText = (e: FreeEntry, numbered = false): string => `${numbered ? dayTitle(e.date).toLowerCase() : weekdayOf(e.date)}, ${e.title}${WHY[e.reason]}`;

/** «Carbonara di giovedì cena»: a meal among others of the same recipe. */
export const mealName = (m: ShoppingCalendarChange["meal"], numbered = false): string => (m.date && m.slot ? `${m.title} di ${mealWhen({ date: m.date, slot: m.slot }, numbered)}` : m.title);

export interface ChangeLine {
  /** The meal's id, or the kind of a line about several: two meals may read the same. */
  id: string;
  text: string;
}

/**
 * The changes as short lines (§8.3): «1 pasto nuovo (giovedì cena)», «Mercoledì cena, Amatriciana: da
 * 4 a 3 persone». The `unclear` ones are a question, not a line (`FromCalendar`).
 */
export function changeLines(changes: readonly ShoppingCalendarChange[], numbered = false): ChangeLine[] {
  const of = <K extends ShoppingCalendarChange["kind"]>(kind: K) => changes.filter((c): c is Extract<ShoppingCalendarChange, { kind: K }> => c.kind === kind);
  const when = (m: ShoppingCalendarChange["meal"]) => (m.date && m.slot ? mealWhen({ date: m.date, slot: m.slot }, numbered) : null);
  const one = (m: ShoppingCalendarChange["meal"], sep: string, text: string): ChangeLine => ({ id: m.id ?? text, text: when(m) ? `${cap(when(m)!)}${sep}${text}` : text });
  const added = of("added");
  const removed = of("removed");
  return [
    ...(added.length ? [{ id: "added", text: `${added.length === 1 ? "1 pasto nuovo" : `${added.length} pasti nuovi`} (${added.map((c) => when(c.meal) ?? c.meal.title).join(", ")})` }] : []),
    ...(removed.length ? [{ id: "removed", text: `${removed.length === 1 ? "1 pasto tolto" : `${removed.length} pasti tolti`} (${removed.map((c) => c.meal.title).join(", ")})` }] : []),
    ...of("servings").map((c) => one(c.meal, ", ", `${c.meal.title}: da ${c.before} a ${c.after === 1 ? "1 persona" : `${c.after} persone`}`)),
    ...of("recipe").map((c) => one(c.meal, ": ", `${c.before} diventa ${c.meal.title}`)),
    ...of("alone").map((c, i) => ({ id: `alone-${i}`, text: `${c.meal.title} resta in lista, ma nessun pasto la usa più: se non serve, toglila da «Ricette, negozio e dispensa»` })),
  ];
}
