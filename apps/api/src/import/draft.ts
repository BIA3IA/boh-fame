import { createHash } from "node:crypto";
import {
  type Attribute,
  type Category,
  CATEGORY_LABELS,
  type FieldResolution,
  RecipeInput,
  RecipeLimits,
  type ReviewNote,
  type StepInput,
} from "@boh/contracts";
import { parseIngredientsText, parseIsoDurationMinutes, parseYield } from "@boh/domain";
import type { ExtractedRecipe } from "./jsonld.ts";

/**
 * Normalization of an extracted recipe into an editable draft (spec §8.4–8.5).
 * Every derived field keeps its original value, the method used and a status;
 * nothing ambiguous is decided silently, and nothing missing becomes zero.
 */

export interface DraftContent {
  /** RecipeInput shape. May not validate yet (e.g. no ingredients): the review fixes it. */
  recipe: RecipeInput;
  resolutions: Record<string, FieldResolution>;
  notes: ReviewNote[];
  /** Hash of the content as extracted, before any review: detects unchanged re-imports. */
  sourceContentHash: string;
}

const strip = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Only unambiguous labels map to the internal taxonomy (spec §7.3). */
const CATEGORY_MAP: Record<string, Category> = {
  antipasto: "antipasti",
  antipasti: "antipasti",
  appetizer: "antipasti",
  primo: "primi",
  primi: "primi",
  "primo piatto": "primi",
  "primi piatti": "primi",
  secondo: "secondi",
  secondi: "secondi",
  "secondo piatto": "secondi",
  "secondi piatti": "secondi",
  contorno: "contorni",
  contorni: "contorni",
  "piatto unico": "piatti_unici",
  "piatti unici": "piatti_unici",
  dolce: "dolci",
  dolci: "dolci",
  dessert: "dolci",
  desserts: "dolci",
  "dolci e dessert": "dolci",
  "dolci e desserts": "dolci",
  colazione: "colazioni_merende",
  colazioni: "colazioni_merende",
  merenda: "colazioni_merende",
  merende: "colazioni_merende",
  aperitivo: "aperitivi_snack",
  aperitivi: "aperitivi_snack",
  snack: "aperitivi_snack",
  "finger food": "aperitivi_snack",
};

const DIET_MAP: Record<string, Attribute> = { VegetarianDiet: "vegetariano", VeganDiet: "vegano" };

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** Where the extracted fields come from: method names and the wording of "not found" notes. */
export interface DraftOrigin {
  methods: { title: string; steps: string; ingredients: string; times: string };
  missingIngredients: string;
  missingSteps: string;
  missingTimes: string;
  /** JSON-LD pages carry no readable difficulty; a caption never does, so the note is noise there. */
  difficultyNote: boolean;
}

export const JSONLD_ORIGIN: DraftOrigin = {
  methods: { title: "jsonld:name", steps: "jsonld:recipeInstructions", ingredients: "parseIngredientLine", times: "iso8601" },
  missingIngredients: "Non abbiamo trovato gli ingredienti: aggiungili prima di salvare.",
  missingSteps: "Non abbiamo trovato il procedimento: puoi scriverlo tu o seguirlo sulla ricetta originale.",
  missingTimes: "La fonte non indica i tempi: senza totale la ricetta non passa i filtri sul tempo.",
  difficultyNote: true,
};

export function buildDraft(x: ExtractedRecipe, origin: DraftOrigin = JSONLD_ORIGIN): DraftContent {
  const notes: ReviewNote[] = [];
  const resolutions: Record<string, FieldResolution> = {};

  // Title
  const title = clip(x.title ?? "", 160);
  resolutions.title = { original: x.title, method: origin.methods.title, status: title ? "confirmed" : "unresolved" };
  if (!title) notes.push({ field: "title", level: "warning", message: "La pagina non indica un titolo: scrivilo tu." });

  // Yield: the first candidate we can read; otherwise the text stays, without a value (spec §7.4).
  const parsedYields = x.yieldCandidates.map((c) => parseYield(c));
  const readable = parsedYields.find((y) => y.kind !== "unknown" && y.value !== null);
  const yieldValue = readable ?? parsedYields[0] ?? parseYield(null);
  resolutions.yield = {
    original: x.yieldCandidates.join(" | ") || null,
    method: "parseYield",
    status: readable ? "inferred" : "unresolved",
  };
  if (!readable) {
    notes.push({
      field: "yield",
      level: "warning",
      message: x.yieldCandidates.length
        ? `Non abbiamo capito per quante persone è («${clip(x.yieldCandidates[0]!, 60)}»): correggilo per poter ridimensionare le dosi.`
        : "La fonte non dice per quante persone è: indicalo per poter ridimensionare le dosi.",
    });
  }

  // Times: each phase separately; the total only when the source declares it (spec §7.5).
  const prep = parseIsoDurationMinutes(x.prepTime);
  const cook = parseIsoDurationMinutes(x.cookTime);
  const total = parseIsoDurationMinutes(x.totalTime);
  resolutions.times = {
    original: [x.prepTime && `prep ${x.prepTime}`, x.cookTime && `cook ${x.cookTime}`, x.totalTime && `total ${x.totalTime}`].filter(Boolean).join(", ") || null,
    method: origin.methods.times,
    status: total !== null ? "confirmed" : "unresolved",
  };
  if (total === null && (prep !== null || cook !== null)) {
    notes.push({
      field: "times",
      level: "info",
      message: "La fonte non indica il tempo totale. Non lo calcoliamo sommando le fasi, che spesso si sovrappongono: scrivilo tu se lo sai.",
    });
  } else if (total === null) {
    notes.push({ field: "times", level: "warning", message: origin.missingTimes });
  } else if ((prep !== null && total < prep) || (cook !== null && total < cook)) {
    notes.push({ field: "times", level: "warning", message: "Il tempo totale è più corto di una delle fasi: controllalo." });
  }

  // Ingredients: same plain-text reading as the manual form.
  const lines = x.ingredients.slice(0, RecipeLimits.ingredientLines).map((l) => clip(l, RecipeLimits.rawLine));
  const ingredients = parseIngredientsText(lines).map((l) => ({
    ...l,
    name: clip(l.name, 160),
    unitText: l.unitText ? clip(l.unitText, 40) : null,
    preparationNote: l.preparationNote ? clip(l.preparationNote, 200) : null,
    section: l.section ? clip(l.section, RecipeLimits.section) : null,
  }));
  resolutions.ingredients = { original: `${x.ingredients.length} righe`, method: origin.methods.ingredients, status: "inferred" };
  if (ingredients.length === 0) {
    notes.push({ field: "ingredients", level: "warning", message: origin.missingIngredients });
  } else {
    const noQty = ingredients.filter((l) => l.quantityKind === "unspecified").length;
    if (noQty > 0)
      notes.push({
        field: "ingredients",
        level: "info",
        message: noQty === 1 ? "Un ingrediente non ha una quantità: resta così, ma non potremo dire se basta." : `${noQty} ingredienti non hanno una quantità: restano così, ma non potremo dire se bastano.`,
      });
    const culinary = ingredients.filter((l) => l.unit === null && l.unitText !== null).length;
    if (culinary > 0)
      notes.push({
        field: "ingredients",
        level: "info",
        message: `${culinary === 1 ? "Una riga usa" : `${culinary} righe usano`} misure da cucina (cucchiai, spicchi…): restano scritte così, senza conversioni.`,
      });
  }
  if (x.ingredients.length > RecipeLimits.ingredientLines)
    notes.push({ field: "ingredients", level: "warning", message: `La pagina ha più di ${RecipeLimits.ingredientLines} ingredienti: abbiamo tenuto i primi.` });

  // Steps: order and sections kept (AC-05).
  const steps: StepInput[] = x.steps.slice(0, RecipeLimits.steps).map((s) => ({
    section: s.section ? clip(s.section, RecipeLimits.section) : null,
    text: clip(s.text, RecipeLimits.stepText),
    timerSeconds: null,
  }));
  resolutions.steps = { original: `${x.steps.length} passaggi`, method: origin.methods.steps, status: steps.length ? "confirmed" : "unresolved" };
  if (steps.length === 0)
    notes.push({ field: "steps", level: "warning", message: origin.missingSteps });
  if (x.steps.length > RecipeLimits.steps)
    notes.push({ field: "steps", level: "warning", message: `Il procedimento ha più di ${RecipeLimits.steps} passaggi: abbiamo tenuto i primi.` });

  // Category: only when every declared label maps to the same internal category.
  const mapped = [...new Set(x.categories.map((c) => CATEGORY_MAP[strip(c)]).filter((c): c is Category => !!c))];
  const categories: Category[] = mapped.length === 1 && x.categories.every((c) => CATEGORY_MAP[strip(c)]) ? mapped : [];
  resolutions.categories = {
    original: x.categories.join(", ") || null,
    method: "category-map",
    status: categories.length ? "inferred" : "unresolved",
  };
  if (categories.length)
    notes.push({ field: "categories", level: "info", message: `Categoria dedotta dalla fonte: ${CATEGORY_LABELS[categories[0]!]}. Controlla che sia giusta.` });
  else if (x.categories.length)
    notes.push({ field: "categories", level: "info", message: `La fonte la classifica come «${clip(x.categories.join(", "), 60)}»: scegli tu la categoria.` });

  // Diet attributes: only explicit schema.org diets, marked as inferred.
  const attributes = [...new Set(x.diets.map((d) => DIET_MAP[d]).filter((a): a is Attribute => !!a))];
  if (attributes.length) {
    resolutions.attributes = { original: x.diets.join(", "), method: "jsonld:suitableForDiet", status: "inferred" };
    notes.push({ field: "attributes", level: "info", message: "Le indicazioni vegetariana/vegana vengono dalla fonte: controllale." });
  }

  if (origin.difficultyNote) notes.push({ field: "difficulty", level: "info", message: "La fonte non indica la difficoltà in modo leggibile: sceglila tu se vuoi." });

  const recipe: RecipeInput = {
    title,
    description: x.description ? clip(x.description, RecipeLimits.description) : null,
    yield: yieldValue,
    times: { prepMinutes: prep, cookMinutes: cook, restMinutes: null, activeMinutes: null, totalMinutes: total, totalIsDerived: false },
    difficulty: "unknown",
    categories,
    occasions: [],
    attributes,
    ingredients,
    steps,
  };

  // Anything the contract still refuses becomes a note instead of a silent fix.
  const check = RecipeInput.safeParse(recipe);
  if (!check.success && ingredients.length > 0 && title) {
    notes.push({ field: "ingredients", level: "warning", message: "Alcune righe vanno sistemate prima di salvare: le trovi segnate qui sotto." });
  }

  return { recipe, resolutions, notes, sourceContentHash: createHash("sha256").update(JSON.stringify(recipe)).digest("hex") };
}
