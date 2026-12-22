import type { CaptionRecipeExtraction, ImportBatch, RecipeDetail, RecipeDraft, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { parseIngredientsText } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AiProvider } from "../src/ai/provider.ts";
import { validateCaptionExtraction } from "../src/import/caption-ai.ts";
import { createImportWorker } from "../src/import/runtime.ts";
import type { Resolver, Transport } from "../src/import/safe-fetch.ts";
import { captionNeedsAI, normalizeTikTokInput, parseTikTokVideoUrl, withDeadline } from "../src/import/tiktok.ts";
import type { JobWorker } from "../src/jobs/worker.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * TikTok import against a real database, with an in-memory oEmbed endpoint and
 * short-link redirects. Captions are synthetic. No real network, no real model.
 */

const PUBLIC = "93.184.215.14";
const VIDEO = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000001";
const oembedUrl = (video: string) => `https://www.tiktok.com/oembed?url=${encodeURIComponent(video)}`;

const RECIPE_CAPTION = `Pasta al limone in 15 minuti 🍋
Ingredienti per 2 persone:
🍝 160 g di spaghetti
🍋 1 limone
🧀 40 g di parmigiano
🧈 20 g di burro
Procedimento:
1. Cuocete la pasta.
2. Mantecate con burro, scorza e succo di limone.
3. Aggiungete il parmigiano.
#pasta #limone #ricettefacili`;
const MESSY_CAPTION = "pasta cremosa con zucchine e pecorino, fatta in un attimo: zucchine a pezzetti in padella poi pasta e pecorino e via 😋 #pasta #zucchine";

type Route = { status: number; body?: string; headers?: Record<string, string> };
const web = new Map<string, Route>();
const fetched: string[] = [];
const resolver: Resolver = async () => [{ address: PUBLIC, family: 4 }];
const transport: Transport = async ({ url }) => {
  fetched.push(url.href);
  const r = web.get(url.href) ?? { status: 404 };
  const body = Buffer.from(r.body ?? "");
  return {
    status: r.status,
    headers: { "content-type": "application/json; charset=utf-8", ...r.headers },
    body: (async function* () {
      yield body;
    })(),
    dispose: () => {},
  };
};

function oembed(video: string, caption: string | null, extra: Record<string, unknown> = {}) {
  const handle = /@([\w.-]+)/.exec(video)![1];
  web.set(oembedUrl(video), {
    status: 200,
    body: JSON.stringify({
      version: "1.0",
      type: "video",
      ...(caption === null ? {} : { title: caption }),
      author_name: "Cuoca Finta",
      author_url: `https://www.tiktok.com/@${handle}`,
      author_unique_id: handle,
      thumbnail_url: "https://p16-sign.tiktokcdn.example/obj/thumb.jpeg?x-expires=1",
      embed_product_id: /video\/(\d+)/.exec(video)![1],
      provider_name: "TikTok",
      html: '<blockquote class="tiktok-embed"></blockquote>',
      ...extra,
    }),
  });
}

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let clock = new Date();
const now = () => clock;
const aiCalls: string[] = [];
let aiAnswer: CaptionRecipeExtraction | null = null;
const fakeAI: AiProvider = {
  name: "anthropic",
  verify: async () => "ok",
  extractCaption: async (_key, caption) => {
    aiCalls.push(caption);
    const extraction = validateCaptionExtraction(aiAnswer);
    return extraction ? { ok: true, extraction } : { ok: false, reason: "invalid" };
  },
  extractPage: async () => {
    throw new Error("a video is not a page");
  },
};
let worker: JobWorker;
/** The registry as seeded, before the tests switch the AI permission. */
let initialSources: { recipeSources: { key: string; permissions: Record<string, boolean> }[] };

async function settle(rounds = 12) {
  for (let i = 0; i < rounds; i++) {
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

async function setAIPermission(allowed: boolean) {
  await ctx.db.execute(
    sql`update recipe_sources set permissions = jsonb_set(permissions, '{sendToAIAllowed}', ${allowed ? sql`'true'::jsonb` : sql`'false'::jsonb`}) where key = 'tiktok'`,
  );
}

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, aiKeys: true });
  clock = new Date(Date.now() + 1_000);
  initialSources = (await new Client(ctx.app).req("GET", "/sources")).json;
  // Every account has a key here (ai-keys.test.ts covers the others): the registry permission decides.
  worker = createImportWorker({ db: ctx.db, config: ctx.config, now, resolver, transport, aiProvider: fakeAI });
});
afterAll(async () => ctx?.dispose());
beforeEach(async () => {
  fetched.length = 0;
  aiCalls.length = 0;
  aiAnswer = null;
  await setAIPermission(false);
});

async function importOne(c: Client, url: string) {
  const res = await c.req("POST", "/recipe-imports", { urls: [url] });
  expect(res.status).toBe(202);
  await settle();
  const batch = (await c.req("GET", `/recipe-imports/${(res.json as ImportBatch).id}`)).json as ImportBatch;
  return batch.items[0]!;
}

/** Pantries, lists, own recipes and history need an account. */
async function signedIn() {
  return ctx.account();
}

describe("TikTok URLs", () => {
  it("recognizes video links and share short links, dropping tracking", () => {
    expect(parseTikTokVideoUrl(new URL(`${VIDEO}?is_from_webapp=1&sender_device=pc`))?.canonicalUrl).toBe(VIDEO);
    expect(normalizeTikTokInput(new URL("https://m.tiktok.com/@cuoca.finta/video/7300000000000000001/"))).toBe(VIDEO);
    expect(normalizeTikTokInput(new URL("https://vm.tiktok.com/ZMabc123/?_r=1"))).toBe("https://vm.tiktok.com/ZMabc123/");
    expect(normalizeTikTokInput(new URL("https://www.tiktok.com/t/ZTxyz789/"))).toBe("https://www.tiktok.com/t/ZTxyz789/");
    expect(normalizeTikTokInput(new URL("https://www.tiktok.com/@cuoca.finta"))).toBeNull();
    expect(normalizeTikTokInput(new URL("https://www.tiktok.com/@cuoca.finta/photo/7300000000000000001"))).toBeNull();
  });

  it("refuses a TikTok link that is not a video before fetching anything", async () => {
    const c = await signedIn();
    const res = await c.req("POST", "/recipe-imports", { urls: ["https://www.tiktok.com/@cuoca.finta"] });
    expect(res.json.items[0]).toMatchObject({ status: "failed", errorCode: "UNSUPPORTED_SOURCE" });
    expect(res.json.items[0].message).toMatch(/non porta a un video/);
    expect(fetched).toEqual([]);
  });

  it("lists TikTok in the source registry: public imports, AI on (22/12/2026) as for «Altri siti» and nowhere else", async () => {
    const reg = initialSources;
    const tiktok = reg.recipeSources.find((x: { key: string }) => x.key === "tiktok");
    expect(tiktok).toMatchObject({ status: "enabled", parserVersion: "tiktok-oembed-1" });
    expect(tiktok?.permissions).toEqual({
      fetchAllowed: true,
      storePrivateAllowed: true,
      publishMetadataAllowed: true,
      publishInstructionsAllowed: true,
      publishImagesAllowed: true,
      sendToAIAllowed: true,
    });
    for (const src of reg.recipeSources) expect(src.permissions.sendToAIAllowed, src.key).toBe(src.key === "tiktok" || src.key === "web");
  });
});

describe("TikTok import", () => {
  it("reads only the oEmbed answer and builds a reviewable draft from the caption", async () => {
    oembed(VIDEO, RECIPE_CAPTION);
    const c = await signedIn();
    const item = await importOne(c, `${VIDEO}?is_from_webapp=1`);
    expect(item).toMatchObject({ status: "ready", sourceName: "TikTok", url: VIDEO, title: "Pasta al limone in 15 minuti" });
    // Never the video page, the video or the thumbnail: only the oEmbed endpoint.
    expect(fetched).toEqual([oembedUrl(VIDEO)]);

    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft).toMatchObject({ sourceKey: "tiktok", canonicalUrl: VIDEO, author: "@cuoca.finta", imageUrl: null });
    expect(draft.video).toMatchObject({
      url: VIDEO,
      authorName: "Cuoca Finta",
      authorUrl: "https://www.tiktok.com/@cuoca.finta",
      caption: RECIPE_CAPTION,
      extraction: "caption",
    });
    expect(draft.video!.thumbnailUrl).toMatch(/^https:\/\/p16-sign/);
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.yield).toMatchObject({ kind: "servings", value: "2" });
    expect(recipe.ingredients.map((i) => i.rawText)).toEqual(["160 g di spaghetti", "1 limone", "40 g di parmigiano", "20 g di burro"]);
    expect(recipe.steps).toHaveLength(3);
    expect(recipe.times.totalMinutes).toBe(15);
    expect(draft.notes.map((n) => n.message).join("\n")).toMatch(/didascalia del video/);
    expect(aiCalls).toEqual([]);
  });

  it("resolves a short link from its redirect alone, then commits a public recipe that credits the video", async () => {
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000002";
    web.set("https://vm.tiktok.com/ZMabc123/", { status: 301, headers: { location: `${video}?_r=1&_t=8abc` } });
    oembed(video, RECIPE_CAPTION.replace("Pasta al limone", "Pasta al limone bis"));
    const c = await signedIn();
    const item = await importOne(c, "https://vm.tiktok.com/ZMabc123/?_r=1");
    expect(item.status).toBe("ready");
    expect(fetched).toEqual(["https://vm.tiktok.com/ZMabc123/", oembedUrl(video)]);

    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft.canonicalUrl).toBe(video);
    const commit = await c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe: draft.recipe });
    expect(commit.status).toBe(201);
    const detail = (await c.req("GET", `/recipes/${commit.json.recipeId}`)).json as RecipeDetail;
    // Public since 18/12/2026; the thumbnail is never kept, so there is no photo.
    expect(detail).toMatchObject({ visibility: "public", isOwn: true, imageUrl: null });
    expect(detail.attribution).toEqual({ sourceKey: "tiktok", sourceName: "TikTok", author: "@cuoca.finta", url: video });
    const [v] = await ctx.db.select({ provenance: s.recipeVersions.provenance }).from(s.recipeVersions).where(eq(s.recipeVersions.recipeId, commit.json.recipeId));
    expect(v!.provenance).toMatchObject({ adapter: "tiktok-oembed", adapterVersion: "tiktok-oembed-1", extraction: "caption", sourceKey: "tiktok" });
    // Everyone reads it, guests too, always with the author and the link to the video.
    const guest = new Client(ctx.app);
    await guest.guest();
    const seen = await guest.req("GET", `/recipes/${commit.json.recipeId}`);
    expect(seen.status).toBe(200);
    expect(seen.json).toMatchObject({ isOwn: false, attribution: { author: "@cuoca.finta", url: video }, capabilities: { canEdit: false, canShowInstructions: true } });

    // Someone else pasting the same video is sent to it: no second copy.
    const other = await signedIn();
    const dup = await other.req("POST", "/recipe-imports", { urls: [video] });
    expect(dup.status).toBe(409);
    expect(dup.json.error).toMatchObject({ code: "DUPLICATE_RECIPE", details: { recipeId: commit.json.recipeId } });

    // Importing the same unchanged video again creates nothing.
    const again = await importOne(c, video);
    expect(again).toMatchObject({ status: "duplicate", errorCode: "ALREADY_IMPORTED" });
  });

  it("never follows a short link off TikTok", async () => {
    web.set("https://vt.tiktok.com/ZSevil99/", { status: 302, headers: { location: "https://evil.example/@x/video/7300000000000000009" } });
    const c = await signedIn();
    const item = await importOne(c, "https://vt.tiktok.com/ZSevil99/");
    expect(item).toMatchObject({ status: "failed", errorCode: "UNSUPPORTED_SOURCE" });
    expect(fetched.some((u) => u.includes("evil.example"))).toBe(false);
  });

  it("explains a private or removed video", async () => {
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000003";
    web.set(oembedUrl(video), { status: 400, body: '{"code":400,"message":"Something went wrong"}' });
    const item = await importOne(await signedIn(), video);
    expect(item).toMatchObject({ status: "failed", errorCode: "RECIPE_NOT_FOUND", retryable: false });
    expect(item.message).toMatch(/privato|rimosso/);
  });

  it("says plainly when the recipe is only in the video, and keeps the link for the user to fill in", async () => {
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000004";
    oembed(video, "Ricetta completa nel video 😍 salvala per dopo! #ricette #fyp");
    const c = await signedIn();
    const item = await importOne(c, video);
    expect(item.status).toBe("ready");
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.ingredients).toEqual([]);
    expect(recipe.title).toBe("Ricetta di @cuoca.finta");
    const text = draft.notes.map((n) => n.message).join("\n");
    expect(text).toMatch(/spiegata solo nel video/);
    expect(text).toMatch(/provvisorio/);
    expect(draft.video?.url).toBe(video);

    // The user writes the ingredients while watching, then saves: with a category, which the
    // caption did not give (docs/algoritmi/import.md §6.2).
    const filled = { ...recipe, title: "Torta salata della cuoca", ingredients: parseIngredientsText("1 rotolo di pasta sfoglia\n200 g di ricotta") };
    const noCategory = await c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe: { ...filled, categories: [] } });
    expect(noCategory.status).toBe(422);
    const commit = await c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe: { ...filled, categories: ["piatti_unici"] } });
    expect(commit.status).toBe(201);
  });

  it("copes with an oEmbed answer without caption", async () => {
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000005";
    oembed(video, null);
    const c = await signedIn();
    const item = await importOne(c, video);
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft.video?.caption).toBeNull();
    expect(draft.notes[0]!.message).toMatch(/non ci ha dato la didascalia/);
  });
});

describe("TikTok captions that the title does not carry", () => {
  it("reads the caption from the embed markup when the answer has no title, and builds the draft from it", async () => {
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000020";
    oembed(video, null, {
      html: `<blockquote class="tiktok-embed" cite="${video}" data-video-id="7300000000000000020"> <section> <a target="_blank" title="@cuoca.finta" href="https://www.tiktok.com/@cuoca.finta?refer=embed">@cuoca.finta</a> <p>Easy pancakes 🥞<br>Ingredients:<br>2 eggs<br>1 cup milk<br>2 tbsp sugar<br>Method:<br>1. Mix everything<br>2. Cook in a pan</p> <a target="_blank" title="♬ original sound" href="https://www.tiktok.com/music/x">♬ original sound</a> </section> </blockquote>`,
    });
    const c = await signedIn();
    const item = await importOne(c, video);
    expect(item.status).toBe("ready");
    expect(fetched).toEqual([oembedUrl(video)]);
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft.video?.caption).toBe("Easy pancakes 🥞\nIngredients:\n2 eggs\n1 cup milk\n2 tbsp sugar\nMethod:\n1. Mix everything\n2. Cook in a pan");
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.title).toBe("Easy pancakes");
    expect(recipe.ingredients.map((l) => l.rawText)).toEqual(["2 eggs", "1 tazza di milk", "2 cucchiai di sugar"]);
    expect(draft.notes.map((n) => n.message).join("\n")).toMatch(/La didascalia è in inglese/);
  });
});

describe("optional AI extraction", () => {
  const aiResult: CaptionRecipeExtraction = {
    isRecipe: true,
    title: "Pasta cremosa zucchine e pecorino",
    servings: null,
    totalMinutes: null,
    ingredients: [
      { section: null, text: "pasta" },
      { section: null, text: "zucchine" },
      { section: null, text: "pecorino" },
    ],
    steps: [
      { section: null, text: "Cuocete le zucchine a pezzetti in padella." },
      { section: null, text: "Unite la pasta e il pecorino." },
    ],
  };

  it("is never used while the source does not allow sending content to AI", async () => {
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000010";
    oembed(video, MESSY_CAPTION);
    aiAnswer = aiResult;
    const c = await signedIn();
    const item = await importOne(c, video);
    expect(aiCalls).toEqual([]);
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft.video?.extraction).toBe("caption");
  });

  it("with the permission on, sends only the caption and marks the draft as AI-read, still to review", async () => {
    await setAIPermission(true);
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000011";
    oembed(video, MESSY_CAPTION);
    aiAnswer = aiResult;
    const c = await signedIn();
    const item = await importOne(c, video);
    expect(aiCalls).toEqual([MESSY_CAPTION]);
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft.status).toBe("ready"); // a suggestion, never a saved recipe
    expect(draft.video?.extraction).toBe("ai");
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.title).toBe("Pasta cremosa zucchine e pecorino");
    expect(recipe.ingredients.map((i) => [i.name, i.quantityKind])).toEqual([
      ["pasta", "unspecified"],
      ["zucchine", "unspecified"],
      ["pecorino", "unspecified"],
    ]);
    expect(recipe.yield.value).toBeNull(); // nothing invented
    expect(draft.notes.map((n) => n.message).join("\n")).toMatch(/modello AI/);
  });

  it("is skipped when the caption already has a clear list", async () => {
    await setAIPermission(true);
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000012";
    oembed(video, RECIPE_CAPTION);
    aiAnswer = aiResult;
    await importOne(await signedIn(), video);
    expect(aiCalls).toEqual([]);
  });

  it("falls back to the caption reading when the model answer is invalid or not a recipe", async () => {
    await setAIPermission(true);
    const video = "https://www.tiktok.com/@cuoca.finta/video/7300000000000000013";
    oembed(video, MESSY_CAPTION);
    aiAnswer = { ...aiResult, ingredients: [{ section: null, text: "x".repeat(400) }] };
    const c = await signedIn();
    const item = await importOne(c, video);
    expect(aiCalls).toHaveLength(1);
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    expect(draft.video?.extraction).toBe("caption");
    expect(draft.notes.map((n) => n.message).join("\n")).toMatch(/risposta che non possiamo usare/);
  });

  it.each<[string, string, number | null, number | null]>([
    ["Torta di mele, farina e burro a sentimento: pronta in mezz'ora", "keeps half an hour", 30, 30],
    ["Lazy roast with potatoes and butter, forget it for 1.5 hours", "keeps an hour and a half", 90, 90],
    ["Arrosto con patate e burro, dimenticatelo nel forno per 1,5 ore", "keeps an hour and a half with a comma", 90, 90],
    ["Arrosto con patate e burro, dimenticatelo nel forno per 1,5 ore", "removes the five hours after the comma", 300, null],
    ["Arrosto con patate e burro, dimenticatelo nel forno per 1.30 h", "keeps the minutes after the point", 90, 90],
    ["Arrosto con patate e burro, dimenticatelo nel forno per 1.3 ore", "does not take one digit for minutes", 90, null],
    ["Frittata al forno con patate, cipolle, uova 3,1 ora e si mangia", "keeps the hour after a list", 60, 60],
    ["Frittata con 3 uova, patate e cipolle, come la faceva la nonna", "removes the hours read from the eggs", 180, null],
  ])("%s: %s", async (caption, _what, minutes, kept) => {
    await setAIPermission(true);
    const video = `https://www.tiktok.com/@cuoca.finta/video/73000000000000003${String(minutes)}${caption.length}`;
    oembed(video, caption);
    aiAnswer = { ...aiResult, totalMinutes: minutes, servings: 7 };
    const c = await signedIn();
    const item = await importOne(c, video);
    expect(aiCalls).toHaveLength(1);
    const draft = (await c.req("GET", `/recipe-drafts/${item.draftId}`)).json as RecipeDraft;
    const recipe = draft.recipe as RecipeInput;
    expect(recipe.times.totalMinutes).toBe(kept);
    expect(recipe.yield.value).toBeNull();
    const notes = draft.notes.map((n) => n.message).join("\n");
    expect(notes).toMatch(/per quante persone è la ricetta, ma nel testo non c'è/);
    if (kept === null) expect(notes).toMatch(/un tempo che non è nel testo/);
    else expect(notes).not.toMatch(/un tempo che non è nel testo/);
  });

  it("gives all the requests to TikTok one deadline", () => {
    let time = 0;
    const timed = withDeadline({ allowedHosts: [], maxBytes: 1, timeoutMs: 10_000 }, 25_000, () => time);
    expect({ ...timed }.timeoutMs).toBe(10_000);
    time = 18_000;
    expect({ ...timed }.timeoutMs).toBe(7_000);
    time = 40_000;
    expect({ ...timed }.timeoutMs).toBe(1);
  });

  it("validates model output against the shared contract", () => {
    expect(validateCaptionExtraction(aiResult)).toEqual(aiResult);
    expect(validateCaptionExtraction({ ...aiResult, servings: 0 })).toBeNull();
    expect(validateCaptionExtraction({ ...aiResult, steps: "Cuoci" })).toBeNull();
    expect(validateCaptionExtraction(null)).toBeNull();
    expect(captionNeedsAI(MESSY_CAPTION, 0)).toBe(true);
    expect(captionNeedsAI("#fyp #food", 0)).toBe(false);
    expect(captionNeedsAI(MESSY_CAPTION, 3)).toBe(false);
  });
});
