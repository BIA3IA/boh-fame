import { CATEGORY_REQUIRED_MESSAGE, type ImportBatch, ImportLimits, ImportToCheckList, type RecipeDetail, type RecipeDraft, type RecipeInput } from "@boh/contracts";
import { saveRecipeVersion, schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mergePrincipalInto } from "../src/auth/accounts.ts";
import { IMPORT_JOB_TYPE, processImportItem } from "../src/import/pipeline.ts";
import { SourceRateLimiter } from "../src/import/rate-limit.ts";
import { aiProviderFor } from "../src/ai/keys.ts";
import { createImportWorker } from "../src/import/runtime.ts";
import { type Resolver, SafeFetcher, type Transport } from "../src/import/safe-fetch.ts";
import { runRetention } from "../src/jobs/retention.ts";
import { restorableUntil } from "../src/import/discard.ts";
import type { JobWorker } from "../src/jobs/worker.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Import flow against a real database, with an in-memory "web" (synthetic pages
 * written for these tests) injected into the safe fetch client. No real network.
 */

const GZ = "https://ricette.giallozafferano.it";
const PUBLIC = "93.184.215.14";

interface FixtureRecipe {
  name: string;
  ingredients?: string[];
  steps?: string[];
  yield?: string;
  url?: string;
  /** recipeCategory; null leaves it out. */
  category?: string | null;
}
const recipePage = (r: FixtureRecipe | FixtureRecipe[]) =>
  `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify(
    (Array.isArray(r) ? r : [r]).map((x) => ({
      "@context": "https://schema.org",
      "@type": "Recipe",
      name: x.name,
      url: x.url,
      author: { "@type": "Person", name: "Autrice Finta" },
      image: "https://img.example.it/foto.jpg",
      recipeYield: x.yield ?? "4 persone",
      prepTime: "PT10M",
      cookTime: "PT20M",
      totalTime: "PT30M",
      recipeCategory: x.category === undefined ? "Primi piatti" : (x.category ?? undefined),
      recipeIngredient: x.ingredients ?? ["320 g di spaghetti", "2 spicchi d'aglio", "olio extravergine d'oliva q.b."],
      recipeInstructions: (x.steps ?? ["Cuocete la pasta.", "Condite."]).map((text) => ({ "@type": "HowToStep", text })),
    })),
  )}</script></head><body></body></html>`;

type Route = { status: number; body?: string; headers?: Record<string, string> };
const web = new Map<string, Route>();
const fetched: string[] = [];
/** Runs while a page is "on the wire" (e.g. the user signs in meanwhile). */
const duringFetch = new Map<string, () => Promise<void>>();
const dns = new Map<string, string>();
const resolver: Resolver = async (host) => [{ address: dns.get(host) ?? PUBLIC, family: 4 }];
const transport: Transport = async ({ url }) => {
  fetched.push(url.href);
  await duringFetch.get(url.href)?.();
  const r = web.get(url.href) ?? { status: 404 };
  const body = Buffer.from(r.body ?? "");
  return {
    status: r.status,
    headers: { "content-type": "text/html; charset=utf-8", ...r.headers },
    body: (async function* () {
      yield body;
    })(),
    dispose: () => {},
  };
};

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let clock = new Date();
let worker: JobWorker;
const now = () => clock;
const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

/** Runs jobs until none is pending, moving the clock past rate limits and backoffs. */
async function settle(rounds = 12) {
  for (let i = 0; i < rounds; i++) {
    await worker.drain();
    const [{ n } = { n: 0 }] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(s.jobs)
      .where(sql`${s.jobs.status} in ('queued', 'running')`);
    if (n === 0) return;
    advance(16 * 60_000);
  }
  throw new Error("jobs did not settle");
}

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  // Jobs get run_at = now() from the database; start the worker clock just after it.
  clock = new Date(Date.now() + 1_000);
  worker = createImportWorker({ db: ctx.db, config: ctx.config, now, resolver, transport });
});
afterAll(async () => {
  await ctx.dispose();
});
beforeEach(() => {
  fetched.length = 0;
});

/** Imports and own recipes need an account. */
async function newUser() {
  return ctx.account();
}

async function startImport(c: Client, urls: string[]) {
  const res = await c.req("POST", "/recipe-imports", { urls });
  expect(res.status).toBe(202);
  return res.json as ImportBatch;
}

async function batch(c: Client, id: string) {
  const res = await c.req("GET", `/recipe-imports/${id}`);
  expect(res.status).toBe(200);
  return res.json as ImportBatch;
}

async function commitDraft(c: Client, draftId: string, edit: (r: RecipeInput) => RecipeInput = (r) => r) {
  const draft = (await c.req("GET", `/recipe-drafts/${draftId}`)).json as RecipeDraft;
  return c.req("POST", `/recipe-drafts/${draftId}/commit`, { expectedVersion: draft.version, recipe: edit(draft.recipe as RecipeInput) });
}

describe("batch import with partial failures (AC-07)", () => {
  it("keeps the 3 successes and retries only the failed ones", async () => {
    web.set(`${GZ}/Ok-1.html`, { status: 200, body: recipePage({ name: "Pasta uno" }) });
    web.set(`${GZ}/Ok-2.html`, { status: 200, body: recipePage({ name: "Pasta due" }) });
    web.set(`${GZ}/Ok-3.html`, { status: 200, body: recipePage({ name: "Pasta tre" }) });
    web.set(`${GZ}/Sparita.html`, { status: 404 });
    web.set(`${GZ}/Lenta.html`, { status: 503 });
    const c = await newUser();
    const created = await startImport(c, [`${GZ}/Ok-1.html`, `${GZ}/Ok-2.html`, `${GZ}/Sparita.html`, `${GZ}/Ok-3.html`, `${GZ}/Lenta.html`]);
    expect(created.status).toBe("running");
    expect(created.items.map((i) => i.status)).toEqual(["queued", "queued", "queued", "queued", "queued"]);

    await settle();
    let b = await batch(c, created.id);
    expect(b.status).toBe("done");
    expect(b.counts).toMatchObject({ total: 5, ready: 3, failed: 2, pending: 0 });
    const byUrl = Object.fromEntries(b.items.map((i) => [i.url.replace(GZ, ""), i]));
    expect(byUrl["/Sparita.html"]).toMatchObject({ status: "failed", errorCode: "RECIPE_NOT_FOUND", retryable: false });
    expect(byUrl["/Lenta.html"]).toMatchObject({ status: "failed", errorCode: "DEPENDENCY_UNAVAILABLE", retryable: true });
    expect(byUrl["/Lenta.html"]!.message).not.toMatch(/503|SSRF|HTTP/);
    // Three attempts with backoff for the temporary failure, one for the others.
    expect(fetched.filter((u) => u.endsWith("/Lenta.html"))).toHaveLength(3);
    expect(fetched.filter((u) => u.endsWith("/Sparita.html"))).toHaveLength(1);
    expect(byUrl["/Ok-1.html"]).toMatchObject({ status: "ready", title: "Pasta uno", sourceName: "GialloZafferano" });
    const readyDrafts = b.items.filter((i) => i.status === "ready").map((i) => i.draftId);

    web.set(`${GZ}/Lenta.html`, { status: 200, body: recipePage({ name: "Pasta lenta" }) });
    fetched.length = 0;
    const retried = (await c.req("POST", `/recipe-imports/${created.id}/retry`, {})).json as ImportBatch;
    expect(retried.items.find((i) => i.url.endsWith("/Lenta.html"))!.status).toBe("queued");
    expect(retried.items.find((i) => i.url.endsWith("/Sparita.html"))!.status).toBe("failed");
    await settle();
    b = await batch(c, created.id);
    expect(b.counts).toMatchObject({ ready: 4, failed: 1 });
    // Successes were neither fetched again nor replaced.
    expect(fetched).toEqual([`${GZ}/Lenta.html`]);
    expect(b.items.filter((i) => i.status === "ready" && !i.url.endsWith("/Lenta.html")).map((i) => i.draftId)).toEqual(readyDrafts);
  });

  it("keeps one item per pasted line, in order: repeats read once, non-links and repeats included", async () => {
    web.set(`${GZ}/Doppia.html`, { status: 200, body: recipePage({ name: "Pasta doppia" }) });
    const c = await newUser();
    const lines = [`${GZ}/Doppia.html`, "non è un link", `${GZ}/Doppia.html#commenti`, "non è un link", `${GZ}/Doppia.html?utm_source=x`, "https://www.instagram.com/p/ricetta"];
    const b = await startImport(c, lines);
    expect(b.items.map((i) => [i.position, i.status, i.errorCode])).toEqual([
      [0, "queued", null],
      [1, "failed", "VALIDATION_FAILED"],
      [2, "duplicate", "DUPLICATE_IN_BATCH"],
      [3, "failed", "VALIDATION_FAILED"],
      [4, "duplicate", "DUPLICATE_IN_BATCH"],
      [5, "failed", "UNSUPPORTED_SOURCE"],
    ]);
    expect(b.items[2]).toMatchObject({ url: `${GZ}/Doppia.html`, message: "Questo link c'è già più su.", retryable: false, sourceName: "GialloZafferano" });
    expect(b.items[0]!.sourceRatePerMinute).toBeGreaterThan(0);
    expect(b.counts).toMatchObject({ total: 6, pending: 1, duplicate: 2, failed: 3 });
    await settle();
    // Read once; the repeats keep their own row, and a retry leaves them alone.
    expect(fetched.filter((u) => u.startsWith(`${GZ}/Doppia.html`))).toEqual([`${GZ}/Doppia.html`]);
    const retried = (await c.req("POST", `/recipe-imports/${b.id}/retry`, {})).json as ImportBatch;
    expect(retried.items.map((i) => i.status)).toEqual(["ready", "failed", "duplicate", "failed", "duplicate", "failed"]);
    expect(retried.counts).toMatchObject({ total: 6, ready: 1, duplicate: 2, failed: 3 });
  });

  it("marks a repeat of a page already in the catalog as repeated, the first as «già nel catalogo»", async () => {
    web.set(`${GZ}/Gia-pubblica.html`, { status: 200, body: recipePage({ name: "Pasta già pubblica" }) });
    const first = await newUser();
    const b1 = await startImport(first, [`${GZ}/Gia-pubblica.html`]);
    await settle();
    expect((await commitDraft(first, (await batch(first, b1.id)).items[0]!.draftId!)).status).toBe(201);
    const c = await newUser();
    const b = await startImport(c, [`${GZ}/Gia-pubblica.html`, `${GZ}/Gia-pubblica.html`]);
    expect(b.items.map((i) => i.errorCode)).toEqual(["DUPLICATE_RECIPE", "DUPLICATE_IN_BATCH"]);
    expect(b.items[0]!.recipeId).not.toBeNull();
    expect(b.items[1]!.recipeId).toBeNull();
  });

  it("refuses more than 20 pasted links", async () => {
    const c = await newUser();
    const many = Array.from({ length: 21 }, (_, i) => `${GZ}/R${i}.html`);
    const res = await c.req("POST", "/recipe-imports", { urls: many });
    expect(res.status).toBe(422);
  });
});

describe("dedupe and revisions (AC-08)", () => {
  it("does not duplicate the same URL in the same scope and adds a revision when the source changed", async () => {
    const url = `${GZ}/Dedupe.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Sugo semplice", ingredients: ["400 g di passata di pomodoro", "sale q.b."] }) });
    const c = await newUser();
    let b = await startImport(c, [url]);
    await settle();
    b = await batch(c, b.id);
    const commit = await commitDraft(c, b.items[0]!.draftId!);
    expect(commit.status).toBe(201);
    expect(commit.json.outcome).toBe("created");
    const recipeId = commit.json.recipeId as string;
    const v1 = (await c.req("GET", `/recipes/${recipeId}`)).json as RecipeDetail;

    // Same content again, even with tracking parameters: already there, no draft.
    b = await startImport(c, [`${url}?utm_medium=social`]);
    await settle();
    b = await batch(c, b.id);
    expect(b.items[0]).toMatchObject({ status: "duplicate", errorCode: "ALREADY_IMPORTED", recipeId, draftId: null });

    // The source changed: a draft that updates the existing recipe.
    web.set(url, { status: 200, body: recipePage({ name: "Sugo semplice", ingredients: ["500 g di passata di pomodoro", "sale q.b.", "basilico q.b."] }) });
    b = await startImport(c, [url]);
    await settle();
    b = await batch(c, b.id);
    expect(b.items[0]).toMatchObject({ status: "ready", updatesExisting: true });
    const revised = await commitDraft(c, b.items[0]!.draftId!);
    expect(revised.status).toBe(200);
    expect(revised.json).toMatchObject({ recipeId, outcome: "revised" });

    const recipes = await ctx.db.select().from(s.recipes).where(eq(s.recipes.canonicalUrl, url));
    expect(recipes).toHaveLength(1);
    const after = (await c.req("GET", `/recipes/${recipeId}`)).json as RecipeDetail;
    expect(after.versions.map((v) => v.revision)).toEqual([2, 1]);
    expect(after.ingredients).toHaveLength(3);
    // The old revision is untouched.
    const old = (await c.req("GET", `/recipes/${recipeId}/versions/${v1.currentVersion.id}`)).json as RecipeDetail;
    expect(old.ingredients.map((l) => l.rawText)).toEqual(v1.ingredients.map((l) => l.rawText));
    expect(old.ingredients[0]!.quantityMin).toBe("400");

    // Another person importing the same URL is sent to the public one (docs/decisions.md, 18/12/2026).
    const other = await newUser();
    const dup = await other.req("POST", "/recipe-imports", { urls: [url] });
    expect(dup.status).toBe(409);
    expect(dup.json.error).toMatchObject({ code: "DUPLICATE_RECIPE", details: { recipeId, title: "Sugo semplice" } });
    expect(fetched.filter((u) => u === url)).toHaveLength(3);
  });

  it("returns the same recipe when a draft is committed twice, even concurrently", async () => {
    const url = `${GZ}/Doppio.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Doppio click" }) });
    const c = await newUser();
    let b = await startImport(c, [url]);
    await settle();
    b = await batch(c, b.id);
    const draftId = b.items[0]!.draftId!;
    const [a, bb] = await Promise.all([commitDraft(c, draftId), commitDraft(c, draftId)]);
    expect([a.status, bb.status].sort()).toEqual([200, 201]);
    expect(a.json.recipeId).toBe(bb.json.recipeId);
    expect(await ctx.db.select().from(s.recipes).where(eq(s.recipes.canonicalUrl, url))).toHaveLength(1);
  });
});

describe("already in the catalog (docs/decisions.md, 18/12/2026)", () => {
  it("marks batch items «già nel catalogo» with a link, without fetching them again", async () => {
    const url = `${GZ}/GiaPubblica.html`;
    const fresh = `${GZ}/Nuova.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Torta già pubblica" }) });
    web.set(fresh, { status: 200, body: recipePage({ name: "Torta nuova" }) });
    const first = await newUser();
    let b = await startImport(first, [url]);
    await settle();
    b = await batch(first, b.id);
    const recipeId = (await commitDraft(first, b.items[0]!.draftId!)).json.recipeId as string;

    const second = await newUser();
    fetched.length = 0;
    let sb = await startImport(second, [`${url}?utm_source=x`, fresh]);
    expect(sb.items[0]).toMatchObject({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId, title: "Torta già pubblica" });
    await settle();
    sb = await batch(second, sb.id);
    expect(sb.items.map((i) => i.status)).toEqual(["duplicate", "ready"]);
    expect(sb.counts).toMatchObject({ duplicate: 1, ready: 1 });
    expect(fetched).toEqual([fresh]);
  });

  it("does the same for an item of a curated selection", async () => {
    const sel = (await new Client(ctx.app).req("GET", "/recipe-imports/selections")).json;
    const first = sel.items.find((x: { key: string }) => x.key === "giallozafferano-classici").recipes[0].url as string;
    web.set(first, { status: 200, body: recipePage({ name: "Classico già pubblico" }) });
    const owner = await newUser();
    let b = await startImport(owner, [first]);
    await settle();
    b = await batch(owner, b.id);
    const recipeId = (await commitDraft(owner, b.items[0]!.draftId!)).json.recipeId as string;

    const c = await newUser();
    const res = await c.req("POST", "/recipe-imports", { selection: "giallozafferano-classici" });
    expect(res.status).toBe(202);
    const items = (res.json as ImportBatch).items;
    expect(items.find((i) => i.url === first)).toMatchObject({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId });
    expect(items.filter((i) => i.status === "duplicate")).toHaveLength(1);
    await c.req("POST", `/recipe-imports/${(res.json as ImportBatch).id}/cancel`, {});
    // Later tests import the whole selection again.
    expect((await owner.req("DELETE", `/recipes/${recipeId}`)).status).toBe(204);
  });

  it("catches a page reached by another address after the fetch, and a race at save time with 409", async () => {
    const url = `${GZ}/Gara.html`;
    const alias = `${GZ}/Gara-alias.html`;
    // The alias page declares the same canonical address.
    web.set(url, { status: 200, body: recipePage({ name: "Ricetta contesa", url }) });
    web.set(alias, { status: 200, body: recipePage({ name: "Ricetta contesa", url }) });
    const a = await newUser();
    const b = await newUser();
    // Both fetch before anyone saves: both get a draft.
    let ba = await startImport(a, [url]);
    let bb = await startImport(b, [url]);
    await settle();
    ba = await batch(a, ba.id);
    bb = await batch(b, bb.id);
    expect([ba.items[0]!.status, bb.items[0]!.status]).toEqual(["ready", "ready"]);
    const saved = await commitDraft(a, ba.items[0]!.draftId!);
    expect(saved.status).toBe(201);
    const lost = await commitDraft(b, bb.items[0]!.draftId!);
    expect(lost.status).toBe(409);
    expect(lost.json.error).toMatchObject({ code: "DUPLICATE_RECIPE", details: { recipeId: saved.json.recipeId, title: "Ricetta contesa" } });
    expect((await batch(b, bb.id)).items[0]).toMatchObject({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId: saved.json.recipeId });
    expect(await ctx.db.select().from(s.recipes).where(eq(s.recipes.canonicalUrl, url))).toHaveLength(1);

    // Another address of the same page: the worker finds the public one after reading it.
    const c = await newUser();
    let bc = await startImport(c, [alias]);
    await settle();
    bc = await batch(c, bc.id);
    expect(bc.items[0]).toMatchObject({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId: saved.json.recipeId, draftId: null });
  });
});

describe("a category to save an import (docs/algoritmi/import.md §6.2)", () => {
  it("proposes the inferred one, asks when there is none, and refuses to save without", async () => {
    const url = `${GZ}/Senza-categoria.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Ricetta misteriosa", category: "Ricette della nonna" }) });
    const c = await newUser();
    const b = await startImport(c, [url]);
    await settle();
    const draftId = (await batch(c, b.id)).items[0]!.draftId!;
    const draft = (await c.req("GET", `/recipe-drafts/${draftId}`)).json as RecipeDraft;
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.categories).toEqual([]);
    expect(draft.resolutions.categories).toMatchObject({ status: "unresolved" });
    expect(draft.notes.find((n) => n.field === "categories")).toMatchObject({ level: "warning", message: expect.stringMatching(/«Ricette della nonna».*serve per salvarla/) });

    // «Salva la bozza per dopo» does not need it; saving does.
    const later = await c.req("PATCH", `/recipe-drafts/${draftId}`, { expectedVersion: draft.version, recipe });
    expect(later.status).toBe(200);
    const version = (later.json as RecipeDraft).version;
    const refused = await c.req("POST", `/recipe-drafts/${draftId}/commit`, { expectedVersion: version, recipe });
    expect(refused.status).toBe(422);
    expect((refused.json as { error: { fieldErrors: Record<string, string[]> } }).error.fieldErrors["recipe.categories"]).toEqual([CATEGORY_REQUIRED_MESSAGE]);
    expect((await c.req("GET", `/recipe-drafts/${draftId}`)).json).toMatchObject({ status: "ready" });

    const saved = await c.req("POST", `/recipe-drafts/${draftId}/commit`, { expectedVersion: version, recipe: { ...recipe, categories: ["secondi"] } });
    expect(saved.status).toBe(201);
    const recipeId = (saved.json as { recipeId: string }).recipeId;
    const detail = (await c.req("GET", `/recipes/${recipeId}`)).json as RecipeDetail;
    expect(detail.categories).toEqual(["secondi"]);

    // It keeps one in every later revision («Modifica», «Modifica i tag»).
    const edit = { ...recipe, categories: [] };
    const noCategory = await c.req("POST", `/recipes/${recipeId}/versions`, { expectedVersion: detail.version, recipe: edit });
    expect(noCategory.status).toBe(422);
    expect((noCategory.json as { error: { fieldErrors: Record<string, string[]> } }).error.fieldErrors["recipe.categories"]).toEqual([CATEGORY_REQUIRED_MESSAGE]);
    const other = await c.req("POST", `/recipes/${recipeId}/versions`, { expectedVersion: detail.version, recipe: { ...edit, categories: ["piatti_unici"] } });
    expect(other.status).toBeLessThan(300);
    expect((other.json as RecipeDetail).categories).toEqual(["piatti_unici"]);
  });

  it("leaves hand-written recipes free to have no category, in every revision", async () => {
    const c = await newUser();
    const own = {
      title: "Scritta a mano senza categoria",
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
      difficulty: "unknown",
      categories: [],
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText("1 uovo"),
      steps: parseStepsText("Sbattete l'uovo."),
    };
    const created = await c.req("POST", "/recipes", own);
    expect(created.status).toBe(201);
    const r = created.json as RecipeDetail;
    expect((await c.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: r.version, recipe: { ...own, title: "Scritta a mano, seconda" } })).status).toBeLessThan(300);
  });
});

describe("review and commit", () => {
  it("lets the owner fix the draft with version control, then saves a public recipe with provenance", async () => {
    const url = `${GZ}/Revisione.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Pasta da rivedere", yield: "una pentola" }) });
    const c = await newUser();
    let b = await startImport(c, [url]);
    await settle();
    b = await batch(c, b.id);
    const draftId = b.items[0]!.draftId!;
    const draft = (await c.req("GET", `/recipe-drafts/${draftId}`)).json as RecipeDraft;
    expect(draft).toMatchObject({ status: "ready", sourceKey: "giallozafferano", author: "Autrice Finta", imageUrl: "https://img.example.it/foto.jpg", canonicalUrl: url });
    expect(draft.resolutions.yield).toMatchObject({ status: "unresolved", original: "una pentola" });
    expect(draft.resolutions.categories).toMatchObject({ status: "inferred" });
    expect(draft.notes.some((n) => n.field === "yield" && n.level === "warning")).toBe(true);
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.categories).toEqual(["primi"]);

    const fixed = { ...recipe, title: "Pasta rivista", yield: { raw: "4 persone", kind: "servings" as const, value: "4" } };
    const patched = await c.req("PATCH", `/recipe-drafts/${draftId}`, { expectedVersion: draft.version, recipe: fixed });
    expect(patched.status).toBe(200);
    expect((patched.json as RecipeDraft).version).toBe(draft.version + 1);
    const stale = await c.req("PATCH", `/recipe-drafts/${draftId}`, { expectedVersion: draft.version, recipe: fixed });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("VERSION_CONFLICT");
    const invalid = await c.req("PATCH", `/recipe-drafts/${draftId}`, { expectedVersion: draft.version + 1, recipe: { ...fixed, ingredients: [] } });
    expect(invalid.status).toBe(422);

    const commit = await c.req("POST", `/recipe-drafts/${draftId}/commit`, { expectedVersion: draft.version + 1, recipe: fixed });
    expect(commit.status).toBe(201);
    const detail = (await c.req("GET", `/recipes/${commit.json.recipeId}`)).json as RecipeDetail;
    expect(detail).toMatchObject({
      title: "Pasta rivista",
      visibility: "public",
      isOwn: true,
      attribution: { sourceKey: "giallozafferano", sourceName: "GialloZafferano", author: "Autrice Finta", url },
      imageUrl: "https://img.example.it/foto.jpg",
      capabilities: { canShowInstructions: true, canScale: true },
    });
    expect(detail.steps!.map((st) => st.text)).toEqual(["Cuocete la pasta.", "Condite."]);
    const [version] = await ctx.db.select().from(s.recipeVersions).where(eq(s.recipeVersions.recipeId, commit.json.recipeId));
    expect(version!.provenance).toMatchObject({ kind: "import", adapter: "jsonld", adapterVersion: "jsonld-3", parserVersion: "jsonld-1", sourceKey: "giallozafferano" });
    expect((version!.provenance as { importedAt: string }).importedAt).toMatch(/^\d{4}-/);
    const [r] = await ctx.db.select().from(s.recipes).where(eq(s.recipes.id, commit.json.recipeId));
    expect(r).toMatchObject({ externalId: "/Revisione.html", canonicalUrl: url });

    const after = (await c.req("GET", `/recipe-drafts/${draftId}`)).json as RecipeDraft;
    expect(after).toMatchObject({ status: "committed", committedRecipeId: commit.json.recipeId });
    expect((await c.req("PATCH", `/recipe-drafts/${draftId}`, { expectedVersion: after.version, recipe: fixed })).status).toBe(409);
    const item = (await batch(c, b.id)).items[0]!;
    expect(item).toMatchObject({ status: "imported", recipeId: commit.json.recipeId, title: "Pasta rivista" });
  });

  it("lists the account's own imported recipes, newest first, with the total («Le ultime che hai importato»)", async () => {
    const c = await newUser();
    const other = await newUser();
    const titles = ["Ultima uno", "Ultima due", "Ultima tre", "Ultima quattro", "Ultima cinque"];
    for (const [i, name] of titles.entries()) {
      const url = `${GZ}/Ultime-${i}.html`;
      web.set(url, { status: 200, body: recipePage({ name }) });
      const b = await startImport(c, [url]);
      await settle();
      expect((await commitDraft(c, (await batch(c, b.id)).items[0]!.draftId!)).status).toBe(201);
    }
    // Hand-written recipes and someone else's imports are not «importate da te».
    const manual = await c.req("POST", "/recipes", {
      title: "Scritta a mano",
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 5, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
      difficulty: "easy",
      categories: [],
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText("1 uovo"),
      steps: parseStepsText("Sbattete l'uovo."),
    });
    expect(manual.status).toBe(201);
    web.set(`${GZ}/Altrui.html`, { status: 200, body: recipePage({ name: "Di qualcun altro" }) });
    const ob = await startImport(other, [`${GZ}/Altrui.html`]);
    await settle();
    expect((await commitDraft(other, (await batch(other, ob.id)).items[0]!.draftId!)).status).toBe(201);

    const res = await c.req("GET", "/recipe-imports/recipes");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.json.total).toBe(5);
    expect(res.json.items.map((r: { title: string }) => r.title)).toEqual(["Ultima cinque", "Ultima quattro", "Ultima tre", "Ultima due"]);
    expect(res.json.items[0]).toMatchObject({ isOwn: true, imageUrl: "https://img.example.it/foto.jpg" });
    const all = await c.req("GET", "/recipe-imports/recipes?limit=12");
    expect(all.json.items).toHaveLength(5);
    expect((await other.req("GET", "/recipe-imports/recipes")).json).toMatchObject({ total: 1, items: [{ title: "Di qualcun altro" }] });
    expect((await c.req("GET", "/recipe-imports/recipes?limit=0")).status).toBe(422);
    expect((await c.req("GET", "/recipe-imports/recipes?limit=13")).status).toBe(422);
  });

  it("classifies pages without a recipe, with several recipes, and blocked pages", async () => {
    web.set(`${GZ}/Articolo.html`, { status: 200, body: "<html><body>Solo testo</body></html>" });
    web.set(`${GZ}/Raccolta.html`, { status: 200, body: recipePage([{ name: "A", url: `${GZ}/A.html` }, { name: "B", url: `${GZ}/B.html` }]) });
    web.set(`${GZ}/Bloccata.html`, { status: 403 });
    web.set(`${GZ}/Rimbalzo.html`, { status: 302, headers: { location: "https://www.giallozafferano.it/altro" } });
    dns.set("www.giallozafferano.it", "10.0.0.8");
    const c = await newUser();
    let b = await startImport(c, [`${GZ}/Articolo.html`, `${GZ}/Raccolta.html`, `${GZ}/Bloccata.html`, `${GZ}/Rimbalzo.html`]);
    await settle();
    b = await batch(c, b.id);
    expect(b.items.map((i) => [i.errorCode, i.retryable])).toEqual([
      ["RECIPE_NOT_FOUND", false],
      ["MULTIPLE_RECIPES", false],
      ["FETCH_BLOCKED", false],
      ["FETCH_BLOCKED", false],
    ]);
    // A block is never retried or worked around.
    expect(fetched.filter((u) => u.endsWith("/Bloccata.html"))).toHaveLength(1);
    expect(fetched.some((u) => u.includes("www.giallozafferano.it"))).toBe(false);
    dns.delete("www.giallozafferano.it");
  });
});

describe("source policy (AC-09, AC-10)", () => {
  it("refuses unsupported, unsafe and disabled sources at once, without fetching or queueing", async () => {
    const c = await newUser();
    const jobsBefore = (await ctx.db.select().from(s.jobs)).length;
    await ctx.db.update(s.recipeSources).set({ status: "disabled" }).where(eq(s.recipeSources.key, "giallozafferano"));
    try {
      const b = await startImport(c, [
        `${GZ}/Ok-1.html`,
        "https://www.instagram.com/p/ricetta",
        "http://ricette.giallozafferano.it/Ok-2.html",
        "https://169.254.169.254/latest/meta-data",
        "ciao",
      ]);
      expect(b.status).toBe("done");
      expect(b.items.map((i) => i.errorCode)).toEqual(["SOURCE_DISABLED", "UNSUPPORTED_SOURCE", "SOURCE_DISABLED", "FETCH_BLOCKED", "VALIDATION_FAILED"]);
      expect(b.items[0]!.message).toMatch(/a mano/);
      expect(b.items[1]!.message).toBe("Questo sito non è ancora importabile. Puoi salvare il link o inserire una tua ricetta.");
      expect(b.items.every((i) => !/SSRF|DNS|HTTP/.test(i.message ?? ""))).toBe(true);
      await settle();
      expect(fetched).toEqual([]);
      expect((await ctx.db.select().from(s.jobs)).length).toBe(jobsBefore);
    } finally {
      await ctx.db.update(s.recipeSources).set({ status: "enabled" }).where(eq(s.recipeSources.key, "giallozafferano"));
    }
  });

  it("stops a queued item if the source is disabled before it runs", async () => {
    const c = await newUser();
    const b = await startImport(c, [`${GZ}/Ok-2.html`]);
    await ctx.db.update(s.recipeSources).set({ status: "degraded" }).where(eq(s.recipeSources.key, "giallozafferano"));
    try {
      await settle();
      expect((await batch(c, b.id)).items[0]).toMatchObject({ status: "failed", errorCode: "SOURCE_DISABLED" });
      expect(fetched).toEqual([]);
    } finally {
      await ctx.db.update(s.recipeSources).set({ status: "enabled" }).where(eq(s.recipeSources.key, "giallozafferano"));
    }
  });

  it("never exposes instructions or photos of a source that does not allow publishing them", async () => {
    const [gz] = await ctx.db.select().from(s.recipeSources).where(eq(s.recipeSources.key, "giallozafferano"));
    // GialloZafferano allows publishing since 18/12/2026: close it for this test only.
    const closed = { ...(gz!.permissions as Record<string, boolean>), publishMetadataAllowed: true, publishInstructionsAllowed: false, publishImagesAllowed: false };
    await ctx.db.update(s.recipeSources).set({ permissions: closed }).where(eq(s.recipeSources.id, gz!.id));
    // Simulate an operator publishing only the metadata of an imported recipe.
    const recipeId = await ctx.db.transaction(async (tx) => {
      const [r] = await tx
        .insert(s.recipes)
        .values({ visibility: "public_curated", sourceId: gz!.id, canonicalUrl: `${GZ}/Pubblica.html`, slug: "pubblica", status: "ready" })
        .returning({ id: s.recipes.id });
      await saveRecipeVersion(tx, {
        recipeId: r!.id,
        revision: 1,
        principalId: null,
        author: "Autrice Finta",
        imageUrl: "https://img.example.it/pubblica.jpg",
        input: {
          title: "Ricetta pubblica di prova",
          description: null,
          yield: { raw: "2 persone", kind: "servings", value: "2" },
          times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
          difficulty: "easy",
          categories: [],
          occasions: [],
          attributes: [],
          ingredients: [{ rawText: "1 uovo", section: null, name: "uovo", ingredientId: null, quantityKind: "exact", quantityMin: "1", quantityMax: "1", unit: "piece", unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear" }],
          steps: [{ section: null, text: "Passaggio riservato.", timerSeconds: null }],
        },
      });
      return r!.id;
    });
    const anon = new Client(ctx.app);
    const detail = (await anon.req("GET", `/recipes/${recipeId}`)).json as RecipeDetail;
    expect(detail.steps).toBeNull();
    expect(detail.imageUrl).toBeNull();
    expect(detail.capabilities).toMatchObject({ canShowInstructions: false, canShowImage: false });
    expect(detail.attribution).toMatchObject({ sourceName: "GialloZafferano", author: "Autrice Finta", url: `${GZ}/Pubblica.html` });
    const list = (await anon.req("GET", "/recipes?q=pubblica")).json;
    expect(list.items[0].imageUrl).toBeNull();
    expect(JSON.stringify(list)).not.toContain("Passaggio riservato");
    await ctx.db.delete(s.recipes).where(eq(s.recipes.id, recipeId));
    await ctx.db.update(s.recipeSources).set({ permissions: gz!.permissions }).where(eq(s.recipeSources.id, gz!.id));
  });

  it("makes a saved import public: everyone reads it with source, link and linked photo; only the importer edits it", async () => {
    const url = `${GZ}/Pubblicata.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Ricetta di tutti" }) });
    const c = await newUser();
    let b = await startImport(c, [url]);
    await settle();
    b = await batch(c, b.id);
    const draftId = b.items[0]!.draftId!;
    const recipeId = (await commitDraft(c, draftId)).json.recipeId as string;

    const other = await newUser();
    const anon = new Client(ctx.app);
    const guest = new Client(ctx.app);
    await guest.guest();
    for (const reader of [other, anon, guest]) {
      const res = await reader.req("GET", `/recipes/${recipeId}`);
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({
        visibility: "public",
        isOwn: false,
        attribution: { sourceKey: "giallozafferano", sourceName: "GialloZafferano", author: "Autrice Finta", url },
        // Hotlinked from the source, never a copy of ours.
        imageUrl: "https://img.example.it/foto.jpg",
        capabilities: { canEdit: false, canShowInstructions: true, canShowImage: true },
      });
      expect((res.json as RecipeDetail).steps!.map((st) => st.text)).toEqual(["Cuocete la pasta.", "Condite."]);
    }
    const listed = (await anon.req("GET", "/recipes?q=di%20tutti")).json.items as Array<{ id: string; imageUrl: string | null }>;
    expect(listed.map((r) => r.id)).toEqual([recipeId]);
    expect(listed[0]!.imageUrl).toBe("https://img.example.it/foto.jpg");
    // Only the importer edits or deletes it; the others read it.
    const current = (await c.req("GET", `/recipes/${recipeId}`)).json as RecipeDetail;
    const edit = { expectedVersion: current.version, recipe: (await c.req("GET", `/recipe-drafts/${draftId}`)).json.recipe };
    expect((await other.req("POST", `/recipes/${recipeId}/versions`, edit)).status).toBe(403);
    expect((await other.req("DELETE", `/recipes/${recipeId}`)).status).toBe(403);
    // An import stays public: the private/public choice is for one's own recipes.
    expect((await c.req("POST", `/recipes/${recipeId}/versions`, { ...edit, visibility: "private" })).status).toBe(422);
    for (const visibility of ["private", "public"]) {
      const res = await c.req("PUT", `/recipes/${recipeId}/visibility`, { expectedVersion: current.version, visibility });
      expect(res.status).toBe(422);
      expect(res.json.error.code).toBe("VALIDATION_FAILED");
    }
    // Batches and drafts stay private to the importer.
    expect((await other.req("GET", `/recipe-imports/${b.id}`)).status).toBe(404);
    expect((await other.req("GET", `/recipe-drafts/${draftId}`)).status).toBe(404);
    // Someone else's draft is not found, whatever the body (AGENTS.md: a foreign id answers 404).
    expect((await other.req("POST", `/recipe-drafts/${draftId}/commit`, { expectedVersion: 0, recipe: {} })).status).toBe(404);
    expect((await other.req("POST", `/recipe-imports/${b.id}/cancel`, {})).status).toBe(404);
    expect((await other.req("POST", `/recipe-imports/${b.id}/retry`, {})).status).toBe(404);
    expect((await other.req("GET", "/recipe-imports/non-un-id")).status).toBe(404);
    expect((await anon.req("POST", "/recipe-imports", { urls: [url] })).status).toBe(401);
    expect((await anon.req("GET", "/recipe-imports")).json.error.code).toBe("ACCOUNT_REQUIRED");
    // The owner's list shows their batch.
    expect((await c.req("GET", "/recipe-imports")).json.items.map((x: { id: string }) => x.id)).toContain(b.id);
  });
});

describe("worker crash and lease expiry (AC-50)", () => {
  async function queuedJob(c: Client, url: string) {
    const b = await startImport(c, [url]);
    const [item] = await ctx.db.select().from(s.importItems).where(eq(s.importItems.batchId, b.id));
    return { batchId: b.id, itemId: item!.id, jobId: item!.jobId! };
  }

  it("recovers a job abandoned by a crashed worker after the lease expires", async () => {
    const url = `${GZ}/Crash-1.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Dopo il crash" }) });
    const c = await newUser();
    const { batchId, jobId } = await queuedJob(c, url);
    const claimed = await worker.claim();
    expect(claimed!.id).toBe(jobId);
    // The worker dies here. Nothing happens until the lease expires.
    expect(await worker.drain()).toBe(0);
    advance(61_000);
    await settle();
    const [job] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, jobId));
    expect(job).toMatchObject({ status: "succeeded", attempts: 2 });
    expect((await batch(c, batchId)).items[0]!.status).toBe("ready");
  });

  it("does not duplicate the draft when the crash happens after it was written", async () => {
    const url = `${GZ}/Crash-2.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Scritta poi crash" }) });
    const c = await newUser();
    const { batchId, itemId, jobId } = await queuedJob(c, url);
    const claimed = await worker.claim();
    expect(claimed!.id).toBe(jobId);
    // Same work the worker would do, then a crash before the job is marked done.
    const fetcher = new SafeFetcher({ userAgent: "t", resolver, transport });
    await processImportItem({ db: ctx.db, fetcher, limiter: new SourceRateLimiter(), now, aiProvider: aiProviderFor(ctx) }, itemId, claimed!.attempts, claimed!.maxAttempts);
    // Simulate the crash window: the item is still "running" from the job's point of view.
    await ctx.db.update(s.importItems).set({ status: "running" }).where(eq(s.importItems.id, itemId));
    advance(61_000);
    await settle();
    const drafts = await ctx.db.select().from(s.recipeDrafts).where(eq(s.recipeDrafts.importItemId, itemId));
    expect(drafts).toHaveLength(1);
    const [job] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, jobId));
    expect(job!.status).toBe("succeeded");
    expect((await batch(c, batchId)).items[0]).toMatchObject({ status: "ready", draftId: drafts[0]!.id });
  });

  it("ignores the late outcome of a worker that lost its lease (fencing)", async () => {
    const url = `${GZ}/Crash-3.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Due worker" }) });
    const c = await newUser();
    const { jobId } = await queuedJob(c, url);
    const slow = await worker.claim();
    advance(61_000);
    await worker.drain(); // the second worker takes over and completes
    await worker.execute(slow!); // the first one wakes up late
    const [job] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, jobId));
    expect(job).toMatchObject({ status: "succeeded", attempts: 2 });
    expect(await ctx.db.select().from(s.recipeDrafts).where(sql`${s.recipeDrafts.canonicalUrl} = ${url}`)).toHaveLength(1);
  });

  it("gives up with a classified failure when the lease expires on the last attempt", async () => {
    const c = await newUser();
    const { batchId, jobId } = await queuedJob(c, `${GZ}/Mai.html`);
    await ctx.db.update(s.jobs).set({ attempts: 3 }).where(eq(s.jobs.id, jobId));
    // attempts is already at the maximum: a crash on that attempt must not loop forever.
    await ctx.db.update(s.jobs).set({ status: "running", leaseUntil: new Date(clock.getTime() - 1) }).where(eq(s.jobs.id, jobId));
    await settle();
    const [job] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, jobId));
    expect(job!.status).toBe("failed");
    expect((await batch(c, batchId)).items[0]).toMatchObject({ status: "failed", retryable: true });
  });
});

describe("guest → account merge while an import runs", () => {
  it("writes the draft for the account the guest was merged into, on the first attempt", async () => {
    const url = `${GZ}/Durante-accesso.html`;
    web.set(url, { status: 200, body: recipePage({ name: "Importata durante l'accesso" }) });
    const guest = await newUser();
    const guestId = (await guest.req("GET", "/me")).json.principalId as string;
    const account = await newUser();
    const accountId = (await account.req("GET", "/me")).json.principalId as string;
    await ctx.db.update(s.principals).set({ kind: "account" }).where(eq(s.principals.id, accountId));
    const b = await startImport(guest, [url]);
    const [item] = await ctx.db.select().from(s.importItems).where(eq(s.importItems.batchId, b.id));
    // The guest signs in (and is merged) while the page is being fetched.
    duringFetch.set(url, () => ctx.db.transaction((tx) => mergePrincipalInto(tx, guestId, accountId)));
    try {
      await worker.drain();
    } finally {
      duringFetch.delete(url);
    }
    const [job] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.id, item!.jobId!));
    expect(job).toMatchObject({ status: "succeeded", attempts: 1 });
    const [done] = await ctx.db.select().from(s.importItems).where(eq(s.importItems.id, item!.id));
    expect(done).toMatchObject({ status: "ready", ownerPrincipalId: accountId });
    const [draft] = await ctx.db.select().from(s.recipeDrafts).where(eq(s.recipeDrafts.importItemId, item!.id));
    expect(draft!.ownerPrincipalId).toBe(accountId);
  });
});

describe("cancel, polling and the curated selection", () => {
  it("cancels what is still waiting and keeps what is done", async () => {
    web.set(`${GZ}/Prima.html`, { status: 200, body: recipePage({ name: "Prima" }) });
    const c = await newUser();
    const b = await startImport(c, [`${GZ}/Prima.html`, `${GZ}/Seconda.html`, `${GZ}/Terza.html`]);
    await worker.runOnce();
    const cancelled = (await c.req("POST", `/recipe-imports/${b.id}/cancel`, {})).json as ImportBatch;
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.items.map((i) => i.status)).toEqual(["ready", "cancelled", "cancelled"]);
    fetched.length = 0;
    await settle();
    expect(fetched).toEqual([]);
    const jobs = await ctx.db.select().from(s.jobs).where(and(eq(s.jobs.type, IMPORT_JOB_TYPE), eq(s.jobs.status, "cancelled")));
    expect(jobs.length).toBeGreaterThanOrEqual(2);
  });

  it("answers 304 to polling when nothing changed", async () => {
    const c = await newUser();
    const b = await startImport(c, ["https://www.instagram.com/p/x"]);
    const first = await c.req("GET", `/recipe-imports/${b.id}`);
    const etag = first.headers.get("etag")!;
    const again = await c.req("GET", `/recipe-imports/${b.id}`, undefined, { "if-none-match": etag });
    expect(again.status).toBe(304);
  });

  it("offers the curated selection and queues it as one private batch", async () => {
    const sel = (await new Client(ctx.app).req("GET", "/recipe-imports/selections")).json;
    const gz = sel.items.find((x: { key: string }) => x.key === "giallozafferano-classici");
    expect(gz.available).toBe(true);
    expect(gz.recipes.length).toBeGreaterThanOrEqual(35);
    expect(gz.recipes.every((r: { url: string }) => r.url.startsWith(`${GZ}/`))).toBe(true);

    const c = await newUser();
    const res = await c.req("POST", "/recipe-imports", { selection: "giallozafferano-classici" }, { "idempotency-key": "sel-1" });
    expect(res.status).toBe(202);
    const b = res.json as ImportBatch;
    expect(b.selection).toBe("giallozafferano-classici");
    expect(b.items).toHaveLength(gz.recipes.length);
    expect(b.items.every((i) => i.status === "queued")).toBe(true);
    // Retrying the same click does not create a second batch.
    const again = await c.req("POST", "/recipe-imports", { selection: "giallozafferano-classici" }, { "idempotency-key": "sel-1" });
    expect(again.json.id).toBe(b.id);
    await c.req("POST", `/recipe-imports/${b.id}/cancel`, {});
    expect((await c.req("POST", "/recipe-imports", { selection: "altro" })).status).toBe(422);
  });

  it("respects the per-source rate limit by deferring, not failing", async () => {
    const c = await newUser();
    const urls = Array.from({ length: 8 }, (_, i) => `${GZ}/Ritmo-${i}.html`);
    for (const u of urls) web.set(u, { status: 200, body: recipePage({ name: u }) });
    const b = await startImport(c, urls);
    advance(61_000); // fresh window
    await worker.drain();
    expect(fetched).toHaveLength(6);
    const mid = await batch(c, b.id);
    expect(mid.counts.pending).toBe(2);
    await settle();
    expect((await batch(c, b.id)).counts.ready).toBe(8);
    const [{ attempts } = { attempts: 0 }] = await ctx.db
      .select({ attempts: sql<number>`max(${s.jobs.attempts})::int` })
      .from(s.jobs)
      .innerJoin(s.importItems, eq(s.importItems.jobId, s.jobs.id))
      .where(eq(s.importItems.batchId, b.id));
    expect(attempts).toBe(1);
  });
});

describe("«Da controllare» (docs/algoritmi/import.md §4.2)", () => {
  const toCheck = async (c: Client, query = "") => {
    const res = await c.req("GET", `/recipe-imports/to-check${query}`);
    expect(res.status).toBe(200);
    return ImportToCheckList.parse(res.json);
  };
  const answer = (c: Client, itemId: string, what: "stop" | "dismiss") => c.req("POST", `/recipe-imports/items/${itemId}/${what}`, {});

  it("lists what waits from every import, the newest first and in the order of the paste, with photo and what is missing", async () => {
    web.set(`${GZ}/Tc-a.html`, { status: 200, body: recipePage({ name: "Pasta a", ingredients: ["320 g di spaghetti", "1 bustina di polvere finta", "sale q.b."] }) });
    web.set(`${GZ}/Tc-b.html`, { status: 200, body: recipePage({ name: "Pasta b", ingredients: ["320 g di spaghetti"] }) });
    web.set(`${GZ}/Tc-c.html`, { status: 200, body: recipePage({ name: "Pasta c" }) });
    web.set(`${GZ}/Tc-sparita.html`, { status: 404 });
    const c = await newUser();
    const other = await newUser();
    expect(await toCheck(c)).toEqual({ items: [], ready: 0, pending: 0, failed: 0 });

    const first = await startImport(c, [`${GZ}/Tc-a.html`, `${GZ}/Tc-sparita.html`]);
    await settle();
    const second = await startImport(c, [`${GZ}/Tc-b.html`, `${GZ}/Tc-c.html`, `${GZ}/Tc-c.html#commenti`]);
    let list = await toCheck(c);
    expect(list).toMatchObject({ ready: 1, pending: 2, failed: 1 });
    await settle();
    list = await toCheck(c);
    // The repeated line waits for nothing: it is only in that import's report.
    expect(list.items.map((i) => [i.batchId, i.position, i.status, i.title])).toEqual([
      [second.id, 0, "ready", "Pasta b"],
      [second.id, 1, "ready", "Pasta c"],
      [first.id, 0, "ready", "Pasta a"],
      [first.id, 1, "failed", null],
    ]);
    expect(list).toMatchObject({ ready: 3, pending: 0, failed: 1 });
    expect(list.items[2]).toMatchObject({
      batchCreatedAt: first.createdAt,
      imageUrl: "https://img.example.it/foto.jpg",
      author: "Autrice Finta",
      sourceName: "GialloZafferano",
      ingredientLines: 3,
      ingredientsToConfirm: 1,
    });
    expect(list.items[0]).toMatchObject({ ingredientLines: 1, ingredientsToConfirm: 0 });
    // Never a zero where nothing was read.
    expect(list.items[3]).toMatchObject({ imageUrl: null, author: null, ingredientLines: null, ingredientsToConfirm: null, errorCode: "RECIPE_NOT_FOUND" });

    expect(await toCheck(other)).toEqual({ items: [], ready: 0, pending: 0, failed: 0 });

    // A page of each group, with the counts of all of it.
    const page = await toCheck(c, "?limit=2");
    expect(page.items.map((i) => i.title)).toEqual(["Pasta b", "Pasta c", null]);
    expect(page).toMatchObject({ ready: 3, pending: 0, failed: 1 });
    for (const bad of ["0", "101", "x"]) expect((await c.req("GET", `/recipe-imports/to-check?limit=${bad}`)).status).toBe(422);

    // Saved or discarded, they leave.
    expect((await commitDraft(c, list.items[0]!.draftId!)).status).toBe(201);
    const discarded = await c.req("POST", `/recipe-drafts/${list.items[1]!.draftId}/discard`, { expectedVersion: list.items[1]!.draftVersion });
    expect(discarded.status).toBe(200);
    expect((await toCheck(c)).items.map((i) => i.title)).toEqual(["Pasta a", null]);
    // Rimettila: it comes back in its place.
    expect((await c.req("POST", `/recipe-drafts/${list.items[1]!.draftId}/restore`, { expectedVersion: discarded.json.version })).status).toBe(200);
    expect((await toCheck(c)).items.map((i) => i.title)).toEqual(["Pasta c", "Pasta a", null]);
  });

  it("drafts first, then the queue as it is read, then failures: the limit is for each, so none pushes out another", async () => {
    const c = await newUser();
    const page = (name: string) => `${GZ}/Tc-ordine-${name}.html`;
    for (const name of ["pronta", "1", "2", "3", "4"]) web.set(page(name), { status: 200, body: recipePage({ name: `Pasta ${name}` }) });
    for (const name of ["sparita", "sparita-2"]) web.set(page(name), { status: 404 });
    await startImport(c, [page("pronta"), page("sparita")]);
    await startImport(c, [page("sparita-2")]);
    await settle();
    await startImport(c, [page("1"), page("2")]);
    await startImport(c, [page("3"), page("4"), "non è un link"]);
    const seen = async (query = "") => {
      const { items, ...n } = await toCheck(c, query);
      return { rows: items.map((i) => `${i.status} ${i.url.replace(`${GZ}/Tc-ordine-`, "").replace(".html", "")}`), n };
    };
    const n = { ready: 1, pending: 4, failed: 3 };
    expect(await seen()).toEqual({
      rows: ["ready pronta", "queued 1", "queued 2", "queued 3", "queued 4", "failed non è un link", "failed sparita-2", "failed sparita"],
      n,
    });
    expect(await seen("?limit=1")).toEqual({ rows: ["ready pronta", "queued 1", "failed non è un link"], n });
    // The one being read heads the queue, also when it is not the oldest.
    const [third] = await ctx.db.select({ id: s.importItems.id }).from(s.importItems).where(eq(s.importItems.inputUrl, page("3")));
    await ctx.db.update(s.importItems).set({ status: "running" }).where(eq(s.importItems.id, third!.id));
    expect((await seen("?limit=2")).rows).toEqual(["ready pronta", "running 3", "queued 1", "failed non è un link", "failed sparita-2"]);
    await ctx.db.update(s.importItems).set({ status: "queued" }).where(eq(s.importItems.id, third!.id));
    await settle();
  });

  it("answers 304 to polling when nothing changed, and asks for an account", async () => {
    const c = await newUser();
    const first = await c.req("GET", "/recipe-imports/to-check");
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    const again = await c.req("GET", "/recipe-imports/to-check", undefined, { "if-none-match": first.headers.get("etag")! });
    expect(again.status).toBe(304);
    expect((await new Client(ctx.app).req("GET", "/recipe-imports/to-check")).status).toBe(401);
  });

  it("«Toglila» puts a failure away for good, and leaves it so on a retry of its import", async () => {
    const c = await newUser();
    web.set(`${GZ}/Tc-giu.html`, { status: 503 });
    const b = await startImport(c, [`${GZ}/Tc-giu.html`, "non è un link", `${GZ}/Tc-giu-2.html`]);
    await settle();
    const [down, notLink] = (await toCheck(c)).items;
    expect(down).toMatchObject({ status: "failed", retryable: true });
    const res = await answer(c, down!.id, "dismiss");
    expect(res.status).toBe(200);
    expect((res.json as ImportBatch).items[0]).toMatchObject({ status: "cancelled", errorCode: "DISMISSED", message: null, retryable: false });
    expect((await answer(c, down!.id, "dismiss")).status).toBe(200);
    expect((await answer(c, notLink!.id, "dismiss")).status).toBe(200);
    expect((await toCheck(c)).items.map((i) => i.url)).toEqual([`${GZ}/Tc-giu-2.html`]);
    const retried = (await c.req("POST", `/recipe-imports/${b.id}/retry`, {})).json as ImportBatch;
    expect(retried.items.map((i) => i.status)).toEqual(["cancelled", "cancelled", "failed"]);
    // Sent again on purpose, it is a new row.
    await startImport(c, [`${GZ}/Tc-giu.html`]);
    expect((await toCheck(c)).pending).toBe(1);
    await settle();
  });

  it("shows a link that failed once, as the last import left it", async () => {
    const c = await newUser();
    const url = `${GZ}/Tc-riprovata.html`;
    web.set(url, { status: 404 });
    await startImport(c, [url]);
    await settle();
    const again = await startImport(c, [url]);
    await settle();
    expect((await toCheck(c)).items.map((i) => [i.batchId, i.status])).toEqual([[again.id, "failed"]]);
    web.set(url, { status: 200, body: recipePage({ name: "Pasta tornata" }) });
    await startImport(c, [url]);
    await settle();
    expect((await toCheck(c)).items.map((i) => [i.status, i.title])).toEqual([["ready", "Pasta tornata"]]);
  });

  it("a failure imported again later is gone for good: from its report, its counts and its «Riprova» too", async () => {
    const c = await newUser();
    const other = await newUser();
    const [down, down2] = [`${GZ}/Tc-poi-riuscita.html`, `${GZ}/Tc-ancora-giu.html`];
    for (const url of [down, down2]) web.set(url, { status: 503 });
    const old = await startImport(c, [down, down2, down]);
    const theirs = await startImport(other, [down]);
    await settle();
    expect((await batch(c, old.id)).counts).toMatchObject({ total: 3, failed: 2, duplicate: 1 });

    web.set(down, { status: 200, body: recipePage({ name: "Pasta riuscita" }) });
    await startImport(c, [down]);
    // Already while it waits in the queue: the newer row says how it is going.
    expect((await toCheck(c)).items.map((i) => [i.status, i.url])).toEqual([
      ["queued", down],
      ["failed", down2],
    ]);
    await settle();
    // The line that repeated it goes too: there is nothing above it any more.
    const after = await batch(c, old.id);
    expect(after.items.map((i) => i.url)).toEqual([down2]);
    expect(after.counts).toMatchObject({ total: 1, failed: 1, duplicate: 0 });
    const summaries = (await c.req("GET", "/recipe-imports")).json as { items: ImportBatch[] };
    expect(summaries.items.find((b) => b.id === old.id)!.counts).toMatchObject({ total: 1, failed: 1 });
    fetched.length = 0;
    expect((await c.req("POST", `/recipe-imports/${old.id}/retry`, {})).status).toBe(200);
    await settle();
    expect(new Set(fetched)).toEqual(new Set([down2]));
    expect((await toCheck(c)).items.map((i) => [i.status, i.url])).toEqual([
      ["ready", down],
      ["failed", down2],
    ]);
    // Still so once the draft is saved; and another account's failure is its own.
    expect((await commitDraft(c, (await toCheck(c)).items[0]!.draftId!)).status).toBe(201);
    expect((await toCheck(c)).items.map((i) => i.url)).toEqual([down2]);
    expect((await batch(other, theirs.id)).counts).toMatchObject({ total: 1, failed: 1 });
    expect((await toCheck(other)).items.map((i) => i.url)).toEqual([down]);
  });

  it("a failure leaves also when the later link was another one for the same page", async () => {
    const c = await newUser();
    const [failed, longer] = [`${GZ}/Tc-canonica.html`, `${GZ}/Tc-canonica-amp.html`];
    web.set(failed, { status: 404 });
    await startImport(c, [failed]);
    await settle();
    web.set(longer, { status: 200, body: recipePage({ name: "Pasta canonica" }) });
    await startImport(c, [longer]);
    await settle();
    expect((await toCheck(c)).failed).toBe(1);
    // The address the page gives for itself, as the reader stores it.
    await ctx.db.update(s.recipeDrafts).set({ canonicalUrl: failed }).where(eq(s.recipeDrafts.canonicalUrl, longer));
    expect((await toCheck(c)).items.map((i) => i.url)).toEqual([longer]);
  });

  it("an answered failure does not come back when the night takes away the draft that answered it", async () => {
    const c = await newUser();
    const other = await newUser();
    const [failed, short, open] = [`${GZ}/Tc-notte.html`, `${GZ}/Tc-notte-corta.html`, `${GZ}/Tc-notte-giu.html`];
    // Pasted twice: the line that repeated it goes with it.
    const old = await startImport(c, [failed, open, failed]);
    await startImport(other, [failed]);
    await settle();
    web.set(short, { status: 200, body: recipePage({ name: "Pasta della notte" }) });
    await startImport(c, [short]);
    await settle();
    await ctx.db.update(s.recipeDrafts).set({ canonicalUrl: failed }).where(eq(s.recipeDrafts.canonicalUrl, short));
    const read = (await toCheck(c)).items[0]!;
    expect((await c.req("POST", `/recipe-drafts/${read.draftId}/discard`, { expectedVersion: read.draftVersion })).status).toBe(200);
    expect((await toCheck(c)).items.map((i) => i.url)).toEqual([open]);

    const later = new Date(Date.now() + (ImportLimits.discardedDraftDays + 1) * 86_400_000);
    const counts = await runRetention(ctx.db, ctx.config, later);
    expect(counts.importFailures).toBeGreaterThanOrEqual(2);
    expect(await ctx.db.select().from(s.recipeDrafts).where(eq(s.recipeDrafts.id, read.draftId!))).toEqual([]);
    expect((await toCheck(c)).items.map((i) => i.url)).toEqual([open]);
    expect((await batch(c, old.id)).items.map((i) => i.url)).toEqual([open]);
    // Another account's failure waits for its own answer.
    expect((await toCheck(other)).items.map((i) => i.url)).toEqual([failed]);
  });

  it("a site we do not read leaves once its link is a bookmark", async () => {
    const c = await newUser();
    await startImport(c, ["https://www.instagram.com/p/torta"]);
    const [row] = (await toCheck(c)).items;
    expect(row).toMatchObject({ status: "failed", errorCode: "UNSUPPORTED_SOURCE" });
    expect((await c.req("POST", "/recipe-bookmarks", { importItemId: row!.id, title: "Torta di un altro sito" })).status).toBeLessThan(300);
    expect((await toCheck(c)).items).toEqual([]);
  });

  it("«Ferma» stops one page: in the queue it is never read, being read it leaves no draft", async () => {
    const c = await newUser();
    const [reading, waiting] = [`${GZ}/Tc-ferma-1.html`, `${GZ}/Tc-ferma-2.html`];
    for (const url of [reading, waiting]) web.set(url, { status: 200, body: recipePage({ name: "Pasta fermata" }) });
    const b = await startImport(c, [reading, waiting]);
    const res = await answer(c, b.items[1]!.id, "stop");
    expect(res.status).toBe(200);
    expect((res.json as ImportBatch).items.map((i) => i.status)).toEqual(["queued", "cancelled"]);
    duringFetch.set(reading, async () => {
      expect((await toCheck(c)).items[0]!.status).toBe("running");
      expect((await answer(c, b.items[0]!.id, "stop")).status).toBe(200);
    });
    await settle();
    duringFetch.delete(reading);
    expect(fetched).toEqual([reading]);
    const after = await batch(c, b.id);
    expect(after.items.map((i) => [i.status, i.errorCode, i.draftId])).toEqual([
      ["cancelled", null, null],
      ["cancelled", null, null],
    ]);
    expect(await ctx.db.select({ id: s.recipeDrafts.id }).from(s.recipeDrafts).where(inArray(s.recipeDrafts.importItemId, b.items.map((i) => i.id)))).toEqual([]);
    expect((await toCheck(c)).items).toEqual([]);
  });

  it("neither touches a draft, and both answer 404 to anyone else and to malformed ids", async () => {
    const c = await newUser();
    const other = await newUser();
    web.set(`${GZ}/Tc-mia.html`, { status: 200, body: recipePage({ name: "Pasta mia" }) });
    await startImport(c, [`${GZ}/Tc-mia.html`, `${GZ}/Tc-mia-sparita.html`]);
    await settle();
    const before = await toCheck(c);
    for (const what of ["stop", "dismiss"] as const) {
      expect((await answer(c, before.items[0]!.id, what)).status).toBe(200);
      for (const id of [before.items[0]!.id, before.items[1]!.id, "non-un-id"]) expect((await answer(other, id, what)).status).toBe(404);
      expect((await answer(c, crypto.randomUUID(), what)).status).toBe(404);
    }
    expect(await toCheck(c)).toEqual(before);
  });
});

describe("«Non la voglio» (docs/algoritmi/import.md §4.3)", () => {
  const discard = (c: Client, id: string, expectedVersion: number, recipe?: RecipeInput) =>
    c.req("POST", `/recipe-drafts/${id}/discard`, { expectedVersion, ...(recipe ? { recipe } : {}) });
  const restore = (c: Client, id: string, expectedVersion: number) => c.req("POST", `/recipe-drafts/${id}/restore`, { expectedVersion });
  const etag = async (c: Client, id: string) => (await c.req("GET", `/recipe-imports/${id}`)).headers.get("etag")!;
  const readDraft = async (c: Client, id: string) => (await c.req("GET", `/recipe-drafts/${id}`)).json as RecipeDraft;

  /** A batch of pages read and waiting to be checked. */
  async function readyBatch(c: Client, names: string[]) {
    const urls = names.map((name) => `${GZ}/${name.replaceAll(" ", "-")}.html`);
    urls.forEach((u, i) => web.set(u, { status: 200, body: recipePage({ name: names[i]!, url: u }) }));
    const { id } = await startImport(c, urls);
    await settle();
    const b = await batch(c, id);
    expect(b.items.map((i) => i.status)).toEqual(names.map(() => "ready"));
    return b;
  }

  it("discards at once, takes the row out of the ones to check, and puts everything back", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Scarto uno", "Scarto due"]);
    const [one] = b.items;
    expect(one!.draftVersion).toBe(0);
    const before = await etag(c, b.id);
    const draft = await readDraft(c, one!.draftId!);

    // The form's changes not saved travel with it.
    const edited = { ...(draft.recipe as RecipeInput), title: "Scarto uno, corretta" };
    const gone = await discard(c, draft.id, 0, edited);
    expect(gone.status).toBe(200);
    expect(gone.json).toMatchObject({ status: "discarded", version: 1, recipe: { title: "Scarto uno, corretta" } });
    const after = await batch(c, b.id);
    // An enum value the version online already reads: only its reason is new.
    expect(after.items[0]).toMatchObject({ status: "cancelled", errorCode: "DISCARDED", message: null, retryable: false, title: "Scarto uno, corretta", draftId: draft.id, draftVersion: 1 });
    expect(after.counts).toMatchObject({ ready: 1, cancelled: 1, failed: 0 });
    // Not «fermata»: nobody stopped the import.
    expect(after.status).toBe("done");
    expect(await etag(c, b.id)).not.toBe(before);
    const list = (await c.req("GET", "/recipe-imports")).json as { items: ImportBatch[] };
    expect(list.items.find((x) => x.id === b.id)!.counts.ready).toBe(1);

    // Again (double tap, answer lost): the same answer, nothing written.
    const tag = await etag(c, b.id);
    expect((await discard(c, draft.id, 0)).json).toMatchObject({ status: "discarded", version: 1 });
    expect((await discard(c, draft.id, 0, edited)).json).toMatchObject({ status: "discarded", version: 1 });
    expect((await discard(c, draft.id, 1)).status).toBe(200);
    // Other changes, or a version nobody has: refused, never a 200 that drops them.
    for (const v of [0, 1]) expect((await discard(c, draft.id, v, { ...edited, title: "Altra correzione" })).status).toBe(409);
    for (const v of [2, 7]) expect((await discard(c, draft.id, v)).json.error).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 1 });
    expect((await readDraft(c, draft.id)).recipe).toMatchObject({ title: "Scarto uno, corretta" });
    expect(await etag(c, b.id)).toBe(tag);

    // Discarded means closed: no saving, no «Salva la bozza», with a reason that can be read.
    const commit = await c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: 1, recipe: edited });
    expect(commit.status).toBe(409);
    expect(commit.json.error.message).toMatch(/l'hai scartata/);
    const patch = await c.req("PATCH", `/recipe-drafts/${draft.id}`, { expectedVersion: 1, recipe: edited });
    expect([patch.status, patch.json.error.message]).toEqual([409, expect.stringMatching(/l'hai scartata/)]);

    const back = await restore(c, draft.id, 1);
    expect(back.json).toMatchObject({ status: "ready", version: 2, recipe: { title: "Scarto uno, corretta" }, resolutions: draft.resolutions, notes: draft.notes });
    expect((await restore(c, draft.id, 1)).json).toMatchObject({ status: "ready", version: 2 });
    expect((await batch(c, b.id)).items[0]).toMatchObject({ status: "ready", errorCode: null, draftVersion: 2 });
    expect((await commitDraft(c, draft.id)).status).toBe(201);
  });

  it("asks for the version seen, and refuses a draft already saved", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Versione scarto"]);
    const id = b.items[0]!.draftId!;
    const recipe = (await readDraft(c, id)).recipe as RecipeInput;
    expect((await c.req("PATCH", `/recipe-drafts/${id}`, { expectedVersion: 0, recipe })).status).toBe(200);
    const stale = await discard(c, id, 0);
    expect([stale.status, stale.json.error.currentVersion]).toEqual([409, 1]);
    expect((await c.req("POST", `/recipe-drafts/${id}/discard`, {})).status).toBe(422);
    expect((await discard(c, id, 1)).status).toBe(200);
    expect((await restore(c, id, 1)).json.error.currentVersion).toBe(2);
    expect((await restore(c, id, 2)).status).toBe(200);

    expect((await commitDraft(c, id)).status).toBe(201);
    for (const res of [await discard(c, id, 4), await restore(c, id, 4)]) {
      expect([res.status, res.json.error.message]).toEqual([409, "Questa bozza è già stata salvata tra le tue ricette."]);
    }
    expect((await batch(c, b.id)).items[0]!.status).toBe("imported");
  });

  it("answers 404 to anyone else and to malformed ids, before looking at the body", async () => {
    const owner = await newUser();
    const b = await readyBatch(owner, ["Scarto di altri"]);
    const id = b.items[0]!.draftId!;
    const stranger = await newUser();
    const own = await readyBatch(stranger, ["Scarto mio"]);
    for (const action of ["discard", "restore"]) {
      expect((await stranger.req("POST", `/recipe-drafts/${id}/${action}`, {})).status).toBe(404);
      expect((await owner.req("POST", `/recipe-drafts/non-un-id/${action}`, { expectedVersion: 0 })).status).toBe(404);
      expect((await stranger.req("POST", `/recipe-imports/${b.id}/${action}`, {})).status).toBe(404);
      expect((await owner.req("POST", `/recipe-imports/non-un-id/${action}`, {})).status).toBe(404);
      // Someone else's draft in one's own batch.
      expect((await stranger.req("POST", `/recipe-imports/${own.id}/${action}`, { drafts: [{ id, expectedVersion: 0 }] })).status).toBe(404);
      expect((await new Client(ctx.app).req("POST", `/recipe-drafts/${id}/${action}`, { expectedVersion: 0 })).status).toBe(401);
    }
    expect((await readDraft(owner, id)).status).toBe("ready");
  });

  it("«Salva» and «Non la voglio» in two tabs: exactly one wins, and draft, row and catalog agree", async () => {
    const c = await newUser();
    const names = [1, 2, 3, 4, 5, 6].map((n) => `Gara scarto ${n}`);
    const b = await readyBatch(c, names);
    for (const it of b.items) {
      const draft = await readDraft(c, it.draftId!);
      const save = () => c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: 0, recipe: draft.recipe });
      const drop = () => discard(c, draft.id, 0);
      const [first, second] = await Promise.all(it.position % 2 ? [save(), drop()] : [drop(), save()]);
      expect([first!.status, second!.status].filter((x) => x === 409)).toHaveLength(1);
      const status = (await readDraft(c, draft.id)).status;
      const row = (await batch(c, b.id)).items[it.position]!;
      const recipes = await ctx.db.select().from(s.recipes).where(eq(s.recipes.canonicalUrl, draft.canonicalUrl));
      expect([status, row.status, recipes.length]).toEqual(status === "committed" ? ["committed", "imported", 1] : ["discarded", "cancelled", 0]);
    }
  });

  it("discards together exactly the ones seen, leaving those saved or changed meanwhile, and undoes it", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Insieme uno", "Insieme due", "Insieme tre", "Insieme quattro"]);
    const drafts = b.items.map((i) => ({ id: i.draftId!, expectedVersion: i.draftVersion! }));
    await commitDraft(c, drafts[0]!.id);
    const recipe = (await readDraft(c, drafts[1]!.id)).recipe as RecipeInput;
    await c.req("PATCH", `/recipe-drafts/${drafts[1]!.id}`, { expectedVersion: 0, recipe });
    const res = await c.req("POST", `/recipe-imports/${b.id}/discard`, { drafts });
    expect(res.status).toBe(200);
    const after = res.json as ImportBatch;
    expect(after.items.map((i) => i.status)).toEqual(["imported", "ready", "cancelled", "cancelled"]);
    expect(after.counts).toMatchObject({ ready: 1, cancelled: 2, imported: 1 });
    const undo = after.items.slice(2).map((i) => ({ id: i.draftId!, expectedVersion: i.draftVersion! }));
    const back = await c.req("POST", `/recipe-imports/${b.id}/restore`, { drafts: undo });
    expect((back.json as ImportBatch).items.map((i) => i.status)).toEqual(["imported", "ready", "ready", "ready"]);
    // Two tabs at once, in opposite orders: no deadlock, one result.
    const rest = (back.json as ImportBatch).items.slice(1).map((i) => ({ id: i.draftId!, expectedVersion: i.draftVersion! }));
    const both = await Promise.all([rest, [...rest].reverse()].map((d) => c.req("POST", `/recipe-imports/${b.id}/discard`, { drafts: d })));
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await batch(c, b.id)).counts).toMatchObject({ ready: 0, cancelled: 3 });
  });

  it("leaves out a draft deleted meanwhile, and answers 404 only when none is left", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Sparita uno", "Sparita due"]);
    const drafts = b.items.map((i) => ({ id: i.draftId!, expectedVersion: 0 }));
    await ctx.db.delete(s.recipeDrafts).where(eq(s.recipeDrafts.id, drafts[0]!.id));
    const res = await c.req("POST", `/recipe-imports/${b.id}/discard`, { drafts });
    expect(res.status).toBe(200);
    expect((res.json as ImportBatch).items[1]).toMatchObject({ status: "cancelled", errorCode: "DISCARDED" });
    expect((await c.req("POST", `/recipe-imports/${b.id}/discard`, { drafts: drafts.slice(0, 1) })).status).toBe(404);
  });

  it("put back after the same link was saved from another import, it says it updates that recipe", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Rimessa dopo", "Rimessa insieme"]);
    for (const it of b.items) await discard(c, it.draftId!, 0);
    const again = await startImport(c, b.items.map((i) => i.url));
    await settle();
    const saved: string[] = [];
    for (const it of (await batch(c, again.id)).items) saved.push((await commitDraft(c, it.draftId!)).json.recipeId);
    // From the draft, and from the list.
    expect((await restore(c, b.items[0]!.draftId!, 1)).json).toMatchObject({ status: "ready", existingRecipeId: saved[0] });
    await c.req("POST", `/recipe-imports/${b.id}/restore`, { drafts: [{ id: b.items[1]!.draftId!, expectedVersion: 1 }] });
    const rows = (await batch(c, b.id)).items;
    expect(rows).toMatchObject(saved.map((recipeId) => ({ status: "ready", updatesExisting: true, recipeId })));
    // The recipe deleted, then put back once more: nothing to update.
    await discard(c, rows[0]!.draftId!, 2);
    await ctx.db.delete(s.recipes).where(eq(s.recipes.id, saved[0]!));
    expect((await restore(c, rows[0]!.draftId!, 3)).json).toMatchObject({ existingRecipeId: null });
    expect((await batch(c, b.id)).items[0]).toMatchObject({ status: "ready", updatesExisting: false, recipeId: null });
  });

  it("put back after someone else saved the same page, the row says it is in the catalog", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Rimessa di altri"]);
    const id = b.items[0]!.draftId!;
    await discard(c, id, 0);
    const other = await newUser();
    const theirs = await startImport(other, [b.items[0]!.url]);
    await settle();
    const { recipeId } = (await commitDraft(other, (await batch(other, theirs.id)).items[0]!.draftId!)).json;
    expect((await restore(c, id, 1)).json).toMatchObject({ status: "ready", existingRecipeId: null });
    expect((await batch(c, b.id)).items[0]).toMatchObject({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId, updatesExisting: false });
  });

  it("promises only days on which the draft is sure to be there", async () => {
    const at = (iso: string) => new Date(iso);
    const day = (updatedAt: string, batchAt: string | null = updatedAt) => restorableUntil({ status: "discarded", updatedAt: at(updatedAt) }, batchAt ? at(batchAt) : null);
    // Discarded at 01:00 in Rome: it goes on the 29th, the 28th is the last whole day.
    expect(day("2026-12-22T00:00:00Z")).toBe("2026-12-28");
    expect(day("2026-12-22T14:00:00Z")).toBe("2026-12-28");
    // The import goes 30 days after it began, and its rows with it.
    expect(day("2026-12-22T14:00:00Z", "2026-11-25T14:00:00Z")).toBe("2026-12-24");
    expect(day("2026-12-22T14:00:00Z", null)).toBe("2026-12-28");
    expect(restorableUntil({ status: "ready", updatedAt: at("2026-12-22T14:00:00Z") }, null)).toBeNull();

    const c = await newUser();
    const b = await readyBatch(c, ["Data promessa"]);
    expect(b.items[0]!.restorableUntil).toBeNull();
    const gone = (await discard(c, b.items[0]!.draftId!, 0)).json as RecipeDraft;
    expect(gone.restorableUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await batch(c, b.id)).items[0]!.restorableUntil).toBe(gone.restorableUntil);
  });

  it("reads the same link again after discarding it, into a new draft", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Scarto e ripenso"]);
    const old = b.items[0]!;
    await discard(c, old.draftId!, 0);
    const again = await startImport(c, [old.url]);
    await settle();
    const fresh = (await batch(c, again.id)).items[0]!;
    expect(fresh).toMatchObject({ status: "ready", title: "Scarto e ripenso", draftVersion: 0 });
    expect(fresh.draftId).not.toBe(old.draftId);
    expect((await commitDraft(c, fresh.draftId!)).status).toBe(201);
    expect((await batch(c, b.id)).items[0]).toMatchObject({ status: "cancelled", errorCode: "DISCARDED" });
  });

  it("leaves the recipe a draft would have updated exactly as it is", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Scarto aggiornamento"]);
    const { url, draftId } = b.items[0]!;
    const { recipeId } = (await commitDraft(c, draftId!)).json;
    const read = async () => (await c.req("GET", `/recipes/${recipeId}`)).json as RecipeDetail;
    const before = await read();
    web.set(url, { status: 200, body: recipePage({ name: "Scarto aggiornamento", url, steps: ["Tutto diverso."] }) });
    const update = await startImport(c, [url]);
    await settle();
    const item = (await batch(c, update.id)).items[0]!;
    expect(item).toMatchObject({ status: "ready", updatesExisting: true, recipeId });
    await discard(c, item.draftId!, 0);
    expect(await read()).toEqual(before);
    expect((await batch(c, update.id)).items[0]).toMatchObject({ status: "cancelled", updatesExisting: false });
    await restore(c, item.draftId!, 1);
    expect((await batch(c, update.id)).items[0]).toMatchObject({ status: "ready", updatesExisting: true });
  });

  it("keeps saying «Scartata» after 7 days, when the draft is gone", async () => {
    const c = await newUser();
    const b = await readyBatch(c, ["Scarto vecchio"]);
    const id = b.items[0]!.draftId!;
    await discard(c, id, 0);
    const daysAhead = (n: number) => new Date(Date.now() + n * 24 * 60 * 60_000);
    await runRetention(ctx.db, ctx.config, daysAhead(ImportLimits.discardedDraftDays - 0.5));
    expect((await batch(c, b.id)).items[0]!.draftId).toBe(id);
    await runRetention(ctx.db, ctx.config, daysAhead(ImportLimits.discardedDraftDays + 0.5));
    expect((await batch(c, b.id)).items[0]).toMatchObject({ status: "cancelled", errorCode: "DISCARDED", draftId: null, draftVersion: null });
    expect((await restore(c, id, 1)).status).toBe(404);
  });
});
