import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ATTRIBUTE_LABELS,
  Allergen,
  Attribute,
  CATEGORY_LABELS,
  Category,
  Department,
  Difficulty,
  OCCASION_LABELS,
  Occasion,
  RecipeInput,
  ScalingStrategy,
  ShelfLife,
  Unit,
} from "@boh/contracts";
import { parseIngredientsText, parseStepsText, parseYield, uniteAllergens } from "@boh/domain";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database, Tx } from "../client.ts";
import { saveRecipeVersion, recipeContentHash } from "../recipes/save.ts";
import { loadPublicIngredientsByKey, lockVocabulary } from "../ingredients.ts";
import * as s from "../schema.ts";

/** Override with BOHFAME_SEED_DATA_DIR when the seed CLI is bundled (production image). */
export const SEED_DATA_DIR =
  process.env.BOHFAME_SEED_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "seed-data");

const aliasList = z.array(z.string().min(1));

const IngredientSeed = z.array(
  z
    .object({
      key: z.string().regex(/^[a-z0-9-]+$/),
      name: z.string().min(1),
      /** «uova» for «uovo» (alimenti.md §4.2): the plural column, and an alias of kind `plurale`. */
      plural: z.string().min(1).optional(),
      dimension: z.enum(["mass", "volume", "count"]),
      /** Where it is bought (alimenti.md §7.3): one on every ingredient, «altro» when none fits. */
      department: Department,
      /** Family (§3.2): the key of the parent, in this file. A tree, never a cycle. */
      parent: z.string().regex(/^[a-z0-9-]+$/).optional(),
      /**
       * The key of what one really buys for it (§5.4): eggs, for yolks and whites. It is not its
       * family, and converts nothing: it only says which of them a purchase is most likely to be.
       */
      boughtAs: z.string().regex(/^[a-z0-9-]+$/).optional(),
      /**
       * What to buy when the shop has none of it (§5.5), the best first: `ratio` grams stand in for one
       * gram. Never with an allergen, sure or possible, the food does not have already.
       */
      substitutes: z.array(z.strictObject({ key: z.string().regex(/^[a-z0-9-]+$/), ratio: z.string().regex(/^\d+(\.\d+)?$/).refine((r) => Number(r) > 0) })).min(1).optional(),
      /**
       * Only `false`: a line on the parent does not accept this child even without extra allergens
       * (rice flour is a flour, not a «farina» for a cake). The seed decides the rest (§3.2).
       */
      accepted: z.literal(false).optional(),
      /** Months in season (1–12), only for seasonal fruit and vegetables (docs/decisions.md «La ricetta di oggi»). */
      season: z.array(z.int().min(1).max(12)).min(1).max(11).optional(),
      /** Public aliases (§4.3), by kind: `aliases` are of kind `sinonimo`. */
      aliases: aliasList,
      plurals: aliasList.optional(),
      regional: aliasList.optional(),
      abbreviations: aliasList.optional(),
      /** Declared varieties and provenances (§6.3), a closed list: «cuore di bue», «di Tropea». */
      varieties: aliasList.min(1).optional(),
      /** Reviewed allergens (Reg. UE 1169/2011); missing = not reviewed yet, so unknown. */
      allergens: z.array(Allergen).optional(),
      /** Generic products often made with these ("may contain"). */
      mayContain: z.array(Allergen).default([]),
      /** Suggested shelf life (alimenti.md §7.4, frigo.md §6.2): conservative days per place and state. */
      shelfLife: ShelfLife.optional(),
    })
    .strict(),
);
type IngredientSeedItem = z.infer<typeof IngredientSeed>[number];

/**
 * A line on the parent accepts the child (alimenti.md §3.2) only when the child adds no allergen:
 * its certain ones are certain on the parent too, its «may contain» ones are on the parent either
 * way. Farina di mandorle is in the «farina» family but does not cover a «farina» line, and milk
 * chocolate (milk certain) does not cover «cioccolato» (milk only «may contain»). Unreviewed
 * allergens on either side are not a promise, so not accepted; nor a child the file opts out.
 */
export function acceptedByParent(child: Pick<IngredientSeedItem, "allergens" | "mayContain" | "accepted">, parent: Pick<IngredientSeedItem, "allergens" | "mayContain">): boolean {
  if (child.accepted === false || !child.allergens || !parent.allergens) return false;
  const certain = new Set(parent.allergens);
  const covered = new Set([...parent.allergens, ...parent.mayContain]);
  return child.allergens.every((a) => certain.has(a)) && child.mayContain.every((a) => covered.has(a));
}

/** Parents are keys of the file, never the ingredient itself, never a cycle (§3.6: the seed checks it). */
function checkFamilies(items: readonly IngredientSeedItem[]): void {
  const byKey = new Map(items.map((i) => [i.key, i]));
  if (byKey.size !== items.length) throw new Error("Chiavi ripetute nel file degli alimenti");
  for (const item of items) {
    if (item.boughtAs !== undefined && (item.boughtAs === item.key || !byKey.has(item.boughtAs))) throw new Error(`${item.key} si compra come ${item.boughtAs}, che non è un altro alimento del file`);
    for (const { key } of item.substitutes ?? []) {
      const other = byKey.get(key);
      if (!other || key === item.key) throw new Error(`${item.key} si sostituisce con ${key}, che non è un altro alimento del file`);
      if (!acceptedByParent({ allergens: other.allergens, mayContain: other.mayContain }, item)) throw new Error(`${key} ha allergeni che ${item.key} non ha: non lo può sostituire`);
    }
    const seen = new Set([item.key]);
    for (let p = item.parent; p !== undefined; p = byKey.get(p)!.parent) {
      if (!byKey.has(p)) throw new Error(`Il genitore ${p} di ${item.key} non è nel file`);
      if (seen.has(p)) throw new Error(`Famiglia circolare da ${item.key}`);
      seen.add(p);
    }
  }
}

/**
 * Every public alias of an item with its kind (§4.3): the name and `aliases` are synonyms, the
 * plurals plurals, and so on. One alias, one kind: the first one wins, in that order.
 */
function aliasesOf(item: IngredientSeedItem): Array<{ alias: string; kind: (typeof s.aliasKind.enumValues)[number] }> {
  const out = new Map<string, (typeof s.aliasKind.enumValues)[number]>();
  const put = (list: readonly (string | undefined)[], kind: (typeof s.aliasKind.enumValues)[number]) => {
    for (const a of list) {
      const alias = a?.toLowerCase().trim();
      if (alias && !out.has(alias)) out.set(alias, kind);
    }
  };
  put([item.name], "sinonimo");
  put([item.plural, ...(item.plurals ?? [])], "plurale");
  put(item.regional ?? [], "regionale");
  put(item.abbreviations ?? [], "abbreviazione");
  put(item.aliases, "sinonimo");
  return [...out].map(([alias, kind]) => ({ alias, kind }));
}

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

/** Sorted and without repeats; null when the ingredient has no season. */
const season = (months: number[] | undefined) => (months ? [...new Set(months)].sort((a, b) => a - b) : null);

/**
 * The public catalogue of the file (alimenti.md §3, §10 step 7): ingredients by key, their families,
 * plurals, varieties and aliases with kind and source. The file is the whole truth for what the seed
 * wrote: a `seed` alias no longer in the file is deleted (§3.5), never one of the operator or a
 * private one. Ingredients are never deleted (§10: at most merged).
 *
 * One transaction: the file's allergens and those of the merges in force are seen together or not at
 * all, by who reads meanwhile and if the seed stops half way. No merge runs in between.
 */
export async function seedIngredients(database: Database, file = join(SEED_DATA_DIR, "ingredients.json")): Promise<number> {
  const items = IngredientSeed.parse(JSON.parse(readFileSync(file, "utf8")));
  checkFamilies(items);
  await database.transaction(async (tx) => {
    await lockVocabulary(tx);
    await writeIngredients(tx, items);
  });
  return items.length;
}

async function writeIngredients(db: Tx, items: readonly IngredientSeedItem[]): Promise<void> {
  /** key → the row the seed owns (not merged, not private): families are written on it. */
  const own = new Map<string, string>();
  /** The public aliases of the file, as written: `alias\0ingredient`. */
  const written = new Set<string>();
  for (const item of items) {
    const fileAllergens = { allergens: item.allergens ?? null, mayContain: item.mayContain };
    // Beside what else is there («Non sono doppioni»). See `fileAllergensOf`, `loadBoughtAs` and `loadSubstitutes`.
    const ofFile = { fileAllergens, boughtAs: item.boughtAs ?? null, substitutes: item.substitutes ?? null };
    const attributes = sql`${s.ingredients.attributes} || ${JSON.stringify(ofFile)}::jsonb`;
    const [row] = await db
      .insert(s.ingredients)
      .values({
        key: item.key,
        canonicalName: item.name,
        baseDimension: item.dimension,
        department: item.department,
        seasonMonths: season(item.season),
        allergens: item.allergens ?? null,
        mayContain: item.mayContain,
        pluralName: item.plural ?? null,
        varieties: item.varieties ?? null,
        shelfLife: item.shelfLife ?? null,
        attributes: ofFile,
      })
      .onConflictDoUpdate({
        target: s.ingredients.key,
        // A season removed from the file is removed here too: no season is neutral.
        // The department follows the file too (§10 step 3): the code map is only a fallback now.
        set: {
          canonicalName: item.name,
          baseDimension: item.dimension,
          department: item.department,
          seasonMonths: season(item.season),
          allergens: item.allergens ?? null,
          mayContain: item.mayContain,
          pluralName: item.plural ?? null,
          varieties: item.varieties ?? null,
          shelfLife: item.shelfLife ?? null,
          attributes,
          updatedAt: sql`now()`,
        },
        // The seed writes the public catalogue only: a private ingredient is never touched, and
        // its key colliding with one of the file is an error (alimenti.md §3.4; step 9 must
        // give private ingredients keys outside the seed's). A merged one is read as its target,
        // so its own fields would change nothing: see below.
        setWhere: and(isNull(s.ingredients.ownerPrincipalId), ne(s.ingredients.status, "merged")),
      })
      .returning({ id: s.ingredients.id });
    if (row) own.set(item.key, row.id);
    if (!row) {
      const [held] = await db
        .select({ id: s.ingredients.id, owner: s.ingredients.ownerPrincipalId, into: s.ingredients.mergedIntoId })
        .from(s.ingredients)
        .where(eq(s.ingredients.key, item.key));
      if (!held || held.owner !== null || held.into === null) throw new Error(`La chiave ${item.key} del seed è di un alimento privato`);
      // Its reviewed allergens still follow the file: `uniteMergedAllergens` adds them to the target's.
      await db.update(s.ingredients).set({ ...fileAllergens, attributes }).where(eq(s.ingredients.id, held.id));
    }
    const ingredientId = row?.id ?? (await loadPublicIngredientsByKey(db, [item.key])).get(item.key)?.id;
    if (!ingredientId) throw new Error(`La chiave ${item.key} del seed è unita in un alimento che non si legge`);
    const aliases = aliasesOf(item);
    for (const a of aliases) written.add(`${a.alias}\0${ingredientId}`);
    // Public aliases of the file are the seed's own (alimenti.md §3.5), with the kind of the file.
    // One a previous release inserted without a source becomes `seed`; one the operator wrote keeps
    // its source and its kind.
    await db
      .insert(s.ingredientAliases)
      .values(aliases.map(({ alias, kind }) => ({ aliasNormalized: alias, ingredientId, kind, source: "seed" as const })))
      .onConflictDoUpdate({
        target: [s.ingredientAliases.aliasNormalized, s.ingredientAliases.ingredientId, s.ingredientAliases.ownerPrincipalId],
        set: { source: "seed", kind: sql`excluded.kind` },
        setWhere: or(isNull(s.ingredientAliases.source), eq(s.ingredientAliases.source, "seed")),
      });
  }
  await uniteMergedAllergens(db);
  await seedFamilies(db, items, own);
  await deleteStaleSeedAliases(db, written);
  await seedConversions(db);
}

/**
 * The allergens of every merged food join its target's, never removing one (§3.6, «nel dubbio, se
 * ne tengono di più»): those of the file and those a person proposed. After every key is written,
 * because writing the target puts back the file's own.
 */
async function uniteMergedAllergens(db: Tx): Promise<void> {
  const merged = await db
    .select({ into: s.ingredients.mergedIntoId, allergens: s.ingredients.allergens, mayContain: s.ingredients.mayContain })
    .from(s.ingredients)
    .where(eq(s.ingredients.status, "merged"));
  const ids = [...new Set(merged.map((m) => m.into!))];
  if (ids.length === 0) return;
  const targets = await db
    .select({ id: s.ingredients.id, allergens: s.ingredients.allergens, mayContain: s.ingredients.mayContain })
    .from(s.ingredients)
    .where(and(inArray(s.ingredients.id, ids), ne(s.ingredients.status, "merged")));
  const sorted = (list: Allergen[]) => list.sort((a, b) => Allergen.options.indexOf(a) - Allergen.options.indexOf(b));
  for (const t of targets) {
    const joined = uniteAllergens(t, merged.filter((m) => m.into === t.id));
    if (joined.allergens?.length === t.allergens?.length && joined.mayContain.length === t.mayContain.length) continue;
    await db
      .update(s.ingredients)
      .set({ allergens: joined.allergens && sorted(joined.allergens), mayContain: sorted(joined.mayContain), updatedAt: sql`now()` })
      .where(eq(s.ingredients.id, t.id));
  }
}

/**
 * Parents and «accepted by the parent» (§3.2), once every key exists. A parent merged into another
 * ingredient is read as its target; a child whose parent ends up being itself gets none. A parent
 * removed from the file is removed here too. The allergens compared are the ones in the database:
 * a merge may have added some to either (§3.6).
 */
async function seedFamilies(db: Tx, items: readonly IngredientSeedItem[], own: ReadonlyMap<string, string>): Promise<void> {
  const parents = await loadPublicIngredientsByKey(db, items.flatMap((i) => (i.parent ? [i.parent] : [])));
  const children = await loadPublicIngredientsByKey(db, items.flatMap((i) => (i.parent ? [i.key] : [])));
  const reviewed = (i: { allergens: Allergen[] | null; mayContain: Allergen[] }) => ({ ...(i.allergens ? { allergens: i.allergens } : {}), mayContain: i.mayContain });
  for (const item of items) {
    const id = own.get(item.key);
    if (!id) continue;
    const parent = item.parent ? parents.get(item.parent) : undefined;
    const parentId = parent && parent.id !== id ? parent.id : null;
    const child = children.get(item.key);
    const accepted = parentId !== null && !!child && acceptedByParent({ ...reviewed(child), accepted: item.accepted }, reviewed(parent!));
    await db
      .update(s.ingredients)
      .set({ parentId, acceptedByParent: accepted })
      .where(and(eq(s.ingredients.id, id), or(sql`${s.ingredients.parentId} is distinct from ${parentId}`, ne(s.ingredients.acceptedByParent, accepted))));
  }
}

/**
 * §3.5: the public aliases the seed wrote (`seed`) and the file no longer has. Those left on a
 * merged ingredient stay, for the review and for undoing the merge (§3.6). The file is the whole
 * catalogue: a smaller one deletes the `seed` aliases of every ingredient it leaves out.
 */
async function deleteStaleSeedAliases(db: Tx, written: ReadonlySet<string>): Promise<void> {
  const rows = await db
    .select({ id: s.ingredientAliases.id, alias: s.ingredientAliases.aliasNormalized, ingredientId: s.ingredientAliases.ingredientId })
    .from(s.ingredientAliases)
    .innerJoin(s.ingredients, eq(s.ingredients.id, s.ingredientAliases.ingredientId))
    .where(and(isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.source, "seed"), ne(s.ingredients.status, "merged")));
  const stale = rows.filter((r) => !written.has(`${r.alias}\0${r.ingredientId}`)).map((r) => r.id);
  for (let i = 0; i < stale.length; i += 500) await db.delete(s.ingredientAliases).where(inArray(s.ingredientAliases.id, stale.slice(i, i + 500)));
}

const ConversionSeed = z.array(
  z
    .object({
      ingredient: z.string(),
      from: z.string().min(1),
      to: Unit,
      factor: z.string().regex(/^\d+(\.\d+)?$/),
      provenance: z.string().min(1),
      /** For one size only (alimenti.md §5.2: «uovo medio ≈ 50 g»); missing = any size. */
      size: z.enum(s.conversionSize.enumValues).optional(),
    })
    .strict(),
);

/**
 * Reviewed, ingredient-specific conversions (spec §9.3). Each one carries its
 * provenance, which the quote shows as an assumption.
 */
export async function seedConversions(db: Database | Tx, file = join(SEED_DATA_DIR, "unit-conversions.json")): Promise<number> {
  const items = ConversionSeed.parse(JSON.parse(readFileSync(file, "utf8")));
  // A merged key writes onto the ingredient it went into (alimenti.md §3.6): conversions left on
  // a merged ingredient are not read.
  const byKey = await loadPublicIngredientsByKey(db, items.map((c) => c.ingredient));
  // A food's own conversions first: where a merged one has another for the same unit, the target's
  // holds, as in the merge itself (§3.6 point 4).
  const isOwn = (c: (typeof items)[number]) => byKey.get(c.ingredient)?.key === c.ingredient;
  const taken = new Set<string>();
  for (const c of [...items.filter(isOwn), ...items.filter((c) => !isOwn(c))]) {
    const ingredientId = byKey.get(c.ingredient)?.id;
    if (!ingredientId) throw new Error(`Conversione per un ingrediente sconosciuto: ${c.ingredient}`);
    const slot = [ingredientId, c.from, c.to, c.size ?? ""].join("\0");
    if (!isOwn(c) && taken.has(slot)) continue;
    taken.add(slot);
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
        size: c.size ?? null,
      })
      .onConflictDoUpdate({
        // The key includes the size (alimenti.md §5.2): «uovo» has one per size and one for any.
        target: [s.unitConversions.ingredientId, s.unitConversions.fromUnit, s.unitConversions.fromUnitText, s.unitConversions.toUnit, s.unitConversions.size],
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

export interface SampleCatalogRemoval {
  recipes: number;
  /** Wheel picks that pointed at a removed recipe and became plain text picks. */
  wheelPicks: number;
}

/**
 * Production cleanup (docs/decisions.md, «Le nostre 18 ricette escono dal sito», 18/12/2026):
 * deletes every recipe of the `boh-fame` source, the synthetic catalog that development and
 * tests still seed with seedCatalog. Nothing written by users is lost:
 * - revisions, ingredients, steps, tags, favorites, cooking progress and room shares go with
 *   the recipe (on delete cascade);
 * - history, shopping-list selections, round candidates, quote links and import items keep
 *   their row and their own snapshot, the reference becomes null (on delete set null);
 * - a wheel pick would be deleted by its cascade: it becomes a text pick with the same title
 *   first, so the wheel keeps its slice.
 * Running it again finds nothing to do.
 */
export async function removeSampleCatalog(db: Database): Promise<SampleCatalogRemoval> {
  return db.transaction(async (tx) => {
    const [source] = await tx.select({ id: s.recipeSources.id }).from(s.recipeSources).where(eq(s.recipeSources.key, "boh-fame"));
    if (!source) return { recipes: 0, wheelPicks: 0 };
    const ids = tx.select({ id: s.recipes.id }).from(s.recipes).where(eq(s.recipes.sourceId, source.id));
    const picks = await tx
      .update(s.wheelPicks)
      .set({ kind: "text", recipeId: null, recipeVersionId: null, updatedAt: sql`now()` })
      .where(inArray(s.wheelPicks.recipeId, ids))
      .returning({ id: s.wheelPicks.id, roomId: s.wheelPicks.roomId });
    // Open rooms see the change at their next poll.
    const rooms = [...new Set(picks.map((p) => p.roomId))];
    if (rooms.length) await tx.update(s.rooms).set({ version: sql`${s.rooms.version} + 1`, updatedAt: sql`now()` }).where(inArray(s.rooms.id, rooms));
    const removed = await tx.delete(s.recipes).where(eq(s.recipes.sourceId, source.id)).returning({ id: s.recipes.id });
    return { recipes: removed.length, wheelPicks: picks.length };
  });
}
