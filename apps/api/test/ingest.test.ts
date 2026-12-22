import { schema as s } from "@boh/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { productVisible } from "../src/pricing/visibility.ts";
import { ingestTokenMatches } from "../src/routes/ingest.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Hidden bulk load of stores and prices (docs/decisions.md, «Caricamento di negozi
 * e prezzi»). Synthetic stores and products only.
 */
const TOKEN = "t".repeat(20) + "-ingest-test-token-0123456789";
const NOW = new Date("2026-12-19T10:00:00Z");

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ demoMode: false, env: { INGEST_TOKEN: TOKEN }, now: () => NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

/** A script calling the API: no cookie, no Origin, only the bearer token. */
async function call(method: string, path: string, body?: unknown, token: string | null = TOKEN) {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await ctx.app.request(`/api/v1/ingest${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const store = { externalId: "cat-store-1", name: "Supermercato Prova Centro", brand: "Catena Prova", city: "Milano", postalCode: "20121" };

const product = (over: Record<string, unknown> = {}) => ({
  storeExternalId: "cat-store-1",
  externalId: "cat-prod-farina",
  gtin: "8000000000017",
  name: "Farina 00 di prova",
  brand: "Marca Prova",
  packageQuantity: { value: "1", unit: "kg" },
  ingredientKey: "farina-00",
  priceCents: 129,
  observedAt: "2026-12-18",
  ...over,
});

describe("token", () => {
  it("matches only the exact bearer token", () => {
    expect(ingestTokenMatches(TOKEN, `Bearer ${TOKEN}`)).toBe(true);
    expect(ingestTokenMatches(TOKEN, `Bearer ${TOKEN}x`)).toBe(false);
    expect(ingestTokenMatches(TOKEN, TOKEN)).toBe(false);
    expect(ingestTokenMatches(undefined, `Bearer ${TOKEN}`)).toBe(false);
  });

  it("without the token, or with a wrong one, the endpoints do not exist", async () => {
    for (const token of [null, "wrong-token-wrong-token-wrong-token"]) {
      expect((await call("GET", "/stores", undefined, token)).status).toBe(404);
      expect((await call("POST", "/stores", { stores: [store] }, token)).status).toBe(404);
      expect((await call("POST", "/products", { products: [product()] }, token)).status).toBe(404);
    }
    // A browser session is not enough either.
    const browser = await ctx.account(new Client(ctx.app));
    expect((await browser.req("GET", "/ingest/stores")).status).toBe(404);
  });

  it("without INGEST_TOKEN configured nothing answers, whatever the header", async () => {
    const off = await createTestContext({ demoMode: false });
    try {
      const res = await off.app.request("/api/v1/ingest/stores", { headers: { authorization: "Bearer undefined" } });
      expect(res.status).toBe(404);
    } finally {
      await off.dispose();
    }
  });
});

describe("stores", () => {
  it("adds, lists and updates stores by their external id", async () => {
    const empty = await call("GET", "/stores");
    expect(empty.status).toBe(200);
    expect(empty.json).toEqual({ sourceStatus: "enabled", items: [] });

    const created = await call("POST", "/stores", { stores: [store, { externalId: "cat-online", name: "Spesa online di prova", channel: "online" }] });
    expect(created.status).toBe(200);
    expect(created.json.created).toBe(2);
    expect(created.json.updated).toBe(0);

    const again = await call("POST", "/stores", { stores: [{ ...store, name: "Supermercato Prova Duomo" }] });
    expect(again.json).toMatchObject({ created: 0, updated: 1, items: [{ externalId: "cat-store-1", name: "Supermercato Prova Duomo", brand: "Catena Prova", city: "Milano" }] });

    const list = await call("GET", "/stores");
    expect(list.json.items.map((i: { externalId: string }) => i.externalId).sort()).toEqual(["cat-online", "cat-store-1"]);
    expect(list.json.items.find((i: { externalId: string }) => i.externalId === "cat-online").channel).toBe("online");
  });

  it("refuses an invalid batch as a whole", async () => {
    const dup = await call("POST", "/stores", { stores: [store, store] });
    expect(dup.status).toBe(422);
    const bad = await call("POST", "/stores", { stores: [{ ...store, postalCode: "abc" }] });
    expect(bad.status).toBe(422);
  });
});

describe("products and prices", () => {
  it("stores products with their price, once, and reports what it could not use", async () => {
    const body = {
      products: [
        product(),
        product({ storeExternalId: "cat-online", priceCents: 139, observedAt: "2026-12-19T08:30:00+01:00" }),
        product({ externalId: "cat-prod-misterioso", name: "Prodotto senza ingrediente", ingredientKey: null, gtin: null }),
        product({ externalId: "cat-prod-chiave", name: "Ingrediente che non esiste", ingredientKey: "non-esiste" }),
        product({ externalId: "cat-prod-x", storeExternalId: "negozio-sconosciuto" }),
        product({ externalId: "cat-prod-y", observedAt: "2026-12-25" }),
      ],
    };
    const first = await call("POST", "/products", body);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({
      received: 6,
      products: { created: 3, updated: 0 },
      prices: { inserted: 4, alreadyKnown: 0 },
      skipped: [
        { index: 4, externalId: "cat-prod-x", reason: "unknown_store" },
        { index: 5, externalId: "cat-prod-y", reason: "future_date" },
      ],
      unmatched: [
        { index: 2, externalId: "cat-prod-misterioso", ingredientKey: null, reason: "no_match", candidates: [] },
        { index: 3, externalId: "cat-prod-chiave", ingredientKey: "non-esiste", reason: "unknown_key" },
      ],
    });

    // The same batch again: products updated, no price stored twice.
    const second = await call("POST", "/products", body);
    expect(second.json.products).toEqual({ created: 0, updated: 3 });
    expect(second.json.prices).toEqual({ inserted: 0, alreadyKnown: 4 });

    const [farina] = await ctx.db.select().from(s.products).where(eq(s.products.externalId, "cat-prod-farina"));
    expect(farina).toMatchObject({ scope: "public", packageLabel: "1 kg", usableQuantity: "1.000000", usableUnit: "kg", gtin: "8000000000017" });
    const obs = await ctx.db.select().from(s.priceObservations).where(eq(s.priceObservations.productId, farina!.id));
    expect(obs.map((o) => [o.priceCents, o.observedAtPrecision, o.sourceType]).sort()).toEqual([
      [129, "date", "provider"],
      [139, "instant", "provider"],
    ]);

    const list = await call("GET", "/stores");
    expect(list.json.items.find((i: { externalId: string }) => i.externalId === "cat-store-1")).toMatchObject({ pricedProducts: 3, prices: 3 });
  });

  it("a new price of a known product is appended; the product follows its latest data", async () => {
    const res = await call("POST", "/products", { products: [product({ priceCents: 135, observedAt: "2026-12-19", name: "Farina 00 di prova (nuova)" })] });
    expect(res.json.prices.inserted).toBe(1);
    const [farina] = await ctx.db.select().from(s.products).where(eq(s.products.externalId, "cat-prod-farina"));
    expect(farina!.name).toBe("Farina 00 di prova (nuova)");
  });

  it("an unknown key is reported even for a product matched before, and the old match stays", async () => {
    const res = await call("POST", "/products", { products: [product({ ingredientKey: "chiave-inventata", observedAt: "2026-12-17" })] });
    expect(res.json.unmatched).toMatchObject([{ index: 0, externalId: "cat-prod-farina", ingredientKey: "chiave-inventata", reason: "unknown_key" }]);
    const none = await call("POST", "/products", { products: [product({ ingredientKey: null, observedAt: "2026-12-16" })] });
    expect(none.json.unmatched).toEqual([]);
  });

  it("a price id counts within its store only", async () => {
    const res = await call("POST", "/products", {
      products: [
        product({ externalId: "cat-prod-sale", ingredientKey: null, priceId: "riga-1", priceCents: 50 }),
        product({ externalId: "cat-prod-sale", ingredientKey: null, priceId: "riga-1", priceCents: 55, storeExternalId: "cat-online" }),
      ],
    });
    expect(res.json.prices).toEqual({ inserted: 2, alreadyKnown: 0 });
  });

  it("refuses per-item nonsense with 422", async () => {
    expect((await call("POST", "/products", { products: [product({ priceCents: 0 })] })).status).toBe(422);
    expect((await call("POST", "/products", { products: [product({ packageQuantity: { value: "0", unit: "g" } })] })).status).toBe(422);
    expect((await call("POST", "/products", { products: [product({ observedAt: "ieri" })] })).status).toBe(422);
    expect((await call("POST", "/products", { products: [] })).status).toBe(422);
  });

  it("lists the catalogue ingredients to match against", async () => {
    const res = await call("GET", "/ingredients");
    expect(res.status).toBe(200);
    expect(res.json.items).toContainEqual(expect.objectContaining({ key: "farina-00" }));
  });
});

describe("what the site shows", () => {
  it("the stores and prices; nothing while the source is evaluating", async () => {
    const visitor = new Client(ctx.app);
    await ctx.db.update(s.priceProviders).set({ status: "evaluating" }).where(eq(s.priceProviders.key, "ingest"));
    // Not even the product shows, in a search or as a quote candidate of another store.
    const visibleFarina = () => ctx.db.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.externalId, "cat-prod-farina"), productVisible(null, false)));
    expect(await visibleFarina()).toHaveLength(0);
    const hidden = await visitor.req("GET", "/sales-contexts");
    expect(hidden.json.items.some((i: { storeName: string }) => i.storeName === "Supermercato Prova Duomo")).toBe(false);

    await ctx.db.update(s.priceProviders).set({ status: "enabled" }).where(eq(s.priceProviders.key, "ingest"));
    expect(await visibleFarina()).toHaveLength(1);
    const shown = await visitor.req("GET", "/sales-contexts");
    const ctxRow = shown.json.items.find((i: { storeName: string }) => i.storeName === "Supermercato Prova Duomo");
    expect(ctxRow).toBeTruthy();

    const [ing] = await ctx.db.select().from(s.ingredients).where(eq(s.ingredients.key, "farina-00"));
    const products = await visitor.req("GET", `/products?contextId=${ctxRow.id}&ingredientId=${ing!.id}`);
    expect(products.status).toBe(200);
    expect(products.json.items).toHaveLength(1);
    expect(products.json.items[0].observation).toMatchObject({ price: { amountCents: 135, currency: "EUR" }, sourceType: "provider", observedAtPrecision: "date" });
    // Every loaded price says it still has to be checked against the shop.
    expect(products.json.items[0].observation.attribution).toEqual({ providerKey: "ingest", label: "catalogo caricato, da verificare", licence: null, url: null });
  });
});
