import type { HouseRecipeShare } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { and, asc, eq, or } from "drizzle-orm";
import type { HouseAccess } from "./access.ts";

/**
 * Private recipes shared with a house (condivisione.md §3.4, §4; calendario.md §14 step 2).
 * The owner shares one of their recipes; every active member reads it and puts it in the house
 * calendar, for all its versions, until the share goes: taken back by who shared it or by who
 * manages the house, or dropped when the sharer leaves (`endMembership`).
 */

type Db = Database | Tx;

export async function loadRecipeShares(db: Db, a: HouseAccess, recipeId?: string): Promise<HouseRecipeShare[]> {
  const rows = await db
    .select({
      share: s.houseRecipeShares,
      slug: s.recipes.slug,
      title: s.recipeVersions.title,
      name: s.houseMembers.displayName,
      state: s.houseMembers.state,
    })
    .from(s.houseRecipeShares)
    .innerJoin(s.recipes, eq(s.recipes.id, s.houseRecipeShares.recipeId))
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .innerJoin(s.houseMembers, eq(s.houseMembers.id, s.houseRecipeShares.sharedByMemberId))
    .where(
      and(
        eq(s.houseRecipeShares.houseId, a.house.id),
        recipeId ? eq(s.houseRecipeShares.recipeId, recipeId) : undefined,
        // Others read only ready recipes, like everywhere else; the sharer still sees their own.
        or(eq(s.recipes.status, "ready"), eq(s.houseRecipeShares.sharedByMemberId, a.member.id)),
      ),
    )
    .orderBy(asc(s.recipeVersions.title), asc(s.recipes.id));
  return rows.map((r) => ({
    recipeId: r.share.recipeId,
    slug: r.slug,
    title: r.title,
    sharedBy: { name: r.name, inHouse: r.state === "active" },
    mine: r.share.sharedByMemberId === a.member.id,
    createdAt: r.share.createdAt.toISOString(),
  }));
}
