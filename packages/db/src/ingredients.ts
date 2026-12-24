import type { Allergen } from "@boh/contracts";
import { and, eq, inArray, isNotNull, ne, sql, type SQL } from "drizzle-orm";
import { alias, QueryBuilder, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { Database, Tx } from "./client.ts";
import * as s from "./schema.ts";

/**
 * How every reader sees a catalogue ingredient (docs/algoritmi/alimenti.md §3.4, §3.6, §10 step 2).
 * These readers shipped before anything wrote private, pending (step 9a) or merged ingredients
 * (step 9b), so a rollback still hides the private ones and follows the redirects
 * (docs/decisions.md, «Catalogo, passo 2»).
 *
 * - **Redirect**: a merged ingredient reads as the one it was merged into. One hop, as §3.6 forbids
 *   chains; a target that is itself merged (a chain, or a cycle) reads as no ingredient at all.
 * - **Private**: visible only to its owner. For anyone else the reference is unknown, exactly
 *   like a line nobody matched: never a name, never an allergen-free «compatible».
 * - **Pending**: a proposal, private to who proposed it (§3.4, decision 3). Its owner uses it like
 *   an approved one; a pending ingredient without an owner is nobody's, so nobody's.
 */

type Db = Database | Tx;
/** The ingredients table or an alias of it. */
type IngredientTable = { id: AnyPgColumn; status: AnyPgColumn; ownerPrincipalId: AnyPgColumn; mergedIntoId: AnyPgColumn };

/**
 * The ingredient row `t` can be used by `principalId`: public and approved, or theirs (approved
 * or pending), never merged. A null principal (guests, the public catalogue, public recipes)
 * gets the public approved catalogue only.
 */
export function ingredientUsableBy(principalId: string | null, t: IngredientTable = s.ingredients): SQL {
  const publicApproved = sql`(${t.ownerPrincipalId} is null and ${t.status} = 'approved')`;
  if (!principalId) return publicApproved;
  return sql`(${publicApproved} or (${t.ownerPrincipalId} = ${principalId} and ${t.status} <> 'merged'))`;
}

const source = alias(s.ingredients, "ing_source");
const target = alias(s.ingredients, "ing_target");
/** The id a reference ends up at: the redirect if merged, itself otherwise. */
const followed = (t: IngredientTable) => sql`coalesce(${t.mergedIntoId}, ${t.id})`;

/**
 * Every ingredient id that resolves for `principalId`, with the fields of the ingredient it
 * resolves to: join on `sourceId` (the id a row stores), read `id` and the rest (the ingredient
 * to show and to compute with). A source that resolves to nothing has no row: left joins give
 * nulls, inner joins drop it.
 */
export function effectiveIngredients(principalId: string | null, name = "eff") {
  return new QueryBuilder()
    .select({
      sourceId: sql<string>`${source.id}`.as("source_id"),
      /** The name the stored id had, so a search for a merged name still finds where it went. */
      sourceName: sql<string>`${source.canonicalName}`.as("source_name"),
      /** Who owns the stored id: a private name merged into a public ingredient stays its owner's. */
      sourceOwnerId: sql<string | null>`${source.ownerPrincipalId}`.as("source_owner_id"),
      id: target.id,
      key: target.key,
      canonicalName: target.canonicalName,
      baseDimension: target.baseDimension,
      department: target.department,
      shelfLife: target.shelfLife,
      allergens: target.allergens,
      mayContain: target.mayContain,
      seasonMonths: target.seasonMonths,
    })
    .from(source)
    .innerJoin(target, eq(target.id, followed(source)))
    .where(ingredientUsableBy(principalId, target))
    .as(name);
}

export interface EffectiveIngredient {
  id: string;
  key: string;
  canonicalName: string;
  baseDimension: (typeof s.ingredients.$inferSelect)["baseDimension"];
  department: (typeof s.ingredients.$inferSelect)["department"];
  shelfLife: (typeof s.ingredients.$inferSelect)["shelfLife"];
  allergens: (typeof s.ingredients.$inferSelect)["allergens"];
  mayContain: (typeof s.ingredients.$inferSelect)["mayContain"];
  seasonMonths: number[] | null;
}

/** Stored id → the ingredient it reads as for `principalId`. A missing key means «unknown». */
export async function loadEffectiveIngredients(db: Db, ids: Iterable<string>, principalId: string | null): Promise<Map<string, EffectiveIngredient>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, EffectiveIngredient>();
  if (unique.length === 0) return out;
  const eff = effectiveIngredients(principalId);
  const rows = await db.select().from(eff).where(inArray(eff.sourceId, unique));
  for (const { sourceId, sourceName: _name, sourceOwnerId: _owner, ...ingredient } of rows) out.set(sourceId, ingredient);
  return out;
}

/**
 * `loadEffectiveIngredients` for who is about to write a row on the ingredients they read as: the
 * rows of the ingredients are held (FOR KEY SHARE, what the foreign key takes anyway) before
 * reading them, so a merge can't slip in between and leave the new row on the food that went. It
 * matters for a private one: the row would go with its proposer's account (alimenti.md §3.6).
 * Take it after the lock on the pantry or the room, as a merge does.
 */
export async function holdEffectiveIngredients(tx: Tx, ids: Iterable<string>, principalId: string | null): Promise<Map<string, EffectiveIngredient>> {
  const unique = [...new Set(ids)];
  let held = new Set<string>();
  for (;;) {
    const eff = await loadEffectiveIngredients(tx, unique, principalId);
    const wanted = [...new Set([...eff].flatMap(([id, e]) => [id, e.id]))].sort();
    if (wanted.every((id) => held.has(id))) return eff;
    await tx.select({ id: s.ingredients.id }).from(s.ingredients).where(inArray(s.ingredients.id, wanted)).orderBy(s.ingredients.id).for("key share");
    held = new Set([...held, ...wanted]);
  }
}

/** Serialize the writes to the public catalogue: the seed, approvals, synonyms, merges and their undo. */
export async function lockVocabulary(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(913809)`);
}

/**
 * For who links a recipe line to a food: they don't wait for each other, only for a merge, its undo
 * and whoever else writes the catalogue, and the other way round. So a line is never on a food that
 * a merge or an undo changed after it was read (alimenti.md §3.6). Take it before reading the foods
 * and before locking any line.
 */
export async function holdVocabulary(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(913809)`);
}

/** The audit action of an undone merge. */
export const UNMERGE_ACTION = "catalog.ingredient.unmerge";

/**
 * What the seed's file says of a food's allergens, kept in `ingredients.attributes` beside the ones in
 * force, which also have those of the foods merged into it (alimenti.md §3.6): undoing a merge never
 * takes away one the file declares. Null: not a food of the file.
 */
export function fileAllergensOf(food: { attributes: unknown }): { allergens: Allergen[]; mayContain: Allergen[] } | null {
  const file = (food.attributes as { fileAllergens?: { allergens: Allergen[] | null; mayContain: Allergen[] } } | null)?.fileAllergens;
  return file ? { allergens: file.allergens ?? [], mayContain: file.mayContain } : null;
}

/** Merged ids among `ids` → where they went: for ids kept in JSON, which no join can follow. */
export async function loadRedirects(db: Db, ids: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db.select({ id: source.id, into: target.id }).from(source).innerJoin(target, eq(target.id, source.mergedIntoId)).where(sql`${inArray(source.id, unique)} and ${ne(target.status, "merged")}`);
  return new Map(rows.map((r) => [r.id, r.into]));
}

/** Catalogue keys → the public approved ingredient each reads as (seed, basics, ingestion). */
export async function loadPublicIngredientsByKey(db: Db, keys: Iterable<string>): Promise<Map<string, EffectiveIngredient>> {
  const unique = [...new Set(keys)];
  const out = new Map<string, EffectiveIngredient>();
  if (unique.length === 0) return out;
  const rows = await db.select({ id: s.ingredients.id, key: s.ingredients.key }).from(s.ingredients).where(inArray(s.ingredients.key, unique));
  const eff = await loadEffectiveIngredients(db, rows.map((r) => r.id), null);
  for (const r of rows) {
    const e = eff.get(r.id);
    if (e) out.set(r.key, e);
  }
  return out;
}

/**
 * `column` holds one of `ids` or an ingredient merged into one of them: for rows that move with
 * a merge (pantry lots, product matches) and are read by the ingredient they resolve to. The
 * caller maps each row back with loadEffectiveIngredients. `ids` must not be empty.
 */
export function ingredientOrMergedInto(column: AnyPgColumn, ids: readonly string[]): SQL {
  const m = alias(s.ingredients, "ing_merged");
  return sql`${column} in (select ${m.id} from ${s.ingredients} ${sql.identifier("ing_merged")} where ${inArray(followed(m), [...ids])})`;
}

/**
 * Among `ids`, food → the one it is bought as (alimenti.md §5.4): yolks and whites are bought as eggs.
 * The seed writes the key in `attributes`; one that no longer reads as a food says nothing.
 */
export async function loadBoughtAs(db: Db, ids: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const key = sql<string | null>`${s.ingredients.attributes}->>'boughtAs'`;
  const rows = await db.select({ id: s.ingredients.id, key }).from(s.ingredients).where(and(inArray(s.ingredients.id, unique), isNotNull(key)));
  const byKey = await loadPublicIngredientsByKey(db, rows.map((r) => r.key!));
  return new Map(
    rows.flatMap((r) => {
      const as = byKey.get(r.key!);
      return as ? [[r.id, as.id] as const] : [];
    }),
  );
}

/** Allergens as a person or the seed wrote them: null or missing is «nobody looked». */
type Reviewed = { allergens?: readonly Allergen[] | null | undefined; mayContain: readonly Allergen[] };

/**
 * A line on the parent accepts the child (alimenti.md §3.2) only when the child adds no allergen:
 * its certain ones are certain on the parent too, its «may contain» ones are on the parent either
 * way. Farina di mandorle is in the «farina» family but does not cover a «farina» line, and milk
 * chocolate (milk certain) does not cover «cioccolato» (milk only «may contain»). Unreviewed
 * allergens on either side are not a promise, so not accepted; nor a child the file opts out.
 */
export function acceptedByParent(child: Reviewed & { accepted?: boolean | undefined }, parent: Reviewed): boolean {
  if (child.accepted === false || !child.allergens || !parent.allergens) return false;
  const certain = new Set(parent.allergens);
  const covered = new Set([...parent.allergens, ...parent.mayContain]);
  return child.allergens.every((a) => certain.has(a)) && child.mayContain.every((a) => covered.has(a));
}

/**
 * Among `ids`, food → what one may buy when the shop has none of it (alimenti.md §5.5), the first to try
 * first, with how many grams of it stand in for one. Written by the seed like `loadBoughtAs`. The seed
 * refuses one with more allergens, but a merge or an operator can add some later: it is checked here too.
 */
export async function loadSubstitutes(db: Db, ids: Iterable<string>): Promise<Map<string, Array<{ ingredientId: string; name: string; ratio: string }>>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const list = sql<Array<{ key: string; ratio: string }> | null>`${s.ingredients.attributes}->'substitutes'`;
  const isList = sql`jsonb_typeof(${s.ingredients.attributes}->'substitutes') = 'array'`;
  const rows = await db.select({ id: s.ingredients.id, allergens: s.ingredients.allergens, mayContain: s.ingredients.mayContain, list }).from(s.ingredients).where(and(inArray(s.ingredients.id, unique), isList));
  const byKey = await loadPublicIngredientsByKey(db, rows.flatMap((r) => r.list!.map((x) => x.key)));
  return new Map(
    rows.map((r) => [
      r.id,
      r.list!.flatMap(({ key, ratio }) => {
        const food = byKey.get(key);
        return food && food.id !== r.id && acceptedByParent(food, r) ? [{ ingredientId: food.id, name: food.canonicalName, ratio }] : [];
      }),
    ]),
  );
}
