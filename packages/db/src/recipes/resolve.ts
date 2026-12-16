import { normalizeIngredientName } from "@boh/domain";
import type { IngredientResolution } from "@boh/contracts";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database, Tx } from "../client.ts";
import * as s from "../schema.ts";

/**
 * Resolve names through approved aliases only (spec §9.6, §19.3). One match is
 * "inferred" (recognized, not confirmed by a person); several matches stay
 * "unresolved" with their candidates; no fuzzy match is ever approved here.
 */
export async function resolveIngredientNames(
  db: Database | Tx,
  names: string[],
  principalId: string | null,
): Promise<IngredientResolution[]> {
  const keys = [...new Set(names.map(normalizeIngredientName).filter((k) => k !== ""))];
  const rows = keys.length
    ? await db
        .selectDistinct({ alias: s.ingredientAliases.aliasNormalized, id: s.ingredients.id, name: s.ingredients.canonicalName })
        .from(s.ingredientAliases)
        .innerJoin(s.ingredients, eq(s.ingredients.id, s.ingredientAliases.ingredientId))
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
