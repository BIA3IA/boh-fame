import { createHash } from "node:crypto";
import { type CalendarList, type RecipeDetail, type RecipeVoices, VOICE_LIMITS, type VoiceNextResult } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { addDays, stepPieces, voiceSeconds, zonedDate } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { cleanVoice, deleteAllVoice, voiceStatus } from "../src/voice/store.ts";
import { Client, createTestContext } from "./harness.ts";
import { voiceFile } from "./voice-fixture.ts";

/** «Una voce personale» (docs/algoritmi/voce-cucina.md). Synthetic, silent recordings only. */
const TOKEN = "v".repeat(20) + "-voice-test-token-0123456789";
const START = new Date("2026-12-23T10:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
let at = START;

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, env: { VOICE_TOKEN: TOKEN, INGEST_TOKEN: "i".repeat(40) }, now: () => at });
});
afterAll(async () => {
  await ctx.dispose();
});
beforeEach(async () => {
  at = START;
  await deleteAllVoice(ctx.db);
  for (const table of [s.voiceDays, s.voiceRequests, s.favorites, s.meals]) await ctx.db.delete(table);
});

/** The outside generator: no cookie, no Origin, only its key. */
async function call(method: string, path: string, body?: unknown, token: string | null = TOKEN, app = ctx.app) {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const raw = body instanceof Uint8Array;
  if (raw) Object.assign(headers, { "content-type": "audio/mp4", "content-length": String(body.length) });
  else if (body !== undefined) headers["content-type"] = "application/json";
  const res = await app.request(`/api/v1/voice${path}`, { method, headers, body: raw ? (body as Uint8Array<ArrayBuffer>) : body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}
const next = async (voiceVersion = "v1"): Promise<VoiceNextResult["texts"]> => {
  const res = await call("POST", "/next", { voiceVersion });
  expect([200, 204]).toContain(res.status);
  return res.json?.texts ?? [];
};
const upload = (key: string, file: Uint8Array = voiceFile()) => call("PUT", `/audio/${key}`, file);

async function recipe(q: string): Promise<RecipeDetail> {
  const c = new Client(ctx.app);
  const id = (await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json.items[0].id as string;
  return (await c.req("GET", `/recipes/${id}`)).json;
}
/** Every different text the page may say for a recipe, in order. */
const textsOf = (r: RecipeDetail) => [...new Set(r.steps!.flatMap((step, i) => stepPieces(step, i + 1, null)))];
const love = (c: Client, id: string) => c.req("PUT", `/favorites/${id}`);
const voices = (c: Client, id: string) => c.req("POST", `/recipes/${id}/voice`);
/** The harness' client reads only JSON. */
const listen = (c: Client, id: string, key: string) => ctx.app.request(`/api/v1/recipes/${id}/voice/${key}`, { headers: c.cookie ? { cookie: c.cookie } : {} });

/** Runs with this recipe private and owned by `c`, then puts it back. */
async function whilePrivate(r: RecipeDetail, c: Client, run: () => Promise<void>) {
  const ownerPrincipalId = (await c.req("GET", "/me")).json.principalId as string;
  await ctx.db.update(s.recipes).set({ visibility: "private", ownerPrincipalId }).where(eq(s.recipes.id, r.id));
  try {
    await run();
  } finally {
    await ctx.db.update(s.recipes).set({ visibility: r.visibility, ownerPrincipalId: null }).where(eq(s.recipes.id, r.id));
  }
}

async function plan(c: Client, recipeId: string, inDays: number) {
  const calendar = ((await c.req("GET", "/calendars")).json as CalendarList).items.find((x) => x.owner.kind === "me")!;
  const res = await c.req("POST", `/calendars/${calendar.id}/meals`, { kind: "recipe", date: addDays(zonedDate(at), inDays), slot: "dinner", recipeId, servings: 2 });
  expect(res.status).toBe(201);
}

describe("the generator's key", () => {
  it("without it, or with a wrong one, nothing is there", async () => {
    for (const token of [null, "sbagliata-sbagliata-sbagliata-sbagliata", "i".repeat(40)]) {
      expect((await call("POST", "/next", { voiceVersion: "v1" }, token)).status).toBe(404);
      expect((await call("PUT", `/audio/${"0".repeat(64)}`, voiceFile(), token)).status).toBe(404);
      expect((await call("POST", `/failures/${"0".repeat(64)}`, undefined, token)).status).toBe(404);
    }
    // And it opens nothing else.
    expect((await ctx.app.request("/api/v1/ingest/stores", { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    expect((await call("GET", "/altro")).status).toBe(404);
  });

  it("with the feature off everything is 404, for the generator and for who listens", async () => {
    const off = await createTestContext({ catalog: true });
    try {
      expect((await call("POST", "/next", { voiceVersion: "v1" }, TOKEN, off.app)).status).toBe(404);
      const c = await off.account();
      expect((await c.req("GET", "/me")).json.personalVoice).toBe(false);
      const id = (await c.req("GET", "/recipes?q=carbonara")).json.items[0].id;
      expect((await c.req("POST", `/recipes/${id}/voice`)).status).toBe(404);
      expect(await off.db.select().from(s.voiceRequests)).toEqual([]);
    } finally {
      await off.dispose();
    }
  });

  it("wants a version it can keep", async () => {
    expect((await call("POST", "/next", {})).status).toBe(422);
    expect((await call("POST", "/next", { voiceVersion: "a b" })).status).toBe(422);
  });
});

describe("what is asked for", () => {
  it("nothing when no recipe needs it", async () => {
    const res = await call("POST", "/next", { voiceVersion: "v1" });
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("the texts of a favourite, prepared, with only key, text and order", async () => {
    const r = await recipe("carbonara");
    await love(await ctx.account(), r.id);
    const texts = await next();
    expect(texts.map((t) => t.text)).toEqual(textsOf(r));
    expect(texts.map((t) => t.order)).toEqual(texts.map((_, i) => i + 1));
    for (const t of texts) {
      expect(Object.keys(t).sort()).toEqual(["key", "order", "text"]);
      expect(t.key).toBe(createHash("sha256").update(`v1\n${t.text}`).digest("hex"));
    }
  });

  it("the calendar first, the nearest day before, then what was opened in the kitchen, then favourites", async () => {
    const c = await ctx.account();
    const [loved, opened, late, soon, far] = await Promise.all(["carbonara", "hummus", "frittata", "biscotti", "patate al forno"].map(recipe));
    await love(c, loved!.id);
    expect((await voices(c, opened!.id)).status).toBe(200);
    await plan(c, late!.id, 5);
    await plan(c, soon!.id, 1);
    await plan(c, far!.id, VOICE_LIMITS.windowDays + 1);
    const wanted = [soon!, late!, opened!, loved!].flatMap(textsOf);
    const got = (await next()).map((t) => t.text);
    // The quota may stop before the end: what is there is in order.
    expect(got).toEqual([...new Set(wanted)].slice(0, got.length));
    expect(got.length).toBeGreaterThan(textsOf(soon!).length);
    expect(got).not.toContain(textsOf(far!)[1]);
  });

  it("opening the kitchen again keeps a request alive; 14 days without it, it expires", async () => {
    const c = await ctx.account();
    const r = await recipe("carbonara");
    await next("v1");
    for (const day of [0, 10]) {
      at = new Date(START.getTime() + day * DAY);
      expect((await voices(c, r.id)).status).toBe(200);
    }
    at = new Date(START.getTime() + 20 * DAY);
    await cleanVoice(ctx.db, at);
    const texts = await next();
    expect(texts.length).toBeGreaterThan(0);
    at = new Date(START.getTime() + 25 * DAY);
    expect(await next()).toEqual([]);
  });

  it("a guest's favourites and calendar do not count", async () => {
    const r = await recipe("carbonara");
    await ctx.legacyGuest(async (c) => {
      await love(c, r.id);
      await plan(c, r.id, 1);
    });
    expect(await next()).toEqual([]);
  });

  it("private recipes stay out, even planned, loved and opened by who wrote them", async () => {
    const c = await ctx.account();
    const r = await recipe("carbonara");
    // The same recipe, private: only its visibility is different.
    await whilePrivate(r, c, async () => {
      expect((await c.req("GET", `/recipes/${r.id}`)).status).toBe(200);
      await love(c, r.id);
      await plan(c, r.id, 1);
      expect((await voices(c, r.id)).status).toBe(404);
      expect(await ctx.db.select().from(s.voiceRequests)).toEqual([]);
      expect(await next()).toEqual([]);
    });
  });

  it("so do recipes whose steps the site may not show", async () => {
    const r = await recipe("carbonara");
    const c = await ctx.account();
    await love(c, r.id);
    const [source] = await ctx.db.select().from(s.recipeSources).where(eq(s.recipeSources.key, r.attribution.sourceKey));
    await ctx.db.update(s.recipeSources).set({ permissions: { ...(source!.permissions as object), publishInstructionsAllowed: false } }).where(eq(s.recipeSources.id, source!.id));
    try {
      expect(await next()).toEqual([]);
      expect((await voices(c, r.id)).status).toBe(404);
    } finally {
      await ctx.db.update(s.recipeSources).set({ permissions: source!.permissions }).where(eq(s.recipeSources.id, source!.id));
    }
  });
});

describe("quotas", () => {
  it("a text handed out is nobody else's for an hour, then it comes back", async () => {
    await love(await ctx.account(), (await recipe("carbonara")).id);
    const first = await next();
    expect(first.length).toBeGreaterThan(0);
    expect(await next()).toEqual([]);
    at = new Date(START.getTime() + 59 * MINUTE);
    expect(await next()).toEqual([]);
    at = new Date(START.getTime() + 61 * MINUTE);
    expect((await next()).map((t) => t.key)).toEqual(first.map((t) => t.key));
  });

  it("10 minutes a request, 20 a day of Rome, whoever asks and however often", async () => {
    // Steps of about 100 seconds each, all different.
    const r = await recipe("carbonara");
    const [version] = await ctx.db.select({ id: s.recipes.currentVersionId }).from(s.recipes).where(eq(s.recipes.id, r.id));
    const steps = await ctx.db.select().from(s.recipeSteps).where(eq(s.recipeSteps.recipeVersionId, version!.id!));
    await ctx.db.delete(s.recipeSteps).where(eq(s.recipeSteps.recipeVersionId, version!.id!));
    await ctx.db.insert(s.recipeSteps).values(Array.from({ length: 20 }, (_, i) => ({ recipeVersionId: version!.id!, position: i, section: null, text: `Passo lungo ${String.fromCharCode(97 + i)} ${"mescola ancora ".repeat(92)}`.trim() })));
    try {
      await love(await ctx.account(), r.id);
      const seconds = (texts: Array<{ text: string }>) => texts.reduce((sum, t) => sum + voiceSeconds(t.text), 0);
      const first = seconds(await next());
      expect(first).toBeGreaterThan(400);
      expect(first).toBeLessThanOrEqual(VOICE_LIMITS.secondsPerRequest);
      let total = first;
      for (let i = 0; i < 5; i++) total += seconds(await next());
      expect(total).toBeGreaterThan(900);
      expect(total).toBeLessThanOrEqual(VOICE_LIMITS.secondsPerDay);
      // 23:30 in Rome is the same day; half past midnight is another one.
      at = new Date("2026-12-23T22:30:00Z");
      expect(seconds(await next())).toBeLessThanOrEqual(VOICE_LIMITS.secondsPerDay - total);
      at = new Date("2026-12-23T23:30:00Z");
      expect(seconds(await next())).toBeGreaterThan(400);
    } finally {
      await ctx.db.delete(s.recipeSteps).where(eq(s.recipeSteps.recipeVersionId, version!.id!));
      await ctx.db.insert(s.recipeSteps).values(steps);
    }
  });

  it("a text that never gets an answer is given up after three times, and the ones behind it are not", async () => {
    await love(await ctx.account(), (await recipe("carbonara")).id);
    const [stuck, behind] = await next();
    for (let i = 1; i <= 2; i++) {
      at = new Date(START.getTime() + i * 61 * MINUTE);
      expect((await next()).map((t) => t.key)).toContain(stuck!.key);
    }
    at = new Date(START.getTime() + 3 * 61 * MINUTE);
    expect((await next()).map((t) => t.key)).not.toContain(stuck!.key);
    const failures = async (key: string) => (await ctx.db.select({ n: s.voiceTexts.failures }).from(s.voiceTexts).where(eq(s.voiceTexts.key, key)))[0]!.n;
    expect(await failures(stuck!.key)).toBe(VOICE_LIMITS.failures);
    expect(await failures(behind!.key)).toBe(0);
  });

  it("after three failures a text, and the step it belongs to, is left to the device", async () => {
    const r = await recipe("carbonara");
    await love(await ctx.account(), r.id);
    const target = textsOf(r)[1]!;
    for (let i = 1; i <= 3; i++) {
      at = new Date(START.getTime() + i * 61 * MINUTE);
      const t = (await next()).find((x) => x.text === target)!;
      expect((await call("POST", `/failures/${t.key}`)).json).toEqual({ key: t.key, failures: i, stopped: i === 3 });
      // Said twice, counted once.
      expect((await call("POST", `/failures/${t.key}`)).json.failures).toBe(i);
    }
    at = new Date(START.getTime() + 5 * 61 * MINUTE);
    const texts = (await next()).map((t) => t.text);
    expect(texts).not.toContain(target);
    expect(texts.length).toBeGreaterThan(0);
    // Another version of the voice starts again.
    at = new Date(START.getTime() + 24 * 60 * MINUTE);
    expect((await next("v2")).map((t) => t.text)).toContain(target);
  });
});

describe("the audio", () => {
  const one = async () => {
    const r = await recipe("carbonara");
    await love(await ctx.account(), r.id);
    return { r, texts: await next() };
  };

  it("is kept once: sending it again answers the same and keeps the first", async () => {
    const { texts } = await one();
    const key = texts[0]!.key;
    expect(await upload(key)).toMatchObject({ status: 200, json: { key, saved: true } });
    expect(await upload(key, voiceFile({ seconds: 5 }))).toMatchObject({ status: 200, json: { key, saved: true } });
    const rows = await ctx.db.select({ ms: s.voiceAudio.durationMs }).from(s.voiceAudio);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ms).toBeLessThan(1100);
    at = new Date(START.getTime() + 2 * 60 * MINUTE);
    expect((await next()).map((t) => t.key)).not.toContain(key);
  });

  it("only for a key the site asked for", async () => {
    for (const key of ["0".repeat(64), "nope", "A".repeat(64)]) {
      expect((await upload(key)).status).toBe(404);
      expect((await call("POST", `/failures/${key}`)).status).toBe(404);
    }
  });

  it("a wrong file is refused with its reason and counts as a failure", async () => {
    const { texts } = await one();
    const [stereo, long, heavy, hidden] = texts;
    const res = await upload(stereo!.key, voiceFile({ channels: 2 }));
    expect(res).toMatchObject({ status: 422, json: { error: { code: "VALIDATION_FAILED", fieldErrors: { audio: ["l'audio non è mono"] } } } });
    expect((await upload(long!.key, voiceFile({ seconds: 130 }))).status).toBe(422);
    expect((await upload(heavy!.key, voiceFile({ padding: VOICE_LIMITS.fileBytes }))).status).toBe(413);
    // The same without saying how much it weighs.
    const stream = new Blob([voiceFile({ padding: VOICE_LIMITS.fileBytes })]).stream();
    const silent = await ctx.app.request(`/api/v1/voice/audio/${hidden!.key}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "audio/mp4", "transfer-encoding": "chunked" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(silent.status).toBe(413);
    for (const t of [stereo!, long!, heavy!, hidden!]) expect((await call("POST", `/failures/${t.key}`)).json.failures).toBe(1);
    expect(await ctx.db.select({ key: s.voiceAudio.key }).from(s.voiceAudio)).toEqual([]);
  });

  it("stops at 300 MB in all", async () => {
    const { texts } = await one();
    await upload(texts[0]!.key);
    // The weight in the table is checked against the bytes: only without the check can a test be this heavy.
    await ctx.db.execute(sql`alter table voice_audio drop constraint voice_audio_bytes`);
    try {
      await ctx.db.update(s.voiceAudio).set({ bytes: VOICE_LIMITS.totalBytes });
      expect(await upload(texts[1]!.key)).toMatchObject({ status: 409, json: { error: { code: "LIMIT_REACHED" } } });
      at = new Date(START.getTime() + 2 * 60 * MINUTE);
      expect(await next()).toEqual([]);
    } finally {
      await ctx.db.delete(s.voiceAudio);
      await ctx.db.execute(sql`alter table voice_audio add constraint voice_audio_bytes check (bytes between 1 and 1048576 and octet_length(data) = bytes)`);
    }
  });
});

describe("listening", () => {
  it("only with an account, only the recordings of that recipe, never in a shared cache", async () => {
    const c = await ctx.account();
    const r = await recipe("carbonara");
    const other = await recipe("hummus");
    await love(c, r.id);
    const texts = await next();
    const file = voiceFile();
    for (const t of texts) expect((await upload(t.key, file)).status).toBe(200);

    expect((await c.req("GET", "/me")).json.personalVoice).toBe(true);
    const list = await voices(c, r.id);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    expect((list.json as RecipeVoices).voices.map((v) => v.version)).toEqual(["v1"]);
    expect([...(list.json as RecipeVoices).voices[0]!.keys].sort()).toEqual(texts.map((t) => t.key).sort());
    // Complete: nobody has to be asked for anything.
    expect(await ctx.db.select().from(s.voiceRequests)).toEqual([]);

    const step = texts.find((t) => t.text === textsOf(r)[1])!;
    const heard = await listen(c, r.id, step.key);
    expect(heard.status).toBe(200);
    expect(heard.headers.get("content-type")).toBe("audio/mp4");
    expect(heard.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await heard.arrayBuffer()).equals(Buffer.from(file))).toBe(true);

    expect((await listen(c, other.id, step.key)).status).toBe(404);
    expect((await listen(c, r.id, "0".repeat(64))).status).toBe(404);
    expect((await listen(c, "nope", step.key)).status).toBe(404);

    const guest = new Client(ctx.app);
    await guest.guest();
    for (const nobody of [guest, new Client(ctx.app)]) {
      expect((await listen(nobody, r.id, step.key)).status).toBe(404);
      expect((await voices(nobody, r.id)).status).toBe(404);
    }
    expect((await guest.req("GET", "/me")).json.personalVoice).toBe(false);
  });

  it("stops at once when the recipe becomes private", async () => {
    const c = await ctx.account();
    const r = await recipe("carbonara");
    await love(c, r.id);
    const [t] = await next();
    await upload(t!.key);
    expect((await listen(c, r.id, t!.key)).status).toBe(200);
    // Not even for who owns it: private recipes have no recordings.
    await whilePrivate(r, c, async () => {
      expect((await listen(c, r.id, t!.key)).status).toBe(404);
    });
  });

  it("the newest version of the voice comes first, the old one stays until it is replaced", async () => {
    const c = await ctx.account();
    const r = await recipe("carbonara");
    await love(c, r.id);
    for (const t of await next("v1")) await upload(t.key);
    at = new Date(START.getTime() + DAY);
    const [first] = await next("v2");
    await upload(first!.key);
    const got = (await voices(c, r.id)).json as RecipeVoices;
    expect(got.voices.map((v) => [v.version, v.keys.length])).toEqual([["v2", 1], ["v1", textsOf(r).length]]);
  });
});

describe("cleaning up", () => {
  it("unused recordings go after 30 days, and coming back in time saves them", async () => {
    const c = await ctx.account();
    const r = await recipe("carbonara");
    await love(c, r.id);
    const texts = await next();
    const step = texts.find((t) => t.text === textsOf(r)[1])!;
    await upload(step.key);
    const days = (n: number) => new Date(START.getTime() + n * DAY);
    const has = async () => (await ctx.db.select({ key: s.voiceAudio.key }).from(s.voiceAudio)).length === 1;
    const id = r.steps![0]!.id;
    const change = (text: string) => ctx.db.update(s.recipeSteps).set({ text }).where(eq(s.recipeSteps.id, id));
    const before = r.steps![0]!.text;
    try {
      await cleanVoice(ctx.db, days(1));
      await change("Un testo diverso.");
      await cleanVoice(ctx.db, days(2));
      await change(before);
      await cleanVoice(ctx.db, days(20));
      await change("Un testo diverso.");
      await cleanVoice(ctx.db, days(21));
      await cleanVoice(ctx.db, days(50));
      expect(await has()).toBe(true);
      expect(await cleanVoice(ctx.db, days(52))).toBeGreaterThan(0);
      expect(await has()).toBe(false);
    } finally {
      await change(before);
    }
  });

  it("an old version keeps a text until the new one has every step that uses it, in every recipe", async () => {
    const [one, two] = [await recipe("carbonara"), await recipe("frittata")];
    const shared = textsOf(one)[0]!;
    expect(textsOf(two)).toContain(shared);
    const c = await ctx.account();
    await love(c, one.id);
    await love(c, two.id);
    const v1 = await next("v1");
    for (const t of v1) await upload(t.key);
    const left = async () => {
      const keys = new Set((await ctx.db.select({ key: s.voiceAudio.key }).from(s.voiceAudio)).map((x) => x.key));
      return v1.filter((t) => keys.has(t.key)).map((t) => t.text);
    };
    const only = (r: RecipeDetail, other: RecipeDetail) => textsOf(r).filter((text) => !textsOf(other).includes(text) && !text.startsWith("Passo "));
    expect(only(one, two).length).toBeGreaterThan(0);
    expect(only(two, one).length).toBeGreaterThan(0);

    at = new Date(START.getTime() + DAY);
    const v2 = await next("v2");
    expect(v2.map((t) => t.text).sort()).toEqual(v1.map((t) => t.text).sort());
    for (const t of v2) if (textsOf(one).includes(t.text)) await upload(t.key);
    await runRetention(ctx.db, ctx.config, at);
    let texts = await left();
    for (const text of only(one, two)) expect(texts).not.toContain(text);
    // The new voice has «Passo 1.» already, but the other recipe still needs the old one.
    for (const text of textsOf(two)) expect(texts).toContain(text);

    for (const t of v2) await upload(t.key);
    await runRetention(ctx.db, ctx.config, at);
    texts = await left();
    for (const text of only(two, one)) expect(texts).not.toContain(text);
    // The recipes nobody prepared use it too: it goes with the rest of the version.
    expect(texts).toContain(shared);
    at = new Date(START.getTime() + 31 * DAY);
    await runRetention(ctx.db, ctx.config, at);
    expect(await left()).toEqual([]);
  });

  it("tells how it is going, and deletes everything at once", async () => {
    const c = await ctx.account();
    const r = await recipe("carbonara");
    await love(c, r.id);
    const [t] = await next();
    await upload(t!.key);
    const status = await voiceStatus(ctx.db, at);
    expect(status.versions).toHaveLength(1);
    expect(status.versions[0]).toMatchObject({ version: "v1", audio: 1, stopped: 0, orphans: 0 });
    expect(status.bytes).toBe(voiceFile().length);
    expect(status.secondsToday).toBeGreaterThan(0);
    expect(await deleteAllVoice(ctx.db)).toBe(1);
    expect((await listen(c, r.id, t!.key)).status).toBe(404);
    // Its key was asked for before the deletion: now it is unknown.
    expect((await upload(t!.key)).status).toBe(404);
  });
});
