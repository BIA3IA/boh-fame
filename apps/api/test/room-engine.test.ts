import { createHash } from "node:crypto";
import { RoomSettings, type Category, type CookFeedback, type Occasion, type RecipeDetail, type RecipeList, type RecipeStatus, type RoomCreated, type RoomView, type SuggestionsResponse } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText, planRoomSuggestions, tasteProfile, zonedDate, type CookedEntry } from "@boh/domain";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * The rooms' suggestions through the engine (docs/algoritmi/consigli.md §11 step 4; docs/
 * decisions.md «Le stanze passano dal motore»): the «Usa i miei gusti» switch, the veto that
 * counts only with it, the route giving what `planRoomSuggestions` gives on the same catalogue,
 * table and seed, and no cut at 200 recipes.
 */

// 18/12/2026 at 20:00 in Rome: Natale is near.
const now = new Date("2026-12-18T19:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, env: { ROOM_MAX_MEMBERS: "6" }, now: () => now });
});
afterAll(async () => ctx?.dispose());

async function account(): Promise<{ c: Client; principalId: string }> {
  const c = new Client(ctx.app);
  const principalId = (await c.guest()).json.principalId as string;
  await ctx.db.execute(sql`update principals set kind = 'account' where id = ${principalId}`);
  return { c, principalId };
}

async function guest(): Promise<Client> {
  const c = new Client(ctx.app);
  await c.guest();
  return c;
}

async function createRoom(host: Client, extra: Record<string, unknown> = {}): Promise<RoomCreated> {
  const res = await host.req("POST", "/rooms", { displayName: "Anna", ...extra });
  expect(res.status).toBe(201);
  return res.json as RoomCreated;
}

async function join(c: Client, token: string, displayName: string, extra: Record<string, unknown> = {}): Promise<RoomView> {
  const res = await c.req("POST", "/rooms/join", { token, displayName, ...extra });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as RoomView;
}

const suggest = async (host: Client, id: string, query = "") => {
  const res = await host.req("POST", `/rooms/${id}/suggestions`, { query });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as SuggestionsResponse;
};

interface Cand {
  id: string;
  versionId: string;
  title: string;
  category: Category | null;
  categories: Category[];
  totalMinutes: number | null;
  occasions: Occasion[];
  produce: Array<{ months: number[] }>;
  status: RecipeStatus;
}

/** The public catalogue as the engine reads it (like recommend-photo.test.ts). */
async function catalogue(c: Client): Promise<Cand[]> {
  const list = (await c.req("GET", "/recipes?limit=48")).json as RecipeList;
  expect(list.items.length).toBeLessThan(48);
  const out: Cand[] = [];
  for (const r of list.items) {
    const detail = (await c.req("GET", `/recipes/${r.id}`)).json as RecipeDetail;
    out.push({ id: r.id, versionId: detail.currentVersion.id, title: r.title, category: r.categories[0] ?? null, categories: r.categories, totalMinutes: r.times.totalMinutes, occasions: detail.occasions, produce: [], status: r.status });
  }
  const lines = await ctx.db
    .select({ versionId: s.recipeIngredients.recipeVersionId, months: s.ingredients.seasonMonths })
    .from(s.recipeIngredients)
    .innerJoin(s.ingredients, eq(s.ingredients.id, s.recipeIngredients.ingredientId))
    .where(and(inArray(s.recipeIngredients.recipeVersionId, out.map((x) => x.versionId)), eq(s.recipeIngredients.optional, false), isNull(s.recipeIngredients.alternativeGroup), isNotNull(s.ingredients.seasonMonths)));
  for (const l of lines) if (l.months?.length) out.find((x) => x.versionId === l.versionId)!.produce.push({ months: l.months });
  return out;
}

async function cook(c: Client, cand: Cand, operationId: string, feedback: CookFeedback | null, at: Date): Promise<CookedEntry> {
  const res = await c.req("POST", "/cooking-records", { operationId, recipeVersionId: cand.versionId, ...(feedback ? { feedback } : {}) });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  await ctx.db.update(s.cookingRecords).set({ cookedAt: at }).where(eq(s.cookingRecords.operationId, operationId));
  return { recipeId: cand.id, category: cand.category, feedback, cookedAt: at };
}

describe("«Usa i miei gusti per i suggerimenti»", () => {
  it("is off by default, only for an account, and nobody else reads it", async () => {
    const host = await account();
    const created = await createRoom(host.c);
    expect(created.room.me.useTaste).toBe(false);

    // A guest has no saved taste: the switch stays off, and can't be turned on.
    const g = await guest();
    expect((await join(g, created.inviteToken, "Gino", { useTaste: true })).me.useTaste).toBe(false);
    const refused = await g.req("PUT", `/rooms/${created.room.id}/me/taste`, { useTaste: true });
    expect(refused.status).toBe(403);
    expect(refused.json.error.code).toBe("ACCOUNT_REQUIRED");
    expect((await g.req("PUT", `/rooms/${created.room.id}/me/taste`, { useTaste: false })).status).toBe(200);

    const b = await account();
    expect((await join(b.c, created.inviteToken, "Bruno", { useTaste: true })).me.useTaste).toBe(true);
    // The host reads members, never their switch.
    const seen = (await host.c.req("GET", `/rooms/${created.room.id}`)).json as RoomView;
    expect(seen.me.useTaste).toBe(false);
    for (const m of seen.members) expect(Object.keys(m)).not.toContain("useTaste");

    // Turned on and off at any time. The room's version stays: the host's page doesn't reshuffle
    // at the moment someone flips it, which would say who.
    const on = (await host.c.req("PUT", `/rooms/${created.room.id}/me/taste`, { useTaste: true })).json as RoomView;
    expect(on.me.useTaste).toBe(true);
    expect(on.version).toBe(seen.version);
    expect(((await b.c.req("PUT", `/rooms/${created.room.id}/me/taste`, { useTaste: false })).json as RoomView).me.useTaste).toBe(false);
    expect(((await host.c.req("GET", `/rooms/${created.room.id}`)).json as RoomView).version).toBe(seen.version);
    // Not a member: 404, like any foreign room.
    expect((await (await account()).c.req("PUT", `/rooms/${created.room.id}/me/taste`, { useTaste: true })).status).toBe(404);
  });

  it("a «non rifarei» hides a recipe only while its author's switch is on, and is never counted", async () => {
    const host = await account();
    // Milk is out for the host: some recipes are hidden, and counted.
    const created = await createRoom(host.c, { constraints: { diet: null, excludedIngredientIds: [], allergens: ["latte"] } });
    const id = created.room.id;
    const b = await account();
    await join(b.c, created.inviteToken, "Bruno");
    const cat = await catalogue(b.c);
    const all = await suggest(host.c, id);
    expect(all.incompatibleCount).toBeGreaterThan(0);
    // A recipe fine for everybody, and one nobody can have because of the milk: Bruno vetoes both.
    const target = cat.find((x) => x.id === all.items.find((i) => i.compatibility.status === "compatible")!.recipeId)!;
    const shown = new Set(all.items.map((i) => i.recipeId));
    const milky = cat.find((x) => x.status === "ready" && !shown.has(x.id))!;
    await cook(b.c, target, "room-veto-0001", "never", new Date("2026-11-01T19:00:00Z"));
    await cook(b.c, milky, "room-veto-0002", "never", new Date("2026-11-02T19:00:00Z"));

    const before = await suggest(host.c, id, target.title);
    expect(before.items.map((i) => i.recipeId)).toContain(target.id);

    await b.c.req("PUT", `/rooms/${id}/me/taste`, { useTaste: true });
    const vetoed = await suggest(host.c, id, target.title);
    expect(vetoed.items.map((i) => i.recipeId)).not.toContain(target.id);
    // The count of what someone can't eat never moves with a veto, either way.
    expect((await suggest(host.c, id)).incompatibleCount).toBe(all.incompatibleCount);

    await b.c.req("PUT", `/rooms/${id}/me/taste`, { useTaste: false });
    expect((await suggest(host.c, id, target.title)).items.map((i) => i.recipeId)).toContain(target.id);
  });
});

describe("«Rigido: non proporre niente che lo superi»", () => {
  it("a strict budget keeps out what is known to cost more; a soft one only shows the price", async () => {
    const host = await account();
    const created = await createRoom(host.c, { settings: { people: 2, salesContextId: DEMO_IDS.contextAlfa } });
    const id = created.room.id;
    const open = await suggest(host.c, id);
    // A recipe with a complete price at the demo store, and a budget a cent below it.
    const dear = open.items.find((i) => i.estimateCents !== null)!;
    expect(dear).toBeTruthy();
    const amountCents = dear.estimateCents! - 1;
    const patch = async (strict: boolean) => {
      const v = ((await host.c.req("GET", `/rooms/${id}`)).json as RoomView).version;
      const res = await host.c.req("PATCH", `/rooms/${id}`, { expectedVersion: v, settings: { people: 2, salesContextId: DEMO_IDS.contextAlfa, budget: { amountCents, strict } } });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
    };
    await patch(false);
    expect((await suggest(host.c, id)).items.map((i) => i.recipeId)).toContain(dear.recipeId);
    await patch(true);
    const strict = await suggest(host.c, id);
    expect(strict.items.map((i) => i.recipeId)).not.toContain(dear.recipeId);
    // An unknown price is not «over»: those stay.
    expect(strict.items.length).toBeGreaterThan(0);
    for (const i of strict.items) if (i.estimateCents !== null) expect(i.estimateCents).toBeLessThanOrEqual(amountCents);
  });
});

describe("fotografia API: the room's suggestions are the engine's", () => {
  it("the route gives what planRoomSuggestions gives on the same catalogue, table and seed", async () => {
    const host = await account();
    const created = await createRoom(host.c, { useTaste: true, settings: { people: 4 } });
    const id = created.room.id;
    const b = await account();
    const g = await guest();
    const quiet = await account();
    await join(b.c, created.inviteToken, "Bruno", { useTaste: true });
    await join(g, created.inviteToken, "Gino");
    await join(quiet.c, created.inviteToken, "Quieta");
    await host.c.req("PUT", `/rooms/${id}/me/taste`, { useTaste: true });

    const cat = await catalogue(host.c);
    const ready = cat.filter((x) => x.status === "ready");
    const [r0, r1, r2, r3, r4, r5] = ready;
    const hostCooked = [await cook(host.c, r0!, "room-host-0001", "again", new Date("2026-12-01T19:00:00Z")), await cook(host.c, r1!, "room-host-0002", "meh", new Date("2026-11-20T19:00:00Z"))];
    expect((await host.c.req("PUT", `/favorites/${r2!.id}`)).status).toBe(204);
    const bCooked = [
      await cook(b.c, r0!, "room-bruno-0001", "meh", new Date("2026-12-10T19:00:00Z")),
      await cook(b.c, r3!, "room-bruno-0002", null, new Date("2026-12-18T12:00:00Z")),
      await cook(b.c, r4!, "room-bruno-0003", "never", new Date("2026-10-01T19:00:00Z")),
    ];
    // Quieta's switch is off: her veto and her history count for nothing.
    await cook(quiet.c, r5!, "room-quiet-0001", "never", new Date("2026-12-01T19:00:00Z"));

    const got = await suggest(host.c, id);
    // No constraints in the room: everything is fine to eat, nothing hidden.
    expect(got.incompatibleCount).toBe(0);
    const [row] = await ctx.db.select().from(s.rooms).where(eq(s.rooms.id, id));
    const seed = `room:${id}:${createHash("sha256").update(JSON.stringify(RoomSettings.parse(row!.settings))).digest("base64url").slice(0, 16)}`;
    const table = [tasteProfile(hostCooked, [r2!.id], now), tasteProfile(bCooked, [], now)];
    const want = planRoomSuggestions(
      cat.map((x) => ({ ...x, dietary: "compatible" as const })),
      seed,
      { day: zonedDate(now), table },
    );
    expect(got.items.map((i) => i.recipeId)).toEqual(want.picks.map((p) => p.candidate.id));
    expect(got.items.map((i) => i.recipeId)).not.toContain(r4!.id);
    expect(got.items.map((i) => i.recipeId)).toContain(r5!.id);
    // Just cooked by Bruno: after every other safe one.
    expect(got.items.at(-1)!.recipeId).toBe(r3!.id);
    // The same request, the same page: the seed is the room and its settings.
    expect((await suggest(host.c, id)).items.map((i) => i.recipeId)).toEqual(got.items.map((i) => i.recipeId));
  });
});

// Last in the file: its public recipes would join the catalogue of the tests above.
describe("no cut at 200 recipes (spec §13.6; appendix A.5)", () => {
  it("every candidate the host can open counts: 201 hidden and still a full page", async () => {
    const recipe = (title: string, ingredients: string) => ({
      title,
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
      difficulty: "easy",
      categories: ["primi"],
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText(ingredients),
      steps: parseStepsText("Mescolate e servite."),
      visibility: "public",
    });
    const bodies = [
      ...Array.from({ length: 201 }, (_, i) => recipe(`Zuppetta di prova al latte ${i}`, "200 ml di latte\nsale q.b.")),
      ...Array.from({ length: 25 }, (_, i) => recipe(`Zuppetta di prova al riso ${i}`, "200 g di riso\nsale q.b.")),
    ];
    // Public, from three authors: one account keeps at most 100 recipes of its own.
    const authors = [await account(), await account(), await account()];
    for (const [i, body] of bodies.entries()) {
      const res = await authors[i % 3]!.c.req("POST", "/recipes", body);
      expect(res.status, JSON.stringify(res.json)).toBe(201);
    }
    const host = await account();
    const created = await createRoom(host.c, { constraints: { diet: null, excludedIngredientIds: [], allergens: ["latte"] } });
    const got = await suggest(host.c, created.room.id, "Zuppetta di prova");
    // With the old `.limit(200)` at most 200 rows were read: 201 hidden and a page could not both be.
    expect(got.incompatibleCount).toBe(201);
    expect(got.items).toHaveLength(24);
    for (const item of got.items) expect(item.title).toMatch(/al riso/);
  }, 180_000);
});
