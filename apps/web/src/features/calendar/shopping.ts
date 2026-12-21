import type { CalendarShoppingPreview, FreeEntry, Meal, MealSlot, ShoppingCalendarChange } from "@boh/contracts";
import { addDays, mondayOf } from "@boh/domain";
import { cap } from "../../lib/text.ts";
import { dayTitle, SLOT_LABEL, weekdayOf } from "./data.ts";

/** What «Fai la spesa» and «Il calendario è cambiato» say (docs/algoritmi/calendario.md §8). */

/** The days it starts from (§8.1): the week on screen from today on; for a week already past, this one. */
export function defaultDays(monday: string, today: string): { from: string; to: string } {
  const sunday = addDays(monday, 6);
  if (sunday < today) return { from: today, to: addDays(mondayOf(today), 6) };
  return { from: monday > today ? monday : today, to: sunday };
}

type When = { date: string; slot: MealSlot };
/** «giovedì cena»; with the number when the days are more than a week and a name is not enough. */
export const mealWhen = (m: When, numbered = false): string => `${numbered ? dayTitle(m.date).toLowerCase() : weekdayOf(m.date)} ${SLOT_LABEL[m.slot].toLowerCase()}`;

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

/** The changes as short lines (§8.3): «1 pasto nuovo (giovedì cena)», «Amatriciana: da 4 a 3 persone». */
export function changeLines(changes: readonly ShoppingCalendarChange[], numbered = false): string[] {
  const of = <K extends ShoppingCalendarChange["kind"]>(kind: K) => changes.filter((c): c is Extract<ShoppingCalendarChange, { kind: K }> => c.kind === kind);
  const when = (m: ShoppingCalendarChange["meal"]) => (m.date && m.slot ? mealWhen({ date: m.date, slot: m.slot }, numbered) : m.title);
  const day = (m: ShoppingCalendarChange["meal"]) => (m.date ? cap(numbered ? dayTitle(m.date) : weekdayOf(m.date)) : null);
  const added = of("added");
  const removed = of("removed");
  return [
    ...(added.length ? [`${added.length === 1 ? "1 pasto nuovo" : `${added.length} pasti nuovi`} (${added.map((c) => when(c.meal)).join(", ")})`] : []),
    ...(removed.length ? [`${removed.length === 1 ? "1 pasto tolto" : `${removed.length} pasti tolti`} (${removed.map((c) => c.meal.title).join(", ")})`] : []),
    ...of("servings").map((c) => `${c.meal.title}: da ${c.before} a ${c.after === 1 ? "1 persona" : `${c.after} persone`}`),
    ...of("recipe").map((c) => `${day(c.meal) ? `${day(c.meal)}: ` : ""}${c.before} diventa ${c.meal.title}`),
  ];
}
