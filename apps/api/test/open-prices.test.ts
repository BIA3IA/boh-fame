import { readFileSync } from "node:fs";
import type { ProductWithPrice, Quote, RecipeDetail, SalesContext, ShoppingList } from "@boh/contracts";
import { applyProviderMappings, schema as s } from "@boh/db";
import { parseIngredientsText, zonedDate, zonedStartOfDay } from "@boh/domain";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Resolver, SafeFetcher, SafeFetchError, type Transport } from "../src/import/safe-fetch.ts";
import { createJobRuntime } from "../src/jobs/runtime.ts";
import { scheduleDailyJobs } from "../src/jobs/scheduler.ts";
import type { JobWorker } from "../src/jobs/worker.ts";
import { classifyFailure, mapLocation, mapPrice, OPEN_PRICES_USER_AGENT, type OpenPricesPriceJson } from "../src/providers/open-prices.ts";
import { PRICE_REFRESH_PLACE_JOB, refreshGate } from "../src/providers/refresh.ts";
import { getPriceProvider } from "../src/providers/registry.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Open Prices adapter (spec §11.5, §20.8, §22) with recorded synthetic fixtures:
 * no request ever leaves the process. Fixture dates are shifted so that
 * "2026-12-17" is always the test's today.
 */

const DAY = 24 * 60 * 60 * 1000;
const FIXTURE_TODAY = "2026-12-17";

function shiftDates(text: string, today: Date): string {
  const base = Date.parse(`${FIXTURE_TODAY}T12:00:00Z`);
  return text.replace(/"date": "(\d{4}-\d{2}-\d{2})"/g, (_m, d: string) => {
    const offset = Math.round((Date.parse(`${d}T12:00:00Z`) - base) / DAY);
    return `"date": "${zonedDate(new Date(today.getTime() + offset * DAY))}"`;
  });
}
const fixture = (name: string, today: Date) => JSON.parse(shiftDates(readFileSync(new URL(`./fixtures/open-prices/${name}`, import.meta.url), "utf8"), today));

const LATTE = "2000000000011";
const PASSATA = "2000000000028";
const ZUCCHERO = "2000000000035";
const FARINA = "2000000000042";

// ---------------------------------------------------------------------------
// Pure mapping
// ---------------------------------------------------------------------------

describe("Open Prices mapping (unit)", () => {
  const now = new Date();
  const prices = fixture("prices-91001.json", now).items as OpenPricesPriceJson[];
  const byId = (id: number) => prices.find((p) => p.id === id)!;
  const ctx = { locationExternalId: "91001", mappedCodes: new Set([LATTE, PASSATA, ZUCCHERO]), sinceDate: zonedDate(new Date(now.getTime() - 30 * DAY)), now };

  it("maps a plain price with provenance and without contributor data", () => {
    const m = mapPrice(byId(990001), ctx);
    expect(m).toMatchObject({ externalId: "990001", productCode: LATTE, priceCents: 149, promotion: null, observedOn: zonedDate(new Date(now.getTime() - DAY)) });
    if ("skip" in m) throw new Error("skipped");
    expect(m.sourceUrl).toBe("https://prices.openfoodfacts.org/prices/990001");
    expect(m.provenance).toMatchObject({ adapter: "open-prices", priceId: 990001, locationId: "91001", originalCurrency: "EUR", proofType: "PRICE_TAG", licence: "ODbL" });
    const serialized = JSON.stringify(m);
    expect(serialized).not.toContain("utente-finto");
    expect(serialized).not.toContain("commento");
    expect(serialized).not.toContain("finto.webp");
  });

  it("keeps the regular price and records a discount as an unmodelled promotion", () => {
    const m = mapPrice(byId(990002), ctx);
    if ("skip" in m) throw new Error("skipped");
    expect(m.priceCents).toBe(129);
    expect(m.promotion).toMatchObject({ kind: "price_cut", priceCents: 99, requiresLoyaltyCard: false, validUntil: null, modeled: false });
  });

  it("skips anything ambiguous instead of guessing", () => {
    expect(mapPrice(byId(990003), ctx)).toEqual({ skip: "regular_price_unknown" });
    expect(mapPrice(byId(990004), ctx)).toEqual({ skip: "currency" });
    expect(mapPrice(byId(990005), ctx)).toEqual({ skip: "duplicate" });
    expect(mapPrice(byId(990006), ctx)).toEqual({ skip: "unmapped_code" });
    expect(mapPrice(byId(990007), ctx)).toEqual({ skip: "sub_cent" });
    const base = byId(990001);
    expect(mapPrice({ ...base, price_per: "KILOGRAM" }, ctx)).toEqual({ skip: "price_per_weight" });
    expect(mapPrice({ ...base, date: zonedDate(new Date(now.getTime() + 2 * DAY)) }, ctx)).toEqual({ skip: "future_date" });
    expect(mapPrice({ ...base, date: zonedDate(new Date(now.getTime() - 40 * DAY)) }, ctx)).toEqual({ skip: "too_old" });
    expect(mapPrice({ ...base, date: null }, ctx)).toEqual({ skip: "no_date" });
    expect(mapPrice({ ...base, type: "CATEGORY", product_code: null }, ctx)).toEqual({ skip: "not_product" });
    expect(mapPrice({ ...base, location_id: 1 }, ctx)).toEqual({ skip: "other_place" });
  });

  it("skips junk amounts instead of failing the whole page or storing a free product", () => {
    const base = byId(990001);
    expect(mapPrice({ ...base, price: 1.2999999 }, ctx)).toEqual({ skip: "sub_cent" });
    expect(mapPrice({ ...base, price: 1e-7 }, ctx)).toEqual({ skip: "sub_cent" });
    expect(mapPrice({ ...base, price: 1e21 }, ctx)).toEqual({ skip: "sub_cent" });
    expect(mapPrice({ ...base, price: 0 }, ctx)).toEqual({ skip: "no_price" });
    const discounted = byId(990002);
    expect(mapPrice({ ...discounted, price_without_discount: 1.2999999 }, ctx)).toEqual({ skip: "regular_price_unknown" });
    expect(mapPrice({ ...base, price_is_discounted: true, price_without_discount: 2, discount_type: "EXPIRES_SOON" }, ctx)).toEqual({ skip: "not_representative" });
    const loyalty = mapPrice({ ...base, price_is_discounted: true, price_without_discount: 1.79, discount_type: "LOYALTY_PROGRAM" }, ctx);
    expect(loyalty).toMatchObject({ priceCents: 179, promotion: { kind: "loyalty_price", priceCents: 149, requiresLoyaltyCard: true, modeled: false } });
  });

  it("maps physical places only", () => {
    const items = fixture("locations-city.json", now).items;
    expect(mapLocation(items[0])).toEqual({
      externalId: "91001",
      name: "Supermercato Prova Centro",
      brand: "Catena Prova",
      city: "Città Prova",
      postalCode: "20100",
      countryCode: "IT",
      position: { lat: 45, lon: 9 },
      priceCount: 12,
    });
    expect(mapLocation({ ...items[0], osm_lat: undefined })?.position ?? null).toBeNull();
    expect(mapLocation(items[2])).toBeNull();
  });

  it("classifies failures for the job runner (spec §22.3)", () => {
    expect(classifyFailure({ status: 429, retryAfterSeconds: 120 })).toEqual({ kind: "rate_limited", retryAfterSeconds: 120, code: "http_429" });
    expect(classifyFailure({ status: 403, retryAfterSeconds: null }).kind).toBe("blocked");
    expect(classifyFailure({ status: 503, retryAfterSeconds: null }).kind).toBe("temporary");
    expect(classifyFailure({ status: 404, retryAfterSeconds: null }).kind).toBe("incompatible");
    expect(classifyFailure(new SafeFetchError("timeout")).kind).toBe("temporary");
    expect(classifyFailure(new SafeFetchError("content_type", "text/html")).kind).toBe("incompatible");
  });

  it("needs all three switches (docs/decisions.md M6)", () => {
    const policy = { freshnessMaxAgeHours: 24, refresh: { enabled: true, rateLimitPerMinute: 10, timeoutMs: 1000, maxResponseBytes: 1000, lookbackDays: 30, maxLocationsPerArea: 5, areas: [] } };
    const row = { status: "enabled" as const, isDemo: false, policy };
    expect(refreshGate({ PROVIDER_REFRESH_ENABLED: true }, row).open).toBe(true);
    expect(refreshGate({ PROVIDER_REFRESH_ENABLED: false }, row)).toEqual({ open: false, reason: "global_off" });
    expect(refreshGate({ PROVIDER_REFRESH_ENABLED: true }, { ...row, policy: { ...policy, refresh: { ...policy.refresh, enabled: false } } })).toEqual({ open: false, reason: "registry_off" });
    expect(refreshGate({ PROVIDER_REFRESH_ENABLED: true }, { ...row, status: "disabled" })).toEqual({ open: false, reason: "status_disabled" });
    expect(refreshGate({ PROVIDER_REFRESH_ENABLED: true }, { ...row, status: "evaluating" })).toEqual({ open: false, reason: "status_evaluating" });
  });
});

// ---------------------------------------------------------------------------
// Refresh through the worker, against a real database
// ---------------------------------------------------------------------------

type Route = { status: number; body?: unknown; headers?: Record<string, string> };
const requests: { url: URL; headers: Record<string, string> }[] = [];
let route: (url: URL) => Route = () => ({ status: 404 });
const resolver: Resolver = async () => [{ address: "93.184.215.14", family: 4 }];
const transport: Transport = async ({ url, headers }) => {
  requests.push({ url, headers });
  const r = route(url);
  const body = Buffer.from(r.body === undefined ? "" : JSON.stringify(r.body));
  return {
    status: r.status,
    headers: { "content-type": "application/json", ...r.headers },
    body: (async function* () {
      yield body;
    })(),
    dispose: () => {},
  };
};

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let worker: JobWorker;
let clock = new Date();
const now = () => clock;
let providerId: string;

const TEST_POLICY = {
  freshnessMaxAgeHours: 24,
  refresh: {
    enabled: true,
    rateLimitPerMinute: 30,
    timeoutMs: 2_000,
    maxResponseBytes: 512 * 1024,
    lookbackDays: 30,
    maxLocationsPerArea: 10,
    areas: [{ key: "prova", label: "Città Prova", kind: "city", city: "Città Prova", countryCode: "IT" }],
  },
};

function defaultRoutes(url: URL): Route {
  if (url.pathname === "/api/v1/locations") return { status: 200, body: fixture("locations-city.json", clock) };
  if (url.pathname === "/api/v1/prices" && url.searchParams.get("location_id") === "91001") return { status: 200, body: fixture("prices-91001.json", clock) };
  if (url.pathname === "/api/v1/prices") return { status: 200, body: { items: [], page: 1, pages: 1, size: 100, total: 0 } };
  return { status: 404 };
}

/** Runs refresh jobs until none is pending (the daily retention job has its own hour). */
async function settle(rounds = 10) {
  for (let i = 0; i < rounds; i++) {
    await worker.drain();
    const [{ n } = { n: 0 }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(s.jobs).where(sql`${s.jobs.status} in ('queued', 'running') and ${s.jobs.type} like 'price_refresh.%'`);
    if (n === 0) return;
    clock = new Date(clock.getTime() + 16 * 60_000);
  }
  throw new Error("jobs did not settle");
}

const observationCount = async () =>
  (await ctx.db.select({ n: sql<number>`count(*)::int` }).from(s.priceObservations).where(eq(s.priceObservations.providerId, providerId)))[0]!.n;

async function setProvider(status: "enabled" | "disabled" | "evaluating" | "degraded") {
  await ctx.db.update(s.priceProviders).set({ status, policy: TEST_POLICY }).where(eq(s.priceProviders.id, providerId));
}

beforeAll(async () => {
  ctx = await createTestContext({ catalog: false, demoMode: false, env: { PROVIDER_REFRESH_ENABLED: "true" } });
  // The worker clock runs past the database's now() (jobs inserted with the default run_at
  // are due) and past the daily refresh hour (05:00–06:00 in Rome): tomorrow at 13:00.
  clock = new Date(zonedStartOfDay(zonedDate(new Date(Date.now() + DAY))).getTime() + 13 * 60 * 60 * 1000);
  const [p] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "open-prices"));
  providerId = p!.id;
  // On in the registry: here only Open Prices is under test.
  await ctx.db.update(s.priceProviders).set({ status: "disabled" }).where(eq(s.priceProviders.key, "esselunga"));
  await applyProviderMappings(ctx.db, {
    provider: "open-prices",
    about: "test",
    reviewedAt: "2026-12-23",
    mappings: [
      { gtin: LATTE, ingredient: "latte-intero", status: "approved", name: "Latte intero prova", brand: null, packageLabel: "1 l", usable: { value: "1000", unit: "ml" }, variableWeight: false, note: "test" },
      { gtin: PASSATA, ingredient: "passata-pomodoro", status: "approved", name: "Passata prova", brand: null, packageLabel: "700 g", usable: { value: "700", unit: "g" }, variableWeight: false, note: "test" },
      { gtin: ZUCCHERO, ingredient: "zucchero", status: "approved", name: "Zucchero prova", brand: null, packageLabel: "1 kg", usable: { value: "1000", unit: "g" }, variableWeight: false, note: "test" },
      { gtin: FARINA, ingredient: "farina-00", status: "candidate", name: "Farina prova", brand: null, packageLabel: "1 kg", usable: { value: "1000", unit: "g" }, variableWeight: false, note: "test" },
    ],
  });
  worker = createJobRuntime({
    db: ctx.db,
    config: ctx.config,
    now,
    providerFor: (key, policy) =>
      getPriceProvider(key, ctx.config, {
        fetcher: new SafeFetcher({ userAgent: OPEN_PRICES_USER_AGENT, resolver, transport }),
        limits: { timeoutMs: policy.timeoutMs, maxResponseBytes: policy.maxResponseBytes },
        now,
      }),
  });
});
afterAll(async () => {
  await ctx.dispose();
});
beforeEach(() => {
  requests.length = 0;
  route = defaultRoutes;
});

describe("Open Prices refresh (integration)", () => {
  it("does nothing while the gate is closed: the seeded registry keeps it off", async () => {
    const [row] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId));
    expect(row!.status).toBe("evaluating");
    expect(refreshGate(ctx.config, row!)).toEqual({ open: false, reason: "registry_off" });
    const scheduled = await scheduleDailyJobs(ctx.db, ctx.config, clock);
    expect(scheduled.some((k) => k.startsWith("price-refresh"))).toBe(false);
    await settle();
    expect(requests).toHaveLength(0);
  });

  it("creates public contexts and observed (never demo) prices with provenance, once", async () => {
    await setProvider("enabled");
    const scheduled = await scheduleDailyJobs(ctx.db, ctx.config, clock);
    expect(scheduled).toContain(`price-refresh-area:open-prices:prova:${zonedDate(clock)}`);
    await settle();

    // Polite, honest requests: our User-Agent, JSON only, reviewed codes only.
    expect(requests.length).toBe(3); // locations + 2 places
    for (const r of requests) {
      expect(r.url.hostname).toBe("prices.openfoodfacts.org");
      expect(r.headers["user-agent"]).toBe(OPEN_PRICES_USER_AGENT);
      expect(r.headers["user-agent"]).not.toMatch(/@|mailto|\.it\b/);
      expect(r.headers.accept).toBe("application/json");
    }
    const priceQuery = requests.find((r) => r.url.searchParams.get("location_id") === "91001")!.url.searchParams;
    expect(priceQuery.get("product_code__in")).toBe([LATTE, PASSATA, ZUCCHERO].join(","));
    expect(priceQuery.get("date__gte")).toBe(zonedDate(new Date(clock.getTime() - 30 * DAY)));

    const contexts = await ctx.db.select().from(s.salesContexts).where(eq(s.salesContexts.providerId, providerId));
    expect(contexts.map((c) => c.externalId).sort()).toEqual(["91001", "91002"]);
    expect(contexts.every((c) => c.scope === "public" && c.dataMode === "provider" && c.area === "Città Prova")).toBe(true);

    const obs = await ctx.db.select().from(s.priceObservations).where(eq(s.priceObservations.providerId, providerId));
    expect(obs.map((o) => [o.externalId, o.priceCents]).sort()).toEqual([
      ["990001", 149],
      ["990002", 129],
    ]);
    for (const o of obs) {
      expect(o.sourceType).toBe("provider");
      expect(o.observedAtPrecision).toBe("date");
      expect(o.ownerPrincipalId).toBeNull();
      expect(o.availability).toBe("unknown");
      expect(o.fetchedAt.getTime()).toBeGreaterThan(o.observedAt.getTime());
      expect(JSON.stringify(o.provenance)).not.toContain("utente-finto");
    }

    // Same day again: the scheduler finds today's jobs and queues nothing.
    expect(await scheduleDailyJobs(ctx.db, ctx.config, clock)).toEqual([]);
  });

  it("never stores a provider price twice (crash / rerun, AC-50)", async () => {
    const before = await observationCount();
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(and(eq(s.salesContexts.providerId, providerId), eq(s.salesContexts.externalId, "91001")));
    await ctx.db.insert(s.jobs).values({ type: PRICE_REFRESH_PLACE_JOB, payload: { provider: "open-prices", contextId: place!.id }, dedupeKey: "test-rerun" });
    await settle();
    expect(requests.length).toBe(1);
    expect(await observationCount()).toBe(before);
  });

  it("shows source, licence and date wherever these prices appear", async () => {
    const c = new Client(ctx.app);
    const list = (await c.req("GET", "/sales-contexts?q=Prova")).json.items as SalesContext[];
    const store = list.find((x) => x.storeName === "Supermercato Prova Centro")!;
    expect(store).toMatchObject({ retailerName: "Catena Prova", scope: "public", dataMode: "provider", coverage: { pricedProducts: 2 } });

    const products = (await c.req("GET", `/products?contextId=${store.id}`)).json.items as ProductWithPrice[];
    expect(products.map((p) => p.name).sort()).toEqual(["Latte intero prova", "Passata prova"]);
    for (const p of products) {
      expect(p.observation).toMatchObject({ sourceType: "provider", attribution: { providerKey: "open-prices", label: "Open Prices (Open Food Facts)", licence: "ODbL" } });
      expect(p.observation!.sourceUrl).toMatch(/^https:\/\/prices\.openfoodfacts\.org\/prices\/\d+$/);
    }

    await ctx.account(c);
    const recipe = (
      await c.req("POST", "/recipes", {
        title: "Latte caldo",
        description: null,
        yield: { raw: "1 persona", kind: "servings", value: "1" },
        times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
        difficulty: "easy",
        categories: [],
        occasions: [],
        attributes: [],
        ingredients: parseIngredientsText("200 ml di latte intero"),
        steps: [],
      })
    ).json as RecipeDetail;
    const quote = (await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: store.id })).json as Quote;
    expect(quote.dataMode).toBe("provider");
    const line = quote.purchaseLines.find((l) => l.productName === "Latte intero prova")!;
    expect(line).toMatchObject({ sourceType: "provider", appliedPriceCents: 149, attribution: { providerKey: "open-prices", licence: "ODbL" } });
    // Known by date only: aged from the start of that day in Rome (spec §11.7), never from fetchedAt.
    expect(line.observedAtPrecision).toBe("date");
    expect(line.observedAt).toBe(zonedStartOfDay(zonedDate(new Date(clock.getTime() - DAY))).toISOString());
  });

  it("keeps the ODbL credit on shopping-list rows priced by the provider, and on the list's quote", async () => {
    const c = new Client(ctx.app);
    await ctx.account(c);
    const store = ((await c.req("GET", "/sales-contexts?q=Prova")).json.items as SalesContext[]).find((x) => x.storeName === "Supermercato Prova Centro")!;
    const recipe = (
      await c.req("POST", "/recipes", {
        title: "Latte freddo",
        description: null,
        yield: { raw: "1 persona", kind: "servings", value: "1" },
        times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
        difficulty: "easy",
        categories: [],
        occasions: [],
        attributes: [],
        ingredients: parseIngredientsText("200 ml di latte intero"),
        steps: [],
      })
    ).json as RecipeDetail;
    const created = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: store.id });
    expect(created.status).toBe(201);
    const list = created.json as ShoppingList;
    const row = list.items.find((i) => i.content?.product?.name === "Latte intero prova")!;
    expect(row.content!.product).toMatchObject({ sourceType: "provider", attribution: { providerKey: "open-prices", licence: "ODbL" } });
    const quote = (await c.req("GET", `/quotes/${list.context.quoteId}`)).json as Quote;
    expect(quote.purchaseLines.find((l) => l.productName === "Latte intero prova")).toMatchObject({ attribution: { providerKey: "open-prices" } });

    // A recalculation keeps it too.
    const preview = await c.req("POST", `/shopping-lists/${list.id}/recalculate`, {
      recipes: [{ recipeVersionId: recipe.shownVersion.id, targetYield: { kind: "servings", value: "2" } }],
      pantryId: null,
      salesContextId: store.id,
      loyaltyEligibility: false,
      sufficiencyConfirmations: [],
    });
    expect(preview.status).toBe(201);
    const applied = await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.json.recalculationId, expectedVersion: list.version });
    expect(applied.status).toBe(200);
    const again = (applied.json as ShoppingList).items.find((i) => i.content?.product?.name === "Latte intero prova")!;
    expect(again.content!.product?.attribution).toMatchObject({ providerKey: "open-prices", licence: "ODbL" });
  });

  it("applies a review change: a code no longer approved stops counting", async () => {
    await applyProviderMappings(ctx.db, {
      provider: "open-prices",
      about: "test",
      reviewedAt: "2026-12-23",
      mappings: [
        { gtin: LATTE, ingredient: "latte-intero", status: "approved", name: "Latte intero prova", brand: null, packageLabel: "1 l", usable: { value: "1000", unit: "ml" }, variableWeight: false, note: "test" },
        { gtin: PASSATA, ingredient: "passata-pomodoro", status: "candidate", name: "Passata prova", brand: null, packageLabel: "700 g", usable: { value: "700", unit: "g" }, variableWeight: false, note: "riaperta" },
      ],
    });
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.externalId, "91001"));
    await ctx.db.insert(s.jobs).values({ type: PRICE_REFRESH_PLACE_JOB, payload: { provider: "open-prices", contextId: place!.id }, dedupeKey: "test-review" });
    await settle();
    expect(requests[0]!.url.searchParams.get("product_code__in")).toBe(LATTE);
    const [passata] = await ctx.db.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.providerId, providerId), eq(s.products.externalId, PASSATA)));
    const matches = await ctx.db.select().from(s.productMatches).where(eq(s.productMatches.productId, passata!.id));
    expect(matches).toHaveLength(0);
  });

  it("stops at once with the kill switch, even for jobs already queued", async () => {
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.externalId, "91001"));
    await ctx.db.insert(s.jobs).values({ type: PRICE_REFRESH_PLACE_JOB, payload: { provider: "open-prices", contextId: place!.id }, dedupeKey: "test-kill" });
    await setProvider("disabled");
    await settle();
    expect(requests).toHaveLength(0);
    clock = new Date(clock.getTime() + DAY);
    const scheduled = await scheduleDailyJobs(ctx.db, ctx.config, clock);
    expect(scheduled.some((k) => k.startsWith("price-refresh"))).toBe(false);
    await setProvider("enabled");
  });

  it("waits for Retry-After on 429 and retries with backoff", async () => {
    let calls = 0;
    route = (url) => {
      if (url.pathname === "/api/v1/prices") {
        calls++;
        return calls === 1 ? { status: 429, headers: { "retry-after": "120" } } : defaultRoutes(url);
      }
      return defaultRoutes(url);
    };
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.externalId, "91001"));
    const [job] = await ctx.db.insert(s.jobs).values({ type: PRICE_REFRESH_PLACE_JOB, payload: { provider: "open-prices", contextId: place!.id }, dedupeKey: "test-429" }).returning();
    await worker.drain();
    const [after] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, job!.id));
    expect(after).toMatchObject({ status: "queued", attempts: 1, lastError: "http_429" });
    expect(after!.runAt.getTime() - clock.getTime()).toBeGreaterThanOrEqual(119_000);
    const [p] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId));
    expect(p).toMatchObject({ status: "enabled", lastError: "http_429" });
    await settle();
    expect(calls).toBe(2);
    expect((await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, job!.id)))[0]!.status).toBe("succeeded");
  });

  it("degrades the provider on 403 and never retries around a refusal", async () => {
    route = (url) => (url.pathname === "/api/v1/prices" ? { status: 403 } : defaultRoutes(url));
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.externalId, "91001"));
    const [job] = await ctx.db.insert(s.jobs).values({ type: PRICE_REFRESH_PLACE_JOB, payload: { provider: "open-prices", contextId: place!.id }, dedupeKey: "test-403" }).returning();
    await settle();
    expect(requests).toHaveLength(1);
    expect((await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, job!.id)))[0]).toMatchObject({ status: "failed", attempts: 1, lastError: "http_403" });
    const [p] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId));
    expect(p).toMatchObject({ status: "degraded", lastError: "http_403" });
    // Degraded: nothing more is scheduled until an operator re-enables it.
    clock = new Date(clock.getTime() + DAY);
    expect((await scheduleDailyJobs(ctx.db, ctx.config, clock)).some((k) => k.startsWith("price-refresh"))).toBe(false);
  });

  it("keeps the catalog and earlier prices usable when the provider is off (AC-52)", async () => {
    const c = new Client(ctx.app);
    const list = (await c.req("GET", "/sales-contexts?q=Prova")).json.items as SalesContext[];
    expect(list.length).toBeGreaterThan(0);
    expect((await c.req("GET", "/recipes")).status).toBe(200);
    const registry = (await c.req("GET", "/sources")).json;
    expect(registry.priceProviders.find((p: { key: string }) => p.key === "open-prices")).toMatchObject({ status: "degraded" });
  });
});
