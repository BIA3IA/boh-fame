import { z } from "zod";
import { PantryDetail } from "./pantry.ts";
import { QuoteRecipeInput } from "./pricing.ts";
import { Id, Limits, Quantity, Timestamp } from "./primitives.ts";
import { RecipeSummary } from "./recipes.ts";

/** Private, simple feedback (spec §16.2). */
export const CookFeedback = z.enum(["again", "meh", "never"]);
export type CookFeedback = z.infer<typeof CookFeedback>;

export const FEEDBACK_LABELS: Record<CookFeedback, string> = {
  again: "Rifarei",
  meh: "Così così",
  never: "Non rifarei",
};

/** A timer is an end instant, not a counter that assumes the tab stays awake (spec §16.1). */
export const CookingTimer = z.object({
  id: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(80),
  stepId: Id.nullable(),
  durationSeconds: z.int().positive().max(86_400),
  endsAt: Timestamp.nullable(),
  /** Seconds left when paused; null while running or not started. */
  pausedRemainingSeconds: z.int().nonnegative().max(86_400).nullable(),
});
export type CookingTimer = z.infer<typeof CookingTimer>;

export const CookingProgress = z.object({
  recipeVersionId: Id,
  stepIndex: z.int().nonnegative(),
  timers: z.array(CookingTimer),
  version: z.int().nonnegative(),
  updatedAt: Timestamp,
});
export type CookingProgress = z.infer<typeof CookingProgress>;

/** PUT /cooking-progress/:recipeVersionId — the last write of this browser wins. */
export const CookingProgressPut = z.object({
  stepIndex: z.int().nonnegative().max(200),
  timers: z.array(CookingTimer).max(10),
});
export type CookingProgressPut = z.input<typeof CookingProgressPut>;

/** POST /cooking-records/preview: what "Ho cucinato" would take from the pantry. */
export const ConsumptionPreviewRequest = z.object({
  recipe: QuoteRecipeInput,
  pantryId: Id,
});
export type ConsumptionPreviewRequest = z.input<typeof ConsumptionPreviewRequest>;

export const ConsumptionProposal = z.object({
  ingredientId: Id,
  name: z.string(),
  /** Needed by the recipe at the chosen portions (base unit); null when q.b. */
  required: Quantity.nullable(),
  /** Known quantity the pantry can give: the default to subtract. */
  fromPantry: Quantity.nullable(),
  /** The pantry has it with unknown quantity: nothing is subtracted unless the user says so. */
  presenceUnknown: z.boolean(),
});
export type ConsumptionProposal = z.infer<typeof ConsumptionProposal>;

export const ConsumptionPreview = z.object({
  pantryId: Id,
  pantryName: z.string(),
  pantryVersion: z.int().nonnegative(),
  items: z.array(ConsumptionProposal),
});
export type ConsumptionPreview = z.infer<typeof ConsumptionPreview>;

/**
 * POST /cooking-records — "Ho cucinato" (spec §16.1). The consumption is
 * explicit; finishing the steps alone never touches the pantry (AC-46). The
 * operationId makes the record and the consumption happen once (AC-34).
 */
export const CookingRecordCreate = z.object({
  operationId: z.string().trim().min(8).max(128),
  recipeVersionId: Id,
  servings: z.int().positive().max(200).nullable().default(null),
  feedback: CookFeedback.nullable().default(null),
  note: z
    .string()
    .trim()
    .max(Limits.personalNote)
    .nullable()
    .default(null)
    .transform((v) => (v ? v : null)),
  consumption: z
    .object({
      pantryId: Id,
      adjustments: z
        .array(z.object({ ingredientId: Id, quantity: Quantity }))
        .max(80)
        .refine((a) => a.every((x) => Number(x.quantity.value) > 0), "Le quantità devono essere positive"),
    })
    .nullable()
    .default(null),
});
export type CookingRecordCreate = z.input<typeof CookingRecordCreate>;

export const CookingRecord = z.object({
  id: Id,
  recipeId: Id.nullable(),
  recipeVersionId: Id.nullable(),
  title: z.string(),
  /** Current card of the recipe when still visible; null when deleted. */
  recipe: RecipeSummary.nullable(),
  servings: z.int().positive().nullable(),
  cookedAt: Timestamp,
  feedback: CookFeedback.nullable(),
  note: z.string().nullable(),
  consumption: z
    .object({
      pantryId: Id.nullable(),
      pantryName: z.string().nullable(),
      adjustments: z.array(z.object({ ingredientId: Id, name: z.string(), quantity: Quantity })),
      notSubtracted: z.array(z.object({ ingredientId: Id, quantity: Quantity })),
    })
    .nullable(),
  version: z.int().nonnegative(),
});
export type CookingRecord = z.infer<typeof CookingRecord>;

export const CookingRecordResult = z.object({
  record: CookingRecord,
  replayed: z.boolean(),
  pantry: PantryDetail.nullable(),
});
export type CookingRecordResult = z.infer<typeof CookingRecordResult>;

export const CookingRecordPatch = z.object({
  expectedVersion: z.int().nonnegative(),
  feedback: CookFeedback.nullable().optional(),
  note: z
    .string()
    .trim()
    .max(Limits.personalNote)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v ? v : null)),
});
export type CookingRecordPatch = z.input<typeof CookingRecordPatch>;

export const CookingRecordList = z.object({ items: z.array(CookingRecord) });
export type CookingRecordList = z.infer<typeof CookingRecordList>;
