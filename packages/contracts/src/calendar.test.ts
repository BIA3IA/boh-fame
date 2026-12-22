import { describe, expect, it } from "vitest";
import {
  AlternativeCreate,
  CALENDAR_LIMITS,
  CalendarPatch,
  CalendarSuggestionsRequest,
  DecisionCreate,
  DecisionUndoQuery,
  HouseRecipeShare,
  IsoDate,
  Meal,
  MealComment,
  MealCopy,
  MealCreate,
  MealGuestCreate,
  MealSwap,
  MealTablePut,
  MealUpdate,
  OptionCreate,
  OptionVotePut,
} from "./index.ts";

const ID = "00000000-0000-4000-8000-000000000001";

describe("calendar contracts (calendario.md A.5)", () => {
  it("accepts only real days", () => {
    expect(IsoDate.safeParse("2026-12-21").success).toBe(true);
    expect(IsoDate.safeParse("2028-02-29").success).toBe(true);
    for (const bad of ["2026-02-30", "2027-02-29", "21/12/2026", "2026-12-21T00:00:00Z", ""]) expect(IsoDate.safeParse(bad).success).toBe(false);
  });

  it("creates a recipe meal with people or the default, and a free one with a short text", () => {
    expect(MealCreate.parse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID })).toEqual({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: null, note: null });
    expect(MealCreate.safeParse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: 0 }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: 51 }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: 2.5 }).success).toBe(false);
    expect(MealCreate.parse({ kind: "free", date: "2026-12-26", slot: "dinner", text: "  pizza fuori  ", note: "  " })).toMatchObject({ text: "pizza fuori", note: null });
    expect(MealCreate.safeParse({ kind: "free", date: "2026-12-26", slot: "dinner", text: "x".repeat(CALENDAR_LIMITS.freeText + 1) }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "free", date: "2026-12-26", slot: "dinner", text: "ok", note: "n".repeat(CALENDAR_LIMITS.note + 1) }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "free", date: "2026-12-26", slot: "brunch", text: "ok" }).success).toBe(false);
  });

  it("puts leftovers with their meal and their people, and links them again or frees them (step 9)", () => {
    const left = { kind: "leftovers", date: "2026-12-26", slot: "lunch", leftoversOfMealId: ID, servings: 2 };
    expect(MealCreate.parse(left)).toEqual({ ...left, note: null });
    // Nobody guesses how many eat them, nor which meal they come from.
    for (const bad of [{ servings: null }, { servings: 0 }, { servings: undefined }, { leftoversOfMealId: undefined }, { leftoversOfMealId: "lunedì" }]) expect(MealCreate.safeParse({ ...left, ...bad }).success).toBe(false);
    expect(MealUpdate.safeParse({ expectedVersion: 1, leftoversOfMealId: ID }).success).toBe(true);
    expect(MealUpdate.safeParse({ expectedVersion: 1, kind: "free" }).success).toBe(true);
    expect(MealUpdate.safeParse({ expectedVersion: 1, kind: "free", text: "pasta di ieri" }).success).toBe(true);
    for (const bad of [{ kind: "recipe" }, { kind: "free", servings: 2 }, { kind: "free", leftoversOfMealId: ID }]) expect(MealUpdate.safeParse({ expectedVersion: 1, ...bad }).success).toBe(false);
  });

  it("changes something, with a version, a position in 0–2", () => {
    expect(MealUpdate.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(MealUpdate.safeParse({ expectedVersion: 0, position: 3 }).success).toBe(false);
    expect(MealUpdate.parse({ expectedVersion: 2, note: "" })).toEqual({ expectedVersion: 2, note: null });
    expect(MealUpdate.parse({ expectedVersion: 2, date: "2026-12-24", slot: "lunch" })).toEqual({ expectedVersion: 2, date: "2026-12-24", slot: "lunch" });
  });

  it("swaps two different meals and copies into a day and place", () => {
    expect(MealSwap.safeParse({ first: { id: ID, expectedVersion: 0 }, second: { id: ID, expectedVersion: 0 } }).success).toBe(false);
    expect(MealCopy.safeParse({ date: "2026-12-24", slot: "dessert" }).success).toBe(true);
  });

  it("pins only the optional places, once each, and accepts weekdayMaxMinutes", () => {
    expect(CalendarPatch.parse({ expectedVersion: 0, pinnedSlots: ["dessert", "breakfast", "dessert"] }).pinnedSlots).toEqual(["dessert", "breakfast"]);
    expect(CalendarPatch.safeParse({ expectedVersion: 0, pinnedSlots: ["dinner"] }).success).toBe(false);
    expect(CalendarPatch.parse({ expectedVersion: 0, weekdayMaxMinutes: 30 }).weekdayMaxMinutes).toBe(30);
    expect(CalendarPatch.parse({ expectedVersion: 0, weekdayMaxMinutes: null }).weekdayMaxMinutes).toBeNull();
    expect(CalendarPatch.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(CalendarPatch.safeParse({ expectedVersion: 0, weekdayMaxMinutes: 4 }).success).toBe(false);
  });

  it("validates calendar suggestion requests (step 5)", () => {
    expect(CalendarSuggestionsRequest.parse({ date: "2026-12-21", slot: "dinner" })).toEqual({ date: "2026-12-21", slot: "dinner", draw: 0 });
    expect(CalendarSuggestionsRequest.parse({ date: "2026-12-21", slot: "dessert", draw: 2, mealId: ID })).toEqual({ date: "2026-12-21", slot: "dessert", draw: 2, mealId: ID });
    expect(CalendarSuggestionsRequest.safeParse({ date: "2026-02-30", slot: "lunch" }).success).toBe(false);
    expect(CalendarSuggestionsRequest.safeParse({ date: "2026-12-21", slot: "dinner", draw: -1 }).success).toBe(false);
    expect(CalendarSuggestionsRequest.safeParse({ date: "2026-12-21", slot: "dinner", draw: 51 }).success).toBe(false);
    expect(CalendarSuggestionsRequest.safeParse({ date: "2026-12-21", slot: "dinner", mealId: "non-un-id" }).success).toBe(false);
  });

  it("says who put a house meal and why its recipe is not there any more (step 2)", () => {
    const meal = {
      id: ID,
      calendarId: ID,
      date: "2026-12-27",
      slot: "dessert",
      position: 0,
      kind: "recipe",
      title: "Panettone farcito",
      recipe: { id: ID, available: false, unavailable: "not_shared", slug: null, yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] },
      servings: 2,
      followTable: false,
      note: null,
      createdBy: { name: "Giulia", inHouse: false },
      table: null,
      warning: null,
      vote: null,
      decided: null,
      discardedCount: 0,
      readOnly: true,
      houseId: ID,
      houseName: "Casa Milano",
      comments: { count: 2, unread: 1, unreadWritten: 1, open: true },
      version: 0,
      createdAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:00:00.000Z",
    };
    expect(Meal.parse(meal)).toEqual(meal);
    expect(Meal.safeParse({ ...meal, recipe: { ...meal.recipe, unavailable: "private" } }).success).toBe(false);
    // An account gone leaves no name.
    expect(Meal.safeParse({ ...meal, createdBy: { name: null, inHouse: false } }).success).toBe(true);
    expect(HouseRecipeShare.safeParse({ recipeId: ID, slug: "panettone", title: "Panettone", sharedBy: { name: "Giulia", inHouse: true }, mine: true, createdAt: "2026-12-20T10:00:00.000Z" }).success).toBe(true);
  });

  it("takes «A tavola» and guests from the list of #24, never free text about health (step 3)", () => {
    expect(MealTablePut.safeParse({ present: false }).success).toBe(true);
    expect(MealTablePut.safeParse({ present: "no" }).success).toBe(false);
    expect(MealGuestCreate.parse({})).toEqual({ name: null, allergens: [], avoidedIngredientIds: [] });
    expect(MealGuestCreate.parse({ name: "  Luca ", allergens: ["glutine"] })).toMatchObject({ name: "Luca", allergens: ["glutine"] });
    expect(MealGuestCreate.parse({ name: "   " }).name).toBeNull();
    expect(MealGuestCreate.safeParse({ allergens: ["celiaco"] }).success).toBe(false);
    expect(MealGuestCreate.safeParse({ name: "x".repeat(41) }).success).toBe(false);
    expect(MealGuestCreate.safeParse({ needs: "è celiaco" }).success).toBe(true); // unknown keys are dropped
    expect(MealGuestCreate.parse({ needs: "è celiaco" })).not.toHaveProperty("needs");
    // «Segui chi è a tavola» and a number by hand are two different things.
    expect(MealUpdate.safeParse({ expectedVersion: 0, servings: 3, followTable: true }).success).toBe(false);
    expect(MealUpdate.safeParse({ expectedVersion: 0, servings: 3, followTable: false }).success).toBe(true);
  });

  it("takes the three deadlines and «Mi va» as a value (step 4b)", () => {
    const option = { kind: "free", text: "Pizza" };
    for (const closeRule of ["evening_before", "morning_of", "manual"]) {
      expect(MealUpdate.safeParse({ expectedVersion: 0, closeRule }).success).toBe(true);
      expect(AlternativeCreate.safeParse({ expectedVersion: 0, option, closeRule }).success).toBe(true);
    }
    expect(MealUpdate.safeParse({ expectedVersion: 0, closeRule: "at_noon" }).success).toBe(false);
    expect(OptionVotePut.parse({ approve: false })).toEqual({ approve: false });
    // Never a toggle: what is wanted has to be said.
    expect(OptionVotePut.safeParse({}).success).toBe(false);
  });

  it("reads undecided meals and the lines about them (steps 4a and 4b)", () => {
    const undecided = {
      id: ID,
      calendarId: ID,
      date: "2026-12-26",
      slot: "dinner",
      position: 0,
      kind: "undecided",
      title: "Da decidere",
      recipe: null,
      servings: 2,
      followTable: true,
      note: null,
      createdBy: { name: "Bianca", inHouse: true },
      table: null,
      warning: null,
      vote: { round: 1, closeRule: "evening_before", closesAt: "2026-12-25T19:00:00.000Z", closing: false, open: true, options: [], awaitingMyVote: false },
      decided: null,
      discardedCount: 0,
      readOnly: false,
      houseId: ID,
      houseName: "Casa Milano",
      comments: { count: 0, unread: 0, unreadWritten: 0, open: true },
      version: 0,
      createdAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:00:00.000Z",
    };
    expect(Meal.parse(undecided)).toEqual(undecided);
    for (const kind of ["vote_opened", "meal_undecided", "option_added", "decided", "vote_unresolved", "decision_undone", "system"] as const) {
      expect(
        MealComment.safeParse({
          id: ID,
          mealId: ID,
          kind,
          author: { name: "Bianca", me: false, inHouse: true },
          body: null,
          moved: null,
          previousTitle: null,
          vote: null,
          removed: null,
          edited: false,
          createdAt: "2026-12-20T10:00:00.000Z",
          unread: false,
          canEdit: false,
          canDelete: false,
          canRemove: false,
          version: 0,
        }).success,
      ).toBe(true);
    }
  });

  it("puts a meal to be decided with its first options, and copies only some (steps 4a and 4b)", () => {
    const base = { kind: "undecided", date: "2026-12-26", slot: "dinner" };
    expect(MealCreate.parse(base)).toEqual({ ...base, servings: null, note: null, options: [] });
    expect(MealCreate.safeParse({ ...base, options: [{ kind: "recipe", recipeId: ID }, { kind: "free", text: " pizza " }] }).success).toBe(true);
    expect(MealCreate.safeParse({ ...base, options: Array.from({ length: 7 }, (_, i) => ({ kind: "free", text: `${i}` })) }).success).toBe(false);
    // «Riproponi» needs a meal that has a history.
    expect(MealCreate.safeParse({ ...base, options: [{ kind: "again", optionId: ID }] }).success).toBe(false);
    expect(MealCopy.safeParse({ date: "2026-12-27", slot: "dinner", optionIds: [ID, ID] }).success).toBe(false);
    expect(MealCopy.safeParse({ date: "2026-12-27", slot: "dinner", optionIds: [] }).success).toBe(true);
  });

  it("names what to propose, to choose and to take back", () => {
    expect(OptionCreate.safeParse({ option: { kind: "again", optionId: ID } }).success).toBe(true);
    expect(OptionCreate.safeParse({ option: { kind: "free", text: "   " } }).success).toBe(false);
    expect(AlternativeCreate.safeParse({ option: { kind: "free", text: "sushi" } }).success).toBe(false);
    expect(DecisionCreate.safeParse({ optionId: ID, expectedRound: 0 }).success).toBe(false);
    expect(DecisionUndoQuery.parse({ round: "2", decidedVersion: "7" })).toEqual({ round: 2, decidedVersion: 7 });
    for (const bad of [{}, { round: "2" }, { round: "", decidedVersion: "7" }, { round: "due", decidedVersion: "7" }]) expect(DecisionUndoQuery.safeParse(bad).success).toBe(false);
  });
});
