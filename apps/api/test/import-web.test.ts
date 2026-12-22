import { ANY_SITE_SOURCE_KEY, type ImportBatch, type RecipeDetail, type RecipeDraft } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createImportWorker } from "../src/import/runtime.ts";
import type { Resolver, Transport } from "../src/import/safe-fetch.ts";
import type { JobWorker } from "../src/jobs/worker.ts";
import { type Client, createTestContext } from "./harness.ts";

/** «Altri siti» (docs/sources.md#web): a synthetic web, a real database, no network. */

const SITE = "https://www.cucina-di-prova.it";
type Route = { status: number; body?: string; headers?: Record<string, string> };
const web = new Map<string, Route>();
const dns = new Map<string, string>();
const fetched: string[] = [];
const resolver: Resolver = async (host) => [{ address: dns.get(host) ?? "93.184.215.14", family: 4 }];
const transport: Transport = async ({ url }) => {
  fetched.push(url.href);
  const r = web.get(url.href) ?? { status: 404 };
  return {
    status: r.status,
    headers: { "content-type": url.pathname === "/robots.txt" ? "text/plain" : "text/html; charset=utf-8", ...r.headers },
    body: (async function* () {
      yield Buffer.from(r.body ?? "");
    })(),
    dispose: () => {},
  };
};
const page = (name: string, canonical?: string) =>
  `<html><head>${canonical ? `<link rel="canonical" href="${canonical}">` : ""}<script type="application/ld+json">${JSON.stringify({
    "@type": "Recipe",
    name,
    author: "Cuoca Finta",
    recipeYield: "4 persone",
    recipeCategory: "Dolci",
    recipeIngredient: ["3 uova", "200 g di farina"],
    recipeInstructions: ["Mescolate.", "Infornate."],
  })}</script></head></html>`;

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let worker: JobWorker;
let clock: Date;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  clock = new Date(Date.now() + 1_000);
  worker = createImportWorker({ db: ctx.db, config: ctx.config, now: () => clock, resolver, transport });
});
afterAll(async () => ctx?.dispose());
beforeEach(() => {
  fetched.length = 0;
  // Past the pace of every site.
  clock = new Date(clock.getTime() + 61_000);
});

const start = async (c: Client, urls: string[]) => (await c.req("POST", "/recipe-imports", { urls })).json as ImportBatch;
async function importOne(c: Client, url: string) {
  const b = await start(c, [url]);
  await worker.drain();
  return ((await c.req("GET", `/recipe-imports/${b.id}`)).json as ImportBatch).items[0]!;
}

describe("a recipe from a site that is not in the registry", () => {
  it("is read after robots.txt, saved, and public at once with the site's name", async () => {
    const url = `${SITE}/torta`;
    web.set(url, { status: 200, body: page("Torta di prova") });
    const c = await ctx.account();
    // An old http link is opened over https.
    const item = await importOne(c, `http://www.cucina-di-prova.it/torta?utm_source=x`);
    expect(fetched).toEqual([`${SITE}/robots.txt`, url]);
    expect(item).toMatchObject({ status: "ready", url, sourceName: "cucina-di-prova.it" });
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft).toMatchObject({ sourceName: "cucina-di-prova.it" });
    const saved = await c.req("POST", `/recipe-drafts/${item.draftId}/commit`, { expectedVersion: draft.version, recipe: draft.recipe });
    expect(saved.status).toBe(201);

    const other = await ctx.account();
    const seen = await other.req("GET", `/recipes/${saved.json.recipeId}`);
    expect(seen.status).toBe(200);
    expect((seen.json as RecipeDetail).attribution).toMatchObject({ sourceKey: ANY_SITE_SOURCE_KEY, sourceName: "cucina-di-prova.it", url });
    // Read once for everybody: the second person finds it there.
    fetched.length = 0;
    expect(await other.req("POST", "/recipe-imports", { urls: [url] })).toMatchObject({ status: 409, json: { error: { code: "DUPLICATE_RECIPE" } } });
    expect(fetched).toEqual([]);
  });

  it("does not take the address of another site, nor the home page", async () => {
    const c = await ctx.account();
    for (const [path, canonical, expected] of [
      ["/furba", "https://www.altro-sito.it/famosa", `${SITE}/furba`],
      ["/pigra", `${SITE}/`, `${SITE}/pigra`],
      ["/amp/buona", "https://cucina-di-prova.it/buona", "https://cucina-di-prova.it/buona"],
    ] as const) {
      web.set(`${SITE}${path}`, { status: 200, body: page(`Ricetta ${path}`, canonical) });
      const item = await importOne(c, `${SITE}${path}`);
      const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
      expect(draft.canonicalUrl).toBe(expected);
    }
  });

  it("the same path on two sites is two recipes", async () => {
    const c = await ctx.account();
    const saved: string[] = [];
    for (const site of ["https://uno.prova-una.it", "https://due.prova-due.it"]) {
      web.set(`${site}/tiramisu`, { status: 200, body: page(`Tiramisù di ${site}`) });
      const item = await importOne(c, `${site}/tiramisu`);
      const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
      const res = await c.req("POST", `/recipe-drafts/${item.draftId}/commit`, { expectedVersion: draft.version, recipe: draft.recipe });
      expect(res.status).toBe(201);
      saved.push(res.json.recipeId);
    }
    expect(new Set(saved).size).toBe(2);
  });

  it("an address too long once encoded is refused, never cut", async () => {
    const c = await ctx.account();
    web.set(`${SITE}/corta`, { status: 200, body: page("Torta corta", `${SITE}/${"è".repeat(600)}`) });
    const item = await importOne(c, `${SITE}/corta`);
    expect((await c.req("GET", `/recipe-drafts/${item.draftId}`)).json).toMatchObject({ canonicalUrl: `${SITE}/corta` });
    fetched.length = 0;
    const b = await start(c, [`${SITE}/${"è".repeat(600)}`, `${SITE}/corta2`]);
    expect(b.items[0]).toMatchObject({ status: "failed", errorCode: "VALIDATION_FAILED" });
    await worker.drain();
  });

  it("follows a redirect one address at a time, each after its robots.txt", async () => {
    const c = await ctx.account();
    web.set("https://vecchio.sito-vecchio.it/torta", { status: 301, headers: { location: "http://nuovo.sito-nuovo.it/torta" } });
    web.set("https://nuovo.sito-nuovo.it/torta", { status: 200, body: page("Torta spostata") });
    const item = await importOne(c, "https://vecchio.sito-vecchio.it/torta");
    expect(item.status).toBe("ready");
    expect(fetched).toEqual(["https://vecchio.sito-vecchio.it/robots.txt", "https://vecchio.sito-vecchio.it/torta", "https://nuovo.sito-nuovo.it/robots.txt", "https://nuovo.sito-nuovo.it/torta"]);
    web.set(`${SITE}/giro`, { status: 302, headers: { location: `${SITE}/giro` } });
    expect(await importOne(c, `${SITE}/giro`)).toMatchObject({ status: "failed", errorCode: "FETCH_BLOCKED" });
    expect(fetched.filter((u) => u.endsWith("/giro"))).toHaveLength(4);
  });

  it("respects robots.txt, also after a redirect, and offers to keep the link", async () => {
    web.set("https://chiuso.example.it/robots.txt", { status: 200, body: "User-agent: *\nDisallow: /" });
    const c = await ctx.account();
    const item = await importOne(c, "https://chiuso.example.it/torta");
    expect(fetched).toEqual(["https://chiuso.example.it/robots.txt"]);
    expect(item).toMatchObject({ status: "failed", errorCode: "FETCH_BLOCKED", retryable: false });
    expect(item.message).toMatch(/chiede ai programmi/);
    const saved = await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "Torta chiusa" });
    expect(saved.status).toBe(201);
    expect(saved.json).toMatchObject({ siteName: "chiuso.example.it", url: "https://chiuso.example.it/torta" });

    web.set("https://aperto.example.it/torta", { status: 301, headers: { location: "https://chiuso.example.it/altra" } });
    web.set("https://chiuso.example.it/altra", { status: 200, body: page("Torta girata") });
    fetched.length = 0;
    expect(await importOne(c, "https://aperto.example.it/torta")).toMatchObject({ status: "failed", errorCode: "FETCH_BLOCKED" });
    expect(fetched).not.toContain("https://chiuso.example.it/altra");
  });

  it("never opens an address that is not public, a social network or a source with its own rules", async () => {
    const c = await ctx.account();
    dns.set("dentro.example.it", "10.0.0.5");
    expect(await importOne(c, "https://dentro.example.it/torta")).toMatchObject({ status: "failed", errorCode: "FETCH_BLOCKED" });
    expect(fetched).toEqual([]);
    for (const location of ["https://dentro.example.it/x", "https://ricette.giallozafferano.it/Torta.html", "https://www.instagram.com/p/x"]) {
      clock = new Date(clock.getTime() + 61_000);
      web.set(`${SITE}/porta`, { status: 302, headers: { location } });
      fetched.length = 0;
      expect(await importOne(c, `${SITE}/porta`)).toMatchObject({ status: "failed", errorCode: "FETCH_BLOCKED" });
      expect(fetched.filter((u) => !u.startsWith(SITE))).toEqual([]);
    }
    const refused = await start(c, ["https://127.0.0.1/x", "https://www.cucina-di-prova.it:8443/x", "https://io:segreta@www.cucina-di-prova.it/x"]);
    expect(refused.items.map((i) => i.errorCode)).toEqual(["FETCH_BLOCKED", "FETCH_BLOCKED", "FETCH_BLOCKED"]);
    expect((await c.req("POST", "/recipe-bookmarks", { importItemId: refused.items[0]!.id, title: "No" })).status).toBe(422);
  });

  it("each site has its own pace", async () => {
    const c = await ctx.account();
    const urls = Array.from({ length: 7 }, (_, i) => `https://${i % 2 ? "www" : "blog"}.sito-lento.it/${i}`).concat("https://altro-sito.it/1");
    for (const u of urls) web.set(u, { status: 200, body: page(`Ricetta ${u}`) });
    const b = await start(c, urls);
    await worker.drain();
    const { items } = (await c.req("GET", `/recipe-imports/${b.id}`)).json as ImportBatch;
    expect(items.map((i) => i.status)).toEqual([...Array<string>(6).fill("ready"), "queued", "ready"]);
  });

  it("is a site we do not read when «Altri siti» is off", async () => {
    await ctx.db.update(s.recipeSources).set({ status: "disabled" }).where(eq(s.recipeSources.key, ANY_SITE_SOURCE_KEY));
    try {
      const b = await start(await ctx.account(), [`${SITE}/spenta`]);
      expect(b.items[0]).toMatchObject({ status: "failed", errorCode: "UNSUPPORTED_SOURCE", sourceName: null });
    } finally {
      await ctx.db.update(s.recipeSources).set({ status: "enabled" }).where(eq(s.recipeSources.key, ANY_SITE_SOURCE_KEY));
    }
  });
});
