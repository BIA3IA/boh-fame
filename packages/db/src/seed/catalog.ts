import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ATTRIBUTE_LABELS,
  Attribute,
  CATEGORY_LABELS,
  Category,
  Difficulty,
  OCCASION_LABELS,
  Occasion,
  RecipeInput,
  ScalingStrategy,
  Unit,
} from "@boh/contracts";
import { parseIngredientsText, parseStepsText, parseYield } from "@boh/domain";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client.ts";
import { saveRecipeVersion, recipeContentHash } from "../recipes/save.ts";
import * as s from "../schema.ts";

/** Override with BOHFAME_SEED_DATA_DIR when the seed CLI is bundled (production image). */
export const SEED_DATA_DIR =
  process.env.BOHFAME_SEED_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "seed-data");

const IngredientSeed = z.array(
  z.object({
    key: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    dimension: z.enum(["mass", "volume", "count"]),
    aliases: z.array(z.string()),
  }),
);

/**
 * Internal JSON import format for curated recipes (spec §M1.1). Ingredients and
 * steps use the same plain-text conventions as the manual form.
 */
export const CatalogRecipeFile = z.array(
  z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string().min(1).max(160),
    description: z.string().max(500).nullable().default(null),
    yield: z.string(),
    times: z.object({
      prep: z.int().nullable().optional(),
      cook: z.int().nullable().optional(),
      rest: z.int().nullable().optional(),
      active: z.int().nullable().optional(),
      total: z.int().nullable().optional(),
    }),
    difficulty: Difficulty,
    categories: z.array(Category),
    occasions: z.array(Occasion),
    attributes: z.array(Attribute),
    ingredients: z.array(z.union([z.string(), z.object({ text: z.string(), scaling: ScalingStrategy.optional() })])),
    steps: z.array(z.string()),
  }),
);
export type CatalogRecipeFile = z.infer<typeof CatalogRecipeFile>;

export async function seedTags(db: Database): Promise<void> {
  const rows = [
    ...Object.entries(CATEGORY_LABELS).map(([slug, label]) => ({ type: "category" as const, slug, label })),
    ...Object.entries(OCCASION_LABELS).map(([slug, label]) => ({ type: "occasion" as const, slug, label })),
    ...Object.entries(ATTRIBUTE_LABELS).map(([slug, label]) => ({ type: "attribute" as const, slug, label })),
  ];
  await db
    .insert(s.tags)
    .values(rows)
    .onConflictDoUpdate({ target: [s.tags.type, s.tags.slug], set: { label: sql`excluded.label` } });
}

export async function seedIngredients(db: Database, file = join(SEED_DATA_DIR, "ingredients.json")): Promise<number> {
  const items = IngredientSeed.parse(JSON.parse(readFileSync(file, "utf8")));
  for (const item of items) {
    const [row] = await db
      .insert(s.ingredients)
      .values({ key: item.key, canonicalName: item.name, baseDimension: item.dimension })
      .onConflictDoUpdate({
        target: s.ingredients.key,
        set: { canonicalName: item.name, baseDimension: item.dimension, updatedAt: sql`now()` },
      })
      .returning({ id: s.ingredients.id });
    const aliases = [...new Set([item.name, ...item.aliases].map((a) => a.toLowerCase().trim()))];
    await db
      .insert(s.ingredientAliases)
      .values(aliases.map((aliasNormalized) => ({ aliasNormalized, ingredientId: row!.id })))
      .onConflictDoNothing();
  }
  await seedConversions(db);
  return items.length;
}

const ConversionSeed = z.array(
  z.object({
    ingredient: z.string(),
    from: z.string().min(1),
    to: Unit,
    factor: z.string().regex(/^\d+(\.\d+)?$/),
    provenance: z.string().min(1),
  }),
);

/**
 * Reviewed, ingredient-specific conversions (spec §9.3). Each one carries its
 * provenance, which the quote shows as an assumption.
 */
export async function seedConversions(db: Database, file = join(SEED_DATA_DIR, "unit-conversions.json")): Promise<number> {
  const items = ConversionSeed.parse(JSON.parse(readFileSync(file, "utf8")));
  const rows = await db.select({ id: s.ingredients.id, key: s.ingredients.key }).from(s.ingredients);
  const byKey = new Map(rows.map((r) => [r.key, r.id]));
  for (const c of items) {
    const ingredientId = byKey.get(c.ingredient);
    if (!ingredientId) throw new Error(`Conversione per un ingrediente sconosciuto: ${c.ingredient}`);
    const isUnit = Unit.safeParse(c.from).success;
    await db
      .insert(s.unitConversions)
      .values({
        ingredientId,
        fromUnit: isUnit ? (c.from as Unit) : null,
        fromUnitText: isUnit ? null : c.from,
        toUnit: c.to,
        factor: c.factor,
        provenance: c.provenance,
      })
      .onConflictDoUpdate({
        target: [s.unitConversions.ingredientId, s.unitConversions.fromUnit, s.unitConversions.fromUnitText, s.unitConversions.toUnit],
        set: { factor: c.factor, provenance: c.provenance },
      });
  }
  return items.length;
}

export function catalogEntryToInput(entry: CatalogRecipeFile[number]) {
  return RecipeInput.parse({
    title: entry.title,
    description: entry.description,
    yield: parseYield(entry.yield),
    times: {
      prepMinutes: entry.times.prep ?? null,
      cookMinutes: entry.times.cook ?? null,
      restMinutes: entry.times.rest ?? null,
      activeMinutes: entry.times.active ?? null,
      totalMinutes: entry.times.total ?? null,
      totalIsDerived: false,
    },
    difficulty: entry.difficulty,
    categories: entry.categories,
    occasions: entry.occasions,
    attributes: entry.attributes,
    ingredients: parseIngredientsText(entry.ingredients),
    steps: parseStepsText(entry.steps),
  });
}

export interface CatalogSeedResult {
  created: number;
  revised: number;
  unchanged: number;
}

/**
 * Upsert the curated catalog. A changed entry gets a new immutable revision;
 * an unchanged one is left alone, so re-running the seed is safe.
 */
export async function seedCatalog(db: Database, dir = join(SEED_DATA_DIR, "recipes")): Promise<CatalogSeedResult> {
  const [source] = await db.select().from(s.recipeSources).where(eq(s.recipeSources.key, "boh-fame"));
  if (!source) throw new Error("Esegui prima seedRegistry");
  const result: CatalogSeedResult = { created: 0, revised: 0, unchanged: 0 };

  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  for (const file of files) {
    const entries = CatalogRecipeFile.parse(JSON.parse(readFileSync(join(dir, file), "utf8")));
    for (const entry of entries) {
      const input = catalogEntryToInput(entry);
      const hash = recipeContentHash(input);
      await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: s.recipes.id, hash: s.recipeVersions.contentHash, revision: s.recipeVersions.revision })
          .from(s.recipes)
          .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
          .where(and(eq(s.recipes.sourceId, source.id), eq(s.recipes.externalId, entry.slug), isNull(s.recipes.ownerPrincipalId)));
        const provenance = { kind: "curated", file, importedAt: new Date().toISOString() };
        if (!existing) {
          const [recipe] = await tx
            .insert(s.recipes)
            .values({ visibility: "public_curated", sourceId: source.id, externalId: entry.slug, slug: entry.slug, status: "ready" })
            .returning({ id: s.recipes.id });
          await saveRecipeVersion(tx, { recipeId: recipe!.id, revision: 1, input, principalId: null, author: "Boh, fame.", provenance });
          result.created++;
        } else if (existing.hash !== hash) {
          await saveRecipeVersion(tx, {
            recipeId: existing.id,
            revision: (existing.revision ?? 0) + 1,
            input,
            principalId: null,
            author: "Boh, fame.",
            provenance,
          });
          await tx.update(s.recipes).set({ version: sql`${s.recipes.version} + 1` }).where(eq(s.recipes.id, existing.id));
          result.revised++;
        } else {
          result.unchanged++;
        }
      });
    }
  }
  return result;
}
