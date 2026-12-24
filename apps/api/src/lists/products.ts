import type { ItemAuthor, ItemProduct, ItemProducts, ProposedItem } from "@boh/contracts";
import { holdEffectiveIngredients, ingredientOrMergedInto, loadBoughtAs, loadEffectiveIngredients, loadSubstitutes, schema as s, type Database, type Tx } from "@boh/db";
import { dimensionOf, packagesIn, productsFor, sharesPackage, shoppingTime, type ProductsFor } from "@boh/domain";
import { and, asc, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import { houseAccess } from "../houses/access.ts";
import { AppError, notFound } from "../http/errors.ts";
import { loadChoices, preferencePlace, preferencesOf, type PreferenceOwner, type StoredChoice } from "../pricing/preferences.ts";
import { loadAcceptedChildren, loadConversions, loadMarket } from "../pricing/quote-service.ts";
import { loadVisibleContext, type ContextRow } from "../pricing/visibility.ts";
import { hasCard } from "../pricing/loyalty.ts";
import { inTransaction } from "../transaction.ts";
import { bumpList, houseNames, requireList, type ListRow } from "./service.ts";

type Db = Database | Tx;
type ItemRow = typeof s.shoppingItems.$inferSelect;
type Buyable = ProposedItem & { ingredientId: string; product: ItemProduct };

const refused = (message: string) => new AppError(422, "VALIDATION_FAILED", message);

/** A row whose product can change: of one food, from the recipes, still to buy. */
function buyable(row: ItemRow): Buyable | null {
  const content = row.content as ProposedItem | null;
  if (row.origin !== "recipe" || row.checked || row.topUp || row.addedToPantryAt || row.state !== "needed") return null;
  return content?.ingredientId && content.product ? (content as Buyable) : null;
}

function requireBuyable(row: ItemRow, rows: readonly ItemRow[]): Buyable {
  const content = buyable(row);
  if (!content) throw refused("Il prodotto si cambia solo nelle righe ancora da comprare che hanno un prezzo.");
  if (sharesPackage(content, contentsOf(rows))) throw refused("Questa confezione serve anche per un'altra riga: qui il prodotto non si cambia.");
  return content;
}

const contentsOf = (rows: readonly ItemRow[]) => rows.map((r) => ({ content: r.content as ProposedItem | null }));
const goneFood = () => refused("Questo alimento non è più nel catalogo. Ricalcola la lista.");
const ownerOf = (list: ListRow, me: string): PreferenceOwner => (list.houseId ? { houseId: list.houseId } : { principalId: me });

interface Shelf {
  market: Awaited<ReturnType<typeof loadMarket>>;
  /** The food of the rows, and the ones that satisfy it. */
  accepted: string[];
  choice: StoredChoice | null;
  of: (content: Buyable) => ProductsFor;
}

/** The store of the list as this person sees it: a private one answers only to who added it. */
async function storeOf(db: Db, config: Config, me: string, list: ListRow): Promise<ContextRow> {
  const ctx = list.salesContextId ? await loadVisibleContext(db, config, list.salesContextId, me) : null;
  if (!ctx) throw refused(list.salesContextId ? "Questa lista usa un negozio che vede solo chi l'ha scelto." : "Scegli prima un negozio per questa lista.");
  return ctx;
}

async function shelfOf(db: Db, config: Config, me: string, list: ListRow, ctx: ContextRow, ingredientId: string, now: Date): Promise<Shelf> {
  const accepted = [ingredientId, ...((await loadAcceptedChildren(db, [ingredientId], me)).get(ingredientId) ?? [])];
  const boughtAs = (await loadBoughtAs(db, [ingredientId])).get(ingredientId) ?? null;
  const substitutes = (await loadSubstitutes(db, [ingredientId])).get(ingredientId) ?? [];
  const usable = [...accepted, ...(boughtAs ? [boughtAs] : []), ...substitutes.map((x) => x.ingredientId)];
  const [market, conversions, choices] = [await loadMarket(db, config, ctx, me, usable), await loadConversions(db, usable), await loadChoices(db, ownerOf(list, me), ctx, [ingredientId], me)];
  const choice = choices.get(ingredientId) ?? null;
  const input = {
    now: now.toISOString(),
    shoppingAt: shoppingTime(list.shoppingDate, now).toISOString(),
    products: market.products,
    observations: market.observations,
    conversions,
    loyaltyEligibility: await hasCard(db, me, ctx),
    ...(choice ? { preferences: { [ingredientId]: { productId: choice.productId, brand: choice.brand, standIn: choice.standIn } } } : {}),
  };
  return {
    market,
    accepted,
    choice,
    of: ({ product, missing, required, unmeasured }) => {
      // Nobody knows what is left over of «una confezione basta»: there the need is a package, whatever its size.
      const packages = packagesIn(unmeasured);
      const amount = product.leftover === null && !(required && packages) ? null : missing;
      return productsFor(input, { ingredientId, acceptedIngredientIds: accepted, dimension: dimensionOf((amount ?? required ?? product.purchased).unit), amount, packages, boughtAs, substitutes });
    },
  };
}

function productOf({ market }: Shelf, { observationId, uncertainty: _, unitPrice: __, ...product }: ProductsFor["options"][number]): ItemProduct {
  const attribution = market.attributions.get(observationId);
  return { ...product, ...(attribution ? { attribution } : {}) };
}

/** The list changes owner: its products stay, but «La tua scelta» would now be said of someone else's. */
export async function forgetChoices(tx: Tx, listId: string): Promise<void> {
  await tx
    .update(s.shoppingItems)
    .set({ content: sql`${s.shoppingItems.content} #- '{product,choice}' #- '{pantryCheck,ifBought,product,choice}'` })
    .where(and(eq(s.shoppingItems.listId, listId), isNotNull(s.shoppingItems.content)));
}

/** «Cambia prodotto» of one row (docs/algoritmi/spesa.md A.4). */
export async function itemProducts(db: Db, config: Config, me: string, list: ListRow, row: ItemRow, now: Date): Promise<ItemProducts> {
  const content = requireBuyable(row, await db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id)));
  const ctx = await storeOf(db, config, me, list);
  // The food as it reads today: a row may still be on one merged since.
  const food = (await loadEffectiveIngredients(db, [content.ingredientId], me)).get(content.ingredientId);
  if (!food) throw goneFood();
  const shelf = await shelfOf(db, config, me, list, ctx, food.id, now);
  let by: ItemAuthor | null = null;
  if (list.houseId && shelf.choice?.chosenBy) by = (await houseNames(db, list.houseId)).get(shelf.choice.chosenBy) ?? null;
  return {
    options: shelf.of(content).options.map((o) => ({ ...productOf(shelf, o), unitPrice: o.unitPrice })),
    chosen: shelf.choice ? { productId: shelf.choice.productId, by } : null,
  };
}

/**
 * Remembers a product for the food of a row, for whoever owns the list; null takes back every choice for
 * that food, in the other chains too, or its brand would still count here. The rows of the list with
 * that food still to buy take the product at once; the other lists at their next computation.
 */
export async function chooseProduct(db: Database, config: Config, me: string, listId: string, itemId: string, productId: string | null, now: Date): Promise<void> {
  const { houseId } = await requireList(db, me, listId);
  await inTransaction(db, async (tx) => {
    // The house before its list (condivisione.md A.4).
    if (houseId) await houseAccess(tx, houseId, me, true);
    const list = await requireList(tx, me, listId, true);
    // Moved to a house meanwhile: the choice would be of someone else.
    if (list.houseId !== houseId) throw new AppError(409, "VERSION_CONFLICT", "La lista è appena cambiata. Riprova.", { retryable: true, currentVersion: list.version });
    const rows = await tx.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, listId)).orderBy(asc(s.shoppingItems.id)).for("update");
    const row = rows.find((r) => r.id === itemId);
    if (!row) throw notFound();
    const target = requireBuyable(row, rows);
    const ctx = await storeOf(tx, config, me, list);
    const foods = await holdEffectiveIngredients(tx, rows.flatMap((r) => buyable(r)?.ingredientId ?? []), me);
    const food = foods.get(target.ingredientId);
    if (!food) throw goneFood();
    const owner = ownerOf(list, me);
    const place = preferencePlace(ctx);
    if (!place) throw refused("In questo negozio non si può ricordare un prodotto.");
    const ofFood = and(preferencesOf(owner), ingredientOrMergedInto(s.productPreferences.ingredientId, [food.id]));
    if (productId) {
      const shelf = await shelfOf(tx, config, me, list, ctx, food.id, now);
      if (!shelf.of(target).options.some((o) => o.productId === productId)) throw refused("Questo prodotto qui non c'è più, o non ha più un prezzo. Guarda di nuovo.");
      const here = place.retailerId ? eq(s.productPreferences.retailerId, place.retailerId) : eq(s.productPreferences.storeId, place.storeId!);
      // One left on a food merged into this one gives way.
      await tx.delete(s.productPreferences).where(and(ofFood, here, ne(s.productPreferences.ingredientId, food.id)));
      const chosen = { productId, chosenByPrincipalId: me, updatedAt: now };
      // Nothing holds a person's choices: from two of their lists at once, the last one counts.
      await tx
        .insert(s.productPreferences)
        .values({ ...("houseId" in owner ? { houseId: owner.houseId } : { ownerPrincipalId: owner.principalId }), ingredientId: food.id, ...place, ...chosen })
        .onConflictDoUpdate({
          target: [s.productPreferences.ownerPrincipalId, s.productPreferences.houseId, s.productPreferences.ingredientId, s.productPreferences.retailerId, s.productPreferences.storeId],
          set: chosen,
        });
    } else await tx.delete(s.productPreferences).where(ofFood);

    const shelf = await shelfOf(tx, config, me, list, ctx, food.id, now);
    for (const r of rows) {
      const content = buyable(r);
      if (!content || foods.get(content.ingredientId)?.id !== food.id || sharesPackage(content, contentsOf(rows))) continue;
      const { options, picked } = shelf.of(content);
      const option = options.find((o) => o.productId === picked?.productId);
      if (!option) continue;
      const product: ItemProduct = { ...productOf(shelf, option), ...(picked?.choice ? { choice: picked.choice } : {}) };
      const bought = { product, uncertainty: option.uncertainty };
      const next: ProposedItem = {
        ...content,
        ...bought,
        // Said «Da comprare»: changing one's mind twice must not bring the old product back.
        ...(content.pantryCheck ? { pantryCheck: { ...content.pantryCheck, ifBought: { ...content.pantryCheck.ifBought, ...bought } } } : {}),
      };
      await tx.update(s.shoppingItems).set({ content: next, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` }).where(eq(s.shoppingItems.id, r.id));
    }
    // A preview made before would put the old product back.
    await bumpList(tx, listId);
  });
}
