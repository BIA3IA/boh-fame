import { BookmarkLimits, type ImportBatch, type RecipeBookmark, type RecipeBookmarkList, type RecipeDetail, type RecipeDraft, type RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mergePrincipalInto } from "../src/auth/accounts.ts";
import { createImportWorker } from "../src/import/runtime.ts";
import type { Resolver, Transport } from "../src/import/safe-fetch.ts";
import { RETENTION, runRetention } from "../src/jobs/retention.ts";
import type { JobWorker } from "../src/jobs/worker.ts";
import { type Client, createTestContext } from "./harness.ts";

/**
 * Microdata, the title-and-image fallback and bookmarks (docs/algoritmi/import.md §3.1, §3.3)
 * against a real database. The "web" is in memory, with synthetic pages written for these tests.
 */

const GZ = "https://ricette.giallozafferano.it";
const UNKNOWN = "https://www.sito-sconosciuto.it/ricette/torta-salata";

type Route = { status: number; body?: string };
const web = new Map<string, Route>();
const fetched: string[] = [];
const resolver: Resolver = async () => [{ address: "93.184.215.14", family: 4 }];
const transport: Transport = async ({ url }) => {
  fetched.push(url.href);
  const r = web.get(url.href) ?? { status: 404 };
  const body = Buffer.from(r.body ?? "");
  return {
    status: r.status,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: (async function* () {
      yield body;
    })(),
    dispose: () => {},
  };
};

const microdataPage = (name: string) => `<!doctype html><html><head><title>${name} | Sito</title></head><body>
<div itemscope itemtype="https://schema.org/Recipe">
  <h1 itemprop="name">${name}</h1>
  <div itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Autrice Microdata</span></div>
  <img itemprop="image" src="https://img.example.it/microdata.jpg">
  <span itemprop="recipeYield">2 persone</span>
  <meta itemprop="totalTime" content="PT25M">
  <meta itemprop="recipeCategory" content="Secondi piatti">
  <ul><li itemprop="recipeIngredient">2 uova</li><li itemprop="recipeIngredient">50 g di parmigiano grattugiato</li></ul>
  <ol><li itemprop="recipeInstructions">Sbattete le uova.</li><li itemprop="recipeInstructions">Cuocete in padella.</li></ol>
</div></body></html>`;

const titleOnlyPage = (title: string, path: string) => `<!doctype html><html><head><title>Sito di prova</title>
<meta property="og:title" content="${title}"><meta property="og:image" content="https://img.example.it${path}.jpg">
<link rel="canonical" href="${GZ}${path}"></head><body><p>Solo un articolo, nessuna ricetta.</p></body></html>`;

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let worker: JobWorker;
let clock = new Date();

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  clock = new Date(Date.now() + 1_000);
  worker = createImportWorker({ db: ctx.db, config: ctx.config, now: () => clock, resolver, transport });
});
afterAll(async () => {
  await ctx.dispose();
});
beforeEach(() => {
  fetched.length = 0;
});

async function settle() {
  for (let i = 0; i < 12; i++) {
    await worker.drain();
    const [{ n } = { n: 0 }] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(s.jobs)
      .where(sql`${s.jobs.status} in ('queued', 'running')`);
    if (n === 0) return;
    clock = new Date(clock.getTime() + 16 * 60_000);
  }
  throw new Error("jobs did not settle");
}

async function importOne(c: Client, url: string) {
  const res = await c.req("POST", "/recipe-imports", { urls: [url] });
  expect(res.status).toBe(202);
  await settle();
  const b = (await c.req("GET", `/recipe-imports/${(res.json as ImportBatch).id}`)).json as ImportBatch;
  return b.items[0]!;
}

const principalOf = async (c: Client) => (await c.req("GET", "/me")).json.principalId as string;

function ownRecipe(title: string): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 10, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText("200 g di farina\n2 uova"),
    steps: parseStepsText("Impastate."),
  };
}

describe("microdata (import.md §3.1, step 2)", () => {
  it("imports a page with microdata only, like a JSON-LD one, and records where it was read", async () => {
    const url = `${GZ}/Frittata-microdata.html`;
    web.set(url, { status: 200, body: microdataPage("Frittata al parmigiano") });
    const c = await ctx.account();
    const item = await importOne(c, url);
    expect(item).toMatchObject({ status: "ready", title: "Frittata al parmigiano", bookmarkId: null, bookmarkTitle: null });
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft).toMatchObject({ author: "Autrice Microdata", imageUrl: "https://img.example.it/microdata.jpg", canonicalUrl: url });
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.ingredients.map((l) => l.rawText)).toEqual(["2 uova", "50 g di parmigiano grattugiato"]);
    expect(recipe.steps.map((st) => st.text)).toEqual(["Sbattete le uova.", "Cuocete in padella."]);
    expect(recipe.categories).toEqual(["secondi"]);
    expect(draft.resolutions.title).toMatchObject({ method: "microdata:name", status: "confirmed" });

    const saved = await c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe });
    expect(saved.status).toBe(201);
    const [version] = await ctx.db
      .select({ provenance: s.recipeVersions.provenance })
      .from(s.recipeVersions)
      .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeVersions.id))
      .where(eq(s.recipes.id, saved.json.recipeId));
    expect(version!.provenance).toMatchObject({ adapter: "microdata", adapterVersion: "microdata-1", sourceUrl: url });
  });
});

describe("title and image only, and the bookmark (import.md §3.1 step 5, §3.3)", () => {
  it("ends TITLE_ONLY with the title found, never as a recipe, and offers a bookmark", async () => {
    // Tracking parameters go before the fetch (spec §8.6).
    const url = `${GZ}/Articolo-gnocchi.html?utm_source=prova`;
    web.set(`${GZ}/Articolo-gnocchi.html`, { status: 200, body: titleOnlyPage("Gnocchi di zucca &amp; salvia", "/Articolo-gnocchi.html") });
    const c = await ctx.account();
    const item = await importOne(c, url);
    expect(item).toMatchObject({
      status: "failed",
      errorCode: "TITLE_ONLY",
      retryable: false,
      title: "Gnocchi di zucca & salvia",
      message: "Abbiamo trovato solo titolo e foto: puoi salvarla come segnalibro o scriverla tu.",
      bookmarkId: null,
      bookmarkTitle: null,
    });
    expect(fetched).toEqual([`${GZ}/Articolo-gnocchi.html`]);
    // Not an import to save: someone else's title and nothing of theirs to credit.
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft.imageUrl).toBe("https://img.example.it/Articolo-gnocchi.html.jpg");
    const recipe = { ...(draft.recipe as RecipeInput), categories: ["primi"], ingredients: parseIngredientsText("1 kg di zucca") };
    const commit = await c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe });
    expect(commit.status).toBe(422);
    expect(commit.json.error.message).toMatch(/solo il titolo/);
    // «Riprova le non riuscite» leaves it alone.
    await c.req("POST", `/recipe-imports/${(await ctx.db.select().from(s.importItems).where(eq(s.importItems.id, item.id)))[0]!.batchId}/retry`, {});
    expect(fetched).toHaveLength(1);

    const saved = await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "Gnocchi di zucca" });
    expect(saved.status).toBe(201);
    const bookmark = saved.json as RecipeBookmark;
    // The canonical address and the image as read, the title as chosen; nothing fetched again.
    expect(bookmark).toMatchObject({
      url: `${GZ}/Articolo-gnocchi.html`,
      title: "Gnocchi di zucca",
      imageUrl: "https://img.example.it/Articolo-gnocchi.html.jpg",
      siteName: "GialloZafferano",
    });
    expect(fetched).toHaveLength(1);
    const [closed] = await ctx.db.select({ status: s.recipeDrafts.status }).from(s.recipeDrafts).where(eq(s.recipeDrafts.id, draft.id));
    expect(closed!.status).toBe("discarded");

    // The row says it is saved; saving again gives the same bookmark.
    const b = (await c.req("GET", `/recipe-imports/${(await ctx.db.select().from(s.importItems).where(eq(s.importItems.id, item.id)))[0]!.batchId}`)).json as ImportBatch;
    expect(b.items[0]!.bookmarkId).toBe(bookmark.id);
    expect(b.items[0]!.bookmarkTitle).toBe(bookmark.title);
    const again = await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "Altro titolo" });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ id: bookmark.id, title: "Gnocchi di zucca" });

    const list = (await c.req("GET", "/recipe-bookmarks")).json as RecipeBookmarkList;
    expect(list).toEqual({ items: [bookmark], limit: BookmarkLimits.perPrincipal });
    // Out of the catalog and of one's recipes: a bookmark is not a recipe.
    const mine = (await c.req("GET", "/recipes?mine=true")).json;
    expect(mine.items.map((r: { title: string }) => r.title)).not.toContain("Gnocchi di zucca");
  });

  it("«Non la voglio» on a page with only a title, and back (import.md §4.3)", async () => {
    const url = `${GZ}/Articolo-scartato.html`;
    web.set(url, { status: 200, body: titleOnlyPage("Zuppa da scartare", "/Articolo-scartato.html") });
    const c = await ctx.account();
    const item = await importOne(c, url);
    const row = async () => {
      const [i] = await ctx.db.select().from(s.importItems).where(eq(s.importItems.id, item.id));
      return ((await c.req("GET", `/recipe-imports/${i!.batchId}`)).json as ImportBatch).items[0]!;
    };
    expect((await c.req("POST", `/recipe-drafts/${item.draftId}/discard`, { expectedVersion: item.draftVersion })).status).toBe(200);
    expect(await row()).toMatchObject({ status: "cancelled", errorCode: "DISCARDED", title: "Zuppa da scartare" });
    // Nothing to save as a bookmark until it comes back.
    expect((await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "Zuppa" })).status).toBe(422);
    expect((await c.req("POST", `/recipe-drafts/${item.draftId}/restore`, { expectedVersion: 1 })).status).toBe(200);
    expect(await row()).toMatchObject({ status: "failed", errorCode: "TITLE_ONLY", message: item.message, retryable: false });

    // Saved as a bookmark (which closes the draft), the bookmark taken away: the row can still be discarded.
    const saved = await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "Zuppa" });
    expect(saved.status).toBe(201);
    await c.req("DELETE", `/recipe-bookmarks/${saved.json.id}`);
    expect((await c.req("POST", `/recipe-drafts/${item.draftId}/discard`, { expectedVersion: 2 })).status).toBe(200);
    expect(await row()).toMatchObject({ status: "cancelled", errorCode: "DISCARDED" });
  });

  it("links a page someone already made public, even when it now has only a title", async () => {
    const url = `${GZ}/Ora-solo-titolo.html`;
    web.set(url, { status: 200, body: microdataPage("Uova strapazzate") });
    const first = await ctx.account();
    const firstItem = await importOne(first, url);
    const draft = (await first.req("GET", `/recipe-drafts/${firstItem.draftId}`)).json as RecipeDraft;
    const committed = await first.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe: draft.recipe });
    expect(committed.status).toBe(201);

    // The page lost its recipe; the link is not the canonical one, so the worker reads it and
    // finds the public recipe through the canonical address.
    web.set(`${url}?pagina=2`, { status: 200, body: titleOnlyPage("Uova strapazzate", "/Ora-solo-titolo.html") });
    const second = await ctx.account();
    const item = await importOne(second, `${url}?pagina=2`);
    expect(item).toMatchObject({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", recipeId: committed.json.recipeId });
    // The one who imported it finds it among theirs.
    const again = await importOne(first, `${url}?pagina=2`);
    expect(again).toMatchObject({ status: "duplicate", errorCode: "ALREADY_IMPORTED", recipeId: committed.json.recipeId, message: "È già tra le tue ricette." });
  });

  it("saves a site we do not read as a bookmark with the owner's title, without opening it", async () => {
    const c = await ctx.account();
    const res = await c.req("POST", "/recipe-imports", { urls: [`${UNKNOWN}?utm_campaign=x`] });
    const item = (res.json as ImportBatch).items[0]!;
    expect(item).toMatchObject({ status: "failed", errorCode: "UNSUPPORTED_SOURCE", sourceName: null, title: null });
    expect((await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "  " })).status).toBe(422);
    const saved = await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "Torta salata della zia" });
    expect(saved.status).toBe(201);
    expect(saved.json).toMatchObject({ url: UNKNOWN, title: "Torta salata della zia", imageUrl: null, siteName: "sito-sconosciuto.it" });
    expect(fetched).toEqual([]);
  });

  it("saves a page of a suspended source, and a title-only row whose draft is gone, from the link pasted", async () => {
    const c = await ctx.account();
    await ctx.db.update(s.recipeSources).set({ status: "degraded" }).where(eq(s.recipeSources.key, "giallozafferano"));
    try {
      const suspended = await importOne(c, `${GZ}/Sospesa.html`);
      expect(suspended).toMatchObject({ status: "failed", errorCode: "SOURCE_DISABLED" });
      const saved = await c.req("POST", "/recipe-bookmarks", { importItemId: suspended.id, title: "Da riprovare" });
      expect(saved.status).toBe(201);
      expect(saved.json).toMatchObject({ url: `${GZ}/Sospesa.html`, title: "Da riprovare", imageUrl: null });
      expect(fetched).toEqual([]);
    } finally {
      await ctx.db.update(s.recipeSources).set({ status: "enabled" }).where(eq(s.recipeSources.key, "giallozafferano"));
    }

    const url = `${GZ}/Solo-titolo-senza-bozza.html`;
    web.set(url, { status: 200, body: titleOnlyPage("Senza bozza", "/Canonica-senza-bozza.html") });
    const item = await importOne(c, url);
    expect(item).toMatchObject({ status: "failed", errorCode: "TITLE_ONLY" });
    // The draft was purged (or never kept): the bookmark falls back on the link pasted, without image.
    await ctx.db.execute(sql`delete from recipe_drafts where id = (select draft_id from import_items where id = ${item.id})`);
    const saved = await c.req("POST", "/recipe-bookmarks", { importItemId: item.id, title: "Senza bozza" });
    expect(saved.status).toBe(201);
    expect(saved.json).toMatchObject({ url, imageUrl: null });
  });

  it("refuses rows that do not offer a bookmark, and anything not one's own (404)", async () => {
    const url = `${GZ}/Pronta-da-controllare.html`;
    web.set(url, { status: 200, body: microdataPage("Pronta da controllare") });
    const c = await ctx.account();
    const ready = await importOne(c, url);
    expect((await c.req("POST", "/recipe-bookmarks", { importItemId: ready.id, title: "No" })).status).toBe(422);
    const tiktok = (await c.req("POST", "/recipe-imports", { urls: ["https://www.tiktok.com/@cuoca/live"] })).json as ImportBatch;
    expect(tiktok.items[0]).toMatchObject({ errorCode: "UNSUPPORTED_SOURCE", sourceName: "TikTok" });
    expect((await c.req("POST", "/recipe-bookmarks", { importItemId: tiktok.items[0]!.id, title: "No" })).status).toBe(422);

    const unknown = (await c.req("POST", "/recipe-imports", { urls: [`${UNKNOWN}-2`] })).json as ImportBatch;
    const other = await ctx.account();
    expect((await other.req("POST", "/recipe-bookmarks", { importItemId: unknown.items[0]!.id, title: "Non mia" })).status).toBe(404);
    const mine = (await c.req("POST", "/recipe-bookmarks", { importItemId: unknown.items[0]!.id, title: "Mia" })).json as RecipeBookmark;
    expect((await other.req("GET", `/recipe-bookmarks/${mine.id}`)).status).toBe(404);
    expect((await other.req("DELETE", `/recipe-bookmarks/${mine.id}`)).status).toBe(404);
    expect((await other.req("GET", "/recipe-bookmarks")).json.items).toEqual([]);
    expect((await c.req("GET", "/recipe-bookmarks/not-a-uuid")).status).toBe(404);
    expect((await c.req("DELETE", "/recipe-bookmarks/not-a-uuid")).status).toBe(404);
    // A guest has no recipes, so no bookmarks.
    const guest = await ctx.account();
    await ctx.db.execute(sql`update principals set kind = 'guest' where id = ${await principalOf(guest)}`);
    expect((await guest.req("GET", "/recipe-bookmarks")).status).toBe(403);

    expect((await c.req("GET", `/recipe-bookmarks/${mine.id}`)).json).toEqual(mine);
    expect((await c.req("DELETE", `/recipe-bookmarks/${mine.id}`)).status).toBe(204);
    expect((await c.req("GET", `/recipe-bookmarks/${mine.id}`)).status).toBe(404);
  });

  it("keeps at most BookmarkLimits.perPrincipal bookmarks per person", async () => {
    const c = await ctx.account();
    const owner = await principalOf(c);
    await ctx.db.insert(s.recipeBookmarks).values(
      Array.from({ length: BookmarkLimits.perPrincipal }, (_, i) => ({ ownerPrincipalId: owner, url: `${UNKNOWN}/riempi-${i}`, title: `Segnalibro ${i}` })),
    );
    const b = (await c.req("POST", "/recipe-imports", { urls: [`${UNKNOWN}/uno-di-troppo`] })).json as ImportBatch;
    const res = await c.req("POST", "/recipe-bookmarks", { importItemId: b.items[0]!.id, title: "Uno di troppo" });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe("LIMIT_REACHED");
  });
});

describe("«Scrivila tu» from a bookmark (import.md §3.3)", () => {
  it("writes an own recipe that cites the link in every revision, and the bookmark is done", async () => {
    const c = await ctx.account();
    const b = (await c.req("POST", "/recipe-imports", { urls: [`${UNKNOWN}/crostata`] })).json as ImportBatch;
    const bookmark = (await c.req("POST", "/recipe-bookmarks", { importItemId: b.items[0]!.id, title: "Crostata" })).json as RecipeBookmark;

    const other = await ctx.account();
    expect((await other.req("POST", "/recipes", { ...ownRecipe("Crostata rubata"), bookmarkId: bookmark.id })).status).toBe(404);
    expect((await other.req("GET", "/recipes?mine=true")).json.items).toEqual([]);

    const created = await c.req("POST", "/recipes", { ...ownRecipe("Crostata di casa"), bookmarkId: bookmark.id });
    expect(created.status).toBe(201);
    const recipe = created.json as RecipeDetail;
    expect(recipe).toMatchObject({ visibility: "private", attribution: { sourceKey: "own", url: `${UNKNOWN}/crostata` } });
    expect((await c.req("GET", "/recipe-bookmarks")).json.items).toEqual([]);
    // Not an import: the bookmark's link is cited, not the recipe's canonical address.
    const [row] = await ctx.db.select({ canonicalUrl: s.recipes.canonicalUrl }).from(s.recipes).where(eq(s.recipes.id, recipe.id));
    expect(row!.canonicalUrl).toBeNull();
    expect((await c.req("GET", "/recipe-imports/recipes")).json.total).toBe(0);

    const revised = await c.req("POST", `/recipes/${recipe.id}/versions`, { expectedVersion: recipe.version, recipe: ownRecipe("Crostata di casa, meglio") });
    expect(revised.status).toBe(201);
    expect((revised.json as RecipeDetail).attribution.url).toBe(`${UNKNOWN}/crostata`);
    // In lists too, and for anyone once it is public.
    const list = (await c.req("GET", "/recipes?mine=true")).json;
    expect(list.items.find((r: { id: string }) => r.id === recipe.id).attribution.url).toBe(`${UNKNOWN}/crostata`);
    // A recipe written without a bookmark cites nothing.
    const plain = (await c.req("POST", "/recipes", ownRecipe("Senza link"))).json as RecipeDetail;
    expect(plain.attribution.url).toBeNull();
  });
});

describe("bookmarks and the account's data", () => {
  async function withBookmark(c: Client, path: string, title: string) {
    const b = (await c.req("POST", "/recipe-imports", { urls: [`${UNKNOWN}/${path}`] })).json as ImportBatch;
    return (await c.req("POST", "/recipe-bookmarks", { importItemId: b.items[0]!.id, title })).json as RecipeBookmark;
  }

  it("are in the export and go with the account", async () => {
    const c = await ctx.account();
    await withBookmark(c, "da-esportare", "Da esportare");
    const exported = await c.req("GET", "/me/export");
    expect(exported.json.bookmarks).toEqual([expect.objectContaining({ url: `${UNKNOWN}/da-esportare`, title: "Da esportare", imageUrl: null })]);
    const owner = await principalOf(c);
    expect((await c.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect(await ctx.db.select().from(s.recipeBookmarks).where(eq(s.recipeBookmarks.ownerPrincipalId, owner))).toEqual([]);
  });

  it("outlive the import batch they were saved from, and go with an idle account", async () => {
    const c = await ctx.account();
    const bookmark = await withBookmark(c, "batch-vecchio", "Batch vecchio");
    const owner = await principalOf(c);
    const old = new Date(Date.now() - (RETENTION.importBatchesDays + 1) * 24 * 60 * 60 * 1000);
    await ctx.db.update(s.importBatches).set({ createdAt: old }).where(eq(s.importBatches.ownerPrincipalId, owner));
    await runRetention(ctx.db, ctx.config, new Date());
    expect(await ctx.db.select().from(s.importBatches).where(eq(s.importBatches.ownerPrincipalId, owner))).toEqual([]);
    const [kept] = await ctx.db.select().from(s.recipeBookmarks).where(eq(s.recipeBookmarks.id, bookmark.id));
    expect(kept).toMatchObject({ title: "Batch vecchio", importItemId: null });

    const idle = new Date(Date.now() - (ctx.config.ACCOUNT_IDLE_DAYS + 1) * 24 * 60 * 60 * 1000);
    await ctx.db.update(s.principals).set({ lastActiveAt: idle, expiresAt: idle }).where(eq(s.principals.id, owner));
    await runRetention(ctx.db, ctx.config, new Date());
    expect(await ctx.db.select().from(s.recipeBookmarks).where(eq(s.recipeBookmarks.id, bookmark.id))).toEqual([]);
  });

  it("move to the account on guest → account merge; the same link on both sides stays once", async () => {
    const guest = await ctx.account();
    const account = await ctx.account();
    const guestId = await principalOf(guest);
    const accountId = await principalOf(account);
    const shared = await withBookmark(guest, "su-tutti-e-due", "Dell'ospite");
    const onlyGuest = await withBookmark(guest, "solo-ospite", "Solo dell'ospite");
    const accounts = await withBookmark(account, "su-tutti-e-due", "Dell'account");
    await ctx.db.update(s.principals).set({ kind: "guest" }).where(eq(s.principals.id, guestId));

    await ctx.db.transaction((tx) => mergePrincipalInto(tx, guestId, accountId));
    const rows = await ctx.db.select().from(s.recipeBookmarks).where(eq(s.recipeBookmarks.ownerPrincipalId, accountId));
    expect(rows.map((r) => [r.id, r.title]).sort()).toEqual(
      [
        [accounts.id, "Dell'account"],
        [onlyGuest.id, "Solo dell'ospite"],
      ].sort(),
    );
    expect(await ctx.db.select().from(s.recipeBookmarks).where(eq(s.recipeBookmarks.id, shared.id))).toEqual([]);
  });
});
