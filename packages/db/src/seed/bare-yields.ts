import type { RecipeYield, ReviewNote } from "@boh/contracts";
import { askYieldUnit, bareYield, withoutGuessedPeople } from "@boh/domain";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../client.ts";
import * as s from "../schema.ts";

/**
 * Until 24/12/2026 a yield that is only a number was always read as people: «32» meatballs became
 * 32 people. This takes the guess back where it is not credible (`MOST_PEOPLE_UNSAID`), in the
 * saved versions and in the drafts still to check: yield unknown, the source's text untouched.
 *
 * Lists and room rounds keep the people they asked of those recipes: their target goes too, with
 * the amounts rounded for it, or a version of the app before this one would refuse to compute them.
 * Rows of a list, meals, cooked records and saved quotes stay as they are.
 *
 * Like `cleanStepPhotoMarkers` it corrects versions in place (docs/decisions.md, «Un numero da solo
 * non sono persone») and is idempotent: the next start finds nothing, unless an older version of the
 * app has written some more in between.
 */
export async function clearGuessedPeople(db: Database): Promise<{ versionIds: string[]; draftIds: string[]; selections: number; candidates: number }> {
  return db.transaction(async (tx) => {
    const guessed = await tx
      .select({ id: s.recipeVersions.id, raw: s.recipeVersions.yieldRaw, kind: s.recipeVersions.yieldKind, value: s.recipeVersions.yieldValue })
      .from(s.recipeVersions)
      .where(and(eq(s.recipeVersions.yieldKind, "servings"), sql`${s.recipeVersions.yieldRaw} ~ '[0-9]\\s*$'`))
      .orderBy(asc(s.recipeVersions.id));
    const versionIds = guessed.filter((v) => withoutGuessedPeople(v) !== v).map((v) => v.id);
    if (versionIds.length) await tx.update(s.recipeVersions).set({ yieldKind: "unknown", yieldValue: null }).where(inArray(s.recipeVersions.id, versionIds));

    const original = sql`'{"targetYield": null, "quantityOverrides": []}'::jsonb`;
    const selections = await tx.execute(sql`
      update list_recipe_selections x set input = x.input || ${original}
      from recipe_versions v
      where v.id = x.recipe_version_id and v.yield_kind = 'unknown' and jsonb_typeof(x.input->'targetYield') = 'object'
      returning x.id`);
    const candidates = await tx.execute(sql`
      update round_candidates x set summary = jsonb_set(x.summary, '{input}', (x.summary->'input') || ${original})
      from recipe_versions v
      where v.id = x.recipe_version_id and v.yield_kind = 'unknown' and jsonb_typeof(x.summary->'input'->'targetYield') = 'object'
      returning x.id`);

    const drafts = await tx
      .select({ id: s.recipeDrafts.id, recipe: s.recipeDrafts.recipe, notes: s.recipeDrafts.notes })
      .from(s.recipeDrafts)
      .where(and(eq(s.recipeDrafts.status, "ready"), sql`${s.recipeDrafts.recipe}->'yield'->>'kind' = 'servings'`))
      // Someone may be saving a draft right now: wait for it, then read what it left.
      .orderBy(asc(s.recipeDrafts.id))
      .for("update");
    const draftIds: string[] = [];
    for (const d of drafts) {
      const recipe = d.recipe as { yield: RecipeYield };
      const made = withoutGuessedPeople(recipe.yield);
      if (made === recipe.yield) continue;
      const ask: ReviewNote = { field: "yield", level: "warning", message: askYieldUnit(bareYield(made.raw)!.text) };
      const others = (d.notes as ReviewNote[]).filter((n) => n.field !== "yield");
      // A review tab left open sees the draft changed (version) instead of saving the old reading.
      await tx
        .update(s.recipeDrafts)
        .set({ recipe: { ...recipe, yield: made }, notes: [ask, ...others], version: sql`${s.recipeDrafts.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.recipeDrafts.id, d.id));
      draftIds.push(d.id);
    }
    return { versionIds, draftIds, selections: selections.length, candidates: candidates.length };
  });
}

/**
 * Lists computed before the change with a bare number taken for people keep rows divided by it
 * («400»: a hundredth of the salmon). Their rows are not rewritten by themselves (the list is what
 * one buys, and may be half ticked): the list says so, and «Vedi cosa cambia» recomputes it. A list
 * computed again since, or already with a notice, is left alone. Idempotent. The time is a few
 * minutes after #209 went live (24/12/2026, 12:50 UTC): a list made in those minutes may be asked
 * once for nothing, and its preview then changes nothing.
 */
export const OLD_DOSES_BEFORE = new Date("2026-12-24T13:00:00Z");

export async function flagListsWithOldDoses(db: Database, before: Date = OLD_DOSES_BEFORE): Promise<string[]> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .selectDistinct({ id: s.shoppingLists.id, raw: s.recipeVersions.yieldRaw })
      .from(s.shoppingLists)
      .innerJoin(s.listRecipeSelections, eq(s.listRecipeSelections.listId, s.shoppingLists.id))
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.listRecipeSelections.recipeVersionId))
      .where(and(eq(s.shoppingLists.status, "active"), isNull(s.shoppingLists.notice), lt(s.shoppingLists.computedAt, before), eq(s.recipeVersions.yieldKind, "unknown")));
    const ids = [...new Set(rows.filter((r) => bareYield(r.raw)?.people === false).map((r) => r.id))].sort();
    if (ids.length) {
      await tx
        .update(s.shoppingLists)
        .set({ notice: "doses_changed", version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
        .where(and(inArray(s.shoppingLists.id, ids), isNull(s.shoppingLists.notice)));
    }
    return ids;
  });
}
