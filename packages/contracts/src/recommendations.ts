import { z } from "zod";
import { Id } from "./primitives.ts";
import { RecipeSummary } from "./recipes.ts";

/** Why a pick of the day is on the home: one short reason (docs/decisions.md «La ricetta di oggi»). */
export const RecommendationReason = z.object({
  /**
   * `occasion`: a feast near or the picnic months; `season`: produce in season; `taste`: an account's own history;
   * `expiry`: food of the pantry to use soon, only for who asks with a `pantryId`.
   */
  kind: z.enum(["occasion", "season", "taste", "expiry"]),
  text: z.string(),
});
export type RecommendationReason = z.infer<typeof RecommendationReason>;

export const TodayRecommendationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(12).default(9),
  /** The pantry whose food close to its date pushes the picks (docs/algoritmi/frigo.md §8.1); needs an account. */
  pantryId: Id.optional(),
});
export type TodayRecommendationsQuery = z.infer<typeof TodayRecommendationsQuery>;

export const TodayPick = z.object({
  recipe: RecipeSummary,
  /** Null when nothing in particular pushed it: it came out of the day's draw. */
  reason: RecommendationReason.nullable(),
});
export type TodayPick = z.infer<typeof TodayPick>;

/** GET /recommendations/today: the recipe of the day first, then the other ideas. */
export const TodayRecommendations = z.object({
  /** The day in Europe/Rome (YYYY-MM-DD) the picks are for. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** True when the account's own history and favourites took part. */
  personal: z.boolean(),
  picks: z.array(TodayPick),
});
export type TodayRecommendations = z.infer<typeof TodayRecommendations>;
