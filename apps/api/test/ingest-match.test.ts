import type { IngestProductsResult, OperatorCatalogQueue, OperatorProductLinks } from "@boh/contracts";
import { relinkProducts, RELINK_PRODUCTS_AUDIT_ACTION, schema as s } from "@boh/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { relinkHandler } from "../src/jobs/relink.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Loaded products without a key (docs/algoritmi/prodotti.md): linked only when the name is sure,
 * never over a choice of the caller or of a person. Synthetic products only.
 */
const TOKEN = "t".repeat(20) + "-ingest-match-token-0123456789";
const NOW = new Date("2026-12-22T10:00:00Z");
const STORE = "match-store";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let op: Client;
beforeAll(async () => {
  ctx = await createTestContext({ demoMode: false, env: { INGEST_TOKEN: TOKEN }, now: () => NOW });
  op = await ctx.operator();
  await ingest("/stores", { stores: [{ externalId: STORE, name: "Supermercato Prova", city: "Milano" }, { externalId: "match-store-2", name: "Supermercato Prova Due", city: "Milano" }] });
});
afterAll(async () => ctx?.dispose());
beforeEach(async () => {
  await ctx.db.execute(sql`delete from products where provider_id = (select id from price_providers where key = 'ingest')`);
  await ctx.db.execute(sql`delete from audit_events`);
});

async function ingest<T>(path: string, body: unknown): Promise<T> {
  const res = await ctx.app.request(`/api/v1/ingest${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}
/** `brand: null`, the shop shows none, unless a test says otherwise; `brand: undefined` sends no key at all. */
const send = (...products: Array<Record<string, unknown>>): Promise<IngestProductsResult> =>
  ingest("/products", {
    products: products.map((p) => ({
      storeExternalId: STORE,
      externalId: "p1",
      brand: null,
      packageQuantity: { value: "1", unit: "kg" },
      ingredientKey: null,
      priceCents: 129,
      observedAt: "2026-12-21",
      ...p,
    })),
  });

const FARINA = { name: "Farina 00 1 kg" };
/** Starts with the food's name and says something more. */
const DOUBT = { name: "Farina 00 della nonna", brand: "Marca Prova" };
const NONE = { name: "Ammorbidente lavanda", packageQuantity: { value: "1", unit: "l" } };

async function productRow(externalId = "p1") {
  const [row] = await ctx.db.select().from(s.products).where(eq(s.products.externalId, externalId));
  return row!;
}
async function linkOf(externalId = "p1"): Promise<string[]> {
  const rows = await ctx.db
    .select({ key: s.ingredients.key })
    .from(s.productMatches)
    .innerJoin(s.products, eq(s.products.id, s.productMatches.productId))
    .innerJoin(s.ingredients, eq(s.ingredients.id, s.productMatches.ingredientId))
    .where(and(eq(s.products.externalId, externalId), eq(s.productMatches.status, "approved"), isNull(s.productMatches.ownerPrincipalId)));
  return rows.map((r) => r.key);
}
const markOf = async (externalId = "p1") => ((await productRow(externalId)).attributes as { match?: unknown }).match;
async function idOf(key: string): Promise<string> {
  const [row] = await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, key));
  return row!.id;
}
const decide = async (ingredientId: string | null, externalId = "p1", c = op, more: Record<string, unknown> = {}) =>
  c.req("PUT", `/operator/catalog/products/${(await productRow(externalId)).id}/match`, { ingredientId, ...more });
const correct = (expectedIngredientId: string, ingredientId: string | null, externalId = "p1") => decide(ingredientId, externalId, op, { expectedIngredientId });
const queue = async () => (await op.req("GET", "/operator/catalog/queue")).json as OperatorCatalogQueue;

/** A public food the catalogue did not have. */
async function newFood(key: string, name: string) {
  const [row] = await ctx.db
    .insert(s.ingredients)
    .values({ key, canonicalName: name, baseDimension: "mass", status: "approved", allergens: [] })
    .onConflictDoUpdate({ target: s.ingredients.key, set: { canonicalName: name, status: "approved" } })
    .returning({ id: s.ingredients.id });
  return row!.id;
}

it("the shop's category decides what the name leaves out, and a relink reads it again", async () => {
  const tin = { name: "Fagioli borlotti 400 g", brand: "Marca Prova", packageQuantity: { value: "400", unit: "g" } };
  await send(tin);
  expect(await linkOf()).toEqual([]);
  await send({ ...tin, category: "Legumi in scatola" });
  expect(await linkOf()).toEqual(["borlotti-cotti"]);
  const { attributes } = await productRow();
  expect(attributes).toMatchObject({ category: "Legumi in scatola", match: { by: "auto", outcome: "linked" } });
  await relinkProducts(ctx.db);
  expect(await linkOf()).toEqual(["borlotti-cotti"]);
  // Like every optional field, a load without it forgets it.
  await send(tin);
  expect(await linkOf()).toEqual([]);
});

describe("a product without a key", () => {
  it("is linked when its name is sure, and says to which food; the same block again changes nothing", async () => {
    const first = await send(FARINA, { ...FARINA, storeExternalId: "match-store-2" });
    expect(first.autoMatched).toEqual([0, 1].map((index) => ({ index, externalId: "p1", ingredientKey: "farina-00", ingredientName: expect.any(String) })));
    expect(first.unmatched).toEqual([]);
    expect(await linkOf()).toEqual(["farina-00"]);
    expect(await markOf()).toEqual({ by: "auto", outcome: "linked" });

    const again = await send(FARINA, { ...FARINA, storeExternalId: "match-store-2" });
    expect(again.autoMatched).toEqual(first.autoMatched);
    expect(again).toMatchObject({ unmatched: [], products: { created: 0, updated: 1 }, prices: { inserted: 0, alreadyKnown: 2 } });
    expect(await linkOf()).toEqual(["farina-00"]);
  });

  it("is never linked in doubt: it answers with keys to choose from, and one of them settles it", async () => {
    const res = await send(DOUBT, { ...NONE, externalId: "p2" });
    expect(res.autoMatched).toEqual([]);
    expect(res.unmatched).toEqual([
      { index: 0, externalId: "p1", ingredientKey: null, reason: "doubtful", candidates: expect.arrayContaining([{ key: "farina-00", name: expect.any(String), why: "extra_words" }]) },
      { index: 1, externalId: "p2", ingredientKey: null, reason: "no_match", candidates: [] },
    ]);
    expect(await linkOf()).toEqual([]);
    expect(await markOf()).toEqual({ by: "auto", outcome: "doubt" });
    expect(await markOf("p2")).toEqual({ by: "auto", outcome: "none" });

    const chosen = await send({ ...DOUBT, ingredientKey: res.unmatched[0]!.candidates[0]!.key });
    expect(chosen).toMatchObject({ autoMatched: [], unmatched: [] });
    expect(await linkOf()).toEqual(["farina-00"]);
  });

  it("with a brand we don't know for that food waits for a person, with the food first", async () => {
    const res = await send({ ...FARINA, brand: "Barilla" }, { ...FARINA, externalId: "p2", brand: "Marca Prova" });
    expect(res.autoMatched).toMatchObject([{ index: 0, ingredientKey: "farina-00" }]);
    expect(res.unmatched).toEqual([{ index: 1, externalId: "p2", ingredientKey: null, reason: "doubtful", candidates: [{ key: "farina-00", name: expect.any(String), why: "brand_unknown" }] }]);
    expect(await linkOf("p2")).toEqual([]);
  });

  it("is read with its amount, however it is written, and the stored product is read as the sent one", async () => {
    const peaches = (externalId: string, value: string, unit: string) => ({ externalId, name: "Pesche", packageQuantity: { value, unit } });
    const res = await send(peaches("g", "820", "g"), peaches("kg", "0.82", "kg"), peaches("loose", "1", "kg"));
    expect(res.autoMatched).toMatchObject([{ externalId: "loose", ingredientKey: "pesca" }]);
    expect(res.unmatched).toMatchObject(["g", "kg"].map((externalId) => ({ externalId, reason: "doubtful", candidates: [{ key: "pesca", why: "form_unknown" }] })));
    expect(await relinkProducts(ctx.db, { apply: true })).toEqual({ products: 3, linked: 0, moved: 0, unlinked: 0, unchanged: 3, doubtful: 2 });
    for (const item of (await queue()).products.items) expect(item.candidates).toMatchObject([{ why: "form_unknown" }]);
  });

  it("the answer follows the order of the request, whatever order the products are written in", async () => {
    const res = await send(
      { ...DOUBT, externalId: "z" },
      { ...FARINA, externalId: "y" },
      { ...FARINA, externalId: "x", storeExternalId: "chiuso" },
      { ...DOUBT, externalId: "b" },
      { ...FARINA, externalId: "a" },
      { ...FARINA, externalId: "0", storeExternalId: "chiuso" },
    );
    expect(res.unmatched.map((u) => [u.index, u.externalId])).toEqual([[0, "z"], [3, "b"]]);
    expect(res.autoMatched.map((u) => [u.index, u.externalId])).toEqual([[1, "y"], [4, "a"]]);
    expect(res.skipped.map((u) => [u.index, u.externalId])).toEqual([[2, "x"], [5, "0"]]);
  });

  it("two loads of the same products in opposite order both arrive", async () => {
    const products = Array.from({ length: 150 }, (_, i) => ({ ...FARINA, externalId: `both-${i}` }));
    // New products first, then the ones that are there.
    for (let round = 0; round < 3; round++) {
      const [a, b] = await Promise.all([send(...products), send(...[...products].reverse())]);
      expect([a.received, b.received]).toEqual([150, 150]);
      expect(a.products.created + b.products.created).toBe(round === 0 ? 150 : 0);
    }
  });

  it("loses its automatic link when the name it now has is not sure", async () => {
    await send(FARINA);
    const res = await send({ name: "Biscotti con farina 00" });
    expect(res.autoMatched).toEqual([]);
    expect(res.unmatched).toHaveLength(1);
    expect(await linkOf()).toEqual([]);
  });
});

describe("the brand", () => {
  const silent = { ...FARINA, brand: undefined };
  const doubt = (index: number, externalId: string, why: string) => ({ index, externalId, ingredientKey: null, reason: "doubtful", candidates: [{ key: "farina-00", name: expect.any(String), why }] });
  const stored = async (externalId = "p1") => (({ brand, noBrand }) => ({ brand, noBrand }))(await productRow(externalId));

  it("no key is not «no brand», in one block too: only the second links; a word for «none» is a brand we don't know", async () => {
    const res = await send(
      { ...FARINA, externalId: "none" },
      { ...silent, externalId: "silent" },
      { ...FARINA, externalId: "empty", brand: " " },
      { ...FARINA, externalId: "dash", brand: "-" },
      { ...FARINA, externalId: "word", brand: "Senza marca" },
      { ...FARINA, externalId: "known", brand: "Barilla" },
    );
    expect(res.autoMatched.map((m) => m.externalId)).toEqual(["none", "known"]);
    expect(res.unmatched).toEqual([doubt(1, "silent", "brand_missing"), doubt(2, "empty", "brand_missing"), doubt(3, "dash", "brand_unknown"), doubt(4, "word", "brand_unknown")]);
    expect([await stored("none"), await stored("silent"), await stored("empty"), await stored("dash"), await stored("known")]).toEqual([
      { brand: null, noBrand: true },
      { brand: null, noBrand: false },
      { brand: null, noBrand: false },
      { brand: "-", noBrand: false },
      { brand: "Barilla", noBrand: false },
    ]);

    // Stored, they read the same: at night and in the queue.
    expect(await relinkProducts(ctx.db, { apply: true })).toEqual({ products: 6, linked: 0, moved: 0, unlinked: 0, unchanged: 6, doubtful: 4 });
    expect((await queue()).products.items.map((i) => i.candidates[0]!.why).sort()).toEqual(["brand_missing", "brand_missing", "brand_unknown", "brand_unknown"]);
  });

  it("a load that doesn't say it forgets the one before, and takes an automatic link away; saying it gives it back", async () => {
    for (const brand of ["Barilla", null]) {
      expect((await send({ ...FARINA, brand })).autoMatched).toHaveLength(1);
      expect((await send(silent)).unmatched).toEqual([doubt(0, "p1", "brand_missing")]);
      expect([await stored(), await linkOf()]).toEqual([{ brand: null, noBrand: false }, []]);
      expect((await send({ ...FARINA, brand })).autoMatched).toHaveLength(1);
      expect(await linkOf()).toEqual(["farina-00"]);
    }
  });

  it("a product stored before we asked counts as silence: the nightly job takes its automatic link away", async () => {
    await send(FARINA);
    await ctx.db.execute(sql`update products set no_brand = default where external_id = 'p1'`);
    expect(await relinkProducts(ctx.db, { apply: true })).toMatchObject({ unlinked: 1, doubtful: 1 });
    expect([await linkOf(), await markOf()]).toEqual([[], { by: "auto", outcome: "doubt" }]);
  });

  it("never touches a link of the caller's key or of a person, nor a person's refusal", async () => {
    await send({ ...silent, externalId: "caller", ingredientKey: "farina-00" }, { ...silent, externalId: "person" }, { ...silent, externalId: "refused" }, { ...silent, externalId: "old", ingredientKey: "farina-00" });
    expect((await decide(await idOf("farina-00"), "person")).status).toBe(200);
    expect((await decide(null, "refused")).status).toBe(200);
    await ctx.db.update(s.products).set({ attributes: {} }).where(eq(s.products.externalId, "old"));
    const all = ["caller", "person", "refused", "old"];
    const now = async () => Promise.all(all.map(async (id) => [await linkOf(id), await markOf(id)]));
    const before = await now();
    expect(before.map(([link]) => link)).toEqual([["farina-00"], ["farina-00"], [], ["farina-00"]]);
    expect(await relinkProducts(ctx.db, { apply: true })).toMatchObject({ linked: 0, moved: 0, unlinked: 0 });
    const res = await send(...all.map((externalId) => ({ ...silent, externalId })));
    expect(res.autoMatched).toEqual([]);
    expect(res.unmatched).toEqual([{ index: 2, externalId: "refused", ingredientKey: null, reason: "refused", candidates: [] }]);
    expect(await now()).toEqual(before);
  });
});

describe("who decides", () => {
  it("the caller's key wins over the name, and stays when the product comes back without it", async () => {
    await send(FARINA);
    expect(await send({ ...FARINA, ingredientKey: "zucchero" })).toMatchObject({ autoMatched: [], unmatched: [] });
    expect(await linkOf()).toEqual(["zucchero"]);
    expect(await markOf()).toEqual({ by: "caller", outcome: "linked" });
    expect(await send(FARINA)).toMatchObject({ autoMatched: [], unmatched: [] });
    expect(await linkOf()).toEqual(["zucchero"]);
    await relinkProducts(ctx.db, { apply: true });
    expect(await linkOf()).toEqual(["zucchero"]);
  });

  it("a link with nothing recorded, from before this, is the caller's", async () => {
    await send({ ...FARINA, ingredientKey: "zucchero" });
    await ctx.db.update(s.products).set({ attributes: {} }).where(eq(s.products.externalId, "p1"));
    await send(FARINA);
    await relinkProducts(ctx.db, { apply: true });
    expect(await linkOf()).toEqual(["zucchero"]);
  });

  it("an unknown key is never replaced by the name: it stays unmatched, with the food as a candidate", async () => {
    const res = await send({ ...FARINA, ingredientKey: "chiave-inventata" });
    expect(res.autoMatched).toEqual([]);
    expect(res.unmatched).toEqual([
      { index: 0, externalId: "p1", ingredientKey: "chiave-inventata", reason: "unknown_key", candidates: [{ key: "farina-00", name: expect.any(String), why: "same_name" }] },
    ]);
    expect(await linkOf()).toEqual([]);
    await relinkProducts(ctx.db, { apply: true });
    expect(await linkOf()).toEqual([]);
    // Without the key, the name decides again.
    expect((await send(FARINA)).autoMatched).toHaveLength(1);
    // And an unknown key does not take away the link there is.
    expect((await send({ ...FARINA, ingredientKey: "chiave-inventata" })).unmatched).toHaveLength(1);
    expect(await linkOf()).toEqual(["farina-00"]);
  });

  it("a person's food is not touched by the name, a block or the nightly job; a known key replaces it", async () => {
    await send(DOUBT);
    expect((await decide(await idOf("farina-0"))).status).toBe(200);
    expect(await markOf()).toEqual({ by: "person", outcome: "linked" });
    expect(await send(FARINA)).toMatchObject({ autoMatched: [], unmatched: [] });
    expect((await send({ ...FARINA, ingredientKey: "chiave-inventata" })).unmatched).toHaveLength(1);
    await relinkProducts(ctx.db, { apply: true });
    expect(await linkOf()).toEqual(["farina-0"]);
    await send({ ...FARINA, ingredientKey: "farina-00" });
    expect(await linkOf()).toEqual(["farina-00"]);
  });

  it("a person's «Nessuno di questi» holds even when the name becomes sure", async () => {
    await send(DOUBT);
    expect((await decide(null)).status).toBe(200);
    const res = await send(FARINA);
    expect(res.autoMatched).toEqual([]);
    expect(res.unmatched).toEqual([{ index: 0, externalId: "p1", ingredientKey: null, reason: "refused", candidates: [] }]);
    await relinkProducts(ctx.db, { apply: true });
    expect(await linkOf()).toEqual([]);
    await send({ ...FARINA, ingredientKey: "chiave-inventata" });
    expect(await markOf()).toEqual({ by: "person", outcome: "none" });
  });
});

describe("the review queue", () => {
  it("has the products in doubt with their candidates, not the linked ones nor those like nothing", async () => {
    await send({ ...DOUBT, externalId: "p2", name: "Farina 00 del mulino" }, { ...DOUBT, externalId: "p1" }, { ...DOUBT, externalId: "p1", storeExternalId: "match-store-2" }, { ...FARINA, externalId: "p3" }, { ...NONE, externalId: "p4" });
    const q = await queue();
    expect(q.counts.products).toBe(2);
    // Those sold in more stores first.
    expect(q.products.items.map((i) => [i.name, i.stores])).toEqual([[DOUBT.name, 2], ["Farina 00 del mulino", 1]]);
    expect(q.products.items[0]).toMatchObject({ brand: "Marca Prova", packageLabel: "1 kg", candidates: expect.arrayContaining([{ id: await idOf("farina-00"), name: expect.any(String), why: "extra_words" }]) });
    const cut = (await op.req("GET", "/operator/catalog/queue?products=1")).json as OperatorCatalogQueue;
    expect(cut.products).toMatchObject({ total: 2, items: [{ name: DOUBT.name }] });
  });

  it("a decision leaves the queue, is recorded, and can't be taken twice", async () => {
    await send(DOUBT);
    const farina = await idOf("farina-00");
    const done = await decide(farina);
    expect(done.json).toEqual({ productId: (await productRow()).id, ingredient: { id: farina, name: expect.any(String) } });
    expect(await linkOf()).toEqual(["farina-00"]);
    expect((await queue()).counts.products).toBe(0);
    const audits = await ctx.db.select().from(s.auditEvents).where(eq(s.auditEvents.action, "catalog.product.match"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: "products", diff: { before: { ingredientId: null }, after: { ingredientId: farina, mark: { by: "person" } } } });

    expect((await decide(farina)).status).toBe(200);
    const late = await decide(null);
    expect(late.status).toBe(409);
    expect(late.json.error).toMatchObject({ code: "VERSION_CONFLICT", retryable: true });
    expect(await linkOf()).toEqual(["farina-00"]);
  });

  it("only for the operator, only for a public food of the catalogue, only for a loaded product", async () => {
    await send(DOUBT);
    const account = await ctx.account();
    expect((await decide(null, "p1", account)).status).toBe(403);
    expect((await decide("00000000-0000-4000-8000-000000000999")).status).toBe(422);
    const mine = await newFood("prova-privato", "alimento privato di prova");
    await ctx.db.update(s.ingredients).set({ status: "pending", ownerPrincipalId: (await account.req("GET", "/me")).json.principalId }).where(eq(s.ingredients.id, mine));
    expect((await decide(mine)).status).toBe(422);
    await ctx.db.delete(s.ingredients).where(eq(s.ingredients.id, mine));
    expect((await op.req("PUT", "/operator/catalog/products/00000000-0000-4000-8000-000000000999/match", { ingredientId: null })).status).toBe(404);
    expect((await op.req("PUT", "/operator/catalog/products/x/match", { ingredientId: null })).status).toBe(404);
    expect(await markOf()).toEqual({ by: "auto", outcome: "doubt" });
  });
});

describe("the links made from the name", () => {
  const links = async (query = "") => (await op.req("GET", `/operator/catalog/product-links${query}`)).json as OperatorProductLinks;

  it("are listed for the operator, those in more stores first, and searched by product, brand and food", async () => {
    await send(
      { ...FARINA, externalId: "p1", brand: "Barilla" },
      { externalId: "p2", name: "Zucchero semolato 1 kg" },
      { externalId: "p2", name: "Zucchero semolato 1 kg", storeExternalId: "match-store-2" },
      { ...DOUBT, externalId: "p3" },
      { externalId: "p4", name: "Farina 00 1 kg", ingredientKey: "farina-00" },
    );
    const all = await links();
    expect(all.total).toBe(2);
    expect(all.items.map((i) => [i.name, i.stores])).toEqual([["Zucchero semolato 1 kg", 2], ["Farina 00 1 kg", 1]]);
    expect(all.items[1]).toEqual({
      productId: (await productRow()).id,
      name: "Farina 00 1 kg",
      brand: "Barilla",
      packageLabel: "1 kg",
      stores: 1,
      ingredient: { id: await idOf("farina-00"), name: expect.any(String) },
    });
    expect(await links("?limit=1")).toMatchObject({ total: 2, items: [{ name: "Zucchero semolato 1 kg" }] });
    expect((await links("?q=barilla%20FARINA")).items.map((i) => i.name)).toEqual(["Farina 00 1 kg"]);
    expect(await links("?q=barilla%20zucchero")).toEqual({ total: 0, items: [] });
    // Not a wildcard.
    expect(await links("?q=%25")).toEqual({ total: 0, items: [] });
    expect((await op.req("GET", "/operator/catalog/product-links?limit=0")).status).toBe(422);
    expect((await (await ctx.account()).req("GET", "/operator/catalog/product-links")).status).toBe(403);
  });

  it("are searched by the food's name too", async () => {
    await send({ externalId: "p1", name: "Pelati 400 g", packageQuantity: { value: "400", unit: "g" } });
    expect((await links("?q=pomodori")).items).toMatchObject([{ name: "Pelati 400 g", ingredient: { id: await idOf("pomodori-pelati") } }]);
  });

  it("a person moves one or takes it away, for good, and it is recorded", async () => {
    await send(FARINA, { ...FARINA, externalId: "p2" });
    const [from, to] = [await idOf("farina-00"), await idOf("farina-0")];
    expect((await correct(from, to)).json).toEqual({ productId: (await productRow()).id, ingredient: { id: to, name: expect.any(String) } });
    expect((await correct(from, null, "p2")).status).toBe(200);
    expect(await links()).toEqual({ total: 0, items: [] });
    expect((await queue()).counts.products).toBe(0);
    // The same answer sent twice.
    expect((await correct(from, to)).status).toBe(200);

    await send(FARINA, { ...FARINA, externalId: "p2" });
    await relinkProducts(ctx.db, { apply: true });
    expect([await linkOf(), await linkOf("p2")]).toEqual([["farina-0"], []]);
    expect([await markOf(), await markOf("p2")]).toEqual([{ by: "person", outcome: "linked" }, { by: "person", outcome: "none" }]);
    const audits = await ctx.db.select().from(s.auditEvents).where(eq(s.auditEvents.action, "catalog.product.match"));
    expect(audits.map((a) => a.diff)).toEqual(
      expect.arrayContaining([
        { before: { mark: { by: "auto", outcome: "linked" }, ingredientId: from }, after: { mark: { by: "person", outcome: "linked" }, ingredientId: to } },
        { before: { mark: { by: "auto", outcome: "linked" }, ingredientId: from }, after: { mark: { by: "person", outcome: "none" }, ingredientId: null } },
      ]),
    );
    expect(audits).toHaveLength(2);
  });

  it("is refused when the food on screen is not the one it has, or when the link is not from the name", async () => {
    await send(FARINA);
    const [farina, zucchero] = [await idOf("farina-00"), await idOf("zucchero")];
    // Without saying from which food, or from another one.
    for (const late of [await decide(null), await correct(zucchero, null)]) {
      expect(late.status).toBe(409);
      expect(late.json.error).toMatchObject({ code: "VERSION_CONFLICT", retryable: true });
    }
    expect(await linkOf()).toEqual(["farina-00"]);
    expect((await decide(null, "p1", await ctx.account(), { expectedIngredientId: farina })).status).toBe(403);
    // The caller's own choice.
    await send({ ...FARINA, ingredientKey: "farina-00" });
    expect((await correct(farina, null)).status).toBe(409);
    // In doubt by now: it is in the queue, not in this list.
    await send({ ...DOUBT, externalId: "p2" });
    expect((await correct(farina, null, "p2")).status).toBe(409);
    expect([await linkOf(), await markOf("p2")]).toEqual([["farina-00"], { by: "auto", outcome: "doubt" }]);
  });
});

describe("the nightly job", () => {
  const audits = () => ctx.db.select().from(s.auditEvents).where(eq(s.auditEvents.action, RELINK_PRODUCTS_AUDIT_ACTION));
  const NEW = { name: "Kwarzolo bianco 500 g" };

  it("links what the catalogue has learnt, moves and removes only its own links, and counts first", async () => {
    await ctx.db.delete(s.ingredients).where(eq(s.ingredients.key, "kwarzolo-bianco"));
    // Loaded before this existed: no link, nothing recorded.
    await send(NEW, { ...DOUBT, externalId: "p2" });
    await ctx.db.update(s.products).set({ attributes: {} }).where(eq(s.products.externalId, "p1"));
    const food = await newFood("kwarzolo-bianco", "kwarzolo bianco");

    const trial = await relinkProducts(ctx.db);
    expect(trial).toEqual({ products: 2, linked: 1, moved: 0, unlinked: 0, unchanged: 1, doubtful: 1 });
    expect(await linkOf()).toEqual([]);
    expect(await audits()).toHaveLength(0);

    // One product per page: the pages go on to the end.
    expect(await relinkProducts(ctx.db, { apply: true, pageSize: 1 })).toEqual(trial);
    expect(await linkOf()).toEqual(["kwarzolo-bianco"]);
    expect(await audits()).toMatchObject([{ diff: { linked: [{ product: (await productRow()).id, ingredient: food }], moved: [], unlinked: [] } }]);
    expect(await relinkProducts(ctx.db, { apply: true })).toMatchObject({ linked: 0, unchanged: 2 });
    expect(await audits()).toHaveLength(1);

    // The name now belongs to another food, then to none.
    await ctx.db.update(s.ingredients).set({ canonicalName: "fenduglio" }).where(eq(s.ingredients.id, food));
    const second = await newFood("kwarzolo-bianco-2", "kwarzolo bianco");
    expect(await relinkProducts(ctx.db, { apply: true })).toMatchObject({ moved: 1 });
    expect(await linkOf()).toEqual(["kwarzolo-bianco-2"]);
    await ctx.db.update(s.ingredients).set({ canonicalName: "tramosco" }).where(eq(s.ingredients.id, second));
    expect(await relinkProducts(ctx.db, { apply: true })).toMatchObject({ unlinked: 1 });
    expect(await linkOf()).toEqual([]);
    await ctx.db.delete(s.ingredients).where(sql`${s.ingredients.key} like 'kwarzolo%'`);
  });

  it("a merge moves an automatic link without making it anyone's choice", async () => {
    await ctx.db.delete(s.ingredients).where(eq(s.ingredients.key, "kwarzolo-bianco"));
    const from = await newFood("kwarzolo-bianco", "kwarzolo bianco");
    await send(NEW);
    await ctx.db.update(s.ingredients).set({ status: "merged", mergedIntoId: await idOf("farina-00") }).where(eq(s.ingredients.id, from));
    const res = await send(NEW);
    // The old name is not a synonym of the food it went into here: not sure any more.
    expect(res.autoMatched).toEqual([]);
    expect(await linkOf()).toEqual([]);
    await ctx.db.delete(s.ingredients).where(eq(s.ingredients.id, from));
  });

  it("leaves a product someone is writing for the next run, without waiting", async () => {
    await send({ ...DOUBT, externalId: "p1" }, { ...DOUBT, externalId: "p2" });
    await ctx.db.transaction(async (tx) => {
      await tx.select({ id: s.products.id }).from(s.products).where(eq(s.products.externalId, "p1")).for("update");
      expect(await relinkProducts(ctx.db, { apply: true })).toMatchObject({ products: 1 });
    });
  });

  it("runs with the recipes', in the mode the box is set to", async () => {
    await send(FARINA);
    await ctx.db.execute(sql`delete from product_matches where product_id = ${(await productRow()).id}`);
    const run = (mode: "off" | "count" | "apply") => relinkHandler({ db: ctx.db, config: { CATALOG_RELINK: mode } }).run({ id: "x" } as never, {} as never);
    await run("off");
    await run("count");
    expect(await linkOf()).toEqual([]);
    await run("apply");
    expect(await linkOf()).toEqual(["farina-00"]);
  });
});
