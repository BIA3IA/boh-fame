import { RecipeEstimateRequest, RecipeSearchRequest, type RecipeSearchResponse, type SearchResult } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import {
  classify,
  type CookedEntry,
  nextRanked,
  pickSurprise,
  rankCandidates,
  splitByDietary,
  reasonsFor,
  surpriseWeight,
  tasteProfile,
  tasteReason,
  type RankCandidate,
  type RankOptions,
  type TasteProfile,
} from "@boh/domain";
import { and, asc, eq, gte, inArray, isNotNull, or } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { loadContextForSession } from "../pricing/visibility.ts";
import { accountIdOf, requireAccount } from "../security/session.ts";
import { evaluateBatch } from "../search/evaluate.ts";
import { baseColumns, catalogConditions, loadExtras, toSummary, type BaseRow } from "./recipes.ts";

const RECENT_DAYS = 14;
/** How far back a personal Sorprendimi looks at what was cooked and how it went. */
const TASTE_DAYS = 60;

/**
 * The principal's own cooking records of the last TASTE_DAYS days, plus every older one with a
 * feedback («non rifarei» means never, not for two months), with the main category of the
 * version cooked (first by slug, as on the cards). Only `principalId`'s rows are read.
 */
/** The principal's own cooking records for the taste profile (Sorprendimi and the personal wheel). */
export async function loadCooked(db: Database, principalId: string, now: Date): Promise<CookedEntry[]> {
  const since = new Date(now.getTime() - TASTE_DAYS * 86_400_000);
  const records = await db
    .select({ recipeId: s.cookingRecords.recipeId, versionId: s.cookingRecords.recipeVersionId, feedback: s.cookingRecords.feedback, cookedAt: s.cookingRecords.cookedAt })
    .from(s.cookingRecords)
    .where(and(eq(s.cookingRecords.ownerPrincipalId, principalId), or(gte(s.cookingRecords.cookedAt, since), isNotNull(s.cookingRecords.feedback))));
  const versionIds = [...new Set(records.map((r) => r.versionId).filter((v): v is string => v !== null))];
  const category = new Map<string, string>();
  if (versionIds.length) {
    const tags = await db
      .select({ versionId: s.recipeVersionTags.recipeVersionId, slug: s.tags.slug })
      .from(s.recipeVersionTags)
      .innerJoin(s.tags, eq(s.tags.id, s.recipeVersionTags.tagId))
      .where(and(inArray(s.recipeVersionTags.recipeVersionId, versionIds), eq(s.tags.type, "category")))
      .orderBy(asc(s.tags.slug));
    for (const t of tags) if (!category.has(t.versionId)) category.set(t.versionId, t.slug);
  }
  return records.map((r) => ({
    recipeId: r.recipeId,
    category: r.versionId ? (category.get(r.versionId) ?? null) : null,
    feedback: r.feedback,
    cookedAt: r.cookedAt,
  }));
}

/**
 * Search is open to everybody; a pantry filter needs an account, and only an
 * account's own recipes and private stores take part. A foreign id answers
 * 404 (AC-49).
 */
function principalFor(c: Context<AppEnv>, pantryId: string | null): string | null {
  if (pantryId) requireAccount(c);
  return accountIdOf(c);
}

export const searchRoutes = new Hono<AppEnv>()
  /**
   * Proposals and filtered search (spec §13, §20.4): catalog filters in SQL,
   * then pantry, extras and budget on every visible candidate before the order
   * and the page (spec §13.6: never only the first page).
   */
  .post("/recipe-search", async (c) => {
    const body = await jsonBody(c, RecipeSearchRequest);
    const principalId = principalFor(c, body.pantryId);
    const { db, config } = c.get("deps");
    const now = c.get("deps").now?.() ?? new Date();
    const ctx = body.salesContextId ? await loadContextForSession(db, config, body.salesContextId, c.get("session")) : null;
    if (body.salesContextId && !ctx) throw notFound();

    const rows = (await db
      .select(baseColumns)
      .from(s.recipes)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(
        and(
          ...catalogConditions(principalId, {
            q: body.query,
            categories: body.filters.categories,
            occasions: body.filters.occasionTags,
            attributes: body.filters.attributes,
            difficulty: body.filters.difficulty,
            maxTotalMinutes: body.filters.maxTotalMinutes,
            mine: false,
          }),
        ),
      )) as BaseRow[];

    const { items, comparable, pantry } = await evaluateBatch(db, config, rows, {
      principalId,
      pantryId: body.pantryId,
      ctx,
      people: body.people,
      budget: body.budget,
      now,
    });
    const extras = await loadExtras(db, rows, principalId);
    const recent = new Set<string>();
    if (principalId && rows.length) {
      const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000);
      const cooked = await db
        .select({ recipeId: s.cookingRecords.recipeId })
        .from(s.cookingRecords)
        .where(and(eq(s.cookingRecords.ownerPrincipalId, principalId), gte(s.cookingRecords.cookedAt, since), inArray(s.cookingRecords.recipeId, rows.map((r) => r.id))));
      for (const r of cooked) if (r.recipeId) recent.add(r.recipeId);
    }

    const options: RankOptions = {
      mode: body.mode,
      maxExtras: body.filters.maxExtraIngredients,
      budget: body.budget && ctx ? { strict: body.budget.strict } : null,
      pantry: pantry !== null,
      avoidRecent: body.avoidRecent,
    };
    type Cand = RankCandidate & { row: BaseRow; why: string[] };
    const strict: Cand[] = [];
    const indicative: Cand[] = [];
    // Allergies and foods the person doesn't eat come before every other filter (spec §13.3
    // step 2) and are never relaxed: the shared gate of search, rooms and the wheel. What we
    // can't verify is at most indicative, never strict.
    const gate = splitByDietary(rows, (row) => extras.dietary.get(row.versionId)?.status);
    const dietaryExcludedCount = gate.excluded.length;
    const toCheckRows = new Set(gate.toCheck);
    for (const row of [...gate.propose, ...gate.toCheck]) {
      const dietary = extras.dietary.get(row.versionId) ?? null;
      const ev = items.get(row.id)!;
      const cost = comparable.get(row.id)!;
      const cand: Cand = {
        id: row.id,
        title: row.title,
        totalMinutes: row.totalMinutes,
        difficulty: row.difficulty,
        category: extras.tags.get(row.versionId)?.find((t) => t.type === "category")?.slug ?? null,
        groups: ev.groups,
        availableGroups: ev.availableGroups,
        extras: ev.extras,
        toConfirm: ev.toConfirm,
        comparableCents: cost.cents,
        approxCents: cost.approx,
        budget: ev.budget,
        cookedRecently: recent.has(row.id),
        servings: ev.servings,
        peopleRequested: body.people,
        row,
        why: [],
      };
      const verdict = classify(cand, options);
      const toCheck = dietary && toCheckRows.has(row) ? [`Da controllare per le tue allergie: ${dietary.notes.join(" ")}`] : [];
      if (verdict.kind === "strict" && toCheck.length === 0) strict.push(cand);
      else if (verdict.kind === "strict") indicative.push({ ...cand, why: toCheck });
      else if (verdict.kind === "indicative") indicative.push({ ...cand, why: [...toCheck, ...verdict.why] });
    }

    const rankedStrict = rankCandidates(strict, options);
    const exclude = new Set(body.exclude);
    const history = { exclude: body.exclude, onScreen: body.onScreen };
    // A personal Sorprendimi for accounts (what they liked, saved and ate lately); guests,
    // who have no history, get the uniform draw.
    let taste: TasteProfile | null = null;
    if (body.shuffle && principalId && strict.length) taste = tasteProfile(await loadCooked(db, principalId, now), extras.favorites, now);
    const { picked, newRound, poolSize } = body.shuffle
      ? pickSurprise(rankedStrict, body.shuffle.seed, history, body.limit, taste ? (cnd) => surpriseWeight(cnd, taste) : undefined)
      : nextRanked(rankedStrict, history, body.limit);
    const rankedIndicative = body.allowIndicativeResults ? rankCandidates(indicative, options).filter((cnd) => !exclude.has(cnd.id)).slice(0, body.limit) : [];

    const toResult = (cnd: Cand, personal: TasteProfile | null = null): SearchResult => {
      const why = personal ? tasteReason(cnd, personal) : null;
      return {
        recipe: toSummary(cnd.row, extras, principalId),
        evaluation: items.get(cnd.id)!,
        reasons: why ? [why, ...reasonsFor(cnd, options)] : reasonsFor(cnd, options),
        uncertainties: cnd.why,
      };
    };
    const response: RecipeSearchResponse = {
      results: picked.map((cnd) => toResult(cnd, taste)),
      indicative: rankedIndicative.map((cnd) => toResult(cnd)),
      strictCount: strict.length,
      indicativeCount: body.allowIndicativeResults ? indicative.length : 0,
      candidateCount: rows.length,
      newRound,
      roundSize: poolSize,
      budgetUnavailable: body.budget !== null && ctx === null,
      dietaryExcludedCount,
      mode: body.mode,
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(response);
  })
  /** Card estimates for one catalog page in one request (spec §5.1, §13.6). */
  .post("/recipe-estimates", async (c) => {
    const body = await jsonBody(c, RecipeEstimateRequest);
    const principalId = principalFor(c, body.pantryId);
    const { db, config } = c.get("deps");
    const ctx = body.salesContextId ? await loadContextForSession(db, config, body.salesContextId, c.get("session")) : null;
    if (body.salesContextId && !ctx) throw notFound();
    const rows = (await db
      .select(baseColumns)
      .from(s.recipes)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(and(inArray(s.recipes.id, body.recipeIds), ...catalogConditions(principalId, { q: "", categories: [], occasions: [], attributes: [], difficulty: [], maxTotalMinutes: null, mine: false })))) as BaseRow[];
    const { items } = await evaluateBatch(db, config, rows, {
      principalId,
      pantryId: body.pantryId,
      ctx,
      people: body.people,
      budget: null,
      now: c.get("deps").now?.() ?? new Date(),
    });
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: body.recipeIds.map((id) => items.get(id)).filter((x) => x !== undefined) });
  });
