import { z } from "zod";
import { DietaryCheck } from "./dietary.ts";
import { Id } from "./primitives.ts";
import { Category } from "./recipes.ts";

/**
 * The personal wheel («Boh, sceglie la ruota»): entries live in the browser,
 * the server only suggests recipes to fill it (POST /wheel-fill). Open to
 * guests; account data (ratings, favourites, history, allergies) only for the
 * signed-in person.
 */
export const PERSONAL_WHEEL_MAX = 12;

export const WheelFillRequest = z.object({
  count: z.int().min(1).max(PERSONAL_WHEEL_MAX).default(8),
  /** Recipes already on the wheel. */
  exclude: z.array(Id).max(PERSONAL_WHEEL_MAX).default([]),
  /** Repeatable draw (tests); null draws anew every time. */
  seed: z.string().min(1).max(64).nullable().default(null),
  /** The pantry whose food close to its date pushes the draw (docs/algoritmi/frigo.md §8.1); needs an account. */
  pantryId: Id.nullable().default(null),
});
export type WheelFillRequest = z.input<typeof WheelFillRequest>;

export const WheelFillItem = z.object({
  recipeId: Id,
  slug: z.string(),
  title: z.string(),
  category: Category.nullable(),
  /**
   * Sorprendimi's reason for it («Ti era piaciuta», «Tra i tuoi preferiti», and for guests too
   * «Veloce per un pranzo in settimana»…), null when none.
   */
  reason: z.string().nullable(),
  /** The reason is about food to use soon: it is true only on the day of the answer. */
  onlyToday: z.boolean().optional(),
  /** "unverified" means «da controllare» against the person's allergies; never "incompatible". */
  dietary: DietaryCheck.nullable(),
});
export type WheelFillItem = z.infer<typeof WheelFillItem>;

export const WheelFillResponse = z.object({
  items: z.array(WheelFillItem),
  /** Whether ratings, favourites, history and allergies were used (signed in). */
  personal: z.boolean(),
});
export type WheelFillResponse = z.infer<typeof WheelFillResponse>;
