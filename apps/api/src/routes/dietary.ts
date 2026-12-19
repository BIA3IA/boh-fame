import { DietaryProfilePut, type DietaryProfile } from "@boh/contracts";
import { loadEffectiveIngredients, schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { loadDietaryProfile } from "../dietary/service.ts";
import { AppError } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { requireAccount } from "../security/session.ts";

export const dietaryRoutes = new Hono<AppEnv>()
  /** The account's allergies and avoided foods (spec §9.7). Private: only the owner reads them. */
  .get("/me/dietary", async (c) => {
    const session = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadDietaryProfile(c.get("deps").db, session.principalId));
  })
  /**
   * Replace the whole profile. Rooms already open keep their own copy (spec §14.2):
   * nothing changes there silently.
   */
  .put("/me/dietary", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, DietaryProfilePut);
    const { db } = c.get("deps");
    const ids = [...new Set(body.avoidedIngredientIds)];
    // Someone else's private ingredient is as unknown as a missing one; a merged one is stored as
    // its target (alimenti.md §3.4, §3.6).
    const found = await loadEffectiveIngredients(db, ids, session.principalId);
    if (ids.length) {
      if (found.size !== ids.length) throw new AppError(422, "VALIDATION_FAILED", "Un ingrediente scelto non esiste.", { fieldErrors: { avoidedIngredientIds: ["Ingrediente sconosciuto"] } });
    }
    const allergens = [...new Set(body.allergens)];
    await db.transaction(async (tx) => {
      await tx
        .insert(s.preferences)
        .values({ principalId: session.principalId, allergens })
        .onConflictDoUpdate({ target: s.preferences.principalId, set: { allergens, version: sql`${s.preferences.version} + 1`, updatedAt: sql`now()` } });
      await tx.delete(s.avoidedIngredients).where(eq(s.avoidedIngredients.principalId, session.principalId));
      const targets = [...new Set(ids.map((id) => found.get(id)!.id))];
      if (targets.length) await tx.insert(s.avoidedIngredients).values(targets.map((ingredientId) => ({ principalId: session.principalId, ingredientId })));
    });
    const out: DietaryProfile = await loadDietaryProfile(db, session.principalId);
    c.header("Cache-Control", "private, no-store");
    return c.json(out);
  });
