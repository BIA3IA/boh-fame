import type { HouseDetail, HouseInviteCreated, PantrySummary, RecipeDetail, RecipeInput, ShoppingList } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { type Client, createTestContext } from "./harness.ts";

/**
 * An account goes while a list stays to its house. What the list points to (the pantry, the
 * purchase, the recipe, who ticked) goes with the account, and one deletion touches the same row
 * more than once: Postgres then checks all its foreign keys again, also towards rows already gone
 * (23503), and nobody could delete the account.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.dispose();
});

const input: RecipeInput = {
  title: "Farro in bianco",
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
  difficulty: "easy",
  categories: [],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText("200 g di farro"),
  steps: parseStepsText("Cuocete e servite."),
};

const long = "2020-01-01T00:00:00.000Z";
/** The two ways an account goes. */
const BOTH: Array<[string, (c: Client) => Promise<void>]> = [
  [
    "DELETE /me/data",
    async (c) => {
      const res = await c.req("DELETE", "/me/data", { confirm: true });
      expect(res.status, JSON.stringify(res.json)).toBe(204);
    },
  ],
  [
    "the nightly cleanup of an idle account",
    async (c) => {
      const id = (await c.req("GET", "/me")).json.principalId as string;
      await ctx.db.execute(sql`update principals set expires_at = ${long}::timestamptz, last_active_at = ${long}::timestamptz where id = ${id}`);
      expect((await runRetention(ctx.db, ctx.config, new Date())).accounts).toBeGreaterThanOrEqual(1);
    },
  ],
];

describe("the account goes, the list stays to the house", () => {
  it.each(BOTH)("%s of who put the shopping in their own pantry and then gave the list to the house", async (_how, go) => {
    const bianca = await ctx.account();
    const giulia = await ctx.account();
    const house = (await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json as HouseDetail;
    const { token } = (await bianca.req("POST", `/houses/${house.id}/invites`, {})).json as HouseInviteCreated;
    expect((await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).status).toBeLessThan(300);
    const pantry = (await giulia.req("POST", "/pantries", { name: "La mia" })).json as PantrySummary;
    const farro = (await giulia.req("POST", "/recipes", input)).json as RecipeDetail;
    const made = await giulia.req("POST", "/shopping-lists", { name: "Spesa", recipes: [{ recipeVersionId: farro.shownVersion.id }], pantryId: pantry.id });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const list = made.json as ShoppingList;
    const item = list.items.find((i) => i.name.toLowerCase().includes("farro"))!;
    expect((await giulia.req("PUT", `/shopping-lists/${list.id}/items/${item.id}/check`, { checked: true })).status).toBe(200);
    const bought = await giulia.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: crypto.randomUUID(), pantryId: pantry.id, lines: [{ itemId: item.id, quantity: { value: "200", unit: "g" } }] });
    expect(bought.status, JSON.stringify(bought.json)).toBe(201);
    const moved = await giulia.req("POST", `/shopping-lists/${list.id}/move-to-house`, { houseId: house.id });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);

    await go(giulia);

    const after = await bianca.req("GET", `/shopping-lists/${list.id}`);
    expect(after.status).toBe(200);
    expect((after.json as ShoppingList).items.find((i) => i.id === item.id)).toMatchObject({ checked: true, checkedBy: { name: null, inHouse: false } });
    const [row] = await ctx.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.id, item.id));
    expect(row).toMatchObject({ addedToPantryEventId: null, addedToPantryByPrincipalId: null, checkedByPrincipalId: null });
    const [kept] = await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, list.id));
    expect(kept).toMatchObject({ houseId: house.id, pantryId: null, createdByPrincipalId: null });
    expect(await ctx.db.select().from(s.pantries).where(eq(s.pantries.id, pantry.id))).toHaveLength(0);
  });
});
