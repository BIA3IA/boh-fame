import type { Attribute, Category, Difficulty, Occasion, RecipeDetail, RecipeInput } from "@boh/contracts";
import { ingredientsToText, parseIngredientsText, parseStepsText, parseYield, stepsToText } from "@boh/domain";
import { type Row, rowsFromText, rowsToText, SECTION_MAX } from "./rows.ts";
import { minutesOf, type TimesState, timesState, totalOf } from "./times.ts";

export interface FormState extends TimesState {
  title: string;
  description: string;
  yieldText: string;
  difficulty: Difficulty;
  categories: Category[];
  occasions: Occasion[];
  attributes: Attribute[];
  /** One row per line, as written: ingredients, «oppure» lines and the names of the parts. */
  ingredients: Row[];
  steps: Row[];
  /** normalized name → chosen canonical ingredient id ("" = none of the candidates) */
  picks: Record<string, string>;
}

export const EMPTY: FormState = {
  title: "",
  description: "",
  yieldText: "",
  minutes: { prep: "", cook: "", rest: "", total: "" },
  summed: null,
  difficulty: "unknown",
  categories: [],
  occasions: [],
  attributes: [],
  ingredients: rowsFromText(""),
  steps: rowsFromText(""),
  picks: {},
};

/** An ingredient's name as the key of what is known about it. */
export const nameKey = (name: string) => name.trim().toLowerCase();

export function fromDetail(r: RecipeDetail): FormState {
  const picks: Record<string, string> = {};
  for (const l of r.ingredients) if (l.resolutionStatus === "confirmed" && l.ingredient) picks[nameKey(l.name)] = l.ingredient.id;
  return { ...common(r), steps: rowsFromText(r.steps ? stepsToText(r.steps) : "", SECTION_MAX.steps), picks };
}

/** Editable state from a recipe body (e.g. an import draft). */
export function fromInput(r: RecipeInput): FormState {
  const picks: Record<string, string> = {};
  for (const l of r.ingredients) if (l.ingredientId) picks[nameKey(l.name)] = l.ingredientId;
  return { ...common(r), steps: rowsFromText(stepsToText(r.steps), SECTION_MAX.steps), picks };
}

const common = (r: RecipeDetail | RecipeInput) => ({
  title: r.title,
  description: r.description ?? "",
  yieldText: r.yield.raw ?? (r.yield.value ? `${r.yield.value} persone` : ""),
  ...timesState(r.times),
  difficulty: r.difficulty,
  categories: [...r.categories],
  occasions: [...r.occasions],
  attributes: [...r.attributes],
  ingredients: rowsFromText(ingredientsToText(r.ingredients), SECTION_MAX.ingredients),
});

export function toInput(s: FormState): RecipeInput {
  return {
    title: s.title.trim(),
    description: s.description.trim() || null,
    yield: parseYield(s.yieldText),
    times: {
      prepMinutes: minutesOf(s.minutes.prep),
      cookMinutes: minutesOf(s.minutes.cook),
      restMinutes: minutesOf(s.minutes.rest),
      activeMinutes: null,
      ...totalOf(s),
    },
    difficulty: s.difficulty,
    categories: s.categories,
    occasions: s.occasions,
    attributes: s.attributes,
    ingredients: parseIngredientsText(rowsToText(s.ingredients)).map((l) => ({ ...l, ingredientId: s.picks[nameKey(l.name)] || null })),
    steps: parseStepsText(rowsToText(s.steps)),
  };
}

/** The form's content to compare: an empty row more is not a change. */
export const contentOf = (s: FormState) => JSON.stringify({ ...s, ingredients: rowsToText(s.ingredients), steps: rowsToText(s.steps) });
