import { randomUUID } from "node:crypto";
import type { ListPrices, ShoppingList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { get, input, recipe, row } from "./week.ts";

/** «Aggiorna i prezzi» (docs/algoritmi/spesa.md A.9, S13). At Beta the spaghetti cost 1,09 €, 0,87 € with the card. */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx?.dispose());

async function listOf(c: Client, over: object = { salesContextId: DEMO_IDS.contextBeta }): Promise<ShoppingList> {
  const r = await recipe(c, input("Cena che cambia prezzo", 2, "200 g di spaghetti\n0,1 g di zafferano"));
  const made = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], ...over });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json as ShoppingList;
}
async function prices(c: Client, id: string): Promise<ListPrices> {
  const res = await c.req("GET", `/shopping-lists/${id}/prices`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as ListPrices;
}
const card = async (c: Client, has: boolean) => expect((await c.req("PUT", `/sales-contexts/${DEMO_IDS.contextBeta}/loyalty-card`, { has })).status).toBe(200);
const update = (c: Client, l: { id: string; version: number }) => c.req("POST", `/shopping-lists/${l.id}/prices`, { expectedVersion: l.version });
const computedAt = async (id: string) => (await ctx.db.select({ at: s.shoppingLists.computedAt }).from(s.shoppingLists).where(eq(s.shoppingLists.id, id)))[0]!.at;
const costOf = (l: ShoppingList) => row(l, "spaghetti").content!.product!.costCents;

describe("the prices of a list, looked at again (S13)", () => {
  it("says what changed and writes nothing; the button changes only the price", async () => {
    const a = await ctx.operator();
    const list = await listOf(a);
    expect(await prices(a, list.id)).toEqual({ version: list.version, changes: [] });
    await card(a, true);
    const seen = await prices(a, list.id);
    expect(seen.changes).toEqual([{ itemId: row(list, "spaghetti").id, name: expect.stringMatching(/spaghetti/i), beforeCents: 109, afterCents: 87 }]);
    expect(costOf(await get(a, list.id))).toBe(109);

    const res = await update(a, list);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const next = res.json as ShoppingList;
    expect(costOf(next)).toBe(87);
    expect(next.version).toBe(list.version + 1);
    expect(next.items.map((i) => [i.id, i.name, i.state, i.content?.missing])).toEqual(list.items.map((i) => [i.id, i.name, i.state, i.content?.missing]));
    expect((await prices(a, list.id)).changes).toEqual([]);
    // The version of before is no longer the list.
    expect((await update(a, list)).status).toBe(409);
  });

  it("a ticked row keeps the price it was bought at", async () => {
    const a = await ctx.operator();
    await card(a, false);
    const list = await listOf(a);
    const item = row(list, "spaghetti");
    expect((await a.req("PUT", `/shopping-lists/${list.id}/items/${item.id}/check`, { checked: true, expectedCheckVersion: item.checkVersion, operationId: randomUUID() })).status).toBe(200);
    await card(a, true);
    // Told anyway: the page needs it if the tick is taken back.
    expect((await prices(a, list.id)).changes).toMatchObject([{ itemId: item.id, beforeCents: 109, afterCents: 87 }]);
    const now = await get(a, list.id);
    const computed = await computedAt(list.id);
    expect((await update(a, now)).status).toBe(200);
    expect(costOf(await get(a, list.id))).toBe(109);
    // The list is of today, with a row bought too.
    expect(await computedAt(list.id)).not.toEqual(computed);
  });

  it("without a store, or archived, there is nothing to say", async () => {
    const a = await ctx.operator();
    await card(a, false);
    const bare = await listOf(a, {});
    expect((await prices(a, bare.id)).changes).toEqual([]);
    expect((await update(a, bare)).status).toBe(422);
    const list = await listOf(a);
    await card(a, true);
    await ctx.db.update(s.shoppingLists).set({ status: "archived" }).where(eq(s.shoppingLists.id, list.id));
    expect((await prices(a, list.id)).changes).toEqual([]);
  });

  it("whose card it was matters: another person's count is not theirs to correct", async () => {
    const a = await ctx.operator();
    await card(a, false);
    const list = await listOf(a);
    await card(a, true);
    const other = await ctx.operator();
    expect((await other.req("GET", `/shopping-lists/${list.id}/prices`)).status).toBe(404);
    // The same list in a house, computed last by somebody else.
    const house = await a.req("POST", "/houses", { name: "Casa dei prezzi", displayName: "Prova" });
    expect(house.status, JSON.stringify(house.json)).toBe(201);
    await ctx.db.update(s.shoppingLists).set({ houseId: (house.json as { id: string }).id, ownerPrincipalId: null }).where(eq(s.shoppingLists.id, list.id));
    expect((await prices(a, list.id)).changes).toHaveLength(1);
    await ctx.db.update(s.shoppingLists).set({ sourceQuoteId: null }).where(eq(s.shoppingLists.id, list.id));
    expect((await prices(a, list.id)).changes).toEqual([]);
  });
});
