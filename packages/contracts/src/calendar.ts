import { z } from "zod";
import { MemberRef } from "./houses.ts";
import { Id, Timestamp } from "./primitives.ts";

/**
 * The calendar (docs/algoritmi/calendario.md, appendice A.5). Step 1 is the personal
 * calendar: recipe and free meals, people, note, move, swap, copy, delete with «Annulla».
 * Step 2 adds the house calendars, their meals in «Mie», who put each meal and the recipes
 * no longer shared. Fields of the later steps (table, comments, cooked, lists, leftovers)
 * arrive with them.
 */

/** The five places of a day, in this order (§3.2). */
export const MEAL_SLOTS = ["breakfast", "lunch", "snack", "dinner", "dessert"] as const;
export const MealSlot = z.enum(MEAL_SLOTS);
export type MealSlot = z.infer<typeof MealSlot>;

/** Lunch and dinner always show; the others show when they hold something or are pinned. */
export const ALWAYS_SHOWN_SLOTS: readonly MealSlot[] = ["lunch", "dinner"];
export const OPTIONAL_SLOTS = ["breakfast", "snack", "dessert"] as const;

export const MealKind = z.enum(["recipe", "free", "leftovers"]);
export type MealKind = z.infer<typeof MealKind>;

/** The numbers of §11; the API and the page read them from here. */
export const CALENDAR_LIMITS = {
  /** Live meals in one place of a day. */
  mealsPerSlot: 3,
  /** Writes are accepted from this many days ago… */
  writeDaysBack: 14,
  /** …to this many days ahead, in Rome. */
  writeDaysAhead: 180,
  /** Days one read may cover (a month view, no more). */
  readDays: 42,
  freeText: 80,
  note: 200,
  servingsMin: 1,
  servingsMax: 50,
  /** An open house calendar asks for changes this often (§10)… */
  housePollSeconds: 15,
  /** …and the personal one, only for someone in a house (it shows the house meals). */
  personalPollSeconds: 60,
  /** «Annulla» on the page lasts this long… */
  undoSeconds: 10,
  /** …and the server accepts the restore for this long, so a slow network doesn't lose it. */
  restoreMinutes: 10,
} as const;

/** A real day (no 2026-02-30), "YYYY-MM-DD". */
export const IsoDate = z.iso.date();

const Servings = z.int().min(CALENDAR_LIMITS.servingsMin).max(CALENDAR_LIMITS.servingsMax);
const FreeText = z.string().trim().min(1, "Scrivi qualcosa").max(CALENDAR_LIMITS.freeText, `Al massimo ${CALENDAR_LIMITS.freeText} caratteri`);
/** An empty note is no note. */
const Note = z
  .string()
  .trim()
  .max(CALENDAR_LIMITS.note, `Al massimo ${CALENDAR_LIMITS.note} caratteri`)
  .nullable()
  .transform((v) => (v ? v : null));

export const CalendarSettings = z.object({
  /** Optional places shown even when empty («Mostra sempre: colazione»). */
  pinnedSlots: z.array(z.enum(OPTIONAL_SLOTS)).max(3),
  /** «Nei giorni feriali, al massimo N minuti» (§4.2): used by «Riempi i giorni vuoti», step 8. */
  weekdayMaxMinutes: z.int().min(5).max(600).nullable(),
});
export type CalendarSettings = z.infer<typeof CalendarSettings>;

export const CalendarSummary = z.object({
  id: Id,
  owner: z.discriminatedUnion("kind", [z.object({ kind: z.literal("me") }), z.object({ kind: z.literal("house"), houseId: Id, houseName: z.string() })]),
  settings: CalendarSettings,
  version: z.int(),
});
export type CalendarSummary = z.infer<typeof CalendarSummary>;

export const CalendarList = z.object({ items: z.array(CalendarSummary) });
export type CalendarList = z.infer<typeof CalendarList>;

/** PATCH /calendars/:id. Step 1 changes the pinned places only. */
export const CalendarPatch = z.object({
  expectedVersion: z.int().nonnegative(),
  pinnedSlots: z
    .array(z.enum(OPTIONAL_SLOTS))
    .max(3)
    .transform((v) => [...new Set(v)]),
});
export type CalendarPatch = z.input<typeof CalendarPatch>;

/** POST /calendars/:id/meals (Idempotency-Key). Leftovers come with step 9. */
export const MealCreate = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("recipe"),
    date: IsoDate,
    slot: MealSlot,
    recipeId: Id,
    /** null: the recipe's own people when its yield is in people, otherwise 2. */
    servings: Servings.nullable().default(null),
    note: Note.default(null),
  }),
  z.object({ kind: z.literal("free"), date: IsoDate, slot: MealSlot, text: FreeText, note: Note.default(null) }),
]);
export type MealCreate = z.input<typeof MealCreate>;

/**
 * PATCH /meals/:id. A new day or place puts the meal at the end of it unless `position`
 * says where; `position` alone reorders inside the place. `recipeId` only on a recipe
 * meal, `text` only on a free one. `followTable` comes with «A tavola» (step 3): until then 422.
 */
export const MealUpdate = z
  .object({
    expectedVersion: z.int().nonnegative(),
    date: IsoDate.optional(),
    slot: MealSlot.optional(),
    position: z.int().min(0).max(CALENDAR_LIMITS.mealsPerSlot - 1).optional(),
    recipeId: Id.optional(),
    servings: Servings.optional(),
    followTable: z.boolean().optional(),
    text: FreeText.optional(),
    note: Note.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), "Niente da cambiare");
export type MealUpdate = z.input<typeof MealUpdate>;

export const MealRef = z.object({ id: Id, expectedVersion: z.int().nonnegative() });

/** POST /meals/swap: two meals of the same calendar trade places, both or neither. */
export const MealSwap = z.object({ first: MealRef, second: MealRef }).refine((v) => v.first.id !== v.second.id, "Scegli due pasti diversi");
export type MealSwap = z.infer<typeof MealSwap>;

/** POST /meals/:id/copy (Idempotency-Key): the same meal in another day and place, at its end. */
export const MealCopy = z.object({ date: IsoDate, slot: MealSlot });
export type MealCopy = z.infer<typeof MealCopy>;

export const Meal = z.object({
  id: Id,
  calendarId: Id,
  date: IsoDate,
  slot: MealSlot,
  position: z.int(),
  kind: MealKind,
  /** The recipe's current title while it is available, otherwise the saved one; the free text. */
  title: z.string(),
  /**
   * null for a free meal. `available: false`: deleted (`id` null, «non più disponibile») or no
   * longer readable where the meal is: in a house calendar a private recipe whose share went
   * («non più condivisa», §3.3), in the personal one a recipe that stopped being public.
   */
  recipe: z
    .object({
      id: Id.nullable(),
      available: z.boolean(),
      unavailable: z.enum(["gone", "not_shared"]).nullable(),
      slug: z.string().nullable(),
      yieldInServings: z.boolean(),
    })
    .nullable(),
  /** Never null for a recipe: there is always a default (§3.3). null for a free meal. */
  servings: z.int().nullable(),
  followTable: z.boolean(),
  note: z.string().nullable(),
  /** Who put it, in a house calendar (condivisione.md §6.1); null in the personal one. */
  createdBy: MemberRef.nullable(),
  /** House meals shown in «Mie» are read-only there: they change in the house calendar (§3.1). */
  readOnly: z.boolean(),
  /** The house of a house meal, in its calendar and in «Mie»; null for a personal meal. */
  houseId: Id.nullable(),
  houseName: z.string().nullable(),
  version: z.int(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Meal = z.infer<typeof Meal>;

/**
 * Every day of the range, with its meals by place and position. In the personal calendar the
 * meals of the houses one is at the table of come after one's own in each place, read-only.
 */
export const CalendarDays = z.object({
  calendar: CalendarSummary,
  from: IsoDate,
  to: IsoDate,
  /** Today in Rome, and the window in which meals can be written (§11). */
  today: IsoDate,
  writableFrom: IsoDate,
  writableTo: IsoDate,
  days: z.array(
    z.object({
      date: IsoDate,
      meals: z.array(Meal),
      /**
       * House calendars: how many members are at the table that day (in by then, not yet gone),
       * where the people of a new meal start (§3.3). `null` in the personal calendar.
       */
      tableSize: z.int().nonnegative().nullable(),
    }),
  ),
});
export type CalendarDays = z.infer<typeof CalendarDays>;

export const CalendarDaysQuery = z.object({ from: IsoDate, to: IsoDate });

/** POST /meals/swap answers both meals as they are now. */
export const MealSwapResult = z.object({ first: Meal, second: Meal });
export type MealSwapResult = z.infer<typeof MealSwapResult>;
