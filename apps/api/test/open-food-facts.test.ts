import { readFileSync } from "node:fs";
import { schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SafeFetcher } from "../src/import/safe-fetch.ts";
import type { Logger } from "../src/log.ts";
import { OFF_CACHE_DAYS, OFF_PAUSE_MS, OFF_PER_MINUTE, OFF_PROVIDER_KEY, OFF_USER_AGENT, OpenFoodFacts, readOffAnswer } from "../src/providers/open-food-facts.ts";
import { createTestContext } from "./harness.ts";
import { fakeOff, OFF, offPage, testGtin } from "./off-net.ts";

/** The Open Food Facts adapter (docs/algoritmi/codice-a-barre.md E): hand-written answers, no network. */

const START = Date.parse("2026-12-22T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const CODE = testGtin(1);

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx?.dispose());

let clock = START;
let lines: string[] = [];
beforeEach(async () => {
  clock = START;
  lines = [];
  await ctx.db.delete(s.offProducts);
  await setStatus("enabled");
});

const setStatus = (status: "enabled" | "evaluating" | "degraded" | "disabled") =>
  ctx.db.update(s.priceProviders).set({ status, lastError: null, lastFailureAt: null, lastSuccessAt: null }).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
const provider = async () => (await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY)))[0]!;

function client(enabled = true) {
  const fake = fakeOff();
  const write = (level: string) => (msg: string, fields?: Record<string, unknown>) => void lines.push(JSON.stringify({ level, msg, ...fields }));
  const log = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") } as unknown as Logger;
  const off = new OpenFoodFacts({
    db: ctx.db,
    fetcher: new SafeFetcher({ userAgent: OFF_USER_AGENT, resolver: fake.resolver, transport: fake.transport }),
    enabled,
    baseUrl: "https://off.example",
    now: () => new Date(clock),
    log,
  });
  return { off, net: fake.net };
}

describe("reading an answer", () => {
  const read = (product: unknown, over: Record<string, unknown> = {}) => readOffAnswer(CODE, 200, JSON.stringify({ code: CODE, product, result: { id: "product_found" }, ...over }));

  it("takes the Italian name, then the plain one, then the generic one", () => {
    expect(read({ product_name_it: "Uno", product_name: "Due", generic_name: "Tre" })?.name).toBe("Uno");
    expect(read({ product_name_it: " ", product_name: "Due", generic_name: "Tre" })?.name).toBe("Due");
    expect(read({ generic_name: "Tre" })?.name).toBe("Tre");
    expect(read({ product_name: "" })).toMatchObject({ outcome: "not_found", name: null });
  });
  it("keeps the allergens of a page without a name, and nothing else", () => {
    expect(read({ allergens_tags: ["en:milk"], traces_tags: ["en:nuts"], categories_tags: ["en:x"], brands: "Marca" })).toMatchObject({
      outcome: "not_found",
      name: null,
      brand: null,
      categories: [],
      allergens: ["en:milk"],
      traces: ["en:nuts"],
    });
  });
  it("keeps an unknown quantity unknown, with its text", () => {
    expect(read({ product_name: "Prova", quantity: "1 vasetto", product_quantity: 0, product_quantity_unit: "g" })).toMatchObject({ quantityLabel: "1 vasetto", netQuantity: null, netUnit: null });
  });
  it("refuses another product, and what is not an answer", () => {
    expect(read({ product_name: "Altro" }, { code: testGtin(2) })).toBeNull();
    expect(read({ product_name: "Prova" }, { code: `0${CODE}` })?.name).toBe("Prova");
    expect(readOffAnswer(CODE, 200, "<html>")).toBeNull();
    expect(readOffAnswer(CODE, 200, "[]")).toBeNull();
    expect(readOffAnswer(CODE, 404, "{}")).toBeNull();
  });
});

describe("asking", () => {
  it("asks one product, for the fields we use, saying who we are", async () => {
    const { off, net } = client();
    net.answers.set(CODE, OFF.found);
    const answer = await off.lookup(CODE);
    expect(answer).toMatchObject({
      state: "known",
      row: { gtin: CODE, outcome: "found", name: "Passata di pomodoro Prodotto di prova", brand: "Marca Prova", quantityLabel: "700 g", netQuantity: "700.000000", netUnit: "g", allergens: [], traces: [], lang: "it" },
    });
    const url = new URL(net.calls[0]!);
    expect([url.host, url.pathname]).toEqual(["off.example", `/api/v3/product/${CODE}`]);
    expect(url.searchParams.get("fields")).not.toMatch(/image|price/);
    expect(net.headers[0]!["user-agent"]).toBe(OFF_USER_AGENT);
    expect(OFF_USER_AGENT).not.toMatch(/\w@\w/);
    // The day only: it is public in GET /sources.
    expect((await provider()).lastSuccessAt?.getTime()).toBe(Math.floor(START / DAY) * DAY);
  });

  it("asks nobody when the setting or the registry says no, and says the copy is only good for allergens", async () => {
    const on = client();
    on.net.answers.set(CODE, OFF.found);
    await on.off.lookup(CODE);
    const disabled = client(false);
    expect(await disabled.off.lookup(CODE)).toMatchObject({ state: "off", row: { gtin: CODE } });
    expect(await disabled.off.cached(CODE)).toMatchObject({ on: false, row: { gtin: CODE } });
    for (const status of ["evaluating", "disabled"] as const) {
      await setStatus(status);
      expect(await on.off.lookup(CODE)).toMatchObject({ state: "off", row: { gtin: CODE } });
      expect(await on.off.lookup(testGtin(2))).toEqual({ state: "off", row: null });
      expect(await on.off.cached(CODE)).toMatchObject({ on: false, row: { gtin: CODE } });
    }
    expect(on.net.calls).toHaveLength(1);
    expect(disabled.net.calls).toHaveLength(0);
  });

  it.each([
    ["found", OFF.found],
    ["not_found", OFF.notFound],
  ] as const)("reuses a %s answer for its days, then asks again", async (outcome, response) => {
    const { off, net } = client();
    net.answers.set(CODE, response);
    expect(await off.lookup(CODE)).toMatchObject({ state: "known", row: { outcome } });
    // Counted from the start of the day: the copy never says at what time somebody scanned.
    const day = Math.floor(START / DAY) * DAY;
    expect((await off.cached(CODE)).row!.checkedAt.getTime()).toBe(day);
    clock = day + OFF_CACHE_DAYS[outcome] * DAY - 1;
    await off.lookup(CODE);
    expect(net.calls).toHaveLength(1);
    clock += 1;
    await off.lookup(CODE);
    expect(net.calls).toHaveLength(2);
    // Not knowing a code is an answer, not a failure.
    expect((await provider()).lastFailureAt).toBeNull();
  });

  it("keeps a product without a quantity too", async () => {
    const { off, net } = client();
    net.answers.set(CODE, OFF.noQuantity);
    expect(await off.lookup(CODE)).toMatchObject({ row: { outcome: "found", brand: null, netQuantity: null, netUnit: null, quantityLabel: "una confezione" } });
    await off.lookup(CODE);
    expect(net.calls).toHaveLength(1);
  });

  it("never loses known allergens to an answer without a name, or to «not found»", async () => {
    const { off, net } = client();
    net.answers.set(CODE, OFF.allergens);
    await off.lookup(CODE);
    net.answers.set(CODE, offPage({ allergens_tags: ["en:eggs"] }));
    clock += OFF_CACHE_DAYS.found * DAY;
    expect(await off.lookup(CODE)).toMatchObject({ row: { outcome: "not_found", name: null, categories: [], allergens: ["en:milk", "en:eggs"], traces: ["en:nuts", "en:milk"] } });
    net.answers.set(CODE, OFF.notFound);
    clock += OFF_CACHE_DAYS.not_found * DAY;
    expect(await off.lookup(CODE)).toMatchObject({ row: { outcome: "not_found", allergens: ["en:milk", "en:eggs"] } });
    // A whole page is what they say today.
    net.answers.set(CODE, OFF.found);
    clock += OFF_CACHE_DAYS.not_found * DAY;
    expect(await off.lookup(CODE)).toMatchObject({ row: { outcome: "found", allergens: [], traces: [] } });
  });

  it("falls back to the old copy, and never overwrites it with a failure", async () => {
    const { off, net } = client();
    net.answers.set(CODE, OFF.found);
    await off.lookup(CODE);
    clock += 40 * DAY;
    net.answers.set(CODE, OFF.html);
    expect(await off.lookup(CODE)).toMatchObject({ state: "unavailable", row: { name: "Passata di pomodoro Prodotto di prova" } });
    expect((await off.cached(CODE)).row!.checkedAt.getTime()).toBe(Math.floor(START / DAY) * DAY);
    expect((await provider()).lastFailureAt?.getTime()).toBe(clock);
    // Not kept: a code we could not ask is not a code they don't have.
    expect(await off.lookup(testGtin(2))).toMatchObject({ state: "known", row: { outcome: "not_found" } });
  });
});

it("the migration turns on only a source still under evaluation", async () => {
  const migration = readFileSync(new URL("../../../packages/db/migrations/0052_off-enabled.sql", import.meta.url), "utf8");
  for (const [before, after] of [["disabled", "disabled"], ["degraded", "degraded"], ["evaluating", "enabled"]] as const) {
    await setStatus(before);
    await ctx.db.execute(sql.raw(migration));
    expect((await provider()).status).toBe(after);
  }
  const [open] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "open-prices"));
  expect(open!.status).toBe("evaluating");
});

describe("limits and pauses", () => {
  it("sends at most ten a minute, and starts again after", async () => {
    const { off, net } = client();
    for (let i = 0; i < OFF_PER_MINUTE; i++) expect((await off.lookup(testGtin(100 + i))).state).toBe("known");
    expect(await off.lookup(testGtin(200))).toEqual({ state: "unavailable", row: null });
    expect(net.calls).toHaveLength(OFF_PER_MINUTE);
    clock += 60_000;
    expect((await off.lookup(testGtin(200))).state).toBe("known");
  });

  it("asks once for the same code scanned twice together", async () => {
    const { off, net } = client();
    net.answers.set(CODE, OFF.found);
    const [a, b] = await Promise.all([off.lookup(CODE), off.lookup(CODE)]);
    expect(a).toEqual(b);
    expect(net.calls).toHaveLength(1);
  });

  it("sends one request at a time, with a short line", async () => {
    const { off, net } = client();
    let release = () => {};
    net.gate = new Promise((r) => (release = r));
    const asked = [1, 2, 3, 4, 5, 6].map((n) => off.lookup(testGtin(n)));
    // Those past the line are answered at once, while the first is still out.
    // Both, before letting it go: a slow one would find a free place.
    let refused = 0;
    for (const a of asked) void a.then((x) => x.state === "unavailable" && refused++);
    await vi.waitFor(() => expect(refused).toBe(2), { timeout: 5_000 });
    release();
    const states = (await Promise.all(asked)).map((a) => a.state);
    expect(states.filter((x) => x === "known")).toHaveLength(4);
    expect(states.filter((x) => x === "unavailable")).toHaveLength(2);
    expect(net.peak).toBe(1);
    expect(net.calls).toHaveLength(4);
  });

  it.each([
    ["a refusal", { status: 403, body: "{}" }, "degraded"],
    ["somebody switching it off", OFF.notFound, "disabled"],
  ] as const)("sends nothing of those waiting in line after %s", async (_, answer, status) => {
    const { off, net } = client();
    let release = () => {};
    net.gate = new Promise((r) => (release = r));
    net.answers.set(CODE, answer);
    const asked = [CODE, testGtin(2), testGtin(3)].map((code) => off.lookup(code));
    await vi.waitFor(() => expect(net.calls).toHaveLength(1), { timeout: 5_000 });
    if (status === "disabled") await setStatus("disabled");
    release();
    await Promise.all(asked);
    expect(net.calls).toHaveLength(1);
    expect((await provider()).status).toBe(status);
  });

  it.each([
    ["429", OFF.tooMany, OFF_PAUSE_MS],
    ["503", OFF.down, OFF_PAUSE_MS],
    ["429 with a longer Retry-After", { ...OFF.tooMany, headers: { "retry-after": "1800" } }, 30 * 60_000],
    ["429 with an endless Retry-After", { ...OFF.tooMany, headers: { "retry-after": "864000" } }, 60 * 60_000],
  ])("stops after a %s", async (_, answer, pause) => {
    const { off, net } = client();
    net.answers.set(CODE, answer);
    expect(await off.lookup(CODE)).toEqual({ state: "unavailable", row: null });
    clock += pause - 1;
    expect((await off.lookup(testGtin(2))).state).toBe("unavailable");
    expect(net.calls).toHaveLength(1);
    clock += 1;
    expect((await off.lookup(testGtin(2))).state).toBe("known");
    expect((await provider()).status).toBe("enabled");
  });

  it("stops after two failures in a row, not after one", async () => {
    const { off, net } = client();
    net.fallback = OFF.html;
    await off.lookup(testGtin(1));
    await off.lookup(testGtin(2));
    expect(net.calls).toHaveLength(2);
    expect((await off.lookup(testGtin(3))).state).toBe("unavailable");
    expect(net.calls).toHaveLength(2);
    net.fallback = OFF.notFound;
    clock += OFF_PAUSE_MS;
    expect((await off.lookup(testGtin(3))).state).toBe("known");
  });

  it("stops until a person turns it on again when they refuse us", async () => {
    const { off, net } = client();
    net.answers.set(CODE, OFF.found);
    await off.lookup(CODE);
    net.fallback = { status: 403, body: "{}" };
    expect((await off.lookup(testGtin(2))).state).toBe("unavailable");
    expect(await provider()).toMatchObject({ status: "degraded", lastError: "http_403" });
    expect((await off.lookup(testGtin(3))).state).toBe("unavailable");
    // What was read before is still good.
    expect((await off.lookup(CODE)).state).toBe("known");
    expect(net.calls).toHaveLength(2);
  });

  it("never writes a code in the log", async () => {
    const { off, net } = client();
    await off.lookup(CODE);
    net.fallback = OFF.down;
    await off.lookup(testGtin(2));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join("\n")).not.toMatch(/\d{8,}/);
  });
});
