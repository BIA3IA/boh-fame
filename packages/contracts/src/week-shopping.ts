import { z } from "zod";
import { CALENDAR_LIMITS, IsoDate, ListedIn, MEAL_SLOTS, MealSlot } from "./calendar.ts";
import { Id, Limits } from "./primitives.ts";

/**
 * «Fai la spesa»: from the meals of a calendar to a shopping list, and what changed in the
 * calendar since (docs/algoritmi/calendario.md §8, docs/algoritmi/spesa.md §3 and §8).
 */

/** Days one «Fai la spesa» may cover (§8.1)… */
export const WEEK_SHOPPING_DAYS = 14;
/** …days one list may remember, adding more to an open list (A.1)… */
export const LIST_PLAN_DAYS = 28;
/** …and so the most meals a list can hold. */
export const LIST_PLAN_MEALS = LIST_PLAN_DAYS * MEAL_SLOTS.length * CALENDAR_LIMITS.mealsPerSlot;
/** Recipes added to a list by hand, not from a calendar. */
export const LIST_HAND_RECIPES = 10;

export const ShoppingMealRef = z.object({ id: Id, date: IsoDate, slot: MealSlot, title: z.string() });
export type ShoppingMealRef = z.infer<typeof ShoppingMealRef>;

/**
 * An entry of «Non nella spesa»: `free` a free text, `gone` a recipe that no longer exists,
 * `not_shared` one no longer shared with the house, `other` anything without a recipe to buy
 * for (leftovers, a meal still to decide, a kind this version does not know).
 */
export const FreeEntry = ShoppingMealRef.extend({ reason: z.enum(["free", "gone", "not_shared", "other"]).catch("other") });
export type FreeEntry = z.infer<typeof FreeEntry>;

/** GET /calendars/:id/shopping-list/preview: the summary before creating. */
export const CalendarShoppingQuery = z.object({ from: IsoDate, to: IsoDate, listId: Id.optional() });

export const CalendarShoppingPreview = z.object({
  /** Recipe meals of the days that go in, without those already in another open list. */
  mealCount: z.int().nonnegative(),
  /** Those same meals, for «Nella lista» of the guided list. Missing from an older server. */
  meals: z.array(ShoppingMealRef).optional(),
  freeEntries: z.array(FreeEntry),
  /**
   * Out by default: they are in another open list of the same owner. `unsure`: they may be, that
   * list has their recipe and no longer knows for which meal.
   */
  alreadyListed: z.array(z.object({ meal: ShoppingMealRef, lists: z.array(ListedIn), unsure: z.boolean().optional() })),
  /** Meals the chosen list already has: nothing to do. */
  inThisList: z.int().nonnegative(),
  /** Open lists the meals can be added to: same owner, from this calendar or from none. */
  lists: z.array(
    z.object({
      id: Id,
      name: z.string(),
      version: z.int().nonnegative(),
      /**
       * What the list takes by itself when it is opened (docs/decisions.md, «Le liste si ricalcolano da
       * sole»): the meals of its `days`, and among `meals` those of `mealIds`. Missing when it takes
       * none, and from an older server.
       */
      auto: z.object({ days: z.array(IsoDate), mealIds: z.array(Id) }).optional(),
    }),
  ),
});
export type CalendarShoppingPreview = z.infer<typeof CalendarShoppingPreview>;

/**
 * POST /calendars/:id/shopping-list (Idempotency-Key). With `listId` the meals are added to that
 * list, computed with its own pantry and store; without, to a new one, computed with those given.
 */
export const CalendarShoppingCreate = z.object({
  from: IsoDate,
  to: IsoDate,
  listId: Id.optional(),
  expectedVersion: z.int().nonnegative().optional(),
  /** New list only; «Spesa di sabato» when missing. */
  name: z.string().trim().min(1).max(Limits.title).optional(),
  /** Meals already in another open list to put in all the same. */
  includeListedMealIds: z.array(Id).max(LIST_PLAN_MEALS).default([]),
  /** Meals that would go in, left out on purpose: the list never takes them by itself later. */
  excludeMealIds: z.array(Id).max(LIST_PLAN_MEALS).default([]),
  pantryId: Id.nullable().default(null),
  salesContextId: Id.nullable().default(null),
  loyaltyEligibility: z.boolean().default(false),
  /** «Da ricomprare» of the pantry, new list only (frigo.md §8.2); the page asks, so false unless said. */
  restock: z.boolean().default(false),
});
export type CalendarShoppingCreate = z.input<typeof CalendarShoppingCreate>;

/** What changed in the calendar since the list was computed (§8.3). `date` is null for a meal deleted for good. */
const ChangedMeal = z.object({ id: Id.nullable(), date: IsoDate.nullable(), slot: MealSlot.nullable(), title: z.string() });
export const ShoppingCalendarChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("added"), meal: ChangedMeal }),
  z.object({ kind: z.literal("removed"), meal: ChangedMeal }),
  z.object({ kind: z.literal("servings"), meal: ChangedMeal, before: z.int(), after: z.int() }),
  /** `meal.title` is the new recipe, `before` the one in the list. */
  z.object({ kind: z.literal("recipe"), meal: ChangedMeal, before: z.string() }),
  /**
   * The list has this recipe but no longer knows for which meal (a version of before the calendar
   * wrote it): the page asks, and nothing is added meanwhile.
   */
  z.object({ kind: z.literal("unclear"), meal: ChangedMeal }),
  /** The same, but no meal has this recipe any more: it stays, as if added by hand. Told once. */
  z.object({ kind: z.literal("alone"), meal: ChangedMeal }),
]);
export type ShoppingCalendarChange = z.infer<typeof ShoppingCalendarChange>;

/** The link of a list with its calendar; the changes only while the list is open. */
export const ListCalendar = z.object({
  id: Id,
  days: z.array(IsoDate),
  changes: z.array(ShoppingCalendarChange),
  /**
   * Meals between today and the list that its pantry is for too (spesa.md §4.4): those its rows keep
   * food for, and those told not to (`released`). Missing from an older server and in a closed list.
   */
  reserved: z.array(ShoppingMealRef.extend({ released: z.boolean() })).optional(),
});
export type ListCalendar = z.infer<typeof ListCalendar>;

/**
 * POST /shopping-lists/:id/recalculate-from-calendar. `listedMealIds`: the answer about the
 * `unclear` meals, those the list already has; the others are added. Required when there are any.
 */
export const RecalculateFromCalendar = z.object({ listedMealIds: z.array(Id).max(LIST_PLAN_MEALS).optional() });
export type RecalculateFromCalendar = z.input<typeof RecalculateFromCalendar>;

/** The meal a recipe of the list comes from. */
export const SelectionMeal = z.object({
  id: Id,
  date: IsoDate,
  slot: MealSlot,
  /** «Ho cucinato» on it: it needs no more shopping (§8.1). Missing from an older server. */
  cooked: z.boolean().optional(),
  /**
   * «2 + 2 per martedì» (§5): its own people and, by place, those of the leftovers it is bought for too, when
   * together they are the people of the list. Missing without leftovers and from an older server.
   */
  split: z.object({ own: z.int().positive(), leftovers: z.array(z.object({ date: IsoDate, slot: MealSlot, servings: z.int().positive() })) }).optional(),
});
export type SelectionMeal = z.infer<typeof SelectionMeal>;

/** Lines written by hand in one guided list (spesa.md §3.6). */
export const GUIDED_FREE_ITEMS = 40;

/**
 * POST /shopping-lists/guided, «Fai una lista» (docs/algoritmi/spesa.md §3.6): one new list from
 * the meals of some days of the owner's calendar, the chosen «Da ricomprare» of its pantry and
 * lines written by hand. At least one of the three.
 */
export const GuidedListCreate = z
  .object({
    /** The house the list is for; null for one's own. */
    houseId: Id.nullable().default(null),
    /** The owner's calendar and its days; null to leave the calendar out. */
    calendar: z.object({ calendarId: Id, from: IsoDate, to: IsoDate }).nullable().default(null),
    /** Ingredients of «Da ricomprare» to put in; those no longer to buy are left out quietly. */
    restockIngredientIds: z
      .array(Id)
      .max(200)
      .default([])
      .transform((v) => [...new Set(v)]),
    freeItems: z.array(z.string().trim().min(1).max(Limits.title)).max(GUIDED_FREE_ITEMS).default([]),
    pantryId: Id.nullable().default(null),
    salesContextId: Id.nullable().default(null),
    loyaltyEligibility: z.boolean().default(false),
    name: z.string().trim().min(1).max(Limits.title).optional(),
  })
  .refine((b) => b.calendar !== null || b.restockIngredientIds.length > 0 || b.freeItems.length > 0, {
    message: "Scegli almeno una cosa da mettere in lista.",
    path: ["freeItems"],
  });
export type GuidedListCreate = z.input<typeof GuidedListCreate>;
