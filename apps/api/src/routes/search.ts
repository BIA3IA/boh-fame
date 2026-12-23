import { RecipeEstimateRequest, RecipeSearchRequest, type RecipeSearchResponse, type SearchResult } from "@boh/contracts";
import { schema as s } from "@boh/db";
import {
  classify,
  justCooked,
  neverCooked,
  compatibilityNotes,
  nextMainMeal,
  nextRanked,
  pickSurprise,
  rankCandidates,
  readyOnly,
  splitByDietary,
  splitQueued,
  reasonsFor,
  surpriseReason,
  surpriseWeightAt,
  type MealCandidate,
  type RankCandidate,
  type RankOptions,
  type TasteProfile,
  type UsesIngredients,
} from "@boh/domain";
import { and, eq, gte, inArray } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { loadContextForSession } from "../pricing/visibility.ts";
import { accountIdOf, requireAccount } from "../security/session.ts";
import { evaluateBatch } from "../search/evaluate.ts";
import { loadSoon, loadTaste } from "../recommend/load.ts";
import { baseColumns, catalogConditions, loadExtras, toSummary, type BaseRow } from "./recipes.ts";

const RECENT_DAYS = 14;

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

    // Only ready recipes are proposed, the account's own drafts included (docs/algoritmi/
    // consigli.md §4, filter 2): Sorprendimi, «Altre idee» and «Forse vanno bene» alike. They
    // are not candidates, so no count below includes them; the catalogue still lists them.
    const rows = readyOnly(
      (await db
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
        )) as BaseRow[],
    );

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
    type Cand = RankCandidate & MealCandidate & UsesIngredients & { row: BaseRow; why: string[] };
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
      const categories = (extras.tags.get(row.versionId) ?? []).filter((t) => t.type === "category").map((t) => t.slug);
      const cand: Cand = {
        id: row.id,
        title: row.title,
        totalMinutes: row.totalMinutes,
        difficulty: row.difficulty,
        category: categories[0] ?? null,
        categories,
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
      const toCheck = dietary && toCheckRows.has(row) ? [`Da controllare per le tue allergie: ${compatibilityNotes(dietary).join(" ")}`] : [];
      if (verdict.kind === "strict" && toCheck.length === 0) strict.push(cand);
      else if (verdict.kind === "strict") indicative.push({ ...cand, why: toCheck });
      else if (verdict.kind === "indicative") indicative.push({ ...cand, why: [...toCheck, ...verdict.why] });
    }

    const rankedStrict = rankCandidates(strict, options);
    const exclude = new Set(body.exclude);
    const history = { exclude: body.exclude, onScreen: body.onScreen };
    // A personal Sorprendimi for accounts (what they liked, saved and ate lately); guests have
    // no history. Everybody's draw follows the meal: the next main meal from the clock in Rome,
    // lunch until 15:00 and then dinner, with the time on a working-day lunch
    // (docs/algoritmi/consigli.md §5.4, decision 5). «Altre idee» keeps its order.
    const meal = nextMainMeal(now);
    let taste: TasteProfile | null = null;
    if (body.shuffle && principalId && strict.length) taste = await loadTaste(db, principalId, extras.favorites, now);
    // Food of the chosen pantry close to its date comes out more often, and says so (§5.5). The
    // pantry was already checked by `evaluateBatch`; «Altre idee» is search, without weights.
    const { soon, requiredByVersion } =
      body.shuffle && principalId && pantry && body.pantryId && strict.length
        ? await loadSoon(db, principalId, body.pantryId, meal.day, strict.map((cnd) => cnd.row.versionId))
        : { soon: undefined, requiredByVersion: null };
    if (requiredByVersion) for (const cnd of strict) cnd.requiredIngredientIds = requiredByVersion.get(cnd.row.versionId) ?? [];
    // What the account just cooked is queued: out of Sorprendimi's rounds, it only completes a
    // page the others can't fill (docs/algoritmi/consigli.md §5.1, decision 3). «Altre idee»
    // keeps its own rule, the recent ones last with «evita le recenti».
    const queue = splitQueued(rankedStrict, (cnd) => taste !== null && justCooked(taste, cnd.id));
    // With an account, at least one card in three is a recipe never cooked, while the round has
    // some (docs/algoritmi/consigli.md §7, decision 8); «Altre idee» is search, without it.
    const profile = taste;
    const untried = profile ? (cnd: Cand) => neverCooked(profile, cnd.id) : undefined;
    const { picked, newRound, poolSize } = body.shuffle
      ? pickSurprise(queue.fresh, body.shuffle.seed, history, body.limit, (cnd) => surpriseWeightAt(cnd, taste, meal, soon), queue.queued, untried)
      : nextRanked(rankedStrict, history, body.limit);
    const rankedIndicative = body.allowIndicativeResults ? rankCandidates(indicative, options).filter((cnd) => !exclude.has(cnd.id)).slice(0, body.limit) : [];

    // Only Sorprendimi's cards say why the draw chose them; «Altre idee» and «Forse vanno bene»
    // keep the reasons of their order.
    const toResult = (cnd: Cand, drawn = false): SearchResult => {
      const why = drawn ? surpriseReason(cnd, taste, meal, soon) : null;
      return {
        recipe: toSummary(cnd.row, extras, principalId),
        evaluation: items.get(cnd.id)!,
        reasons: why ? [why, ...reasonsFor(cnd, options)] : reasonsFor(cnd, options),
        uncertainties: cnd.why,
      };
    };
    const response: RecipeSearchResponse = {
      results: picked.map((cnd) => toResult(cnd, body.shuffle !== null)),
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
