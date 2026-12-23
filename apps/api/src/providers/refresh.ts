import { createHash } from "node:crypto";
import { schema as s, type Database, type ProviderRefreshPolicy } from "@boh/db";
import { zonedDate, zonedStartOfDay } from "@boh/domain";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { SourceRateLimiter } from "../import/rate-limit.ts";
import type { JobHandler, JobOutcome, JobRow } from "../jobs/worker.ts";
import type { Logger } from "../log.ts";
import type { ApprovedProduct, AreaQuery, PriceProvider, ProviderFailure, ProviderLocation } from "./types.ts";

/**
 * Scheduled price refresh (spec §22.1–22.4), in two kinds of jobs:
 *
 * - `price_refresh.area`: lists the provider's places in one area and keeps a
 *   public sales context for each, keyed on the provider's place id; then queues
 *   one place job per context.
 * - `price_refresh.place`: fetches the prices of the reviewed product codes at
 *   that place and appends them as observations, keyed on the provider's price
 *   id, so a job that runs twice (crash, lease expiry) never stores a price twice.
 *
 * A product the provider now shows as something else, or no longer has, keeps its stored
 * prices but no quote uses them (`withdrawPrices`), until a good read brings it back.
 *
 * Every job re-checks the gate first, so the kill switch also stops work that
 * was already queued.
 */

export const PRICE_REFRESH_AREA_JOB = "price_refresh.area";
export const PRICE_REFRESH_PLACE_JOB = "price_refresh.place";

const DAY_MS = 24 * 60 * 60 * 1000;

const RefreshPolicy = z.object({
  enabled: z.boolean(),
  rateLimitPerMinute: z.int().positive(),
  timeoutMs: z.int().positive(),
  maxResponseBytes: z.int().positive(),
  lookbackDays: z.int().positive().max(365),
  maxLocationsPerArea: z.int().positive().max(100),
  areas: z.array(
    z.discriminatedUnion("kind", [
      z.object({ key: z.string(), label: z.string(), kind: z.literal("city"), city: z.string(), countryCode: z.string() }),
      z.object({ key: z.string(), label: z.string(), kind: z.literal("nearby"), lat: z.number(), lon: z.number(), radiusKm: z.number().positive().max(100) }),
      z.object({ key: z.string(), label: z.string(), kind: z.literal("online") }),
    ]),
  ),
});

type ProviderRow = typeof s.priceProviders.$inferSelect;

export type GateResult = { open: true; policy: ProviderRefreshPolicy } | { open: false; reason: string };

/**
 * All three switches must be on (docs/decisions.md, M6):
 * PROVIDER_REFRESH_ENABLED, the registry flag, and status "enabled" in the database.
 */
export function refreshGate(config: Pick<Config, "PROVIDER_REFRESH_ENABLED">, row: Pick<ProviderRow, "status" | "policy" | "isDemo">): GateResult {
  if (!config.PROVIDER_REFRESH_ENABLED) return { open: false, reason: "global_off" };
  if (row.isDemo) return { open: false, reason: "demo" };
  const parsed = RefreshPolicy.safeParse((row.policy as { refresh?: unknown }).refresh);
  if (!parsed.success) return { open: false, reason: "no_refresh_policy" };
  if (!parsed.data.enabled) return { open: false, reason: "registry_off" };
  if (row.status !== "enabled") return { open: false, reason: `status_${row.status}` };
  return { open: true, policy: parsed.data };
}

export interface RefreshDeps {
  db: Database;
  config: Pick<Config, "PROVIDER_REFRESH_ENABLED">;
  /** Builds the adapter for a provider key with its refresh limits. */
  providerFor: (key: string, policy: ProviderRefreshPolicy) => PriceProvider;
  limiter: SourceRateLimiter;
  now?: () => Date;
  log?: Logger;
}

const AreaPayload = z.object({ provider: z.string(), area: z.string() });
const PlacePayload = z.object({ provider: z.string(), contextId: z.uuid() });

async function loadProvider(db: Database, key: string): Promise<ProviderRow | null> {
  const [row] = await db.select().from(s.priceProviders).where(eq(s.priceProviders.key, key));
  return row ?? null;
}

/** Approved mappings of a provider and a short hash of the set (part of the dedupe key, spec §22.2). */
export async function approvedMappings(db: Database, providerId: string) {
  const rows = await db
    .select()
    .from(s.providerProductMappings)
    .where(and(eq(s.providerProductMappings.providerId, providerId), eq(s.providerProductMappings.status, "approved")))
    .orderBy(s.providerProductMappings.gtin);
  const version = createHash("sha256")
    .update(rows.map((r) => `${r.externalCode ?? ""}:${r.gtin}:${r.ingredientId}:${r.usableQuantity}:${r.usableUnit}`).join("|"))
    .digest("hex")
    .slice(0, 12);
  return { rows, version };
}

/**
 * Applies the reviewed mappings to the public catalog: a product per approved
 * code with its approved ingredient match; a code no longer approved loses its
 * public match (its old prices stay, but no quote uses them). Idempotent.
 * The product's provider id is the provider's own code when it has one
 * (`externalCode`), else the barcode. Returns that id → product id for approved codes.
 */
export async function syncMappings(db: Database, providerId: string): Promise<Map<string, string>> {
  const all = await db.select().from(s.providerProductMappings).where(eq(s.providerProductMappings.providerId, providerId));
  const out = new Map<string, string>();
  for (const m of all) {
    const externalId = m.externalCode ?? m.gtin;
    if (m.status !== "approved") {
      const [p] = await db
        .select({ id: s.products.id })
        .from(s.products)
        .where(and(eq(s.products.providerId, providerId), eq(s.products.externalId, externalId)));
      if (p) await db.delete(s.productMatches).where(and(eq(s.productMatches.productId, p.id), isNull(s.productMatches.ownerPrincipalId)));
      continue;
    }
    const values = {
      gtin: m.gtin,
      name: m.name,
      brand: m.brand,
      packageLabel: m.packageLabel,
      usableQuantity: m.usableQuantity,
      usableUnit: m.usableUnit,
      variableWeight: m.variableWeight,
    };
    const [product] = await db
      .insert(s.products)
      .values({ ...values, providerId, externalId, scope: "public", ownerPrincipalId: null })
      .onConflictDoUpdate({
        target: [s.products.providerId, s.products.externalId],
        targetWhere: sql`${s.products.externalId} is not null`,
        set: values,
      })
      .returning({ id: s.products.id });
    const productId = product!.id;
    out.set(externalId, productId);
    await db
      .delete(s.productMatches)
      .where(and(eq(s.productMatches.productId, productId), isNull(s.productMatches.ownerPrincipalId), ne(s.productMatches.ingredientId, m.ingredientId)));
    await db
      .insert(s.productMatches)
      .values({ productId, ingredientId: m.ingredientId, status: "approved", scope: "public", ownerPrincipalId: null })
      .onConflictDoNothing();
  }
  // A product whose provider code is no longer approved (the mapping row changed its code)
  // loses its public match too, so one ingredient never counts an outdated product.
  const stale = await db
    .select({ id: s.products.id, externalId: s.products.externalId })
    .from(s.products)
    .where(and(eq(s.products.providerId, providerId), eq(s.products.scope, "public")));
  for (const p of stale) {
    if (p.externalId && !out.has(p.externalId)) {
      await db.delete(s.productMatches).where(and(eq(s.productMatches.productId, p.id), isNull(s.productMatches.ownerPrincipalId)));
    }
  }
  return out;
}

/** One public sales context per provider place, upserted on the provider's id. */
export async function upsertPlace(db: Database, providerId: string, areaLabel: string, place: ProviderLocation): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`provider-place:${providerId}:${place.externalId}`}))`);
    const [existing] = await tx
      .select({ id: s.salesContexts.id, storeId: s.salesContexts.storeId })
      .from(s.salesContexts)
      .where(and(eq(s.salesContexts.providerId, providerId), eq(s.salesContexts.externalId, place.externalId)));
    let retailerId: string | null = null;
    if (place.brand) {
      const [r] = await tx.select({ id: s.retailers.id }).from(s.retailers).where(eq(s.retailers.name, place.brand)).limit(1);
      retailerId = r?.id ?? (await tx.insert(s.retailers).values({ name: place.brand }).returning({ id: s.retailers.id }))[0]!.id;
    }
    const at = place.position ? { latitude: place.position.lat, longitude: place.position.lon } : {};
    const store = { name: place.name, city: place.city, postalCode: place.postalCode, retailerId, ...at };
    if (existing?.storeId) {
      await tx.update(s.stores).set(store).where(eq(s.stores.id, existing.storeId));
      await tx.update(s.salesContexts).set({ area: areaLabel }).where(eq(s.salesContexts.id, existing.id));
      return existing.id;
    }
    const [st] = await tx.insert(s.stores).values(store).returning({ id: s.stores.id });
    const [ctx] = await tx
      .insert(s.salesContexts)
      .values({
        providerId,
        storeId: st!.id,
        area: areaLabel,
        channel: place.channel ?? "physical",
        // An online shop delivers or lets you pick up: which one is not known here.
        fulfillment: place.channel === "online" ? null : "in_store",
        scope: "public",
        dataMode: "provider",
        externalId: place.externalId,
      })
      .returning({ id: s.salesContexts.id });
    return ctx!.id;
  });
}

/**
 * Takes the stored prices of one product at one place out of use: `priceRole: "withdrawn"` in
 * their provenance is not a full price, so quotes, coverage and price lists skip them. Nothing is
 * deleted, and saved quotes keep their own snapshot. Returns how many prices changed.
 */
export async function withdrawPrices(db: Database, where: { providerId: string; contextId: string; productId: string }, reason: string, at: Date): Promise<number> {
  const mark = JSON.stringify({ priceRole: "withdrawn", withdrawnAt: at.toISOString(), withdrawnReason: reason });
  const rows = await db
    .update(s.priceObservations)
    .set({ provenance: sql`coalesce(${s.priceObservations.provenance}, '{}'::jsonb) || ${mark}::jsonb` })
    .where(
      and(
        eq(s.priceObservations.providerId, where.providerId),
        eq(s.priceObservations.contextId, where.contextId),
        eq(s.priceObservations.productId, where.productId),
        sql`coalesce(${s.priceObservations.provenance}->>'priceRole', 'full') <> 'withdrawn'`,
      ),
    )
    .returning({ id: s.priceObservations.id });
  return rows.length;
}

function areaQuery(area: ProviderRefreshPolicy["areas"][number], limit: number): AreaQuery {
  switch (area.kind) {
    case "city":
      return { kind: "city", city: area.city, countryCode: area.countryCode, limit };
    case "nearby":
      return { kind: "nearby", lat: area.lat, lon: area.lon, radiusKm: area.radiusKm, limit };
    case "online":
      return { kind: "online", limit };
  }
}

export function createRefreshHandlers(deps: RefreshDeps): Record<string, JobHandler> {
  const now = () => deps.now?.() ?? new Date();
  const log = deps.log;

  /** Records the failure and turns it into a job outcome (spec §22.3). */
  async function onFailure(row: ProviderRow, job: JobRow, failure: ProviderFailure): Promise<JobOutcome> {
    const at = now();
    await deps.db.update(s.priceProviders).set({ lastFailureAt: at, lastError: failure.code, updatedAt: at }).where(eq(s.priceProviders.id, row.id));
    const fields = { provider: row.key, jobId: job.id, type: job.type, failure: failure.kind, code: failure.code };
    if (failure.kind === "blocked" || failure.kind === "incompatible") {
      // Never retry around a refusal or an API we no longer understand: degrade and stop.
      await deps.db
        .update(s.priceProviders)
        .set({ status: "degraded", updatedAt: at })
        .where(and(eq(s.priceProviders.id, row.id), eq(s.priceProviders.status, "enabled")));
      log?.warn("provider_degraded", fields);
      return { kind: "fail", error: failure.code };
    }
    log?.warn("provider_failure", fields);
    if (failure.kind === "rate_limited") {
      return { kind: "retry", error: failure.code, delayMs: Math.max(failure.retryAfterSeconds ?? 60, 30) * 1000 };
    }
    return { kind: "retry", error: failure.code };
  }

  const gateFor = async (job: JobRow, key: string) => {
    const row = await loadProvider(deps.db, key);
    if (!row) return { row: null, gate: { open: false, reason: "unknown_provider" } as GateResult };
    const gate = refreshGate(deps.config, row);
    if (!gate.open) log?.info("refresh_skipped", { provider: key, jobId: job.id, type: job.type, reason: gate.reason });
    return { row, gate };
  };

  const area: JobHandler = {
    async run(job) {
      const payload = AreaPayload.safeParse(job.payload);
      if (!payload.success) return { kind: "fail", error: "bad_payload" };
      const { row, gate } = await gateFor(job, payload.data.provider);
      if (!row || !gate.open) return { kind: "done" };
      const area = gate.policy.areas.find((a) => a.key === payload.data.area);
      if (!area) return { kind: "fail", error: "unknown_area" };

      const slot = deps.limiter.take(`provider:${row.key}`, gate.policy.rateLimitPerMinute, now().getTime());
      if (!slot.ok) return { kind: "defer", until: new Date(slot.retryAt) };

      const result = await deps.providerFor(row.key, gate.policy).listContexts(areaQuery(area, gate.policy.maxLocationsPerArea));
      if (result.failure) return onFailure(row, job, result.failure);
      const places = result.data ?? [];

      const { version } = await approvedMappings(deps.db, row.id);
      const day = zonedDate(now());
      const contextIds: string[] = [];
      for (const place of places) contextIds.push(await upsertPlace(deps.db, row.id, area.label, place));
      let queued = 0;
      for (const [i, contextId] of contextIds.entries()) {
        const dedupeKey = `price-refresh-place:${row.key}:${places[i]!.externalId}:${day}:${version}`;
        const inserted = await deps.db.execute(sql`
          insert into ${s.jobs} (type, payload, dedupe_key, max_attempts)
          select ${PRICE_REFRESH_PLACE_JOB}, ${JSON.stringify({ provider: row.key, contextId })}::jsonb, ${dedupeKey}, 3
          where not exists (select 1 from ${s.jobs} where dedupe_key = ${dedupeKey})
          on conflict do nothing
          returning id`);
        queued += inserted.length;
      }
      log?.info("refresh_area", { provider: row.key, area: area.key, jobId: job.id, places: places.length, queued, status: result.status });
      return { kind: "done" };
    },
  };

  const place: JobHandler = {
    async run(job) {
      const payload = PlacePayload.safeParse(job.payload);
      if (!payload.success) return { kind: "fail", error: "bad_payload" };
      const { row, gate } = await gateFor(job, payload.data.provider);
      if (!row || !gate.open) return { kind: "done" };
      const [ctx] = await deps.db
        .select({ id: s.salesContexts.id, externalId: s.salesContexts.externalId })
        .from(s.salesContexts)
        .where(and(eq(s.salesContexts.id, payload.data.contextId), eq(s.salesContexts.providerId, row.id), eq(s.salesContexts.scope, "public")));
      if (!ctx?.externalId) return { kind: "fail", error: "unknown_context" };

      const products = await syncMappings(deps.db, row.id);
      if (products.size === 0) {
        log?.info("refresh_place", { provider: row.key, contextId: ctx.id, jobId: job.id, codes: 0, fetched: 0, inserted: 0 });
        return { kind: "done" };
      }

      const slot = deps.limiter.take(`provider:${row.key}`, gate.policy.rateLimitPerMinute, now().getTime());
      if (!slot.ok) return { kind: "defer", until: new Date(slot.retryAt) };

      const productRows = await deps.db
        .select({ id: s.products.id, usableQuantity: s.products.usableQuantity, usableUnit: s.products.usableUnit, gtin: s.products.gtin })
        .from(s.products)
        .where(inArray(s.products.id, [...products.values()]));
      const byId = new Map(productRows.map((p) => [p.id, p]));
      const approved = new Map<string, ApprovedProduct>();
      for (const [code, id] of products) {
        const p = byId.get(id);
        if (p?.usableQuantity && p.usableUnit) approved.set(code, { usable: { value: p.usableQuantity, unit: p.usableUnit }, gtin: p.gtin });
      }

      const at = now();
      const sinceDate = zonedDate(new Date(at.getTime() - gate.policy.lookbackDays * DAY_MS));
      const result = await deps.providerFor(row.key, gate.policy).observations(ctx.externalId, [...products.keys()], sinceDate, approved);
      if (result.failure) return onFailure(row, job, result.failure);
      const observations = result.data ?? [];

      let inserted = 0;
      for (const o of observations) {
        const productId = products.get(o.productCode);
        const product = productId ? byId.get(productId) : undefined;
        if (!productId || !product) continue;
        const read = {
          priceCents: o.priceCents,
          usableQuantity: product.usableQuantity,
          usableUnit: product.usableUnit,
          // The provider's instant when it has one; otherwise only the day is known, so the
          // price ages from the start of that day in Rome (spec §11.7). fetchedAt never makes
          // an old price look fresh.
          observedAt: o.observedAt ? new Date(o.observedAt) : zonedStartOfDay(o.observedOn),
          observedAtPrecision: o.observedAt ? ("instant" as const) : ("date" as const),
          fetchedAt: at,
          sourceUrl: o.sourceUrl,
          promotion: o.promotion,
          availability: o.availability ?? ("unknown" as const),
          provenance: o.provenance,
        };
        const rows = await deps.db
          .insert(s.priceObservations)
          .values({ ...read, productId, contextId: ctx.id, currency: "EUR", sourceType: "provider", providerId: row.id, externalId: o.externalId })
          // Already stored: left as it is, unless it had been withdrawn and the product is good again.
          .onConflictDoUpdate({
            target: [s.priceObservations.providerId, s.priceObservations.externalId],
            targetWhere: sql`${s.priceObservations.externalId} is not null`,
            set: read,
            setWhere: sql`${s.priceObservations.provenance}->>'priceRole' = 'withdrawn'`,
          })
          .returning({ id: s.priceObservations.id });
        inserted += rows.length;
      }
      let withdrawn = 0;
      for (const w of result.withdrawn ?? []) {
        const productId = products.get(w.productCode);
        if (productId) withdrawn += await withdrawPrices(deps.db, { providerId: row.id, contextId: ctx.id, productId }, w.reason, at);
      }
      await deps.db.update(s.priceProviders).set({ lastSuccessAt: at, updatedAt: at }).where(eq(s.priceProviders.id, row.id));
      // The adapter ran out of its time budget (job lease): run again shortly for the rest.
      // It only says so after reading something new, so this cannot loop without progress.
      if (result.more) {
        log?.info("refresh_place_continues", { provider: row.key, contextId: ctx.id, jobId: job.id, inserted, withdrawn });
        return { kind: "defer", until: new Date(now().getTime() + 60_000) };
      }
      log?.info("refresh_place", {
        provider: row.key,
        contextId: ctx.id,
        jobId: job.id,
        codes: products.size,
        fetched: observations.length,
        inserted,
        withdrawn,
        status: result.status,
        notes: result.limits,
      });
      return { kind: "done" };
    },
  };

  return { [PRICE_REFRESH_AREA_JOB]: area, [PRICE_REFRESH_PLACE_JOB]: place };
}
