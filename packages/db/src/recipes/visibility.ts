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
