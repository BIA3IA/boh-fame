import { schema as s, ingredientOrMergedInto, loadEffectiveIngredients, type Database, type Tx } from "@boh/db";
import type { ProductPreference } from "@boh/domain";
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { ContextRow } from "./visibility.ts";

type Db = Database | Tx;

/** Whose choices: a person's for what is theirs, a house's for its lists (docs/algoritmi/spesa.md A.4). */
export type PreferenceOwner = { principalId: string } | { houseId: string };

export const preferencesOf = (owner: PreferenceOwner): SQL =>
  "houseId" in owner ? eq(s.productPreferences.houseId, owner.houseId) : eq(s.productPreferences.ownerPrincipalId, owner.principalId);

/** A choice counts in the whole chain; in a store of no chain, only there. Null: a place that is neither. */
export function preferencePlace(ctx: ContextRow): { retailerId: string | null; storeId: string | null } | null {
  if (!ctx.store) return null;
  return ctx.store.retailerId ? { retailerId: ctx.store.retailerId, storeId: null } : { retailerId: null, storeId: ctx.store.id };
}

export interface StoredChoice {
  /** Null when no choice was made in this chain. */
  productId: string | null;
  brand: string | null;
  chosenBy: string | null;
}

/**
 * The choices for some foods as they count in one store: the product chosen in its chain, and the
 * brand of the last product chosen anywhere. Those left on a food merged into one of these count for it.
 */
export async function loadChoices(db: Db, owner: PreferenceOwner, ctx: ContextRow, ingredientIds: readonly string[], reader: string): Promise<Map<string, StoredChoice>> {
  const out = new Map<string, StoredChoice>();
  if (ingredientIds.length === 0) return out;
  const rows = await db
    .select({ choice: s.productPreferences, brand: s.products.brand })
    .from(s.productPreferences)
    .innerJoin(s.products, eq(s.products.id, s.productPreferences.productId))
    .where(and(preferencesOf(owner), ingredientOrMergedInto(s.productPreferences.ingredientId, ingredientIds)))
    .orderBy(desc(s.productPreferences.updatedAt), desc(s.productPreferences.id));
  if (rows.length === 0) return out;
  const foods = await loadEffectiveIngredients(db, rows.map((r) => r.choice.ingredientId), reader);
  const place = preferencePlace(ctx);
  for (const { choice, brand } of rows) {
    const id = foods.get(choice.ingredientId)?.id;
    if (!id) continue;
    const here = !!place && choice.retailerId === place.retailerId && choice.storeId === place.storeId;
    const known = out.get(id);
    if (!known) out.set(id, { productId: here ? choice.productId : null, brand, chosenBy: choice.chosenByPrincipalId });
    else if (here && !known.productId) out.set(id, { ...known, productId: choice.productId, chosenBy: choice.chosenByPrincipalId });
  }
  return out;
}

/** A person's own choices, for their export; a house's are the house's. */
export async function exportChoices(db: Db, principalId: string) {
  return db
    .select({ ingredient: s.ingredients.canonicalName, product: s.products.name, brand: s.products.brand, retailerName: s.retailers.name, storeName: s.stores.name, updatedAt: s.productPreferences.updatedAt })
    .from(s.productPreferences)
    .innerJoin(s.ingredients, eq(s.ingredients.id, s.productPreferences.ingredientId))
    .innerJoin(s.products, eq(s.products.id, s.productPreferences.productId))
    .leftJoin(s.retailers, eq(s.retailers.id, s.productPreferences.retailerId))
    .leftJoin(s.stores, eq(s.stores.id, s.productPreferences.storeId))
    .where(eq(s.productPreferences.ownerPrincipalId, principalId))
    .orderBy(desc(s.productPreferences.updatedAt), desc(s.productPreferences.id));
}

/** The same, as the engine takes them. */
export async function loadPreferences(db: Db, owner: PreferenceOwner, ctx: ContextRow, ingredientIds: readonly string[], reader: string): Promise<Record<string, ProductPreference>> {
  const choices = await loadChoices(db, owner, ctx, ingredientIds, reader);
  return Object.fromEntries([...choices].map(([id, { productId, brand }]) => [id, { productId, brand }]));
}
