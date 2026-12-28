import { createHash } from "node:crypto";
import {
  ApplyRecalculation,
  ItemPatch,
  ListItemCheck,
  ListManualItemCreate,
  ListPurchasesCreate,
  MoveToHouse,
  ProductChoiceRequest,
  RecalculationRequest,
  ScanMatchesRequest,
  ShoppingListCreate,
  ShoppingListPatch,
  UpdateListPrices,
  type ListPurchasesResult,
  type ShoppingList,
} from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { type Context, Hono } from "hono";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import {
  applyCheck,
  assertPantryUnchanged,
  itemStillVisible,
  ownQuoteId,
  applyPlan,
  assertFoodsUnchanged,
  bumpList,
  computeProposal,
  houseNames,
  listContext,
  listPantryCondition,
  listSummaries,
  loadList,
  lockItems,
  forRecipePatch,
  recipeOfList,
  toBuyPatch,
  planFor,
  recipeItemValues,
  requireList,
  restockItemValues,
  shownItem,
  stillThere,
  stillUnticked,
  writeSelections,
  type Proposal,
} from "../lists/service.ts";
import { houseAccess, listVisible } from "../houses/access.ts";
import { autoRecalc } from "../lists/auto-recalc.ts";
import { listPantryChange } from "../lists/pantry-changed.ts";
import { listPrices, updateListPrices } from "../lists/prices.ts";
import { compareListStores } from "../lists/stores.ts";
import { chooseProduct, forgetChoices, itemProducts } from "../lists/products.ts";
import { isPersonal, scanMatches, scannedCode, stillPersonal, takenBy } from "../lists/scan.ts";
import { addPurchases } from "../lists/purchases.ts";
import { freeEntriesNow, NO_CALENDAR, storedRecipes, withCalendar } from "../lists/week-meals.ts";
import { assertNotTakenMeanwhile, matchRecipes, proposeRecipes, storeRecalculation } from "../lists/week.ts";
import { loadLastLook, lookedRow, restockRows } from "../pantry/outlook.ts";
import { PANTRY_NOT_IN_HOUSE } from "../houses/service.ts";
import type { SessionPrincipal } from "../http/env.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireAccount } from "../security/session.ts";
import { holdRecipes, inTransaction } from "../transaction.ts";

const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

function defaultName(titles: string[]): string {
  if (titles.length === 0) return "Lista della spesa";
  const name = titles.length === 1 ? titles[0]! : titles.length === 2 ? `${titles[0]} e un'altra` : `${titles[0]} e altre ${titles.length - 1}`;
  return name.slice(0, 160);
}

async function requireItem(tx: Tx | AppEnv["Variables"]["deps"]["db"], listId: string, itemId: string) {
  const [row] = await tx.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.listId, listId)));
  if (!row) throw notFound();
  return row;
}

type ListRow = typeof s.shoppingLists.$inferSelect;

/** The recipes of a list no longer tied to a calendar, like `NO_CALENDAR`. */
const NO_MEAL = { mealId: null, mealVersion: null, mealServings: null };

/** A house list may use only a pantry of that house (docs/algoritmi/condivisione.md §7.4): another one answers 404. */
async function assertListPantry(db: Database | Tx, list: Pick<ListRow, "houseId" | "ownerPrincipalId">, pantryId: string | null) {
  if (!pantryId || !list.houseId) return;
  const [p] = await db.select({ id: s.pantries.id }).from(s.pantries).where(listPantryCondition(list, pantryId));
  if (!p) throw notFound();
}

const namesFor = (db: Database | Tx, list: Pick<ListRow, "houseId">) => (list.houseId ? houseNames(db, list.houseId) : Promise.resolve(null));

/** Create a list from recipes, personal or of a house (spec §15.1). */
async function createList(
  c: Context<AppEnv>,
  session: SessionPrincipal,
  body: z.output<typeof ShoppingListCreate>,
  houseId: string | null,
) {
  const { db, config } = c.get("deps");
  const now = nowOf(c);
  await assertListPantry(db, { houseId, ownerPrincipalId: houseId ? null : session.principalId }, body.pantryId);
  const { proposal } = await computeProposal(db, config, session.principalId, { ...body, houseId }, now);
  // «Da ricomprare» of the pantry the list uses, once, at creation (docs/algoritmi/frigo.md §8.2).
  const restock = body.restock && proposal.pantryId ? await restockRows(db, session.principalId, proposal.pantryId, now) : [];
  const listId = await inTransaction(db, async (tx) => {
    if (houseId) await houseAccess(tx, houseId, session.principalId, true);
    const [list] = await tx
      .insert(s.shoppingLists)
      .values({
        ...(houseId ? { houseId } : { ownerPrincipalId: session.principalId }),
        createdByPrincipalId: session.principalId,
        name: body.name ?? defaultName(proposal.selections.map((x) => x.title)),
        ...listContext(proposal, now),
      })
      .returning({ id: s.shoppingLists.id });
    await writeSelections(tx, list!.id, proposal);
    if (proposal.items.length) await tx.insert(s.shoppingItems).values(proposal.items.map((i) => recipeItemValues(list!.id, i)));
    if (restock.length) await tx.insert(s.shoppingItems).values(restock.map((r) => restockItemValues(list!.id, session.principalId, r)));
    return list!.id;
  });
  return (await loadList(db, config, session.principalId, listId, nowOf(c)))!;
}

export const listRoutes = new Hono<AppEnv>()
  .get("/shopping-lists", async (c) => {
    const session = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await listSummaries(c.get("deps").db, session.principalId) });
  })
  /** From one or more recipes (spec §15.1). Unresolved quantities become rows to complete. */
  .post("/shopping-lists", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, ShoppingListCreate);
    const result = await withIdempotency(c, session.principalId, "lists.create", body, async () => ({ status: 201, body: await createList(c, session, body, null) }));
    return c.json(result.body, result.status);
  })
  .get("/houses/:houseId/shopping-lists", async (c) => {
    const session = requireAccount(c);
    const houseId = uuidParam(c, "houseId");
    const { db } = c.get("deps");
    await houseAccess(db, houseId, session.principalId);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await listSummaries(db, session.principalId, houseId) });
  })
  /** A list «Per Casa Milano»: every member reads, ticks and changes it (§6.1). */
  .post("/houses/:houseId/shopping-lists", async (c) => {
    const session = requireAccount(c);
    const houseId = uuidParam(c, "houseId");
    await houseAccess(c.get("deps").db, houseId, session.principalId);
    const body = await jsonBody(c, ShoppingListCreate);
    const result = await withIdempotency(c, session.principalId, `houses.lists.create:${houseId}`, body, async () => ({ status: 201, body: await createList(c, session, body, houseId) }));
    return c.json(result.body, result.status);
  })
  /**
   * Polled every 4 s while a house list is open (§10.2): with the ETag an
   * unchanged list answers 304 with no body.
   */
  .get("/shopping-lists/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config, autoRecalc: auto = true } = c.get("deps");
    // Brought up to date first, if something it is made from changed (owner's decision of 24/12/2026).
    const row = await requireList(db, session.principalId, id);
    if (auto) await autoRecalc(db, config, row, session.principalId, nowOf(c));
    const list = await loadList(db, config, session.principalId, id, nowOf(c));
    if (!list) throw notFound();
    const body = JSON.stringify(list);
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
    c.header("ETag", etag);
    // A personal list stays out of every cache, as before; a house list may be revalidated like a room.
    c.header("Cache-Control", list.owner.kind === "house" ? "private, no-cache" : "private, no-store");
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    return c.body(body, 200, { "content-type": "application/json; charset=utf-8" });
  })
  .patch("/shopping-lists/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ShoppingListPatch);
    const { db, config } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    const unchanged = (body.name === undefined || body.name === list.name) && (body.status === undefined || body.status === list.status);
    if (!unchanged) {
      // Closed, «Non nella spesa» stays as it was that day; open, it follows the calendar.
      const { list: own, calendar } = body.status === "archived" && list.status === "active" ? await withCalendar(db, list) : { list, calendar: null };
      const closed = calendar ? { freeEntries: await freeEntriesNow(db, calendar, own.planDays, (await storedRecipes(db, own, calendar)).rows) } : {};
      const [row] = await db
        .update(s.shoppingLists)
        .set({ ...(body.name ? { name: body.name } : {}), ...(body.status ? { status: body.status } : {}), ...closed, version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
        // The access filter again in the write: membership may end between the check and here (§8.7).
        .where(and(eq(s.shoppingLists.id, id), eq(s.shoppingLists.version, body.expectedVersion), listVisible(session.principalId)))
        .returning({ id: s.shoppingLists.id });
      if (!row) {
        const now = await requireList(db, session.principalId, id);
        throw versionConflict(now.version);
      }
    }
    return c.json((await loadList(db, config, session.principalId, id, nowOf(c)))!);
  })
  /**
   * Deleting for good. A house list: only who manages the house or created
   * the list; the others archive it (PATCH status) (§6.1).
   */
  .delete("/shopping-lists/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    await inTransaction(db, async (tx) => {
      const list = await requireList(tx, session.principalId, id, true);
      if (list.houseId) {
        const a = await houseAccess(tx, list.houseId, session.principalId);
        if (a.role !== "admin" && list.createdByPrincipalId !== session.principalId) {
          throw new AppError(403, "FORBIDDEN", "Una lista di casa la elimina per sempre chi gestisce la casa o chi l'ha creata. Puoi archiviarla.");
        }
      }
      await tx.delete(s.shoppingLists).where(eq(s.shoppingLists.id, id));
    });
    return c.body(null, 204);
  })
  /**
   * «Porta in casa» (§4): one's own list becomes the house's. A pantry that is
   * not of that house is dropped from it, so the house never reads a personal pantry (§7.4):
   * with it go the «già in casa» names it covered, and a notice asks for a recalculation,
   * because the rows still lack what that pantry had. The link with one's own calendar goes too:
   * its meals and «Non nella spesa» are personal (calendario.md §12).
   */
  .post("/shopping-lists/:id/move-to-house", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MoveToHouse);
    const { db, config } = c.get("deps");
    await inTransaction(db, async (tx) => {
      await houseAccess(tx, body.houseId, session.principalId, true);
      const [list] = await tx
        .select()
        .from(s.shoppingLists)
        .where(and(eq(s.shoppingLists.id, id), eq(s.shoppingLists.ownerPrincipalId, session.principalId), isNull(s.shoppingLists.roomId)))
        .for("update");
      if (!list) throw notFound();
      let dropped = false;
      if (list.pantryId) {
        const [p] = await tx.select({ id: s.pantries.id }).from(s.pantries).where(listPantryCondition({ houseId: body.houseId, ownerPrincipalId: null }, list.pantryId));
        dropped = !p;
      }
      // «Dosi da rifare» stays: moving changes no dose (docs/decisions.md, «Lista: dosi scritte e pezzi interi»).
      const pantry = dropped ? { pantryId: null, coveredByPantry: [], notice: PANTRY_NOT_IN_HOUSE } : { notice: list.notice === "doses_changed" ? list.notice : null };
      await tx
        .update(s.shoppingLists)
        .set({ ownerPrincipalId: null, houseId: body.houseId, ...pantry, ...NO_CALENDAR, version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.shoppingLists.id, id));
      await tx.update(s.listRecipeSelections).set(NO_MEAL).where(eq(s.listRecipeSelections.listId, id));
      await forgetChoices(tx, id);
      // The meals eaten alone go with the calendar: not even their ids in the rows.
      await tx.update(s.shoppingItems).set({ content: sql`${s.shoppingItems.content} - 'reserved'` }).where(and(eq(s.shoppingItems.listId, id), sql`${s.shoppingItems.content} ? 'reserved'`));
      // What one bought, code by code, stays one's own: in a house's list only the ticks.
      await tx.update(s.shoppingItems).set({ purchasedGtin: null }).where(and(eq(s.shoppingItems.listId, id), isNotNull(s.shoppingItems.purchasedGtin)));
    });
    return c.json((await loadList(db, config, session.principalId, id, nowOf(c)))!);
  })
  /**
   * «Copia tra le mie»: a personal copy with its rows and ticks; the original is untouched. The
   * calendar stays with the original, so its meals are not in two lists.
   */
  .post("/shopping-lists/:id/copy", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `lists.copy:${id}`, {}, async () => {
      const copyId = await inTransaction(db, async (tx) => {
        const list = await requireList(tx, session.principalId, id);
        const [copy] = await tx
          .insert(s.shoppingLists)
          .values({
            ownerPrincipalId: session.principalId,
            createdByPrincipalId: session.principalId,
            name: list.name,
            status: list.status,
            salesContextId: list.salesContextId,
            // The copy is personal: it keeps a pantry it may use (one's own houses'), never another one.
            pantryId: list.pantryId,
            loyaltyEligibility: list.loyaltyEligibility,
            shoppingDate: list.shoppingDate,
            // A house list's quote may be another member's: the copy keeps it only if it is the copier's.
            sourceQuoteId: await ownQuoteId(tx, session.principalId, list.sourceQuoteId),
            dataMode: list.dataMode,
            coveredByPantry: list.coveredByPantry,
            computedAt: list.computedAt,
          })
          .returning({ id: s.shoppingLists.id });
        const sels = await tx.select().from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, id));
        const recipes = await holdRecipes(tx, sels.map((sel) => sel.recipeId));
        if (sels.length) await tx.insert(s.listRecipeSelections).values(sels.map(({ id: _id, listId: _l, ...rest }) => ({ ...rest, ...stillThere(recipes, rest), ...NO_MEAL, listId: copy!.id })));
        const items = await tx.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, id));
        if (items.length)
          await tx.insert(s.shoppingItems).values(
            // A row already in a pantry stays so in the copy (the shopping went in once), without
            // the event or who did it: names belong to the house (condivisione.md §6.4).
            items.map(({ id: _id, listId: _l, version: _v, checkVersion: _cv, createdAt: _c, updatedAt: _u, checkedByPrincipalId: _cb, createdByPrincipalId: _ab, addedToPantryEventId: _ae, addedToPantryByPrincipalId: _ap, ...rest }) => ({ ...rest, listId: copy!.id, createdByPrincipalId: session.principalId })),
          );
        if (list.houseId) await forgetChoices(tx, copy!.id);
        return copy!.id;
      });
      return { status: 201, body: (await loadList(db, config, session.principalId, copyId, nowOf(c)))! };
    });
    return c.json(result.body, result.status);
  })
  /** A manual row is a note, never an ingredient of a recipe (spec §15.1). */
  .post("/shopping-lists/:id/items", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ListManualItemCreate);
    const code = body.gtin === undefined ? null : scannedCode(body.gtin);
    const { db, config } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `lists.items.create:${id}`, body, async () => {
      await inTransaction(db, async (tx) => {
        const list = await requireList(tx, session.principalId, id, true);
        const taken = body.checked ? { ...takenBy(session.principalId), purchasedGtin: isPersonal(list) ? (code?.gtin ?? null) : null } : {};
        await tx.insert(s.shoppingItems).values({ listId: id, origin: "manual", name: body.name, quantityText: body.quantityText, forRecipe: body.recipeId ? await recipeOfList(tx, id, body.recipeId) : null, department: body.department, createdByPrincipalId: session.principalId, ...taken });
        await bumpList(tx, id);
      });
      return { status: 201, body: (await loadList(db, config, session.principalId, id, nowOf(c)))! };
    });
    return c.json(result.body, result.status);
  })
  /** «Dai un'occhiata prima di uscire» (docs/decisions.md): the staples to look at. It changes nothing. */
  .get("/shopping-lists/:id/last-look", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadLastLook(db, session.principalId, list, nowOf(c)));
  })
  /** One of them put in the list, once: a retry, or two people of a house, find it there. */
  .put("/shopping-lists/:id/last-look/:ingredientId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const ingredientId = uuidParam(c, "ingredientId");
    const { db, config } = c.get("deps");
    await inTransaction(db, async (tx) => {
      const list = await requireList(tx, session.principalId, id, true);
      const row = await lookedRow(tx, session.principalId, list, ingredientId, nowOf(c));
      if (row === undefined) throw notFound();
      if (row === null) return;
      await tx.insert(s.shoppingItems).values(restockItemValues(id, session.principalId, row));
      await bumpList(tx, id);
    });
    return c.json((await loadList(db, config, session.principalId, id, nowOf(c)))!);
  })
  .patch("/shopping-lists/:id/items/:itemId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const body = await jsonBody(c, ItemPatch);
    const { db } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    const item = await requireItem(db, id, itemId);
    if (item.origin === "recipe" && (body.name !== undefined || body.quantityText !== undefined)) {
      throw new AppError(422, "VALIDATION_FAILED", "Le righe che vengono dalle ricette cambiano con le ricette e le dosi della lista.");
    }
    // A restock row is an ingredient of the pantry: renamed, it would still add the old one to it.
    if (item.origin === "restock" && (body.name !== undefined || body.quantityText !== undefined)) {
      throw new AppError(422, "VALIDATION_FAILED", "Le righe da ricomprare vengono dalla dispensa: per un'altra cosa, togli questa e aggiungi una riga a mano.");
    }
    const patch = {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.quantityText !== undefined ? { quantityText: body.quantityText || null } : {}),
      ...(body.department !== undefined ? { department: body.department } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      ...(body.paidCents !== undefined ? { paidCents: body.paidCents } : {}),
      // The need it was asked for stays: it is asked again only for a bigger one.
      ...(body.enough ? { toCheck: false } : {}),
      ...(await forRecipePatch(db, item, body.recipeId)),
      ...toBuyPatch(item, body),
    };
    const same = Object.entries(patch).every(([k, v]) => (item as Record<string, unknown>)[k] === v);
    const names = await namesFor(db, list);
    if (same) return c.json(await shownItem(db, session.principalId, list, item, names));
    const [row] = await db
      .update(s.shoppingItems)
      .set({ ...patch, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.version, body.expectedVersion), stillUnticked(body), itemStillVisible(session.principalId)))
      .returning();
    if (!row) {
      await requireList(db, session.principalId, id);
      throw versionConflict((await requireItem(db, id, itemId)).version);
    }
    return c.json(await shownItem(db, session.principalId, list, row, names));
  })
  /**
   * Explicit desired state per row (spec §15.2, §21.4): a retry with the same
   * state succeeds without a new version; two rows never block each other.
   */
  .put("/shopping-lists/:id/items/:itemId/check", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const body = await jsonBody(c, ListItemCheck);
    const code = body.checked && body.gtin !== undefined ? scannedCode(body.gtin) : null;
    const { db } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    const names = await namesFor(db, list);
    const row = await inTransaction(db, async (tx) => {
      const gtin = code && (await stillPersonal(tx, id)) ? code.gtin : null;
      return applyCheck(tx, id, itemId, session.principalId, body, itemStillVisible(session.principalId), gtin);
    });
    return c.json(await shownItem(db, session.principalId, list, row, names));
  })
  /** «Spunta con il codice»: which rows this product is. It changes nothing (docs/algoritmi/codice-a-barre.md §6). */
  .post("/shopping-lists/:id/scan-matches", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ScanMatchesRequest);
    const { db } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(await scanMatches(db, session.principalId, list, body));
  })
  /** «Cambia prodotto»: what this row could be in the store of the list (docs/algoritmi/spesa.md A.4). */
  .get("/shopping-lists/:id/items/:itemId/products", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const { db, config } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(await itemProducts(db, config, session.principalId, list, await requireItem(db, id, itemId), nowOf(c)));
  })
  /** Remembered for whoever owns the list, and put on its rows of that food still to buy. */
  .put("/shopping-lists/:id/items/:itemId/product", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const { productId } = await jsonBody(c, ProductChoiceRequest);
    const { db, config } = c.get("deps");
    await chooseProduct(db, config, session.principalId, id, itemId, productId, nowOf(c));
    return c.json((await loadList(db, config, session.principalId, id, nowOf(c)))!);
  })
  /** «Torna al più economico». */
  .delete("/shopping-lists/:id/items/:itemId/product", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const { db, config } = c.get("deps");
    await chooseProduct(db, config, session.principalId, id, itemId, null, nowOf(c));
    return c.json((await loadList(db, config, session.principalId, id, nowOf(c)))!);
  })
  .delete("/shopping-lists/:id/items/:itemId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const { db } = c.get("deps");
    await inTransaction(db, async (tx) => {
      await requireList(tx, session.principalId, id, true);
      const item = await requireItem(tx, id, itemId);
      if (item.origin === "recipe" && item.state === "needed") {
        throw new AppError(422, "VALIDATION_FAILED", "Questa riga viene da una ricetta: togli la ricetta o cambia le dosi per non averla più.");
      }
      await tx.delete(s.shoppingItems).where(eq(s.shoppingItems.id, itemId));
      await bumpList(tx, id);
    });
    return c.body(null, 204);
  })
  /**
   * «Aggiungi gli acquisti alla dispensa» (docs/algoritmi/frigo.md §4.1, A.6): the rows
   * chosen go into one pantry the list may use, once. 201 when something went in; 200 for a
   * replay, or when every row was already there.
   */
  .post("/shopping-lists/:id/purchases", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ListPurchasesCreate);
    const { db, config } = c.get("deps");
    const outcome = await inTransaction(db, (tx) => addPurchases(tx, session.principalId, id, body, nowOf(c)));
    const list = await loadList(db, config, session.principalId, id, nowOf(c));
    if (!list) throw notFound();
    const out: ListPurchasesResult = { ...outcome, list };
    return c.json(out, outcome.eventId && !outcome.replayed ? 201 : 200);
  })
  /** «Altri negozi»: what is still to buy, in each store that has it (docs/algoritmi/spesa.md §7.1). */
  .get("/shopping-lists/:id/stores", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(await compareListStores(db, config, session.principalId, list, nowOf(c)));
  })
  /** «La dispensa è cambiata» (docs/algoritmi/spesa.md §8): how many rows, and nothing is written. */
  .get("/shopping-lists/:id/pantry-change", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(await listPantryChange(db, config, session.principalId, list, nowOf(c)));
  })
  /** «I prezzi sono cambiati» (docs/algoritmi/spesa.md A.9): what would change, and nothing is written. */
  .get("/shopping-lists/:id/prices", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(await listPrices(db, config, session.principalId, list, nowOf(c)));
  })
  .post("/shopping-lists/:id/prices", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, UpdateListPrices);
    const { db, config } = c.get("deps");
    await updateListPrices(db, config, session.principalId, id, body.expectedVersion, nowOf(c));
    const list = await loadList(db, config, session.principalId, id, nowOf(c));
    if (!list) throw notFound();
    return c.json(list);
  })
  /** Server preview of a change of recipes, portions, pantry or store (spec §15.3). */
  .post("/shopping-lists/:id/recalculate", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, RecalculationRequest);
    const { db, config } = c.get("deps");
    const { list, calendar } = await withCalendar(db, await requireList(db, session.principalId, id));
    await assertListPantry(db, list, body.pantryId);
    const now = nowOf(c);
    const { rows: stored, unclear } = await storedRecipes(db, list, calendar);
    const { recipes, excludedMealIds } = matchRecipes(body.recipes, stored, list);
    const releasedMealIds = body.releasedMealIds ?? list.releasedMealIds;
    const ahead = calendar ? { calendar, planDays: list.planDays, released: releasedMealIds, listId: list.id } : null;
    const computed = await proposeRecipes(db, config, session.principalId, recipes, stored, { ...body, shoppingDate: body.shoppingDate === undefined ? list.shoppingDate : body.shoppingDate, houseId: list.houseId }, { list, calendar, unclear }, now, ahead);
    // Without a calendar of its own, nothing of one stays behind (`withCalendar`).
    const plan = calendar ? { excludedMealIds, releasedMealIds, freeEntries: await freeEntriesNow(db, calendar, list.planDays) } : { ...NO_CALENDAR, freeEntries: [] };
    const out = await storeRecalculation(db, list, { ...computed, plan }, body, now);
    return c.json(out, 201);
  })
  /**
   * Apply accepts only the server preview id and the expected version: no
   * rows or totals from the browser (spec §15.3, AC-33). A retry replays.
   */
  .post("/shopping-lists/:id/apply-recalculation", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ApplyRecalculation);
    const { db, config } = c.get("deps");
    const now = nowOf(c);
    const outcome = await inTransaction(db, async (tx) => {
      // The calendar's lock before the list's, like «Fai la spesa»: a meal goes in one list at a time.
      const { calendarId } = await requireList(tx, session.principalId, id);
      const [calendar] = calendarId ? await tx.select().from(s.calendars).where(eq(s.calendars.id, calendarId)).for("update") : [];
      // Then the pantry's, like «Aggiungi gli acquisti» (A.4): a list that changes pantry points to
      // it. A proposal is never rewritten: read here, it is the one below.
      const [asked] = await tx
        .select({ proposal: s.listRecalculations.proposal })
        .from(s.listRecalculations)
        .where(and(eq(s.listRecalculations.id, body.recalculationId), eq(s.listRecalculations.listId, id)));
      const pantryId = (asked?.proposal as Proposal | undefined)?.pantryId;
      if (pantryId) await tx.select({ id: s.pantries.id }).from(s.pantries).where(eq(s.pantries.id, pantryId)).for("key share");
      const list = await requireList(tx, session.principalId, id, true);
      const [recalc] = await tx
        .select()
        .from(s.listRecalculations)
        .where(and(eq(s.listRecalculations.id, body.recalculationId), eq(s.listRecalculations.listId, id)))
        .for("update");
      if (!recalc) throw notFound();
      // A replay answers with the list as the caller sees it now: the stored result holds what
      // depends on who reads (canDelete, the quote, storeUsable), and in a house the replay may
      // come from another member.
      if (recalc.appliedAt) return { replay: true as const };
      if (recalc.expiresAt.getTime() <= now.getTime()) throw new AppError(410, "GONE", "Questa proposta di aggiornamento è scaduta. Ricalcola la lista.");
      if (list.version !== body.expectedVersion || list.version !== recalc.baseListVersion) throw versionConflict(list.version);
      const proposal = recalc.proposal as Proposal;
      await assertPantryUnchanged(tx, proposal, "La dispensa è cambiata dopo l'anteprima. Ricalcola la lista: le tue spunte restano.", list.version);
      if (calendar) await assertNotTakenMeanwhile(tx, list, calendar, proposal);
      // Re-plan on the rows as they are now: ticks added since the preview are kept.
      const items = await lockItems(tx, id);
      await assertFoodsUnchanged(tx, proposal, items, list.version);
      await applyPlan(tx, id, (await planFor(tx, id, items, proposal)).ops);
      await writeSelections(tx, id, proposal);
      await tx
        .update(s.shoppingLists)
        .set({ ...listContext(proposal, now), notice: null, version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.shoppingLists.id, id));
      const applied = (await loadList(tx, config, session.principalId, id, nowOf(c)))!;
      await tx.update(s.listRecalculations).set({ appliedAt: now, appliedResult: applied }).where(eq(s.listRecalculations.id, recalc.id));
      return { applied };
    });
    if (!("replay" in outcome)) return c.json(outcome.applied, 200);
    const current = await loadList(db, config, session.principalId, id, nowOf(c));
    if (!current) throw notFound();
    return c.json(current, 200);
  });

