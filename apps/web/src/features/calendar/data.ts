import type { CalendarDays, CalendarList, CalendarSuggestionsResponse, HouseRecipeShareList, Meal, MealComment, MealCommentList, MealSlot, MealVoteEvent } from "@boh/contracts";
import { ALWAYS_SHOWN_SLOTS, CALENDAR_LIMITS, MEAL_SLOTS } from "@boh/contracts";
import { addDays, daysBetween, mondayOf, weekdayIndex, zonedDate } from "@boh/domain";
import { queryOptions } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "../../lib/api.ts";
import { authorLabel, gone } from "../houses/data.ts";
import { pollDelay } from "../rooms/data.ts";

/** The calendars' data on the page (docs/algoritmi/calendario.md §13): mine and my houses'. */

export const calendarKeys = {
  all: ["calendars"] as const,
  list: ["calendars", "list"] as const,
  days: (id: string, from: string, to: string) => ["calendars", "days", id, from, to] as const,
  daysOf: (id: string) => ["calendars", "days", id] as const,
  suggestions: (id: string, date: string, slot: MealSlot, mealId: string | null, draw: number) =>
    ["calendars", "suggestions", id, date, slot, mealId, draw] as const,
  shares: (houseId: string) => ["houses", houseId, "recipe-shares"] as const,
  comments: (mealId: string) => ["meals", mealId, "comments"] as const,
};

/** How often an open calendar asks for changes (§10): a house's every 15 s, mine every 60 s if I am in a house, else never. */
export const HOUSE_POLL_MS = CALENDAR_LIMITS.housePollSeconds * 1000;
export const PERSONAL_POLL_MS = CALENDAR_LIMITS.personalPollSeconds * 1000;

export const calendarsQuery = queryOptions({
  queryKey: calendarKeys.list,
  queryFn: ({ signal }) => api<CalendarList>("/calendars", { signal }),
});

/**
 * One calendar's days. `poll`: every how many ms to ask again, only with the tab visible, slower
 * after errors, never after a 404 (a house one left). The server answers 304 to an unchanged week
 * (ETag, `no-cache`) and the browser turns it back into the body it already has.
 */
export const daysQuery = (id: string, from: string, to: string, poll: number | false = false) =>
  queryOptions({
    queryKey: calendarKeys.days(id, from, to),
    queryFn: ({ signal }) => api<CalendarDays>(`/calendars/${id}/days?from=${from}&to=${to}`, { signal }),
    // The previous week stays on screen while the next one loads: the page doesn't jump.
    placeholderData: (previous) => previous,
    refetchInterval: (q) => (poll === false || gone(q.state.error) ? false : pollDelay(q.state.fetchFailureCount, poll)),
    refetchIntervalInBackground: false,
    retry: (count, err) => !gone(err) && count < 2,
  });

/**
 * The comments of a house meal (§7), asked again with the house calendar's rhythm while they are
 * open: a comment written meanwhile shows within 15 seconds, like the meals (§10).
 */
export const commentsQuery = (mealId: string) =>
  queryOptions({
    queryKey: calendarKeys.comments(mealId),
    queryFn: ({ signal }) => api<MealCommentList>(`/meals/${encodeURIComponent(mealId)}/comments`, { signal }),
    // Opening a meal again asks at once: the meal's counter may already say «1 nuovo» that the
    // cached list (the app's 30 s staleTime) does not have yet.
    staleTime: 0,
    refetchInterval: (q) => (gone(q.state.error) ? false : pollDelay(q.state.fetchFailureCount, HOUSE_POLL_MS)),
    refetchIntervalInBackground: false,
    retry: (count, err) => !gone(err) && count < 2,
  });

/** The private recipes shared with a house (condivisione.md §4). */
export const recipeSharesQuery = (houseId: string) =>
  queryOptions({
    queryKey: calendarKeys.shares(houseId),
    queryFn: async ({ signal }) => (await api<HouseRecipeShareList>(`/houses/${encodeURIComponent(houseId)}/recipe-shares`, { signal })).items,
    retry: (count, err) => !gone(err) && count < 2,
  });

/** «Proposte per questo posto» (calendario.md §4.1, §4.2): three recipes for a day, place and draw. */
export const suggestionsQuery = (calendarId: string, date: string, slot: MealSlot, draw: number, mealId?: string, seen: readonly string[] = []) =>
  queryOptions({
    queryKey: [...calendarKeys.suggestions(calendarId, date, slot, mealId ?? null, draw), ...seen],
    queryFn: ({ signal }) =>
      api<CalendarSuggestionsResponse>(`/calendars/${encodeURIComponent(calendarId)}/suggestions`, {
        method: "POST",
        body: { date, slot, draw, ...(mealId ? { mealId } : {}), ...(seen.length ? { seen } : {}) },
        signal,
      }),
    placeholderData: (previous) => previous,
    retry: (count, err) => !gone(err) && count < 1,
  });

/** «/calendario?casa=…&settimana=…»: where «Apri in Casa Milano» goes; with a meal, its panel opens too. */
export function houseCalendarHref(houseId: string, date: string, mealId?: string): string {
  const p = new URLSearchParams({ casa: houseId, settimana: mondayOf(date), ...(mealId ? { pasto: mealId } : {}) });
  return `/calendario?${p}`;
}

/** Why a recipe meal has no recipe to open (§3.3). */
export const unavailableLabel = (m: Meal) => (m.recipe?.unavailable === "not_shared" ? "ricetta non più condivisa" : "ricetta non più disponibile");

export const SLOT_LABEL: Record<MealSlot, string> = {
  breakfast: "Colazione",
  lunch: "Pranzo",
  snack: "Merenda",
  dinner: "Cena",
  dessert: "Dolce",
};

/** «la cena», «il pranzo»: for words that agree with the place. */
export const SLOT_FEMININE: ReadonlySet<MealSlot> = new Set(["breakfast", "snack", "dinner"]);

/** «a cena», «a colazione», «per il dolce»: the place inside a sentence. */
export const SLOT_IN_SENTENCE: Record<MealSlot, string> = {
  breakfast: "a colazione",
  lunch: "a pranzo",
  snack: "a merenda",
  dinner: "a cena",
  dessert: "per il dolce",
};

/** «una cena tua», «un pranzo tuo»: one's own meal in that place, in «Hai anche … giovedì» (§3.1). */
export const SLOT_OF_YOURS: Record<MealSlot, string> = {
  breakfast: "una colazione tua",
  lunch: "un pranzo tuo",
  snack: "una merenda tua",
  dinner: "una cena tua",
  dessert: "un dolce tuo",
};

/** «alla cena», «al pranzo»: in «ci sei alla cena di casa?». */
export const SLOT_AT_HOUSE: Record<MealSlot, string> = {
  breakfast: "alla colazione",
  lunch: "al pranzo",
  snack: "alla merenda",
  dinner: "alla cena",
  dessert: "al dolce",
};

export const WEEKDAYS = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
const WEEKDAYS_SHORT = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];

const parts = (iso: string) => ({ day: Number(iso.slice(8, 10)), month: Number(iso.slice(5, 7)) - 1, year: Number(iso.slice(0, 4)) });
/** «mercoledì 23», inside a sentence. */
export const dayInSentence = (iso: string) => `${weekdayOf(iso)} ${parts(iso).day}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** «Lunedì 21» */
export const dayTitle = (iso: string) => `${cap(WEEKDAYS[weekdayIndex(iso)]!)} ${parts(iso).day}`;
/** «giovedì» */
export const weekdayOf = (iso: string) => WEEKDAYS[weekdayIndex(iso)]!;
/** «lunedì 21 dicembre» */
export const dayLong = (iso: string) => `${WEEKDAYS[weekdayIndex(iso)]} ${parts(iso).day} ${MONTHS[parts(iso).month]}`;
/** «lun» and «21», for the strip of days and the grid's header. */
export const dayShort = (iso: string) => ({ weekday: WEEKDAYS_SHORT[weekdayIndex(iso)]!, day: String(parts(iso).day) });

/** «21–27 dicembre»; across two months, short, to stay on one line of a phone: «30 nov – 6 dic», «28 dic 2026 – 3 gen 2027». */
export function weekLabel(monday: string): string {
  const sunday = addDays(monday, 6);
  const a = parts(monday);
  const b = parts(sunday);
  const short = (p: typeof a) => `${p.day} ${MONTHS[p.month]!.slice(0, 3)}`;
  if (a.year !== b.year) return `${short(a)} ${a.year} – ${short(b)} ${b.year}`;
  if (a.month !== b.month) return `${short(a)} – ${short(b)}`;
  return `${a.day}–${b.day} ${MONTHS[a.month]}`;
}

/** What a meal already in the calendar is cooked for: next to «2 a tavola» these are not people. */
export const portionsLabel = (n: number) => (n === 1 ? "1 porzione" : `${n} porzioni`);

/**
 * The places shown in a week: lunch and dinner always, the pinned ones, any optional place
 * with something in it this week, and all of them once «Mostra colazione e merenda» is pressed (§3.2).
 */
export function visibleSlots(days: CalendarDays["days"], pinned: readonly MealSlot[], allOpen: boolean): MealSlot[] {
  if (allOpen) return [...MEAL_SLOTS];
  const used = new Set<MealSlot>([...ALWAYS_SHOWN_SLOTS, ...pinned]);
  for (const d of days) for (const m of d.meals) used.add(m.slot);
  return MEAL_SLOTS.filter((s) => used.has(s));
}

export const mealsIn = (meals: readonly Meal[], slot: MealSlot) => meals.filter((m) => m.slot === slot);

/** True on screens wide enough for the week grid (desktop, §13.3). */
export function useWideScreen(query = "(min-width: 1024px)"): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = typeof window !== "undefined" ? window.matchMedia?.(query) : undefined;
      mql?.addEventListener("change", onChange);
      return () => mql?.removeEventListener("change", onChange);
    },
    () => (typeof window !== "undefined" ? !!window.matchMedia?.(query).matches : false),
    () => false,
  );
}

/**
 * What is new on a meal: «2 nuovi» next to the count of the comments, «2 novità» when some are
 * lines of the system, which that count leaves out.
 */
export const newLabel = (c: { unread: number; unreadWritten: number }) => (c.unread !== c.unreadWritten ? `${c.unread} novità` : c.unread === 1 ? "1 nuovo" : `${c.unread} nuovi`);
/** The same on top of the week: «3 commenti nuovi», «3 novità». */
export const newsLabel = (total: number, written: number) => (total !== written ? `${total} novità` : total === 1 ? "1 commento nuovo" : `${total} commenti nuovi`);
/** «1 commento», «3 commenti». */
export const commentsLabel = (n: number) => (n === 1 ? "1 commento" : `${n} commenti`);

/** «Marco: compro io il guanciale», on the closed row of the comments (calendario-giornaliero.md §6.1). */
export function lastCommentLabel(c: NonNullable<Meal["comments"]>): string {
  if (c.last) return `${c.last.author.me ? "Tu" : (c.last.author.name ?? "Una persona che non è più in casa")}: ${c.last.body}`;
  return c.count > 0 ? commentsLabel(c.count) : "nessuno";
}

const TIME = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" });

/** «20:00», in Rome. */
export const clockTime = (iso: string) => TIME.format(new Date(iso));

/** When a comment was written, as §13.4 says it: «oggi 18:42», «ieri», «lun 21». */
export function commentTime(iso: string, today: string): string {
  const at = new Date(iso);
  const day = zonedDate(at);
  const ago = daysBetween(day, today);
  if (ago === 0) return `oggi ${TIME.format(at)}`;
  if (ago === 1) return "ieri";
  const { weekday, day: n } = dayShort(day);
  return `${weekday} ${n}`;
}

/** «cena di giovedì 24», or just «giovedì 24» / «cena» when the other half didn't change. */
function placeOf(p: { date: string; slot: MealSlot }, other: { date: string; slot: MealSlot }): string {
  const day = dayTitle(p.date).toLowerCase();
  if (p.slot === other.slot) return day;
  const slot = SLOT_LABEL[p.slot].toLowerCase();
  return p.date === other.date ? slot : `${slot} di ${day}`;
}

/**
 * A line of the system as a sentence (§7.4): «Giulia ha spostato il pasto da giovedì 24 a venerdì
 * 25», «Bianca ha cambiato la ricetta: prima era Carbonara». Whoever deleted the account is «Una
 * persona che non è più in casa».
 */
export function systemLine(c: MealComment): string {
  const who = c.author?.inHouse === null ? "Tu" : c.author ? authorLabel({ ...c.author, inHouse: c.author.inHouse ?? false }) : "una persona che non è più in casa";
  const subject = who.charAt(0).toUpperCase() + who.slice(1);
  if (c.kind === "moved" && c.moved) {
    const { from, to, tableReset } = c.moved;
    return `${subject}${c.author?.inHouse === null ? " hai" : " ha"} spostato il pasto da ${placeOf(from, to)} a ${placeOf(to, from)}.${tableReset ? " A tavola tornano tutti." : ""}`;
  }
  if (c.kind === "recipe_changed") return c.previousTitle ? `${subject}${c.author?.inHouse === null ? " hai" : " ha"} cambiato la ricetta: prima era ${c.previousTitle}.` : `${subject}${c.author?.inHouse === null ? " hai" : " ha"} cambiato la ricetta.`;
  return (c.vote && voteLine(subject, c.vote, c.author?.inHouse === null ? null : who)) ?? "Aggiornamento del pasto.";
}

/** «1 voto», «3 voti». */
export const votesLabel = (n: number) => (n === 1 ? "1 voto" : `${n} voti`);
/** «3 voti su 3»: for the chosen option, of who was at the table. */
export const votesOutOf = (votes: number, members: number) => `${votesLabel(votes)} su ${members}`;

/** The lines of a meal to be decided (calendario-proposte.md §9.5). `who`: null in one's own calendar, with nobody to name. */
function voteLine(subject: string, v: MealVoteEvent, who: string | null): string {
  switch (v.kind) {
    case "vote_opened":
      return `${subject} ha proposto un'alternativa: ${v.title}.`;
    case "meal_undecided":
      return `${subject} ha messo il pasto da decidere.`;
    case "option_added":
      return `${subject} ha proposto: ${v.title}.`;
    case "decided":
      if (v.how === "wheel") return `Ha deciso la ruota${who ? ` (girata da ${who})` : ""}: ${v.title}.`;
      if (v.how === "deadline") return `Deciso alla scadenza: ${v.title}${v.votes !== null && v.tableMembers !== null ? `, ${votesOutOf(v.votes, v.tableMembers)}` : ""}.`;
      if (v.how === "deadline_wheel") return `Pari${v.slices ? ` tra ${v.slices} opzioni` : ""}: ha deciso la ruota alla scadenza: ${v.title}.`;
      return `${subject} ha scelto: ${v.title}.`;
    case "vote_unresolved":
      if (v.reason === "tie") return "Pari alla scadenza: decidete voi.";
      return v.reason === "no_votes" ? "Scadenza passata senza voti: decidete voi." : "Scadenza passata, ma le opzioni votate non si possono più scegliere: decidete voi.";
    case "decision_undone":
      return `${subject} ha annullato la scelta: si torna a votare.`;
  }
}
