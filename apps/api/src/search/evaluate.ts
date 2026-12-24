import type { Budget, RecipeEvaluation } from "@boh/contracts";
import type { Database } from "@boh/db";
import { computeQuote, costGaps, scaleFactor, toDecimalString, type EngineInput, type EngineLot, type EngineRecipe } from "@boh/domain";
import type { Config } from "../config.ts";
import type { ContextRow } from "../pricing/visibility.ts";
import { hasCard } from "../pricing/loyalty.ts";
import { loadPreferences } from "../pricing/preferences.ts";
import { ingredientIdsOfLines, loadConversions, loadEngineLines, loadExclusions, loadMarket, loadPantryLots, type PantryRef } from "../pricing/quote-service.ts";
import type { BaseRow } from "../routes/recipes.ts";

export interface BatchOptions {
  principalId: string | null;
  pantryId: string | null;
  /** Availability shared into a room, used instead of a pantry (spec §15.4). */
  lots?: EngineLot[];
  /** The result is for a room, where not everybody has an account (`pricing/visibility.ts`). */
  shared?: boolean;
  ctx: ContextRow | null;
  people: number | null;
  budget: Budget | null;
  now: Date;
}

/** Trim the decimal tail Postgres numeric(20,6) adds. */
const trim = (v: string | null) => (v === null ? null : v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v);

/**
 * Evaluate many candidates with one load of lines, pantry, products, prices
 * and conversions, then the pure engine per recipe in memory (spec §13.6):
 * no live fetch and no query per card. Nothing is stored: the detail page
 * creates the real, immutable quote.
 */
export async function evaluateBatch(db: Database, config: Config, rows: BaseRow[], o: BatchOptions): Promise<{ items: Map<string, RecipeEvaluation>; comparable: Map<string, { cents: number | null; approx: number | null }>; pantry: PantryRef | null }> {
  const lines = await loadEngineLines(db, rows.map((r) => r.versionId), o.principalId);
  let lots: EngineLot[] | null = null;
  let pantry: PantryRef | null = null;
  if (o.lots) lots = o.lots;
  else if (o.pantryId) {
    if (!o.principalId) lots = null;
    else ({ pantry, lots } = await loadPantryLots(db, o.principalId, o.pantryId));
  }
  const ingredientIds = ingredientIdsOfLines([...lines.values()].flat());
  const market = o.ctx ? await loadMarket(db, config, o.ctx, o.principalId, ingredientIds, o.shared) : { products: [], observations: [], notStocked: [] };
  // Like a quote: one's own choices, never in a room.
  const preferences = o.ctx && o.principalId && !o.shared && !o.lots ? await loadPreferences(db, { principalId: o.principalId }, o.ctx, ingredientIds, o.principalId) : {};
  const card = !o.shared && !o.lots && (await hasCard(db, o.principalId, o.ctx));
  const conversions = await loadConversions(db, ingredientIds);
  const excludedIngredients = await loadExclusions(db);

  const items = new Map<string, RecipeEvaluation>();
  // Ranking compares the budget basis (or the missing purchase): only complete, determined totals.
  const comparable = new Map<string, { cents: number | null; approx: number | null }>();
  const basis = o.budget?.basis ?? "missing_purchase";
  for (const r of rows) {
    const original = { raw: r.yieldRaw, kind: r.yieldKind, value: trim(r.yieldValue) };
    let scale = "1";
    let servings: number | null = original.kind === "servings" && original.value && /^\d+$/.test(original.value) ? Number(original.value) : null;
    if (o.people !== null && original.kind === "servings" && original.value) {
      const k = scaleFactor(original, { kind: "servings", value: String(o.people) });
      if (k) {
        scale = toDecimalString(k);
        servings = o.people;
      }
    }
    const engineRecipe: EngineRecipe = {
      recipeVersionId: r.versionId,
      scale,
      lines: lines.get(r.versionId) ?? [],
      selectedAlternativeIds: [],
      selectedOptionalIds: [],
      quantityOverrides: {},
    };
    const input: EngineInput = {
      now: o.now.toISOString(),
      recipes: [engineRecipe],
      lots,
      products: market.products,
      observations: market.observations,
      notStocked: market.notStocked,
      conversions,
      excludedIngredients,
      loyaltyEligibility: card,
      productOverrides: {},
      preferences,
      confirmations: [],
      budget: o.ctx ? o.budget : null,
      people: o.people ?? servings,
      evaluationMode: o.ctx?.ctx.dataMode ?? "manual",
      recheckMinutes: config.QUOTE_RECHECK_MINUTES,
    };
    const res = computeQuote(input);
    const m = res.costs.missingPurchase;
    const b = basis === "consumption" ? res.costs.consumption : basis === "full_purchase" ? res.costs.fullPurchase : m;
    comparable.set(r.id, o.ctx ? { cents: b.totalCents, approx: b.estimatedTotalCents } : { cents: null, approx: null });
    items.set(r.id, {
      recipeId: r.id,
      recipeVersionId: r.versionId,
      servings: original.kind === "servings" ? servings : null,
      groups: res.requirements.length,
      availableGroups: res.requirements.filter((q) => q.status === "available").length,
      extras: res.extras,
      toConfirm: res.requirements.filter((q) => q.status === "to_confirm").length,
      estimate: o.ctx
        ? {
            metric: "missing_purchase",
            totalCents: m.totalCents,
            estimatedTotalCents: m.estimatedTotalCents,
            knownSubtotalCents: m.knownSubtotalCents,
            estimatedSubtotalCents: m.estimatedSubtotalCents,
            gaps: costGaps(m),
            coverage: m.coverage,
            coveredGroups: m.coveredGroups,
            totalGroups: m.totalGroups,
            freshness: m.freshness,
            quality: m.quality,
          }
        : null,
      budget: res.budget ? { status: res.budget.status, reason: res.budget.reason } : null,
      dataMode: o.ctx?.ctx.dataMode ?? null,
    });
  }
  return { items, comparable, pantry };
}
