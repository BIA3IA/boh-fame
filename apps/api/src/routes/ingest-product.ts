import { type IngestProductsBody } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { cleanProductText, type ProductInput } from "@boh/domain";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { packageLabel } from "../pricing/package-label.ts";

/** What the two bulk loads say of a product, with a store's price (ingest.ts) or a chain's (ingest-chains.ts). */
export type LoadedProduct = Pick<
  z.output<typeof IngestProductsBody>["products"][number],
  "gtin" | "name" | "brand" | "category" | "packageQuantity" | "usableQuantity" | "multipackCount" | "variableWeight"
>;

/**
 * The columns of a loaded product. `attributes` is for a row that exists: a new one starts with the category alone.
 * Name and brand are made readable first: lists send «S. &amp; C.» (docs/decisions.md, «Nomi dei prodotti leggibili»).
 */
export function loadedProductValues(loaded: LoadedProduct) {
  const p = cleanProductText(loaded);
  const usable = p.usableQuantity ?? p.packageQuantity;
  return {
    gtin: p.gtin,
    name: p.name,
    // Like every optional field, what this load doesn't say is forgotten: no earlier brand stays.
    brand: p.brand ?? null,
    noBrand: p.brand === null,
    packageLabel: packageLabel(p),
    netQuantity: p.packageQuantity.value,
    netUnit: p.packageQuantity.unit,
    drainedQuantity: p.usableQuantity?.value ?? null,
    drainedUnit: p.usableQuantity?.unit ?? null,
    usableQuantity: usable.value,
    usableUnit: usable.unit,
    multipackCount: p.multipackCount,
    variableWeight: p.variableWeight,
    // Beside the match mark, which stays: a product that exists already keeps the rest.
    attributes: sql`${s.products.attributes} || ${JSON.stringify({ category: p.category })}::jsonb`,
  };
}

export function matcherInput(loaded: LoadedProduct): ProductInput {
  const p = cleanProductText(loaded);
  return {
    name: p.name,
    brand: p.brand,
    amount: Number(p.packageQuantity.value),
    unit: p.packageQuantity.unit,
    multipack: p.multipackCount,
    variableWeight: p.variableWeight,
    category: p.category,
  };
}
