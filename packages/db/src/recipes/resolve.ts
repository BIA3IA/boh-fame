import { normalizeIngredientName } from "@boh/domain";
import type { IngredientResolution } from "@boh/contracts";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database, Tx } from "../client.ts";
import { effectiveIngredients } from "../ingredients.ts";
import * as s from "../schema.ts";

export interface ResolveOptions {
  /**
   * A public recipe uses only public approved ingredients (alimenti.md §3.4), even when its
   * author's private aliases find the line: those still point at public ones only.
   */
  publicRecipe?: boolean;
}

/**
 * Resolve names through approved aliases only (spec §9.6, §19.3). One match is
 * "inferred" (recognized, not confirmed by a person); several matches stay
 * "unresolved" with their candidates; no fuzzy match is ever approved here.
 * An alias of a merged ingredient finds the one it was merged into; a private or
 * pending ingredient is a candidate only for its owner (alimenti.md §3.4, §3.6).
 */
export async function resolveIngredientNames(
  db: Database | Tx,
  names: string[],
  principalId: string | null,
  options: ResolveOptions = {},
): Promise<IngredientResolution[]> {
  const keys = [...new Set(names.map(normalizeIngredientName).filter((k) => k !== ""))];
  const eff = effectiveIngredients(options.publicRecipe ? null : principalId);
  const rows = keys.length
    ? await db
        .selectDistinct({ alias: s.ingredientAliases.aliasNormalized, id: eff.id, name: eff.canonicalName })
        .from(s.ingredientAliases)
        .innerJoin(eff, eq(eff.sourceId, s.ingredientAliases.ingredientId))
        .where(
          and(
            inArray(s.ingredientAliases.aliasNormalized, keys),
            eq(s.ingredientAliases.status, "approved"),
            principalId
              ? or(isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.ownerPrincipalId, principalId))
              : isNull(s.ingredientAliases.ownerPrincipalId),
          ),
        )
    : [];
  const byAlias = new Map<string, Array<{ id: string; name: string }>>();
  for (const r of rows) {
    const list = byAlias.get(r.alias) ?? [];
    if (!list.some((c) => c.id === r.id)) list.push({ id: r.id, name: r.name });
    byAlias.set(r.alias, list);
  }
  return names.map((name) => {
    const candidates = (byAlias.get(normalizeIngredientName(name)) ?? []).sort((a, b) => a.name.localeCompare(b.name, "it"));
    if (candidates.length === 1) return { name, status: "inferred", ingredient: candidates[0]!, candidates };
    return { name, status: "unresolved", ingredient: null, candidates };
  });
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
