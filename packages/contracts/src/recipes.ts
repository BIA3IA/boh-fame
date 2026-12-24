import { z } from "zod";
import { DietaryCheck } from "./dietary.ts";
import { DecimalString, Id, Limits, ResolutionStatus, Timestamp, Unit } from "./primitives.ts";

export const Difficulty = z.enum(["very_easy", "easy", "medium", "hard", "unknown"]);
export type Difficulty = z.infer<typeof Difficulty>;

export const YieldKind = z.enum(["servings", "pieces", "weight", "unknown"]);
export type YieldKind = z.infer<typeof YieldKind>;

/**
 * public_curated: the project's catalog, without owner (development and test data only).
 * public: owned by who wrote or imported it, readable by everyone (docs/decisions.md, 18/12/2026).
 */
export const RecipeVisibility = z.enum(["public_curated", "private", "room_shared", "public"]);
export type RecipeVisibility = z.infer<typeof RecipeVisibility>;

/** Visibilities everyone can read (when the recipe is ready). */
export const PUBLIC_VISIBILITIES = ["public_curated", "public"] as const satisfies readonly RecipeVisibility[];
export const isPublicVisibility = (v: RecipeVisibility): boolean => (PUBLIC_VISIBILITIES as readonly string[]).includes(v);

/** What the author of an own recipe chooses: «Rendila pubblica» or «Tienila per te». Imports are always public. */
export const OwnRecipeVisibility = z.enum(["public", "private"]);
export type OwnRecipeVisibility = z.infer<typeof OwnRecipeVisibility>;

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

/** Diet, preparation and equipment attributes (spec §7.3). Only set with evidence or review. */
export const Attribute = z.enum([
  "vegetariano",
  "vegano",
  "senza_cottura",
  "preparabile_in_anticipo",
  "una_pentola",
  "forno",
  "fornelli",
  "microonde",
  "friggitrice_ad_aria",
  "frullatore",
]);
export type Attribute = z.infer<typeof Attribute>;

export const QuantityKind = z.enum(["exact", "range", "to_taste", "unspecified"]);
export type QuantityKind = z.infer<typeof QuantityKind>;

/** Per-line scaling strategy (spec §7.4). */
export const ScalingStrategy = z.enum(["linear", "fixed", "to_taste", "manual"]);
export type ScalingStrategy = z.infer<typeof ScalingStrategy>;

export const RecipeLimits = {
  description: 500,
  ingredientLines: 80,
  rawLine: 300,
  steps: 60,
  stepText: 2000,
  section: 80,
  privateRecipesPerPrincipal: 100,
} as const;

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v === "" ? null : v));

/** One ingredient row as written plus its structured reading (spec §9.2). */
export const IngredientLineInput = z
  .object({
    rawText: z.string().trim().min(1).max(RecipeLimits.rawLine),
    section: nullableText(RecipeLimits.section),
    name: z.string().trim().min(1).max(Limits.title),
    /** Chosen canonical ingredient; null lets the server try reviewed aliases. */
    ingredientId: Id.nullable(),
    quantityKind: QuantityKind,
    quantityMin: DecimalString.nullable(),
    quantityMax: DecimalString.nullable(),
    unit: Unit.nullable(),
    unitText: nullableText(40),
    preparationNote: nullableText(200),
    optional: z.boolean(),
    /** Lines sharing a group key are alternatives: exactly one branch is used (spec §9.5). */
    alternativeGroup: nullableText(20),
    scaling: ScalingStrategy,
  })
  .superRefine((line, ctx) => {
    const hasQty = line.quantityMin !== null && line.quantityMax !== null;
    if (line.quantityKind === "exact" || line.quantityKind === "range") {
      if (!hasQty) ctx.addIssue({ code: "custom", path: ["quantityMin"], message: "Quantità mancante" });
      else if (Number(line.quantityMin) > Number(line.quantityMax))
        ctx.addIssue({ code: "custom", path: ["quantityMax"], message: "Il massimo è minore del minimo" });
      if (line.unit === null && line.unitText === null)
        ctx.addIssue({ code: "custom", path: ["unit"], message: "Unità mancante" });
    } else if (line.quantityMin !== null || line.quantityMax !== null) {
      ctx.addIssue({ code: "custom", path: ["quantityMin"], message: "Una quantità q.b. o non indicata non ha valore numerico" });
    }
  });
export type IngredientLineInput = z.input<typeof IngredientLineInput>;

export const IngredientRef = z.object({ id: Id, name: z.string() });
export type IngredientRef = z.infer<typeof IngredientRef>;

/**
 * «Da rivedere» (docs/algoritmi/alimenti.md §6.8): the catalogue changed, and the matcher would
 * no longer pick the line's ingredient on its own. The ingredient stays until the owner keeps it
 * or picks one of `candidates` (possibly none). Only the owner sees it; for anyone else it is null.
 * Both are read as the recipe's readers read them (a public recipe: public approved ingredients
 * only), so what is offered is what the choice can save.
 */
export const LineReview = z.object({
  /** What keeping saves; null when the line's ingredient can no longer be used: keeping leaves the line unrecognised. */
  current: IngredientRef.nullable(),
  candidates: z.array(IngredientRef),
  markedAt: Timestamp,
});
export type LineReview = z.infer<typeof LineReview>;

/** The owner settles a line «da rivedere»: null keeps its ingredient, an id is one of its candidates. */
export const LineReviewDecision = z.object({ ingredientId: Id.nullable() });
export type LineReviewDecision = z.infer<typeof LineReviewDecision>;

export const IngredientLine = z.object({
  id: Id,
  position: z.int().nonnegative(),
  rawText: z.string(),
  section: z.string().nullable(),
  name: z.string(),
  ingredient: IngredientRef.nullable(),
  resolutionStatus: ResolutionStatus,
  quantityKind: QuantityKind,
  quantityMin: DecimalString.nullable(),
  quantityMax: DecimalString.nullable(),
  unit: Unit.nullable(),
  unitText: z.string().nullable(),
  preparationNote: z.string().nullable(),
  optional: z.boolean(),
  alternativeGroup: z.string().nullable(),
  scaling: ScalingStrategy,
  review: LineReview.nullable(),
});
export type IngredientLine = z.infer<typeof IngredientLine>;

export const StepInput = z.object({
  section: nullableText(RecipeLimits.section),
  text: z.string().trim().min(1).max(RecipeLimits.stepText),
  timerSeconds: z.int().positive().max(86_400).nullable(),
});
export type StepInput = z.input<typeof StepInput>;

export const Step = z.object({
  id: Id,
  position: z.int().nonnegative(),
  section: z.string().nullable(),
  text: z.string(),
  timerSeconds: z.int().nullable(),
});
export type Step = z.infer<typeof Step>;

const uniqueArray = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .max(max)
    .refine((a) => new Set(a).size === a.length, "Valori duplicati");

const minutes = z.int().nonnegative().max(10_080).nullable();

const recipeFields = {
  title: z.string().trim().min(1).max(Limits.title),
  description: nullableText(RecipeLimits.description),
  yield: RecipeYield,
  times: z.object({
    prepMinutes: minutes,
    cookMinutes: minutes,
    restMinutes: minutes,
    activeMinutes: minutes,
    totalMinutes: minutes,
    totalIsDerived: z.boolean(),
  }),
  difficulty: Difficulty,
  categories: uniqueArray(Category, 8),
  occasions: uniqueArray(Occasion, 10),
  attributes: uniqueArray(Attribute, 10),
  ingredients: z.array(IngredientLineInput).min(1, "Serve almeno un ingrediente").max(RecipeLimits.ingredientLines),
  steps: z.array(StepInput).max(RecipeLimits.steps),
};

function checkRecipe(r: { yield: z.infer<typeof RecipeYield>; ingredients: { alternativeGroup?: string | null }[] }, ctx: z.RefinementCtx) {
  if (r.yield.kind === "unknown" && r.yield.value !== null)
    ctx.addIssue({ code: "custom", path: ["yield", "value"], message: "Se le dosi non sono indicate, il numero resta vuoto" });
  if (r.yield.kind !== "unknown" && r.yield.value !== null && Number(r.yield.value) <= 0)
    ctx.addIssue({ code: "custom", path: ["yield", "value"], message: "Le dosi devono essere per un numero più grande di zero" });
  const groups = new Map<string, number>();
  for (const l of r.ingredients) if (l.alternativeGroup) groups.set(l.alternativeGroup, (groups.get(l.alternativeGroup) ?? 0) + 1);
  for (const [g, n] of groups)
    if (n < 2) ctx.addIssue({ code: "custom", path: ["ingredients"], message: `Il gruppo di alternative "${g}" ha una sola opzione` });
}

/** Body of a manual recipe or of a new revision (spec §20.3). */
export const RecipeInput = z.object(recipeFields).superRefine(checkRecipe);
export type RecipeInput = z.input<typeof RecipeInput>;
/** RecipeInput after validation (empty strings normalized to null). */
export type RecipeInputParsed = z.output<typeof RecipeInput>;

/** Why an import cannot be saved yet (docs/algoritmi/import.md §6.2, decision 7). */
export const CATEGORY_REQUIRED_MESSAGE = "Scegli una categoria: per salvare una ricetta importata serve, così compare nei filtri.";

/**
 * A reviewed import being saved (POST /recipe-drafts/:id/commit): like RecipeInput, with at
 * least one category (docs/algoritmi/import.md §6.2). Hand-written recipes do not need one.
 */
export const ImportedRecipeInput = z
  .object({
    ...recipeFields,
    categories: uniqueArray(Category, 8).min(1, CATEGORY_REQUIRED_MESSAGE),
  })
  .superRefine(checkRecipe);
export type ImportedRecipeInput = z.input<typeof ImportedRecipeInput>;

/**
 * An import draft while it is being reviewed: like RecipeInput, but the title and
 * the ingredients may still be missing (spec §8.5, «bozza incompleta»).
 */
export const DraftRecipeInput = z
  .object({
    ...recipeFields,
    title: z.string().trim().max(Limits.title),
    ingredients: z.array(IngredientLineInput).max(RecipeLimits.ingredientLines),
  })
  .superRefine(checkRecipe);
export type DraftRecipeInput = z.input<typeof DraftRecipeInput>;

/**
 * POST /recipes: the recipe itself plus who can read it (private unless asked). From a bookmark
 * («Scrivila tu», docs/algoritmi/import.md §3.3) the recipe cites the bookmark's link, and the
 * bookmark is done: it leaves «Da completare».
 */
export const CreateRecipeRequest = z.intersection(
  RecipeInput,
  z.object({ visibility: OwnRecipeVisibility.default("private"), bookmarkId: Id.optional() }),
);
export type CreateRecipeRequest = z.input<typeof CreateRecipeRequest>;

/** A new revision; `visibility` (own recipes only) changes who can read it, omitted keeps it. */
export const NewRecipeVersion = z.object({ expectedVersion: z.int().nonnegative(), recipe: RecipeInput, visibility: OwnRecipeVisibility.optional() });
export type NewRecipeVersion = z.input<typeof NewRecipeVersion>;

/**
 * PUT /recipes/:id/visibility: the «Privata» switch of the recipe page. Own recipes only;
 * changes who reads the recipe without a new revision (the content does not change).
 */
export const RecipeVisibilityUpdate = z.object({ expectedVersion: z.int().nonnegative(), visibility: OwnRecipeVisibility });
export type RecipeVisibilityUpdate = z.input<typeof RecipeVisibilityUpdate>;

/**
 * `details` of a 409 DUPLICATE_RECIPE: the public recipe that already exists, same source page
 * (imports) or same title (own recipes made public).
 */
export const DuplicateRecipeDetails = z.object({ recipeId: Id, title: z.string() });
export type DuplicateRecipeDetails = z.infer<typeof DuplicateRecipeDetails>;

export const RecipeAttribution = z.object({
  sourceKey: z.string(),
  sourceName: z.string(),
  author: z.string().nullable(),
  url: z.string().nullable(),
});
export type RecipeAttribution = z.infer<typeof RecipeAttribution>;

/** Derived from data and source permissions on every read, never stored (spec §7.2). */
export const RecipeCapabilities = z.object({
  canScale: z.boolean(),
  canShowInstructions: z.boolean(),
  canShowImage: z.boolean(),
  canEdit: z.boolean(),
  canEstimateCost: z.boolean(),
});
export type RecipeCapabilities = z.infer<typeof RecipeCapabilities>;

export const RecipeSummary = z.object({
  id: Id,
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  visibility: RecipeVisibility,
  status: RecipeStatus,
  isOwn: z.boolean(),
  isFavorite: z.boolean(),
  attribution: RecipeAttribution,
  imageUrl: z.string().nullable(),
  imageAlt: z.string().nullable(),
  categories: z.array(Category),
  difficulty: Difficulty,
  times: RecipeTimes,
  yield: RecipeYield,
  ingredientCount: z.int().nonnegative(),
  /**
   * Against the signed-in person's allergies and avoided foods; null for guests
   * and without a profile. Shown as a «Contiene: …» badge, never hidden here.
   */
  dietary: DietaryCheck.nullable(),
});
export type RecipeSummary = z.infer<typeof RecipeSummary>;

export const RecipeVersionRef = z.object({ id: Id, revision: z.int().positive(), createdAt: Timestamp });
export type RecipeVersionRef = z.infer<typeof RecipeVersionRef>;

export const RecipeDetail = RecipeSummary.extend({
  /** Optimistic concurrency token of the recipe (not of the revision). */
  version: z.int().nonnegative(),
  currentVersion: RecipeVersionRef,
  /** The revision being shown; differs from currentVersion when an old one is requested. */
  shownVersion: RecipeVersionRef,
  versions: z.array(RecipeVersionRef),
  occasions: z.array(Occasion),
  attributes: z.array(Attribute),
  ingredients: z.array(IngredientLine),
  /** null when the source does not allow showing instructions: link the original instead. */
  steps: z.array(Step).nullable(),
  capabilities: RecipeCapabilities,
});
export type RecipeDetail = z.infer<typeof RecipeDetail>;

const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (v) => (v === undefined || v === "" ? [] : Array.isArray(v) ? v : String(v).split(",")),
    z.array(item).max(12),
  );

/** GET /recipes query: non-private filters only (spec §20.3, §13.1). */
export const RecipeListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  category: csv(Category),
  difficulty: csv(Difficulty.exclude(["unknown"])),
  occasion: csv(Occasion),
  attribute: csv(Attribute),
  maxTotalMinutes: z.coerce.number().int().positive().max(10_080).optional(),
  mine: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(48).default(24),
});
export type RecipeListQuery = z.infer<typeof RecipeListQuery>;

export const RecipeList = z.object({
  items: z.array(RecipeSummary),
  nextCursor: z.string().nullable(),
});
export type RecipeList = z.infer<typeof RecipeList>;

export const IngredientResolveRequest = z.object({
  names: z.array(z.string().trim().min(1).max(Limits.title)).min(1).max(RecipeLimits.ingredientLines),
});
export type IngredientResolveRequest = z.infer<typeof IngredientResolveRequest>;

/**
 * The matcher's answer for one name (docs/algoritmi/alimenti.md §6): inferred
 * only when certain; otherwise unresolved, with the candidates to pick from,
 * the proposal first and none selected (spec §19.3). The preview sends names
 * only, so words outside the name (the note, a can) count only on saving.
 */
export const IngredientResolution = z.object({
  name: z.string(),
  status: ResolutionStatus,
  ingredient: IngredientRef.nullable(),
  candidates: z.array(IngredientRef),
});
export type IngredientResolution = z.infer<typeof IngredientResolution>;

export const IngredientResolveResponse = z.object({ items: z.array(IngredientResolution) });
export type IngredientResolveResponse = z.infer<typeof IngredientResolveResponse>;

export const IngredientSuggestResponse = z.object({ items: z.array(IngredientRef) });
export type IngredientSuggestResponse = z.infer<typeof IngredientSuggestResponse>;

export const CATEGORY_LABELS: Record<Category, string> = {
  antipasti: "Antipasti",
  primi: "Primi",
  secondi: "Secondi",
  contorni: "Contorni",
  piatti_unici: "Piatti unici",
  dolci: "Dolci",
  colazioni_merende: "Colazioni e merende",
  aperitivi_snack: "Aperitivi e snack",
};

export const OCCASION_LABELS: Record<Occasion, string> = {
  tutti_i_giorni: "Tutti i giorni",
  cena_in_coppia: "Cena in coppia",
  amici: "Con gli amici",
  natale: "Natale",
  capodanno: "Capodanno",
  pasqua: "Pasqua",
  halloween: "Halloween",
  san_valentino: "San Valentino",
  compleanno: "Compleanno",
  picnic: "Picnic",
};

export const ATTRIBUTE_LABELS: Record<Attribute, string> = {
  vegetariano: "Vegetariana",
  vegano: "Vegana",
  senza_cottura: "Senza cottura",
  preparabile_in_anticipo: "Si prepara in anticipo",
  una_pentola: "Una sola pentola",
  forno: "Forno",
  fornelli: "Fornelli",
  microonde: "Microonde",
  friggitrice_ad_aria: "Friggitrice ad aria",
  frullatore: "Frullatore",
};

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  very_easy: "Facilissima",
  easy: "Facile",
  medium: "Media",
  hard: "Impegnativa",
  unknown: "Non indicata",
};
