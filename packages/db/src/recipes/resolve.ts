import {
  buildMatcherIndex,
  type LineInput,
  type LineMatch,
  type MatcherCatalog,
  type MatcherIndex,
  MATCHER_VERSION,
  type MatchMethod,
  matchLine,
  normalizeIngredientName,
} from "@boh/domain";
import type { IngredientResolution } from "@boh/contracts";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { Database, Tx } from "../client.ts";
import * as s from "../schema.ts";

/**
 * The catalogue snapshot the matcher reads (docs/algoritmi/alimenti.md §6): the
 * approved ingredients, public or the person's own, never merged ones (their
 * aliases move to the one that stays, §3.6); the approved public aliases, plus
 * the private ones of the person the lines are read for, never anyone else's.
 */
export async function loadMatcherCatalog(db: Database | Tx, principalId: string | null): Promise<MatcherCatalog> {
  const visible = (owner: typeof s.ingredients.ownerPrincipalId | typeof s.ingredientAliases.ownerPrincipalId) =>
    principalId ? or(isNull(owner), eq(owner, principalId)) : isNull(owner);
  const ingredients = await db
    .select({
      id: s.ingredients.id,
      name: s.ingredients.canonicalName,
      plural: s.ingredients.pluralName,
      parentId: s.ingredients.parentId,
      allergens: s.ingredients.allergens,
      mayContain: s.ingredients.mayContain,
      department: s.ingredients.department,
    })
    .from(s.ingredients)
    .where(and(eq(s.ingredients.status, "approved"), isNull(s.ingredients.mergedIntoId), visible(s.ingredients.ownerPrincipalId)));
  const aliases = await db
    .select({ alias: s.ingredientAliases.aliasNormalized, ingredientId: s.ingredientAliases.ingredientId, kind: s.ingredientAliases.kind, source: s.ingredientAliases.source })
    .from(s.ingredientAliases)
    .where(and(eq(s.ingredientAliases.status, "approved"), visible(s.ingredientAliases.ownerPrincipalId)));
  // Aliases of ingredients outside the snapshot are dropped by the index.
  return { ingredients, aliases };
}

/** What the API stores and answers for one line. */
export interface LineResolution extends IngredientResolution {
  /** How the ingredient was found (§6.6); null when the line has none. */
  method: MatchMethod | null;
  matcherVersion: number;
}

/**
 * One line of the matcher as one row of today. A line the matcher splits
 * («sale e pepe q.b.») is still one row: it stays unresolved, as before, until
 * a row can hold two ingredients (docs/decisions.md, «Catalogo, passo 6»). The
 * proposal of the approximate search and the ingredient of an allergen
 * warning come first among the candidates, and nothing is selected.
 */
function toResolution(index: MatcherIndex, name: string, m: LineMatch): LineResolution {
  const ref = (id: string) => ({ id, name: index.byId.get(id)!.name });
  const unresolved = { name, status: "unresolved" as const, ingredient: null, candidates: [], method: null, matcherVersion: MATCHER_VERSION };
  if (m.items.length !== 1) return unresolved;
  const it = m.items[0]!;
  const candidates = it.candidates.map((c) => ref(c.id));
  if (it.status === "inferred" && it.ingredientId) {
    return { name, status: "inferred", ingredient: ref(it.ingredientId), candidates, method: it.method, matcherVersion: MATCHER_VERSION };
  }
  return { ...unresolved, candidates };
}

/** Lines with their text: the words of the whole line count for allergens (§7.1), the quantity for splits. */
export async function resolveIngredientLines(db: Database | Tx, lines: readonly LineInput[], principalId: string | null): Promise<LineResolution[]> {
  if (lines.length === 0) return [];
  const index = buildMatcherIndex(await loadMatcherCatalog(db, principalId));
  return lines.map((l) => toResolution(index, l.name, matchLine(index, l)));
}

/**
 * Resolve names through the matcher (spec §9.6, §19.3; alimenti.md §6). One
 * ingredient found by alias or declared variety is "inferred" (recognized, not
 * confirmed by a person); several stay "unresolved" with their candidates; an
 * approximate match is only proposed, never approved here.
 */
export async function resolveIngredientNames(db: Database | Tx, names: string[], principalId: string | null): Promise<IngredientResolution[]> {
  const lines = names.map(
    (name): LineInput => ({
      rawText: name, name, quantityKind: "unspecified", quantityMin: null, quantityMax: null, unit: null, unitText: null, preparationNote: null, optional: false,
    }),
  );
  return (await resolveIngredientLines(db, lines, principalId)).map(({ name, status, ingredient, candidates }) => ({ name, status, ingredient, candidates }));
}

/** Prefix search for the ingredient picker, over canonical names and public aliases. */
export async function suggestIngredients(db: Database, q: string, limit = 10): Promise<Array<{ id: string; name: string }>> {
  const key = normalizeIngredientName(q);
  if (key.length < 2) return [];
  const prefix = `${key.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const word = `% ${prefix}`;
  const rows = await db.execute<{ id: string; name: string }>(sql`
    select i.id, i.canonical_name as name
    from ingredients i
    where lower(i.canonical_name) like ${prefix}
       or exists (
         select 1 from ingredient_aliases a
         where a.ingredient_id = i.id and a.status = 'approved' and a.owner_principal_id is null
           and (a.alias_normalized like ${prefix} or a.alias_normalized like ${word}))
    order by (lower(i.canonical_name) like ${prefix}) desc, i.canonical_name
    limit ${limit}`);
  return [...rows];
}
