import type { CalendarDays, CalendarList, HouseRecipeShareList, Meal, MealSlot } from "@boh/contracts";
import { ALWAYS_SHOWN_SLOTS, CALENDAR_LIMITS, MEAL_SLOTS } from "@boh/contracts";
import { addDays, mondayOf, weekdayIndex } from "@boh/domain";
import { queryOptions } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "../../lib/api.ts";
import { gone } from "../houses/data.ts";
import { pollDelay } from "../rooms/data.ts";

/** The calendars' data on the page (docs/algoritmi/calendario.md §13): mine and my houses'. */

export const calendarKeys = {
  all: ["calendars"] as const,
  list: ["calendars", "list"] as const,
  days: (id: string, from: string, to: string) => ["calendars", "days", id, from, to] as const,
  daysOf: (id: string) => ["calendars", "days", id] as const,
  shares: (houseId: string) => ["houses", houseId, "recipe-shares"] as const,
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

/** The private recipes shared with a house (condivisione.md §4). */
export const recipeSharesQuery = (houseId: string) =>
  queryOptions({
    queryKey: calendarKeys.shares(houseId),
    queryFn: async ({ signal }) => (await api<HouseRecipeShareList>(`/houses/${encodeURIComponent(houseId)}/recipe-shares`, { signal })).items,
    retry: (count, err) => !gone(err) && count < 2,
  });

/** «/calendario?casa=…&settimana=…»: where «Apri in Casa Milano» goes. */
export function houseCalendarHref(houseId: string, date: string): string {
  const p = new URLSearchParams({ casa: houseId, settimana: mondayOf(date) });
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

const WEEKDAYS = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
const WEEKDAYS_SHORT = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];

const parts = (iso: string) => ({ day: Number(iso.slice(8, 10)), month: Number(iso.slice(5, 7)) - 1, year: Number(iso.slice(0, 4)) });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** «Lunedì 21» */
export const dayTitle = (iso: string) => `${cap(WEEKDAYS[weekdayIndex(iso)]!)} ${parts(iso).day}`;
/** «giovedì» */
export const weekdayOf = (iso: string) => WEEKDAYS[weekdayIndex(iso)]!;
/** «lunedì 21 dicembre» */
export const dayLong = (iso: string) => `${WEEKDAYS[weekdayIndex(iso)]} ${parts(iso).day} ${MONTHS[parts(iso).month]}`;
/** «lun» and «21», for the strip of days and the grid's header. */
export const dayShort = (iso: string) => ({ weekday: WEEKDAYS_SHORT[weekdayIndex(iso)]!, day: String(parts(iso).day) });

/** «21–27 dicembre», «28 dicembre – 3 gennaio», «29 dicembre 2026 – 4 gennaio 2027». */
export function weekLabel(monday: string): string {
  const sunday = addDays(monday, 6);
  const a = parts(monday);
  const b = parts(sunday);
  if (a.year !== b.year) return `${a.day} ${MONTHS[a.month]} ${a.year} – ${b.day} ${MONTHS[b.month]} ${b.year}`;
  if (a.month !== b.month) return `${a.day} ${MONTHS[a.month]} – ${b.day} ${MONTHS[b.month]}`;
  return `${a.day}–${b.day} ${MONTHS[a.month]}`;
}

export const peopleLabel = (n: number) => (n === 1 ? "1 persona" : `${n} persone`);

/**
 * The places shown in a week: lunch and dinner always, the pinned ones, any optional place
 * with something in it this week, and all of them once «Altri posti» is open (§3.2).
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
