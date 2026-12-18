import type { RecipeDetail, RecipeInput } from "@boh/contracts";
import type { RecipeTags } from "./TagPicker.tsx";

/**
 * The body of a new revision that changes only the tags (the recipe page's «Modifica i
 * tag»). Built from the structured lines, not from their text, so nothing is re-read:
 * quantities, sections, alternatives and step timers stay as they are. Confirmed
 * ingredients keep their choice; the others let the server try its reviewed aliases again,
 * as the edit form does.
 */
export function withTags(r: RecipeDetail, tags: RecipeTags): RecipeInput {
  return {
    title: r.title,
    description: r.description,
    yield: r.yield,
    times: r.times,
    difficulty: tags.difficulty,
    categories: tags.categories,
    occasions: tags.occasions,
    attributes: tags.attributes,
    ingredients: r.ingredients.map((l) => ({
      rawText: l.rawText,
      section: l.section,
      name: l.name,
      ingredientId: l.resolutionStatus === "confirmed" && l.ingredient ? l.ingredient.id : null,
      quantityKind: l.quantityKind,
      quantityMin: l.quantityMin,
      quantityMax: l.quantityMax,
      unit: l.unit,
      unitText: l.unitText,
      preparationNote: l.preparationNote,
      optional: l.optional,
      alternativeGroup: l.alternativeGroup,
      scaling: l.scaling,
    })),
    steps: (r.steps ?? []).map((s) => ({ section: s.section, text: s.text, timerSeconds: s.timerSeconds })),
  };
}

export const tagsOf = (r: Pick<RecipeDetail, "difficulty" | "categories" | "occasions" | "attributes">): RecipeTags => ({
  difficulty: r.difficulty,
  categories: r.categories,
  occasions: r.occasions,
  attributes: r.attributes,
});
