import type { ItemProducts, Recalculation, ShoppingList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { zonedDate } from "@boh/domain";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "./harness.ts";
import { createTestContext } from "./harness.ts";
import { apply, get, input, recipe, row } from "./week.ts";

/** The day of the shopping (docs/algoritmi/spesa.md §6.5, S8). With the card the spaghetti at Beta are 0,87 € for 30 days, then 1,09 €. */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx?.dispose());

const inDays = (n: number) => zonedDate(new Date(Date.now() + n * 86_400_000));
const product = (l: ShoppingList) => row(l, "spaghetti").content!.product!;

describe("the day of the shopping (S8)", () => {
  it("the list takes the offers of that day, keeps it and says when the offer ends", async () => {
    const a: Client = await ctx.operator();
    await a.req("PUT", `/sales-contexts/${DEMO_IDS.contextBeta}/loyalty-card`, { has: true });
    const r = await recipe(a, input("Spaghetti di sabato", 2, "200 g di spaghetti"));
    const recipes = [{ recipeVersionId: r.shownVersion.id }];
    const made = await a.req("POST", "/shopping-lists", { recipes, salesContextId: DEMO_IDS.contextBeta });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    let list = made.json as ShoppingList;
    expect([list.context.shoppingDate, product(list).costCents, product(list).offerDay]).toEqual([null, 87, undefined]);

    let changes: Recalculation["changes"] = [];
    const again = async (more: object) => {
      const now = await get(a, list.id);
      const preview = await a.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes, salesContextId: DEMO_IDS.contextBeta, ...more });
      expect(preview.status, JSON.stringify(preview.json)).toBe(201);
      changes = (preview.json as Recalculation).changes;
      list = await apply(a, now, preview.json);
      return [list.context.shoppingDate, product(list).costCents, product(list).offerDay?.kind];
    };
    const day = inDays(40);
    expect(await again({ shoppingDate: day })).toEqual([day, 109, "until"]);
    expect(changes).toMatchObject([{ kind: "update", cost: { beforeCents: 87, afterCents: 109 } }]);
    // A page of before doesn't know the day: the list keeps it.
    expect(await again({})).toEqual([day, 109, "until"]);

    const products = async () => ((await a.req("GET", `/shopping-lists/${list.id}/items/${row(list, "spaghetti").id}/products`)).json as ItemProducts).options.find((o) => o.productId === product(list).productId)!;
    expect(await products()).toMatchObject({ costCents: 109, offerDay: { kind: "until" } });

    const copy = await a.req("POST", `/shopping-lists/${list.id}/copy`, {});
    expect((copy.json as ShoppingList).context.shoppingDate).toBe(day);

    // Once past it is as if nobody had said it.
    await ctx.db.update(s.shoppingLists).set({ shoppingDate: inDays(-2) }).where(eq(s.shoppingLists.id, list.id));
    expect((await get(a, list.id)).context.shoppingDate).toBeNull();
    expect(await again({})).toEqual([null, 87, undefined]);

    expect(await again({ shoppingDate: day })).toEqual([day, 109, "until"]);
    expect(await again({ shoppingDate: null })).toEqual([null, 87, undefined]);
    expect((await a.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes, shoppingDate: "2026-02-30" })).status).toBe(422);
  });
});
