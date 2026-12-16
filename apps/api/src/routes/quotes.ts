import { createHash } from "node:crypto";
import { attributionFor, type PriceAttribution, QuoteRequest, type Quote } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import {
  computeQuote,
  ENGINE_VERSION,
  parseDecimalString,
  scaleFactor,
  toDecimalString,
  type EngineInput,
  type EngineLine,
  type EngineLot,
  type EngineObservation,
  type EngineProduct,
  type EngineRecipe,
} from "@boh/domain";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Config } from "../config.ts";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { dec, latestObservations, loadVisibleContext, matchVisible, productVisible, type ContextRow } from "../pricing/visibility.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { requireSession } from "../security/session.ts";

/** Canonical JSON (sorted keys) so equal inputs hash equally. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const unprocessable = (message: string, field: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });

interface LoadedRecipe {
  recipeId: string;
  title: string;
  engine: EngineRecipe;
  targetYield: { kind: string; value: string } | null;
  servings: number | null;
}

async function loadRecipe(db: Database, principalId: string, input: ReturnType<typeof QuoteRequest.parse>["recipes"][number], index: number): Promise<LoadedRecipe> {
  const visible = sql`((${s.recipes.visibility} = 'public_curated' and ${s.recipes.status} = 'ready') or ${s.recipes.ownerPrincipalId} = ${principalId})`;
  const [v] = await db
    .select({
      recipeId: s.recipes.id,
      title: s.recipeVersions.title,
      yieldKind: s.recipeVersions.yieldKind,
      yieldValue: s.recipeVersions.yieldValue,
      yieldRaw: s.recipeVersions.yieldRaw,
    })
    .from(s.recipeVersions)
    .innerJoin(s.recipes, eq(s.recipes.id, s.recipeVersions.recipeId))
    .where(and(eq(s.recipeVersions.id, input.recipeVersionId), visible));
  if (!v) throw notFound();

  const original = { raw: v.yieldRaw, kind: v.yieldKind, value: dec(v.yieldValue) };
  let scale = "1";
  if (input.targetYield) {
    const k = scaleFactor(original, input.targetYield);
    if (!k) throw unprocessable("Questa ricetta non si può ridimensionare in questo modo.", `recipes.${index}.targetYield`);
    scale = toDecimalString(k);
  }

  const rows = await db
    .select({ line: s.recipeIngredients, name: s.ingredients.canonicalName, dimension: s.ingredients.baseDimension })
    .from(s.recipeIngredients)
    .leftJoin(s.ingredients, eq(s.ingredients.id, s.recipeIngredients.ingredientId))
    .where(eq(s.recipeIngredients.recipeVersionId, input.recipeVersionId))
    .orderBy(asc(s.recipeIngredients.position));
  const lineIds = new Set(rows.map((r) => r.line.id));
  for (const [field, ids] of [
    ["selectedAlternativeIds", input.selectedAlternativeIds],
    ["selectedOptionalIngredientIds", input.selectedOptionalIngredientIds],
    ["quantityOverrides", input.quantityOverrides.map((o) => o.lineId)],
  ] as const) {
    if (ids.some((id) => !lineIds.has(id))) throw unprocessable("Una scelta non appartiene a questa ricetta.", `recipes.${index}.${field}`);
  }

  const lines: EngineLine[] = rows.map(({ line: l, name, dimension }) => ({
    lineId: l.id,
    position: l.position,
    name: l.name,
    ingredientId: l.ingredientId,
    ingredientName: name,
    baseDimension: dimension,
    quantityKind: l.quantityKind,
    quantityMin: dec(l.quantityMin),
    quantityMax: dec(l.quantityMax),
    unit: l.unit,
    unitText: l.unitText,
    scaling: l.scaling,
    optional: l.optional,
    alternativeGroup: l.alternativeGroup,
  }));
  const servingsTarget = input.targetYield?.kind === "servings" ? input.targetYield.value : original.kind === "servings" ? original.value : null;
  const servings = servingsTarget && /^\d+$/.test(servingsTarget) ? Number(servingsTarget) : null;
  return {
    recipeId: v.recipeId,
    title: v.title,
    targetYield: input.targetYield,
    servings,
    engine: {
      recipeVersionId: input.recipeVersionId,
      scale,
      lines,
      selectedAlternativeIds: input.selectedAlternativeIds,
      selectedOptionalIds: input.selectedOptionalIngredientIds,
      quantityOverrides: Object.fromEntries(input.quantityOverrides.map((o) => [o.lineId, o.value])),
    },
  };
}

async function loadMarket(db: Database, config: Config, ctx: ContextRow, principalId: string, ingredientIds: string[]) {
  if (ingredientIds.length === 0) return { products: [] as EngineProduct[], observations: [] as EngineObservation[], attributions: new Map<string, PriceAttribution>() };
  const demoContext = ctx.ctx.dataMode === "demo";
  const rows = await db
    .select({ product: s.products, ingredientId: s.productMatches.ingredientId })
    .from(s.productMatches)
    .innerJoin(s.products, eq(s.products.id, s.productMatches.productId))
    .where(
      and(
        inArray(s.productMatches.ingredientId, ingredientIds),
        eq(s.productMatches.status, "approved"),
        matchVisible(principalId),
        productVisible(principalId, demoContext),
      ),
    )
    .orderBy(asc(s.products.id));
  const byId = new Map<string, EngineProduct>();
  for (const { product: p, ingredientId } of rows) {
    const existing = byId.get(p.id);
    if (existing) {
      if (!existing.ingredientIds.includes(ingredientId)) existing.ingredientIds.push(ingredientId);
      continue;
    }
    byId.set(p.id, {
      productId: p.id,
      name: p.name,
      brand: p.brand,
      packageLabel: p.packageLabel,
      ingredientIds: [ingredientId],
      usable: { value: dec(p.usableQuantity), unit: p.usableUnit },
      variableWeight: p.variableWeight,
      increment: p.incrementQuantity ? { value: dec(p.incrementQuantity), unit: p.usableUnit } : null,
    });
  }
  const products = [...byId.values()];
  for (const p of products) p.ingredientIds.sort();

  const providers = await db
    .select({ id: s.priceProviders.id, key: s.priceProviders.key, policy: s.priceProviders.policy, isDemo: s.priceProviders.isDemo })
    .from(s.priceProviders);
  const maxAge = new Map(providers.map((p) => [p.id, (p.policy as { freshnessMaxAgeHours?: number }).freshnessMaxAgeHours ?? config.PRICE_MAX_AGE_HOURS]));
  const demoProviders = new Set(providers.filter((p) => p.isDemo).map((p) => p.id));
  const latest = await latestObservations(db, ctx.ctx.id, products.map((p) => p.productId), principalId);
  const keys = new Map(providers.map((p) => [p.id, p.key]));
  const observations: EngineObservation[] = [];
  const attributions = new Map<string, PriceAttribution>();
  for (const o of latest.values()) {
    // Demo prices never enter a real quote, not even through a public context (AC-53).
    if (!demoContext && (o.sourceType === "demo" || (o.providerId && demoProviders.has(o.providerId)))) continue;
    const credit = o.sourceType === "provider" && o.providerId ? attributionFor(keys.get(o.providerId)) : null;
    if (credit) attributions.set(o.id, credit);
    observations.push({
      observationId: o.id,
      productId: o.productId,
      priceCents: o.priceCents,
      observedAt: o.observedAt.toISOString(),
      observedAtPrecision: o.observedAtPrecision,
      sourceType: o.sourceType,
      availability: o.availability,
      promotion: (o.promotion as EngineObservation["promotion"]) ?? null,
      validUntil: o.validUntil?.toISOString() ?? null,
      maxAgeHours: (o.providerId && maxAge.get(o.providerId)) || config.PRICE_MAX_AGE_HOURS,
    });
  }
  observations.sort((a, b) => a.productId.localeCompare(b.productId));
  return { products, observations, attributions };
}

export const quoteRoutes = new Hono<AppEnv>()
  /**
   * New immutable quote (spec §12.11, §20.6). A partial quote is a normal
   * 200-class answer with its coverages, never a 500 (spec §20.1).
   */
  .post("/quotes", async (c) => {
    const session = requireSession(c);
    enforceLimit(c, LIMITS.quotes);
    const body = await jsonBody(c, QuoteRequest);
    const { db, config } = c.get("deps");
    const now = c.get("deps").now?.() ?? new Date();

    const ctx = await loadVisibleContext(db, config, body.salesContextId, session.principalId);
    if (!ctx) throw notFound();

    const recipes: LoadedRecipe[] = [];
    for (const [i, r] of body.recipes.entries()) recipes.push(await loadRecipe(db, session.principalId, r, i));

    let pantry: { id: string; name: string; version: number } | null = null;
    let lots: EngineLot[] | null = null;
    if (body.pantryId) {
      const [p] = await db
        .select()
        .from(s.pantries)
        .where(and(eq(s.pantries.id, body.pantryId), eq(s.pantries.ownerPrincipalId, session.principalId)));
      if (!p) throw notFound();
      if (body.expectedPantryVersion !== null && body.expectedPantryVersion !== p.version) throw versionConflict(p.version);
      pantry = { id: p.id, name: p.name, version: p.version };
      const rows = await db.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, p.id)).orderBy(asc(s.pantryLots.id));
      lots = rows.map((l) => ({
        lotId: l.id,
        ingredientId: l.ingredientId,
        state: l.quantityState,
        quantity: l.quantity !== null && l.unit ? { value: dec(l.quantity), unit: l.unit } : null,
        expiresOn: l.expiresOn,
        createdAt: l.createdAt.toISOString(),
      }));
    }

    const ingredientIds = [...new Set(recipes.flatMap((r) => r.engine.lines.map((l) => l.ingredientId)).filter((x): x is string => x !== null))];
    const { products, observations, attributions } = await loadMarket(db, config, ctx, session.principalId, ingredientIds);
    const conversions = ingredientIds.length
      ? await db
          .select()
          .from(s.unitConversions)
          .where(and(eq(s.unitConversions.status, "approved"), or(isNull(s.unitConversions.ingredientId), inArray(s.unitConversions.ingredientId, ingredientIds))))
          .orderBy(asc(s.unitConversions.id))
      : [];
    const [water] = await db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, "acqua"));

    const people = body.people ?? (recipes.length === 1 ? recipes[0]!.servings : null);
    const engineInput: EngineInput = {
      now: now.toISOString(),
      recipes: recipes.map((r) => r.engine),
      lots,
      products,
      observations,
      conversions: conversions.map((cv) => ({
        ingredientId: cv.ingredientId,
        fromUnit: cv.fromUnit,
        fromUnitText: cv.fromUnitText,
        toUnit: cv.toUnit,
        factor: dec(cv.factor),
        provenance: cv.provenance,
      })),
      excludedIngredients: water ? [{ ingredientId: water.id, reason: "tap_water" }] : [],
      loyaltyEligibility: body.loyaltyEligibility,
      productOverrides: Object.fromEntries(body.productOverrides.map((o) => [o.requirementId, o.productId])),
      confirmations: body.sufficiencyConfirmations,
      budget: body.budget,
      people,
      evaluationMode: ctx.ctx.dataMode,
      recheckMinutes: config.QUOTE_RECHECK_MINUTES,
    };
    const result = computeQuote(engineInput);
    const requestHash = createHash("sha256")
      .update(stableStringify({ ...engineInput, now: undefined, engineVersion: ENGINE_VERSION }))
      .digest("hex");

    const quoteId = crypto.randomUUID();
    const quote: Quote = {
      quoteId,
      engineVersion: ENGINE_VERSION,
      dataMode: ctx.ctx.dataMode,
      createdAt: now.toISOString(),
      recheckAfter: result.recheckAfter,
      context: {
        salesContextId: ctx.ctx.id,
        storeName: ctx.store?.name ?? ctx.ctx.area,
        city: ctx.store?.city ?? null,
        channel: ctx.ctx.channel,
        fulfillment: ctx.ctx.fulfillment,
        currency: "EUR",
        scope: ctx.ctx.scope,
      },
      recipes: recipes.map((r) => ({
        recipeId: r.recipeId,
        recipeVersionId: r.engine.recipeVersionId,
        title: r.title,
        targetYield: r.targetYield,
        scale: toDecimalString(parseDecimalString(r.engine.scale)),
      })),
      pantry: pantry ? { pantryId: pantry.id, name: pantry.name, version: pantry.version } : null,
      loyaltyEligibility: body.loyaltyEligibility,
      costs: result.costs,
      budget: result.budget,
      extras: result.extras,
      requirements: result.requirements,
      // Source and licence travel with every price from a real provider (ODbL attribution).
      purchaseLines: result.purchaseLines.map((l) => {
        const credit = attributions.get(l.observationId);
        return credit ? { ...l, attribution: credit } : l;
      }),
      excluded: result.excluded,
      unresolvedRequirements: result.unresolvedRequirements,
      assumptions: result.assumptions,
      // R1 never claims current stock: a price does not prove availability (spec §11.3).
      availability: "unknown",
    };

    await db.transaction(async (tx) => {
      await tx.insert(s.quotes).values({
        id: quoteId,
        ownerPrincipalId: session.principalId,
        requestHash,
        engineVersion: ENGINE_VERSION,
        salesContextId: ctx.ctx.id,
        pantryId: pantry?.id ?? null,
        pantryVersion: pantry?.version ?? null,
        dataMode: ctx.ctx.dataMode,
        inputSnapshot: engineInput,
        outputSnapshot: quote,
        createdAt: now,
        recheckAfter: new Date(result.recheckAfter),
      });
      const usedObservations = [...new Set(result.purchaseLines.map((l) => l.observationId))];
      const links = [
        ...recipes.map((r) => ({ quoteId, recipeVersionId: r.engine.recipeVersionId, observationId: null })),
        ...usedObservations.map((o) => ({ quoteId, recipeVersionId: null, observationId: o })),
      ];
      if (links.length) await tx.insert(s.quoteLinks).values(links);
    });

    c.header("Cache-Control", "private, no-store");
    return c.json(quote, 201);
  })
  .get("/quotes/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const [row] = await c
      .get("deps")
      .db.select({ output: s.quotes.outputSnapshot })
      .from(s.quotes)
      .where(and(eq(s.quotes.id, id), eq(s.quotes.ownerPrincipalId, session.principalId)));
    if (!row) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(row.output as Quote);
  });
