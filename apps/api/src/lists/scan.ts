import type { ProposedItem, ScanMatches, ScanMatchesRequest } from "@boh/contracts";
import { effectiveIngredients, loadBoughtAs, loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { gtinForms, matchKey, parseBarcode } from "@boh/domain";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { ownFoodOf, type ValidCode } from "../barcodes/service.ts";
import { AppError, notFound } from "../http/errors.ts";
import { loadAcceptedChildren } from "../pricing/quote-service.ts";
import { pantryFoods } from "./service.ts";

/**
 * Which rows of a list a scanned product is (docs/algoritmi/codice-a-barre.md §6). It only reads:
 * the tick is the usual one. The lookup already told the page what the product is; here only the
 * list matters, so the store and Open Food Facts are not asked again.
 */

type Db = Database | Tx;
type ItemRow = typeof s.shoppingItems.$inferSelect;
type List = Pick<typeof s.shoppingLists.$inferSelect, "id" | "ownerPrincipalId" | "houseId" | "roomId" | "salesContextId">;

export function scannedCode(raw: string): ValidCode {
  const code = parseBarcode(raw);
  if (code.ok && code.kind !== "not_food") return code;
  throw new AppError(422, "VALIDATION_FAILED", "Questo codice a barre non è di un prodotto.", { fieldErrors: { gtin: ["Codice non valido"] } });
}

/** Only one's own list keeps the codes of what was taken. */
export const isPersonal = (list: Pick<List, "ownerPrincipalId" | "houseId" | "roomId">) => list.ownerPrincipalId !== null && list.houseId === null && list.roomId === null;

/** The same, with the list held until the end: it can't become the house's while a code is written on it. */
export async function stillPersonal(tx: Tx, listId: string): Promise<boolean> {
  const [list] = await tx.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, listId)).for("share");
  return !!list && isPersonal(list);
}

/** The values of a row written already ticked. */
export const takenBy = (principalId: string) => ({ checked: true, checkedAt: sql`now()`, checkedByPrincipalId: principalId, checkVersion: 1 });

const contentOf = (row: ItemRow) => row.content as ProposedItem | null;

export async function scanMatches(db: Db, me: string, list: List, body: ScanMatchesRequest): Promise<ScanMatches> {
  const code = scannedCode(body.gtin);
  const rows = await db.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, list.id), eq(s.shoppingItems.state, "needed")));
  const mine = await ownFoodOf(db, me, code, await retailerOf(db, list));
  const foodId = body.ingredientId ?? mine?.ingredientId ?? null;
  const food = foodId ? (await loadEffectiveIngredients(db, [foodId], me)).get(foodId) : undefined;
  if (body.ingredientId && !food) throw notFound();

  const exact = await ofThisProduct(db, rows, code);
  // The row that asks for this very product wins, until it's ticked: a second pack may be for another row.
  if (rows.some((r) => exact.has(r.id) && !r.checked)) return split(rows, exact);
  const alike = await ofThisFood(db, me, rows, food?.id ?? null, mine?.name ?? null);
  return split(rows, new Set([...exact, ...alike]));
}

const split = (rows: ItemRow[], ids: ReadonlySet<string>): ScanMatches => {
  const found = rows.filter((r) => ids.has(r.id));
  return { toBuy: found.filter((r) => !r.checked).map((r) => r.id), taken: found.filter((r) => r.checked).map((r) => r.id) };
};

/** Whose store the list is priced in: a code a chain prints itself means something only there. */
async function retailerOf(db: Db, list: List): Promise<string | null> {
  if (!list.salesContextId) return null;
  const [row] = await db
    .select({ id: s.stores.retailerId })
    .from(s.salesContexts)
    .innerJoin(s.stores, eq(s.stores.id, s.salesContexts.storeId))
    .where(eq(s.salesContexts.id, list.salesContextId));
  return row?.id ?? null;
}

/** Rows that propose a product with this code. */
async function ofThisProduct(db: Db, rows: ItemRow[], code: ValidCode): Promise<Set<string>> {
  const ids = [...new Set(rows.flatMap((r) => contentOf(r)?.product?.productId ?? []))];
  if (ids.length === 0) return new Set();
  const products = await db.select({ id: s.products.id }).from(s.products).where(and(inArray(s.products.id, ids), inArray(s.products.gtin, gtinForms(code.gtin))));
  const same = new Set(products.map((p) => p.id));
  return new Set(rows.filter((r) => same.has(contentOf(r)?.product?.productId ?? "")).map((r) => r.id));
}

/** Rows of this food, or that accept it; and those with no food whose text is exactly one of its names, or the one you gave the code. */
async function ofThisFood(db: Db, me: string, rows: ItemRow[], foodId: string | null, codeName: string | null): Promise<string[]> {
  const bought = await pantryFoods(db, rows, me);
  const stored = rows.flatMap((r) => contentOf(r)?.ingredientId ?? []);
  const seen = await loadEffectiveIngredients(db, stored, me);
  const foodsOf = (r: ItemRow): string[] => {
    const own = seen.get(contentOf(r)?.ingredientId ?? "")?.id;
    // The substitute the row says to buy ticks it as much as its own food does.
    return [...new Set([...(own ? [own] : []), ...(bought.get(r.id) ?? []).map((f) => f.ingredientId)])];
  };
  const asked = [...new Set(rows.flatMap(foodsOf))];
  const [accepted, boughtAs, names] = await Promise.all([loadAcceptedChildren(db, asked, me), loadBoughtAs(db, asked), namesOf(db, me, foodId)]);
  if (codeName) names.add(matchKey(codeName));
  return rows
    .filter((r) => {
      const foods = foodsOf(r);
      if (foods.length === 0) return names.has(matchKey(r.name));
      return foodId !== null && foods.some((f) => f === foodId || boughtAs.get(f) === foodId || accepted.get(f)?.includes(foodId));
    })
    .map((r) => r.id);
}

/** Every name of a food, as the comparison key: its own, the plural, the approved synonyms the person can use. */
async function namesOf(db: Db, me: string, foodId: string | null): Promise<Set<string>> {
  if (!foodId) return new Set();
  const eff = effectiveIngredients(me);
  const [[food], aliases] = await Promise.all([
    db.select({ name: s.ingredients.canonicalName, plural: s.ingredients.pluralName }).from(s.ingredients).where(eq(s.ingredients.id, foodId)),
    db
      .select({ alias: s.ingredientAliases.aliasNormalized })
      .from(s.ingredientAliases)
      .innerJoin(eff, eq(eff.sourceId, s.ingredientAliases.ingredientId))
      .where(and(eq(eff.id, foodId), eq(s.ingredientAliases.status, "approved"), or(isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.ownerPrincipalId, me)))),
  ]);
  return new Set([food?.name, food?.plural, ...aliases.map((a) => a.alias)].flatMap((n) => (n ? [matchKey(n)] : [])));
}
