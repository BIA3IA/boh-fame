import type { Recalculation, RecipeDetail, ShoppingList } from "@boh/contracts";
import { flagListsWithOldDoses, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { apply, calendarOf, get, input, put, recipe, row, shop } from "./week.ts";

/**
 * Segnalazione del 24/12/2026: a recipe whose source writes only «400» or «34» had its doses
 * divided by that number in the list. It is computed as written, the row says so, the lists
 * made before say their doses are wrong, and a counted food reads in its own word, rounded up
 * (docs/decisions.md, «Lista: dosi scritte e pezzi interi»). Synthetic recipes only.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => new Date("2026-12-24T10:00:00Z") });
});
afterAll(async () => ctx?.dispose());

const BARE = ["400", "34", "750", "260", "50", "32", "30", "24", "18", "15", "14"];

/** A recipe whose source wrote only a number: the yield is unknown and keeps that text. */
async function bare(c: Client, raw: string, ingredients: string): Promise<RecipeDetail> {
  const r = await recipe(c, input(`Prova da ${raw}`, 4, ingredients));
  await ctx.db.update(s.recipeVersions).set({ yieldRaw: raw, yieldKind: "unknown", yieldValue: null }).where(eq(s.recipeVersions.id, r.shownVersion.id));
  return r;
}

describe("a recipe that writes only a number goes in the list as written", () => {
  it.each(BARE)("«%s»: 100 g stay 100 g for two people, and the row says the doses are the recipe's", async (raw) => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const r = await bare(c, raw, "100 g di ceci\n2 spicchi d'aglio");
    await put(c, cal.id, "2026-12-28", "dinner", r, 2);
    const list = await shop(c, cal.id, { from: "2026-12-28", to: "2026-12-28" });
    const ceci = row(list, "ceci");
    expect(ceci.content!.required).toEqual({ value: "100", unit: "g" });
    expect(ceci.content!.recipes).toEqual([{ recipeId: r.id, title: r.title, asWritten: true }]);
    // Garlic is weighed in heads: two cloves read as two cloves.
    expect(row(list, "aglio").content!.countUnit).toEqual({ unit: "spicchio", pieces: "0.1" });
    expect(row(list, "aglio").content!.required).toEqual({ value: "0.2", unit: "piece" });
  });

  // The owner's calendar: two such recipes, each planned for 9, took 9/400 and 9/34 of the recipe.
  it("«400» and «34» planned for 9 people: neither 9/400 nor 9/34 of the recipe, the whole of it", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const mousse = await bare(c, "400", "200 g di salmone affumicato");
    const nuggets = await bare(c, "34", "500 g di petto di pollo");
    await put(c, cal.id, "2026-12-28", "dinner", mousse, 9);
    await put(c, cal.id, "2026-12-29", "dinner", nuggets, 9);
    const list = await shop(c, cal.id, { from: "2026-12-28", to: "2026-12-29" });
    expect(row(list, "salmone").content!.required).toEqual({ value: "200", unit: "g" });
    expect(row(list, "pollo").content!.required).toEqual({ value: "500", unit: "g" });
    for (const name of ["salmone", "pollo"]) expect(row(list, name).content!.recipes.every((r) => r.asWritten)).toBe(true);
  });

  it("a recipe for 4 people still scales to 2, and its rows don't say anything", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const r = await recipe(c, input("Ceci per quattro", 4, "400 g di ceci\n6 foglie di alloro"));
    await put(c, cal.id, "2026-12-28", "dinner", r, 2);
    const list = await shop(c, cal.id, { from: "2026-12-28", to: "2026-12-28" });
    expect(row(list, "ceci").content!.required).toEqual({ value: "200", unit: "g" });
    expect(row(list, "ceci").content!.recipes).toEqual([{ recipeId: r.id, title: r.title }]);
    expect(row(list, "alloro").content!.countUnit).toEqual({ unit: "foglia", pieces: "1" });
    expect(row(list, "alloro").content!.required).toEqual({ value: "3", unit: "piece" });
  });
});

describe("lists made before 24/12 with such a recipe say their doses are wrong", () => {
  it("flags only the active ones, once, and a recalculation takes the notice away", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const r = await bare(c, "400", "100 g di ceci");
    const plain = await recipe(c, input("Ceci normali", 4, "400 g di ceci"));
    for (const [day, what] of [["28", r], ["29", plain], ["30", r], ["31", r]] as const) await put(c, cal.id, `2026-12-${day}`, "dinner", what, 2);
    const lists: ShoppingList[] = [];
    for (const day of ["28", "29", "30", "31"]) lists.push(await shop(c, cal.id, { from: `2026-12-${day}`, to: `2026-12-${day}` }));
    const [old, fine, done, fresh] = lists as [ShoppingList, ShoppingList, ShoppingList, ShoppingList];
    const cutoff = new Date("2026-12-25T00:00:00+01:00");
    const longAgo = new Date("2026-12-20T10:00:00Z");
    for (const l of [old, fine, done]) await ctx.db.update(s.shoppingLists).set({ computedAt: longAgo }).where(eq(s.shoppingLists.id, l.id));
    await ctx.db.update(s.shoppingLists).set({ status: "archived" }).where(eq(s.shoppingLists.id, done.id));
    await ctx.db.update(s.shoppingLists).set({ computedAt: new Date("2026-12-26T10:00:00Z") }).where(eq(s.shoppingLists.id, fresh.id));

    const flagged = await flagListsWithOldDoses(ctx.db, cutoff);
    expect(flagged).toContain(old.id);
    for (const id of [fine.id, done.id, fresh.id]) expect(flagged).not.toContain(id);
    expect(await flagListsWithOldDoses(ctx.db, cutoff)).not.toContain(old.id);

    const now = await get(c, old.id);
    expect(now.notice).toBe("doses_changed");
    expect(now.version).toBe(old.version + 1);

    const res = await c.req("POST", `/shopping-lists/${old.id}/recalculate`, { recipes: now.selections.map((x) => ({ recipeVersionId: x.recipeVersionId, targetYield: x.input.targetYield, mealId: x.meal?.id ?? null })) });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const after = await apply(c, now, res.json as Recalculation);
    expect(after.notice).toBeNull();
    expect((after as ShoppingList).items.find((i) => i.name.toLowerCase().includes("ceci"))!.content!.required).toEqual({ value: "100", unit: "g" });
  });
});
