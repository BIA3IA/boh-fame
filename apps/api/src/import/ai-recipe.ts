import type { CaptionRecipeExtraction, ReviewNote } from "@boh/contracts";
import { type CaptionLanguage, checkedIngredientLine, hoursInText, localizeIngredientLine, numbersInText, unknownNumber } from "@boh/domain";
import type { ExtractedRecipe } from "./jsonld.ts";

/** From an AI's answer to a draft, the same for a video caption (./tiktok.ts) and a page (./page-ai.ts). */

export type RecipeFields = Omit<ExtractedRecipe, "id" | "url" | "author" | "imageUrl" | "description">;

export const minutesIso = (m: number | null) => (m === null ? null : `PT${m}M`);

/**
 * The numbers check (import.md §5.3): a number the AI wrote must be in the text it was given. An invented dose
 * goes and its line stays, invented servings and times go, a passage is only pointed out.
 */
export function withoutInventedNumbers(
  ai: CaptionRecipeExtraction,
  text: string,
  language: CaptionLanguage | null,
  readMinutes: (number | null)[],
): { checked: CaptionRecipeExtraction; notes: ReviewNote[] } {
  const known = numbersInText(text, language);
  const dropped: string[] = [];
  const ingredients = ai.ingredients.map((i) => {
    const c = checkedIngredientLine(i.text, known);
    if (c.dropped) dropped.push(c.line);
    return { ...i, text: c.line };
  });
  // «1.5 hours» is 90 minutes and «1 ora e 20» is 80: the hours have to be said as hours («3 uova»
  // are not three), the minutes left over have to be there, the sum does not.
  const total = ai.totalMinutes;
  const minutesKnown =
    total === null ||
    known.has(total) ||
    readMinutes.includes(total) ||
    [...hoursInText(text, language)].some((h) => {
      const rest = total - Math.round(h * 60);
      return rest === 0 || (rest > 0 && rest < 60 && known.has(rest));
    });
  const servingsKnown = ai.servings === null || known.has(ai.servings);
  const steps = ai.steps.flatMap((step, i) => (unknownNumber(step.text, known) === null ? [] : [i + 1]));
  const notes: ReviewNote[] = [];
  if (dropped.length) {
    notes.push({ field: "ingredients", level: "warning", message: `Questa dose non è nel testo: controllala. L'abbiamo tolta da: ${dropped.join("; ")}.`.slice(0, 500) });
  }
  if (!servingsKnown) {
    notes.push({ field: "yield", level: "warning", message: "L'AI ha scritto per quante persone è la ricetta, ma nel testo non c'è: l'abbiamo tolto. Se lo sai, scrivilo tu." });
  }
  if (!minutesKnown) {
    notes.push({ field: "times", level: "warning", message: "L'AI ha scritto un tempo che non è nel testo: l'abbiamo tolto. Se lo sai, scrivilo tu." });
  }
  if (steps.length) {
    notes.push({
      field: "steps",
      level: "warning",
      message: steps.length === 1 ? `Nel passaggio ${steps[0]} c'è un numero che non è nel testo: controllalo.` : `Nei passaggi ${steps.join(", ")} ci sono numeri che non sono nel testo: controllali.`,
    });
  }
  return {
    checked: { ...ai, ingredients, servings: servingsKnown ? ai.servings : null, totalMinutes: minutesKnown ? total : null },
    notes,
  };
}

/** The answer as the fields every other reading gives, for `buildDraft`. */
export function fromAI(ai: CaptionRecipeExtraction, language: CaptionLanguage | null): RecipeFields {
  const lines: string[] = [];
  let section: string | null = null;
  for (const i of ai.ingredients) {
    if (i.section && i.section !== section) lines.push(`${i.section}:`);
    section = i.section;
    // Ounces and pounds are left to the app's exact conversion (and any English unit the model kept).
    const en = language === "it" ? i.text : localizeIngredientLine(i.text, "en");
    lines.push(language === "ro" ? localizeIngredientLine(en, "ro") : en);
  }
  return {
    title: ai.title,
    yieldCandidates: ai.servings ? [`${ai.servings} persone`] : [],
    prepTime: null,
    cookTime: null,
    totalTime: minutesIso(ai.totalMinutes),
    ingredients: lines,
    steps: ai.steps.map((s) => ({ section: s.section, text: s.text })),
    categories: [],
    cuisines: [],
    keywords: [],
    diets: [],
  };
}
