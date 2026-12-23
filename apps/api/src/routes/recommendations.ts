import { TodayRecommendationsQuery, type Occasion, type TodayRecommendations } from "@boh/contracts";
import { effectiveIngredients, schema as s, type Database } from "@boh/db";
import { picksForToday, splitByDietary, zonedDate, type RecommendCandidate } from "@boh/domain";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { accountIdOf, requireAccount } from "../security/session.ts";
import { loadSoon, loadTaste, requireIdeasPantry } from "../recommend/load.ts";
import { baseColumns, loadExtras, toSummary, visibleTo, type BaseRow } from "./recipes.ts";

/**
 * Seasonal produce among the required lines of some revisions: optional ones and alternatives
 * can be left out or swapped, so they say nothing about the season of the dish. Each line's
 * season is that of what it reads as for `principalId`: a merged ingredient's target; someone
 * else's private one says nothing (alimenti.md §3.4, §3.6).
 */
export async function seasonalProduce(db: Database, versionIds: string[], principalId: string | null): Promise<Map<string, Array<{ months: number[] }>>> {
  const produce = new Map<string, Array<{ months: number[] }>>();
  if (versionIds.length === 0) return produce;
  const eff = effectiveIngredients(principalId);
  const lines = await db
    .select({ versionId: s.recipeIngredients.recipeVersionId, months: eff.seasonMonths })
    .from(s.recipeIngredients)
    .innerJoin(eff, eq(eff.sourceId, s.recipeIngredients.ingredientId))
    .where(
      and(
        inArray(s.recipeIngredients.recipeVersionId, versionIds),
        eq(s.recipeIngredients.optional, false),
        isNull(s.recipeIngredients.alternativeGroup),
        isNotNull(eff.seasonMonths),
      ),
    );
  for (const l of lines) {
    if (!l.months?.length) continue;
    const list = produce.get(l.versionId) ?? [];
    list.push({ months: l.months });
    produce.set(l.versionId, list);
  }
  return produce;
}

export const recommendationRoutes = new Hono<AppEnv>()
  /**
   * The home's picks of the day (docs/decisions.md «La ricetta di oggi»): the time of year and
   * the main meal (all day, never the clock: docs/algoritmi/consigli.md §5.4) for everybody, plus
   * an account's own taste. Candidates are the public recipes and the account's
   * own, and `picksForToday` keeps only the ready ones (docs/algoritmi/consigli.md §4, filter 2,
   * the same filter as Sorprendimi, the wheel and the rooms); every private read filters by the
   * session's account.
   */
  .get("/recommendations/today", async (c) => {
    const parsed = TodayRecommendationsQuery.safeParse(c.req.query());
    if (!parsed.success) {
      // A malformed id is like someone else's.
      if (parsed.error.issues.some((i) => i.path[0] === "pantryId")) throw notFound();
      throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    }
    const { limit, pantryId } = parsed.data;
    const principalId = accountIdOf(c);
    const { db } = c.get("deps");
    if (pantryId) await requireIdeasPantry(db, requireAccount(c).principalId, pantryId);
    const now = c.get("deps").now?.() ?? new Date();
    const day = zonedDate(now);

    const rows = (await db
      .select(baseColumns)
      .from(s.recipes)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(visibleTo(principalId))) as BaseRow[];

    const extras = await loadExtras(db, rows, principalId);
    // Allergies and foods the account doesn't eat (docs/decisions.md «La ricetta di oggi e le
    // allergie»): the home only proposes what is known to be fine. «Da controllare» stays out too,
    // unlike Boh, scegli tu and the wheel, which show it last: here nobody asked for a list.
    const safe = splitByDietary(rows, (row) => extras.dietary.get(row.versionId)?.status).propose;
    const produce = await seasonalProduce(db, rows.map((r) => r.versionId), principalId);

    // The food of the pantry to use soon, only for who says which one (docs/algoritmi/frigo.md §8.1).
    const { soon, requiredByVersion } = principalId && pantryId ? await loadSoon(db, principalId, pantryId, day, safe.map((r) => r.versionId)) : { soon: undefined, requiredByVersion: null };

    type Cand = RecommendCandidate & { row: BaseRow };
    const candidates: Cand[] = safe.map((row) => {
      const tags = extras.tags.get(row.versionId) ?? [];
      const categories = tags.filter((t) => t.type === "category").map((t) => t.slug);
      return {
        id: row.id,
        category: categories[0] ?? null,
        // The meal: «principale» all day, without the clock (decision 5), so only the categories.
        categories,
        totalMinutes: row.totalMinutes,
        occasions: tags.filter((t) => t.type === "occasion").map((t) => t.slug as Occasion),
        produce: produce.get(row.versionId) ?? [],
        requiredIngredientIds: requiredByVersion?.get(row.versionId) ?? [],
        status: row.status,
        row,
      };
    });

    // Guests: the time of year only. Accounts: also what they liked, saved and just ate.
    const taste = principalId && candidates.length ? await loadTaste(db, principalId, extras.favorites, now) : null;
    const seed = principalId ? `today:${day}:${principalId}` : `today:${day}`;
    const picks = picksForToday(candidates, day, seed, limit, taste, soon);

    const body: TodayRecommendations = {
      day,
      personal: principalId !== null,
      picks: picks.map((p) => ({ recipe: toSummary(p.candidate.row, extras, principalId), reason: p.reason })),
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(body);
  });
