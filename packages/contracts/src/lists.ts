import { z } from "zod";
import { BarcodeText } from "./barcodes.ts";
import { IsoDate } from "./calendar.ts";
import { Ownership } from "./houses.ts";
import { DataSourceType, DecimalString, Id, Limits, Quantity, Timestamp } from "./primitives.ts";
import { Category } from "./recipes.ts";
import { ClientOperationId, RestockReason } from "./pantry.ts";
import { Freshness, OfferDay, PantryHolds, PriceAttribution, ProductChoice, QuoteRecipeInput, SalesContext, SufficiencyConfirmation, Unmeasured } from "./pricing.ts";
import { FreeEntry, LIST_HAND_RECIPES, LIST_PLAN_MEALS, ListCalendar, SelectionMeal } from "./week-shopping.ts";

/**
 * Indicative departments (spec §15.2): editable, not a map of the store. Listed in shop order,
 * which is also the order of a list's groups. Bread, drinks and spices arrived with the catalogue
 * (docs/algoritmi/alimenti.md §7.3, decision 6): their place in the order is editorial, and
 * ordering them like one's own supermarket will come later, per person.
 */
export const Department = z.enum([
  "ortofrutta",
  "pane_forno",
  "carne_pesce",
  "latticini_uova",
  "dispensa",
  "spezie_condimenti",
  "bevande",
  "surgelati",
  "altro",
]);
export type Department = z.infer<typeof Department>;

export const DEPARTMENT_LABELS: Record<Department, string> = {
  ortofrutta: "Ortofrutta",
  pane_forno: "Pane e forno",
  carne_pesce: "Carne e pesce",
  latticini_uova: "Latticini e uova",
  dispensa: "Dispensa",
  spezie_condimenti: "Spezie e condimenti",
  bevande: "Bevande",
  surgelati: "Surgelati",
  altro: "Altro",
};

export const DEPARTMENT_ORDER: readonly Department[] = Department.options;

/** Why a list row cannot be fully determined (spec §15.1). */
export const ItemUncertainty = z.enum([
  "quantity_unknown",
  "pantry_quantity_unknown",
  "unit_not_convertible",
  "ingredient_unresolved",
  "no_product",
  /** As in `UnresolvedReason`: linked products exist, the chain's price list never had one. */
  "not_in_store",
  "missing_price",
  "unavailable",
  "variable_weight",
  "indicative_source",
  /** The recipe counts packages («1 rotolo»): we take the shop's as the same. */
  "package_assumed",
  "no_store",
  /** Nothing missing in the price: the package of another row is enough for both. */
  "in_other_package",
]);
export type ItemUncertainty = z.infer<typeof ItemUncertainty>;

export const ItemProduct = z.object({
  productId: Id,
  name: z.string(),
  brand: z.string().nullable(),
  packageLabel: z.string(),
  packages: z.int().positive(),
  purchased: Quantity,
  /** null: not known (a «una confezione basta» need). */
  leftover: Quantity.nullable(),
  /** null when indicative (variable weight, or an indicative source). */
  costCents: z.int().nonnegative().nullable(),
  estimatedCostCents: z.int().nonnegative(),
  observedAt: Timestamp,
  sourceType: DataSourceType,
  fresh: z.boolean(),
  /** Credit for a price from a real provider (ODbL); absent or null for manual and demo prices. */
  attribution: PriceAttribution.nullable().optional(),
  choice: ProductChoice.optional(),
  offerDay: OfferDay.optional(),
  /**
   * What it is, when it is not the food of the row: the shop has none of that one (spesa.md §5.6).
   * `requirementId`: the need it stands in for; missing when the row has only one.
   */
  substitutes: z.array(z.object({ requirementId: z.string().optional(), ingredientId: Id, name: z.string() })).optional(),
  /** The same for a food one buys as another, always: the eggs of a row of yolks (alimenti.md §5.4). */
  boughtAs: z.array(z.object({ requirementId: z.string().optional(), ingredientId: Id })).optional(),
});
export type ItemProduct = z.infer<typeof ItemProduct>;

/** One of the products a row could be, for the need of that row. */
export const ProductOption = ItemProduct.omit({ choice: true }).extend({
  /** Of the package's usable content; null for a price nobody can compare. */
  unitPrice: z.object({ cents: z.int().nonnegative(), per: z.enum(["kg", "l", "pz"]) }).nullable(),
});
export type ProductOption = z.infer<typeof ProductOption>;

export const ItemRecipeRef = z.object({
  recipeId: Id,
  title: z.string(),
  /**
   * The recipe doesn't say for how many it is («400», «una teglia»): its doses here are the
   * written ones, whatever people the meal has (docs/decisions.md, «Lista: dosi scritte e pezzi interi»).
   * Missing on every other recipe, and from an older server.
   */
  asWritten: z.literal(true).optional(),
});
export type ItemRecipeRef = z.infer<typeof ItemRecipeRef>;

/**
 * How far the pantry goes for one need of a row, when that decides nothing by itself: a later
 * recalculation compares, to know whether the pantry has less than when someone looked (spesa.md §8.1).
 */
export const PantryGap = z.object({
  requirementId: z.string(),
  /** What the amounts known in the pantry don't reach; null when only q.b. */
  uncovered: Quantity.nullable(),
  holds: PantryHolds,
});
export type PantryGap = z.infer<typeof PantryGap>;

/** «C'è» or «Da comprare», for what the pantry has without anyone knowing if it is enough. */
export const PantryAnswer = z.enum(["have", "buy"]);
export type PantryAnswer = z.infer<typeof PantryAnswer>;

/** The question of a row the pantry may cover (docs/algoritmi/spesa.md §4.3), and its answer. */
export const ItemPantryCheck = z.object({
  /** No amount to compare, or no date and older than the food usually lasts. */
  reason: z.enum(["unknown_quantity", "past_usual_life"]),
  /** What the row becomes with «Da comprare». */
  ifBought: z.object({
    missing: Quantity.nullable(),
    product: ItemProduct.nullable(),
    uncertainty: ItemUncertainty.nullable(),
    /** With `in_other_package`: the key of the row whose package is enough for this one too. */
    inPackageOf: z.string().optional(),
  }),
  /** Missing until someone answers. */
  answer: PantryAnswer.optional(),
  /** The need it was given for: a bigger one asks again. */
  answeredFor: Quantity.nullable().optional(),
});
export type ItemPantryCheck = z.infer<typeof ItemPantryCheck>;

/**
 * Structured content of a recipe row as the server computed it. Manual rows
 * never carry one: "tovaglioli" is not reinterpreted (spec §15.1).
 */
export const ProposedItem = z.object({
  /** Stable aggregation key: the engine requirement ids it covers. */
  key: z.string(),
  requirementIds: z.array(z.string()),
  ingredientId: Id.nullable(),
  name: z.string(),
  department: Department,
  /** Total need in base units; null when only q.b. */
  required: Quantity.nullable(),
  /** Still to buy after the pantry; null when not determinable. */
  missing: Quantity.nullable(),
  hasUnknownPart: z.boolean(),
  unmeasured: Unmeasured.optional(),
  gaps: z.array(PantryGap).optional(),
  product: ItemProduct.nullable(),
  uncertainty: ItemUncertainty.nullable(),
  recipes: z.array(ItemRecipeRef),
  /**
   * A need counted in pieces that every recipe writes in one word of its own («spicchio», «foglia»):
   * that word, and how many pieces one is (aglio: 1 spicchio = 0.1 teste). The page shows the need
   * in it, rounded up to whole ones; `required` stays exact for the costs. Missing otherwise, and
   * from an older server.
   */
  countUnit: z.object({ unit: z.string(), pieces: DecimalString }).optional(),
  /**
   * In a list with a calendar: the day (Rome) from which its meals were counted here. Meals gone by
   * since then ate what was bought for this row, those of before did not (spesa.md §8.1).
   */
  countedFrom: IsoDate.optional(),
  pantryCheck: ItemPantryCheck.optional(),
  /**
   * What was at home of this food and is kept for meals before the shopping (spesa.md §4.4), already out
   * of `missing`. Ids only: `ListCalendar.reserved` says which meals they are, to who may see them.
   */
  reserved: z.array(z.object({ mealId: Id, quantity: Quantity })).optional(),
  /**
   * «Togli dalla lista»: a recipe asks for it, and who shops doesn't want it here. It stays away through every
   * recalculation, until it is put back or ticked. Only on rows written in a list, never in a proposal.
   */
  removed: z.literal(true).optional(),
});
export type ProposedItem = z.infer<typeof ProposedItem>;

export const ItemState = z.enum(["needed", "not_needed"]);
export type ItemState = z.infer<typeof ItemState>;

/**
 * Who ticked or added a row of a house list («spuntata da Giulia»). `name` is
 * null when the account no longer exists; `inHouse` is false once they left.
 */
export const ItemAuthor = z.object({ name: z.string().nullable(), inHouse: z.boolean() });
export type ItemAuthor = z.infer<typeof ItemAuthor>;

/** «Cambia prodotto» of one row (docs/algoritmi/spesa.md A.4). */
export const ItemProducts = z.object({
  /** Cheapest first. */
  options: z.array(ProductOption),
  /** The choice remembered for this food, by whoever owns the list; null: always the cheapest. */
  chosen: z
    .object({
      /** Null when it was made in another chain: here only its brand counts. */
      productId: Id.nullable(),
      /** In a house list, who made it; null when they are gone, or in a list of one's own. */
      by: ItemAuthor.nullable(),
    })
    .nullable(),
});
export type ItemProducts = z.infer<typeof ItemProducts>;

export const ProductChoiceRequest = z.object({ productId: Id });
export type ProductChoiceRequest = z.infer<typeof ProductChoiceRequest>;

/**
 * A row proposed by «Da ricomprare» when the list was made (docs/algoritmi/frigo.md §8.2): why,
 * as it was then. It is not recomputed: the pantry keeps changing, the list is what you buy.
 */
export const ItemRestock = z.object({
  /** «looked»: added by hand from «Dai un'occhiata prima di uscire» (`LastLook`), not proposed. */
  reason: z.enum([...RestockReason.options, "looked"]),
  recorded: Quantity.nullable(),
  threshold: Quantity.nullable(),
});
export type ItemRestock = z.infer<typeof ItemRestock>;

/**
 * «Dai un'occhiata prima di uscire» (docs/decisions.md): the staples of the list's pantry that
 * still result there and are in no list, for whoever is about to go. Only facts: when each came
 * in last, oldest first, and null where nothing says it. Never an estimate of what is left.
 */
export const LastLook = z.object({
  items: z.array(
    z.object({
      ingredient: z.object({ id: Id, name: z.string() }),
      /** «added»: put in the pantry by hand, so when it was bought isn't known. */
      last: z.object({ on: z.string(), as: z.enum(["bought", "added"]) }).nullable(),
    }),
  ),
});
export type LastLook = z.infer<typeof LastLook>;

/** An ingredient a purchase can go into a pantry as. */
export const PantryFood = z.object({ ingredientId: Id, name: z.string() });
export type PantryFood = z.infer<typeof PantryFood>;

/** The recipe of the list a row written by hand is for («patatine» for «Aperitivo»). */
export const ManualItemRecipe = z.object({ recipeId: Id, title: z.string() });
export type ManualItemRecipe = z.infer<typeof ManualItemRecipe>;

export const ShoppingItem = z.object({
  id: Id,
  /** «restock»: a staple of the list's pantry to buy again (frigo.md §8.2), not a recipe's need. */
  origin: z.enum(["recipe", "manual", "restock"]),
  /**
   * Recipe rows, and restock rows: the ingredient, its department and how much to buy, in the
   * same shape (no recipes, no requirement ids, no product yet). Manual rows never carry one.
   */
  content: ProposedItem.nullable(),
  /** Restock rows only. */
  restock: ItemRestock.nullable(),
  /** Display name: the ingredient for recipe rows, the text for manual rows. */
  name: z.string(),
  /** Free quantity text of a manual row ("2 pacchi"). */
  quantityText: z.string().nullable(),
  /**
   * Manual rows only: the recipe somebody said it is for. It may have left the list since. It only says
   * where the row is shown: it never enters the recipe or its doses. Missing on every other row, and from an older server.
   */
  forRecipe: ManualItemRecipe.nullable().optional(),
  department: Department,
  note: z.string().nullable(),
  checked: z.boolean(),
  checkedAt: Timestamp.nullable(),
  /** Counts ticks only; ticks never move `version` (docs/algoritmi/condivisione.md §10.1). */
  checkVersion: z.int().nonnegative(),
  /**
   * House lists only: who changed the tick last, ticking it (`checked`) or taking
   * the tick away, so an offline conflict can say «Giulia ha tolto la spunta» (§10.3).
   */
  checkedBy: ItemAuthor.nullable(),
  /** House lists only: who added this manual row. */
  addedBy: ItemAuthor.nullable(),
  /** "Già acquistato, non più necessario" (spec §15.3). */
  state: ItemState,
  /** Bought already, but the need grew by this much (spec §15.3). */
  topUp: Quantity.nullable(),
  /** Bought already, and whether it is enough for the meals of now is not known (spesa.md §8.1). Missing from an older server. */
  toCheck: z.boolean().optional(),
  /** Only with a top-up: what was bought before it already went into a pantry, so only the top-up is left to add. */
  boughtInPantry: z.boolean().optional(),
  /** Optional purchase facts: never a silent correction of a price source (spec §15.2). */
  paidCents: z.int().nonnegative().nullable(),
  /**
   * Already in a pantry through «Aggiungi gli acquisti alla dispensa» (docs/algoritmi/frigo.md
   * §4.1): a row goes in once, whoever presses next. `by` only in a house list, like `checkedBy`.
   */
  addedToPantry: z.object({ at: Timestamp, by: ItemAuthor.nullable() }).nullable(),
  /**
   * What the row can go into a pantry as, when its own ingredient doesn't say it (spesa.md §5.5): one
   * product bought for several («tuorlo, uovo»), the one to propose first; or a product that is
   * another food (eggs for yolks, a substitute), that one alone. Empty when a row of several doesn't
   * say them any more. Missing on every other row, and from an older server.
   */
  pantryFoods: z.array(PantryFood).optional(),
  version: z.int().nonnegative(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type ShoppingItem = z.infer<typeof ShoppingItem>;

export const ListSelection = z.object({
  recipeId: Id.nullable(),
  recipeVersionId: Id.nullable(),
  title: z.string(),
  input: QuoteRecipeInput.extend({}),
  /** Yield kind of the recipe, so the client knows what the target means. */
  yieldKind: z.enum(["servings", "pieces", "weight", "unknown"]),
  originalYield: z.string().nullable(),
  /** The calendar meal it is for (calendario.md §8); null when added by hand, missing from an older server. */
  meal: SelectionMeal.nullable().optional(),
});
export type ListSelection = z.infer<typeof ListSelection>;

export const ListTotals = z.object({
  /** Sum of determined row costs still to buy; null when no store. */
  knownCents: z.int().nonnegative().nullable(),
  /** Rows to buy without a determined cost. */
  undeterminedRows: z.int().nonnegative(),
  /** Determined and indicative row costs together; null when no store. Missing from an older server. */
  estimatedCents: z.int().nonnegative().nullable().optional(),
  /** Rows to buy with no price at all, not even an indicative one. Missing from an older server. */
  unpricedRows: z.int().nonnegative().optional(),
  complete: z.boolean(),
});
export type ListTotals = z.infer<typeof ListTotals>;

/**
 * A recipe a list was made from, enough for a small card (photo or drawing, title, link). Only
 * the recipes the owner can still open: a deleted one or one no longer visible stays only in
 * `recipeTitles`. The photo follows the source's permissions, like everywhere else.
 */
export const ListRecipeRef = z.object({
  id: Id,
  slug: z.string(),
  title: z.string(),
  imageUrl: z.string().nullable(),
  imageAlt: z.string().nullable(),
  categories: z.array(Category),
});
export type ListRecipeRef = z.infer<typeof ListRecipeRef>;

export const ShoppingListSummary = z.object({
  id: Id,
  name: z.string(),
  /** Mine or a house's (docs/algoritmi/condivisione.md §4). */
  owner: Ownership,
  /**
   * Deleting for good: one's own lists; a house's only for who manages the
   * house or created it. Everyone else archives (§6.1).
   */
  canDelete: z.boolean(),
  status: z.enum(["active", "archived"]),
  recipeTitles: z.array(z.string()),
  /** In the list's order (docs/decisions.md «La ricetta di oggi»: the home shows them beside the list). */
  recipes: z.array(ListRecipeRef),
  /** First and last day of the calendar the list was made from; null for a list made by hand. Optional for pages of before. */
  days: z.object({ from: IsoDate, to: IsoDate }).nullable().optional(),
  itemCount: z.int().nonnegative(),
  checkedCount: z.int().nonnegative(),
  version: z.int().nonnegative(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type ShoppingListSummary = z.infer<typeof ShoppingListSummary>;

/** What changed when the list computed itself again (docs/decisions.md, «La lista si ricalcola da sola»): counts of rows. */
export const AutoChange = z.object({
  added: z.int().nonnegative(),
  changed: z.int().nonnegative(),
  removed: z.int().nonnegative(),
  /** Ticked rows that now need more: they stay ticked and say how much is missing («da integrare»). */
  more: z.int().nonnegative(),
  /** The recipes or meals changed too (the calendar, a new version of a recipe). */
  recipes: z.boolean(),
  /** The same rows by name, for who wants to know which. Missing in what was kept before 24/12/2026. */
  names: z.object({ added: z.array(z.string()), changed: z.array(z.string()), removed: z.array(z.string()), more: z.array(z.string()) }).optional(),
});
export type AutoChange = z.infer<typeof AutoChange>;

export const ShoppingList = ShoppingListSummary.extend({
  selections: z.array(ListSelection),
  items: z.array(ShoppingItem),
  /** Context of the last computation; the pantry itself is never exposed (spec §15.4). */
  context: z.object({
    salesContextId: Id.nullable(),
    storeName: z.string().nullable(),
    pantryId: Id.nullable(),
    pantryName: z.string().nullable(),
    /** The day of the shopping, for the offers; null when nobody said it, or once it is past: today. */
    shoppingDate: IsoDate.nullable().optional(),
    quoteId: Id.nullable(),
    computedAt: Timestamp,
    dataMode: DataSourceType.nullable(),
    /**
     * Whether the reader can use this store in a recalculation. A house list
     * shows the store another member chose; if it is their own, the reader
     * picks another one (§4).
     */
    storeUsable: z.boolean(),
  }),
  /**
   * Why the context changed without a recalculation: the pantry was of a house one left (§6.2),
   * or the list was brought into a house whose pantries do not include the one it was
   * computed with (§7.4). Either way the rows may lack what that pantry covered: recalculate.
   * `doses_changed`: rows computed before #209 (24/12/2026) with a bare number taken for people («400»).
   */
  notice: z.enum(["pantry_left_house", "pantry_not_in_house", "doses_changed"]).nullable(),
  /** Requirements fully covered by the pantry, for the "già in casa" note. */
  coveredByPantry: z.array(z.string()),
  totals: ListTotals,
  /** The last time the list changed by itself, and what changed; null if it never did. Optional for pages of before. */
  autoChange: z.object({ at: Timestamp, change: AutoChange }).nullable().optional(),
  /** The calendar the list comes from, with what changed there since (calendario.md §8.3). */
  calendar: ListCalendar.nullable().optional(),
  /** «Non nella spesa: sabato, pizza fuori» (spesa.md §3.1). */
  freeEntries: z.array(FreeEntry).optional(),
});
export type ShoppingList = z.infer<typeof ShoppingList>;

const listInputs = {
  recipes: z.array(QuoteRecipeInput).min(1).max(LIST_HAND_RECIPES),
  pantryId: Id.nullable().default(null),
  salesContextId: Id.nullable().default(null),
  loyaltyEligibility: z.boolean().default(false),
  sufficiencyConfirmations: z.array(SufficiencyConfirmation).max(80).default([]),
  /** The day of the shopping: the offers that count are those of that day. Missing in a recalculation: the list's. */
  shoppingDate: IsoDate.nullable().optional(),
};

/** POST /shopping-lists (Idempotency-Key). Unresolved quantities become rows "da completare". */
export const ShoppingListCreate = z.object({
  name: z.string().trim().min(1).max(Limits.title).nullable().default(null),
  ...listInputs,
  /**
   * Add «Da ricomprare» of the list's pantry (docs/algoritmi/frigo.md §8.2): the staples that are
   * finished, thrown away, missing or under their threshold, except those already in another
   * active list. Only at creation: a recalculation never adds or removes them.
   */
  restock: z.boolean().default(true),
});
export type ShoppingListCreate = z.input<typeof ShoppingListCreate>;

export const ShoppingListPatch = z.object({
  expectedVersion: z.int().nonnegative(),
  name: z.string().trim().min(1).max(Limits.title).optional(),
  status: z.enum(["active", "archived"]).optional(),
});
export type ShoppingListPatch = z.input<typeof ShoppingListPatch>;

const note = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .transform((v) => (v ? v : null));

export const ManualItemCreate = z.object({
  name: z.string().trim().min(1).max(Limits.title),
  quantityText: z
    .string()
    .trim()
    .max(40)
    .nullable()
    .default(null)
    .transform((v) => (v ? v : null)),
  department: Department.default("altro"),
  /** «Lo aggiungo come già preso»: written and ticked at once. */
  checked: z.boolean().default(false),
  /** A recipe of the list this is for; null or missing for none in particular. */
  recipeId: Id.nullable().optional(),
});
export type ManualItemCreate = z.input<typeof ManualItemCreate>;

/** In a list of one's own: with the code just scanned, kept only if `checked` (see `ListItemCheck`). */
export const ListManualItemCreate = ManualItemCreate.extend({ gtin: BarcodeText.optional() });
export type ListManualItemCreate = z.input<typeof ListManualItemCreate>;

export const ItemPatch = z.object({
  expectedVersion: z.int().nonnegative(),
  name: z.string().trim().min(1).max(Limits.title).optional(),
  quantityText: z.string().trim().max(40).nullable().optional(),
  department: Department.optional(),
  note: note.optional(),
  paidCents: z.int().nonnegative().max(10_000_000).nullable().optional(),
  /** «Basta così»: the answer to `toCheck`. */
  enough: z.literal(true).optional(),
  /** The answer to `content.pantryCheck`; it can be changed until the row is ticked. */
  pantryAnswer: PantryAnswer.optional(),
  /** Recipe rows only, not ticked: «Togli dalla lista», and «Rimetti». The others are deleted. */
  removed: z.boolean().optional(),
  /** Manual rows only: the recipe of the list it is for; null for none. */
  recipeId: Id.nullable().optional(),
});
export type ItemPatch = z.input<typeof ItemPatch>;

/** How much a row asked for, as the page showed it; `quantityText` for a manual row. */
export const ItemSeen = z.object({
  required: Quantity.nullable(),
  missing: Quantity.nullable(),
  hasUnknownPart: z.boolean(),
  /** «2 rotoli», with no amount: how many packages. Null when the row does not count them; missing from a page of before. */
  packages: DecimalString.nullable().optional(),
  quantityText: z.string().nullable(),
});
export type ItemSeen = z.infer<typeof ItemSeen>;

/** `details` of the 409 of a tick put on another amount: what the row asks for now. */
export const ItemSeenConflict = z.object({ now: ItemSeen });
export type ItemSeenConflict = z.infer<typeof ItemSeenConflict>;

/**
 * PUT .../check: the desired state, never a blind toggle (spec §15.2, AC-32).
 * Online, the last tick wins. A tick replayed from the offline queue carries
 * the tick counter seen before the first offline change: if someone else
 * ticked meanwhile, the server keeps their state and answers 409 CHECK_CONFLICT
 * (docs/algoritmi/condivisione.md §10.3, A.6).
 *
 * A tick also says how much the page asked for (`seen`): if the row asks for another amount now,
 * it answers 409 VERSION_CONFLICT with an `ItemSeenConflict`, and nothing is ticked. Not
 * retryable: only a person can say whether what they bought is enough. Taking a tick away needs
 * none, since it only makes the list ask again. Missing (a page of before): the tick counts for
 * the row as it is. An older server ignores it.
 */
export const ItemCheck = z.object({ checked: z.boolean(), expectedCheckVersion: z.int().nonnegative().optional(), seen: ItemSeen.optional() });
export type ItemCheck = z.infer<typeof ItemCheck>;

/**
 * The same, for the lists of accounts. `gtin` is the code of what was really taken: kept with the
 * tick in a personal list, gone with it, and never kept in a house's (docs/algoritmi/codice-a-barre.md
 * §6). A room's list doesn't take it at all.
 */
export const ListItemCheck = ItemCheck.extend({ gtin: BarcodeText.optional() });
export type ListItemCheck = z.infer<typeof ListItemCheck>;

/** POST .../scan-matches: which rows a scanned product is. `ingredientId`: the food proposed for it, or picked. */
export const ScanMatchesRequest = z.object({
  gtin: BarcodeText,
  ingredientId: Id.optional(),
});
export type ScanMatchesRequest = z.infer<typeof ScanMatchesRequest>;

/** Only ids, and nothing is ticked: the page has the rows, and maybe ticks not sent yet. */
export const ScanMatches = z.object({
  toBuy: z.array(Id),
  /** Rows of this product already ticked: «è già spuntata» is not «non è in lista». */
  taken: z.array(Id),
});
export type ScanMatches = z.infer<typeof ScanMatches>;

/**
 * POST /shopping-lists/:id/recalculate: the new full set of recipes and portions. `mealId` says
 * which of the list's calendar meals a recipe is for, null that it was added by hand; missing
 * (a page of before) the list finds it by recipe. A calendar list may end with no recipes, and
 * may hold more than ten: at most ten by hand, checked by the server. `releasedMealIds`: the meals
 * before the shopping that keep nothing aside (spesa.md §4.4); missing, those of the list.
 */
export const RecalculationRequest = z.object({
  ...listInputs,
  recipes: z.array(QuoteRecipeInput.extend({ mealId: Id.nullable().optional() })).max(LIST_PLAN_MEALS + LIST_HAND_RECIPES),
  releasedMealIds: z
    .array(Id)
    .max(LIST_PLAN_MEALS)
    .transform((v) => [...new Set(v)])
    .optional(),
});
export type RecalculationRequest = z.input<typeof RecalculationRequest>;

/** What is still to buy of a list, in one store (docs/algoritmi/spesa.md §6.3). */
export const StoreTotal = z.object({
  context: SalesContext,
  /** The store the list has now. */
  current: z.boolean(),
  rows: z.int().nonnegative(),
  unpricedRows: z.int().nonnegative(),
  /** Of the rows with a price; null when none has one, never zero. */
  estimatedCents: z.int().nonnegative().nullable(),
  /** False: at least one price is indicative («circa»). */
  exact: z.boolean(),
  freshness: Freshness,
  oldestObservedAt: Timestamp.nullable(),
  /** Credit for the prices from real providers (ODbL). */
  credits: z.array(PriceAttribution),
  /** From the store of the list, as the crow flies; null when one of the two places is not known. */
  distanceMeters: z.int().nonnegative().nullable(),
});
export type StoreTotal = z.infer<typeof StoreTotal>;

/** «Proponimi due negozi» (docs/algoritmi/spesa.md §7.2). PUT /me/two-stores saves it for the person. */
export const TwoStoresPolicy = z.strictObject({
  enabled: z.boolean(),
  /** 0: any saving. */
  minSavingCents: z.int().min(0).max(100_00),
  maxDistanceMeters: z.int().min(100).max(20_000),
});
export type TwoStoresPolicy = z.infer<typeof TwoStoresPolicy>;
export const TWO_STORES_DEFAULT: TwoStoresPolicy = { enabled: true, minSavingCents: 500, maxDistanceMeters: 1000 };

/** What to buy where, when two near stores cost enough less than the best one alone. */
export const StoreSplit = z.object({
  savingCents: z.int().positive(),
  distanceMeters: z.int().nonnegative(),
  /** The best store alone, the one the saving is measured against. */
  bestContextId: Id,
  parts: z.array(z.object({ contextId: Id, totalCents: z.int().nonnegative(), rows: z.array(z.string()).min(1) })).length(2),
});
export type StoreSplit = z.infer<typeof StoreSplit>;

/** GET /shopping-lists/:id/stores: the same list in the stores that have its foods, the best first. */
export const StoreComparison = z.object({
  /** Physical stores, then online ones: what a delivery costs is not known, so the two are never compared. */
  stores: z.array(StoreTotal),
  /** Rows left out in every store: maybe they are at home, and nobody has said yet. */
  toCheck: z.int().nonnegative(),
  /** Null: not worth it, or not sure enough to say. */
  split: StoreSplit.nullable(),
  twoStores: TwoStoresPolicy,
  /** Rows without a price in the store of the list, and the physical store where it is lowest (§7.3). */
  elsewhere: z.array(z.object({ name: z.string(), contextId: Id, estimatedCents: z.int().nonnegative(), exact: z.boolean() })),
});
export type StoreComparison = z.infer<typeof StoreComparison>;

export const RecalculationChange = z.object({
  /**
   * `to_check`: bought, and how much is there is not known, so neither is what is missing (never zero).
   * `top_up_done`: there was something to top up (`before`), and now there is not.
   */
  kind: z.enum(["add", "update", "top_up", "top_up_done", "to_check", "not_needed", "remove", "unchanged_checked"]),
  itemId: Id.nullable(),
  name: z.string(),
  before: Quantity.nullable(),
  after: Quantity.nullable(),
  /** `update` only: the price of the row, when it changes. Null: it had, or has, none. `indicative`: one of the two is («circa»). */
  cost: z.object({ beforeCents: z.int().nonnegative().nullable(), afterCents: z.int().nonnegative().nullable(), indicative: z.literal(true).optional() }).optional(),
});
export type RecalculationChange = z.infer<typeof RecalculationChange>;

/** A row, ticked or not, whose price moved since the list was computed (docs/algoritmi/spesa.md A.9). Null: it had, or has, none. */
export const ListPriceChange = z.object({
  itemId: Id,
  name: z.string(),
  beforeCents: z.int().nonnegative().nullable(),
  afterCents: z.int().nonnegative().nullable(),
  /** One of the two is «circa». */
  indicative: z.literal(true).optional(),
  /** The one to buy now, when it is another. The price can be the same. */
  product: z.string().optional(),
});
export type ListPriceChange = z.infer<typeof ListPriceChange>;

/** Read only: the list keeps its prices until «Aggiorna i prezzi». */
export const ListPrices = z.object({ version: z.int().nonnegative(), changes: z.array(ListPriceChange) });
export type ListPrices = z.infer<typeof ListPrices>;

export const UpdateListPrices = z.object({ expectedVersion: z.int().nonnegative() });
export type UpdateListPrices = z.infer<typeof UpdateListPrices>;

/** «La dispensa è cambiata» (docs/algoritmi/spesa.md §8): how many rows would ask for something else. Read only. */
export const ListPantryChange = z.object({ version: z.int().nonnegative(), rows: z.int().nonnegative() });
export type ListPantryChange = z.infer<typeof ListPantryChange>;

/** Immutable server preview (spec §15.3). Only its id is accepted when applying. */
export const Recalculation = z.object({
  recalculationId: Id,
  listId: Id,
  baseListVersion: z.int().nonnegative(),
  expiresAt: Timestamp,
  quoteId: Id.nullable(),
  changes: z.array(RecalculationChange),
  manualKept: z.int().nonnegative(),
  selections: z.array(z.object({ title: z.string(), targetYield: z.string().nullable() })),
});
export type Recalculation = z.infer<typeof Recalculation>;

export const ApplyRecalculation = z.object({
  recalculationId: Id,
  expectedVersion: z.int().nonnegative(),
});
export type ApplyRecalculation = z.infer<typeof ApplyRecalculation>;

/** One row of «Aggiungi gli acquisti alla dispensa»: what was really bought (frigo.md §4.1). */
export const ListPurchaseLine = z.object({
  itemId: Id,
  /** null: «non so quanto», a lot of unknown quantity; never zero (spec §10.2). */
  quantity: Quantity.nullable(),
  /** A date written by the person, e.g. the one printed on the package. */
  expiresOn: z.iso.date().nullable().default(null),
  /**
   * Which of the row's ingredients goes in, when it was bought for several (`pantryFoods`): one of
   * them, or the answer is 422. No default: a line without it stays as an older browser sent it, so
   * its retry is still the same request.
   */
  ingredientId: Id.optional(),
});
export type ListPurchaseLine = z.input<typeof ListPurchaseLine>;

/**
 * POST /shopping-lists/:id/purchases (frigo.md §4.1, A.6; spesa.md §5.5): the rows chosen go
 * into one pantry the list may use, as one purchase event. Rows already added are skipped,
 * so two people pressing at once add them once; the operation id makes a retry a replay.
 */
export const ListPurchasesCreate = z.object({
  operationId: ClientOperationId,
  pantryId: Id,
  lines: z
    .array(ListPurchaseLine)
    .min(1)
    .max(150)
    .refine((a) => new Set(a.map((x) => x.itemId)).size === a.length, "Ogni riga una volta sola")
    .refine((a) => a.every((x) => x.quantity === null || Number(x.quantity.value) > 0), "Le quantità devono essere positive"),
});
export type ListPurchasesCreate = z.input<typeof ListPurchasesCreate>;

export const ListPurchasesResult = z.object({
  /** null when every row was already in a pantry: nothing was recorded. */
  eventId: Id.nullable(),
  operationId: z.string(),
  replayed: z.boolean(),
  pantryId: Id,
  /** Rows this request put in the pantry. */
  added: z.array(Id),
  /** Rows someone had already added (another phone, another member): skipped. */
  alreadyAdded: z.array(Id),
  list: ShoppingList,
});
export type ListPurchasesResult = z.infer<typeof ListPurchasesResult>;
