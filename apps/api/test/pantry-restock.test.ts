import type { HouseDetail, HouseInviteCreated, ListPurchasesResult, PantryDetail, PantryOutlook, PantrySummary, RecipeDetail, RecipeList, ShoppingList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 3 of docs/algoritmi/frigo.md §10: «Da tenere sempre» and «Da ricomprare» from facts
 * (finished, thrown away, missing, under the threshold; §5.1, §5.5), and the next list proposes
 * them (§8.2). Access as for the pantry (condivisione.md §8.4): mine or my house's, else 404.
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

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}
const pantryOf = async (c: Client, path = "/pantries") => (await c.req("POST", path, { name: "Casa" })).json as PantrySummary;
const outlookOf = async (c: Client, pantryId: string) => {
  const res = await c.req("GET", `/pantries/${pantryId}/outlook`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as PantryOutlook;
};
const staple = (c: Client, pantryId: string, ingredient: string, body: Record<string, unknown> = {}) => c.req("PUT", `/pantries/${pantryId}/staples/${ingredient}`, body);
const addLot = async (c: Client, pantryId: string, body: Record<string, unknown>) => {
  const res = await c.req("POST", `/pantries/${pantryId}/lots`, body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as PantryDetail;
};
const event = (c: Client, pantryId: string, body: Record<string, unknown>) => c.req("POST", `/pantries/${pantryId}/inventory-events`, { operationId: op(), ...body });
const listOf = async (c: Client, body: Record<string, unknown>, path = "/shopping-lists"): Promise<ShoppingList> => {
  const res = await c.req("POST", path, { recipes: [{ recipeVersionId: carbonara }], ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as ShoppingList;
};
const restockRowsOf = (l: ShoppingList) => l.items.filter((i) => i.origin === "restock");

describe("«Da tenere sempre» (frigo.md §5.1)", () => {
  it("marks, changes the threshold and unmarks; the same request twice changes nothing", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    expect(await outlookOf(a, p.id)).toEqual({ pantryId: p.id, staples: [], restock: [], expiring: [] });

    const first = await staple(a, p.id, latte);
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const o1 = first.json as PantryOutlook;
    expect(o1.staples).toMatchObject([{ ingredient: { id: latte, name: "latte intero", dimension: "volume" }, threshold: null, recorded: null, version: 0 }]);
    // Again, the same desired state: no new version (spec §21.4).
    expect(((await staple(a, p.id, latte)).json as PantryOutlook).staples[0]!.version).toBe(0);

    const withThreshold = (await staple(a, p.id, latte, { threshold: { value: "1", unit: "l" }, expectedVersion: 0 })).json as PantryOutlook;
    expect(withThreshold.staples[0]).toMatchObject({ threshold: { value: "1", unit: "l" }, version: 1 });
    // Another phone still on version 0 wants another threshold: a conflict, not overwritten.
    const stale = await staple(a, p.id, latte, { threshold: { value: "2", unit: "l" }, expectedVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("VERSION_CONFLICT");
    // The same threshold from the stale phone is what is there already: a success.
    expect((await staple(a, p.id, latte, { threshold: { value: "1000", unit: "ml" }, expectedVersion: 0 })).status).toBe(200);

    // Marking it again, from a page that did not show it as marked yet, leaves the threshold.
    expect(((await staple(a, p.id, latte)).json as PantryOutlook).staples[0]).toMatchObject({ threshold: { value: "1", unit: "l" }, version: 1 });
    // null takes it away.
    expect(((await staple(a, p.id, latte, { threshold: null, expectedVersion: 1 })).json as PantryOutlook).staples[0]).toMatchObject({ threshold: null, version: 2 });

    expect((await a.req("DELETE", `/pantries/${p.id}/staples/${latte}`)).status).toBe(204);
    expect((await a.req("DELETE", `/pantries/${p.id}/staples/${latte}`)).status).toBe(204);
    expect((await outlookOf(a, p.id)).staples).toEqual([]);
    // A threshold saved from a page that still showed it does not bring it back.
    const gone = await staple(a, p.id, latte, { threshold: { value: "1", unit: "l" }, expectedVersion: 2 });
    expect(gone.status).toBe(409);
    expect(gone.json.error.message).toContain("non è più tra le cose da tenere sempre");
    expect((await outlookOf(a, p.id)).staples).toEqual([]);
  });

  it("the threshold is in the ingredient's base dimension, and positive", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    const grams = await staple(a, p.id, latte, { threshold: { value: "500", unit: "g" } });
    expect(grams.status).toBe(422);
    expect(grams.json.error.message).toContain("millilitri");
    expect((await staple(a, p.id, latte, { threshold: { value: "0", unit: "ml" } })).status).toBe(422);
    expect((await outlookOf(a, p.id)).staples).toEqual([]);
  });

  it("someone else's pantry, an unknown ingredient or a malformed id: 404, and nothing written", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    expect((await staple(a, p.id, latte)).status).toBe(200);
    expect((await b.req("GET", `/pantries/${p.id}/outlook`)).status).toBe(404);
    expect((await staple(b, p.id, latte)).status).toBe(404);
    expect((await b.req("DELETE", `/pantries/${p.id}/staples/${latte}`)).status).toBe(404);
    expect((await a.req("GET", "/pantries/not-a-uuid/outlook")).status).toBe(404);
    expect((await staple(a, p.id, "00000000-0000-4000-8000-00000000abcd")).status).toBe(404);
    expect((await staple(a, p.id, "nope")).status).toBe(404);
    expect((await outlookOf(a, p.id)).staples).toHaveLength(1);
    // A guest has no pantry at all.
    const guest = new Client(ctx.app);
    expect((await guest.req("GET", `/pantries/${p.id}/outlook`)).status).toBe(401);
  });
});

describe("«Da ricomprare» from facts (frigo.md §5.5)", () => {
  it("finished, thrown away, missing; a lot «non so quanto» or another bottle keeps it out", async () => {
    const a = await ctx.account();
    const [latte, spaghetti, pecorino, guanciale, uova] = (await Promise.all(["latte intero", "spaghetti", "pecorino romano", "guanciale", "uovo"].map((n) => ingredientId(a, n)))) as [string, string, string, string, string];
    const p = await pantryOf(a);
    let d = await addLot(a, p.id, { ingredientId: latte, quantityState: "known", quantity: { value: "1", unit: "l" } });
    d = await addLot(a, p.id, { ingredientId: spaghetti, quantityState: "known", quantity: { value: "500", unit: "g" } });
    d = await addLot(a, p.id, { ingredientId: pecorino, quantityState: "present_unknown" });
    d = await addLot(a, p.id, { ingredientId: uova, quantityState: "known", quantity: { value: "6", unit: "piece" } });
    d = await addLot(a, p.id, { ingredientId: uova, quantityState: "known", quantity: { value: "4", unit: "piece" } });
    for (const i of [latte, spaghetti, pecorino, guanciale, uova]) expect((await staple(a, p.id, i)).status).toBe(200);

    const lotOf = (id: string) => d.lots.find((l) => l.ingredient.id === id)!;
    expect((await event(a, p.id, { type: "finished", adjustments: [{ ingredientId: latte, lotId: lotOf(latte).id }] })).status).toBe(201);
    expect((await event(a, p.id, { type: "discarded", adjustments: [{ lotId: lotOf(spaghetti).id, reason: "spoiled" }] })).status).toBe(201);
    // One box of eggs in the bin, the other still there: not to buy.
    expect((await event(a, p.id, { type: "discarded", adjustments: [{ lotId: lotOf(uova).id }] })).status).toBe(201);

    const o = await outlookOf(a, p.id);
    expect(o.restock.map((r) => [r.ingredient.name, r.reason])).toEqual([
      ["guanciale", "missing"],
      ["latte intero", "finished"],
      ["spaghetti", "discarded"],
    ]);
    const milk = o.restock.find((r) => r.ingredient.id === latte)!;
    // The last time it came in as 1 l: that is the suggestion. Who and when, from the event.
    expect(milk).toMatchObject({ suggested: { value: "1", unit: "l" }, lastEvent: { type: "finished", byMe: true }, inList: null });
    expect(o.restock.find((r) => r.ingredient.id === guanciale)!.suggested).toBeNull();
    // The pecorino «non so quanto» stays out: unknown never becomes a reason to buy.
    expect(o.staples.find((x) => x.ingredient.id === pecorino)!.recorded).toBeNull();
    expect(o.staples.find((x) => x.ingredient.id === uova)!.recorded).toEqual({ value: "4", unit: "piece" });
  });

  it("under the threshold by what the pantry records; it leaves when bought or corrected", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    const d = await addLot(a, p.id, { ingredientId: latte, quantityState: "known", quantity: { value: "300", unit: "ml" } });
    await staple(a, p.id, latte, { threshold: { value: "1", unit: "l" } });
    expect((await outlookOf(a, p.id)).restock).toMatchObject([
      // 700 ml are missing, more than the 300 ml that came in last time.
      { reason: "below_threshold", recorded: { value: "300", unit: "ml" }, threshold: { value: "1", unit: "l" }, suggested: { value: "700", unit: "ml" } },
    ]);
    // Corrected by hand to 1,2 l: no longer under the threshold.
    const lot = d.lots[0]!;
    const fixed = await a.req("PATCH", `/pantries/${p.id}/lots/${lot.id}`, { expectedVersion: lot.version, quantityState: "known", quantity: { value: "1.2", unit: "l" }, expiresOn: null, note: null });
    expect(fixed.status).toBe(200);
    expect((await outlookOf(a, p.id)).restock).toEqual([]);
  });
});

describe("the next list proposes them (frigo.md §8.2)", () => {
  it("a new list with the pantry gets the restock rows, once; another active list with them keeps them out", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    await staple(a, p.id, latte, { threshold: { value: "1", unit: "l" } });

    const list = await listOf(a, { pantryId: p.id, salesContextId: DEMO_IDS.contextAlfa });
    const rows = restockRowsOf(list);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "latte intero",
      department: "latticini_uova",
      restock: { reason: "missing", recorded: null, threshold: { value: "1", unit: "l" } },
      content: { ingredientId: latte, required: { value: "1", unit: "l" }, missing: { value: "1", unit: "l" }, product: null, recipes: [] },
    });
    // The recipe rows are there as before.
    expect(list.items.some((i) => i.origin === "recipe" && i.content?.name === "spaghetti")).toBe(true);
    // No price yet for it: the total says one more row without a price.
    expect(list.totals.complete).toBe(false);

    expect((await outlookOf(a, p.id)).restock[0]!.inList).toEqual({ id: list.id, name: list.name });
    // The next list does not propose it again while this one has it to buy.
    expect(restockRowsOf(await listOf(a, { pantryId: p.id }))).toEqual([]);
    // A restock row is that ingredient: it is not renamed into another one.
    const rename = await a.req("PATCH", `/shopping-lists/${list.id}/items/${rows[0]!.id}`, { expectedVersion: rows[0]!.version, name: "latte di soia" });
    expect(rename.status).toBe(422);
    expect(rename.json.error.message).toContain("vengono dalla dispensa");
    // Ticked, it is bought, even before it goes into the pantry: proposed again.
    const ticked = await a.req("PUT", `/shopping-lists/${list.id}/items/${rows[0]!.id}/check`, { checked: true });
    expect(ticked.status, JSON.stringify(ticked.json)).toBe(200);
    expect((await outlookOf(a, p.id)).restock[0]!.inList).toBeNull();
    await a.req("PUT", `/shopping-lists/${list.id}/items/${rows[0]!.id}/check`, { checked: false });
    expect((await outlookOf(a, p.id)).restock[0]!.inList).toEqual({ id: list.id, name: list.name });
    // Archived, it no longer counts.
    const current = (await a.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    await a.req("PATCH", `/shopping-lists/${list.id}`, { expectedVersion: current.version, status: "archived" });
    expect(restockRowsOf(await listOf(a, { pantryId: p.id }))).toHaveLength(1);
  });

  it("not without a pantry, not when the person says no", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    await staple(a, p.id, latte);
    expect(restockRowsOf(await listOf(a, {}))).toEqual([]);
    expect(restockRowsOf(await listOf(a, { pantryId: p.id, restock: false }))).toEqual([]);
  });

  it("a recalculation keeps them; bought into the pantry, they record where they came from and leave «Da ricomprare»", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    await staple(a, p.id, latte);
    const list = await listOf(a, { pantryId: p.id });
    const row = restockRowsOf(list)[0]!;

    const preview = await a.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: carbonara, targetYield: { kind: "servings", value: "4" } }], pantryId: p.id });
    expect(preview.status, JSON.stringify(preview.json)).toBe(201);
    expect(preview.json.changes.some((c: { itemId: string | null }) => c.itemId === row.id)).toBe(false);
    const applied = await a.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.json.recalculationId, expectedVersion: list.version });
    expect(applied.status, JSON.stringify(applied.json)).toBe(200);
    expect(restockRowsOf(applied.json as ShoppingList).map((r) => r.id)).toEqual([row.id]);

    const res = await a.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: op(), pantryId: p.id, lines: [{ itemId: row.id, quantity: { value: "1", unit: "l" } }] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect((res.json as ListPurchasesResult).added).toEqual([row.id]);
    const [ev] = await ctx.db.select().from(s.inventoryEvents).where(and(eq(s.inventoryEvents.pantryId, p.id), eq(s.inventoryEvents.type, "purchase")));
    expect(ev!.adjustments).toEqual([{ ingredientId: latte, quantity: { value: "1", unit: "l" }, fromRestock: "fact" }]);
    const o = await outlookOf(a, p.id);
    expect(o.restock).toEqual([]);
    expect(o.staples[0]!.recorded).toEqual({ value: "1000", unit: "ml" });
  });
});

describe("a house (frigo.md §8.3, condivisione.md §6.1)", () => {
  async function house() {
    const anna = await ctx.account();
    const marco = await ctx.account();
    const ugo = await ctx.account();
    const h = (await anna.req("POST", "/houses", { name: "Casa Prova", displayName: "Anna" })).json as HouseDetail;
    const { token } = (await anna.req("POST", `/houses/${h.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
    await marco.req("POST", "/houses/join", { token, displayName: "Marco" });
    await ugo.req("POST", "/houses/join", { token, displayName: "Ugo" });
    const pantry = await pantryOf(anna, `/houses/${h.id}/pantries`);
    return { anna, marco, ugo, h, pantry };
  }

  it("the staples are the house's: any member changes them, everyone sees who finished it; who left gets 404", async () => {
    const { anna, marco, ugo, h, pantry } = await house();
    const latte = await ingredientId(anna, "latte intero");
    expect((await staple(marco, pantry.id, latte)).status).toBe(200);
    const d = await addLot(anna, pantry.id, { ingredientId: latte, quantityState: "known", quantity: { value: "1", unit: "l" } });
    expect((await event(marco, pantry.id, { type: "finished", adjustments: [{ ingredientId: latte, lotId: d.lots[0]!.id }] })).status).toBe(201);
    const seen = await outlookOf(anna, pantry.id);
    expect(seen.restock).toMatchObject([{ reason: "finished", lastEvent: { byMe: false, by: { name: "Marco", inHouse: true } } }]);

    // A house list proposes it; Marco then sees it is already in that list.
    const list = await listOf(anna, { pantryId: pantry.id }, `/houses/${h.id}/shopping-lists`);
    expect(restockRowsOf(list)).toHaveLength(1);
    expect((await outlookOf(marco, pantry.id)).restock[0]!.inList).toEqual({ id: list.id, name: list.name });

    expect((await ugo.req("POST", `/houses/${h.id}/leave`, {})).status).toBe(200);
    expect((await ugo.req("GET", `/pantries/${pantry.id}/outlook`)).status).toBe(404);
    expect((await staple(ugo, pantry.id, latte, { threshold: { value: "2", unit: "l" } })).status).toBe(404);
    expect((await ugo.req("DELETE", `/pantries/${pantry.id}/staples/${latte}`)).status).toBe(404);
    expect((await outlookOf(anna, pantry.id)).staples[0]!.threshold).toBeNull();
    // Anna sets a threshold; Marco, on a page from before, taps «Tieni sempre»: it stays.
    expect((await staple(anna, pantry.id, latte, { threshold: { value: "2", unit: "l" }, expectedVersion: 0 })).status).toBe(200);
    expect(((await staple(marco, pantry.id, latte)).json as PantryOutlook).staples[0]!.threshold).toEqual({ value: "2", unit: "l" });
  });

  it("another member's private ingredient as a staple is not shown, nor proposed", async () => {
    const { anna, marco, h, pantry } = await house();
    const annaId = (await anna.req("GET", "/me")).json.principalId as string;
    const [own] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, status, owner_principal_id)
      values ('zz-latte-di-anna', 'zz latte di anna', 'volume', 'approved', ${annaId}) returning id`);
    expect((await staple(anna, pantry.id, own!.id)).status).toBe(200);
    expect((await outlookOf(anna, pantry.id)).restock.map((r) => r.ingredient.id)).toEqual([own!.id]);
    expect(await outlookOf(marco, pantry.id)).toMatchObject({ staples: [], restock: [] });
    // Marco cannot name it either: unknown to him, as a missing one.
    expect((await staple(marco, pantry.id, own!.id)).status).toBe(404);
    expect(restockRowsOf(await listOf(marco, { pantryId: pantry.id }, `/houses/${h.id}/shopping-lists`))).toEqual([]);
  });
});

describe("a merged ingredient (alimenti.md §3.6)", () => {
  it("a staple left on what was merged reads as the target, once; marking the target updates it", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryOf(a);
    const [merged] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, status, merged_into_id)
      values (${`zz-latte-unito-${opSeq}`}, 'zz latte unito', 'volume', 'merged', ${latte}) returning id`);
    // The staple and a lot were stored on it before the merge.
    await ctx.db.insert(s.pantryStaples).values({ pantryId: p.id, ingredientId: merged!.id, thresholdQuantity: "1", thresholdUnit: "l" });
    await ctx.db.insert(s.pantryLots).values({ pantryId: p.id, ingredientId: merged!.id, quantityState: "known", quantity: "200", unit: "ml" });
    await addLot(a, p.id, { ingredientId: latte, quantityState: "known", quantity: { value: "300", unit: "ml" } });

    const o = await outlookOf(a, p.id);
    expect(o.staples).toMatchObject([{ ingredient: { id: latte, name: "latte intero" }, recorded: { value: "500", unit: "ml" } }]);
    expect(o.restock).toMatchObject([{ ingredient: { id: latte }, reason: "below_threshold", recorded: { value: "500", unit: "ml" } }]);

    // Marking the target (by its id or by the merged one) changes that row: still one.
    expect((await staple(a, p.id, merged!.id, { threshold: { value: "400", unit: "ml" } })).status).toBe(200);
    const rows = await ctx.db.select().from(s.pantryStaples).where(eq(s.pantryStaples.pantryId, p.id)).orderBy(asc(s.pantryStaples.createdAt));
    expect(rows.map((r) => [r.ingredientId, r.thresholdUnit])).toEqual([[latte, "ml"]]);
    expect((await outlookOf(a, p.id)).restock).toEqual([]);
    expect((await a.req("DELETE", `/pantries/${p.id}/staples/${latte}`)).status).toBe(204);
    expect(await ctx.db.select().from(s.pantryStaples).where(eq(s.pantryStaples.pantryId, p.id))).toEqual([]);
  });
});
