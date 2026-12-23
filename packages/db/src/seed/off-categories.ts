import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client.ts";
import { loadPublicIngredientsByKey } from "../ingredients.ts";
import * as s from "../schema.ts";
import { SEED_DATA_DIR } from "./catalog.ts";

const Category = z.string().regex(/^[a-z]{2}:[^\s]+$/, "Categoria scritta male: serve «lingua:nome»");

/** Which Open Food Facts categories are one food of ours: a reviewed file (codice-a-barre.md §4, step 3). */
export const OffCategoryFile = z
  .object({
    about: z.string(),
    /** The day the file was last checked. */
    reviewedAt: z.iso.date(),
    /** Ingredient key → the categories that are that food. Precise ones only. */
    foods: z.record(z.string(), z.array(Category).min(1)),
    /** Narrower categories that are something else: a product with one of these gets no proposal from its categories. */
    other: z.array(Category),
  })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    for (const c of [...Object.values(file.foods).flat(), ...file.other]) {
      if (seen.has(c)) ctx.addIssue({ code: "custom", message: `Categoria scritta due volte: ${c}` });
      seen.add(c);
    }
  });
export type OffCategoryFile = z.infer<typeof OffCategoryFile>;

export const OFF_CATEGORIES_PATH = join(SEED_DATA_DIR, "off-categories.json");

/** Makes the table equal to the file. Returns the number of categories. */
export async function seedOffCategories(db: Database): Promise<number> {
  return applyOffCategories(db, OffCategoryFile.parse(JSON.parse(readFileSync(OFF_CATEGORIES_PATH, "utf8"))));
}

export async function applyOffCategories(db: Database, data: OffCategoryFile): Promise<number> {
  const byKey = await loadPublicIngredientsByKey(db, Object.keys(data.foods));
  const rows: (typeof s.offCategoryIngredients.$inferInsert)[] = data.other.map((category) => ({ category, ingredientId: null }));
  for (const [key, categories] of Object.entries(data.foods)) {
    const ingredient = byKey.get(key);
    if (!ingredient) throw new Error(`Ingrediente sconosciuto nel file delle categorie: ${key}`);
    rows.push(...categories.map((category) => ({ category, ingredientId: ingredient.id })));
  }
  await db.transaction(async (tx) => {
    // The file is the reviewed record: a category removed from it proposes nothing any more.
    await tx.delete(s.offCategoryIngredients).where(rows.length ? notInArray(s.offCategoryIngredients.category, rows.map((r) => r.category)) : undefined);
    if (!rows.length) return;
    await tx
      .insert(s.offCategoryIngredients)
      .values(rows)
      .onConflictDoUpdate({ target: s.offCategoryIngredients.category, set: { ingredientId: sql`excluded.ingredient_id` } });
  });
  return rows.length;
}
