import { z } from "zod";
import { Allergen } from "./dietary.ts";
import { Department } from "./lists.ts";
import { DuplicateReason, MergeFingerprint, MergeRefusal } from "./operator-catalog.ts";
import { Id, Timestamp } from "./primitives.ts";
import { IngredientRef } from "./recipes.ts";

/**
 * One's own private foods, and merging the ones that are twice (docs/algoritmi/alimenti.md §3.6;
 * docs/decisions.md, «I propri alimenti doppi»). Everything here is about the person who asks: a food
 * that is not theirs answers 404 like one that does not exist.
 */

const count = z.int().nonnegative();

/** Where a food is used, as far as the person sees: only how many. Foods merged into it count as it. */
export const FoodUsage = z.object({
  /** Their own recipes, as they are now. */
  recipes: count,
  /** Lots in the pantries they see. */
  lots: count,
  /** The same pantries, where it is «da tenere sempre». */
  staples: count,
  /** Shopping lists in use, of theirs and of their houses. */
  lists: count,
  /** Of those lists, the ones of a house: who lives there reads the name too. */
  houseLists: count,
  /** Open rooms where they said they bring it. */
  rooms: count,
  /** Some of the lots or staples are in a pantry of a house. */
  inHousePantry: z.boolean(),
});
export type FoodUsage = z.infer<typeof FoodUsage>;

export const OwnFood = IngredientRef.extend({
  department: Department.nullable(),
  usage: FoodUsage,
  /** Among the foods they don't eat. */
  avoided: z.boolean(),
});
export type OwnFood = z.infer<typeof OwnFood>;

/** Two of one's own that look like one food: `targetId` is the one proposed to stay (the older). */
export const OwnDuplicatePair = z.object({ sourceId: Id, targetId: Id, reason: DuplicateReason });
export type OwnDuplicatePair = z.infer<typeof OwnDuplicatePair>;

/** GET /ingredients/own: all of them (there is a limit on how many one can have), by name. */
export const OwnFoods = z.object({
  foods: z.array(OwnFood),
  /** The likeliest first. `total` can be more than the items. */
  pairs: z.object({ total: count, items: z.array(OwnDuplicatePair) }),
  /** «Non sono doppioni», latest first. */
  distinct: z.array(z.object({ a: IngredientRef, b: IngredientRef })),
});
export type OwnFoods = z.infer<typeof OwnFoods>;

/**
 * An id as it arrives: a malformed one is nobody's, and answers 404 like a food of someone else,
 * instead of the 422 of a badly written field.
 */
const AnyId = z.string().max(200);

/** PUT /ingredients/own/duplicates: «Non sono doppioni», or undo it. The desired state: twice changes nothing. */
export const OwnDuplicateDecision = z.object({ aId: AnyId, bId: AnyId, decision: z.enum(["distinct", "restore"]) });
export type OwnDuplicateDecision = z.infer<typeof OwnDuplicateDecision>;
export const OwnDuplicateDecisionResponse = z.object({ a: IngredientRef, b: IngredientRef, distinct: z.boolean() });
export type OwnDuplicateDecisionResponse = z.infer<typeof OwnDuplicateDecisionResponse>;

/** GET /ingredients/own/merges/preview: `sourceId` goes, `targetId` stays. */
export const OwnMergePreviewQuery = z.object({ sourceId: AnyId, targetId: AnyId });
/** POST /ingredients/own/merges, with the fingerprint of the preview: another outcome by now is a 409. */
export const OwnMergeRequest = OwnMergePreviewQuery.extend({ fingerprint: MergeFingerprint });
export type OwnMergeRequest = z.infer<typeof OwnMergeRequest>;
/** POST /ingredients/own/merges/:id/undo */
export const OwnUnmergeRequest = z.object({ fingerprint: MergeFingerprint });
export type OwnUnmergeRequest = z.infer<typeof OwnUnmergeRequest>;

export const OwnMergeOutcome = z.object({
  source: IngredientRef,
  target: IngredientRef,
  /** Where the one that goes was used: from now on it reads as the other. */
  usage: FoodUsage,
  /** Which of the two they don't eat, before the merge. After it, avoiding one means avoiding both. */
  avoided: z.enum(["none", "source", "target", "both"]),
  /** Pantries where both were «da tenere sempre»: the threshold of the one that stays holds. */
  sameStaples: count,
  /** Allergens the one that stays takes from the other, certain or possible. */
  addedAllergens: z.array(Allergen),
  /** Nobody said how one of the two is measured, so whether they add up is not known. */
  dimensionUnknown: z.boolean(),
});
export type OwnMergeOutcome = z.infer<typeof OwnMergeOutcome>;

/** The merge itself, computed and then thrown away. */
export const OwnMergePreview = z.discriminatedUnion("allowed", [
  z.object({ allowed: z.literal(true), outcome: OwnMergeOutcome, fingerprint: MergeFingerprint }),
  z.object({ allowed: z.literal(false), reason: MergeRefusal, message: z.string() }),
]);
export type OwnMergePreview = z.infer<typeof OwnMergePreview>;

/** 201, or 200 when the two were already merged this way. */
export const OwnMergeResponse = z.object({ mergeId: Id, outcome: OwnMergeOutcome });
export type OwnMergeResponse = z.infer<typeof OwnMergeResponse>;

export const OwnMergeItem = z.object({
  id: Id,
  source: IngredientRef,
  target: IngredientRef,
  mergedAt: Timestamp,
  /**
   * Why it can't be undone now. `merged_again`: `target` went into another of theirs, whose merge is to
   * undo first. `now_public`: `target` is in everyone's catalogue by now, so it is no longer theirs.
   */
  blocked: z.enum(["merged_again", "now_public"]).nullable(),
});
export type OwnMergeItem = z.infer<typeof OwnMergeItem>;

/** GET /ingredients/own/merges: the ones they made and are in force, latest first. */
export const OwnMerges = z.object({ items: z.array(OwnMergeItem) });
export type OwnMerges = z.infer<typeof OwnMerges>;

export const OwnUnmergeOutcome = z.object({
  source: IngredientRef,
  target: IngredientRef,
  /** Where the food that comes back is used, afterwards. */
  usage: FoodUsage,
  /** Rows of a pantry they see that stay on the other food: bought more of meanwhile, or moved by hand. */
  staysOnTarget: count,
  /** Recipe lines written meanwhile that could be of either food: they name none until somebody chooses. */
  unclearLines: count,
  /** Afterwards, among the foods they don't eat. */
  avoided: z.boolean(),
});
export type OwnUnmergeOutcome = z.infer<typeof OwnUnmergeOutcome>;

/** POST /ingredients/own/merges/:id/undo; twice gives the same answer. */
export const OwnUnmergeResponse = z.object({ mergeId: Id, outcome: OwnUnmergeOutcome });
export type OwnUnmergeResponse = z.infer<typeof OwnUnmergeResponse>;
/** GET /ingredients/own/merges/:id/undo: the undo itself, computed and then thrown away. */
export const OwnUnmergePreview = OwnUnmergeResponse.extend({ fingerprint: MergeFingerprint });
export type OwnUnmergePreview = z.infer<typeof OwnUnmergePreview>;
