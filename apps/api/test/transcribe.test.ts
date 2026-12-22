import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImportBatch, RecipeDetail, RecipeDraft, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createImportWorker } from "../src/import/runtime.ts";
import type { Resolver, Transport } from "../src/import/safe-fetch.ts";
import { HttpTranscriberClient } from "../src/import/transcriber-client.ts";
import { TRANSCRIBE_JOB_TYPE, transcribeJobHandler } from "../src/import/transcript.ts";
import { JobWorker } from "../src/jobs/worker.ts";
import { TRANSCRIBER_TOKEN_HEADER } from "../src/transcriber/protocol.ts";
import { TranscriberService } from "../src/transcriber/service.ts";
import { type FakeTools, installFakeMediaTools, syntheticVideo } from "./fake-media.ts";
import { createApp } from "../src/app.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * «Aggiungi il video» on a TikTok draft (docs/algoritmi/import.md §7), end to end
 * against a real database and the real transcriber service over http, with fake
 * ffprobe/ffmpeg/whisper (./fake-media.ts). Captions, videos and words are synthetic.
 */

const TOKEN = "t".repeat(40);
const PUBLIC = "93.184.215.14";
let seq = 0;
const video = () => `https://www.tiktok.com/@cuoca.finta/video/73000000000000${String(++seq).padStart(5, "0")}`;
const oembedUrl = (v: string) => `https://www.tiktok.com/oembed?url=${encodeURIComponent(v)}`;

const HASHTAGS_ONLY = "La pasta della nonna 🍝 ricetta nel video! #pasta #ricettefacili";
const FULL_CAPTION = `Pasta zucchine e limone
Pronta in 25 minuti
Ingredienti per 4 persone:
200 g di spaghetti
2 zucchine
40 g di parmigiano
Procedimento:
1. Cuocete la pasta.
2. Mantecate.
#pasta`;
const SPOKEN = `Ciao a tutti, oggi facciamo una pasta con zucchine e limone per due persone, pronta in 20 minuti.
Per questa ricetta vi servono 180 grammi di spaghetti, 2 zucchine medie, uno spicchio d'aglio, 40 grammi di parmigiano grattugiato, sale e pepe quanto basta.
Tagliate le zucchine a rondelle sottili.
Fatele saltare in padella con l'aglio per 8 minuti.
Scolate la pasta e mantecate con il parmigiano.
Se vi è piaciuta seguitemi.`;

const web = new Map<string, string>();
const resolver: Resolver = async () => [{ address: PUBLIC, family: 4 }];
const transport: Transport = async ({ url }) => {
  const body = web.get(url.href);
  return {
    status: body === undefined ? 404 : 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: (async function* () {
      yield Buffer.from(body ?? "");
    })(),
    dispose: () => {},
  };
};

function oembed(v: string, caption: string) {
  web.set(
    oembedUrl(v),
    JSON.stringify({ type: "video", title: caption, author_name: "Cuoca Finta", author_unique_id: "cuoca.finta", thumbnail_url: "https://p16-sign.tiktokcdn.example/t.jpeg" }),
  );
}

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let off: Awaited<ReturnType<typeof createTestContext>>;
let tools: FakeTools;
let toolsDir: string;
let workDir: string;
let service: TranscriberService;
let server: http.Server;
let baseUrl: string;
let clock = Date.now();
/** The import worker's clock: moved on a minute at a time past TikTok's per-minute limit. */
let importClock = Date.now();
const importNow = () => new Date(importClock);
let importWorker: JobWorker;
let transcribeWorker: JobWorker;

beforeAll(async () => {
  toolsDir = await mkdtemp(join(tmpdir(), "bohfame-tools-"));
  workDir = await mkdtemp(join(tmpdir(), "bohfame-work-"));
  tools = await installFakeMediaTools(toolsDir);
  service = new TranscriberService({ token: TOKEN, workDir, tools, engineVersion: "v1.9.6", modelName: "small", now: () => clock, limits: { maxBytes: 64 * 1024 } });
  await service.start();
  server = service.createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = new HttpTranscriberClient(baseUrl, TOKEN);
  ctx = await createTestContext({ catalog: true, aiKeys: true, env: { TRANSCRIBE_ENABLED: "true", TRANSCRIBER_URL: baseUrl, TRANSCRIBER_TOKEN: TOKEN }, transcriber: client });
  importWorker = createImportWorker({ db: ctx.db, config: ctx.config, resolver, transport, now: importNow });
  transcribeWorker = new JobWorker({ db: ctx.db, handlers: { [TRANSCRIBE_JOB_TYPE]: transcribeJobHandler({ db: ctx.db, client }) } });
  off = await createTestContext({ catalog: true, aiKeys: true });
});

afterAll(async () => {
  service?.stop();
  await new Promise((r) => server?.close(r));
  await ctx?.dispose();
  await off?.dispose();
  await rm(toolsDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  clock = Date.now();
});

async function draftFrom(context: typeof ctx, c: Client, caption: string): Promise<RecipeDraft> {
  const v = video();
  oembed(v, caption);
  const res = await c.req("POST", "/recipe-imports", { urls: [v] });
  expect(res.status).toBe(202);
  const worker = context === ctx ? importWorker : createImportWorker({ db: context.db, config: context.config, resolver, transport, now: importNow });
  let batch = res.json as ImportBatch;
  for (let i = 0; i < 5 && batch.items[0]!.status !== "ready"; i++) {
    await worker.drain();
    batch = (await c.req("GET", `/recipe-imports/${batch.id}`)).json as ImportBatch;
    importClock += 61_000;
  }
  expect(batch.items[0]!.status).toBe("ready");
  return (await c.req("GET", `/recipe-drafts/${batch.items[0]!.draftId}`)).json as RecipeDraft;
}

const workFiles = async () => (await readdir(workDir)).sort();

async function heard(c: Client, d: RecipeDraft, say = SPOKEN) {
  const up = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say }));
  expect(up.status).toBe(202);
  await transcribeWorker.drain();
  return (await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
}

describe("with the feature off (the default)", () => {
  it("shows nothing and has no upload route", async () => {
    const c = await off.account();
    const d = await draftFrom(off, c, HASHTAGS_ONLY);
    expect(d.transcript).toBeNull();
    expect(d.videoUpload).toBeNull();
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).status).toBe(404);
    expect((await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: d.version, decision: "reject" })).status).toBe(404);
  });
});

describe("a video added to a TikTok draft", () => {
  it("is heard, confirmed, merged into the empty fields, and saved without its transcript", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect(d.videoUpload).toEqual({ allowed: true, reason: null, needsKey: false, maxBytes: 100 * 1024 * 1024, maxSeconds: 180, uploadsLeftToday: 10 });
    expect(d.transcript).toBeNull();
    expect((d.recipe as RecipeInput).ingredients).toEqual([]);

    const up = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN, seconds: 57 }));
    expect(up.status).toBe(202);
    expect((up.json as RecipeDraft).transcript).toMatchObject({ status: "queued", videoSeconds: 57, text: null, preview: null });
    expect((up.json as RecipeDraft).videoUpload).toMatchObject({ allowed: false, uploadsLeftToday: 9 });
    // The video is gone already; only its audio waits.
    const waiting = await workFiles();
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatch(/\.wav$/);

    await transcribeWorker.drain();
    expect(await workFiles()).toEqual([]);
    const ready = (await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    expect(ready.version).toBe(d.version);
    expect(ready.transcript).toMatchObject({ status: "ready", message: null, filled: [], needsCheck: false });
    expect(ready.transcript!.preview).toMatch(/^Ciao a tutti, oggi facciamo una pasta/);
    expect(ready.transcript!.text).toContain("180 grammi di spaghetti");
    // Language detected from the audio, one thread (decision 9); the JSON with the language is gone too.
    const args = JSON.parse((await readFile(tools.whisperArgsLog, "utf8")).trim().split("\n").at(-1)!) as string[];
    expect(args.join(" ")).toMatch(/-l auto -t 1 -nt -np -oj -of \S+$/);

    // Not merged before «È questo video?».
    expect((ready.recipe as RecipeInput).ingredients).toEqual([]);
    const yes = await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "confirm" });
    expect(yes.status).toBe(200);
    const merged = yes.json as RecipeDraft;
    expect(merged.version).toBe(d.version + 1);
    expect(merged.transcript).toMatchObject({ status: "applied", filled: ["yield", "times", "ingredients", "steps"], needsCheck: true, missing: [] });
    const recipe = merged.recipe as RecipeInput;
    expect(recipe.yield).toMatchObject({ kind: "servings", value: "2" });
    expect(recipe.times.totalMinutes).toBe(20);
    expect(recipe.ingredients.map((l) => l.rawText)).toEqual([
      "180 grammi di spaghetti",
      "2 zucchine medie",
      "uno spicchio d'aglio",
      "40 grammi di parmigiano grattugiato",
      "sale q.b.",
      "pepe quanto basta",
    ]);
    expect(recipe.steps.map((x) => x.text)).toEqual([
      "Tagliate le zucchine a rondelle sottili.",
      "Fatele saltare in padella con l'aglio per 8 minuti.",
      "Scolate la pasta e mantecate con il parmigiano.",
    ]);
    expect(merged.resolutions.ingredients).toEqual({ original: null, method: "transcript", status: "inferred" });
    expect(merged.notes[0]).toMatchObject({ level: "warning", message: expect.stringMatching(/^Sentito nel video: persone, tempo totale, ingredienti, passaggi\. Controlla ogni dose/) });
    expect(merged.notes.some((n) => /didascalia del video non contiene gli ingredienti/.test(n.message))).toBe(false);
    expect(merged.videoUpload).toMatchObject({ allowed: false });

    // A heard number is never confirmed by itself.
    const recipeToSave = { ...recipe, categories: ["primi"] };
    const unchecked = await c.req("POST", `/recipe-drafts/${d.id}/commit`, { expectedVersion: merged.version, recipe: recipeToSave });
    expect(unchecked.status).toBe(422);
    expect(unchecked.json.error.fieldErrors.heardChecked[0]).toMatch(/Ho controllato/);
    const saved = await c.req("POST", `/recipe-drafts/${d.id}/commit`, { expectedVersion: merged.version, recipe: recipeToSave, heardChecked: true });
    expect(saved.status).toBe(201);

    const [version] = await ctx.db
      .select({ provenance: s.recipeVersions.provenance })
      .from(s.recipeVersions)
      .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeVersions.id))
      .where(eq(s.recipes.id, saved.json.recipeId));
    expect((version!.provenance as Record<string, unknown>).transcript).toEqual({ engine: "whisper.cpp", version: "v1.9.6", model: "small", seconds: 1 });
    // The transcript itself stays in the draft only (decision 10).
    const [{ n }] = (await ctx.db.execute(
      sql`select count(*)::int as n from recipe_versions v join recipes r on r.id = v.recipe_id where r.id = ${saved.json.recipeId} and v::text like ${"%Ciao a tutti%"}`,
    )) as unknown as [{ n: number }];
    expect(n).toBe(0);
    const detail = (await new Client(ctx.app).req("GET", `/recipes/${saved.json.recipeId}`)).json as RecipeDetail;
    expect(detail.ingredients.map((l) => l.rawText)).toContain("180 grammi di spaghetti");
  });

  it("hears a video in English as English, and says on «Sì» that the words need translating", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const up = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: "Today a quick pasta for two people. Boil the spaghetti.", language: "en" }));
    expect(up.status).toBe(202);
    await transcribeWorker.drain();
    // The JSON whisper writes for the language goes with the audio.
    expect(await workFiles()).toEqual([]);
    const ready = (await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    expect(ready.transcript).toMatchObject({ status: "ready" });
    const [row] = await ctx.db.select({ t: s.recipeDrafts.transcription }).from(s.recipeDrafts).where(eq(s.recipeDrafts.id, d.id));
    expect((row!.t as { language: string }).language).toBe("en");
    const yes = await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "confirm" });
    expect(yes.status).toBe(200);
    expect((yes.json as RecipeDraft).notes.map((n) => n.message).join("\n")).toMatch(/Il video è in inglese: .*Traduci in italiano/);
  });

  it("still asks «Ho controllato» for words already used after the feature is switched off", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const ready = await heard(c, d);
    expect((await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "confirm" })).status).toBe(200);
    const offApp = createApp({ config: { ...ctx.config, TRANSCRIBE_ENABLED: false }, db: ctx.db, transcriber: null });
    const later = new Client(offApp, c.ip);
    for (const [k, v] of c.jar) later.jar.set(k, v);
    const seen = (await later.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    expect(seen.transcript).toMatchObject({ status: "applied", needsCheck: true });
    expect(seen.videoUpload).toBeNull();
    const body = { expectedVersion: seen.version, recipe: { ...(seen.recipe as object), title: "Pasta zucchine e limone", categories: ["primi"] } };
    expect((await later.req("POST", `/recipe-drafts/${d.id}/commit`, body)).status).toBe(422);
    expect((await later.req("POST", `/recipe-drafts/${d.id}/commit`, { ...body, heardChecked: true })).status).toBeLessThan(300);
  });

  it("keeps the caption when it has the recipe: heard extras and other amounts are only shown", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, FULL_CAPTION);
    const ready = await heard(c, d);
    const merged = (await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "confirm" })).json as RecipeDraft;
    expect(merged.transcript).toMatchObject({
      status: "applied",
      filled: [],
      needsCheck: false,
      missing: ["uno spicchio d'aglio", "sale q.b.", "pepe quanto basta"],
      // 40 g and «40 grammi» are the same amount: only the spaghetti differ.
      conflicts: [{ name: "spaghetti", caption: "200 g di spaghetti", heard: "180 grammi di spaghetti" }],
    });
    expect(merged.recipe).toEqual(d.recipe);
    expect(merged.notes.some((n) => /nel video dice «180 grammi di spaghetti»/.test(n.message))).toBe(true);
    // Nothing heard was used: saving needs no extra tick.
    const saved = await c.req("POST", `/recipe-drafts/${d.id}/commit`, { expectedVersion: merged.version, recipe: { ...(merged.recipe as RecipeInput), categories: ["primi"] } });
    expect(saved.status).toBe(201);
  });

  it("merges into the form as it is now, keeping what the owner already wrote", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const ready = await heard(c, d);
    const form = { ...(d.recipe as RecipeInput), title: "La mia pasta", yield: { raw: "3 persone", kind: "servings", value: "3" } };
    const merged = (await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "confirm", recipe: form })).json as RecipeDraft;
    const recipe = merged.recipe as RecipeInput;
    expect(recipe.title).toBe("La mia pasta");
    expect(recipe.yield.value).toBe("3");
    expect(merged.transcript!.filled).toEqual(["times", "ingredients", "steps"]);
  });

  it("«No, non è questo» drops the words and lets another video in", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const ready = await heard(c, d);
    const no = await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "reject" });
    expect(no.status).toBe(200);
    expect((no.json as RecipeDraft).transcript).toMatchObject({ status: "rejected", text: null, preview: null });
    expect((no.json as RecipeDraft).recipe).toEqual(d.recipe);
    expect((no.json as RecipeDraft).videoUpload).toMatchObject({ allowed: true });
    const [row] = await ctx.db.select({ t: s.recipeDrafts.transcription }).from(s.recipeDrafts).where(eq(s.recipeDrafts.id, d.id));
    expect(JSON.stringify(row!.t)).not.toContain("spaghetti");
    // A second answer has nothing to decide.
    expect((await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "confirm" })).status).toBe(422);
    const again = await heard(c, d, "Vi servono 3 uova e 100 grammi di zucchero. Montate tutto.");
    expect(again.transcript).toMatchObject({ status: "ready" });
  });

  it("refuses a second video while one is being heard, and after the words were used", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN }))).status).toBe(202);
    const busy = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN }));
    expect(busy.status).toBe(422);
    expect(busy.json.error.message).toMatch(/stiamo già ascoltando/);
    await transcribeWorker.drain();
    const ready = (await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    await c.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: ready.version, decision: "confirm" });
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).json.error.message).toMatch(/già nella bozza/);
  });

  it("hears a WebM with no duration in its header, measuring the audio itself", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const up = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ container: "webm", seconds: null, length: 20, say: SPOKEN }), "video/webm");
    expect(up.status).toBe(202);
    expect((up.json as RecipeDraft).transcript).toMatchObject({ status: "queued", videoSeconds: 20 });
    await transcribeWorker.drain();
    expect(((await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft).transcript).toMatchObject({ status: "ready" });
    expect(await workFiles()).toEqual([]);
  });

  it("says plainly when only music was heard, and the caption stays", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const after = await heard(c, d, "[Musica]\n[Musica]\nSottotitoli creati dalla comunità Amara.org");
    expect(after.transcript).toMatchObject({ status: "failed", message: expect.stringMatching(/non abbiamo sentito parole/) });
    expect(after.recipe).toEqual(d.recipe);
    expect(after.videoUpload).toMatchObject({ allowed: true });
    expect(await workFiles()).toEqual([]);
  });

  it("does not hear a video whose draft was saved meanwhile, and drops its audio", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN }))).status).toBe(202);
    const runs = (await readFile(tools.whisperArgsLog, "utf8").catch(() => "")).split("\n").length;
    await ctx.db.update(s.recipeDrafts).set({ status: "committed" }).where(eq(s.recipeDrafts.id, d.id));
    await transcribeWorker.drain();
    expect((await readFile(tools.whisperArgsLog, "utf8").catch(() => "")).split("\n").length).toBe(runs);
    expect(await workFiles()).toEqual([]);
  });

  it("forgets at once the audio of a draft discarded, and says so if the draft comes back", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN }))).status).toBe(202);
    expect(await workFiles()).toHaveLength(1);
    const runs = (await readFile(tools.whisperArgsLog, "utf8").catch(() => "")).split("\n").length;
    expect((await c.req("POST", `/recipe-drafts/${d.id}/discard`, { expectedVersion: d.version })).status).toBe(200);
    expect(await workFiles()).toEqual([]);
    const upload = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN }));
    expect([upload.status, upload.json.error.message]).toEqual([409, expect.stringMatching(/l'hai scartata/)]);
    // Put back before its turn in the queue: the old job has nothing to hear, the draft takes another video.
    const back = (await c.req("POST", `/recipe-drafts/${d.id}/restore`, { expectedVersion: d.version + 1 })).json as RecipeDraft;
    await transcribeWorker.drain();
    expect((await readFile(tools.whisperArgsLog, "utf8").catch(() => "")).split("\n").length).toBe(runs);
    expect(back.transcript).toMatchObject({ status: "failed", message: expect.stringMatching(/cancellato quando hai scartato/) });
    expect(back.videoUpload).toMatchObject({ allowed: true });
    expect((await heard(c, back)).transcript).toMatchObject({ status: "ready" });
  });

  it("keeps the words already heard with a discarded draft, for when it comes back", async () => {
    const c = await ctx.account();
    const d = await heard(c, await draftFrom(ctx, c, HASHTAGS_ONLY));
    await c.req("POST", `/recipe-drafts/${d.id}/discard`, { expectedVersion: d.version });
    const back = (await c.req("POST", `/recipe-drafts/${d.id}/restore`, { expectedVersion: d.version + 1 })).json as RecipeDraft;
    expect(back.transcript).toEqual(d.transcript);
  });

  it("drops what is being heard while the draft is discarded", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN, sleepMs: 3000 }))).status).toBe(202);
    const run = transcribeWorker.drain();
    const state = async () => (await ctx.db.select({ t: s.recipeDrafts.transcription }).from(s.recipeDrafts).where(eq(s.recipeDrafts.id, d.id)))[0]!.t;
    // Once it is being heard, not after a fixed time: on a busy machine it could be over, and words already heard stay.
    await vi.waitFor(async () => expect(await state()).toMatchObject({ status: "running" }), { timeout: 5_000 });
    expect((await c.req("POST", `/recipe-drafts/${d.id}/discard`, { expectedVersion: d.version })).status).toBe(200);
    await run;
    expect(await workFiles()).toEqual([]);
    expect(await state()).toMatchObject({ status: "failed", audioId: null, text: null });
  });

  it("puts a transcription back in the queue when the app shuts down, keeping the audio", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN, sleepMs: 2_000 }))).status).toBe(202);
    const stopping = new AbortController();
    const client = new HttpTranscriberClient(baseUrl, TOKEN);
    const dying = new JobWorker({ db: ctx.db, handlers: { [TRANSCRIBE_JOB_TYPE]: transcribeJobHandler({ db: ctx.db, client, signal: stopping.signal }) } });
    const run = dying.drain();
    await new Promise((r) => setTimeout(r, 400));
    stopping.abort();
    await run;
    expect(((await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft).transcript).toMatchObject({ status: "queued" });
    expect(await workFiles()).toHaveLength(1);
    // The next process hears it, without having spent an attempt.
    await new Promise((r) => setTimeout(r, 300));
    await transcribeWorker.drain();
    expect(((await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft).transcript).toMatchObject({ status: "ready" });
    expect(await workFiles()).toEqual([]);
  });

  it("fails cleanly when the audio was swept before its turn", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN }))).status).toBe(202);
    clock += 2 * 60 * 60_000 + 1_000;
    expect(await service.sweep()).toBe(1);
    expect(await workFiles()).toEqual([]);
    await transcribeWorker.drain();
    const after = (await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    expect(after.transcript).toMatchObject({ status: "failed", message: expect.stringMatching(/l'audio non c'è più/) });
  });

  it("fails cleanly when whisper fails, and deletes the audio anyway", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN, whisperFails: true }))).status).toBe(202);
    await transcribeWorker.drain();
    const after = (await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    expect(after.transcript).toMatchObject({ status: "failed", message: expect.stringMatching(/Non siamo riusciti ad ascoltare/) });
    expect(await workFiles()).toEqual([]);
  });
});

describe("what the upload refuses", () => {
  it("a video over 3 minutes, a file that is not a video, one without audio, one too big: nothing stays", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const long = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ seconds: 200 }));
    expect(long.status).toBe(422);
    expect(long.json.error).toMatchObject({ code: "VIDEO_TOO_LONG", message: expect.stringMatching(/più di 3 minuti \(3 min 20 s\)/) });
    const text = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ container: "text" }));
    expect(text.status).toBe(415);
    expect(text.json.error.code).toBe("VIDEO_UNSUPPORTED");
    const unreadable = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ container: "webm", seconds: null, noAudio: true }));
    expect(unreadable.status).toBe(415);
    // No duration in the header (a WebM from a browser): the audio itself is measured.
    const longNoHeader = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ container: "webm", seconds: null, length: 400 }));
    expect(longNoHeader.status).toBe(422);
    expect(longNoHeader.json.error).toMatchObject({ code: "VIDEO_TOO_LONG", message: expect.stringMatching(/più di 3 minuti \(3 min 1 s\)/) });
    const mute = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ container: "webm", noAudio: true }));
    expect(mute.status).toBe(415);
    expect(mute.json.error.message).toMatch(/non ha l'audio/);
    // This test service is capped at 64 KB; the real one at 100 MB.
    const big = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ padding: 100 * 1024 }));
    expect(big.status).toBe(413);
    expect(big.json.error.code).toBe("VIDEO_TOO_LARGE");
    expect(await workFiles()).toEqual([]);
    // Refused uploads do not count against the day.
    expect(((await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft).videoUpload).toMatchObject({ allowed: true, uploadsLeftToday: 10 });
  });

  it("an upload declared over 100 MB, before the transcriber sees it", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const res = await ctx.app.request(`/api/v1/recipe-drafts/${d.id}/video`, {
      method: "POST",
      headers: { cookie: c.cookie!, origin: "http://localhost:5173", "x-forwarded-for": c.ip, "content-type": "video/mp4", "content-length": String(101 * 1024 * 1024) },
      body: new ReadableStream({ start: (ctl) => ctl.close() }),
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  it("more than 10 videos in 24 hours", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    const me = (await c.req("GET", "/me")).json;
    await ctx.db.insert(s.videoUploads).values(Array.from({ length: 10 }, () => ({ ownerPrincipalId: me.principalId as string })));
    const view = (await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    expect(view.videoUpload).toMatchObject({ allowed: false, uploadsLeftToday: 0, reason: expect.stringMatching(/10 video nelle ultime 24 ore/) });
    const res = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo());
    expect(res.status).toBe(429);
    // A day later they no longer count.
    await ctx.db.execute(sql`update video_uploads set created_at = now() - interval '25 hours' where owner_principal_id = ${me.principalId}`);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).status).toBe(202);
    await transcribeWorker.drain();
  });

  it("a new video without the person's own AI key, before a byte of it is read", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect(d.videoUpload).toMatchObject({ allowed: true, needsKey: false });
    await c.req("DELETE", "/me/ai-key");
    expect(((await c.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft).videoUpload).toMatchObject({ allowed: false, needsKey: true, reason: expect.stringMatching(/chiave AI/) });
    const before = await workFiles();
    const res = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo({ say: SPOKEN }));
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe("AI_KEY_REQUIRED");
    expect(await workFiles()).toEqual(before);
  });

  it("someone else's draft, a draft that is not a video, a saved draft", async () => {
    const owner = await ctx.account();
    const d = await draftFrom(ctx, owner, HASHTAGS_ONLY);
    const stranger = await ctx.account();
    expect((await stranger.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).status).toBe(404);
    expect((await stranger.req("POST", `/recipe-drafts/${d.id}/transcript`, { expectedVersion: 0, decision: "reject" })).status).toBe(404);
    expect((await owner.upload("/recipe-drafts/not-an-id/video", syntheticVideo())).status).toBe(404);
    expect((await new Client(ctx.app).upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).status).toBe(401);

    await ctx.db.execute(sql`update recipe_drafts set source_id = (select id from recipe_sources where key = 'giallozafferano') where id = ${d.id}`);
    const page = (await owner.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft;
    expect(page.videoUpload).toBeNull();
    expect((await owner.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).status).toBe(422);
    await ctx.db.execute(sql`update recipe_drafts set source_id = (select id from recipe_sources where key = 'tiktok'), status = 'committed' where id = ${d.id}`);
    expect((await owner.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).status).toBe(409);
    expect(((await owner.req("GET", `/recipe-drafts/${d.id}`)).json as RecipeDraft).videoUpload).toBeNull();
    expect(await workFiles()).toEqual([]);
  });

  it("answers «riprova tra poco» when the transcriber is down", async () => {
    const down = await createTestContext({
      aiKeys: true,
      catalog: true,
      env: { TRANSCRIBE_ENABLED: "true", TRANSCRIBER_URL: "http://127.0.0.1:9", TRANSCRIBER_TOKEN: TOKEN },
    });
    try {
      const c = await down.account();
      const d = await draftFrom(down, c, HASHTAGS_ONLY);
      const res = await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo());
      expect(res.status).toBe(503);
      expect(res.json.error).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", retryable: true });
    } finally {
      await down.dispose();
    }
  });

  it("deleting the account deletes its audio waiting at the transcriber", async () => {
    const c = await ctx.account();
    const d = await draftFrom(ctx, c, HASHTAGS_ONLY);
    expect((await c.upload(`/recipe-drafts/${d.id}/video`, syntheticVideo())).status).toBe(202);
    expect(await workFiles()).toHaveLength(1);
    expect((await c.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect(await workFiles()).toEqual([]);
    await transcribeWorker.drain();
  });
});

describe("the transcriber service", () => {
  const call = (method: string, path: string, init: { token?: string | null; body?: Buffer } = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: init.token === null ? {} : { [TRANSCRIBER_TOKEN_HEADER]: init.token ?? TOKEN },
      body: init.body,
    });

  it("answers its health check without the secret, and nothing else", async () => {
    expect((await call("GET", "/health", { token: null })).status).toBe(200);
    expect((await call("POST", "/v1/videos", { token: null, body: syntheticVideo() })).status).toBe(401);
    expect((await call("POST", "/v1/videos", { token: "x".repeat(40), body: syntheticVideo() })).status).toBe(401);
    expect((await call("GET", "/v1/videos")).status).toBe(404);
    expect((await call("DELETE", "/v1/audio/../../etc")).status).toBe(404);
    expect(await workFiles()).toEqual([]);
  });

  it("deletes an audio on request, and runs one transcription at a time", async () => {
    const one = (await (await call("POST", "/v1/videos", { body: syntheticVideo({ say: "Vi servono 2 uova.", sleepMs: 400 }) })).json()) as { audioId: string };
    const two = (await (await call("POST", "/v1/videos", { body: syntheticVideo() })).json()) as { audioId: string };
    expect(await workFiles()).toHaveLength(2);
    expect((await call("DELETE", `/v1/audio/${two.audioId}`)).status).toBe(204);
    expect(await workFiles()).toEqual([`${one.audioId}.wav`]);
    const slow = call("POST", `/v1/audio/${one.audioId}/transcript`);
    await new Promise((r) => setTimeout(r, 100));
    const three = (await (await call("POST", "/v1/videos", { body: syntheticVideo() })).json()) as { audioId: string };
    const busy = await call("POST", `/v1/audio/${three.audioId}/transcript`);
    expect(busy.status).toBe(409);
    const done = await slow;
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ text: "Vi servono 2 uova.\n", engine: "whisper.cpp", engineVersion: "v1.9.6", model: "small" });
    expect((await call("POST", `/v1/audio/${one.audioId}/transcript`)).status).toBe(404);
    await call("DELETE", `/v1/audio/${three.audioId}`);
    expect(await workFiles()).toEqual([]);
  });

  it("never runs two transcriptions when two requests arrive together", async () => {
    const a = (await (await call("POST", "/v1/videos", { body: syntheticVideo({ say: "uno", sleepMs: 200 }) })).json()) as { audioId: string };
    const b = (await (await call("POST", "/v1/videos", { body: syntheticVideo({ say: "due", sleepMs: 200 }) })).json()) as { audioId: string };
    const statuses = (await Promise.all([call("POST", `/v1/audio/${a.audioId}/transcript`), call("POST", `/v1/audio/${b.audioId}/transcript`)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
    await call("DELETE", `/v1/audio/${a.audioId}`);
    await call("DELETE", `/v1/audio/${b.audioId}`);
    expect(await workFiles()).toEqual([]);
  });

  it("caps the audio waiting at once", async () => {
    const small = new TranscriberService({ token: TOKEN, workDir: join(workDir, "..", `${workDir.split("/").pop()}-cap`), tools, engineVersion: "x", modelName: "small", limits: { maxWaiting: 2 } });
    await small.start();
    const srv = small.createServer();
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/videos`;
    try {
      const post = () => fetch(url, { method: "POST", headers: { [TRANSCRIBER_TOKEN_HEADER]: TOKEN }, body: syntheticVideo() });
      expect((await post()).status).toBe(201);
      expect((await post()).status).toBe(201);
      const full = await post();
      expect(full.status).toBe(503);
      expect(await full.json()).toEqual({ error: "queue_full" });
    } finally {
      small.stop();
      await new Promise((r) => srv.close(r));
    }
  });

  it("empties its work folder at start", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bohfame-left-"));
    await (await import("node:fs/promises")).writeFile(join(dir, "leftover.video"), "x");
    const fresh = new TranscriberService({ token: TOKEN, workDir: dir, tools, engineVersion: "x", modelName: "small" });
    await fresh.start();
    fresh.stop();
    expect(await readdir(dir)).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  });
});
