import { readFileSync } from "node:fs";
import type { Quantity, Quote, RecipeDetail, SalesContext } from "@boh/contracts";
import { applyProviderMappings, schema as s } from "@boh/db";
import { parseIngredientsText, zonedDate, zonedStartOfDay } from "@boh/domain";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { type Resolver, SafeFetcher, type Transport } from "../src/import/safe-fetch.ts";
import { createJobRuntime, requestIntervalMs } from "../src/jobs/runtime.ts";
import { scheduleDailyJobs } from "../src/jobs/scheduler.ts";
import type { JobWorker } from "../src/jobs/worker.ts";
import {
  ESSELUNGA_USER_AGENT,
  barcodeChanged,
  checkPackage,
  EsselungaCache,
  EsselungaProvider,
  type EsselungaProductJson,
  mapProduct,
  mapPromotion,
  productPageUrl,
  toCents,
} from "../src/providers/esselunga.ts";
import { refreshGate, syncMappings } from "../src/providers/refresh.ts";
import { getPriceProvider } from "../src/providers/registry.ts";
import type { ApprovedProduct } from "../src/providers/types.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Esselunga Spesa Online adapter (docs/sources.md#esselunga) with synthetic
 * fixtures shaped like the real answers: no request ever leaves the process.
 */

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/esselunga/${name}`, import.meta.url), "utf8"));
const product = (code: string) => fixture(`detail-${code}.json`).displayableProduct as EsselungaProductJson;
const NOW = new Date("2026-12-18T10:30:00Z");
const PLACE = "spesaonline-PRVA";
/** Two made-up barcodes with the form of real ones (GS1's 952 prefix is kept for examples). */
const EAN_A = "9520000000011";
const EAN_B = "9520000000028";
const reviewed = (value: string, unit: Quantity["unit"], gtin: string | null = null): ApprovedProduct => ({ usable: { value, unit }, gtin });
/** The approved package of each synthetic product, as the reviewed mappings would give it. */
const PACKAGES = new Map<string, ApprovedProduct>([
  ["900001", reviewed("1000", "g")],
  ["900002", reviewed("1000", "g")],
  ["900003", reviewed("12", "piece")],
  ["900005", reviewed("1000", "g")],
  ["900006", reviewed("1000", "ml")],
  ["900007", reviewed("700", "g")],
]);

// ---------------------------------------------------------------------------
// Pure mapping
// ---------------------------------------------------------------------------

describe("Esselunga mapping (unit)", () => {
  const ctx = (code: string) => ({ requestedCode: code, locationExternalId: PLACE, now: NOW, approved: PACKAGES.get(code) });

  it("maps a plain price read now, with the shop's package in provenance", () => {
    const m = mapProduct(product("900001"), ctx("900001"));
    if ("skip" in m) throw new Error("skipped");
    expect(m).toMatchObject({
      productCode: "900001",
      priceCents: 499,
      observedOn: "2026-12-18",
      observedAt: NOW.toISOString(),
      availability: "available",
      // Fragola points are not a price: no promotion.
      promotion: null,
      externalId: `${PLACE}:900001:2026-12-18:499:-`,
      sourceUrl: "https://spesaonline.esselunga.it/commerce/nav/supermercato/store/prodotto/900001/riso-prova-carnaroli-1-kg",
    });
    expect(m.provenance).toMatchObject({ adapter: "esselunga", store: PLACE, barcode: "2000000900011", packageUnit: "kg", packageValue: "1", unitPriceLabel: "4,99 € / kg" });
  });

  it("keeps the regular price and models a plain cut with its dates (spec §12.6)", () => {
    const m = mapProduct(product("900002"), ctx("900002"));
    if ("skip" in m) throw new Error("skipped");
    expect(m.priceCents).toBe(518);
    expect(m.promotion).toEqual({
      kind: "price_cut",
      priceCents: 199,
      requiresLoyaltyCard: false,
      validFrom: zonedStartOfDay("2026-12-13").toISOString(),
      validUntil: new Date(zonedStartOfDay("2027-01-08").getTime() - 1).toISOString(),
      description: "Sconto dal 13/12/2026 al 07/01/2027 su Esselunga Spesa Online.",
      modeled: true,
    });
  });

  it("marks the Fìdaty discount as a loyalty price", () => {
    const p = mapPromotion(product("900003"), 399);
    expect(p).toMatchObject({ kind: "loyalty_price", priceCents: 319, requiresLoyaltyCard: true, modeled: true });
    expect(p!.description).toContain("carta Fìdaty");
  });

  it("never models a discount limited to a few pieces, or one without dates", () => {
    expect(mapPromotion(product("900004"), 725)).toMatchObject({ kind: "price_cut", priceCents: 655, modeled: false });
    const noDates = { ...product("900002"), values: [] };
    expect(mapPromotion(noDates, 518)).toMatchObject({ validFrom: null, validUntil: null, modeled: false });
    const noCode = { ...product("900002"), promotionsDetail: [] };
    expect(mapPromotion(noCode, 518)).toMatchObject({ kind: "other", modeled: false });
    // A code we have not seen (an app coupon, say) is shown, never applied.
    const unknownCode = {
      ...product("900002"),
      promotionsDetail: [{ description: "99 - Coupon App", promoType: "DISCOUNT" }],
      values: [{ messageType: "PROMO", actionType: 99, text: "Coupon (dal 13/12/2026 al 07/01/2027)" }],
    };
    expect(mapPromotion(unknownCode, 518)).toMatchObject({ kind: "other", priceCents: 199, modeled: false });
    // A "discount" that is not cheaper is no discount.
    expect(mapPromotion({ ...product("900002"), discountedPrice: 6 }, 518)).toBeNull();
  });

  it("skips what it cannot price for certain instead of guessing", () => {
    expect(mapProduct(product("900005"), ctx("900005"))).toEqual({ skip: "variable_weight" });
    expect(mapProduct(product("900007"), ctx("900007"))).toEqual({ skip: "no_price" });
    expect(mapProduct({ ...product("900001"), price: 0 }, ctx("900001"))).toEqual({ skip: "no_price" });
    expect(mapProduct({ ...product("900001"), price: 1.2345 }, ctx("900001"))).toEqual({ skip: "sub_cent" });
    expect(mapProduct(product("900001"), ctx("900002"))).toEqual({ skip: "other_product" });
  });

  it("confirms the package only when the site still shows the approved one", () => {
    const kilo: Quantity = { value: "1000", unit: "g" };
    expect(checkPackage({ unitText: "kg", unitValue: "1" }, kilo)).toBe("same");
    expect(checkPackage({ unitText: " KG ", unitValue: "1,0" }, kilo)).toBe("same");
    expect(checkPackage({ unitText: "cl", unitValue: "50" }, { value: "500", unit: "ml" })).toBe("same");
    expect(checkPackage({ unitText: "g", unitValue: "900" }, kilo)).toBe("changed");
    // Same number, other kind of measure: millilitres are not grams.
    expect(checkPackage({ unitText: "ml", unitValue: "1000" }, kilo)).toBe("changed");
    expect(checkPackage({ unitText: "pz", unitValue: "6" }, { value: "4", unit: "piece" })).toBe("changed");
    // Nothing to compare is not a confirmation.
    expect(checkPackage({ unitText: "ms", unitValue: "20" }, kilo)).toBe("unknown");
    expect(checkPackage({ unitText: null, unitValue: "1" }, kilo)).toBe("unknown");
    expect(checkPackage({ unitText: "g", unitValue: "3 x 380" }, kilo)).toBe("unknown");
    expect(checkPackage({ unitText: "kg", unitValue: "1" }, undefined)).toBe("unknown");

    expect(mapProduct({ ...product("900001"), unitText: "g", unitValue: "900" }, ctx("900001"))).toEqual({ skip: "package_changed" });
    expect(mapProduct({ ...product("900001"), unitValue: null }, ctx("900001"))).toEqual({ skip: "package_unknown" });
  });

  it("tells another product under the same code by its barcode, when both are real ones", () => {
    expect(barcodeChanged(EAN_A, EAN_A)).toBe(false);
    expect(barcodeChanged(EAN_B, EAN_A)).toBe(true);
    // Leading zeros are the same number.
    expect(barcodeChanged(`0${EAN_A}`, EAN_A)).toBe(false);
    // The shop's own numbers (11 digits, or a 2… code) and a missing one prove nothing.
    expect(barcodeChanged("12345678901", EAN_A)).toBe(false);
    expect(barcodeChanged("2000000900011", EAN_A)).toBe(false);
    expect(barcodeChanged(null, EAN_A)).toBe(false);
    expect(barcodeChanged(EAN_B, null)).toBe(false);

    const approved = reviewed("1000", "g", EAN_A);
    // Same package, other product: no price.
    expect(mapProduct({ ...product("900001"), barcode: EAN_B }, { ...ctx("900001"), approved })).toEqual({ skip: "barcode_changed" });
    expect(mapProduct({ ...product("900001"), barcode: EAN_A }, { ...ctx("900001"), approved })).toMatchObject({ priceCents: 499 });
    expect(mapProduct(product("900001"), { ...ctx("900001"), approved })).toMatchObject({ priceCents: 499 });
  });

  it("states stock only as the shop does", () => {
    const out = mapProduct(product("900006"), ctx("900006"));
    if ("skip" in out) throw new Error("skipped");
    expect(out.availability).toBe("unavailable");
    const unknown = mapProduct({ ...product("900001"), outOfStock: null }, ctx("900001"));
    if ("skip" in unknown) throw new Error("skipped");
    expect(unknown.availability).toBe("unknown");
  });

  it("converts amounts to cents exactly", () => {
    expect(toCents(4.99)).toBe(499);
    expect(toCents(1.1)).toBe(110);
    expect(toCents(0.07)).toBe(7);
    expect(toCents(1.005)).toBeNull();
    expect(toCents(-1)).toBeNull();
    expect(toCents(Number.NaN)).toBeNull();
  });

  it("builds product links only from a clean slug", () => {
    expect(productPageUrl("900001", "riso-prova")).toBe("https://spesaonline.esselunga.it/commerce/nav/supermercato/store/prodotto/900001/riso-prova");
    expect(productPageUrl("900001", "../../x?y")).toBe("https://spesaonline.esselunga.it/commerce/nav/supermercato/store/prodotto/900001");
  });
});

// ---------------------------------------------------------------------------
// Adapter against a fake transport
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
    headers: { "content-type": "application/json;charset=UTF-8", ...r.headers },
    body: (async function* () {
      yield body;
    })(),
    dispose: () => {},
  };
};

function defaultRoutes(url: URL): Route {
  if (url.pathname === "/commerce/resources/route/v1/supermercato") return { status: 200, body: fixture("route.json") };
  const m = /^\/commerce\/resources\/displayable\/detail\/code\/(\d+)$/.exec(url.pathname);
  if (m) {
    try {
      return { status: 200, body: fixture(`detail-${m[1]}.json`) };
    } catch {
      return { status: 404 };
    }
  }
  return { status: 404 };
}

const pauses: number[] = [];
function adapter(cache = new EsselungaCache(), limits: Partial<{ callBudgetMs: number }> = {}) {
  return new EsselungaProvider({
    fetcher: new SafeFetcher({ userAgent: ESSELUNGA_USER_AGENT, resolver, transport }),
    limits: { timeoutMs: 2_000, maxResponseBytes: 2 * 1024 * 1024, minIntervalMs: 2_000, ...limits },
    now: () => NOW,
    cache,
    sleep: async (ms) => {
      pauses.push(ms);
    },
  });
}

describe("Esselunga adapter (fake network)", () => {
  beforeEach(() => {
    requests.length = 0;
    pauses.length = 0;
    route = defaultRoutes;
  });

  it("names the online shop's default area as one online context", async () => {
    const res = await adapter().listContexts({ kind: "online", limit: 1 });
    expect(res.status).toBe("ok");
    expect(res.data).toEqual([
      { externalId: PLACE, channel: "online", name: "Esselunga online, prezzi indicativi", brand: "Esselunga", city: null, postalCode: null, countryCode: "IT", priceCount: 0 },
    ]);
    expect(res.limits.join(" ")).toContain("non dice di quale negozio");
    expect(res.limits.join(" ")).toContain("non mostra questi prezzi");
    expect((await adapter().listContexts({ kind: "city", city: "Milano", limit: 5 })).status).toBe("unsupported");
    expect(requests).toHaveLength(1);
  });

  it("asks politely: our User-Agent, JSON, the shop's page header, no cookies, one product at a time", async () => {
    const res = await adapter().observations(PLACE, ["900003", "900001", "900002"], "2026-12-17", PACKAGES);
    expect(res.status).toBe("ok");
    expect(res.data!.map((o) => o.productCode)).toEqual(["900001", "900002", "900003"]);
    expect(requests.map((r) => r.url.pathname)).toEqual([
      "/commerce/resources/displayable/detail/code/900001",
      "/commerce/resources/displayable/detail/code/900002",
      "/commerce/resources/displayable/detail/code/900003",
    ]);
    for (const r of requests) {
      expect(r.url.hostname).toBe("spesaonline.esselunga.it");
      expect(r.headers["user-agent"]).toBe(ESSELUNGA_USER_AGENT);
      expect(r.headers["user-agent"]).not.toMatch(/Mozilla|@|mailto/);
      expect(r.headers.accept).toBe("application/json");
      expect(r.headers["x-page-path"]).toBe("supermercato");
      expect(r.headers.cookie).toBeUndefined();
    }
    // Before the first one too: the navigation, or an earlier call, may just have been read.
    expect(pauses).toEqual([2_000, 2_000, 2_000]);
  });

  it("never lets extra headers replace our User-Agent or carry credentials", async () => {
    const fetcher = new SafeFetcher({ userAgent: ESSELUNGA_USER_AGENT, resolver, transport });
    await fetcher.fetch("https://spesaonline.esselunga.it/commerce/resources/route/v1/supermercato", {
      allowedHosts: ["spesaonline.esselunga.it"],
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 2_000,
      accept: "application/json",
      extraHeaders: { "User-Agent": "Mozilla/5.0", Cookie: "JSESSIONID=x", Authorization: "Bearer x", "X-Page-Path": "supermercato", "X-Bad\nHeader": "x", "X-Split": "a\r\nb", "X-Forwarded-For": "1.2.3.4", "Proxy-Authorization": "x", Connection: "close" },
    });
    const sent = requests[0]!.headers;
    expect(sent["user-agent"]).toBe(ESSELUNGA_USER_AGENT);
    expect(Object.keys(sent).sort()).toEqual(["accept", "accept-encoding", "accept-language", "user-agent", "x-page-path"]);
  });

  it("reuses cached reads of the same place, dated when the shop answered, and remembers missing products", async () => {
    const cache = new EsselungaCache();
    const first = await adapter(cache).observations(PLACE, ["900001", "900099"], "2026-12-17", PACKAGES);
    expect(first.limits).toEqual(["skipped:not_found=1"]);
    expect(requests).toHaveLength(2);
    const later = new Date(NOW.getTime() + 3 * 60 * 60 * 1000);
    const again = new EsselungaProvider({
      fetcher: new SafeFetcher({ userAgent: ESSELUNGA_USER_AGENT, resolver, transport }),
      limits: { timeoutMs: 2_000, maxResponseBytes: 2 * 1024 * 1024 },
      now: () => later,
      cache,
      sleep: async () => {},
    });
    const second = await again.observations(PLACE, ["900001", "900099"], "2026-12-17", PACKAGES);
    expect(requests).toHaveLength(2);
    // A cached price is not fresher than the moment it was read (spec §11.7).
    expect(second.data!.map((o) => o.observedAt)).toEqual([NOW.toISOString()]);
    // Another place never gets this place's prices.
    await again.observations("spesaonline-ALTRO", ["900001"], "2026-12-17", PACKAGES);
    expect(requests).toHaveLength(3);
  });

  it("degrades when every product asked for is gone (the endpoint moved)", async () => {
    route = () => ({ status: 404 });
    const res = await adapter().observations(PLACE, ["900001", "900002"], "2026-12-17", PACKAGES);
    expect(res).toMatchObject({ status: "unavailable", failure: { kind: "incompatible", code: "all_not_found" } });
    // Our fault or theirs, not the products': nothing to withdraw.
    expect(res.withdrawn).toBeUndefined();
  });

  it("degrades when no package can be read any more (the fields changed), also from the cache", async () => {
    route = (url) => {
      if (url.pathname.endsWith("/900099")) return { status: 404 };
      const body = structuredClone(defaultRoutes(url).body) as { displayableProduct: EsselungaProductJson };
      body.displayableProduct.unitText = null;
      return { status: 200, body };
    };
    const cache = new EsselungaCache();
    const failure = { kind: "incompatible", code: "all_package_unknown" };
    expect(await adapter(cache).observations(PLACE, ["900001", "900002"], "2026-12-17", PACKAGES)).toMatchObject({ status: "unavailable", data: null, failure });
    expect(await adapter(cache).observations(PLACE, ["900001", "900002", "900099"], "2026-12-17", PACKAGES)).toMatchObject({ failure });
    // One product alone says nothing about the endpoint.
    expect((await adapter(cache).observations(PLACE, ["900001"], "2026-12-17", PACKAGES)).status).toBe("ok");
  });

  it("counts skipped products and refuses malformed codes without asking", async () => {
    const res = await adapter().observations(PLACE, ["900005", "900007", "../x", "900006"], "2026-12-17", PACKAGES);
    expect(res.limits).toEqual(["skipped:bad_code=1", "skipped:no_price=1", "skipped:variable_weight=1"]);
    // Without a price today the last one just ages; sold by weight, it is another product.
    expect(res.withdrawn).toEqual([{ productCode: "900005", reason: "variable_weight" }]);
    expect(res.data!.map((o) => [o.productCode, o.availability])).toEqual([["900006", "unavailable"]]);
    expect(requests).toHaveLength(3);
  });

  it("skips and counts a product whose package changed on the site, and keeps the others", async () => {
    const packages = new Map(PACKAGES).set("900001", reviewed("900", "g"));
    packages.delete("900003");
    const res = await adapter().observations(PLACE, ["900001", "900002", "900003"], "2026-12-17", packages);
    expect(res.status).toBe("ok");
    expect(res.data!.map((o) => o.productCode)).toEqual(["900002"]);
    expect(res.limits).toEqual(["skipped:package_changed=1", "skipped:package_unknown=1"]);
    expect(res.withdrawn).toEqual([
      { productCode: "900001", reason: "package_changed" },
      { productCode: "900003", reason: "package_unknown" },
    ]);
  });

  it("stops the whole call on a refusal, a rate limit or a login redirect (spec §22.3)", async () => {
    route = (url) => (url.pathname.endsWith("900002") ? { status: 403 } : defaultRoutes(url));
    const blocked = await adapter().observations(PLACE, ["900001", "900002", "900003"], "2026-12-17", PACKAGES);
    expect(blocked).toMatchObject({ status: "unavailable", data: null, failure: { kind: "blocked", code: "http_403" } });
    expect(requests).toHaveLength(2);

    route = () => ({ status: 429, headers: { "retry-after": "120" } });
    expect((await adapter().observations(PLACE, ["900001"], "2026-12-17", PACKAGES)).failure).toEqual({ kind: "rate_limited", retryAfterSeconds: 120, code: "http_429" });

    route = () => ({ status: 302, headers: { location: "https://spesaonline.esselunga.it/commerce/login" } });
    expect((await adapter().observations(PLACE, ["900001"], "2026-12-17", PACKAGES)).failure).toMatchObject({ kind: "blocked", code: "http_302" });

    route = () => ({ status: 200, body: { unexpected: true } });
    expect((await adapter().listContexts({ kind: "online", limit: 1 })).failure).toMatchObject({ kind: "incompatible", code: "no_default_store" });
    route = () => ({ status: 200, body: { store: "PRVA" } });
    expect((await adapter().listContexts({ kind: "online", limit: 1 })).failure).toMatchObject({ kind: "incompatible", code: "unexpected_shape" });
  });

  it("stops within its time budget and asks to be called again", async () => {
    const res = await adapter(new EsselungaCache(), { callBudgetMs: -1 }).observations(PLACE, ["900001", "900002"], "2026-12-17", PACKAGES);
    expect(res).toMatchObject({ status: "partial", more: true });
    expect(res.data).toHaveLength(1);
    expect(requests).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Refresh through the worker, against a real database
// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let worker: JobWorker;
let clock = new Date();
let providerId: string;
const sharedCache = new EsselungaCache();

/** Every pause the worker asked for: recorded, never waited. */
const workerPauses: number[] = [];

async function settle(rounds = 10) {
  for (let i = 0; i < rounds; i++) {
    await worker.drain();
    const [{ n } = { n: 0 }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(s.jobs).where(sql`${s.jobs.status} in ('queued', 'running') and ${s.jobs.type} like 'price_refresh.%'`);
    if (n === 0) return;
    clock = new Date(clock.getTime() + 2 * 60_000);
  }
  throw new Error("jobs did not settle");
}

describe("Esselunga refresh (integration)", () => {
  beforeAll(async () => {
    ctx = await createTestContext({ catalog: false, demoMode: false, env: { PROVIDER_REFRESH_ENABLED: "true" } });
    clock = new Date(zonedStartOfDay(zonedDate(new Date(Date.now() + DAY))).getTime() + 13 * 60 * 60 * 1000);
    const [p] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "esselunga"));
    providerId = p!.id;
    const m = (externalCode: string, gtin: string, ingredient: string, status: "approved" | "candidate", value: string, unit: "g" | "ml" | "piece") => ({
      gtin,
      externalCode,
      ingredient,
      status,
      name: `Prodotto prova ${externalCode}`,
      brand: null,
      packageLabel: `${value} ${unit}`,
      usable: { value, unit },
      variableWeight: false,
      note: "test",
    });
    await applyProviderMappings(ctx.db, {
      provider: "esselunga",
      about: "test",
      reviewedAt: "2026-12-23",
      mappings: [
        m("900001", "2000000900011", "riso-carnaroli", "approved", "1000", "g"),
        m("900002", "2000000900028", "riso-arborio", "approved", "1000", "g"),
        m("900003", "2000000900035", "uovo", "approved", "12", "piece"),
        m("900006", "2000000900066", "latte-intero", "approved", "1000", "ml"),
        m("900004", "2000000900042", "zucchero", "candidate", "500", "g"),
      ],
    });
    worker = createJobRuntime({
      db: ctx.db,
      config: ctx.config,
      now: () => clock,
      providerFor: (key, policy) =>
        key === "esselunga"
          ? new EsselungaProvider({
              fetcher: new SafeFetcher({ userAgent: ESSELUNGA_USER_AGENT, resolver, transport }),
              limits: { timeoutMs: policy.timeoutMs, maxResponseBytes: policy.maxResponseBytes, minIntervalMs: requestIntervalMs(policy) },
              now: () => clock,
              cache: sharedCache,
              sleep: async (ms) => {
                workerPauses.push(ms);
              },
            })
          : getPriceProvider(key, ctx.config),
    });
  });
  afterAll(async () => {
    await ctx.dispose();
  });
  beforeEach(() => {
    requests.length = 0;
    workerPauses.length = 0;
    route = defaultRoutes;
  });

  const priceJobs = (keys: string[]) => keys.filter((k) => k.startsWith("price-refresh"));

  it("is on in the registry, but reads nothing until PROVIDER_REFRESH_ENABLED is on too", async () => {
    const [row] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId));
    expect(row!.status).toBe("enabled");
    // Only for accounts, and only as an estimate.
    expect(row!.policy).toMatchObject({ accountOnly: true, indicative: true });

    // The default of the server's configuration, not a value picked here.
    const byDefault = { ...ctx.config, PROVIDER_REFRESH_ENABLED: loadConfig({ DATABASE_URL: ctx.config.DATABASE_URL }).PROVIDER_REFRESH_ENABLED };
    expect(byDefault.PROVIDER_REFRESH_ENABLED).toBe(false);
    expect(refreshGate(byDefault, row!)).toEqual({ open: false, reason: "global_off" });
    expect(priceJobs(await scheduleDailyJobs(ctx.db, byDefault, clock))).toEqual([]);
    await settle();
    expect(requests).toHaveLength(0);

    // The variable alone is not enough: the operator's status has the last word.
    for (const status of ["disabled", "evaluating", "degraded"] as const) {
      expect(refreshGate(ctx.config, { ...row!, status })).toEqual({ open: false, reason: `status_${status}` });
    }
    expect(refreshGate(ctx.config, row!).open).toBe(true);
  });

  it("the variable wakes no other source", async () => {
    const others = (await ctx.db.select().from(s.priceProviders)).filter((p) => p.key !== "esselunga");
    expect(others.length).toBeGreaterThan(0);
    for (const p of others) expect(refreshGate(ctx.config, p).open, p.key).toBe(false);
    const open = others.find((p) => p.key === "open-prices")!;
    expect(open.status).toBe("evaluating");
    expect(refreshGate(ctx.config, { ...open, status: "enabled" })).toEqual({ open: false, reason: "registry_off" });
  });

  it("the migration turns on only a source still under evaluation, never one switched off", async () => {
    const migration = readFileSync(new URL("../../../packages/db/migrations/0041_esselunga-enabled.sql", import.meta.url), "utf8");
    const statusAfter = async (status: "evaluating" | "disabled" | "degraded") => {
      await ctx.db.update(s.priceProviders).set({ status }).where(eq(s.priceProviders.id, providerId));
      await ctx.db.execute(sql.raw(migration));
      return (await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId)))[0]!.status;
    };
    expect(await statusAfter("disabled")).toBe("disabled");
    expect(await statusAfter("degraded")).toBe("degraded");
    expect(await statusAfter("evaluating")).toBe("enabled");
    const [open] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "open-prices"));
    expect(open!.status).toBe("evaluating");
  });

  it("stores live prices of approved codes in one public online context, once", async () => {
    const scheduled = await scheduleDailyJobs(ctx.db, ctx.config, clock);
    // With the registry as it ships: Esselunga, and nothing else.
    expect(priceJobs(scheduled)).toEqual([`price-refresh-area:esselunga:spesaonline:${zonedDate(clock)}`]);
    await settle();

    // Navigation once, then only the approved codes (never the candidate 900004).
    expect(requests.map((r) => r.url.pathname.split("/").pop())).toEqual(["supermercato", "900001", "900002", "900003", "900006"]);
    // Two seconds before every product, with the registry's own limit, and who we are on every request.
    expect(workerPauses).toEqual([2_000, 2_000, 2_000, 2_000]);
    for (const r of requests) {
      expect(r.url.hostname).toBe("spesaonline.esselunga.it");
      expect(r.headers["user-agent"]).toBe(ESSELUNGA_USER_AGENT);
    }

    const contexts = await ctx.db.select().from(s.salesContexts).where(eq(s.salesContexts.providerId, providerId));
    expect(contexts).toHaveLength(1);
    expect(contexts[0]).toMatchObject({ externalId: PLACE, channel: "online", fulfillment: null, scope: "public", dataMode: "provider", area: "Esselunga Spesa Online" });

    const obs = await ctx.db.select().from(s.priceObservations).where(eq(s.priceObservations.providerId, providerId));
    const byCode = new Map(obs.map((o) => [(o.provenance as { productCode: string }).productCode, o]));
    expect([...byCode.keys()].sort()).toEqual(["900001", "900002", "900003", "900006"]);
    expect(byCode.get("900002")).toMatchObject({ priceCents: 518, observedAtPrecision: "instant", sourceType: "provider", availability: "available" });
    expect(byCode.get("900002")!.promotion).toMatchObject({ kind: "price_cut", priceCents: 199, modeled: true });
    expect(byCode.get("900003")!.promotion).toMatchObject({ kind: "loyalty_price", requiresLoyaltyCard: true });
    expect(byCode.get("900006")!.availability).toBe("unavailable");
    expect(byCode.get("900001")!.observedAt.getTime()).toBe(byCode.get("900001")!.fetchedAt.getTime());

    // Products are keyed by the shop's code; the barcode stays the GTIN.
    const [riso] = await ctx.db.select().from(s.products).where(and(eq(s.products.providerId, providerId), eq(s.products.externalId, "900001")));
    expect(riso).toMatchObject({ gtin: "2000000900011", scope: "public" });

    // Same day again: nothing new is queued, and a rerun from the cache stores nothing twice.
    expect(await scheduleDailyJobs(ctx.db, ctx.config, clock)).toEqual([]);
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.providerId, providerId));
    await ctx.db.insert(s.jobs).values({ type: "price_refresh.place", payload: { provider: "esselunga", contextId: place!.id }, dedupeKey: "esselunga-rerun" });
    requests.length = 0;
    await settle();
    expect(requests).toHaveLength(0);
    expect((await ctx.db.select().from(s.priceObservations).where(eq(s.priceObservations.providerId, providerId))).length).toBe(obs.length);
  });

  it("stores no price for a product whose package changed on the site", async () => {
    sharedCache.clear();
    route = (url) => {
      const r = defaultRoutes(url);
      if (!url.pathname.endsWith("/900001")) return r;
      const body = structuredClone(r.body) as { displayableProduct: EsselungaProductJson };
      Object.assign(body.displayableProduct, { unitText: "g", unitValue: "900", price: 3.99 });
      return { status: 200, body };
    };
    const count = async (code: string) =>
      (await ctx.db.select({ provenance: s.priceObservations.provenance }).from(s.priceObservations).where(eq(s.priceObservations.providerId, providerId))).filter(
        (o) => (o.provenance as { productCode: string }).productCode === code,
      ).length;
    clock = new Date(clock.getTime() + DAY);
    const before = [await count("900001"), await count("900002")];
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.providerId, providerId));
    await ctx.db.insert(s.jobs).values({ type: "price_refresh.place", payload: { provider: "esselunga", contextId: place!.id }, dedupeKey: "esselunga-package" });
    await settle();
    expect(requests).toHaveLength(4);
    expect([await count("900001"), await count("900002")]).toEqual([before[0], before[1]! + 1]);
  });

  it("a product that changed or vanished loses its old price in quotes too, until it is good again", async () => {
    const [row] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId));
    expect(row!.status).toBe("enabled");
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.providerId, providerId));
    const refresh = async (key: string, answer?: (body: { displayableProduct: EsselungaProductJson }) => Route) => {
      sharedCache.clear();
      route = (url) => {
        const r = defaultRoutes(url);
        return answer && url.pathname.endsWith("/900001") ? answer(structuredClone(r.body) as { displayableProduct: EsselungaProductJson }) : r;
      };
      await ctx.db.insert(s.jobs).values({ type: "price_refresh.place", payload: { provider: "esselunga", contextId: place!.id }, dedupeKey: `esselunga-${key}` });
      await settle();
    };
    const c = new Client(ctx.app);
    await ctx.account(c);
    const recipe = (
      await c.req("POST", "/recipes", {
        visibility: "public",
        title: "Riso in bianco",
        description: null,
        yield: { raw: "2 persone", kind: "servings", value: "2" },
        times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
        difficulty: "easy",
        categories: [],
        occasions: [],
        attributes: [],
        ingredients: parseIngredientsText("200 g di riso carnaroli"),
        steps: [],
      })
    ).json as RecipeDetail;
    const quote = async () => {
      const res = await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: place!.id, budget: { amountCents: 100_000 } });
      expect(res.status).toBe(201);
      return res.json as Quote;
    };
    const priced = async () => ((await c.req("GET", "/sales-contexts")).json.items as SalesContext[]).find((x) => x.id === place!.id)!.coverage!.pricedProducts;
    const rows = async () =>
      (await ctx.db.select().from(s.priceObservations).where(eq(s.priceObservations.providerId, providerId))).filter((o) => (o.provenance as { productCode: string }).productCode === "900001");

    await refresh("good");
    const good = await quote();
    // Indicative source: an estimate, which proves no budget however large.
    expect(good.costs.missingPurchase).toMatchObject({ totalCents: null, estimatedTotalCents: 499, unresolved: [] });
    expect(good.budget).toMatchObject({ status: "unknown", reason: "Alcuni prezzi sono indicativi: non provano il budget." });
    expect(good.purchaseLines[0]).toMatchObject({ indicativeSource: true, variableWeight: false, costCents: null, estimatedCostCents: 499 });
    const stored = (await rows()).length;
    const everything = await priced();

    // Read from the chain's own site: whoever has no account sees neither the store nor a price.
    const g = new Client(ctx.app);
    await g.guest();
    for (const who of [g, new Client(ctx.app)]) {
      expect(((await who.req("GET", "/sales-contexts")).json.items as SalesContext[]).some((x) => x.id === place!.id)).toBe(false);
      expect((await who.req("GET", `/sales-contexts/${place!.id}`)).status).toBe(404);
      expect((await who.req("GET", `/products?contextId=${place!.id}`)).status).toBe(404);
    }
    // The recipe is public, so the refusal is about the store.
    const asked = { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: place!.id };
    expect((await g.req("GET", `/recipes/${recipe.id}`)).status).toBe(200);
    expect((await c.req("POST", "/quotes", asked)).status).toBe(201);
    expect((await g.req("POST", "/quotes", asked)).status).toBe(404);
    expect(((await c.req("GET", `/sales-contexts/${place!.id}`)).json as SalesContext).accountOnly).toBe(true);

    const bad: [string, string, (body: { displayableProduct: EsselungaProductJson }) => Route][] = [
      ["package", "package_changed", (body) => ({ status: 200, body: { displayableProduct: { ...body.displayableProduct, unitText: "g", unitValue: "900" } } })],
      ["gone", "not_found", () => ({ status: 404 })],
    ];
    for (const [key, reason, answer] of bad) {
      await refresh(key, answer);
      const without = await quote();
      expect(without.costs.missingPurchase).toMatchObject({ totalCents: null, estimatedTotalCents: null, coveredGroups: 0 });
      expect(without.costs.missingPurchase.unresolved.map((u) => u.reason)).toEqual(["missing_price"]);
      expect(await priced()).toBe(everything - 1);
      const after = await rows();
      // Kept, with the reason, never deleted: a saved quote does not change.
      expect(after).toHaveLength(stored);
      expect(after.every((o) => (o.provenance as { priceRole?: string }).priceRole === "withdrawn")).toBe(true);
      expect(after.some((o) => (o.provenance as { withdrawnReason?: string }).withdrawnReason === reason)).toBe(true);
      expect((await c.req("GET", `/quotes/${good.quoteId}`)).json).toEqual(good);

      // The same price on the same day comes back on the row it had: nothing is stored twice.
      await refresh(`${key}-back`);
      expect((await quote()).costs.missingPurchase.estimatedTotalCents).toBe(499);
      expect(await priced()).toBe(everything);
      expect(await rows()).toHaveLength(stored);
    }

    // When nothing can be read, the fault is not the products': the prices stay and the source stops.
    sharedCache.clear();
    route = (url) => {
      const body = structuredClone(defaultRoutes(url).body) as { displayableProduct: EsselungaProductJson };
      body.displayableProduct.unitText = null;
      return { status: 200, body };
    };
    await ctx.db.insert(s.jobs).values({ type: "price_refresh.place", payload: { provider: "esselunga", contextId: place!.id }, dedupeKey: "esselunga-unreadable" });
    await settle();
    const [stopped] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId));
    expect(stopped).toMatchObject({ status: "degraded", lastError: "all_package_unknown" });
    expect((await rows()).some((o) => (o.provenance as { priceRole?: string }).priceRole === undefined)).toBe(true);
    await ctx.db.update(s.priceProviders).set({ status: "enabled" }).where(eq(s.priceProviders.id, providerId));
  });

  it("drops the public match of a product whose code is no longer approved", async () => {
    // The same barcode now points to another shop code: the old product must stop counting.
    await applyProviderMappings(ctx.db, {
      provider: "esselunga",
      about: "test",
      reviewedAt: "2026-12-23",
      mappings: [
        { gtin: "2000000900011", externalCode: "900008", ingredient: "riso-carnaroli", status: "approved", name: "Riso nuovo codice", brand: null, packageLabel: "1000 g", usable: { value: "1000", unit: "g" }, variableWeight: false, note: "test" },
      ],
    });
    const approved = await syncMappings(ctx.db, providerId);
    expect([...approved.keys()]).toEqual(["900008"]);
    const matched = await ctx.db
      .select({ externalId: s.products.externalId })
      .from(s.productMatches)
      .innerJoin(s.products, eq(s.products.id, s.productMatches.productId))
      .where(and(eq(s.products.providerId, providerId), sql`${s.productMatches.ownerPrincipalId} is null`));
    expect(matched.map((r) => r.externalId)).toEqual(["900008"]);
  });

  it("takes a reviewed barcode change: the code moves to the new row, dated by its file", async () => {
    await applyProviderMappings(ctx.db, {
      provider: "esselunga",
      about: "test",
      reviewedAt: "2026-12-24",
      mappings: [
        { gtin: EAN_A, externalCode: "900008", ingredient: "riso-carnaroli", status: "approved", name: "Riso nuovo barcode", brand: null, packageLabel: "1000 g", usable: { value: "1000", unit: "g" }, variableWeight: false, note: "test" },
      ],
    });
    const byGtin = new Map((await ctx.db.select().from(s.providerProductMappings).where(eq(s.providerProductMappings.providerId, providerId))).map((m) => [m.gtin, m]));
    expect(byGtin.get("2000000900011")).toMatchObject({ status: "rejected", externalCode: null });
    expect(byGtin.get(EAN_A)).toMatchObject({ status: "approved", externalCode: "900008", reviewedAt: new Date("2026-12-24T00:00:00Z") });
    const approved = await syncMappings(ctx.db, providerId);
    const [p] = await ctx.db.select({ gtin: s.products.gtin }).from(s.products).where(eq(s.products.id, approved.get("900008")!));
    expect(p!.gtin).toBe(EAN_A);
  });

  it("degrades the provider on 403 and never retries around a refusal", async () => {
    sharedCache.clear();
    route = () => ({ status: 403 });
    const [place] = await ctx.db.select({ id: s.salesContexts.id }).from(s.salesContexts).where(eq(s.salesContexts.providerId, providerId));
    await ctx.db.insert(s.jobs).values({ type: "price_refresh.place", payload: { provider: "esselunga", contextId: place!.id }, dedupeKey: "esselunga-403" });
    await settle();
    expect(requests).toHaveLength(1);
    const [row] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.id, providerId));
    expect(row).toMatchObject({ status: "degraded", lastError: "http_403" });
  });
});
