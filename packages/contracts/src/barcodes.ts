import { z } from "zod";
import { Allergen } from "./dietary.ts";
import { PriceObservation, SourceAttribution } from "./pricing.ts";
import { Id, Quantity, Timestamp } from "./primitives.ts";

/**
 * What a barcode is, for the person who scanned it (docs/algoritmi/codice-a-barre.md, §3–§5 and D).
 * The code always travels in the body: paths are written in the request log, bodies are not.
 */

/** As read or typed: the server takes spaces and hyphens away, and checks the last digit. */
export const BarcodeText = z.string().trim().min(1).max(20);
/** What the camera says it read. Typed by hand, it is missing. */
export const BarcodeFormat = z.enum(["ean_13", "ean_8", "upc_a", "upc_e"]);

// POST /barcode-lookups
export const BarcodeLookupRequest = z.object({
  code: BarcodeText,
  format: BarcodeFormat.optional(),
  /** The chosen shop: for its prices, and for the codes its chain prints itself. */
  salesContextId: Id.optional(),
});
export type BarcodeLookupRequest = z.input<typeof BarcodeLookupRequest>;

/** What a label declares. An empty list means nobody wrote any there, never «senza». */
export const DeclaredAllergens = z.object({
  contains: z.array(Allergen),
  mayContain: z.array(Allergen),
  /** Something is written there that we can't read: it may be any allergen, so it is «da controllare». */
  incomplete: z.boolean(),
});
export type DeclaredAllergens = z.infer<typeof DeclaredAllergens>;

/** Whose data it is: typed or added by you, reviewed by us, read with a price, or Open Food Facts. */
export const BarcodeProductSource = z.enum(["yours", "reviewed", "price_source", "open_food_facts"]);

export const BarcodeProduct = z.object({
  /** Only when it is a row of `products` (ours, or of a price source). */
  productId: Id.nullable(),
  name: z.string(),
  brand: z.string().nullable(),
  packageLabel: z.string().nullable(),
  /** The whole package. Null when nobody said it in a way we can read: it is asked, never guessed. */
  netQuantity: Quantity.nullable(),
  source: BarcodeProductSource,
  providerKey: z.string().nullable(),
  /** For Open Food Facts: the text, the ODbL licence and the product's own page. */
  attribution: SourceAttribution.nullable(),
  /** Null: nobody told us, so it is «da controllare». */
  declaredAllergens: DeclaredAllergens.nullable(),
  /** Allergens are Open Food Facts' even when the product comes from somewhere else. */
  allergensAttribution: SourceAttribution.nullable(),
  /** When a source outside gave it. */
  fetchedAt: Timestamp.nullable(),
});
export type BarcodeProduct = z.infer<typeof BarcodeProduct>;

const NamedFood = z.object({ ingredientId: Id, name: z.string() });

export const BarcodeFoodAnswer = z.object({
  proposal: NamedFood.extend({ reason: z.enum(["your_choice", "reviewed", "category", "name"]) }).nullable(),
  /** False: you said «Non è un alimento». Null: nobody knows yet. */
  isFood: z.boolean().nullable(),
  /** True until the person has chosen for this code. */
  needsConfirmation: z.boolean(),
  allergenWarning: z
    .object({
      /** On the label. With `ingredientName`, those that food does not have: it is not proposed, and can't be saved. */
      allergens: z.array(Allergen),
      /** The label's traces: said, but they never stop a food. */
      mayContain: z.array(Allergen),
      /** As in `DeclaredAllergens`: any food must be checked against the label, and confirmed every time. */
      incomplete: z.boolean(),
      /** Null: the warning is about the product, not about one food. */
      ingredientName: z.string().nullable(),
      attribution: SourceAttribution,
    })
    .nullable(),
  candidates: z.array(NamedFood).max(3),
});
export type BarcodeFoodAnswer = z.infer<typeof BarcodeFoodAnswer>;

export const BarcodeLookup = z.object({
  /** The single form of the code; what was typed, when it isn't one. */
  code: z.string(),
  /** Null when `invalid`. */
  kind: z.enum(["gtin", "store_internal", "not_food"]).nullable(),
  /** `source_unavailable`: Open Food Facts can't be asked now; the rest is what we know ourselves. */
  outcome: z.enum(["found", "not_found", "invalid", "source_unavailable"]),
  product: BarcodeProduct.nullable(),
  food: BarcodeFoodAnswer,
  prices: z.array(
    z.object({
      observation: PriceObservation,
      /** Another package than the one we know: a warning, and out of the sums. */
      packageMismatch: z.boolean(),
    }),
  ),
});
export type BarcodeLookup = z.infer<typeof BarcodeLookup>;

// PUT /barcode-foods
export const BarcodeFoodPut = z
  .object({
    code: BarcodeText,
    format: BarcodeFormat.optional(),
    ingredientId: Id.optional(),
    /** «Non è un alimento». */
    isFood: z.literal(false).optional(),
    /** Your own words for a code nobody knows: absent leaves what is there, null empties it. */
    name: z.string().trim().min(1, "Scrivi il nome").max(160).nullable().optional(),
    brand: z.string().trim().min(1).max(80).nullable().optional(),
    quantity: Quantity.refine((q) => Number(q.value) > 0, { path: ["value"], message: "Scrivi una quantità maggiore di zero" }).nullable().optional(),
    /** Needed for the codes a chain prints itself: they are kept for that chain only. */
    salesContextId: Id.optional(),
  })
  .refine((b) => (b.ingredientId !== undefined) !== (b.isFood !== undefined), {
    path: ["ingredientId"],
    message: "Scegli un alimento, oppure «Non è un alimento»",
  });
export type BarcodeFoodPut = z.input<typeof BarcodeFoodPut>;

/** Your own row for a code, as it is now. */
export const BarcodeFood = z.object({
  code: z.string(),
  isFood: z.boolean(),
  ingredient: NamedFood.nullable(),
  name: z.string().nullable(),
  brand: z.string().nullable(),
  quantity: Quantity.nullable(),
  updatedAt: Timestamp,
});
export type BarcodeFood = z.infer<typeof BarcodeFood>;

/** The same food chosen by two people or more: never who, nor the names they typed. */
export const BarcodeProposal = z.object({
  code: z.string(),
  ingredient: NamedFood,
  userCount: z.int().min(2),
  latestAt: Timestamp,
  /** What everybody is proposed today, and approving replaces. Null: nothing yet. */
  current: z.object({ isFood: z.boolean(), ingredient: NamedFood.nullable() }).nullable(),
  /** What other people chose for the same code. With `isFood` and no `ingredient`: foods of their own, not named. */
  others: z.array(z.object({ isFood: z.boolean(), ingredient: NamedFood.nullable(), userCount: z.int().positive() })),
});
export type BarcodeProposal = z.infer<typeof BarcodeProposal>;
export const BarcodeProposals = z.object({ items: z.array(BarcodeProposal), total: z.int().nonnegative() });
export type BarcodeProposals = z.infer<typeof BarcodeProposals>;

// POST /operator/catalog/barcode-proposals/approve
export const BarcodeProposalApprove = z.object({ code: BarcodeText, ingredientId: Id });
export type BarcodeProposalApprove = z.input<typeof BarcodeProposalApprove>;

/** Who to credit for a product read by its code; the link is the product's own page. */
export const openFoodFactsAttribution = (gtin: string): SourceAttribution => ({
  providerKey: "open-food-facts",
  label: "Open Food Facts",
  licence: "ODbL",
  url: `https://world.openfoodfacts.org/product/${gtin}`,
});
