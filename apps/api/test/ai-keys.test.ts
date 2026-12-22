import type { AiKeyStatus, ImportBatch, RecipeDraft, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lookupKey, markRefused, removeKey, saveKey } from "../src/ai/keys.ts";
import type { AiFailure, AiProvider, KeyCheck } from "../src/ai/provider.ts";
import { createApp } from "../src/app.ts";
import { mergePrincipalInto } from "../src/auth/accounts.ts";
import { IMPORT_JOB_TYPE } from "../src/import/pipeline.ts";
import { createImportWorker } from "../src/import/runtime.ts";
import type { Resolver, Transport } from "../src/import/safe-fetch.ts";
import type { JobWorker } from "../src/jobs/worker.ts";
import { createLogger } from "../src/log.ts";
import { Client, createTestContext, TEST_AI_KEYS_SECRET } from "./harness.ts";

/**
 * Personal AI keys and the rule on TikTok (docs/algoritmi/chiavi-ai.md), against a real database.
 * Keys and captions are synthetic, the provider and TikTok are in memory: nothing is fetched.
 */

const VIDEO = "https://www.tiktok.com/@cuoca.finta/video/73000000000000001";
const OTHER_SITE = "https://ricette.giallozafferano.it/Pasta-finta.html";
/** In English: the rules cannot translate it, so the AI is asked. */
const CAPTION = "Garlic pasta\nIngredients:\n- 200 g spaghetti\n- 3 cloves garlic\nMethod:\n1. Boil the pasta";

let n = 0;
/** A synthetic key, different every time. */
const newKey = () => `sk-test-chiave-finta-${String(++n).padStart(8, "0")}-${String(n).padStart(4, "z")}`;
let videos = 0;
const newVideo = () => `${VIDEO}${String(++videos).padStart(2, "0")}`;

const fetched: string[] = [];
let duringFetch: (() => Promise<unknown>) | null = null;
/** What TikTok says of the video, on top of the usual. `raw`: written in the JSON as it is, escapes included. */
let oembed: { title?: string; html?: string; author_name?: string; raw?: string } = {};
const resolver: Resolver = async () => [{ address: "93.184.215.14", family: 4 }];
const transport: Transport = async ({ url }) => {
  fetched.push(url.href);
  await duringFetch?.();
  const tiktok = url.hostname === "www.tiktok.com";
  const { raw, ...more } = oembed;
  const json = JSON.stringify({ type: "video", title: CAPTION, author_name: "Cuoca Finta", author_unique_id: "cuoca.finta", ...more });
  const body = tiktok ? (raw ? json.replace("SPORCO", raw) : json) : "";
  return {
    status: tiktok ? 200 : 404,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: (async function* () {
      yield Buffer.from(body);
    })(),
    dispose: () => {},
  };
};

/** Which key each call came with: the whole point is whose it is. */
const usedKeys: string[] = [];
const triedKeys: string[] = [];
let check: KeyCheck = "ok";
let failure: AiFailure | null = null;
let duringAI: (() => Promise<unknown>) | null = null;
const provider: AiProvider = {
  name: "anthropic",
  verify: async (key) => {
    triedKeys.push(key);
    return check;
  },
  extractCaption: async (key) => {
    usedKeys.push(key);
    await duringAI?.();
    if (failure) return { ok: false, reason: failure };
    return {
      ok: true,
      extraction: {
        isRecipe: true,
        title: "Pasta all'aglio",
        servings: null,
        totalMinutes: null,
        ingredients: [
          { section: null, text: "200 g di spaghetti" },
          { section: null, text: "3 spicchi d'aglio" },
        ],
        steps: [{ section: null, text: "Cuocete la pasta." }],
      },
    };
  },
  extractPage: async () => {
    throw new Error("a video is not a page");
  },
};

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let worker: JobWorker;
/** The same database, on a server without AI_KEYS_SECRET. */
let withoutSecret: ReturnType<typeof createApp>;
let clock = Date.now();

const workerWith = (secret: string | undefined) =>
  createImportWorker({ db: ctx.db, config: { ...ctx.config, AI_KEYS_SECRET: secret }, resolver, transport, aiProvider: provider, log: createLogger("debug"), now: () => new Date(clock) });

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, aiProvider: provider, env: { LOG_LEVEL: "debug" } });
  withoutSecret = createApp({ config: { ...ctx.config, AI_KEYS_SECRET: undefined }, db: ctx.db, aiProvider: provider });
  worker = workerWith(TEST_AI_KEYS_SECRET);
});
afterAll(async () => ctx?.dispose());
beforeEach(() => {
  fetched.length = 0;
  usedKeys.length = 0;
  triedKeys.length = 0;
  check = "ok";
  failure = null;
  duringAI = null;
  duringFetch = null;
  oembed = {};
  clock += 61_000; // past TikTok's per-minute limit
});

const idOf = async (c: Client) => (await c.req("GET", "/me")).json.principalId as string;
const save = (c: Client, key: string) => c.req("PUT", "/me/ai-key", { provider: "anthropic", key });
const status = async (c: Client) => (await c.req("GET", "/me/ai-key")).json as AiKeyStatus;
const rowOf = async (id: string) => (await ctx.db.select().from(s.aiProviderKeys).where(eq(s.aiProviderKeys.principalId, id)))[0];
const batchOf = async (c: Client, id: string) => (await c.req("GET", `/recipe-imports/${id}`)).json as ImportBatch;
const start = (c: Client, urls: string[]) => c.req("POST", "/recipe-imports", { urls });

/** An account with its key saved through the API. */
async function withKey() {
  const c = await ctx.account();
  const key = newKey();
  expect((await save(c, key)).status).toBe(200);
  return { c, key, id: await idOf(c) };
}

async function importVideo(c: Client, url = newVideo()) {
  const res = await start(c, [url]);
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  await worker.drain();
  return (await batchOf(c, res.json.id)).items[0]!;
}
const draftOf = async (c: Client, id: string | null) => (await c.req("GET", `/recipe-drafts/${id}`)).json as RecipeDraft;

/** Every row of every table, as text. */
async function wholeDatabase() {
  const tables = await ctx.db.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = 'public'`);
  expect(tables.length).toBeGreaterThan(30);
  let all = "";
  for (const t of tables) {
    const rows = await ctx.db.execute<{ row: string }>(sql`select t::text as row from ${sql.identifier(t.name)} t`);
    all += rows.map((r) => r.row).join("\n");
  }
  return all;
}

describe("saving a key", () => {
  it("says provider, last 4 characters, date and state, and nothing else", async () => {
    const c = await ctx.account();
    expect(await status(c)).toEqual({ available: true, key: null });
    const key = newKey();
    const res = await save(c, `  ${key}\n`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.json).toEqual({ available: true, key: { provider: "anthropic", last4: key.slice(-4), savedAt: expect.any(String), state: "ok" } });
    expect(await status(c)).toEqual(res.json);
    expect(triedKeys).toEqual([key]);
  });

  it("replaces and removes it", async () => {
    const { c, id } = await withKey();
    const first = await rowOf(id);
    const second = newKey();
    expect((await save(c, second)).json.key.last4).toBe(second.slice(-4));
    const row = await rowOf(id);
    expect(row!.id).toBe(first!.id);
    expect(row!.iv).not.toBe(first!.iv);
    expect(await lookupKey(ctx.db, TEST_AI_KEYS_SECRET, id)).toMatchObject({ state: "ok", key: second });
    expect((await c.req("DELETE", "/me/ai-key")).json).toEqual({ available: true, key: null });
    expect(await rowOf(id)).toBeUndefined();
    expect((await c.req("DELETE", "/me/ai-key")).status).toBe(200);
  });

  it.each<[KeyCheck, number, string]>([
    ["refused", 422, "VALIDATION_FAILED"],
    ["no_model", 422, "VALIDATION_FAILED"],
    ["unreachable", 503, "DEPENDENCY_UNAVAILABLE"],
  ])("does not save one that does not work (%s), and keeps the one before", async (answer, code, error) => {
    const { c, key, id } = await withKey();
    check = answer;
    const bad = newKey();
    const res = await save(c, bad);
    expect(res.status).toBe(code);
    expect(res.json.error.code).toBe(error);
    expect(JSON.stringify(res.json)).not.toContain(bad);
    expect(await lookupKey(ctx.db, TEST_AI_KEYS_SECRET, id)).toMatchObject({ state: "ok", key });
  });

  it("refuses a malformed one without trying it or repeating it", async () => {
    const c = await ctx.account();
    for (const key of ["sk-corta", "sk-test con uno spazio in mezzo 0000", `sk-test-${"x".repeat(400)}`]) {
      const res = await save(c, key);
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.json)).not.toContain(key);
    }
    expect((await c.req("PUT", "/me/ai-key", { provider: "altro", key: newKey() })).status).toBe(422);
    expect(triedKeys).toEqual([]);
  });

  it("is for accounts: a guest is told what is missing, and cannot save", async () => {
    const guest = new Client(ctx.app);
    await guest.guest();
    expect(await status(guest)).toEqual({ available: true, key: null });
    expect((await save(guest, newKey())).status).toBe(403);
    expect((await guest.req("DELETE", "/me/ai-key")).status).toBe(403);
    expect(triedKeys).toEqual([]);
  });

  it("counts the wrong ones too: ten an hour", async () => {
    const c = await ctx.account();
    check = "refused";
    for (let i = 0; i < 10; i++) expect((await save(c, newKey())).status).toBe(422);
    expect((await save(c, newKey())).status).toBe(429);
    expect(triedKeys).toHaveLength(10);
  });
});

describe("where the key ends up", () => {
  it("is in no response, log, audit event, job or other row, also when things go wrong", async () => {
    const written: string[] = [];
    const out = vi.spyOn(process.stdout, "write").mockImplementation((x) => (written.push(String(x)), true));
    const err = vi.spyOn(process.stderr, "write").mockImplementation((x) => (written.push(String(x)), true));
    const answers: unknown[] = [];
    let key: string;
    try {
      const c = await ctx.account();
      key = newKey();
      answers.push((await save(c, key)).json, (await c.req("GET", "/me/ai-key")).json);
      const video = newVideo();
      const res = await start(c, [video, OTHER_SITE]);
      expect(res.status).toBe(202);
      failure = "key_refused";
      await worker.drain();
      const batch = await batchOf(c, res.json.id);
      const exported = await c.req("GET", "/me/export");
      expect(exported.status).toBe(200);
      expect(exported.json.aiKey).toEqual({ provider: "anthropic", last4: key.slice(-4), savedAt: expect.any(String), state: "refused" });
      answers.push(res.json, batch, await draftOf(c, batch.items[0]!.draftId), exported.json, (await c.req("GET", "/me")).json);
      check = "refused";
      answers.push((await save(c, key)).json);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
    expect(usedKeys).toEqual([key]);
    const base64 = Buffer.from(key).toString("base64").replace(/=+$/, "");
    const log = written.join("");
    expect(log).toContain("caption_ai_failed"); // the log was really read
    for (const text of [JSON.stringify(answers), log, await wholeDatabase()]) {
      expect(text).not.toContain(key);
      expect(text).not.toContain(key.slice(0, -4));
      expect(text).not.toContain(base64);
    }
    const jobs = await ctx.db.select().from(s.jobs).where(eq(s.jobs.type, IMPORT_JOB_TYPE));
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) expect(JSON.stringify(job.payload)).not.toMatch(/key|chiave/i);
  });
});

describe("whose key is used", () => {
  it("always the one of who is importing", async () => {
    const a = await withKey();
    const b = await withKey();
    await importVideo(b.c);
    clock += 61_000;
    await importVideo(a.c);
    expect(usedKeys).toEqual([b.key, a.key]);
  });

  it("does not open for an account it was copied to", async () => {
    const a = await withKey();
    const thief = await ctx.account();
    const thiefId = await idOf(thief);
    const { id: _id, principalId: _p, ...copied } = (await rowOf(a.id))!;
    await ctx.db.insert(s.aiProviderKeys).values({ ...copied, principalId: thiefId });
    expect((await status(thief)).key!.state).toBe("unreadable");
    const res = await start(thief, [newVideo()]);
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe("AI_KEY_REQUIRED");
    await worker.drain();
    expect(usedKeys).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it("goes with the guest row when a guest is merged, and leaves the account's alone", async () => {
    const account = await withKey();
    const guest = await withKey(); // only a row made by hand could be a guest's
    await ctx.db.transaction((tx) => mergePrincipalInto(tx, guest.id, account.id));
    const rows = await ctx.db.select().from(s.aiProviderKeys).where(eq(s.aiProviderKeys.principalId, account.id));
    expect(rows).toHaveLength(1);
    expect(await rowOf(guest.id)).toBeUndefined();
    expect(await lookupKey(ctx.db, TEST_AI_KEYS_SECRET, account.id)).toMatchObject({ key: account.key });
  });
});

describe("TikTok without a usable key", () => {
  const nothingHappened = async (id: string) => {
    await worker.drain();
    expect(fetched).toEqual([]);
    expect(usedKeys).toEqual([]);
    expect(await ctx.db.select().from(s.recipeDrafts).where(eq(s.recipeDrafts.ownerPrincipalId, id))).toEqual([]);
  };

  it("is refused before opening anything: account, guest, and a short link", async () => {
    const c = await ctx.account();
    const guest = new Client(ctx.app);
    await guest.guest();
    // A guest is told to sign in first, as for every import.
    for (const [who, error] of [[c, { code: "AI_KEY_REQUIRED", message: expect.stringMatching(/chiave AI.*impostazioni/) }], [guest, { code: "ACCOUNT_REQUIRED" }]] as const) {
      for (const url of [newVideo(), "https://vm.tiktok.com/ZMabc123/"]) {
        const res = await start(who, [url]);
        expect(res.status).toBe(403);
        expect(res.json.error).toMatchObject(error);
      }
      const id = await idOf(who);
      expect(await ctx.db.select().from(s.importItems).where(eq(s.importItems.ownerPrincipalId, id))).toEqual([]);
      await nothingHappened(id);
    }
  });

  it("lets the other links go on, and «Riprova» works once the key is saved", async () => {
    const c = await ctx.account();
    const video = newVideo();
    const res = await start(c, [video, OTHER_SITE]);
    expect(res.status).toBe(202);
    await worker.drain();
    expect(fetched).toEqual([OTHER_SITE]);
    const [tiktok, other] = (await batchOf(c, res.json.id)).items;
    expect(tiktok).toMatchObject({ status: "failed", retryable: true, errorCode: "AI_KEY_REQUIRED" });
    expect(other!.errorCode).not.toBe("AI_KEY_REQUIRED");

    // Without a key «Riprova» gets the same answer, still without opening the link.
    const again = () => c.req("POST", `/recipe-imports/${res.json.id}/retry`, { itemIds: [tiktok!.id] });
    expect((await again()).status).toBeLessThan(300);
    fetched.length = 0;
    await worker.drain();
    expect(fetched).toEqual([]);
    expect((await batchOf(c, res.json.id)).items[0]).toMatchObject({ status: "failed", retryable: true, errorCode: "AI_KEY_REQUIRED" });

    const key = newKey();
    await save(c, key);
    expect((await again()).status).toBeLessThan(300);
    await worker.drain();
    expect((await batchOf(c, res.json.id)).items[0]).toMatchObject({ status: "ready" });
    expect(usedKeys).toEqual([key]);
  });

  it("is stopped too when the key goes while the link is waiting", async () => {
    const { c, id } = await withKey();
    const res = await start(c, [newVideo()]);
    expect(res.status).toBe(202);
    await c.req("DELETE", "/me/ai-key");
    await worker.drain();
    expect((await batchOf(c, res.json.id)).items[0]).toMatchObject({ status: "failed", errorCode: "AI_KEY_REQUIRED" });
    await nothingHappened(id);
  });

  it("is not used once removed, also while TikTok is answering; a new one is", async () => {
    const { c } = await withKey();
    const res = await start(c, [newVideo()]);
    duringFetch = () => c.req("DELETE", "/me/ai-key");
    await worker.drain();
    expect(usedKeys).toEqual([]);
    expect((await batchOf(c, res.json.id)).items[0]).toMatchObject({ status: "failed", errorCode: "AI_KEY_REQUIRED", retryable: true });
    duringFetch = null;
    clock += 61_000;

    const other = await withKey();
    const next = newKey();
    await start(other.c, [newVideo()]);
    duringFetch = () => save(other.c, next);
    await worker.drain();
    expect(usedKeys).toEqual([next]);
  });

  it("still opens a video whose recipe is already public", async () => {
    const owner = await withKey();
    const video = newVideo();
    const item = await importVideo(owner.c, video);
    const draft = await draftOf(owner.c, item.draftId);
    const saved = await owner.c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe: { ...(draft.recipe as RecipeInput), categories: ["primi"] } });
    expect(saved.status, JSON.stringify(saved.json)).toBeLessThan(300);
    await ctx.db.update(s.recipes).set({ visibility: "public" }).where(eq(s.recipes.canonicalUrl, video));
    fetched.length = 0;
    usedKeys.length = 0;
    const c = await ctx.account();
    const res = await start(c, [`${video}?is_from_webapp=1`]);
    // The answer of every link already in the catalogue: the recipe to open, not «serve una chiave».
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe("DUPLICATE_RECIPE");
    const several = await start(c, [video, newVideo()]);
    expect(several.json.items.map((i: { errorCode: string }) => i.errorCode)).toEqual(["DUPLICATE_RECIPE", "AI_KEY_REQUIRED"]);
    await nothingHappened(await idOf(c));
  });

  it("does not spend anything on a video that became public while the link was waiting", async () => {
    const owner = await withKey();
    const video = newVideo();
    const draft = await draftOf(owner.c, (await importVideo(owner.c, video)).draftId);
    await owner.c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe: { ...(draft.recipe as RecipeInput), categories: ["primi"] } });
    const visible = (visibility: "private" | "public") => ctx.db.update(s.recipes).set({ visibility }).where(eq(s.recipes.canonicalUrl, video));
    await visible("private");
    const { c } = await withKey();
    const res = await start(c, [video]);
    expect(res.status).toBe(202);
    await visible("public");
    usedKeys.length = 0;
    clock += 61_000;
    await worker.drain();
    expect((await batchOf(c, res.json.id)).items[0]).toMatchObject({ status: "duplicate" });
    expect(usedKeys).toEqual([]);
  });

  it("leaves what was imported before readable and saveable", async () => {
    const { c } = await withKey();
    const item = await importVideo(c);
    await c.req("DELETE", "/me/ai-key");
    const draft = await draftOf(c, item.draftId);
    expect((draft.recipe as RecipeInput).title).toBe("Pasta all'aglio");
    expect((await c.req("POST", `/recipe-drafts/${draft.id}/commit`, { expectedVersion: draft.version, recipe: { ...(draft.recipe as RecipeInput), categories: ["primi"] } })).status).toBeLessThan(300);
  });
});

describe("a server without AI_KEYS_SECRET, or with another one", () => {
  it("says TikTok is not available, and the rest works", async () => {
    const c = await ctx.account(new Client(withoutSecret));
    expect(await status(c)).toEqual({ available: false, key: null });
    const put = await save(c, newKey());
    expect(put.status).toBe(503);
    expect(put.json.error.code).toBe("AI_UNAVAILABLE");
    expect(triedKeys).toEqual([]);
    const alone = await start(c, [newVideo()]);
    expect(alone.status).toBe(503);
    expect(alone.json.error.code).toBe("AI_UNAVAILABLE");
    const two = await start(c, [newVideo(), OTHER_SITE]);
    expect(two.status).toBe(202);
    expect(two.json.items[0]).toMatchObject({ status: "failed", errorCode: "AI_UNAVAILABLE" });
    expect(two.json.items[1].status).toBe("queued");
    await workerWith(undefined).drain();
    expect(fetched).toEqual([OTHER_SITE]);
    expect((await c.req("GET", "/me/export")).status).toBe(200);
  });

  it("asks for the key again after the secret changes, never a 500", async () => {
    const { c, id } = await withKey();
    const queued = await start(c, [newVideo()]);
    const changed = createApp({ config: { ...ctx.config, AI_KEYS_SECRET: "f".repeat(64) }, db: ctx.db, aiProvider: provider });
    const later = new Client(changed);
    later.cookie = c.cookie;
    expect((await status(later)).key!.state).toBe("unreadable");
    expect((await later.req("GET", "/me/export")).json.aiKey.state).toBe("unreadable");
    const res = await start(later, [newVideo()]);
    expect(res.status).toBe(403);
    expect(res.json.error.message).toMatch(/scrivila di nuovo/);
    await workerWith("f".repeat(64)).drain();
    expect((await batchOf(c, queued.json.id)).items[0]).toMatchObject({ status: "failed", errorCode: "AI_KEY_REQUIRED" });
    expect(fetched).toEqual([]);
    expect((await save(later, newKey())).json.key.state).toBe("ok");
    expect((await lookupKey(ctx.db, "f".repeat(64), id)).state).toBe("ok");
  });
});

describe("when the AI cannot help", () => {
  it.each<[AiFailure, RegExp]>([
    ["key_refused", /rifiutata da Anthropic.*Sostituisci la chiave/],
    ["no_credit", /credito.*finito.*Ricaricalo/],
    ["rate_limited", /troppe richieste.*tra qualche minuto/],
    ["unreachable", /non ha risposto in tempo/],
    ["declined", /non ha voluto leggere/],
    ["invalid", /risposta che non possiamo usare/],
  ])("%s: the draft read by rules stays, and says why", async (reason, words) => {
    const { c } = await withKey();
    failure = reason;
    const item = await importVideo(c);
    expect(item.status).toBe("ready");
    const draft = await draftOf(c, item.draftId);
    expect((draft.recipe as RecipeInput).ingredients).toHaveLength(2);
    expect(draft.notes.map((x) => x.message).join("\n")).toMatch(words);
    // Only a refusal of the key says something about the key.
    expect((await status(c)).key!.state).toBe(reason === "key_refused" ? "refused" : "ok");
  });

  it("a refused key closes TikTok until it is replaced", async () => {
    const { c } = await withKey();
    failure = "key_refused";
    await importVideo(c);
    const res = await start(c, [newVideo()]);
    expect(res.status).toBe(403);
    expect(res.json.error).toMatchObject({ code: "AI_KEY_REFUSED", message: expect.stringMatching(/sostituiscila/) });
    await save(c, newKey());
    expect((await status(c)).key!.state).toBe("ok");
    failure = null;
    clock += 61_000;
    expect((await importVideo(c)).status).toBe("ready");
  });

  it("does not blame a key typed while the old one was being refused", async () => {
    const { c } = await withKey();
    failure = "key_refused";
    const second = newKey();
    duringAI = () => save(c, second);
    await importVideo(c);
    expect((await status(c)).key).toMatchObject({ last4: second.slice(-4), state: "ok" });
  });
});

describe("deleting and saving at the same time", () => {
  it("deleting the account takes the key with it, also while a link is being read", async () => {
    const { c, id } = await withKey();
    expect((await start(c, [newVideo()])).status).toBe(202);
    failure = "key_refused";
    duringAI = () => c.req("DELETE", "/me/data", { confirm: true });
    await worker.drain();
    expect(usedKeys).toHaveLength(1);
    expect(await rowOf(id)).toBeUndefined();
  });

  it("a key saved while the account goes leaves nothing behind", async () => {
    for (let i = 0; i < 8; i++) {
      const { c, id } = await withKey();
      const [saved, deleted] = await Promise.all([save(c, newKey()), c.req("DELETE", "/me/data", { confirm: true })]);
      expect(deleted.status).toBeLessThan(300);
      expect([200, 401]).toContain(saved.status);
      expect(await rowOf(id)).toBeUndefined();
    }
  });

  it("saves and removals together end with one whole key, or none", async () => {
    const { id } = await withKey();
    const keys = Array.from({ length: 12 }, newKey);
    await Promise.all(keys.flatMap((k, i) => [saveKey(ctx.db, TEST_AI_KEYS_SECRET, id, "anthropic", k, new Date()), ...(i % 3 === 0 ? [removeKey(ctx.db, id, "anthropic")] : [])]));
    const found = await lookupKey(ctx.db, TEST_AI_KEYS_SECRET, id);
    if (found.state === "ok") {
      expect(keys).toContain(found.key);
      expect((await rowOf(id))!.last4).toBe(found.key.slice(-4));
    } else expect(found.state).toBe("none");
  });

  it("marks as refused only the write that was used", async () => {
    const { c, id } = await withKey();
    const used = await rowOf(id);
    await save(c, newKey());
    await markRefused(ctx.db, { rowId: used!.id, iv: used!.iv });
    expect((await rowOf(id))!.status).toBe("ok");
  });

  it("waits for a deletion already started, then says the account is gone", async () => {
    const { id } = await withKey();
    let saving: Promise<boolean> | undefined;
    await ctx.db.transaction(async (tx) => {
      await tx.delete(s.principals).where(eq(s.principals.id, id));
      saving = saveKey(ctx.db, TEST_AI_KEYS_SECRET, id, "anthropic", newKey(), new Date());
      saving.catch(() => {});
      await new Promise((r) => setTimeout(r, 300)); // it is waiting by now
    });
    expect(await saving).toBe(false);
    expect(await rowOf(id)).toBeUndefined();
  });

  it("does not save for an account that is gone", async () => {
    expect(await saveKey(ctx.db, TEST_AI_KEYS_SECRET, "00000000-0000-4000-8000-000000000000", "anthropic", newKey(), new Date())).toBe(false);
  });
});

describe("an answer is paid once", () => {
  const ASKED = expect.stringMatching(/già chiesto all'AI.*incolla di nuovo il link/);
  const importItem = async (c: Client) => {
    const res = await start(c, [newVideo()]);
    expect(res.status).toBe(202);
    const batchId = res.json.id as string;
    return { batchId, item: async () => (await batchOf(c, batchId)).items[0]! };
  };
  /** Everything the queue would ever do for it, retries included. */
  const runOut = async () => {
    for (let i = 0; i < 6; i++) {
      await worker.drain();
      clock += 16 * 60_000;
    }
  };
  /** A database that refuses the next `times` drafts with this error; the sequence survives the rollbacks. */
  const refuseDrafts = async (times: number, code: string) => {
    await ctx.db.execute(sql`create sequence refused_drafts`);
    await ctx.db.execute(
      sql.raw(`create function refuse_draft() returns trigger language plpgsql as $$ begin
        if nextval('refused_drafts') <= ${times} then raise exception 'synthetic' using errcode = '${code}'; end if;
        return new; end $$`),
    );
    await ctx.db.execute(sql`create trigger refuse_draft before insert on recipe_drafts for each row execute function refuse_draft()`);
  };
  afterEach(async () => {
    await ctx.db.execute(sql`drop trigger if exists refuse_draft on recipe_drafts`);
    await ctx.db.execute(sql`drop function if exists refuse_draft()`);
    await ctx.db.execute(sql`drop sequence if exists refused_drafts`);
  });

  it.each<[string, typeof oembed]>([
    ["half an emoji in the title", { title: `SPORCO ${CAPTION}`, raw: "\\ud83c" }],
    ["a zero character in the title", { title: `SPORCO ${CAPTION}`, raw: "\\u0000" }],
    [
      "half an emoji as an entity in the embed",
      { title: "", html: `<blockquote><section>${CAPTION.replaceAll("\n", "<br>")} &#xD83C; buona</section></blockquote>` },
    ],
    ["an emoji our own cut splits in the author's name", { author_name: `${"a".repeat(199)}🍋` }],
  ])("with %s", async (_what, answer) => {
    const { c, key } = await withKey();
    oembed = answer;
    const { item } = await importItem(c);
    await runOut();
    expect(usedKeys).toEqual([key]);
    expect(await item()).toMatchObject({ status: "ready", errorCode: null });
    const draft = await draftOf(c, (await item()).draftId);
    expect((draft.recipe as RecipeInput).title).toBe("Pasta all'aglio");
  });

  it("when the draft cannot be saved: says so, and «Riprova» is not offered", async () => {
    await refuseDrafts(1_000, "P0001");
    const { c, key } = await withKey();
    const { batchId, item } = await importItem(c);
    await runOut();
    expect(usedKeys).toEqual([key]);
    expect(await item()).toMatchObject({ status: "failed", errorCode: "INTERNAL", message: ASKED, retryable: false });
    await c.req("POST", `/recipe-imports/${batchId}/retry`, {});
    await runOut();
    expect(usedKeys).toEqual([key]);
  });

  it.each([
    ["a deadlock", 2, "40P01"],
    ["two transactions that cross", 2, "40001"],
    ["a passing error", 1, "57P01"],
  ])("when the draft is saved at last, after %s", async (_what, times, code) => {
    await refuseDrafts(times, code);
    const { c, key } = await withKey();
    const { item } = await importItem(c);
    await worker.drain();
    expect(usedKeys).toEqual([key]);
    expect((await item()).status).toBe("ready");
  });

  it("when the server stops while the AI answers", async () => {
    const { c, key, id } = await withKey();
    const { item } = await importItem(c);
    // The process dies mid-call: nothing after the question runs, not even the outcome.
    let die = () => {};
    const dead = new Promise<void>((resolve) => (die = resolve));
    duringAI = () => (die(), new Promise(() => {}));
    void worker.execute((await worker.claim())!);
    await dead;
    duringAI = null;
    fetched.length = 0;
    clock += 61_000;
    await runOut();
    expect(usedKeys).toEqual([key]);
    expect(fetched).toEqual([]);
    expect(await item()).toMatchObject({ status: "failed", message: ASKED, retryable: false });
    expect(await ctx.db.select().from(s.recipeDrafts).where(eq(s.recipeDrafts.ownerPrincipalId, id))).toEqual([]);
  });

  it("when it stops on the last attempt", async () => {
    const { c, key } = await withKey();
    const { item } = await importItem(c);
    await ctx.db.update(s.jobs).set({ attempts: 2 }).where(and(eq(s.jobs.type, IMPORT_JOB_TYPE), eq(s.jobs.status, "queued")));
    let die = () => {};
    const dead = new Promise<void>((resolve) => (die = resolve));
    duringAI = () => (die(), new Promise(() => {}));
    void worker.execute((await worker.claim())!);
    await dead;
    duringAI = null;
    clock += 61_000;
    await runOut();
    expect(usedKeys).toEqual([key]);
    expect(await item()).toMatchObject({ status: "failed", message: ASKED, retryable: false });
  });

  it("and not by an attempt that lost the job while TikTok answered: who took it over asks", async () => {
    const { c, key } = await withKey();
    const { item } = await importItem(c);
    const slow = (await worker.claim())!;
    duringFetch = async () => {
      duringFetch = null;
      clock += 61_000;
      await worker.drain();
    };
    await worker.execute(slow);
    expect(usedKeys).toEqual([key]);
    expect((await item()).status).toBe("ready");
  });

  it("when TikTok and the AI are both slow: nobody takes the job over while the AI answers", async () => {
    const { c, key } = await withKey();
    const { item } = await importItem(c);
    duringFetch = async () => {
      duringFetch = null;
      clock += 40_000;
    };
    let taken: number | null = null;
    duringAI = async () => {
      clock += 40_000;
      taken = await worker.drain();
    };
    await worker.execute((await worker.claim())!);
    expect(taken).toBe(0);
    expect(usedKeys).toEqual([key]);
    expect(await item()).toMatchObject({ status: "ready", errorCode: null });
  });

  it("when the provider throws: the rules' draft stays, and its error is not logged", async () => {
    const { c, key } = await withKey();
    const { item } = await importItem(c);
    duringAI = () => Promise.reject(new Error(`synthetic ${key}`));
    const out = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write"), vi.spyOn(console, "log"), vi.spyOn(console, "error")];
    await runOut();
    const logged = JSON.stringify(out.flatMap((spy) => spy.mock.calls.map(([line]) => String(line))));
    for (const spy of out) spy.mockRestore();
    expect(logged).toContain("caption_ai_failed");
    expect(logged).not.toContain(key);
    expect(usedKeys).toEqual([key]);
    expect(await item()).toMatchObject({ status: "ready", errorCode: null });
    const draft = await draftOf(c, (await item()).draftId);
    expect(draft.video?.extraction).toBe("caption");
    expect((draft.recipe as RecipeInput).ingredients).not.toEqual([]);
    expect(draft.notes.map((n) => n.message).join("\n")).toMatch(/solo dalle nostre regole/);
  });

  it("but an attempt that never asked is tried again as always", async () => {
    const { c, key } = await withKey();
    const { item } = await importItem(c);
    duringFetch = async () => {
      duringFetch = null;
      throw new Error("synthetic");
    };
    await runOut();
    expect(usedKeys).toEqual([key]);
    expect((await item()).status).toBe("ready");
  });
});
