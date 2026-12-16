import { z } from "zod";
import { DecimalString, Id, Limits, Timestamp } from "./primitives.ts";

export const Difficulty = z.enum(["very_easy", "easy", "medium", "hard", "unknown"]);
export type Difficulty = z.infer<typeof Difficulty>;

export const YieldKind = z.enum(["servings", "pieces", "weight", "unknown"]);
export type YieldKind = z.infer<typeof YieldKind>;

export const RecipeVisibility = z.enum(["public_curated", "private", "room_shared"]);
export type RecipeVisibility = z.infer<typeof RecipeVisibility>;

export const RecipeStatus = z.enum(["draft", "needs_review", "ready", "archived"]);
export type RecipeStatus = z.infer<typeof RecipeStatus>;

/** Initial taxonomy (spec §7.3). */
export const Category = z.enum([
  "antipasti",
  "primi",
  "secondi",
  "contorni",
  "piatti_unici",
  "dolci",
  "colazioni_merende",
  "aperitivi_snack",
]);
export type Category = z.infer<typeof Category>;

export const Occasion = z.enum([
  "tutti_i_giorni",
  "cena_in_coppia",
  "amici",
  "natale",
  "capodanno",
  "pasqua",
  "halloween",
  "san_valentino",
  "compleanno",
  "picnic",
]);
export type Occasion = z.infer<typeof Occasion>;

export const RecipeYield = z.object({
  raw: z.string().nullable(),
  kind: YieldKind,
  /** null when not reliable — never guessed (spec §7.4). */
  value: DecimalString.nullable(),
});
export type RecipeYield = z.infer<typeof RecipeYield>;

/** All nullable and distinct: total is never silently prep + cook (spec §7.5). */
export const RecipeTimes = z.object({
  prepMinutes: z.int().nonnegative().nullable(),
  cookMinutes: z.int().nonnegative().nullable(),
  restMinutes: z.int().nonnegative().nullable(),
  activeMinutes: z.int().nonnegative().nullable(),
  totalMinutes: z.int().nonnegative().nullable(),
  totalIsDerived: z.boolean(),
});
export type RecipeTimes = z.infer<typeof RecipeTimes>;

/**
 * Header of an immutable recipe revision (spec §19.3). Ingredient and step
 * structures land with the catalog milestone (M1).
 */
export const RecipeVersionHeader = z.object({
  id: Id,
  recipeId: Id,
  revision: z.int().positive(),
  title: z.string().max(Limits.title),
  yield: RecipeYield,
  times: RecipeTimes,
  difficulty: Difficulty,
  createdAt: Timestamp,
});
export type RecipeVersionHeader = z.infer<typeof RecipeVersionHeader>;
