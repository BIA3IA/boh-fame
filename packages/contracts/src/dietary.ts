import { z } from "zod";
import { Id } from "./primitives.ts";

/**
 * Allergies and foods a person does not eat (spec §9.7, §19.2 private_constraints).
 * Private to an account; every one of them is a hard constraint: a recipe that
 * contains one is never proposed. "Compatible" always means "according to the
 * available data", never a medical guarantee.
 */

/**
 * The fourteen allergens of Reg. (UE) 1169/2011, allegato II. `latte` is item 7, «latte e prodotti
 * a base di latte (incluso lattosio)»: the milk proteins, so lactose-free dairy still counts.
 */
export const ALLERGEN_KEYS = [
  "glutine",
  "latte",
  "uova",
  "frutta_a_guscio",
  "arachidi",
  "soia",
  "pesce",
  "crostacei",
  "molluschi",
  "sedano",
  "senape",
  "sesamo",
  "solfiti",
  "lupini",
] as const;
export const Allergen = z.enum(ALLERGEN_KEYS);
export type Allergen = z.infer<typeof Allergen>;

export const ALLERGEN_LABELS: Record<Allergen, string> = {
  glutine: "glutine",
  latte: "latte e derivati",
  uova: "uova",
  frutta_a_guscio: "frutta a guscio",
  arachidi: "arachidi",
  soia: "soia",
  pesce: "pesce",
  crostacei: "crostacei",
  molluschi: "molluschi",
  sedano: "sedano",
  senape: "senape",
  sesamo: "sesamo",
  solfiti: "solfiti",
  lupini: "lupini",
};

/** One line under each allergen in Settings: what it covers, in plain words. */
export const ALLERGEN_HINTS: Record<Allergen, string> = {
  glutine: "farina, pane, pasta, orzo, farro, birra",
  latte: "latte, burro, panna, formaggi, yogurt, anche senza lattosio",
  uova: "anche tuorli, albumi, maionese",
  frutta_a_guscio: "noci, nocciole, mandorle, pistacchi, anacardi",
  arachidi: "anche olio e burro di arachidi",
  soia: "salsa di soia, tofu, bevanda di soia",
  pesce: "anche acciughe, tonno, colatura",
  crostacei: "gamberi, scampi, astice, granchio",
  molluschi: "cozze, vongole, calamari, polpo",
  sedano: "anche nel dado e nel brodo",
  senape: "anche nella mostarda",
  sesamo: "semi, tahina, gomasio",
  solfiti: "vino, aceto, frutta secca",
  lupini: "lupini e farina di lupini",
};

export const DietaryLimits = { avoidedIngredients: 30 } as const;

/** GET /me/dietary (account only). */
export const DietaryProfile = z.object({
  allergens: z.array(Allergen),
  avoidedIngredients: z.array(z.object({ id: Id, name: z.string() })),
});
export type DietaryProfile = z.infer<typeof DietaryProfile>;

/** PUT /me/dietary: the whole profile, replaced. Unknown ingredient ids answer 422. */
export const DietaryProfilePut = z.object({
  allergens: z.array(Allergen).max(ALLERGEN_KEYS.length).default([]),
  avoidedIngredientIds: z.array(Id).max(DietaryLimits.avoidedIngredients).default([]),
});
export type DietaryProfilePut = z.input<typeof DietaryProfilePut>;

/**
 * A recipe against the signed-in person's profile. `incompatible`: a required
 * ingredient contains something they don't eat; `unverified`: an optional or
 * alternative one does, or an ingredient is unknown, or it "may contain".
 * `contains` names what was found, for the «Contiene: …» badge; `unrecognised` the recipe's own
 * lines the catalogue doesn't know, which only who can read the recipe gets.
 */
export const DietaryCheck = z.object({
  status: z.enum(["compatible", "unverified", "incompatible"]),
  contains: z.array(z.string()),
  notes: z.array(z.string()),
  unrecognised: z.array(z.string()),
});
export type DietaryCheck = z.infer<typeof DietaryCheck>;
