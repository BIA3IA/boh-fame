import { type Department, SalesContext, StoreDepartments, StoreProducts, StoreSuggestions } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { zonedDate, zonedHour } from "@boh/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { latestObservations } from "../src/pricing/visibility.ts";
import { Client, createTestContext } from "./harness.ts";

/** The page of a store: departments, search and pages, foods only. Synthetic rows only. */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let owner: Client;
let other: Client;
let ownerId: string;
let store: string;
let provider: string;
let food: Record<string, string>;
const guest = () => new Client(ctx.app);

interface Row {
  name: string;
  brand?: string;
  foods?: string[];
  status?: "approved" | "candidate" | "rejected";
  matchOwner?: string;
  owner?: string;
  priced?: boolean;
  offerOnly?: boolean;
}

async function addProducts(rows: Row[], contextId = store): Promise<string[]> {
  const products = await ctx.db
    .insert(s.products)
    .values(
      rows.map((r) => ({
        name: r.name,
        brand: r.brand ?? null,
        packageLabel: "500 g",
        usableQuantity: "500",
        usableUnit: "g" as const,
        providerId: r.owner ? null : provider,
        scope: r.owner ? ("private" as const) : ("public" as const),
        ownerPrincipalId: r.owner ?? null,
      })),
    )
    .returning({ id: s.products.id });
  const matches = rows.flatMap((r, i) =>
    (r.foods ?? []).map((ingredientId) => {
      const mine = r.matchOwner ?? r.owner ?? null;
      return { productId: products[i]!.id, ingredientId, status: r.status ?? "approved", scope: mine ? ("private" as const) : ("public" as const), ownerPrincipalId: mine };
    }),
  );
  if (matches.length) await ctx.db.insert(s.productMatches).values(matches);
  const prices = rows.flatMap((r, i) =>
    r.priced === false
      ? []
      : [
          {
            productId: products[i]!.id,
            contextId,
            priceCents: 100 + i,
            usableQuantity: "500",
            usableUnit: "g" as const,
            observedAt: new Date(Date.now() - 3_600_000),
            observedAtPrecision: "instant" as const,
            sourceType: r.owner ? ("manual" as const) : ("provider" as const),
            providerId: r.owner ? null : provider,
            ownerPrincipalId: r.owner ?? null,
            provenance: r.offerOnly ? { priceRole: "offer_only" } : null,
          },
        ],
  );
  if (prices.length) await ctx.db.insert(s.priceObservations).values(prices);
  return products.map((p) => p.id);
}

async function departments(c: Client, id = store) {
  const r = await c.req("GET", `/sales-contexts/${id}/departments`);
  expect(r.status).toBe(200);
  return StoreDepartments.parse(r.json);
}
async function page(c: Client, query = "", id = store) {
  const r = await c.req("GET", `/sales-contexts/${id}/products${query}`);
  expect(r.status).toBe(200);
  return StoreProducts.parse(r.json);
}
const names = async (c: Client, query = "", id = store) => (await page(c, query, id)).items.map((i) => i.name);
const countOf = (d: StoreDepartments, department: Department) => d.departments.find((x) => x.department === department)?.count ?? 0;

async function newStore(ownerPrincipalId: string | null = null): Promise<string> {
  const [row] = await ctx.db
    .insert(s.salesContexts)
    .values({ providerId: provider, area: "Zona di prova", channel: "physical", fulfillment: "in_store", scope: ownerPrincipalId ? "private" : "public", ownerPrincipalId, dataMode: "provider" })
    .returning({ id: s.salesContexts.id });
  return row!.id;
}

beforeAll(async () => {
  ctx = await createTestContext();
  owner = await ctx.account();
  other = await ctx.account();
  ownerId = (await owner.req("GET", "/me")).json.principalId;
  provider = (await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "ingest")))[0]!.id;
  const rows = await ctx.db
    .select({ id: s.ingredients.id, key: s.ingredients.key })
    .from(s.ingredients)
    .where(inArray(s.ingredients.key, ["spaghetti", "zucchina", "uovo", "burro", "basilico", "patata", "tonno-fresco", "cioccolato-latte", "farina-riso"]));
  food = Object.fromEntries(rows.map((r) => [r.key, r.id]));
  const [secret, merged] = await ctx.db
    .insert(s.ingredients)
    .values([
      { key: "priv-zz-segreto", canonicalName: "zz segreto", department: "bevande", status: "pending", ownerPrincipalId: ownerId },
      { key: "zz-zucchetta", canonicalName: "zz zucchetta", department: "altro", status: "merged", mergedIntoId: food.zucchina! },
    ])
    .returning({ id: s.ingredients.id });
  food.secret = secret!.id;
  food.merged = merged!.id;
  store = await newStore();
  await addProducts([
    ...Array.from({ length: 45 }, (_, i) => ({ name: `Spaghetti di prova ${String(i).padStart(2, "0")}`, brand: "Marca Finta", foods: [food.spaghetti!] })),
    // The same name and size: only the id tells them apart.
    ...Array.from({ length: 4 }, () => ({ name: "Vermicellini gemelli", foods: [food.spaghetti!] })),
    { name: "Zucchine chiare", foods: [food.zucchina!] },
    { name: "Ortaggio unito", foods: [food.merged!] },
    { name: "Burro e basilico", foods: [food.burro!, food.basilico!] },
    { name: "Adesivo in pasta per protesi" },
    { name: "Lampadina LED al burro" },
    { name: "Uova proposte", foods: [food.uovo!], status: "candidate" },
    { name: "Uova rifiutate", foods: [food.uovo!], status: "rejected" },
    { name: "Uova senza prezzo", foods: [food.uovo!], priced: false },
    { name: "Uova solo in offerta", foods: [food.uovo!], offerOnly: true },
    { name: "Abbinato da un altro", foods: [food.uovo!], matchOwner: ownerId },
    { name: "Bibita segreta", foods: [food.secret!] },
    { name: "Mio formaggio", foods: [food.burro!], owner: ownerId },
  ]);
});
afterAll(async () => {
  await ctx.dispose();
});

describe("GET /sales-contexts/:id/departments", () => {
  it("counts only the foods the caller can see, in the order of the shopping list, without zeros", async () => {
    for (const c of [guest(), other]) {
      expect(await departments(c)).toEqual({
        departments: [
          { department: "ortofrutta", count: 3 }, // zucchine, the merged one, and butter with basil once
          { department: "dispensa", count: 49 },
        ],
        total: 52,
      });
    }
  });

  it("adds the caller's own products, matches and foods, for them only", async () => {
    const mine = await departments(owner);
    expect(mine.total).toBe(55);
    expect([countOf(mine, "latticini_uova"), countOf(mine, "bevande")]).toEqual([2, 1]);
  });

  it("the count of the store is the same number, in the page and in the list", async () => {
    for (const [c, n] of [[guest(), 52], [owner, 55]] as const) {
      expect(SalesContext.parse((await c.req("GET", `/sales-contexts/${store}`)).json).coverage!.pricedProducts).toBe(n);
      const list = (await c.req("GET", "/sales-contexts")).json.items as SalesContext[];
      expect(list.find((x) => x.id === store)!.coverage!.pricedProducts).toBe(n);
    }
    const alfa = (await guest().req("GET", `/sales-contexts/${DEMO_IDS.contextAlfa}`)).json as SalesContext;
    const demo = await departments(guest(), DEMO_IDS.contextAlfa);
    expect(demo.total).toBeGreaterThan(30);
    expect(alfa.coverage!.pricedProducts).toBe(demo.total);
  });

  it("a store with products and no matches says nothing", async () => {
    const empty = await newStore();
    await addProducts([{ name: "Tappetino per animali" }, { name: "Pasta senza abbinamento" }], empty);
    expect(await departments(guest(), empty)).toEqual({ departments: [], total: 0 });
    expect(await page(guest(), "?q=pasta", empty)).toEqual({ items: [], total: 0, nextCursor: null });
    expect(((await guest().req("GET", `/sales-contexts/${empty}`)).json as SalesContext).coverage).toEqual({ pricedProducts: 0, lastObservedAt: null });
  });
});

describe("GET /sales-contexts/:id/products", () => {
  it("pages through a department once each, in a stable order, with the whole total", async () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const p: StoreProducts = await page(guest(), `?department=dispensa${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(p.total).toBe(49);
      sizes.push(p.items.length);
      seen.push(...p.items.map((i) => i.id));
      cursor = p.nextCursor;
    } while (cursor);
    expect(sizes).toEqual([20, 20, 9]);
    expect(new Set(seen).size).toBe(49);
    // A page that ends between two twins loses neither.
    const twins = await page(guest(), "?q=gemelli&limit=2");
    const rest = await page(guest(), `?q=gemelli&limit=2&cursor=${encodeURIComponent(twins.nextCursor!)}`);
    expect(new Set([...twins.items, ...rest.items].map((i) => i.id)).size).toBe(4);
    expect(rest.nextCursor).toBeNull();
  });

  it("a product is in the first of its departments only, with its price and package", async () => {
    const p = await page(guest(), "?department=ortofrutta");
    expect(p.items.map((i) => i.name)).toEqual(["Burro e basilico", "Ortaggio unito", "Zucchine chiare"]);
    expect(p.items[0]).toMatchObject({ packageLabel: "500 g", observation: { price: { currency: "EUR" }, attribution: { providerKey: "ingest" } } });
    expect((await page(guest(), "?department=latticini_uova")).items).toEqual([]);
  });

  it("finds by the name of the food, of its family and its synonyms, never what is not a food", async () => {
    const pasta = await page(guest(), "?q=pasta");
    expect(pasta.total).toBe(49);
    expect(pasta.items.every((i) => /spaghetti|vermicellini/i.test(i.name))).toBe(true);
    expect(await names(guest(), "?q=spaghettini")).toHaveLength(20);
    expect(await names(guest(), "?q=zucchine")).toEqual(["Ortaggio unito", "Zucchine chiare"]);
    expect((await page(guest(), "?q=marca%20finta")).total).toBe(45);
    for (const q of ["adesivo", "lampadina", "uova", "%25", "_"]) expect(await names(guest(), `?q=${q}`), q).toEqual([]);
  });

  it("a synonym that only describes a food doesn't name it: «patate a pasta gialla» are not pasta", async () => {
    const shop = await newStore();
    await addProducts(
      [
        { name: "Patate a pasta gialla 1,5 kg", foods: [food.patata!] },
        { name: "Tuberi novelli", foods: [food.patata!] },
        { name: "Vermicellini", foods: [food.spaghetti!] },
      ],
      shop,
    );
    const [described] = await ctx.db
      .select()
      .from(s.ingredientAliases)
      .where(and(eq(s.ingredientAliases.ingredientId, food.patata!), eq(s.ingredientAliases.aliasNormalized, "patate a pasta gialla")));
    expect(described).toBeDefined();
    expect(await names(guest(), "?q=pasta", shop)).toEqual(["Vermicellini"]);
    expect(await names(guest(), "?q=patate", shop)).toEqual(["Patate a pasta gialla 1,5 kg", "Tuberi novelli"]);
    // Written whole, or with a word that names the food, it is what they want.
    for (const q of ["patate a pasta gialla", "pasta gialla", "gialla patate"]) {
      expect(await names(guest(), `?q=${encodeURIComponent(q)}`, shop), q).toContain("Patate a pasta gialla 1,5 kg");
    }
  });

  it("neither a flavour nor what a food is made from names it, a cut does", async () => {
    const shop = await newStore();
    await addProducts(
      [
        { name: "Tavoletta finta", foods: [food["cioccolato-latte"]!] },
        { name: "Farina finissima di riso", foods: [food["farina-riso"]!] },
        { name: "Trancio di tonno", foods: [food["tonno-fresco"]!] },
      ],
      shop,
    );
    for (const q of ["latte", "riso"]) expect(await names(guest(), `?q=${q}`, shop), q).toEqual([]);
    expect(await names(guest(), "?q=cioccolato", shop)).toEqual(["Tavoletta finta"]);
    expect(await names(guest(), "?q=farina%20riso", shop)).toEqual(["Farina finissima di riso"]);
    expect(await names(guest(), "?q=tonno", shop)).toEqual(["Trancio di tonno"]);
  });

  it("accents, apostrophes and capitals don't count, and the words can be in name, brand or food", async () => {
    const shop = await newStore();
    await addProducts(
      [
        { name: "CAFFE' MACINATO", foods: [food.burro!] },
        { name: "Caffè in grani", foods: [food.burro!] },
        { name: "Vermicellini n. 5", brand: "Pastificio Inventato", foods: [food.spaghetti!] },
      ],
      shop,
    );
    for (const q of ["caffe", "caffè", "CAFFE'", "caffe\u0300"]) expect(await names(guest(), `?q=${encodeURIComponent(q)}`, shop), q).toHaveLength(2);
    for (const q of ["spaghetti inventato", "inventato vermicellini", "spaghetti pastificio 5"]) {
      expect(await names(guest(), `?q=${encodeURIComponent(q)}`, shop), q).toEqual(["Vermicellini n. 5"]);
    }
    expect(await names(guest(), "?q=spaghetti%20altramarca", shop)).toEqual([]);
  });

  it("private products, matches and foods are found only by their owner", async () => {
    for (const [q, name] of [["formaggio", "Mio formaggio"], ["segret", "Bibita segreta"], ["zz%20segreto", "Bibita segreta"], ["abbinato", "Abbinato da un altro"]] as const) {
      expect(await names(owner, `?q=${q}`), q).toEqual([name]);
      for (const c of [other, guest()]) expect(await page(c, `?q=${q}`), q).toEqual({ items: [], total: 0, nextCursor: null });
    }
  });

  it("422 for a wrong department, size or cursor", async () => {
    const bad = (v: unknown) => encodeURIComponent(Buffer.from(JSON.stringify(v)).toString("base64url"));
    for (const q of ["department=giocattoli", "limit=0", "limit=51", "cursor=ciao", "q=%00", "q=a%00b", `cursor=${bad(["a", "1", "x"])}`, `cursor=${bad(["a", "NaN", store])}`, `cursor=${bad(["a", 1, store])}`]) {
      expect((await guest().req("GET", `/sales-contexts/${store}/products?${q}`)).status, q).toBe(422);
    }
  });
});

describe("GET /sales-contexts/:id/suggestions", () => {
  const suggest = async (c: Client, q: string, id = store) => {
    const r = await c.req("GET", `/sales-contexts/${id}/suggestions?q=${encodeURIComponent(q)}`);
    expect(r.status, q).toBe(200);
    return StoreSuggestions.parse(r.json).items;
  };

  it("finds what is not a food too, the closest name first, with department and price", async () => {
    const shop = await newStore();
    await addProducts(
      [
        { name: "Portauovo e bicchieri assortiti" },
        { name: "Bicchieri di carta colorati grandi" },
        { name: "Bicchieri di carta" },
        { name: "Vermicellini", foods: [food.spaghetti!] },
        { name: "Bicchieri senza prezzo", priced: false },
      ],
      shop,
    );
    const glasses = await suggest(guest(), "bicchieri", shop);
    expect(glasses.map((i) => i.name)).toEqual(["Bicchieri di carta", "Bicchieri di carta colorati grandi", "Portauovo e bicchieri assortiti"]);
    expect(glasses[0]).toMatchObject({ department: "altro", packageLabel: "500 g", observation: { price: { amountCents: 102 } } });
    // By the name of its food, as on the page of the store.
    expect((await suggest(guest(), "spaghetti", shop)).map((i) => [i.name, i.department])).toEqual([["Vermicellini", "dispensa"]]);
    expect(await suggest(guest(), "!!", shop)).toEqual([]);
  });

  it("brings a few, and private things only to their owner", async () => {
    expect(await suggest(guest(), "spaghetti")).toHaveLength(12);
    expect((await suggest(owner, "formaggio")).map((i) => i.name)).toEqual(["Mio formaggio"]);
    for (const c of [other, guest()]) expect(await suggest(c, "formaggio")).toEqual([]);
    // The product is everybody's, the food it was linked to is not.
    for (const c of [other, guest()]) expect((await suggest(c, "bibita segreta")).map((i) => i.department)).toEqual(["altro"]);
    expect((await suggest(owner, "bibita segreta")).map((i) => i.department)).toEqual(["bevande"]);
    expect(await suggest(other, "zz segreto")).toEqual([]);
  });

  it("422 without two letters or with a NUL", async () => {
    for (const q of ["", "?q=a", "?q=a%00b", `?q=${"a".repeat(81)}`]) expect((await guest().req("GET", `/sales-contexts/${store}/suggestions${q}`)).status, q).toBe(422);
  });
});

it("a foreign, unknown or malformed store is a 404 for every read", async () => {
  const mine = await newStore(ownerId);
  await addProducts([{ name: "Riservato", foods: [food.burro!] }], mine);
  expect((await departments(owner, mine)).total).toBe(1);
  for (const id of [mine, "00000000-0000-4000-8000-000000000000", "non-un-id"]) {
    for (const read of ["departments", "products", "suggestions?q=riservato"]) {
      expect((await other.req("GET", `/sales-contexts/${id}/${read}`)).status, `${id} ${read}`).toBe(404);
      expect((await guest().req("GET", `/sales-contexts/${id}/${read}`)).status, `${id} ${read}`).toBe(404);
    }
  }
});

it("GET /products still finds a product without a match, for who links prices", async () => {
  const r = await guest().req("GET", `/products?contextId=${store}&q=lampadina`);
  expect((r.json.items as Array<{ name: string }>).map((i) => i.name)).toEqual(["Lampadina LED al burro"]);
});

it("a NUL in the other searches is a 422 too", async () => {
  expect((await guest().req("GET", `/products?contextId=${store}&q=%00`)).status).toBe(422);
  expect((await guest().req("GET", "/sales-contexts?q=a%00b")).status).toBe(422);
});

describe("one's own price of the day", () => {
  it("wins over the catalogue's of the same day for its owner only, in the page and in a quote; a later day wins again", async () => {
    const shop = await newStore();
    const [id] = await addProducts([{ name: "Burro del giorno", foods: [food.burro!], priced: false }], shop);
    const today = zonedDate(new Date());
    const noon = zonedHour(today, 0).getTime() + 60_000;
    const catalogue = (priceCents: number, observedAt: Date) => ({
      productId: id!, contextId: shop, priceCents, usableQuantity: "500", usableUnit: "g" as const, observedAt, observedAtPrecision: "instant" as const,
      fetchedAt: observedAt, sourceType: "provider" as const, providerId: provider, availability: "available" as const,
    });
    await ctx.db.insert(s.priceObservations).values(catalogue(300, new Date(noon)));
    const save = (priceCents: number) => owner.req("POST", "/price-observations/manual", { contextId: shop, productId: id, priceCents, observedOn: today, availability: "available" });
    expect((await save(250)).status).toBe(201);
    const again = await save(240);
    expect(again.json.product.observation.price.amountCents).toBe(240);
    const cents = async (c: Client) => (await page(c, "", shop)).items[0]!.observation!.price.amountCents;
    expect([await cents(owner), await cents(other), await cents(guest())]).toEqual([240, 300, 300]);
    // What a quote reads (`loadPriceData` in quote-service.ts).
    const latest = async (who: string | null) => (await latestObservations(ctx.db, shop, [id!], who)).get(id!)!.priceCents;
    expect([await latest(ownerId), await latest(null)]).toEqual([240, 300]);
    await ctx.db.insert(s.priceObservations).values(catalogue(310, new Date(noon + 86_400_000)));
    expect(await cents(owner)).toBe(310);
  });
});

/** docs/decisions.md, «I prezzi letti dai siti delle catene solo a chi ha un account». */
describe("a source for accounts only", () => {
  const flag = (on: boolean) =>
    ctx.db
      .update(s.priceProviders)
      .set({ policy: on ? sql`${s.priceProviders.policy} || '{"accountOnly": true}'::jsonb` : sql`${s.priceProviders.policy} - 'accountOnly'` })
      .where(eq(s.priceProviders.id, provider));
  const signedGuest = async () => {
    const c = guest();
    await c.guest();
    return c;
  };

  it("its store answers 404 to a guest on every read, and is not in the list", async () => {
    await flag(true);
    try {
      for (const c of [guest(), await signedGuest()]) {
        for (const read of ["", "/departments", "/products", "/products?department=dispensa", "/products?q=spaghetti"]) {
          expect((await c.req("GET", `/sales-contexts/${store}${read}`)).status, read).toBe(404);
        }
        const list = (await c.req("GET", "/sales-contexts")).json.items as SalesContext[];
        expect(list.some((x) => x.id === store)).toBe(false);
      }
      expect((await departments(other)).total).toBe(52);
      expect((await page(other, "?q=spaghetti")).total).toBe(49);
    } finally {
      await flag(false);
    }
  });

  it("its products and its prices inside an open store are in no list, search or number of a guest", async () => {
    const shop = await newStore();
    const [, foreignPrice, foreignProduct] = await addProducts(
      [
        { name: "Burro della fonte", foods: [food.burro!] },
        { name: "Burro col prezzo della fonte", foods: [food.burro!] },
        { name: "Burro prodotto della fonte", foods: [food.burro!] },
        { name: "Burro aperto", foods: [food.burro!] },
      ],
      shop,
    );
    const open = (await ctx.db.select({ id: s.products.id }).from(s.products).where(eq(s.products.name, "Burro aperto")))[0]!.id;
    await ctx.db.update(s.salesContexts).set({ providerId: null }).where(eq(s.salesContexts.id, shop));
    await ctx.db.update(s.products).set({ providerId: null }).where(inArray(s.products.id, [foreignPrice!, open]));
    await ctx.db.update(s.priceObservations).set({ providerId: null }).where(inArray(s.priceObservations.productId, [foreignProduct!, open]));
    // The open food also has a newer price of the source: a guest reads the one they may see, with its date.
    const newer = new Date(Date.now() - 60_000);
    await ctx.db.insert(s.priceObservations).values({
      productId: open, contextId: shop, priceCents: 999, usableQuantity: "500", usableUnit: "g", observedAt: newer, observedAtPrecision: "instant", sourceType: "provider", providerId: provider,
    });
    const seen = async (c: Client) => {
      const all = await page(c, "", shop);
      const coverage = (x: SalesContext | undefined) => x!.coverage!;
      const one = coverage((await c.req("GET", `/sales-contexts/${shop}`)).json as SalesContext);
      const listed = coverage(((await c.req("GET", "/sales-contexts")).json.items as SalesContext[]).find((x) => x.id === shop));
      expect(listed).toEqual(one);
      return {
        names: all.items.map((i) => i.name),
        total: all.total,
        search: (await page(c, "?q=burro", shop)).total,
        departments: await departments(c, shop),
        counted: one.pricedProducts,
        newest: one.lastObservedAt === newer.toISOString(),
        price: all.items.find((i) => i.name === "Burro aperto")!.observation!.price.amountCents,
      };
    };
    const only = (n: number) => ({ total: n, search: n, counted: n, departments: { departments: [{ department: "latticini_uova", count: n }], total: n } });
    await flag(true);
    try {
      for (const c of [guest(), await signedGuest()]) {
        expect(await seen(c)).toEqual({ names: ["Burro aperto"], ...only(1), newest: false, price: 103 });
      }
      expect(await seen(other)).toMatchObject({ ...only(4), newest: true, price: 999 });
    } finally {
      await flag(false);
    }
  });
});
