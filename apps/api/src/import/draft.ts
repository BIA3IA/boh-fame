import { createHash } from "node:crypto";
import {
  type Attribute,
  type Category,
  CATEGORY_LABELS,
  DIFFICULTY_LABELS,
  type FieldResolution,
  RecipeInput,
  RecipeLimits,
  type RecipeYield,
  type ReviewNote,
  type StepInput,
} from "@boh/contracts";
import { askYieldUnit, bareYield, parseIngredientsText, parseIsoDurationMinutes, parseItalianNumber, parseYield, stripStepPhotoMarkers, toDecimalString } from "@boh/domain";
import type { ExtractedRecipe } from "./jsonld.ts";
import { CATEGORY_MAP, inferCategory, inferDifficulty, normalizeLabel } from "./tags.ts";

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

/** What the hash used to see: a category only when every declared label maps to the same one. */
function declaredOnly(labels: string[]): Category[] {
  const mapped = labels.map((c) => CATEGORY_MAP[normalizeLabel(c)]);
  const found = [...new Set(mapped.filter((c): c is Category => !!c))];
  return found.length === 1 && mapped.every(Boolean) ? found : [];
}

const DIET_MAP: Record<string, Attribute> = { VegetarianDiet: "vegetariano", VeganDiet: "vegano" };

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

const readable = (y: RecipeYield) => y.kind !== "unknown" && y.value !== null;

/**
 * The yield among what the page declares: a candidate that says what it counts wins over a bare
 * number (["6", "6 pezzi"]), first of all with that same number. «1 torta» next to «6» says less
 * than the six people, so it comes last.
 */
function chooseYield(candidates: string[]): RecipeYield | null {
  const read = candidates.map((c) => ({ y: parseYield(c), bare: bareYield(c) })).filter(({ y, bare }) => bare || readable(y));
  const numbers = new Set(read.flatMap(({ bare }) => bare?.text ?? []));
  const said = read.filter(({ bare }) => !bare).map(({ y }) => y);
  const one = (y: RecipeYield) => y.kind === "pieces" && y.value === "1";
  return (
    said.find((y) => numbers.has(y.value!)) ??
    said.find((y) => !one(y)) ??
    read.find(({ y, bare }) => bare && readable(y))?.y ??
    said[0] ??
    null
  );
}

/**
 * The unit of a number too big for people, when the title or the description say it of that same
 * number: «per circa 32 pezzi». Two different words are no answer.
 */
function unitInWords(n: string, texts: Array<string | null>): RecipeYield | null {
  const found = texts.flatMap((t) => [...(t ?? "").matchAll(/(?<!\d\s?(?:[.,–-]|[ao]\s)\s?)(?<!\d)(\d+)\s+(persone|porzioni|coperti|commensali|pezzi)(?!\p{L})/giu)]).filter((m) => m[1] === n);
  const read = found.map((m) => parseYield(`${m[1]} ${m[2]!.toLowerCase()}`));
  return read[0] && read.every((y) => y.kind === read[0]!.kind) ? read[0] : null;
}

/**
 * The yield as the import read it until 24/12/2026, only for `sourceContentHash`: with today's
 * reading every saved page would look changed. Never change it.
 */
function yieldInHash(candidates: string[]): RecipeYield {
  const read = (raw: string): RecipeYield => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (text === "") return { raw: null, kind: "unknown", value: null };
    const lower = text.toLowerCase().replace(/^dosi\s+(?:per\s*:?\s*)?/, "per ");
    const people = /^(?:per\s+)?(\d+)\s*(?:persone|persona|porzioni|porzione|coperti|commensali)?$/.exec(lower);
    if (people) return { raw: text, kind: "servings", value: people[1]! };
    if (/^(?:per\s+)?\d+\s*(?:-|–|a|o)\s*\d+\s*(?:persone|porzioni)?$/.test(lower)) return { raw: text, kind: "servings", value: null };
    const weight = /^(\d+(?:[.,]\d+)?)\s*(g|gr|grammi|kg)\b/.exec(lower);
    const n = weight && parseItalianNumber(weight[1]!);
    if (n) return { raw: text, kind: "weight", value: toDecimalString(weight[2] === "kg" ? n.times(1000) : n) };
    const pieces = /^(?:circa\s+)?(\d+)\s+([a-zà' ]+)$/.exec(lower);
    if (pieces && !/circa/.test(lower)) return { raw: text, kind: "pieces", value: pieces[1]! };
    return { raw: text, kind: "unknown", value: null };
  };
  const all = candidates.map(read);
  return all.find(readable) ?? all[0] ?? { raw: null, kind: "unknown", value: null };
}

/** Where the extracted fields come from: method names and the wording of "not found" notes. */
export interface DraftOrigin {
  methods: { title: string; steps: string; ingredients: string; times: string; diets?: string };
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

/** Microdata (import.md §3.1, step 2): the same fields as JSON-LD, read from `itemprop`. */
export const MICRODATA_ORIGIN: DraftOrigin = {
  ...JSONLD_ORIGIN,
  methods: { title: "microdata:name", steps: "microdata:recipeInstructions", ingredients: "parseIngredientLine", times: "iso8601", diets: "microdata:suitableForDiet" },
};

/**
 * A page with only a title (and maybe an image): not a recipe to review, a bookmark to propose
 * (import.md §3.1, step 5; §3.3). The draft keeps what was found for «Salva il link».
 */
export function titleOnlyDraft(title: string, imageUrl: string | null): DraftContent {
  const recipe: RecipeInput = {
    title,
    description: null,
    yield: { raw: null, kind: "unknown", value: null },
    times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
    difficulty: "unknown",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: [],
    steps: [],
  };
  return {
    recipe,
    resolutions: { title: { original: title, method: "page-meta:title", status: "confirmed" } },
    notes: [],
    sourceContentHash: createHash("sha256").update(JSON.stringify({ titleOnly: true, title, imageUrl })).digest("hex"),
  };
}

export function buildDraft(x: ExtractedRecipe, origin: DraftOrigin = JSONLD_ORIGIN): DraftContent {
  const notes: ReviewNote[] = [];
  const resolutions: Record<string, FieldResolution> = {};

  // Title
  const title = clip(x.title ?? "", 160);
  resolutions.title = { original: x.title, method: origin.methods.title, status: title ? "confirmed" : "unresolved" };
  if (!title) notes.push({ field: "title", level: "warning", message: "La pagina non indica un titolo: scrivilo tu." });

  // Yield: the candidate that says the most; otherwise the text stays, without a value (spec §7.4).
  const chosen = chooseYield(x.yieldCandidates);
  const unsaid = chosen ? null : (x.yieldCandidates.map(bareYield).find((b) => b?.people === false) ?? null);
  const inWords = unsaid && unitInWords(unsaid.text, [x.title, x.description]);
  const yieldValue = chosen ?? inWords ?? parseYield(unsaid ? x.yieldCandidates.find((c) => bareYield(c)?.people === false) : x.yieldCandidates[0]);
  resolutions.yield = {
    original: x.yieldCandidates.join(" | ") || null,
    method: inWords ? "yield-unit-from-text" : "parseYield",
    status: chosen || inWords ? "inferred" : "unresolved",
  };
  if (inWords) {
    const what = inWords.kind === "servings" ? "persone" : "pezzi";
    notes.push({ field: "yield", level: "info", message: `La fonte scrive solo «${unsaid!.text}»: dal titolo o dalla descrizione sono ${what}. Controlla che sia giusto.` });
  } else if (!chosen) {
    notes.push({
      field: "yield",
      level: "warning",
      message: unsaid
        ? askYieldUnit(unsaid.text)
        : x.yieldCandidates.length
          ? `Non abbiamo capito per quante persone è («${clip(x.yieldCandidates[0]!, 60)}»): correggilo per poter ridimensionare le dosi.`
          : "La fonte non dice per quante persone è: indicalo per poter ridimensionare le dosi.",
    });
  }

  // Times: each phase separately; the total only when the source declares it (spec §7.5).
  const prep = parseIsoDurationMinutes(x.prepTime);
  const cook = parseIsoDurationMinutes(x.cookTime);
  const declaredTotal = parseIsoDurationMinutes(x.totalTime);
  // Sites with no total often write «PT0M»: nothing takes zero minutes, so it is unknown.
  const total = declaredTotal || null;
  resolutions.times = {
    original: [x.prepTime && `prep ${x.prepTime}`, x.cookTime && `cook ${x.cookTime}`, x.totalTime && `total ${x.totalTime}`].filter(Boolean).join(", ") || null,
    method: origin.methods.times,
    status: total !== null ? "confirmed" : "unresolved",
  };
  if (total === null && (prep || cook)) {
    notes.push({
      field: "times",
      level: "info",
      message: "La fonte non indica il tempo totale. Le fasi spesso si sovrappongono, quindi la somma la proponiamo soltanto: confermala o scrivilo tu.",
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

  // Steps: order and sections kept (AC-05). Recipe sites leave photo numbers in the text
  // (step-markers.ts); captions and the AI never do, so only web pages (JSON-LD or microdata) are cleaned.
  const kept = x.steps.slice(0, RecipeLimits.steps);
  // Cut well past the limit first: a page can be megabytes, and what is cleaned is clipped below.
  const read = kept.map((s) => s.text.slice(0, RecipeLimits.stepText * 2));
  const texts = origin === JSONLD_ORIGIN || origin === MICRODATA_ORIGIN ? stripStepPhotoMarkers(read) : read;
  const steps: StepInput[] = kept.map((s, i) => ({
    section: s.section ? clip(s.section, RecipeLimits.section) : null,
    text: clip(texts[i]!, RecipeLimits.stepText),
    timerSeconds: null,
  }));
  resolutions.steps = { original: `${x.steps.length} passaggi`, method: origin.methods.steps, status: steps.length ? "confirmed" : "unresolved" };
  if (steps.length === 0)
    notes.push({ field: "steps", level: "warning", message: origin.missingSteps });
  if (x.steps.length > RecipeLimits.steps)
    notes.push({ field: "steps", level: "warning", message: `Il procedimento ha più di ${RecipeLimits.steps} passaggi: abbiamo tenuto i primi.` });

  // Category: the source's own classification, then its keywords or hashtags, then the
  // dish's name (./tags.ts). Always shown on the review screen as a guess to check.
  const guess = inferCategory({ categories: x.categories, keywords: x.keywords, title: x.title });
  const declared = [...new Set(x.categories.map((c) => CATEGORY_MAP[normalizeLabel(c)]).filter((c): c is Category => !!c))];
  const categories: Category[] = guess ? [guess.category] : [];
  resolutions.categories = {
    original: (guess?.from === "keywords" ? x.keywords : guess?.from === "title" ? [x.title ?? ""] : x.categories).join(", ") || null,
    method: guess?.from === "keywords" ? "category-map:keywords" : guess?.from === "title" ? "category-from-title" : "category-map",
    status: categories.length ? "inferred" : "unresolved",
  };
  if (guess) {
    const label = CATEGORY_LABELS[guess.category];
    notes.push({
      field: "categories",
      level: "info",
      message:
        guess.from === "recipeCategory"
          ? `Categoria dedotta dalla fonte: ${label}. Controlla che sia giusta.`
          : guess.from === "keywords"
            ? `Categoria dedotta dalle parole chiave della fonte: ${label}. Controlla che sia giusta.`
            : `La fonte non indica la categoria: dal titolo sembra ${label}. Controlla che sia giusta.`,
    });
  } else if (x.categories.length)
    // Without a category an import cannot be saved (docs/algoritmi/import.md §6.2): a warning.
    notes.push({
      field: "categories",
      level: "warning",
      message: `La fonte la classifica come «${clip(x.categories.join(", "), 60)}»${declared.length > 1 ? ", che per noi sono più categorie" : ""}: scegli tu la categoria, serve per salvarla.`,
    });
  else notes.push({ field: "categories", level: "warning", message: "Non abbiamo capito la categoria: sceglila tu, serve per salvarla e così la ricetta compare nei filtri." });

  // Diet attributes: only explicit schema.org diets, marked as inferred.
  const attributes = [...new Set(x.diets.map((d) => DIET_MAP[d]).filter((a): a is Attribute => !!a))];
  if (attributes.length) {
    resolutions.attributes = { original: x.diets.join(", "), method: origin.methods.diets ?? "jsonld:suitableForDiet", status: "inferred" };
    notes.push({ field: "attributes", level: "info", message: "Le indicazioni vegetariana/vegana vengono dalla fonte: controllale." });
  }

  // Difficulty: no source we read declares it; a rough level from time and steps (./tags.ts).
  const difficulty = inferDifficulty({ totalMinutes: total, prepMinutes: prep, cookMinutes: cook, stepCount: steps.length });
  resolutions.difficulty = { original: null, method: "difficulty-from-time-and-steps", status: difficulty === "unknown" ? "unresolved" : "inferred" };
  if (difficulty !== "unknown")
    notes.push({
      field: "difficulty",
      level: "info",
      message: `La fonte non indica la difficoltà: dal tempo e dal numero di passaggi la stimiamo «${DIFFICULTY_LABELS[difficulty]}». Correggila se serve.`,
    });
  else if (origin.difficultyNote) notes.push({ field: "difficulty", level: "info", message: "La fonte non indica la difficoltà in modo leggibile: sceglila tu se vuoi." });

  const recipe: RecipeInput = {
    title,
    description: x.description ? clip(x.description, RecipeLimits.description) : null,
    yield: yieldValue,
    times: { prepMinutes: prep, cookMinutes: cook, restMinutes: null, activeMinutes: null, totalMinutes: total, totalIsDerived: false },
    difficulty,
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

  // The hash is of what the source says, before our guesses: a better guess later must not
  // look like a change of the source (re-imports of unchanged pages stay «already imported»).
  // Steps as the page has them, photo numbers included: cleaning them is our doing too.
  const rawSteps = steps.map((st, i) => ({ ...st, text: clip(kept[i]!.text, RecipeLimits.stepText) }));
  const asExtracted: RecipeInput = { ...recipe, yield: yieldInHash(x.yieldCandidates), times: { ...recipe.times, totalMinutes: declaredTotal }, steps: rawSteps, difficulty: "unknown", categories: declaredOnly(x.categories) };
  return { recipe, resolutions, notes, sourceContentHash: createHash("sha256").update(JSON.stringify(asExtracted)).digest("hex") };
}
