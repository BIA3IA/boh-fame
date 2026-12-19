import { stripStepPhotoMarkers } from "@boh/domain";
import { asc, eq } from "drizzle-orm";
import type { Database } from "../client.ts";
import * as s from "../schema.ts";

/**
 * Recipes imported before 19/12/2026 kept the source's photo numbers in their steps
 * («tritate la cipolla 1 . Trasferitela…»). New imports drop them (`buildDraft`); this takes
 * them out of what is already saved and of the drafts still to check. Idempotent: a procedure
 * without a run of markers comes back unchanged, so a second start writes nothing.
 */
export async function cleanStepPhotoMarkers(db: Database): Promise<{ versions: number; drafts: number }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: s.recipeSteps.id, versionId: s.recipeSteps.recipeVersionId, text: s.recipeSteps.text })
      .from(s.recipeSteps)
      .orderBy(asc(s.recipeSteps.recipeVersionId), asc(s.recipeSteps.position));
    const byVersion = new Map<string, Array<{ id: string; text: string }>>();
    for (const r of rows) {
      const list = byVersion.get(r.versionId) ?? [];
      list.push({ id: r.id, text: r.text });
      byVersion.set(r.versionId, list);
    }
    let versions = 0;
    for (const steps of byVersion.values()) {
      const cleaned = stripStepPhotoMarkers(steps.map((st) => st.text));
      let changed = false;
      for (const [i, st] of steps.entries()) {
        if (cleaned[i] === st.text) continue;
        await tx.update(s.recipeSteps).set({ text: cleaned[i]! }).where(eq(s.recipeSteps.id, st.id));
        changed = true;
      }
      if (changed) versions += 1;
    }

    const drafts = await tx.select({ id: s.recipeDrafts.id, recipe: s.recipeDrafts.recipe }).from(s.recipeDrafts).where(eq(s.recipeDrafts.status, "ready"));
    let draftCount = 0;
    for (const d of drafts) {
      const recipe = d.recipe as { steps?: Array<{ text?: unknown }> } | null;
      const steps = recipe?.steps;
      if (!Array.isArray(steps) || !steps.every((st) => typeof st?.text === "string")) continue;
      const texts = steps.map((st) => st.text as string);
      const cleaned = stripStepPhotoMarkers(texts);
      if (cleaned.every((t, i) => t === texts[i])) continue;
      const next = { ...recipe, steps: steps.map((st, i) => ({ ...st, text: cleaned[i] })) };
      await tx.update(s.recipeDrafts).set({ recipe: next }).where(eq(s.recipeDrafts.id, d.id));
      draftCount += 1;
    }
    return { versions, drafts: draftCount };
  });
}
