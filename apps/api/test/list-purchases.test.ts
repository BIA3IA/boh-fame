import type { HouseDetail, HouseInviteCreated, ListPurchasesResult, PantryDetail, PantrySummary, RecipeDetail, RecipeList, ShoppingItem, ShoppingList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { houseOf, input, recipe } from "./week.ts";

/**
 * Step 2 of docs/algoritmi/frigo.md §10: «Aggiungi gli acquisti alla dispensa» from a
 * shopping list, with the real quantities (§4.1, A.6; spesa.md §5.5). One purchase event,
 * applied once per operation id; each row goes in once, whoever presses; unknown stays
 * unknown; a list puts its shopping only in a pantry it may use (condivisione.md §7.4).
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let carbonara: string;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  const c = new Client(ctx.app);
  const found = (await c.req("GET", "/recipes?q=carbonara")).json as RecipeList;
  carbonara = ((await c.req("GET", `/recipes/${found.items[0]!.id}`)).json as RecipeDetail).shownVersion.id;
});
afterAll(async () => {
  await ctx.dispose();
});

let opSeq = 0;
const op = () => `00000000-0000-4000-8000-${String(++opSeq).padStart(12, "0")}`;

/** The rows of the sample carbonara, with the demo store so each row has a product and its packages. */
async function listOf(c: Client, path = "/shopping-lists", store = true): Promise<ShoppingList> {
  const res = await c.req("POST", path, { recipes: [{ recipeVersionId: carbonara }], ...(store ? { salesContextId: DEMO_IDS.contextAlfa } : {}) });
  expect(res.status).toBe(201);
  return res.json as ShoppingList;
}
const rowOf = (l: ShoppingList, name: string): ShoppingItem => {
  const row = l.items.find((i) => i.content?.name === name);
  if (!row) throw new Error(`riga ${name} non trovata in ${l.items.map((i) => i.content?.name ?? i.name).join(", ")}`);
  return row;
};
const pantryOf = async (c: Client, path = "/pantries") => (await c.req("POST", path, { name: "Casa" })).json as PantrySummary;
const purchase = (c: Client, listId: string, body: Record<string, unknown>) => c.req("POST", `/shopping-lists/${listId}/purchases`, body);
const lotsOf = async (c: Client, pantryId: string, ingredientId: string) => ((await c.req("GET", `/pantries/${pantryId}`)).json as PantryDetail).lots.filter((l) => l.ingredient.id === ingredientId);
const eventsOf = (pantryId: string) =>
  ctx.db.select().from(s.inventoryEvents).where(eq(s.inventoryEvents.pantryId, pantryId)).orderBy(asc(s.inventoryEvents.createdAt), asc(s.inventoryEvents.id));

describe("«Aggiungi gli acquisti alla dispensa» (frigo.md §4.1)", () => {
  it("the whole packages bought go in, edited where the person changed them, as one event; the rows remember it", async () => {
    const a = await ctx.account();
    const list = await listOf(a);
    const pantry = await pantryOf(a);
    const spaghetti = rowOf(list, "spaghetti");
    const guanciale = rowOf(list, "guanciale");
    // The list proposes whole packages: what is bought, not only what the recipe needs.
    expect(spaghetti.content!.product).not.toBeNull();
    const bought = spaghetti.content!.product!.purchased;

    const body = {
      operationId: op(),
      pantryId: pantry.id,
      lines: [
        { itemId: spaghetti.id, quantity: bought },
        { itemId: guanciale.id, quantity: { value: "200", unit: "g" }, expiresOn: "2026-12-30" },
      ],
    };
    const res = await purchase(a, list.id, body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const out = res.json as ListPurchasesResult;
    expect(out).toMatchObject({ replayed: false, pantryId: pantry.id, added: [spaghetti.id, guanciale.id], alreadyAdded: [] });
    expect(out.list.items.find((i) => i.id === spaghetti.id)!.addedToPantry).toMatchObject({ by: null });
    expect(out.list.items.find((i) => i.id === rowOf(list, "pecorino romano").id)!.addedToPantry).toBeNull();
    // Being in the pantry is not an edit of the row: its version stays (condivisione.md §10.1).
    expect(out.list.items.find((i) => i.id === spaghetti.id)!.version).toBe(spaghetti.version);

    const spLots = await lotsOf(a, pantry.id, spaghetti.content!.ingredientId!);
    expect(spLots).toHaveLength(1);
    expect(spLots[0]).toMatchObject({ quantityState: "known", expiresOn: null });
    const gLots = await lotsOf(a, pantry.id, guanciale.content!.ingredientId!);
    expect(gLots.map((l) => [l.quantity, l.expiresOn])).toEqual([[{ value: "200", unit: "g" }, "2026-12-30"]]);

    const events = await eventsOf(pantry.id);
    expect(events).toHaveLength(1);
    expect(events[0]!).toMatchObject({ type: "purchase", operationId: `list:${list.id}:${body.operationId}` });
    const adj = events[0]!.adjustments as Array<Record<string, unknown>>;
    // The package of the list's product is remembered for «L'ho aperto» (§6.2); 200 g of guanciale
    // may not be a whole number of its packages.
    expect(adj[0]).toMatchObject({ ingredientId: spaghetti.content!.ingredientId, quantity: bought, packages: spaghetti.content!.product!.packages });
    expect(adj[0]!.packageQuantity).toBeTruthy();
    expect(adj[1]).toMatchObject({ quantity: { value: "200", unit: "g" }, expiresOn: "2026-12-30" });
    expect(events[0]!.result).toMatchObject({ fromList: { listId: list.id, itemIds: [spaghetti.id, guanciale.id] } });

    // The phone sends it again: a replay, nothing moves.
    const again = await purchase(a, list.id, body);
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ replayed: true, eventId: out.eventId, added: [spaghetti.id, guanciale.id] });
    expect(await eventsOf(pantry.id)).toHaveLength(1);
    expect(await lotsOf(a, pantry.id, spaghetti.content!.ingredientId!)).toEqual(spLots);
    // The same id towards another pantry is not a retry either: the id belongs to the list.
    const elsewhere = await pantryOf(a);
    const moved = await purchase(a, list.id, { ...body, pantryId: elsewhere.id });
    expect(moved.status).toBe(409);
    expect(await eventsOf(elsewhere.id)).toHaveLength(0);
    // The same id with other rows is not a retry.
    const other = await purchase(a, list.id, { ...body, lines: [{ itemId: spaghetti.id, quantity: { value: "1", unit: "kg" } }] });
    expect(other.status).toBe(409);
    expect(other.json.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // A new press on rows already in: nothing is added twice.
    const second = await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: spaghetti.id, quantity: bought }, { itemId: rowOf(list, "pecorino romano").id, quantity: null }] });
    expect(second.status).toBe(201);
    expect(second.json).toMatchObject({ added: [rowOf(list, "pecorino romano").id], alreadyAdded: [spaghetti.id] });
    expect(await lotsOf(a, pantry.id, spaghetti.content!.ingredientId!)).toEqual(spLots);
    const none = await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: spaghetti.id, quantity: bought }] });
    expect(none.status).toBe(200);
    expect(none.json).toMatchObject({ eventId: null, added: [], alreadyAdded: [spaghetti.id] });
    expect(await eventsOf(pantry.id)).toHaveLength(2);
  });

  it("unknown stays unknown: no quantity is «c'è, non so quanto», never zero; once is enough", async () => {
    const a = await ctx.account();
    const list = await listOf(a, "/shopping-lists", false);
    const pantry = await pantryOf(a);
    const pecorino = rowOf(list, "pecorino romano");
    const res = await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: pecorino.id, quantity: null }] });
    expect(res.status).toBe(201);
    const lots = await lotsOf(a, pantry.id, pecorino.content!.ingredientId!);
    expect(lots.map((l) => [l.quantityState, l.quantity])).toEqual([["present_unknown", null]]);

    // Another list, the same ingredient, still unknown: one lot «non so quanto» is enough.
    const list2 = await listOf(a, "/shopping-lists", false);
    expect((await purchase(a, list2.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: rowOf(list2, "pecorino romano").id, quantity: null }] })).status).toBe(201);
    expect(await lotsOf(a, pantry.id, pecorino.content!.ingredientId!)).toHaveLength(1);
    // Zero is refused: unknown is null, never 0 (spec §10.2).
    const zero = await purchase(a, list2.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: rowOf(list2, "spaghetti").id, quantity: { value: "0", unit: "g" } }] });
    expect(zero.status).toBe(422);
  });

  it("without a date it adds up to the known lot without a date; with a date it is a lot of its own; a finished lot is reused", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const list = await listOf(a, "/shopping-lists", false);
    const sp = rowOf(list, "spaghetti");
    const ing = sp.content!.ingredientId!;
    await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: ing, quantityState: "known", quantity: { value: "200", unit: "g" } });
    const dated = (await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: ing, quantityState: "known", quantity: { value: "1", unit: "kg" }, expiresOn: "2027-01-10" })).json as PantryDetail;
    const datedLot = dated.lots.find((l) => l.expiresOn)!;
    // The dated one is finished: it stays as an absent lot, and the next new lot reuses it.
    await a.req("POST", `/pantries/${pantry.id}/inventory-events`, { operationId: op(), type: "finished", adjustments: [{ ingredientId: ing, lotId: datedLot.id }] });

    expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: sp.id, quantity: { value: "0.5", unit: "kg" } }] })).status).toBe(201);
    let lots = await lotsOf(a, pantry.id, ing);
    expect(lots.filter((l) => l.quantityState === "known").map((l) => l.quantity)).toEqual([{ value: "700", unit: "g" }]);

    const list2 = await listOf(a, "/shopping-lists", false);
    expect((await purchase(a, list2.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: rowOf(list2, "spaghetti").id, quantity: { value: "500", unit: "g" }, expiresOn: "2027-02-01" }] })).status).toBe(201);
    lots = await lotsOf(a, pantry.id, ing);
    expect(lots).toHaveLength(2);
    const reused = lots.find((l) => l.id === datedLot.id)!;
    expect(reused).toMatchObject({ quantityState: "known", quantity: { value: "500", unit: "g" }, expiresOn: "2027-02-01", lastEvent: null });
  });

  it("the same through the pantry's own route: a purchase without a quantity, or with a date", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const list = await listOf(a, "/shopping-lists", false);
    const ing = rowOf(list, "guanciale").content!.ingredientId!;
    const res = await a.req("POST", `/pantries/${pantry.id}/inventory-events`, {
      operationId: op(),
      type: "purchase",
      adjustments: [
        { ingredientId: ing, quantity: null },
        { ingredientId: ing, quantity: { value: "150", unit: "g" }, expiresOn: "2027-01-05", packages: 1, packageQuantity: { value: "150", unit: "g" } },
      ],
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect((await lotsOf(a, pantry.id, ing)).map((l) => [l.quantityState, l.quantity, l.expiresOn]).sort()).toEqual(
      [
        ["known", { value: "150", unit: "g" }, "2027-01-05"],
        ["present_unknown", null, null],
      ].sort(),
    );
  });
});

describe("a recalculation after the shopping (spec §15.3)", () => {
  it("a row in a pantry counts as bought: more portions make a top-up, which can go in again for the top-up only", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const list = await listOf(a, "/shopping-lists", false);
    const sp = rowOf(list, "spaghetti");
    // Not ticked, but put in the pantry from the panel.
    expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: sp.id, quantity: sp.content!.missing }] })).status).toBe(201);

    const more = { recipes: [{ recipeVersionId: carbonara, targetYield: { kind: "servings", value: "8" } }] };
    const preview = await a.req("POST", `/shopping-lists/${list.id}/recalculate`, more);
    expect(preview.status).toBe(201);
    const current = (await a.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    const applied = await a.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.json.recalculationId, expectedVersion: current.version });
    expect(applied.status, JSON.stringify(applied.json)).toBe(200);
    const after = (applied.json as ShoppingList).items.find((i) => i.id === sp.id)!;
    // What was bought stays the snapshot; the growth is a top-up, and only that is left to add.
    expect(after.content!.missing).toEqual(sp.content!.missing);
    expect(after.topUp).not.toBeNull();
    expect(after.addedToPantry).toBeNull();
    // An untouched row in the pantry stays in it.
    const pecorino = rowOf(list, "pecorino romano");
    expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: pecorino.id, quantity: null }] })).status).toBe(201);
    const same = await a.req("POST", `/shopping-lists/${list.id}/recalculate`, more);
    const v = ((await a.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList).version;
    const again = (await a.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: same.json.recalculationId, expectedVersion: v })).json as ShoppingList;
    expect(again.items.find((i) => i.id === pecorino.id)!.addedToPantry).not.toBeNull();
  });
});

describe("what is not yours (AGENTS.md, condivisione.md §7.4, §8)", () => {
  it("someone else's list or pantry, a row of another list, a manual row: 404 or 422, and nothing moves", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const list = await listOf(a, "/shopping-lists", false);
    const mine = await pantryOf(a);
    const theirs = await pantryOf(b);
    const theirList = await listOf(b, "/shopping-lists", false);
    const row = rowOf(list, "spaghetti");
    const line = { itemId: row.id, quantity: { value: "500", unit: "g" } };

    expect((await purchase(b, list.id, { operationId: op(), pantryId: theirs.id, lines: [line] })).status).toBe(404);
    expect((await purchase(a, list.id, { operationId: op(), pantryId: theirs.id, lines: [line] })).status).toBe(404);
    expect((await purchase(a, list.id, { operationId: op(), pantryId: mine.id, lines: [{ ...line, itemId: rowOf(theirList, "spaghetti").id }] })).status).toBe(404);
    expect((await purchase(a, list.id, { operationId: op(), pantryId: mine.id, lines: [{ ...line, itemId: "00000000-0000-4000-8000-00000000dead" }] })).status).toBe(404);
    expect((await purchase(a, list.id, { operationId: "list:x:00000001", pantryId: mine.id, lines: [line] })).status).toBe(422);

    const withManual = (await a.req("POST", `/shopping-lists/${list.id}/items`, { name: "Tovaglioli" })).json as ShoppingList;
    const manual = withManual.items.find((i) => i.origin === "manual")!;
    const refused = await purchase(a, list.id, { operationId: op(), pantryId: mine.id, lines: [line, { itemId: manual.id, quantity: null }] });
    expect(refused.status).toBe(422);
    expect(refused.json.error.message).toContain("Tovaglioli");

    // Nothing of all that went anywhere.
    expect(await eventsOf(mine.id)).toHaveLength(0);
    expect(await eventsOf(theirs.id)).toHaveLength(0);
    const [{ n } = { n: -1 }] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from shopping_items where list_id = ${list.id} and added_to_pantry_at is not null`);
    expect(n).toBe(0);
  });
});

describe("a house (condivisione.md §6.1, §7.4, §10.1)", () => {
  async function house() {
    const anna = await ctx.account();
    const marco = await ctx.account();
    const ugo = await ctx.account();
    const h = (await anna.req("POST", "/houses", { name: "Casa Prova", displayName: "Anna" })).json as HouseDetail;
    const { token } = (await anna.req("POST", `/houses/${h.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
    await marco.req("POST", "/houses/join", { token, displayName: "Marco" });
    await ugo.req("POST", "/houses/join", { token, displayName: "Ugo" });
    expect((await ugo.req("POST", `/houses/${h.id}/leave`, {})).status).toBe(200);
    const pantry = await pantryOf(anna, `/houses/${h.id}/pantries`);
    return { anna, marco, ugo, h, pantry };
  }

  it("two members press at once: the rows go in once; the others see who; an ex member gets 404", async () => {
    const { anna, marco, ugo, h, pantry } = await house();
    const list = await listOf(anna, `/houses/${h.id}/shopping-lists`, false);
    const sp = rowOf(list, "spaghetti");
    const lines = [{ itemId: sp.id, quantity: { value: "500", unit: "g" } }];

    const [r1, r2] = await Promise.all([
      purchase(anna, list.id, { operationId: op(), pantryId: pantry.id, lines }),
      purchase(marco, list.id, { operationId: op(), pantryId: pantry.id, lines }),
    ]);
    expect([r1!.status, r2!.status].sort()).toEqual([200, 201]);
    const outs = [r1!.json, r2!.json] as ListPurchasesResult[];
    expect(outs.map((o) => o.added.length).sort()).toEqual([0, 1]);
    expect((await lotsOf(anna, pantry.id, sp.content!.ingredientId!)).map((l) => l.quantity)).toEqual([{ value: "500", unit: "g" }]);
    expect((await eventsOf(pantry.id)).filter((e) => e.type === "purchase")).toHaveLength(1);

    // Whoever did it, the other sees the name the house uses.
    const who = outs.find((o) => o.added.length === 1) === outs[0] ? "Anna" : "Marco";
    const seenBy = who === "Anna" ? marco : anna;
    const seen = (await seenBy.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    expect(seen.items.find((i) => i.id === sp.id)!.addedToPantry).toMatchObject({ by: { name: who, inHouse: true } });

    expect((await purchase(ugo, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: rowOf(list, "guanciale").id, quantity: null }] })).status).toBe(404);
  });

  it("a row on another member's private ingredient is named, and nothing goes in", async () => {
    const { anna, marco, h, pantry } = await house();
    const list = await listOf(anna, `/houses/${h.id}/shopping-lists`, false);
    const row = rowOf(list, "guanciale");
    const annaId = (await anna.req("GET", "/me")).json.principalId as string;
    const [own] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, status, owner_principal_id)
      values ('zz-guanciale-di-anna', 'zz guanciale di anna', 'mass', 'approved', ${annaId}) returning id`);
    await ctx.db.update(s.shoppingItems).set({ content: { ...row.content!, ingredientId: own!.id } }).where(eq(s.shoppingItems.id, row.id));
    const res = await purchase(marco, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: rowOf(list, "spaghetti").id, quantity: null }, { itemId: row.id, quantity: null }] });
    expect(res.status).toBe(422);
    expect(res.json.error.message).toContain("guanciale");
    expect(await eventsOf(pantry.id)).toHaveLength(0);
  });

  it("a house list goes only into its house's pantries; a personal list also into a pantry of one's houses", async () => {
    const { anna, h, pantry } = await house();
    const own = await pantryOf(anna);
    const houseList = await listOf(anna, `/houses/${h.id}/shopping-lists`, false);
    const line = { itemId: rowOf(houseList, "spaghetti").id, quantity: { value: "500", unit: "g" } };
    // Giulia must never learn what is in Anna's own pantry through a house list (§7.4).
    expect((await purchase(anna, houseList.id, { operationId: op(), pantryId: own.id, lines: [line] })).status).toBe(404);

    const personal = await listOf(anna, "/shopping-lists", false);
    const res = await purchase(anna, personal.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: rowOf(personal, "pecorino romano").id, quantity: { value: "200", unit: "g" } }] });
    expect(res.status).toBe(201);
    // A personal list shows no names.
    expect((res.json as ListPurchasesResult).list.items.find((i) => i.addedToPantry)!.addedToPantry!.by).toBeNull();
  });
});

describe("a merged ingredient (alimenti.md §3.6)", () => {
  it("a row whose ingredient was merged goes into the target, adding up to the lots stored on both", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const list = await listOf(a, "/shopping-lists", false);
    const row = rowOf(list, "spaghetti");
    const target = row.content!.ingredientId!;
    // A synthetic ingredient merged into spaghetti, as the catalogue would do it.
    const [merged] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, status, merged_into_id)
      values ('zz-spaghettoni-uniti', 'zz spaghettoni uniti', 'mass', 'merged', ${target}) returning id`);
    // The row was computed when it still pointed at the merged one; a lot was left on it too.
    await ctx.db
      .update(s.shoppingItems)
      .set({ content: { ...row.content!, ingredientId: merged!.id } })
      .where(eq(s.shoppingItems.id, row.id));
    await ctx.db.insert(s.pantryLots).values({ pantryId: pantry.id, ingredientId: merged!.id, quantityState: "known", quantity: "300", unit: "g" });

    const res = await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: row.id, quantity: { value: "500", unit: "g" } }] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const lots = await lotsOf(a, pantry.id, target);
    expect(lots.map((l) => l.quantity)).toEqual([{ value: "800", unit: "g" }]);
    const stored = await ctx.db.select().from(s.pantryLots).where(and(eq(s.pantryLots.pantryId, pantry.id), eq(s.pantryLots.quantityState, "known")));
    expect(stored).toHaveLength(1);
  });
});

describe("one product for several ingredients (spesa.md §5.5)", () => {
  const idOf = async (key: string) => (await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, key)))[0]!.id;
  const several = (l: ShoppingList) => l.items.find((i) => i.origin === "recipe" && !i.content!.ingredientId && i.content!.requirementIds.length > 1)!;
  const read = async (c: Client, l: ShoppingList) => (await c.req("GET", `/shopping-lists/${l.id}`)).json as ShoppingList;
  const names = (i: ShoppingItem) => i.pantryFoods?.map((x) => x.name);
  const setContent = (i: ShoppingItem, over: object) => ctx.db.update(s.shoppingItems).set({ content: { ...i.content!, ...over } }).where(eq(s.shoppingItems.id, i.id));

  /** Eggs and yolks: at the demo store both are one box of eggs. */
  async function eggs(c: Client, path = "/shopping-lists", ingredients = "2 uova\n4 tuorli\n200 g spaghetti") {
    const r = await recipe(c, input("Crema di prova", 2, ingredients));
    const res = await c.req("POST", path, { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const list = res.json as ShoppingList;
    return { list, box: several(list), version: r.shownVersion.id };
  }

  it("the row says what it can go in as, eggs first; the one chosen goes in, once; a retry is the same purchase", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const { list, box } = await eggs(a);
    const [egg, yolk] = [await idOf("uovo"), await idOf("tuorlo")];
    expect(box.pantryFoods).toEqual([{ ingredientId: egg, name: "uovo" }, { ingredientId: yolk, name: "tuorlo" }]);
    // The others don't have the choice, and a tick doesn't lose it.
    expect(rowOf(list, "spaghetti")).not.toHaveProperty("pantryFoods");
    const ticked = await a.req("PUT", `/shopping-lists/${list.id}/items/${box.id}/check`, { checked: true, expectedCheckVersion: box.checkVersion, operationId: op() });
    expect(ticked.status, JSON.stringify(ticked.json)).toBe(200);
    expect((ticked.json as ShoppingItem).pantryFoods).toEqual(box.pantryFoods);

    const quantity = box.content!.product!.purchased;
    const body = { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity, ingredientId: egg }] };
    const res = await purchase(a, list.id, body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json).toMatchObject({ added: [box.id], alreadyAdded: [] });
    expect((await lotsOf(a, pantry.id, egg)).map((l) => l.quantity)).toEqual([quantity]);
    expect(await lotsOf(a, pantry.id, yolk)).toEqual([]);

    const retry = await purchase(a, list.id, body);
    expect(retry.status).toBe(200);
    expect(retry.json).toMatchObject({ replayed: true, added: [box.id] });
    // The same operation with the other ingredient is another request; a new one finds the row already in.
    expect((await purchase(a, list.id, { ...body, lines: [{ ...body.lines[0]!, ingredientId: yolk }] })).status).toBe(409);
    const again = await purchase(a, list.id, { ...body, operationId: op(), lines: [{ ...body.lines[0]!, ingredientId: yolk }] });
    expect(again.json).toMatchObject({ added: [], alreadyAdded: [box.id] });
    expect((await eventsOf(pantry.id)).filter((e) => e.type === "purchase")).toHaveLength(1);
  });

  it("the other one can be chosen, without a quantity too: it stays unknown", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const { list, box } = await eggs(a);
    const yolk = await idOf("tuorlo");
    expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity: null, ingredientId: yolk }] })).status).toBe(201);
    expect(await lotsOf(a, pantry.id, yolk)).toMatchObject([{ quantity: null, quantityState: "present_unknown" }]);
    expect(await lotsOf(a, pantry.id, await idOf("uovo"))).toEqual([]);
  });

  it("yolks and whites alone: only what the recipes asked for, in the order of the names", async () => {
    const a = await ctx.account();
    const { box } = await eggs(a, "/shopping-lists", "3 tuorli\n2 albumi");
    expect(names(box)).toEqual(["albume", "tuorlo"]);
  });

  it("no choice, or one the row was not bought for: 422, a malformed id too; and nothing goes in", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const pantry = await pantryOf(a);
    const { list, box } = await eggs(a);
    const mine = (await b.req("GET", "/me")).json.principalId as string;
    const [secret] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, status, owner_principal_id)
      values ('zz-segreto-di-b', 'zz segreto di b', 'mass', 'approved', ${mine}) returning id`);
    const send = (line: Record<string, unknown>) => purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ quantity: null, ...line }] });
    const spaghetti = rowOf(list, "spaghetti");

    const none = await send({ itemId: box.id });
    expect(none.status).toBe(422);
    expect(none.json.error.message).toContain("uovo, tuorlo");
    for (const ingredientId of [await idOf("albume"), spaghetti.content!.ingredientId, secret!.id, "00000000-0000-4000-8000-00000000dead", "uovo"]) {
      const res = await send({ itemId: box.id, ingredientId });
      expect(res.status, String(ingredientId)).toBe(422);
      expect(JSON.stringify(res.json)).not.toContain("segreto");
    }
    // A row of one ingredient is that ingredient; saying so changes nothing.
    expect((await send({ itemId: spaghetti.id, ingredientId: await idOf("uovo") })).status).toBe(422);
    expect(await eventsOf(pantry.id)).toHaveLength(0);
    expect((await send({ itemId: spaghetti.id, ingredientId: spaghetti.content!.ingredientId })).status).toBe(201);
    // Not the owner's list, or pantry: 404 as for every row.
    const line = { itemId: box.id, quantity: null, ingredientId: await idOf("uovo") };
    expect((await purchase(b, list.id, { operationId: op(), pantryId: (await pantryOf(b)).id, lines: [line] })).status).toBe(404);
    expect((await purchase(a, list.id, { operationId: op(), pantryId: (await pantryOf(b)).id, lines: [line] })).status).toBe(404);
  });

  it("a row that no longer tells its ingredients says so, with an empty choice, and is refused", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const { list, box } = await eggs(a);
    await setContent(box, { requirementIds: ["line:x", "line:y"] });
    expect((await read(a, list)).items.find((i) => i.id === box.id)!.pantryFoods).toEqual([]);
    const res = await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity: null, ingredientId: await idOf("uovo") }] });
    expect(res.status).toBe(422);
    expect(res.json.error.message).toContain("non riusciamo a dire quali");
    expect(await eventsOf(pantry.id)).toHaveLength(0);
  });

  it("an ingredient merged since is the one it went into, also for a page that still shows the old one", async () => {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const { list, box } = await eggs(a);
    const egg = await idOf("uovo");
    const [merged] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, status, merged_into_id)
      values ('zz-uova-unite', 'zz uova unite', 'count', 'merged', ${egg}) returning id`);
    await setContent(box, { requirementIds: box.content!.requirementIds.map((r) => r.replace(egg, merged!.id)) });
    expect(names((await read(a, list)).items.find((i) => i.id === box.id)!)).toEqual(["uovo", "tuorlo"]);
    expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity: null, ingredientId: merged!.id }] })).status).toBe(201);
    expect(await lotsOf(a, pantry.id, egg)).toHaveLength(1);
  });

  it("a house: the same choice for everyone, once; another member's private ingredient is not offered", async () => {
    const { bianca, giulia, house } = await houseOf(await ctx.account(), await ctx.account());
    const pantry = await pantryOf(bianca, `/houses/${house.id}/pantries`);
    const { list, box } = await eggs(bianca, `/houses/${house.id}/shopping-lists`);
    expect(names((await read(giulia, list)).items.find((i) => i.id === box.id)!)).toEqual(["uovo", "tuorlo"]);

    const biancaId = (await bianca.req("GET", "/me")).json.principalId as string;
    const [own] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, status, owner_principal_id)
      values ('zz-uova-di-bianca', 'zz uova di bianca', 'count', 'approved', ${biancaId}) returning id`);
    await setContent(box, { requirementIds: [...box.content!.requirementIds, `ing:${own!.id}:count`] });
    const seenBy = async (c: Client) => names((await read(c, list)).items.find((i) => i.id === box.id)!);
    expect(await seenBy(bianca)).toEqual(["uovo", "tuorlo", "zz uova di bianca"]);
    expect(await seenBy(giulia)).toEqual(["uovo", "tuorlo"]);
    const refused = await purchase(giulia, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity: null, ingredientId: own!.id }] });
    expect(refused.status).toBe(422);
    expect(refused.json.error.message).not.toContain("bianca");

    const quantity = { value: "6", unit: "piece" };
    const press = (c: Client, ingredientId: string) => purchase(c, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity, ingredientId }] });
    const both = await Promise.all([press(bianca, await idOf("uovo")), press(giulia, await idOf("tuorlo"))]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect((await eventsOf(pantry.id)).filter((e) => e.type === "purchase")).toHaveLength(1);
  });

  /** Bought, put in the pantry as `key`, ticked, and the list computed again with that pantry. */
  async function recalculated(key: string, amount: string | null, ingredients?: string, store: string | null = DEMO_IDS.contextAlfa) {
    const a = await ctx.account();
    const pantry = await pantryOf(a);
    const { list, box, version } = await eggs(a, undefined, ingredients);
    const quantity = amount === null ? null : { value: amount, unit: "piece" };
    expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity, ingredientId: await idOf(key) }] })).status).toBe(201);
    await a.req("PUT", `/shopping-lists/${list.id}/items/${box.id}/check`, { checked: true, expectedCheckVersion: box.checkVersion, operationId: op() });
    const again = async () => {
      const preview = await a.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: version }], salesContextId: store, pantryId: pantry.id });
      expect(preview.status, JSON.stringify(preview.json)).toBe(201);
      const applied = await a.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.json.recalculationId, expectedVersion: (await read(a, list)).version });
      expect(applied.status, JSON.stringify(applied.json)).toBe(200);
      return (applied.json as ShoppingList).items.filter((i) => /uov|tuorl|album/.test(i.name));
    };
    const putIn = async (value: string) =>
      expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: box.id, quantity: { value, unit: "piece" }, ingredientId: await idOf(key) }] })).status).toBe(201);
    return { box, rows: await again(), again, putIn };
  }

  it.each([
    ["eggs and yolks", undefined, DEMO_IDS.contextAlfa],
    ["whites too, and then with no store", "2 uova\n4 tuorli\n2 albumi\n200 g spaghetti", null],
  ])("in as eggs, enough for the yolks as well (%s): a recalculation has nothing to buy, nor to ask", async (_, ingredients, store) => {
    const { box, rows, again } = await recalculated("uovo", "6", ingredients, store);
    for (const now of [rows, await again()]) {
      expect(now.map((i) => i.id)).toEqual([box.id]);
      expect(now[0]).toMatchObject({ checked: true, topUp: null, toCheck: false });
    }
  });

  it.each([
    ["as yolks", "tuorlo"],
    ["as eggs", "uovo"],
  ])("the needs of the box come apart, nobody knows how many went in (%s): still one row, to check, also the second time", async (_, key) => {
    const { box, rows, again } = await recalculated(key, null);
    for (const now of [rows, await again()]) {
      expect(now.map((i) => i.id)).toEqual([box.id]);
      expect(now[0]).toMatchObject({ checked: true, topUp: null, toCheck: true });
    }
  });

  it.each([["the same store", DEMO_IDS.contextAlfa], ["no store", null]])("one egg in, for two and four yolks: the five missing are asked for on the same row (%s)", async (_, store) => {
    const { box, rows } = await recalculated("uovo", "1", undefined, store);
    expect(rows.map((i) => i.id)).toEqual([box.id]);
    expect(rows[0]).toMatchObject({ checked: true, topUp: { value: "5", unit: "piece" } });
  });

  it("the missing ones bought and put in too: the next recalculation does not ask for them again", async () => {
    const { box, again, putIn } = await recalculated("uovo", "1");
    await putIn("5");
    for (const now of [await again(), await again()]) {
      expect(now.map((i) => i.id)).toEqual([box.id]);
      expect(now[0]).toMatchObject({ checked: true, topUp: null, toCheck: false });
    }
  });
});

describe("a product that is another food than its row's (spesa.md §5.6)", () => {
  const idOf = async (key: string) => (await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, key)))[0]!.id;
  async function sell(food: string, name: string, priceCents: number) {
    const [context] = await ctx.db.select().from(s.salesContexts).where(eq(s.salesContexts.id, DEMO_IDS.contextAlfa));
    const sold = { usableQuantity: "400", usableUnit: "g" as const, providerId: context!.providerId };
    const [p] = await ctx.db.insert(s.products).values({ ...sold, name, packageLabel: "400 g", scope: "public" }).returning({ id: s.products.id });
    await ctx.db.insert(s.productMatches).values({ productId: p!.id, ingredientId: await idOf(food), scope: "public" });
    await ctx.db.insert(s.priceObservations).values({ ...sold, productId: p!.id, contextId: DEMO_IDS.contextAlfa, priceCents, observedAt: new Date(Date.now() - 3_600_000), observedAtPrecision: "instant", sourceType: "demo" });
    return p!.id;
  }
  async function shopFor(c: Client, ingredients: string, over: object = {}) {
    const r = await recipe(c, input("Prova", 2, ingredients));
    const body = { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa, ...over };
    const res = await c.req("POST", "/shopping-lists", body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return { list: res.json as ShoppingList, body };
  }

  it("hamburgers for mince the shop doesn't have: said on the row, in the pantry as hamburgers, and the row is not asked for again", async () => {
    const a = await ctx.account();
    const burger = await idOf("hamburger");
    const productId = await sell("hamburger", "Hamburger finti", 539);
    const pantry = await pantryOf(a);
    const { list, body } = await shopFor(a, "750 g macinato di manzo", { pantryId: pantry.id });
    const row = list.items.find((i) => i.origin === "recipe")!;
    expect(row.content).toMatchObject({ uncertainty: null, product: { productId, packages: 2, costCents: 1078, substitutes: [{ ingredientId: burger, name: "hamburger di manzo" }] } });
    expect(row.pantryFoods).toEqual([{ ingredientId: burger, name: "hamburger di manzo" }]);

    // The same product is what «Cambia prodotto» offers.
    const offered = await a.req("GET", `/shopping-lists/${list.id}/items/${row.id}/products`);
    expect(offered.json.options).toMatchObject([{ productId, substitutes: [{ name: "hamburger di manzo" }] }]);

    expect((await purchase(a, list.id, { operationId: op(), pantryId: pantry.id, lines: [{ itemId: row.id, quantity: row.content!.product!.purchased, ingredientId: burger }] })).status).toBe(201);
    expect(await lotsOf(a, pantry.id, burger)).toMatchObject([{ quantity: { value: "800", unit: "g" } }]);
    expect(await lotsOf(a, pantry.id, await idOf("macinato-manzo"))).toEqual([]);
    // Whether they are enough for the mince is not for the count to say: the row says to check, and nothing is added.
    const plan = await a.req("POST", `/shopping-lists/${list.id}/recalculate`, body);
    const { version } = (await a.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    const after = (await a.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: plan.json.recalculationId, expectedVersion: version })).json as ShoppingList;
    expect(after.items).toMatchObject([{ id: row.id, topUp: null, toCheck: true }]);
  });

  it("the food itself, once the shop has it, is bought instead", async () => {
    const a = await ctx.account();
    const own = await sell("macinato-manzo", "Macinato finto", 990);
    const { list } = await shopFor(a, "400 g macinato di manzo");
    const row = list.items.find((i) => i.origin === "recipe")!;
    expect(row.content!.product).toMatchObject({ productId: own });
    expect(row.content!.product).not.toHaveProperty("substitutes");
  });

  it("grams of whole milk, sold by the litre: it weighs as «latte», its parent", async () => {
    const { list } = await shopFor(await ctx.account(), "1587,5 g di latte intero");
    expect(list.items.find((i) => i.origin === "recipe")!.content).toMatchObject({ uncertainty: null, product: { packages: 2, costCents: 330 } });
  });
});
