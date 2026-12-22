import { stripStepPhotoMarkers } from "@boh/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../client.ts";
import * as s from "../schema.ts";

/** Adapter and version of the imports that left them. */
const LEFT_THEM = sql`(('jsonld', 'jsonld-1'), ('jsonld', 'jsonld-2'), ('microdata', 'microdata-1'))`;

/**
 * Web pages imported until 22/12/2026 kept the site's photo numbers in their steps («tritate la
 * cipolla 1 . Trasferitela…»): all of them with `jsonld-1`, many with `jsonld-2` and
 * `microdata-1`. From `jsonld-3` and `microdata-2` the import drops them; this takes them out of
 * what the earlier ones saved, of the revisions their owners made of those recipes (saved as
 * `manual`, with the numbers still in) and of their drafts still to check. Nothing else is read:
 * recipes written here, TikTok captions and newer imports never are.
 *
 * It rewrites the steps of those versions in place, the one exception to «a version never
 * changes» (docs/decisions.md, «I numeri delle foto nei passaggi»). Idempotent: cleaned text has
 * no printed marker left, so the next start writes nothing. Returns the ids it changed.
 */
export async function cleanStepPhotoMarkers(db: Database): Promise<{ versionIds: string[]; draftIds: string[] }> {
  const imported = alias(s.recipeVersions, "imported");
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: s.recipeSteps.id, versionId: s.recipeSteps.recipeVersionId, text: s.recipeSteps.text })
      .from(s.recipeSteps)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipeSteps.recipeVersionId))
      .where(
        and(
          sql`(${s.recipeVersions.provenance}->>'kind' = 'manual' or (${s.recipeVersions.provenance}->>'adapter', ${s.recipeVersions.provenance}->>'adapterVersion') in ${LEFT_THEM})`,
          inArray(
            s.recipeVersions.recipeId,
            tx
              .select({ id: imported.recipeId })
              .from(imported)
              .where(
                and(
                  sql`${imported.provenance}->>'kind' = 'import'`,
                  sql`(${imported.provenance}->>'adapter', ${imported.provenance}->>'adapterVersion') in ${LEFT_THEM}`,
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(s.recipeSteps.recipeVersionId), asc(s.recipeSteps.position));
    const byVersion = new Map<string, Array<{ id: string; text: string }>>();
    for (const r of rows) {
      const list = byVersion.get(r.versionId) ?? [];
      list.push({ id: r.id, text: r.text });
      byVersion.set(r.versionId, list);
    }
    const versionIds: string[] = [];
    for (const [versionId, steps] of byVersion) {
      const cleaned = stripStepPhotoMarkers(steps.map((st) => st.text));
      let changed = false;
      for (const [i, st] of steps.entries()) {
        if (cleaned[i] === st.text) continue;
        await tx.update(s.recipeSteps).set({ text: cleaned[i]! }).where(eq(s.recipeSteps.id, st.id));
        changed = true;
      }
      if (changed) versionIds.push(versionId);
    }

    const drafts = await tx
      .select({ id: s.recipeDrafts.id, recipe: s.recipeDrafts.recipe })
      .from(s.recipeDrafts)
      .where(
        and(
          eq(s.recipeDrafts.status, "ready"),
          sql`(${s.recipeDrafts.extracted}->'provenance'->>'adapter', ${s.recipeDrafts.extracted}->'provenance'->>'adapterVersion') in ${LEFT_THEM}`,
        ),
      )
      // Someone may be saving a draft right now: wait for it, then read what it left.
      .orderBy(asc(s.recipeDrafts.id))
      .for("update");
    const draftIds: string[] = [];
    for (const d of drafts) {
      const recipe = d.recipe as { steps?: Array<{ text?: unknown }> } | null;
      const steps = recipe?.steps;
      if (!Array.isArray(steps) || !steps.every((st) => typeof st?.text === "string")) continue;
      const texts = steps.map((st) => st.text as string);
      const cleaned = stripStepPhotoMarkers(texts);
      if (cleaned.every((t, i) => t === texts[i])) continue;
      draftIds.push(d.id);
    }
    for (const d of drafts.filter((x) => draftIds.includes(x.id))) {
      const recipe = d.recipe as { steps: Array<{ text: string }> };
      const cleaned = stripStepPhotoMarkers(recipe.steps.map((st) => st.text));
      // A review tab left open sees the draft changed (version) instead of saving the old text.
      await tx
        .update(s.recipeDrafts)
        .set({ recipe: { ...recipe, steps: recipe.steps.map((st, i) => ({ ...st, text: cleaned[i] })) }, version: sql`${s.recipeDrafts.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.recipeDrafts.id, d.id));
    }
    return { versionIds, draftIds };
  });
}
