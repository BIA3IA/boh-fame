import type {
  ConsumptionPreview,
  CookingProgress,
  CookingRecordList,
  CookingRecordResult,
  PantryDetail,
  Recalculation,
  RecipeDetail,
  RecipeEstimateResponse,
  RecipeList,
  RecipeSearchResponse,
  SearchResult,
  ShoppingItem,
  ShoppingList,
} from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { Client, createTestContext } from "./harness.ts";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}

async function recipe(c: Client, q: string): Promise<RecipeDetail> {
  const list = (await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json as RecipeList;
  return (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
}

async function pantryWith(c: Client, lots: Array<[string, string | null]>): Promise<PantryDetail> {
  const created = await c.req("POST", "/pantries", { name: "Casa" });
  for (const [name, grams] of lots) {
    await c.req("POST", `/pantries/${created.json.id}/lots`, {
      ingredientId: await ingredientId(c, name),
      ...(grams === null ? { quantityState: "present_unknown" } : { quantityState: "known", quantity: { value: grams, unit: "g" } }),
    });
  }
  return (await c.req("GET", `/pantries/${created.json.id}`)).json as PantryDetail;
}

/** Pantries, lists, own recipes and history need an account. */
async function signedIn() {
  return ctx.account();
}

const search = (c: Client, body: Record<string, unknown>) => c.req("POST", "/recipe-search", body);

describe("POST /recipe-search (spec §13, §20.4)", () => {
  it("AC-03: category + difficulty + time combine; unknown time never passes a time limit", async () => {
    const c = await signedIn();
    const res = await search(c, { mode: "quick", filters: { categories: ["primi"], difficulty: ["very_easy", "easy"], maxTotalMinutes: 30 }, limit: 48 });
    expect(res.status).toBe(200);
    const body = res.json as RecipeSearchResponse;
    expect(body.results.length).toBeGreaterThan(0);
    for (const r of body.results) {
      expect(r.recipe.categories).toContain("primi");
      expect(["very_easy", "easy"]).toContain(r.recipe.difficulty);
      expect(r.recipe.times.totalMinutes).not.toBeNull();
      expect(r.recipe.times.totalMinutes!).toBeLessThanOrEqual(30);
    }
    // Quick mode: shortest first.
    const times = body.results.map((r) => r.recipe.times.totalMinutes!);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(body.results[0]!.reasons.some((x) => x.kind === "time")).toBe(true);
  });

  it("AC-29: 'massimo zero extra' never proves an unknown quantity; it is only indicative", async () => {
    const c = await signedIn();
    const pantry = await pantryWith(c, [
      ["spaghetti", "500"],
      ["aglio", null],
      ["olio extravergine d'oliva", null],
      ["peperoncino fresco", null],
      ["prezzemolo", null],
      ["sale fino", null],
    ]);
    const res = (await search(c, { mode: "pantry", pantryId: pantry.id, filters: { maxExtraIngredients: 0 }, limit: 48 })).json as RecipeSearchResponse;
    expect(res.results.map((r) => r.recipe.title)).not.toContain("Spaghetti aglio, olio e peperoncino");
    const aglio = res.indicative.find((r) => r.recipe.title === "Spaghetti aglio, olio e peperoncino")!;
    expect(aglio).toBeDefined();
    expect(aglio.evaluation.extras.extraMin).toBe(0);
    expect(aglio.evaluation.extras.extraMax).toBeGreaterThan(0);
    expect(aglio.uncertainties[0]).toMatch(/dipende da quanto ne hai/);
    expect(aglio.reasons.find((x) => x.kind === "pantry")?.text).toMatch(/Hai già 1 ingrediente su/);
    // With no indicative results asked, the block is empty.
    const strictOnly = (await search(c, { pantryId: pantry.id, filters: { maxExtraIngredients: 0 }, allowIndicativeResults: false })).json as RecipeSearchResponse;
    expect(strictOnly.indicative).toEqual([]);
  });

  it("budget with a demo store: over is excluded, within is strict and costs are on the cards", async () => {
    const c = await signedIn();
    const generous = (await search(c, { mode: "budget", salesContextId: DEMO_IDS.contextAlfa, budget: { amountCents: 100_000 }, people: 2, limit: 48 })).json as RecipeSearchResponse;
    const tiny = (await search(c, { mode: "budget", salesContextId: DEMO_IDS.contextAlfa, budget: { amountCents: 1 }, people: 2, limit: 48 })).json as RecipeSearchResponse;
    const all = [...generous.results, ...generous.indicative];
    expect(all.length).toBeGreaterThan(0);
    for (const r of generous.results) expect(r.evaluation.budget?.status).toBe("within");
    for (const r of [...tiny.results, ...tiny.indicative]) expect(r.evaluation.budget?.status).not.toBe("over");
    expect(tiny.results).toEqual([]);
    const card = all.find((r) => r.evaluation.estimate !== null)!;
    expect(card.evaluation.estimate!.metric).toBe("missing_purchase");
    expect(card.evaluation.dataMode).toBe("demo");
    // Without a store the budget cannot be evaluated, and the answer says so.
    const noStore = (await search(c, { budget: { amountCents: 1000 } })).json as RecipeSearchResponse;
    expect(noStore.budgetUnavailable).toBe(true);
  });

  it("AC-31: Sorprendimi is repeatable by seed, respects filters and does not repeat within a round", async () => {
    const c = await signedIn();
    const body = { filters: { categories: ["primi"] }, shuffle: { seed: "test-seed" }, limit: 3 };
    const first = (await search(c, body)).json as RecipeSearchResponse;
    const again = (await search(c, body)).json as RecipeSearchResponse;
    expect(first.results.map((r) => r.recipe.id)).toEqual(again.results.map((r) => r.recipe.id));
    const seen = first.results.map((r) => r.recipe.id);
    let onScreen = seen;
    let newRound = first.newRound;
    while (!newRound) {
      const next = (await search(c, { ...body, exclude: seen, onScreen })).json as RecipeSearchResponse;
      newRound = next.newRound;
      const fresh = newRound ? next.results.filter((r) => !seen.includes(r.recipe.id)) : next.results;
      for (const r of next.results) {
        expect(onScreen).not.toContain(r.recipe.id);
        expect(r.recipe.categories).toContain("primi");
      }
      for (const r of fresh) expect(seen).not.toContain(r.recipe.id);
      seen.push(...fresh.map((r) => r.recipe.id));
      onScreen = next.results.map((r) => r.recipe.id);
    }
    // The round saw every compatible recipe once, and the next page is never empty.
    expect(new Set(seen).size).toBe(first.strictCount);
  });

  it("«Altre idee» and Sorprendimi never run out: past the last one a new round starts", async () => {
    const c = await signedIn();
    const filters = { categories: ["primi"] };
    const all = (await search(c, { filters, limit: 48 })).json as RecipeSearchResponse;
    const ids = all.results.map((r) => r.recipe.id);
    expect(ids.length).toBeGreaterThan(6);
    const onScreen = ids.slice(-3);
    for (const shuffle of [null, { seed: "endless" }]) {
      const next = (await search(c, { filters, shuffle, exclude: ids, onScreen })).json as RecipeSearchResponse;
      expect(next.newRound).toBe(true);
      expect(next.results).toHaveLength(3);
      for (const r of next.results) expect(onScreen).not.toContain(r.recipe.id);
    }
    // «Altre idee» starts again from the top of its order.
    const ranked = (await search(c, { filters, exclude: ids, onScreen })).json as RecipeSearchResponse;
    expect(ranked.results.map((r) => r.recipe.id)).toEqual(ids.slice(0, 3));
    // Nothing compatible at all is still «no results», not a new round.
    const none = (await search(c, { query: "zzzz-nessuna-ricetta", shuffle: { seed: "x" }, exclude: ids, onScreen })).json as RecipeSearchResponse;
    expect([none.results.length, none.strictCount, none.newRound]).toEqual([0, 0, false]);
  });

  it("a personal Sorprendimi: «non rifarei» never comes out, liked and favourites say why; others are untouched", async () => {
    const a = await signedIn();
    const filters = { categories: ["primi"] };
    const pool = ((await search(a, { filters, limit: 48 })).json as RecipeSearchResponse).results.map((r) => r.recipe);
    const [never, liked, fav] = pool;
    const detail = async (id: string) => ((await a.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
    expect((await a.req("POST", "/cooking-records", { operationId: "taste-never-0001", recipeVersionId: await detail(never!.id), feedback: "never" })).status).toBe(201);
    expect((await a.req("POST", "/cooking-records", { operationId: "taste-liked-0001", recipeVersionId: await detail(liked!.id), feedback: "again" })).status).toBe(201);
    expect((await a.req("PUT", `/favorites/${fav!.id}`)).status).toBe(204);
    // Cooked three weeks ago: liked, but no longer «just eaten».
    await ctx.db.update(s.cookingRecords).set({ cookedAt: new Date(Date.now() - 21 * 86_400_000) }).where(eq(s.cookingRecords.operationId, "taste-liked-0001"));
    // «Non rifarei» half a year ago still counts: the verdict has no expiry, unlike recency.
    await ctx.db.update(s.cookingRecords).set({ cookedAt: new Date(Date.now() - 200 * 86_400_000) }).where(eq(s.cookingRecords.operationId, "taste-never-0001"));

    const reasons = new Map<string, string>();
    for (let i = 0; i < 12; i++) {
      const res = (await search(a, { filters, shuffle: { seed: `taste-${i}` }, limit: 48 })).json as RecipeSearchResponse;
      const got = res.results.map((r) => r.recipe.id);
      expect(got).not.toContain(never!.id);
      expect(got).toHaveLength(pool.length - 1);
      for (const r of res.results) {
        const taste = r.reasons.filter((x) => x.kind === "taste");
        expect(taste.length).toBeLessThanOrEqual(1);
        if (taste[0]) {
          expect(r.reasons[0]).toEqual(taste[0]);
          reasons.set(r.recipe.id, taste[0].text);
        }
      }
    }
    expect(reasons.get(liked!.id)).toBe("Ti era piaciuta");
    expect(reasons.get(fav!.id)).toBe("Tra i tuoi preferiti");
    // «Altre idee» is not Sorprendimi: «non rifarei» stays in the ranked proposals, with no taste reasons.
    const ranked = (await search(a, { filters, limit: 48 })).json as RecipeSearchResponse;
    expect(ranked.results.map((r) => r.recipe.id)).toContain(never!.id);
    expect(ranked.results.flatMap((r) => r.reasons).some((x) => x.kind === "taste")).toBe(false);

    // Somebody else's history never leaks in: another account and a guest get the uniform draw.
    const b = await signedIn();
    const guest = new Client(ctx.app);
    await guest.guest();
    for (const other of [b, guest]) {
      const res = (await search(other, { filters, shuffle: { seed: "taste-0" }, limit: 48 })).json as RecipeSearchResponse;
      expect(res.results.map((r) => r.recipe.id)).toContain(never!.id);
      expect(res.results.flatMap((r) => r.reasons).some((x) => x.kind === "taste")).toBe(false);
    }
  });

  it.each([
    "2026-12-19T23:30:00Z", // Sunday in Rome, still Saturday in UTC.
    "2026-12-20T11:00:00Z",
    "2026-07-18T22:30:00Z", // Summer midnight in Rome.
    "2026-10-25T00:30:00Z", // Before the autumn clock change.
    "2026-10-25T01:30:00Z", // After it.
  ])("Sorprendimi varies from yesterday at %s", async (instant) => {
    // Sunday isolates variety: on a working-day lunch the stronger meal reason wins.
    const now = new Date(instant);
    const app = createApp({ config: ctx.config, db: ctx.db, now: () => now });
    const a = await ctx.account(new Client(app));
    const primi = ((await search(a, { filters: { categories: ["primi"] }, limit: 1 })).json as RecipeSearchResponse).results[0]!.recipe;
    const version = ((await a.req("GET", `/recipes/${primi.id}`)).json as RecipeDetail).shownVersion.id;
    await a.req("POST", "/cooking-records", { operationId: "taste-yesterday-01", recipeVersionId: version });
    // Yesterday at lunch in Rome, not "24 hours ago": that is two days back on the night after
    // the clocks change.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(now);
    const yesterdayNoon = new Date(Date.parse(`${today}T11:00:00Z`) - 86_400_000);
    await ctx.db.update(s.cookingRecords).set({ cookedAt: yesterdayNoon }).where(eq(s.cookingRecords.operationId, "taste-yesterday-01"));
    const res = (await search(a, { shuffle: { seed: "variety" }, limit: 48 })).json as RecipeSearchResponse;
    const cat = (r: SearchResult) => r.recipe.categories.slice().sort()[0] ?? null;
    const main = primi.categories.slice().sort()[0];
    const different = res.results.filter((r) => cat(r) !== null && cat(r) !== main);
    expect(different.length).toBeGreaterThan(0);
    for (const r of different) expect(r.reasons.find((x) => x.kind === "taste")?.text).toBe("Qualcosa di diverso da ieri");
    for (const r of res.results.filter((x) => cat(x) === main)) expect(r.reasons.some((x) => x.kind === "taste")).toBe(false);
  });

  it("private inputs need their owner: a foreign pantry or context answers 404", async () => {
    const a = await signedIn();
    const pantry = await pantryWith(a, [["spaghetti", "100"]]);
    const b = await signedIn();
    expect((await search(b, { pantryId: pantry.id })).status).toBe(404);
    // A pantry filter needs an account: 401 without a session, 403 for a guest, same code.
    const anon = await new Client(ctx.app).req("POST", "/recipe-search", { pantryId: pantry.id });
    expect([anon.status, anon.json.error.code]).toEqual([401, "ACCOUNT_REQUIRED"]);
    const guest = new Client(ctx.app);
    await guest.guest();
    const asGuest = await guest.req("POST", "/recipe-search", { pantryId: pantry.id });
    expect([asGuest.status, asGuest.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
    expect((await search(b, { salesContextId: "00000000-0000-4000-8000-00000000ffff" })).status).toBe(404);
    // Anonymous search without private inputs works.
    expect((await new Client(ctx.app).req("POST", "/recipe-search", {})).status).toBe(200);
  });

  it("POST /recipe-estimates evaluates a whole page at once, in the asked order", async () => {
    const c = await signedIn();
    const page = (await c.req("GET", "/recipes?limit=6")).json as RecipeList;
    const ids = page.items.map((r) => r.id);
    const res = (await c.req("POST", "/recipe-estimates", { recipeIds: ids, salesContextId: DEMO_IDS.contextAlfa })).json as RecipeEstimateResponse;
    expect(res.items.map((i) => i.recipeId)).toEqual(ids);
    for (const { estimate: e } of res.items) {
      expect(e).not.toBeNull();
      expect(e!.estimatedSubtotalCents).toBeGreaterThanOrEqual(e!.knownSubtotalCents);
      expect(e!.gaps!.prices + e!.gaps!.toConfirm).toBe(e!.totalGroups - e!.coveredGroups);
    }
  });
});

describe("shopping lists (spec §15, §20.7)", () => {
  async function newList(c: Client, extra: Record<string, unknown> = {}, key?: string) {
    const carbonara = await recipe(c, "carbonara");
    const aglio = await recipe(c, "aglio, olio");
    const res = await c.req(
      "POST",
      "/shopping-lists",
      { recipes: [{ recipeVersionId: carbonara.shownVersion.id }, { recipeVersionId: aglio.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa, ...extra },
      key ? { "idempotency-key": key } : {},
    );
    return { res, carbonara, aglio };
  }

  it("AC-17: two recipes share the spaghetti: one row, packages bought once, both recipes credited; idempotent creation", async () => {
    const c = await signedIn();
    const pantry = await pantryWith(c, [["spaghetti", "50"]]);
    const { res } = await newList(c, { pantryId: pantry.id }, "list-key-1");
    expect(res.status).toBe(201);
    const list = res.json as ShoppingList;
    const spaghetti = list.items.filter((i) => i.content?.name === "spaghetti");
    expect(spaghetti).toHaveLength(1);
    const row = spaghetti[0]!.content!;
    expect(row.required).toEqual({ value: "540", unit: "g" });
    expect(row.missing).toEqual({ value: "490", unit: "g" });
    expect(row.product?.packages).toBe(1);
    expect(row.product?.packageLabel).toBe("500 g");
    expect(row.recipes.map((r) => r.title).sort()).toEqual(["Spaghetti aglio, olio e peperoncino", "Spaghetti alla carbonara"]);
    expect(list.recipeTitles).toHaveLength(2);
    // Portions are editable on the client: the original yield is a number, not the raw text.
    expect(list.selections.every((sel) => sel.yieldKind === "servings" && /^\d+(\.\d+)?$/.test(sel.originalYield ?? ""))).toBe(true);
    expect(list.context.dataMode).toBe("demo");
    expect(list.context.quoteId).not.toBeNull();
    // q.b. lines stay rows to complete, never 0 €.
    expect(list.items.some((i) => i.content?.uncertainty === "quantity_unknown")).toBe(true);
    expect(list.totals.complete).toBe(false);
    // The pantry itself is not exposed (spec §15.4, AC-35).
    expect(JSON.stringify(list)).not.toContain(pantry.lots[0]!.id);

    const replay = await newList(c, { pantryId: pantry.id }, "list-key-1");
    expect(replay.res.status).toBe(201);
    expect(replay.res.json.id).toBe(list.id);
    expect(((await c.req("GET", "/shopping-lists")).json.items as unknown[]).length).toBe(1);
  });

  it("AC-32: check is an explicit state; a retry keeps it; two rows can be checked in parallel", async () => {
    const c = await signedIn();
    const list = (await newList(c)).res.json as ShoppingList;
    const [x, y] = list.items;
    const first = (await c.req("PUT", `/shopping-lists/${list.id}/items/${x!.id}/check`, { checked: true })).json as ShoppingItem;
    expect(first.checked).toBe(true);
    const retry = (await c.req("PUT", `/shopping-lists/${list.id}/items/${x!.id}/check`, { checked: true })).json as ShoppingItem;
    expect(retry.checked).toBe(true);
    expect(retry.version).toBe(first.version);
    const [r1, r2] = await Promise.all([
      c.req("PUT", `/shopping-lists/${list.id}/items/${x!.id}/check`, { checked: false }),
      c.req("PUT", `/shopping-lists/${list.id}/items/${y!.id}/check`, { checked: true }),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const after = (await c.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    expect(after.items.find((i) => i.id === x!.id)!.checked).toBe(false);
    expect(after.items.find((i) => i.id === y!.id)!.checked).toBe(true);
    // A blind toggle does not exist: the body must say the state.
    expect((await c.req("PUT", `/shopping-lists/${list.id}/items/${x!.id}/check`, {})).status).toBe(422);
  });

  it("AC-33: recalculation keeps manual rows and purchases; apply takes only the server id, replays, refuses stale or expired", async () => {
    const c = await signedIn();
    const { res, carbonara } = await newList(c);
    let list = res.json as ShoppingList;
    const added = await c.req("POST", `/shopping-lists/${list.id}/items`, { name: "Tovaglioli", quantityText: "1 pacco" }, { "idempotency-key": "manual-1" });
    expect(added.status).toBe(201);
    list = added.json as ShoppingList;
    const manual = list.items.find((i) => i.origin === "manual")!;
    expect(manual.content).toBeNull();
    const guanciale = list.items.find((i) => i.content?.name === "guanciale")!;
    const spaghetti = list.items.find((i) => i.content?.name === "spaghetti")!;
    await c.req("PUT", `/shopping-lists/${list.id}/items/${guanciale.id}/check`, { checked: true });
    await c.req("PUT", `/shopping-lists/${list.id}/items/${spaghetti.id}/check`, { checked: true });

    // Only the carbonara, for 8: guanciale grows (top-up), aglio-olio rows go.
    const recalc = await c.req("POST", `/shopping-lists/${list.id}/recalculate`, {
      recipes: [{ recipeVersionId: carbonara.shownVersion.id, targetYield: { kind: "servings", value: "8" } }],
      salesContextId: DEMO_IDS.contextAlfa,
    });
    expect(recalc.status).toBe(201);
    const preview = recalc.json as Recalculation;
    expect(preview.manualKept).toBe(1);
    const kinds = new Map(preview.changes.map((ch) => [ch.name, ch.kind]));
    expect(kinds.get("guanciale")).toBe("top_up");
    expect(kinds.get("peperoncino fresco")).toBe("remove");
    // Nothing changed until applied.
    expect(((await c.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList).version).toBe(list.version);

    const stale = await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: list.version - 1 });
    expect(stale.status).toBe(409);
    // Totals or rows sent by the browser are ignored: only the id counts.
    const applied = await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: list.version, items: [], totalCents: 0 });
    expect(applied.status).toBe(200);
    const after = applied.json as ShoppingList;
    expect(after.version).toBe(list.version + 1);
    expect(after.items.find((i) => i.id === manual.id)?.name).toBe("Tovaglioli");
    const g = after.items.find((i) => i.id === guanciale.id)!;
    expect(g.checked).toBe(true);
    expect(g.topUp).toEqual({ value: "150", unit: "g" });
    expect(after.items.some((i) => i.content?.name === "peperoncino fresco")).toBe(false);
    expect(after.recipeTitles).toEqual(["Spaghetti alla carbonara"]);

    const replay = await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: list.version });
    expect(replay.status).toBe(200);
    expect(replay.json).toEqual(after);

    // A preview older than 15 minutes is gone.
    const late = createApp({ config: ctx.config, db: ctx.db, now: () => new Date(Date.now() + 16 * 60_000) });
    const fresh = (await c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: carbonara.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa })).json as Recalculation;
    const lateClient = new Client(late);
    lateClient.cookie = c.cookie;
    expect((await lateClient.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: fresh.recalculationId, expectedVersion: after.version })).status).toBe(410);
  });

  it("a pantry change after the preview requires a new preview", async () => {
    const c = await signedIn();
    const pantry = await pantryWith(c, [["spaghetti", "100"]]);
    const { res, carbonara } = await newList(c, { pantryId: pantry.id });
    const list = res.json as ShoppingList;
    const preview = (await c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: carbonara.shownVersion.id }], pantryId: pantry.id, salesContextId: DEMO_IDS.contextAlfa })).json as Recalculation;
    await c.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: await ingredientId(c, "guanciale"), quantityState: "known", quantity: { value: "50", unit: "g" } });
    const res2 = await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: list.version });
    expect(res2.status).toBe(409);
    expect(res2.json.error.message).toMatch(/dispensa è cambiata/);
  });

  it("AC-49: another principal cannot read, change, check, recalculate or apply", async () => {
    const a = await signedIn();
    const { res, carbonara } = await newList(a);
    const list = res.json as ShoppingList;
    const preview = (await a.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: carbonara.shownVersion.id }] })).json as Recalculation;
    const b = await signedIn();
    const own = ((await newList(b)).res.json as ShoppingList).id;
    const item = list.items[0]!.id;
    expect((await b.req("GET", `/shopping-lists/${list.id}`)).status).toBe(404);
    expect((await b.req("PATCH", `/shopping-lists/${list.id}`, { expectedVersion: list.version, name: "x" })).status).toBe(404);
    expect((await b.req("PUT", `/shopping-lists/${list.id}/items/${item}/check`, { checked: true })).status).toBe(404);
    expect((await b.req("PUT", `/shopping-lists/${own}/items/${item}/check`, { checked: true })).status).toBe(404);
    expect((await b.req("POST", `/shopping-lists/${list.id}/items`, { name: "x" })).status).toBe(404);
    expect((await b.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: carbonara.shownVersion.id }] })).status).toBe(404);
    // A's preview id is useless on B's list.
    expect((await b.req("POST", `/shopping-lists/${own}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: 0 })).status).toBe(404);
    expect((await b.req("DELETE", `/shopping-lists/${list.id}`)).status).toBe(404);
    expect((await b.req("GET", "/shopping-lists/not-a-uuid")).status).toBe(404);
  });

  it("manual rows can be edited and deleted; recipe rows change only with the recipes", async () => {
    const c = await signedIn();
    let list = (await newList(c)).res.json as ShoppingList;
    list = (await c.req("POST", `/shopping-lists/${list.id}/items`, { name: "Pane", department: "altro" })).json as ShoppingList;
    const manual = list.items.find((i) => i.origin === "manual")!;
    const edited = await c.req("PATCH", `/shopping-lists/${list.id}/items/${manual.id}`, { expectedVersion: manual.version, quantityText: "2 filoni", note: "integrale" });
    expect(edited.status).toBe(200);
    expect(edited.json.quantityText).toBe("2 filoni");
    expect((await c.req("PATCH", `/shopping-lists/${list.id}/items/${manual.id}`, { expectedVersion: manual.version, note: "altro" })).status).toBe(409);
    const recipeRow = list.items.find((i) => i.origin === "recipe")!;
    expect((await c.req("PATCH", `/shopping-lists/${list.id}/items/${recipeRow.id}`, { expectedVersion: recipeRow.version, name: "x" })).status).toBe(422);
    expect((await c.req("PATCH", `/shopping-lists/${list.id}/items/${recipeRow.id}`, { expectedVersion: recipeRow.version, note: "quello in offerta" })).status).toBe(200);
    expect((await c.req("DELETE", `/shopping-lists/${list.id}/items/${recipeRow.id}`)).status).toBe(422);
    expect((await c.req("DELETE", `/shopping-lists/${list.id}/items/${manual.id}`)).status).toBe(204);
    expect((await c.req("DELETE", `/shopping-lists/${list.id}`)).status).toBe(204);
    expect((await c.req("GET", `/shopping-lists/${list.id}`)).status).toBe(404);
  });

  it("without a store the list still has quantities and says prices need a store", async () => {
    const c = await signedIn();
    const carbonara = await recipe(c, "carbonara");
    const list = (await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: carbonara.shownVersion.id }] })).json as ShoppingList;
    expect(list.context.salesContextId).toBeNull();
    expect(list.totals.knownCents).toBeNull();
    expect(list.items.find((i) => i.content?.name === "guanciale")!.content!.uncertainty).toBe("no_store");
  });
});

describe("cook mode, 'Ho cucinato', history (spec §16)", () => {
  it("AC-46 + AC-34: steps never consume; the confirmation consumes once, even when retried", async () => {
    const c = await signedIn();
    const pantry = await pantryWith(c, [
      ["spaghetti", "500"],
      ["guanciale", "200"],
    ]);
    const carbonara = await recipe(c, "carbonara");

    // Progress: step and timer instants are saved per revision, nothing touches the pantry.
    const put = await c.req("PUT", `/cooking-progress/${carbonara.shownVersion.id}`, {
      stepIndex: 2,
      timers: [{ id: "t1", label: "Pasta", stepId: null, durationSeconds: 600, endsAt: new Date(Date.now() + 600_000).toISOString(), pausedRemainingSeconds: null }],
    });
    expect(put.status).toBe(200);
    const progress = (await c.req("GET", `/cooking-progress/${carbonara.shownVersion.id}`)).json as CookingProgress;
    expect(progress.stepIndex).toBe(2);
    expect(progress.timers[0]!.endsAt).not.toBeNull();
    expect(((await c.req("GET", `/pantries/${pantry.id}`)).json as PantryDetail).version).toBe(pantry.version);

    const preview = (await c.req("POST", "/cooking-records/preview", { recipe: { recipeVersionId: carbonara.shownVersion.id }, pantryId: pantry.id })).json as ConsumptionPreview;
    const sp = preview.items.find((i) => i.name === "spaghetti")!;
    expect(sp.fromPantry).toEqual({ value: "360", unit: "g" });
    const gu = preview.items.find((i) => i.name === "guanciale")!;
    expect(gu.fromPantry).toEqual({ value: "150", unit: "g" });

    const body = {
      operationId: "cook-operation-0001",
      recipeVersionId: carbonara.shownVersion.id,
      servings: 4,
      feedback: "again",
      note: "Più pepe la prossima volta",
      consumption: { pantryId: pantry.id, adjustments: [sp, gu].map((i) => ({ ingredientId: i.ingredientId, quantity: i.fromPantry! })) },
    };
    const first = await c.req("POST", "/cooking-records", body);
    expect(first.status).toBe(201);
    const result = first.json as CookingRecordResult;
    expect(result.replayed).toBe(false);
    const lots = () => result.pantry!.lots.map((l) => [l.ingredient.name, l.quantity?.value ?? null]).sort();
    expect(lots()).toEqual([
      ["guanciale", "50"],
      ["spaghetti", "140"],
    ]);

    const retry = await c.req("POST", "/cooking-records", body);
    expect(retry.status).toBe(200);
    expect((retry.json as CookingRecordResult).replayed).toBe(true);
    expect((retry.json as CookingRecordResult).record.id).toBe(result.record.id);
    const after = (await c.req("GET", `/pantries/${pantry.id}`)).json as PantryDetail;
    expect(after.lots.map((l) => [l.ingredient.name, l.quantity?.value ?? null]).sort()).toEqual(lots());
    // Same operation, different content: refused.
    expect((await c.req("POST", "/cooking-records", { ...body, feedback: "never" })).status).toBe(409);

    // Without consumption the pantry is untouched.
    const noPantry = await c.req("POST", "/cooking-records", { operationId: "cook-operation-0002", recipeVersionId: carbonara.shownVersion.id });
    expect(noPantry.status).toBe(201);
    expect(((await c.req("GET", `/pantries/${pantry.id}`)).json as PantryDetail).version).toBe(after.version);

    const history = (await c.req("GET", "/cooking-records")).json as CookingRecordList;
    expect(history.items).toHaveLength(2);
    const rec = history.items.find((r) => r.id === result.record.id)!;
    expect(rec.feedback).toBe("again");
    expect(rec.recipe?.title).toBe("Spaghetti alla carbonara");
    expect(rec.consumption?.adjustments.map((a) => a.name).sort()).toEqual(["guanciale", "spaghetti"]);
    const patched = await c.req("PATCH", `/cooking-records/${rec.id}`, { expectedVersion: rec.version, feedback: "meh" });
    expect(patched.json.feedback).toBe("meh");
    expect((await c.req("PATCH", `/cooking-records/${rec.id}`, { expectedVersion: rec.version, feedback: "never" })).status).toBe(409);

    // AC-49
    const b = await signedIn();
    expect(((await b.req("GET", "/cooking-records")).json as CookingRecordList).items).toEqual([]);
    expect((await b.req("PATCH", `/cooking-records/${rec.id}`, { expectedVersion: 1, feedback: "never" })).status).toBe(404);
    expect((await b.req("POST", "/cooking-records", { ...body, operationId: "cook-operation-b001" })).status).toBe(404);
    expect((await b.req("POST", "/cooking-records/preview", { recipe: { recipeVersionId: carbonara.shownVersion.id }, pantryId: pantry.id })).status).toBe(404);
    expect((await b.req("DELETE", `/cooking-records/${rec.id}`)).status).toBe(404);
    expect((await c.req("DELETE", `/cooking-records/${rec.id}`)).status).toBe(204);
  });

  it("AC-47: export contains lists, history and progress; deletion removes them", async () => {
    const c = await signedIn();
    const carbonara = await recipe(c, "carbonara");
    await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: carbonara.shownVersion.id }] });
    await c.req("POST", "/cooking-records", { operationId: "cook-export-0001", recipeVersionId: carbonara.shownVersion.id, feedback: "again" });
    await c.req("PUT", `/cooking-progress/${carbonara.shownVersion.id}`, { stepIndex: 1, timers: [] });
    await c.req("PUT", `/favorites/${carbonara.id}`);
    const exp = (await c.req("GET", "/me/export")).json;
    expect(exp.shoppingLists).toHaveLength(1);
    expect(exp.shoppingLists[0].items.length).toBeGreaterThan(0);
    expect(exp.cookingRecords).toHaveLength(1);
    expect(exp.cookingRecords[0].title).toBe("Spaghetti alla carbonara");
    expect(exp.cookingProgress).toHaveLength(1);
    expect(exp.favorites).toHaveLength(1);
    const principalId = exp.principal.id as string;
    expect(exp.pantries).toEqual([]);

    expect((await c.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect(await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.ownerPrincipalId, principalId))).toEqual([]);
    expect(await ctx.db.select().from(s.cookingRecords).where(eq(s.cookingRecords.ownerPrincipalId, principalId))).toEqual([]);
    expect(await ctx.db.select().from(s.cookingProgress).where(eq(s.cookingProgress.principalId, principalId))).toEqual([]);
  });

  it("export includes what is in each pantry, not only its name", async () => {
    const c = await signedIn();
    const pantry = await pantryWith(c, [["spaghetti", "250"], ["guanciale", null]]);
    const exp = (await c.req("GET", "/me/export")).json;
    expect(exp.pantries).toHaveLength(1);
    expect(exp.pantries[0]).toMatchObject({ id: pantry.id, name: "Casa" });
    expect(exp.pantries[0].lots.map((l: { ingredient: { name: string }; quantityState: string }) => [l.ingredient.name, l.quantityState]).sort()).toEqual([
      ["guanciale", "present_unknown"],
      ["spaghetti", "known"],
    ]);
  });

  it("DELETE /me/data leaves nothing of the principal in any table (M0–M6)", async () => {
    const marker = `segreto-${Date.now()}`;
    const c = await signedIn();
    const principalId = (await c.req("GET", "/me")).json.principalId as string;
    const carbonara = await recipe(c, "carbonara");
    const pantry = (await c.req("POST", "/pantries", { name: `Dispensa ${marker}` }, { "idempotency-key": `${marker}-p` })).json;
    const spaghetti = await ingredientId(c, "spaghetti");
    await c.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: spaghetti, quantityState: "known", quantity: { value: "500", unit: "g" }, note: marker });
    await c.req("POST", `/pantries/${pantry.id}/inventory-events`, { operationId: `${marker}-buy`, type: "purchase", adjustments: [{ ingredientId: spaghetti, quantity: { value: "100", unit: "g" } }] });
    const own = await c.req("POST", "/recipes", {
      title: `Ricetta ${marker}`,
      description: marker,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 10, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: 20, totalIsDerived: false },
      difficulty: "easy",
      categories: [],
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText("200 g di spaghetti"),
      steps: parseStepsText(`Cuocete. ${marker}`),
    });
    expect(own.status).toBe(201);
    await c.req("PUT", `/favorites/${carbonara.id}`);
    await c.req("PATCH", "/me/preferences", { theme: "dark", expectedVersion: 0 });
    const manual = await c.req("POST", "/price-observations/manual", {
      newContext: { storeName: `Negozio ${marker}`, city: "Milano", postalCode: "20121" },
      newProduct: { ingredientId: spaghetti, name: `Pasta ${marker}`, brand: null, packageQuantity: { value: "500", unit: "g" } },
      priceCents: 99,
      observedOn: new Date().toISOString().slice(0, 10),
    });
    expect(manual.status).toBe(201);
    await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: carbonara.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa, pantryId: pantry.id });
    const list = (await c.req("POST", "/shopping-lists", { name: `Lista ${marker}`, recipes: [{ recipeVersionId: carbonara.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa })).json as ShoppingList;
    await c.req("POST", `/shopping-lists/${list.id}/items`, { name: `Tovaglioli ${marker}` });
    await c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: carbonara.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa });
    await c.req("POST", "/cooking-records", { operationId: `${marker}-cook`, recipeVersionId: carbonara.shownVersion.id, note: marker, consumption: { pantryId: pantry.id, adjustments: [{ ingredientId: spaghetti, quantity: { value: "50", unit: "g" } }] } });
    await c.req("PUT", `/cooking-progress/${carbonara.shownVersion.id}`, { stepIndex: 2, timers: [] });
    await c.req("POST", "/recipe-imports", { urls: [`https://ricette.giallozafferano.it/${marker}.html`] });

    expect((await c.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const tables = await ctx.db.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = 'public'`);
    const leftovers: string[] = [];
    for (const { name } of tables) {
      const [row] = await ctx.db.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier(name)} t where to_jsonb(t)::text like ${`%${marker}%`} or to_jsonb(t)::text like ${`%${principalId}%`}`,
      );
      if (row!.n > 0) leftovers.push(`${name}: ${row!.n}`);
    }
    expect(leftovers).toEqual([]);
    expect((await c.req("GET", "/me")).status).toBe(401);
  });
});
