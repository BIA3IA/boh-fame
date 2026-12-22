import type { QuoteRecipeInput, RecipeDetail } from "@boh/contracts";

/** The recipe as it is cooked, for `target` servings (or pieces), with the first of every alternative. */
export function inputFor(r: RecipeDetail, target: string): QuoteRecipeInput {
  const groups = new Set(r.ingredients.map((l) => l.alternativeGroup).filter(Boolean) as string[]);
  const alternatives = [...groups].map((g) => r.ingredients.find((l) => l.alternativeGroup === g)!.id);
  const scaled = r.capabilities.canScale && r.yield.kind !== "unknown" && target !== (r.yield.value ?? "1");
  return {
    recipeVersionId: r.shownVersion.id,
    targetYield: scaled ? { kind: r.yield.kind as "servings" | "pieces" | "weight", value: target } : null,
    selectedAlternativeIds: alternatives,
    selectedOptionalIngredientIds: [],
    quantityOverrides: [],
  };
}
