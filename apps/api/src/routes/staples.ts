import { type Quantity, StaplePut } from "@boh/contracts";
import { holdEffectiveIngredients, ingredientOrMergedInto, schema as s, type Tx } from "@boh/db";
import { toBase } from "@boh/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { requireAccount } from "../security/session.ts";
import { loadOutlook } from "../pantry/outlook.ts";
import { dec } from "../pricing/visibility.ts";
import { inTransaction } from "../transaction.ts";
import { requireOwnedPantry } from "./pantries.ts";

const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

const DIMENSION_WORD = { mass: "in grammi o chili", volume: "in millilitri o litri", count: "in pezzi" } as const;

/**
 * The ingredient as the caller reads it (a merged one as its target). Another member's private
 * ingredient, or an id that is not an ingredient, is unknown here: 404, as any id that is not yours.
 */
async function effectiveIngredient(tx: Tx, principalId: string, id: string) {
  const ing = (await holdEffectiveIngredients(tx, [id], principalId)).get(id);
  if (!ing) throw notFound();
  return ing;
}

/** The staple rows of one ingredient in a pantry, also those left on what was merged into it. */
const stapleRows = (tx: Tx, pantryId: string, ingredientId: string) =>
  tx
    .select()
    .from(s.pantryStaples)
    .where(and(eq(s.pantryStaples.pantryId, pantryId), ingredientOrMergedInto(s.pantryStaples.ingredientId, [ingredientId])))
    .orderBy(asc(s.pantryStaples.createdAt), asc(s.pantryStaples.id))
    .for("update");

/** The same amount: 1 l and 1000 ml are the same threshold. */
function sameThreshold(row: typeof s.pantryStaples.$inferSelect, t: Quantity | null): boolean {
  if (t === null || row.thresholdQuantity === null || !row.thresholdUnit) return t === null && row.thresholdQuantity === null;
  const a = toBase({ value: dec(row.thresholdQuantity), unit: row.thresholdUnit });
  const b = toBase(t);
  return a.dimension === b.dimension && a.value.eq(b.value);
}

/**
 * «Da tenere sempre» and «Da ricomprare» (docs/algoritmi/frigo.md §5.1, §5.5, A.6; step 3 of
 * §10). The pantry is mine or of a house I am in (condivisione.md §8.4): every member of a house
 * reads and changes its staples (frigo.md §8.3). Anything else answers 404.
 */
export const stapleRoutes = new Hono<AppEnv>()
  .get("/pantries/:id/outlook", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const outlook = await loadOutlook(c.get("deps").db, session.principalId, id, nowOf(c));
    if (!outlook) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(outlook);
  })
  /**
   * Mark an ingredient «da tenere sempre», with or without a threshold: the desired state, so the
   * same request twice changes nothing. With `expectedVersion`, a threshold changed meanwhile by
   * another phone or another member is a conflict (409), not overwritten.
   */
  .put("/pantries/:id/staples/:ingredientId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const ingredientId = uuidParam(c, "ingredientId");
    const body = await jsonBody(c, StaplePut);
    const { db } = c.get("deps");
    await inTransaction(db, async (tx) => {
      // The pantry row is locked: two phones marking the same ingredient are served in turn.
      await requireOwnedPantry(tx, session.principalId, id, true);
      const ing = await effectiveIngredient(tx, session.principalId, ingredientId);
      // In the ingredient's base dimension (alimenti.md §11): 500 ml of oil, 2 heads of garlic.
      if (body.threshold && ing.baseDimension && toBase(body.threshold).dimension !== ing.baseDimension) {
        throw new AppError(422, "VALIDATION_FAILED", `La soglia di ${ing.canonicalName} si scrive ${DIMENSION_WORD[ing.baseDimension]}.`, {
          fieldErrors: { threshold: ["Unità diversa da quella dell'ingrediente"] },
        });
      }
      const [row, ...duplicates] = await stapleRows(tx, id, ing.id);
      // Two rows that read as one ingredient after a merge become one (alimenti.md §3.6).
      if (duplicates.length) await tx.delete(s.pantryStaples).where(inArray(s.pantryStaples.id, duplicates.map((d) => d.id)));
      if (!row) {
        // A threshold edited on a page that still showed it: somebody took it away meanwhile.
        if (body.expectedVersion !== undefined) {
          throw new AppError(409, "VERSION_CONFLICT", `${ing.canonicalName} non è più tra le cose da tenere sempre: l'ha tolto qualcun altro.`, { retryable: false });
        }
        await tx.insert(s.pantryStaples).values({
          pantryId: id,
          ingredientId: ing.id,
          thresholdQuantity: body.threshold?.value ?? null,
          thresholdUnit: body.threshold?.unit ?? null,
          createdByPrincipalId: session.principalId,
        });
        return;
      }
      // Only marking (no threshold in the body): already marked, so the threshold stays as it is,
      // whoever set it. A row left on a merged ingredient moves to the one it reads as.
      if (body.threshold === undefined) {
        if (row.ingredientId !== ing.id) await tx.update(s.pantryStaples).set({ ingredientId: ing.id, updatedAt: sql`now()` }).where(eq(s.pantryStaples.id, row.id));
        return;
      }
      const threshold = body.threshold;
      if (sameThreshold(row, threshold) && row.ingredientId === ing.id) return;
      if (body.expectedVersion !== undefined && body.expectedVersion !== row.version && !sameThreshold(row, threshold)) throw versionConflict(row.version);
      await tx
        .update(s.pantryStaples)
        .set({
          ingredientId: ing.id,
          thresholdQuantity: threshold?.value ?? null,
          thresholdUnit: threshold?.unit ?? null,
          version: sql`${s.pantryStaples.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(s.pantryStaples.id, row.id));
    });
    return c.json((await loadOutlook(db, session.principalId, id, nowOf(c)))!);
  })
  /** Not «da tenere sempre» any more. Already not: nothing to do, the same answer (a retry). */
  .delete("/pantries/:id/staples/:ingredientId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const ingredientId = uuidParam(c, "ingredientId");
    const { db } = c.get("deps");
    await inTransaction(db, async (tx) => {
      await requireOwnedPantry(tx, session.principalId, id, true);
      const ing = await effectiveIngredient(tx, session.principalId, ingredientId);
      await tx.delete(s.pantryStaples).where(and(eq(s.pantryStaples.pantryId, id), ingredientOrMergedInto(s.pantryStaples.ingredientId, [ing.id])));
    });
    return c.body(null, 204);
  });
