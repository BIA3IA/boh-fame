import { PUBLIC_VISIBILITIES } from "@boh/contracts";
import { inArray, sql, type SQL } from "drizzle-orm";
import * as s from "../schema.ts";

/**
 * Readable by everyone, guests included: the curated catalog (development data) and owned
 * public recipes, both only when ready (docs/decisions.md, 18/12/2026). Every query that lists
 * or opens recipes for someone who is not the owner goes through this.
 */
export function publicRecipeSql(): SQL {
  return sql`(${inArray(s.recipes.visibility, [...PUBLIC_VISIBILITIES])} and ${s.recipes.status} = 'ready')`;
}

/** Public, or owned by the caller (spec §13.3 step 1). A null principal sees only public recipes. */
export function recipeVisibleTo(principalId: string | null): SQL {
  return principalId ? sql`(${publicRecipeSql()} or ${s.recipes.ownerPrincipalId} = ${principalId})` : publicRecipeSql();
}

/** Shared with the house (any SQL expression for its id), and ready like every recipe others read. */
const sharedWith = (houseId: SQL | string): SQL =>
  sql`(${s.recipes.status} = 'ready' and exists (select 1 from ${s.houseRecipeShares} hrs where hrs.house_id = ${houseId} and hrs.recipe_id = ${s.recipes.id}))`;

/**
 * What a house calendar may hold, for whoever reads or writes it (calendario.md §4.2, A.2;
 * condivisione.md §8.6): public recipes and those shared with the house. Not the writer's own
 * private recipes: they go in only once shared, so the house never shows something its members
 * can't open. The caller has already checked that the reader is an active member.
 */
export function recipeVisibleInHouse(houseId: SQL | string): SQL {
  return sql`(${publicRecipeSql()} or ${sharedWith(houseId)})`;
}

/**
 * What a person may open: what they see, plus the recipes shared with a house they are an active
 * member of (condivisione.md §4, §12 «Leggere una ricetta privata condivisa con la casa»). Used
 * where a recipe is read by id (the page, its cost, «Ho cucinato», the lists' references), never
 * to list or propose recipes: the catalog, the search, the suggestions and the rooms stay on
 * `recipeVisibleTo`, so a house member's private recipe never reaches a room or a personal
 * proposal (calendario.md §4.2).
 */
export function recipeReadableBy(principalId: string | null): SQL {
  if (!principalId) return publicRecipeSql();
  return sql`(${recipeVisibleTo(principalId)} or (${s.recipes.status} = 'ready' and exists (
    select 1 from ${s.houseRecipeShares} hrs
    join ${s.houseMembers} hm on hm.house_id = hrs.house_id
    where hrs.recipe_id = ${s.recipes.id} and hm.principal_id = ${principalId} and hm.state = 'active')))`;
}
