import { readFileSync } from "node:fs";
import { applyOffCategories, OFF_CATEGORIES_PATH, OffCategoryFile, schema as s, seedOffCategories } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "./harness.ts";

/** The reviewed table of Open Food Facts categories (docs/algoritmi/codice-a-barre.md §4, step 3). */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());

const file = OffCategoryFile.parse(JSON.parse(readFileSync(OFF_CATEGORIES_PATH, "utf8")));
const rows = () => ctx.db.select().from(s.offCategoryIngredients);
async function foodOf(category: string) {
  const [row] = await ctx.db
    .select({ key: s.ingredients.key })
    .from(s.offCategoryIngredients)
    .leftJoin(s.ingredients, eq(s.ingredients.id, s.offCategoryIngredients.ingredientId))
    .where(eq(s.offCategoryIngredients.category, category));
  return row?.key;
}

describe("the reviewed file", () => {
  it("has only foods of the catalog, and seeding it twice changes nothing", async () => {
    const n = await seedOffCategories(ctx.db);
    expect(n).toBe(Object.values(file.foods).flat().length + file.other.length);
    const first = await rows();
    expect(first).toHaveLength(n);
    await seedOffCategories(ctx.db);
    expect((await rows()).sort((a, b) => a.category.localeCompare(b.category))).toEqual(first.sort((a, b) => a.category.localeCompare(b.category)));
    expect([await foodOf("en:tomato-purees"), await foodOf("en:whole-milks"), await foodOf("en:filled-dark-chocolates")]).toEqual(["passata-pomodoro", "latte-intero", null]);
  });

  it("leaves the wide categories out", () => {
    const all = Object.values(file.foods).flat();
    for (const wide of ["en:pastas", "en:milks", "en:sauces", "en:cheeses", "en:rices", "en:flours", "en:chocolates", "en:vegetable-oils"]) expect(all).not.toContain(wide);
  });

  it("drops what the file no longer has, and moves what changed", async () => {
    const base = { about: "Prova", reviewedAt: "2026-12-23" };
    await applyOffCategories(ctx.db, { ...base, foods: { burro: ["en:test-a", "en:test-b"] }, other: ["en:test-c"] });
    await applyOffCategories(ctx.db, { ...base, foods: { zucchero: ["en:test-b"] }, other: [] });
    expect((await rows()).map((r) => r.category)).toEqual(["en:test-b"]);
    expect(await foodOf("en:test-b")).toBe("zucchero");
  });

  it("refuses an unknown food and a category written twice", async () => {
    const base = { about: "Prova", reviewedAt: "2026-12-23" };
    await expect(applyOffCategories(ctx.db, { ...base, foods: { "non-esiste": ["en:test-a"] }, other: [] })).rejects.toThrow("non-esiste");
    expect(OffCategoryFile.safeParse({ ...base, foods: { burro: ["en:test-a"] }, other: ["en:test-a"] }).success).toBe(false);
  });
});
