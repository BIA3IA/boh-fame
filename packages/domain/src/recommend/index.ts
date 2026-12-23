/**
 * The recommendation engine, in one place (docs/algoritmi/consigli.md, issue #39). Today it holds
 * the code that Sorprendimi, the home's picks of the day and the personal wheel's fill already
 * shared, moved here without changing what it proposes (§11 step 2; the snapshots in
 * golden.test.ts pin it). The names are the ones the API used before; the old modules
 * (search/surprise.ts, search/taste.ts, search/recommend.ts, dietary/gate.ts, wheel-fill.ts)
 * re-export them. Step 4 changes one behaviour per PR, each with its snapshots and its entry in
 * docs/decisions.md: first, what was just cooked is queued instead of weighted ×0.15 or left out;
 * then, only ready recipes are proposed, on every surface; then, the meal and the time of day;
 * then, with an account, at least one proposal in three is a recipe never cooked; last, the
 * rooms' suggestions go through the engine, with the group's taste.
 *
 * - gate.ts: the hard filters (only ready recipes; allergies and foods not eaten) and the queue
 *   (what was just cooked comes out only when the rest can't fill the page).
 * - taste.ts: a person's taste profile and its weights.
 * - factors.ts: the time of year (feasts, season) and of the day (the meal, §5.4).
 * - expiry.ts: the food of the pantry to use soon (§5.5).
 * - group.ts: «non dispiace a nessuno», the veto, the queue and «mai provata» of a group (§6, §7).
 * - explain.ts: the sentence that says why.
 * - draw.ts: the seeded weighted draw, variety by category, the untried quota, endless rounds.
 * - surprise.ts, today.ts, wheel-fill.ts, room.ts: what each page asks of the engine.
 */
export { gate, isReady, readyOnly, splitByDietary, splitQueued, type DietarySplit, type Gate, type Readiness } from "./gate.ts";
export { justCooked, neverCooked, SURPRISE_RECENT_DAYS, SURPRISE_WEIGHTS, surpriseWeight, tasteProfile, type CookedEntry, type TasteProfile } from "./taste.ts";
export {
  easterSunday,
  isWorkday,
  LUNCH_UNTIL_HOUR,
  mainMealAllDay,
  MEAL_TIME_WEIGHTS,
  MEAL_WEIGHTS,
  mealFactor,
  nextMainMeal,
  occasionsOn,
  recipeSeason,
  seasonOf,
  tableFactor,
  TODAY_WEIGHTS,
  type ActiveOccasion,
  type Meal,
  type MealCandidate,
  type MealContext,
  type SeasonVerdict,
} from "./factors.ts";
export { bestExpiry, EXPIRY_WEIGHTS, expiryFactor, expiryIndex, expiryPhrase, type ExpiryHit, type ExpiryIndex, type UsesIngredients } from "./expiry.ts";
export { surpriseReason, tasteReason, tasteStrength } from "./explain.ts";
export { nextRanked, seededDraw, takeEndless, UNTRIED_SHARE, untriedQuota, type ProposalHistory, type RoundResult, type SurpriseCandidate, type UntriedQuota } from "./draw.ts";
export { pickSurprise, surpriseWeightAt } from "./surprise.ts";
export { picksForToday, scoreForToday, TODAY_FIRST_POWER, type RecommendCandidate, type Scored } from "./today.ts";
export { planWheelFill, type WheelFillCandidate, type WheelFillPick } from "./wheel-fill.ts";
export { combinePersonal, GROUP_MEAN_SHARE, groupWeight, hasTasteData, justCookedByAnyone, neverCookedByAnyone, vetoed } from "./group.ts";
export { planRoomSuggestions, ROOM_SUGGESTIONS, type RoomCandidate, type RoomPick, type RoomPlan } from "./room.ts";
export {
  CALENDAR_SUGGESTIONS_COUNT,
  CALENDAR_WEIGHTS,
  calendarSlotSeed,
  expirySignalOn,
  isFishDish,
  matchesFoods,
  passesWeekdayMaxMinutes,
  planCalendarSuggestions,
  ruleFor,
  slotToMeal,
  type CalendarCandidate,
  type CalendarPick,
  type CalendarSuggestionOptions,
  type CalendarSuggestionsPlan,
  type PantryExpiry,
  type PlaceRule,
} from "./calendar.ts";
export { calendarFillSeed, planCalendarFill, type CalendarFillOptions, type CalendarFillPick, type FilledMeal, type FillPlace } from "./calendar-fill.ts";
