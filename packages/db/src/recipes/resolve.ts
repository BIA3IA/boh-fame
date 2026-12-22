import {
  buildMatcherIndex,
  type LineInput,
  type LineMatch,
  type ProductCatalog,
  type MatcherIndex,
  MATCHER_VERSION,
  type MatchMethod,
  matchLine,
  normalizeIngredientName,
} from "@boh/domain";
import type { IngredientResolution } from "@boh/contracts";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { Database, Tx } from "../client.ts";
import { effectiveIngredients, ingredientUsableBy } from "../ingredients.ts";
import * as s from "../schema.ts";

export interface ResolveOptions {
  /**
   * A public recipe uses only public approved ingredients (alimenti.md §3.4), even when its
   * author's private aliases find the line: those still point at public ones only.
   */
  publicRecipe?: boolean;
}

/**
 * The catalogue snapshot the matcher reads (docs/algoritmi/alimenti.md §6): the
 * ingredients the lines may use, as alimenti.md §3.4 says (public approved ones,
 * plus the person's own approved or pending ones, never merged ones; for a public
 * recipe public approved ones only), and the approved aliases, public or the
 * person's own. An alias of a merged ingredient finds the one it was merged into (§3.6).
 */
export async function loadMatcherCatalog(db: Database | Tx, principalId: string | null, options: ResolveOptions = {}): Promise<ProductCatalog> {
  const ingredientsOf = options.publicRecipe ? null : principalId;
  const ingredients = await db
    .select({
      id: s.ingredients.id,
      key: s.ingredients.key,
      name: s.ingredients.canonicalName,
      dimension: s.ingredients.baseDimension,
      plural: s.ingredients.pluralName,
      parentId: s.ingredients.parentId,
      varieties: s.ingredients.varieties,
      allergens: s.ingredients.allergens,
      mayContain: s.ingredients.mayContain,
      department: s.ingredients.department,
    })
    .from(s.ingredients)
    .where(ingredientUsableBy(ingredientsOf));
  const eff = effectiveIngredients(ingredientsOf);
  const aliases = await db
    .select({ alias: s.ingredientAliases.aliasNormalized, ingredientId: eff.id, kind: s.ingredientAliases.kind, source: s.ingredientAliases.source })
    .from(s.ingredientAliases)
    .innerJoin(eff, eq(eff.sourceId, s.ingredientAliases.ingredientId))
    .where(
      and(
        eq(s.ingredientAliases.status, "approved"),
        principalId ? or(isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.ownerPrincipalId, principalId)) : isNull(s.ingredientAliases.ownerPrincipalId),
      ),
    );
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
export async function resolveIngredientLines(
  db: Database | Tx,
  lines: readonly LineInput[],
  principalId: string | null,
  options: ResolveOptions = {},
): Promise<LineResolution[]> {
  if (lines.length === 0) return [];
  return resolveWithIndex(buildMatcherIndex(await loadMatcherCatalog(db, principalId, options)), lines);
}

/** The same with a catalogue index already built, for callers that read many recipes (the re-reading job, §6.8). */
export function resolveWithIndex(index: MatcherIndex, lines: readonly LineInput[]): LineResolution[] {
  return lines.map((l) => toResolution(index, l.name, matchLine(index, l)));
}

/**
 * Resolve names through the matcher (spec §9.6, §19.3; alimenti.md §6). One
 * ingredient found by alias or declared variety is "inferred" (recognized, not
 * confirmed by a person); several stay "unresolved" with their candidates; an
 * approximate match is only proposed, never approved here.
 */
export async function resolveIngredientNames(
  db: Database | Tx,
  names: string[],
  principalId: string | null,
  options: ResolveOptions = {},
): Promise<IngredientResolution[]> {
  const lines = names.map(
    (name): LineInput => ({
      rawText: name, name, quantityKind: "unspecified", quantityMin: null, quantityMax: null, unit: null, unitText: null, preparationNote: null, optional: false,
    }),
  );
  return (await resolveIngredientLines(db, lines, principalId, options)).map(({ name, status, ingredient, candidates }) => ({ name, status, ingredient, candidates }));
}

/**
 * Prefix search for the ingredient picker, over canonical names and public aliases.
 * A merged name finds the ingredient it went into; private and pending ones only
 * their owner's (alimenti.md §3.4, §3.6).
 */
export async function suggestIngredients(db: Database, q: string, principalId: string | null = null, limit = 10): Promise<Array<{ id: string; name: string }>> {
  const key = normalizeIngredientName(q);
  if (key.length < 2) return [];
  const prefix = `${key.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const word = `% ${prefix}`;
  const eff = effectiveIngredients(principalId);
  return db
    .select({ id: eff.id, name: eff.canonicalName })
    .from(eff)
    .where(
      // A private name merged into a public ingredient is searched only by its owner: anyone else
      // finding the target through it would learn that name exists.
      sql`(${eff.sourceOwnerId} is null or ${eff.sourceOwnerId} = ${principalId})
       and (lower(${eff.sourceName}) like ${prefix}
       or exists (
         select 1 from ${s.ingredientAliases} a
         where a.ingredient_id = ${eff.sourceId} and a.status = 'approved' and a.owner_principal_id is null
           and (a.alias_normalized like ${prefix} or a.alias_normalized like ${word})))`,
    )
    .groupBy(eff.id, eff.canonicalName)
    .orderBy(sql`(lower(${eff.canonicalName}) like ${prefix}) desc`, eff.canonicalName)
    .limit(limit);
}
