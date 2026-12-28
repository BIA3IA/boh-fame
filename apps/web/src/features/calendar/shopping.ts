import { type CalendarShoppingPreview, type FreeEntry, type Meal, MEAL_SLOTS, type MealSlot, type ShoppingCalendarChange, type ShoppingMealRef } from "@boh/contracts";
import { addDays, mondayOf } from "@boh/domain";
import { cap } from "../../lib/text.ts";
import { dayInSentence, dayTitle, SLOT_IN_SENTENCE, SLOT_LABEL, weekdayOf } from "./data.ts";

/** What «Crea la lista della spesa» and «Il calendario è cambiato» say (docs/algoritmi/calendario.md §8). */

/** The page's button and its dialog: one word, «lista della spesa», everywhere. */
export const SHOP_BUTTON = "Crea la lista della spesa";
/** How it begins, for a phone. */
export const SHOP_BUTTON_SHORT = "Crea la lista";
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

export const mealsLabel = (n: number) => (n === 1 ? "1 pasto" : `${n} pasti`);
/** «"A"», «"A" e "B"» */
export const listNames = (lists: readonly { name: string }[]): string => new Intl.ListFormat("it").format(lists.map((l) => `«${l.name}»`));

type Listed = CalendarShoppingPreview["alreadyListed"][number];

/** A meal «Scegli i pasti» offers; `lists` empty when no other open list has it. */
export interface Offered {
  meal: ShoppingMealRef;
  lists: Listed["lists"];
  unsure: boolean;
}

/** The meals one can choose among, by day, in the calendar's order. */
export function offeredByDay(p: Pick<CalendarShoppingPreview, "meals" | "alreadyListed">): Array<{ date: string; meals: Offered[] }> {
  const all: Offered[] = [...(p.meals ?? []).map((meal) => ({ meal, lists: [], unsure: false })), ...p.alreadyListed.map((x) => ({ ...x, unsure: x.unsure ?? false }))];
  all.sort((a, b) => a.meal.date.localeCompare(b.meal.date) || MEAL_SLOTS.indexOf(a.meal.slot) - MEAL_SLOTS.indexOf(b.meal.slot));
  const days = new Map<string, Offered[]>();
  for (const o of all) days.set(o.meal.date, [...(days.get(o.meal.date) ?? []), o]);
  return [...days].map(([date, meals]) => ({ date, meals }));
}

export interface HoldingList {
  id: string;
  name: string;
  /** How many of the meals left out it has. */
  count: number;
  /** Of those, how many it only may have: it no longer knows for which meals its recipes are. */
  maybe: number;
  /** The first and the last day of those meals: two lists made on the same day have the same name. */
  from?: string;
  to?: string;
}

/** «11 pasti · tra lunedì 28 e venerdì 1», «Forse 1 pasto · lunedì 28», «11 pasti, forse altri 4 · …». */
export function holdingText(l: HoldingList): string {
  const sure = l.count - l.maybe;
  const n = sure === 0 ? `Forse ${mealsLabel(l.maybe)}` : `${mealsLabel(sure)}${l.maybe === 0 ? "" : `, forse ${l.maybe === 1 ? "un altro" : `altri ${l.maybe}`}`}`;
  if (!l.from || !l.to) return n;
  return `${n} · ${l.from === l.to ? dayInSentence(l.from) : `tra ${dayInSentence(l.from)} e ${dayInSentence(l.to)}`}`;
}

/** The lists that have the meals left out, one each, however many meals; first the one they would go in. */
export function holdingLists(out: readonly Listed[], here: { id: string; name: string; count: number } | null): HoldingList[] {
  const lists = new Map<string, HoldingList>();
  if (here && here.count > 0) lists.set(here.id, { ...here, maybe: 0 });
  for (const x of out)
    for (const l of x.lists) {
      const had = lists.get(l.id);
      const { date } = x.meal;
      lists.set(l.id, {
        id: l.id,
        name: l.name,
        count: (had?.count ?? 0) + 1,
        maybe: (had?.maybe ?? 0) + (x.unsure ? 1 : 0),
        from: had?.from && had.from < date ? had.from : date,
        to: had?.to && had.to > date ? had.to : date,
      });
    }
  return [...lists.values()];
}

/**
 * «Aggiungo 4 pasti. Altri 11 sono già in «Spesa di giovedì».» `count`: the meals that go in now;
 * `out`: those of other lists left out; `target`: the name of the open list chosen.
 */
export function shoppingSummary(p: CalendarShoppingPreview, { count, out, target }: { count: number; out: readonly Listed[]; target: string | null }): string {
  const groups = [
    { n: p.inThisList, lists: [{ id: "", name: target ?? "" }], maybe: false },
    ...[false, true].map((maybe) => {
      const mine = out.filter((x) => (x.unsure ?? false) === maybe);
      return { n: mine.length, lists: [...new Map(mine.flatMap((x) => x.lists).map((l) => [l.id, l])).values()], maybe };
    }),
  ].filter((g) => g.n > 0);
  const said: string[] = [];
  if (count > 0) said.push(`Aggiungo ${mealsLabel(count)}.`);
  else if (p.mealCount > 0) said.push("Nessun pasto scelto.");
  else if (groups.length === 0) return p.freeEntries.length > 0 ? "Nessuna ricetta da comprare in questi giorni." : "Nessun pasto in questi giorni.";
  groups.forEach(({ n, lists, maybe }, i) => {
    const one = n === 1;
    const who =
      count > 0 || i > 0
        ? one ? "Un altro" : `Altri ${n}`
        : p.mealCount > 0
          ? one ? "Uno" : `${n}`
          : groups.length > 1
            ? one ? "Un pasto di questi giorni" : `${n} pasti di questi giorni`
            : one ? "Il pasto di questi giorni" : `I ${n} pasti di questi giorni`;
    const where = lists.length === 1 ? listNames(lists) : "altre liste";
    const why = maybe ? `, che non ${lists.length === 1 ? "sa" : "sanno"} più per quali pasti sono le ${lists.length === 1 ? "sue" : "loro"} ricette` : "";
    said.push(`${who} ${maybe ? "forse " : ""}${one ? "è" : "sono"} già in ${where}${why}.`);
  });
  return said.join(" ");
}

/** The open list that takes most of the new meals by itself when opened, and how it is said. */
export function joinsByItself(p: CalendarShoppingPreview, targetId: string | null): { id: string; name: string; text: string } | null {
  const [best] = p.lists.filter((l) => l.id !== targetId && l.auto && l.auto.mealIds.length > 0).sort((a, b) => b.auto!.mealIds.length - a.auto!.mealIds.length);
  if (!best) return null;
  const n = best.auto!.mealIds.length;
  const who = n < p.mealCount ? `${n} dei ${p.mealCount} pasti nuovi ${n === 1 ? "entra da solo" : "entrano da soli"}` : n === 1 ? "Il pasto nuovo entra da solo" : `I ${n} pasti nuovi entrano da soli`;
  return { id: best.id, name: best.name, text: `${who} in «${best.name}» quando la apri${n < p.mealCount ? "" : ": un'altra lista non serve"}.` };
}

/**
 * The first line of the dialog: «Gli ingredienti dei pasti da lunedì 21 a domenica 27 vanno in una
 * nuova lista.» How many is in the summary. `list`: the name of an open list chosen.
 */
export function shoppingLead({ from, to, list }: { from: string; to: string; list: string | null }): string {
  const where = list ? `nella lista «${list}»` : "in una nuova lista";
  if (!from || !to || to < from) return `Gli ingredienti dei pasti dei giorni scelti vanno ${where}.`;
  const days = from === to ? `di ${dayTitle(from).toLowerCase()}` : `da ${dayTitle(from).toLowerCase()} a ${dayTitle(to).toLowerCase()}`;
  return `Gli ingredienti dei pasti ${days} vanno ${where}.`;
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
