import type { HouseDetail, HouseInviteCreated, OwnFoods, OwnMergeResponse, OwnMerges, PantrySummary, RecipeDetail, RoomCreated, ShoppingList } from "@boh/contracts";
import {
  OperatorDuplicates,
  OwnDuplicateDecisionResponse,
  OwnFoods as OwnFoodsSchema,
  OwnMergePreview,
  OwnMergeResponse as MergeSchema,
  OwnMerges as MergesSchema,
  OwnUnmergePreview,
  OwnUnmergeResponse,
} from "@boh/contracts";
import { DEMO_IDS, seedTags } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * One's own duplicates (docs/algoritmi/alimenti.md §3.6; docs/decisions.md, «I propri alimenti doppi»),
 * all on synthetic foods. The engine is the operator's, tested in `catalog-merge.test.ts`: here, whose
 * foods it works on, what each one is told, and what the others of a house or a room see.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
  await seedTags(ctx.db);
});
afterAll(async () => ctx?.dispose());

interface Person {
  c: Client;
  id: string;
}
async function person(c?: Client): Promise<Person> {
  const client = c ?? (await ctx.account());
  return { c: client, id: (await client.req("GET", "/me")).json.principalId as string };
}
const enumArray = (values: string[]) => sql`${`{${values.join(",")}}`}::allergen[]`;
async function food(name: string, over: { owner?: string | null; status?: string; dimension?: string | null; allergens?: string[] | null; mayContain?: string[] } = {}): Promise<string> {
  const [row] = await ctx.db.execute<{ id: string }>(sql`
    insert into ingredients (key, canonical_name, base_dimension, status, owner_principal_id, allergens, may_contain)
    values (${`priv-${crypto.randomUUID()}`}, ${name}, ${over.dimension === undefined ? "mass" : over.dimension}, ${over.status ?? "approved"}, ${over.owner ?? null},
      ${over.allergens ? enumArray(over.allergens) : sql`null`}, ${enumArray(over.mayContain ?? [])})
    returning id`);
  return row!.id;
}
const propose = async (p: Person, name: string, baseDimension: string | null = "mass") => {
  const res = await p.c.req("POST", "/ingredients/proposals", { name, baseDimension });
  expect([res.status, res.json?.error?.message]).toEqual([201, undefined]);
  return res.json.id as string;
};
const NONE = "0".repeat(64);
const previewOf = (p: Person, sourceId: string, targetId: string) => p.c.req("GET", `/ingredients/own/merges/preview?sourceId=${sourceId}&targetId=${targetId}`);
async function allowed(p: Person, sourceId: string, targetId: string) {
  const res = await previewOf(p, sourceId, targetId);
  expect([res.status, res.json?.error?.message ?? res.json?.message]).toEqual([200, undefined]);
  const out = OwnMergePreview.parse(res.json);
  if (!out.allowed) throw new Error(out.message);
  return out;
}
const post = (p: Person, sourceId: string, targetId: string, fingerprint: string) => p.c.req("POST", "/ingredients/own/merges", { sourceId, targetId, fingerprint });
async function merged(p: Person, sourceId: string, targetId: string): Promise<OwnMergeResponse> {
  const res = await post(p, sourceId, targetId, (await allowed(p, sourceId, targetId)).fingerprint);
  expect([res.status, res.json?.error?.message]).toEqual([201, undefined]);
  return MergeSchema.parse(res.json);
}
const undoPath = (id: string) => `/ingredients/own/merges/${id}/undo`;
async function undone(p: Person, mergeId: string) {
  const before = OwnUnmergePreview.parse((await p.c.req("GET", undoPath(mergeId))).json);
  const res = await p.c.req("POST", undoPath(mergeId), { fingerprint: before.fingerprint });
  expect([res.status, res.json?.error?.message]).toEqual([200, undefined]);
  const { outcome } = OwnUnmergeResponse.parse(res.json);
  expect(outcome).toEqual(before.outcome);
  return outcome;
}
const own = async (p: Person): Promise<OwnFoods> => OwnFoodsSchema.parse((await p.c.req("GET", "/ingredients/own")).json);
const merges = async (p: Person): Promise<OwnMerges["items"]> => MergesSchema.parse((await p.c.req("GET", "/ingredients/own/merges")).json).items;
const pantryOf = async (p: Person) => (await p.c.req("POST", "/pantries", { name: "Dispensa" })).json.id as string;
const addLot = async (p: Person, pantryId: string, ingredientId: string, value = "500") =>
  expect((await p.c.req("POST", `/pantries/${pantryId}/lots`, { ingredientId, quantityState: "known", quantity: { value, unit: "g" }, expiresOn: null, note: null })).status).toBe(201);
const foodRow = async (id: string) => (await ctx.db.execute<Record<string, unknown>>(sql`select status, merged_into_id as into, owner_principal_id as owner, allergens::text as allergens, may_contain::text as may from ingredients where id = ${id}`))[0];

/** Every row that names a food, and every food but for when it was touched. */
const TABLES = ["ingredient_aliases", "unit_conversions", "product_matches", "provider_product_mappings", "pantry_lots", "pantry_staples", "room_shared_items", "avoided_ingredients", "recipe_ingredients", "shopping_items"];
async function everything() {
  const out: Record<string, unknown> = {};
  for (const t of TABLES) out[t] = (await ctx.db.execute<{ row: unknown }>(sql`select to_jsonb(t) as row from ${sql.identifier(t)} t order by to_jsonb(t)::text`)).map((r) => r.row);
  out.ingredients = (await ctx.db.execute<{ row: unknown }>(sql`select to_jsonb(t) - 'updated_at' as row from ingredients t order by id`)).map((r) => r.row);
  return out;
}

async function cook(p: Person, title: string, lines: string): Promise<RecipeDetail> {
  const res = await p.c.req("POST", "/recipes", {
    title,
    description: null,
    visibility: "private",
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
    difficulty: "easy",
    categories: ["primi"],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText(lines),
    steps: parseStepsText("Cuoci."),
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as RecipeDetail;
}
const listOf = async (p: Person, recipe: RecipeDetail, base = ""): Promise<ShoppingList> => {
  const res = await p.c.req("POST", `${base}/shopping-lists`, { name: "Spesa", recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as ShoppingList;
};

describe("whose foods", () => {
  it("only with an account", async () => {
    const guest = new Client(ctx.app);
    await guest.guest();
    const id = crypto.randomUUID();
    for (const [client, status] of [[new Client(ctx.app), 401], [guest, 403]] as const) {
      for (const [method, path] of [
        ["GET", "/ingredients/own"],
        ["PUT", "/ingredients/own/duplicates"],
        ["GET", "/ingredients/own/merges"],
        ["GET", "/ingredients/own/merges/preview"],
        ["POST", "/ingredients/own/merges"],
        ["GET", undoPath(id)],
        ["POST", undoPath(id)],
      ] as const) expect((await client.req(method, path, method === "GET" ? undefined : {})).status, `${method} ${path}`).toBe(status);
    }
  });

  it("foreign, public, missing or malformed: the same 404 in every place, and nothing changes", async () => {
    const [alice, bob] = [await person(), await person()];
    const [mine, other] = [await propose(alice, "farro lungo"), await propose(alice, "riso tondo")];
    const strangers = [await propose(bob, "farro lungo"), await food("farro pubblico"), await food("rifiutato di Bob", { owner: bob.id }), crypto.randomUUID(), "non-un-id"];
    const before = await everything();
    const bodies = new Set<string>();
    const refused = (res: { status: number; json: { error: { requestId?: string } } }) => {
      expect(res.status).toBe(404);
      const { requestId: _, ...error } = res.json.error;
      bodies.add(JSON.stringify(error));
    };
    for (const id of strangers) {
      for (const [a, b] of [[id, mine], [mine, id], [id, id]] as const) {
        refused(await previewOf(alice, a, b));
        refused(await post(alice, a, b, NONE));
        refused(await alice.c.req("PUT", "/ingredients/own/duplicates", { aId: a, bId: b, decision: "distinct" }));
      }
      refused(await alice.c.req("GET", undoPath(id)));
      refused(await alice.c.req("POST", undoPath(id), { fingerprint: NONE }));
    }
    refused(await alice.c.req("GET", "/ingredients/own/merges/preview"));
    expect(bodies.size).toBe(1);
    expect(await everything()).toEqual(before);

    // The merge of Alice is nothing to Bob, whatever he has in his hands.
    const { mergeId } = await merged(alice, other, mine);
    refused(await bob.c.req("GET", undoPath(mergeId)));
    refused(await bob.c.req("POST", undoPath(mergeId), { fingerprint: NONE }));
    refused(await previewOf(bob, other, mine));
    expect(bodies.size).toBe(1);
    expect(await merges(bob)).toEqual([]);
    expect(await merges(alice)).toHaveLength(1);
  });

  it("a food with itself is refused with its reason", async () => {
    const alice = await person();
    const a = await propose(alice, "miglio");
    expect(OwnMergePreview.parse((await previewOf(alice, a, a)).json)).toMatchObject({ allowed: false, reason: "same_food" });
    const refused = await post(alice, a, a, NONE);
    expect([refused.status, refused.json.error.code]).toEqual([422, "MERGE_REFUSED"]);
  });

  it("two people with foods of the same name: each sees and merges their own", async () => {
    const [alice, bob] = [await person(), await person()];
    const make = async (p: Person) => {
      const ids = { a: await propose(p, "pomodorini secchi"), b: await propose(p, "pomodorino secco") };
      await addLot(p, await pantryOf(p), ids.b);
      return ids;
    };
    const [hers, his] = [await make(alice), await make(bob)];
    for (const [p, ids] of [[alice, hers], [bob, his]] as const) {
      const seen = await own(p);
      expect(seen.foods.map((f) => f.id).sort()).toEqual([ids.a, ids.b].sort());
      expect(seen.pairs).toMatchObject({ total: 1, items: [{ sourceId: ids.b, targetId: ids.a }] });
      expect(seen.foods.find((f) => f.id === ids.b)!.usage.lots).toBe(1);
    }
    const { outcome } = await merged(alice, hers.b, hers.a);
    expect(outcome.usage.lots).toBe(1);
    expect(await foodRow(his.b)).toMatchObject({ status: "pending", into: null });
    expect((await own(bob)).pairs.total).toBe(1);
    expect((await own(alice)).pairs.total).toBe(0);
    expect((await own(alice)).foods).toMatchObject([{ id: hers.a, usage: { lots: 1 } }]);
  });

  it("the operator and the person never see nor undo each other's merges, though the same person can be both", async () => {
    const both = await person(await ctx.operator());
    const alice = await person();
    const [a, b, c] = [await propose(alice, "ceci neri"), await propose(alice, "ceci neretti"), await propose(alice, "cicerchie")];
    const pub = await food("cicerchia comune");
    const hers = await merged(alice, b, a);
    const seen = (await both.c.req("GET", `/operator/catalog/merges/preview?sourceId=${c}&targetId=${pub}`)).json.fingerprint as string;
    const his = await both.c.req("POST", "/operator/catalog/merges", { sourceId: c, targetId: pub, fingerprint: seen });
    expect(his.status).toBe(201);

    expect((await merges(alice)).map((m) => m.id)).toEqual([hers.mergeId]);
    expect((await both.c.req("GET", "/operator/catalog/merges?limit=1000")).json.items.map((m: { id: string }) => m.id)).not.toContain(hers.mergeId);
    for (const [p, path] of [[alice, undoPath(his.json.mergeId)], [both, `/operator/catalog/merges/${hers.mergeId}/undo`], [both, undoPath(his.json.mergeId)]] as const) {
      expect((await p.c.req("GET", path)).status).toBe(404);
      expect((await p.c.req("POST", path, { fingerprint: NONE })).status).toBe(404);
    }
    // The one the operator took is no longer hers to merge; the one she merged is not in the queue's.
    expect((await previewOf(alice, c, a)).status).toBe(404);
    expect((await both.c.req("GET", `/operator/catalog/merges/preview?sourceId=${b}&targetId=${pub}`)).status).toBe(404);

    // The operator, on foods of their own: two different lists.
    const mine = await merged(both, await propose(both, "lupini dolci"), await propose(both, "lupini"));
    expect((await merges(both)).map((m) => m.id)).toEqual([mine.mergeId]);
    expect((await both.c.req("GET", `/operator/catalog/merges/${mine.mergeId}/undo`)).status).toBe(404);
    await undone(both, mine.mergeId);
  });
});

describe("the pairs", () => {
  it("the older stays; «Non sono doppioni» takes the pair away until undone, and only from her page", async () => {
    const operator = await ctx.operator();
    const alice = await person();
    const old = await propose(alice, "borragine selvatica");
    const recent = await propose(alice, "borragini selvatiche");
    expect((await own(alice)).pairs).toMatchObject({ total: 1, items: [{ sourceId: recent, targetId: old }] });
    const decide = async (decision: string) => {
      const res = await alice.c.req("PUT", "/ingredients/own/duplicates", { aId: recent, bId: old, decision });
      expect(res.status).toBe(200);
      return OwnDuplicateDecisionResponse.parse(res.json);
    };
    expect((await decide("distinct")).distinct).toBe(true);
    await decide("distinct");
    const after = await own(alice);
    expect(after.pairs.total).toBe(0);
    expect(after.distinct).toHaveLength(1);
    // Neither answer is the other's.
    const [row] = await ctx.db.execute<{ attributes: Record<string, unknown> }>(sql`select attributes from ingredients where id = ${recent}`);
    expect(Object.keys(row!.attributes)).toEqual(["distinctForOwner"]);
    expect(OperatorDuplicates.parse((await operator.req("GET", "/operator/catalog/duplicates?pairs=1000")).json).distinct.items.map((d) => d.a.id)).not.toContain(recent);
    expect((await decide("restore")).distinct).toBe(false);
    expect((await own(alice)).pairs.total).toBe(1);
  });

  it("never with a public food, even of the same name", async () => {
    const alice = await person();
    await food("tarassaco");
    await propose(alice, "tarassaco comune");
    await propose(alice, "tarassachi");
    const text = JSON.stringify(await own(alice));
    expect((await own(alice)).foods).toHaveLength(2);
    expect(text).not.toContain('"tarassaco"');
  });
});

describe("merge and undo", () => {
  it("the preview says where it is used and writes nothing; the undo puts every row back", async () => {
    const alice = await person();
    const target = await propose(alice, "miglio arso");
    const source = await propose(alice, "miglio bruciato");
    const pantryId = await pantryOf(alice);
    await addLot(alice, pantryId, source);
    await addLot(alice, pantryId, source, "200");
    await ctx.db.execute(sql`insert into pantry_staples (pantry_id, ingredient_id) values (${pantryId}, ${source}), (${pantryId}, ${target})`);
    expect((await alice.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [source] })).status).toBe(200);
    const recipe = await cook(alice, "Orecchiette", "300 g di miglio bruciato");
    await listOf(alice, recipe);

    const before = await everything();
    const { outcome } = await allowed(alice, source, target);
    expect(outcome).toEqual({
      source: { id: source, name: "miglio bruciato" },
      target: { id: target, name: "miglio arso" },
      usage: { recipes: 1, lots: 2, staples: 1, lists: 1, houseLists: 0, rooms: 0, inHousePantry: false },
      avoided: "source",
      sameStaples: 1,
      addedAllergens: [],
      dimensionUnknown: false,
    });
    expect(await everything()).toEqual(before);

    const res = await merged(alice, source, target);
    expect(res.outcome).toEqual(outcome);
    expect(await foodRow(source)).toMatchObject({ status: "merged", into: target, owner: alice.id });
    const now = await own(alice);
    expect(now.foods).toMatchObject([{ id: target, avoided: true, usage: { recipes: 1, lots: 2, staples: 1, lists: 1 } }]);
    // The recipe keeps its text and reads as the other food.
    const read = (await alice.c.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(JSON.stringify(read)).toContain("miglio bruciato");
    expect(await merges(alice)).toMatchObject([{ id: res.mergeId, source: { id: source }, target: { id: target }, blocked: null }]);

    const back = await undone(alice, res.mergeId);
    expect(back).toMatchObject({ usage: { recipes: 1, lots: 2, staples: 1, lists: 1 }, staysOnTarget: 0, unclearLines: 0, avoided: true });
    expect(await everything()).toEqual(before);
    expect(await merges(alice)).toEqual([]);
  });

  it("no allergen is lost, and the undo takes back the ones the merge brought", async () => {
    const alice = await person();
    const target = await food("crema bianca", { owner: alice.id, status: "pending" });
    const reviewed = await food("crema chiara", { owner: alice.id, allergens: ["latte"], mayContain: ["soia"] });
    const { outcome, mergeId } = await merged(alice, reviewed, target);
    expect([...outcome.addedAllergens].sort()).toEqual(["latte", "soia"]);
    // Nobody reviewed the one that stays: the certain one is «può contenere», and it is not «without allergens».
    expect(await foodRow(target)).toMatchObject({ allergens: null });
    expect(String((await foodRow(target))!.may)).toContain("latte");
    await undone(alice, mergeId);
    expect(await foodRow(target)).toMatchObject({ allergens: null, may: "{}" });
    expect(await foodRow(reviewed)).toMatchObject({ allergens: "{latte}", may: "{soia}" });
  });

  it("two dimensions are refused; an unknown one is said", async () => {
    const alice = await person();
    const [grams, pieces, unknown] = [await propose(alice, "panetti"), await propose(alice, "panettini", "count"), await propose(alice, "panettoncini", null)];
    const refused = OwnMergePreview.parse((await previewOf(alice, pieces, grams)).json);
    expect(refused).toMatchObject({ allowed: false, reason: "dimensions" });
    expect(JSON.stringify(refused)).not.toMatch(/conversione|catalogo/);
    expect((await post(alice, pieces, grams, NONE)).status).toBe(422);
    expect((await allowed(alice, unknown, grams)).outcome.dimensionUnknown).toBe(true);
  });

  it("the confirmation is of what was on screen; twice is one, also at the same time, and two opposite ones never make a loop", async () => {
    const alice = await person();
    const [a, b] = [await propose(alice, "senape bruna"), await propose(alice, "senape scura")];
    const stale = (await allowed(alice, b, a)).fingerprint;
    await addLot(alice, await pantryOf(alice), b);
    expect((await post(alice, b, a, stale)).status).toBe(409);
    expect(await foodRow(b)).toMatchObject({ status: "pending" });

    const [forth, back] = [(await allowed(alice, b, a)).fingerprint, (await allowed(alice, a, b)).fingerprint];
    const all = await Promise.all([post(alice, b, a, forth), post(alice, a, b, back), post(alice, b, a, forth)]);
    const made = all.filter((r) => r.status === 201);
    expect(made).toHaveLength(1);
    const loops = await ctx.db.execute(sql`select 1 from ingredients x join ingredients y on y.id = x.merged_into_id where x.owner_principal_id = ${alice.id} and y.status = 'merged'`);
    expect([...loops]).toEqual([]);
    const [m] = await merges(alice);
    const again = await post(alice, m!.source.id, m!.target.id, m!.source.id === b ? forth : back);
    expect([again.status, again.json.mergeId]).toEqual([200, m!.id]);
    // Already merged: the preview has nothing to show, and it can't go anywhere else.
    expect((await previewOf(alice, m!.source.id, m!.target.id)).status).toBe(409);
    expect((await previewOf(alice, m!.source.id, await propose(alice, "senape gialla"))).status).toBe(409);

    const { fingerprint } = (await alice.c.req("GET", undoPath(m!.id))).json;
    const undos = await Promise.all([1, 2].map(() => alice.c.req("POST", undoPath(m!.id), { fingerprint })));
    expect(undos.map((r) => r.status)).toEqual([200, 200]);
    expect(undos[0]!.json).toEqual(undos[1]!.json);
    expect(await ctx.db.execute(sql`select 1 from audit_events where action = 'catalog.ingredient.unmerge' and diff->>'mergeId' = ${m!.id}`)).toHaveLength(1);
  });

  it("one on top of another is undone from the last", async () => {
    const alice = await person();
    const [a, b, c] = [await propose(alice, "orzo primo"), await propose(alice, "avena seconda"), await propose(alice, "segale terza")];
    const first = await merged(alice, a, b);
    const second = await merged(alice, b, c);
    expect((await merges(alice)).map((m) => [m.id, m.blocked])).toEqual([[second.mergeId, null], [first.mergeId, "merged_again"]]);
    expect((await alice.c.req("GET", undoPath(first.mergeId))).status).toBe(409);
    await undone(alice, second.mergeId);
    await undone(alice, first.mergeId);
    for (const id of [a, b, c]) expect(await foodRow(id)).toMatchObject({ status: "pending", into: null });
  });

  it("once the operator makes the one that stays public, the undo says why it can't, and says it in the list", async () => {
    const operator = await ctx.operator();
    const alice = await person();
    const [a, b] = [await propose(alice, "bietola rossa"), await propose(alice, "bietola rosata")];
    const pub = await food("bietola comune");
    const { mergeId } = await merged(alice, b, a);
    const seen = (await operator.req("GET", `/operator/catalog/merges/preview?sourceId=${a}&targetId=${pub}`)).json.fingerprint as string;
    expect((await operator.req("POST", "/operator/catalog/merges", { sourceId: a, targetId: pub, fingerprint: seen })).status).toBe(201);
    expect(await merges(alice)).toMatchObject([{ id: mergeId, target: { id: a, name: "bietola rossa" }, blocked: "now_public" }]);
    const late = await alice.c.req("GET", undoPath(mergeId));
    expect([late.status, late.json.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(late.json.error.message).toContain("catalogo di tutti");
  });

  it("a merged food still counts for the limit of the proposals, and its name can be proposed again", async () => {
    const alice = await person();
    const [a, b] = [await propose(alice, "sorgo uno"), await propose(alice, "sorgo due")];
    await merged(alice, b, a);
    await ctx.db.execute(sql`insert into ingredients (key, canonical_name, status, owner_principal_id) select 'priv-' || gen_random_uuid(), 'riempitivo ' || i, 'pending', ${alice.id}::uuid from generate_series(1, 97) i`);
    await propose(alice, "sorgo due");
    const over = await alice.c.req("POST", "/ingredients/proposals", { name: "sorgo tre", baseDimension: "mass" });
    expect([over.status, over.json.error.code]).toEqual([409, "LIMIT_REACHED"]);
  });

  it("previews, merges and undos share one limit", async () => {
    const alice = await person();
    const [a, b] = [await propose(alice, "timo limone"), await propose(alice, "timo cedro")];
    let last = 200;
    for (let i = 0; i < 120; i++) last = (await previewOf(alice, b, a)).status;
    expect(last).toBe(200);
    expect((await previewOf(alice, b, a)).status).toBe(429);
    expect((await post(alice, b, a, NONE)).status).toBe(429);
    expect((await alice.c.req("GET", "/ingredients/own")).status).toBe(200);
  });
});

describe("a house and a room", () => {
  it("counts only what she sees, says when others are in it, and changes nothing for them", async () => {
    const [alice, bob] = [await person(), await person()];
    const house = (await alice.c.req("POST", "/houses", { name: "Casa Prova", displayName: "Alice" })).json as HouseDetail;
    const { token } = (await alice.c.req("POST", `/houses/${house.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
    expect((await bob.c.req("POST", "/houses/join", { token, displayName: "Bob" })).status).toBeLessThan(300);
    const pantry = (await alice.c.req("POST", `/houses/${house.id}/pantries`, { name: "Di casa" })).json as PantrySummary;
    const [target, source] = [await propose(alice, "erbe di campo"), await propose(alice, "erbette di campo")];
    await addLot(alice, pantry.id, source);
    const list = await listOf(alice, await cook(alice, "Minestra", "300 g di erbette di campo"), `/houses/${house.id}`);
    const room = (await alice.c.req("POST", "/rooms", { displayName: "Alice" })).json as RoomCreated;
    expect((await bob.c.req("POST", "/rooms/join", { token: room.inviteToken, displayName: "Bob" })).status).toBe(200);
    await ctx.db.execute(sql`insert into room_shared_items (room_id, member_id, ingredient_id, quantity_state) select ${room.room.id}, id, ${source}, 'present_unknown' from room_members where room_id = ${room.room.id} and principal_id = ${alice.id}`);
    // A house she is not in, where her food was left: not hers to be told about.
    const far = await pantryOf(bob);
    await ctx.db.execute(sql`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit) values (${far}, ${source}, 'known', 100, 'g')`);

    const bobSees = async () => {
      const { version: _v, updatedAt: _u, ...ofPantry } = (await bob.c.req("GET", `/pantries/${pantry.id}`)).json;
      const { serverTime: _s, ...ofRoom } = (await bob.c.req("GET", `/rooms/${room.room.id}`)).json;
      return { pantry: ofPantry, own: (await bob.c.req("GET", `/pantries/${far}`)).json.lots, list: ((await bob.c.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList).items, room: ofRoom };
    };
    const before = await bobSees();
    const res = await merged(alice, source, target);
    expect(res.outcome.usage).toEqual({ recipes: 1, lots: 1, staples: 0, lists: 1, houseLists: 1, rooms: 1, inHousePantry: true });
    // Nothing of anybody else: not a name, not whose the pantry or the list is.
    expect(JSON.stringify(res)).not.toMatch(new RegExp(`Bob|Casa Prova|Di casa|${bob.id}|${house.id}|${pantry.id}`));
    expect(await bobSees()).toEqual(before);
    expect((await merges(bob))).toEqual([]);
    expect((await own(bob)).foods).toEqual([]);
    await undone(alice, res.mergeId);
    expect(await bobSees()).toEqual(before);
  });
});

describe("who deletes the account", () => {
  it("leaves no name in the register, only the two ids", async () => {
    const alice = await person();
    const [a, b, c] = [await propose(alice, "nomeprivatissimo uno"), await propose(alice, "nomeprivatissimo due"), await propose(alice, "nomeprivatissimo tre")];
    const first = await merged(alice, b, a);
    await undone(alice, (await merged(alice, c, a)).mergeId);
    expect((await alice.c.req("DELETE", "/me/data", { confirm: true })).status).toBeLessThan(300);
    const rows = await ctx.db.execute<{ id: string; diff: Record<string, unknown>; actor: string | null }>(sql`select id, diff, actor_principal_id as actor from audit_events where resource_type = 'ingredients' and resource_id in (${a}, ${b}, ${c}) and action like 'catalog.ingredient.%merge'`);
    expect(rows).toHaveLength(3);
    expect(JSON.stringify([...rows])).not.toContain("nomeprivatissimo");
    expect(JSON.stringify([...rows])).not.toContain(alice.id);
    expect(rows.find((r) => r.id === first.mergeId)).toMatchObject({ actor: null, diff: { scope: "own", into: a } });
  });
});
