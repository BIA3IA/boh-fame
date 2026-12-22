import type { PantryDetail, PantrySummary, Quantity, Recalculation, RoomCreated, RoomView, ShoppingList } from "@boh/contracts";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { apply, calendarOf, get, houseOf, input, put, recipe, refresh, row, shop } from "./week.ts";

/**
 * The shopping lists when two foods are merged and when the merge is undone (docs/algoritmi/alimenti.md
 * §3.6; docs/decisions.md, «Catalogo, passo 9b»): nothing bought disappears, nothing is to buy
 * twice, «Basta così» stays said. It is Sunday 20 December 2026 unless a test moves the clock.
 */

const SUNDAY = new Date("2026-12-20T10:00:00.000Z");
let clock = SUNDAY;
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let op: Client;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => clock });
  op = await ctx.operator();
});
beforeEach(() => {
  clock = SUNDAY;
});
afterAll(async () => ctx?.dispose());

const [MON, TUE, WED, THU, SAT] = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-26"] as const;
const g = (value: number | string): Quantity => ({ value: String(value), unit: "g" });

let n = 0;
async function food(name: string, parent: string | null = null): Promise<string> {
  const [made] = await ctx.db.execute<{ id: string }>(sql`
    insert into ingredients (key, canonical_name, base_dimension, status, allergens, parent_id, accepted_by_parent)
    values (${`priv-${crypto.randomUUID()}`}, ${name}, 'mass', 'approved', '{}', ${parent}, ${parent !== null}) returning id`);
  return made!.id;
}
/** Two foods with a child each, accepted: the ids of the needs change for both, whichever goes. */
async function pair() {
  const tail = `${["zorba", "quillo", "fresna", "tubaldo", "wexio", "gamulto"][n % 6]}${String.fromCharCode(97 + n++)}`;
  const [sName, tName] = [`lampino${tail}`, `ortugo${tail}`];
  const [s, t] = [await food(sName), await food(tName)];
  await food(`figlio di ${sName}`, s);
  await food(`figlio di ${tName}`, t);
  return { sName, tName, s, t };
}
async function merge(sourceId: string, targetId: string) {
  const seen = await op.req("GET", `/operator/catalog/merges/preview?sourceId=${sourceId}&targetId=${targetId}`);
  const res = await op.req("POST", "/operator/catalog/merges", { sourceId, targetId, fingerprint: seen.json.fingerprint });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const { mergeId } = res.json as { mergeId: string };
  return async () => {
    const { fingerprint } = (await op.req("GET", `/operator/catalog/merges/${mergeId}/undo`)).json as { fingerprint: string };
    const undone = await op.req("POST", `/operator/catalog/merges/${mergeId}/undo`, { fingerprint });
    expect(undone.status, JSON.stringify(undone.json)).toBe(200);
  };
}

/**
 * A write that computes, then waits for the list before writing, while `meanwhile` happens in between.
 * The list is locked by somebody else until then.
 */
async function between<T>(listId: string, write: () => Promise<T>, meanwhile: () => Promise<unknown>): Promise<T> {
  let writing: Promise<T> | undefined;
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select id from shopping_lists where id = ${listId} for update`);
    writing = write();
    await expect.poll(async () => (await tx.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`))[0]!.n, { timeout: 10_000 }).toBe(1);
    await meanwhile();
  });
  return writing!;
}

const pantryOf = async (c: Client, name = "Casa") => (await c.req("POST", "/pantries", { name })).json as PantrySummary;
const tick = async (c: Client, list: ShoppingList, name: string) => expect((await c.req("PUT", `/shopping-lists/${list.id}/items/${row(list, name).id}/check`, { checked: true })).status).toBe(200);
async function store(c: Client, list: ShoppingList, name: string, pantryId: string, quantity: Quantity | null) {
  const res = await c.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: crypto.randomUUID(), pantryId, lines: [{ itemId: row(list, name).id, quantity }] });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
}
const same = (l: ShoppingList) => ({ recipes: l.selections.map((x) => ({ ...x.input, mealId: x.meal?.id ?? null })), pantryId: l.context.pantryId, salesContextId: null });
async function again(c: Client, id: string) {
  const list = await get(c, id);
  const res = await c.req("POST", `/shopping-lists/${id}/recalculate`, same(list));
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const preview = res.json as Recalculation;
  return { preview, list: await apply(c, list, preview) };
}
/** Each row: which it is, whether it is bought, and what is still to buy. */
const rows = (l: ShoppingList) => l.items.map((i) => ({ id: i.id, checked: i.checked, state: i.state, topUp: i.topUp?.value ?? null, toCheck: i.toCheck })).sort((a, b) => a.id.localeCompare(b.id));
const bought = (id: string, topUp: string | null = null) => ({ id, checked: true, state: "needed", topUp, toCheck: false });
const both = (...xs: Array<ReturnType<typeof bought>>) => xs.sort((a, b) => a.id.localeCompare(b.id));

/** A week with 200 g of the food that will go, on Monday; with `target`, also 300 g of the one that stays, on Wednesday. */
async function week(options: { pantry?: boolean; target?: boolean } = {}) {
  const f = await pair();
  const c = await ctx.account();
  const cal = await calendarOf(c, "me");
  const pantry = await pantryOf(c);
  const ofS = await recipe(c, input("Con il primo", 2, `200 g di ${f.sName}`));
  const ofT = await recipe(c, input("Con il secondo", 2, `300 g di ${f.tName}`));
  await put(c, cal.id, MON, "dinner", ofS, 2);
  if (options.target) await put(c, cal.id, WED, "dinner", ofT, 2);
  const list = await shop(c, cal.id, { from: MON, to: SAT, pantryId: options.pantry === false ? null : pantry.id });
  expect(list.items.map((i) => i.content?.ingredientId).sort()).toEqual(options.target ? [f.s, f.t].sort() : [f.s]);
  return { ...f, c, cal, pantry, ofS, ofT, list };
}

describe("a row already bought", () => {
  it.each([
    ["on the table", null, "300"],
    ["in the pantry of the list", "here", "300"],
    ["in another pantry", "there", "300"],
  ] as const)("%s: it is still bought after the merge, only what is new is to buy, and the undo parts them", async (_where, where, more) => {
    const w = await week();
    await tick(w.c, w.list, w.sName);
    if (where) await store(w.c, w.list, w.sName, where === "here" ? w.pantry.id : (await pantryOf(w.c, "Mare")).id, g(200));
    const { id } = row(w.list, w.sName);
    const undo = await merge(w.s, w.t);

    const { preview, list } = await again(w.c, w.list.id);
    expect(preview.changes.filter((x) => x.kind !== "unchanged_checked")).toEqual([]);
    expect(rows(list)).toEqual([bought(id)]);

    // A new meal with the food that stayed: the same row, for what it adds.
    await put(w.c, w.cal.id, WED, "dinner", w.ofT, 2);
    const grown = await refresh(w.c, list.id);
    expect(grown.preview.changes).toMatchObject([{ kind: "top_up", itemId: id, after: g(more) }]);
    expect(rows(grown.list)).toEqual([bought(id, more)]);

    await undo();
    const parted = (await again(w.c, list.id)).list;
    expect(parted.items).toHaveLength(2);
    expect(rows(parted)).toContainEqual(bought(id));
    expect(parted.items.find((i) => i.id !== id)).toMatchObject({ checked: false, content: { ingredientId: w.t, missing: g(300) } });
    // And once more, nothing moves.
    expect((await again(w.c, list.id)).preview.changes.filter((x) => x.kind !== "unchanged_checked")).toEqual([]);
  });

  it("not bought yet: it changes food, and changes back", async () => {
    const w = await week();
    const undo = await merge(w.s, w.t);
    const { list } = await again(w.c, w.list.id);
    expect(list.items).toMatchObject([{ id: row(w.list, w.sName).id, name: w.tName, checked: false, content: { ingredientId: w.t, required: g(200) } }]);
    await undo();
    const back = (await again(w.c, list.id)).list;
    expect(back.items).toMatchObject([{ name: w.sName, checked: false, content: { ingredientId: w.s, required: g(200) } }]);
  });

  it("meals gone by: they ate it, whatever it is called now", async () => {
    const w = await week({ pantry: false });
    await put(w.c, w.cal.id, WED, "dinner", w.ofS, 2);
    const { list } = await refresh(w.c, w.list.id);
    await tick(w.c, list, w.sName);
    const { id } = row(list, w.sName);
    clock = new Date("2026-12-22T10:00:00.000Z");
    const undo = await merge(w.s, w.t);
    // Bought 400 g: 200 eaten on Monday, 200 for Wednesday.
    expect(rows((await again(w.c, list.id)).list)).toEqual([bought(id)]);
    await put(w.c, w.cal.id, THU, "dinner", w.ofT, 2);
    expect(rows((await refresh(w.c, list.id)).list)).toEqual([bought(id, "300")]);
    await undo();
    const parted = (await again(w.c, list.id)).list;
    expect(rows(parted)).toContainEqual(bought(id));
    expect(parted.items.filter((i) => i.id !== id)).toMatchObject([{ checked: false, content: { ingredientId: w.t, missing: g(300) } }]);
  });
});

describe("a list with both foods", () => {
  it.each([["on the table", false], ["in the pantry", true]])("both bought, %s: both stay, one row says what is missing, and the undo finds each", async (_where, stored) => {
    const w = await week({ target: true });
    for (const [name, grams] of [[w.sName, 200], [w.tName, 300]] as const) {
      await tick(w.c, w.list, name);
      if (stored) await store(w.c, w.list, name, w.pantry.id, g(grams));
    }
    const [idS, idT] = [row(w.list, w.sName).id, row(w.list, w.tName).id];
    const undo = await merge(w.s, w.t);
    const { preview, list } = await again(w.c, w.list.id);
    expect(preview.changes.every((x) => x.kind === "unchanged_checked")).toBe(true);
    expect(rows(list)).toEqual(both(bought(idS), bought(idT)));

    await put(w.c, w.cal.id, THU, "dinner", w.ofS, 4);
    const grown = await refresh(w.c, list.id);
    expect(rows(grown.list)).toEqual(both(bought(idS, "400"), bought(idT)));

    await undo();
    expect(rows((await again(w.c, list.id)).list)).toEqual(both(bought(idS, "400"), bought(idT)));
  });

  it.each([["the one that goes", true], ["the one that stays", false]])("only %s bought: the other goes, for what it asked", async (_which, source) => {
    const w = await week({ target: true });
    const [kept, left] = source ? [w.sName, "300"] : [w.tName, "200"];
    await tick(w.c, w.list, kept);
    const { id } = row(w.list, kept);
    const undo = await merge(w.s, w.t);
    const { list } = await again(w.c, w.list.id);
    expect(rows(list)).toEqual([bought(id, left)]);
    await undo();
    const parted = (await again(w.c, list.id)).list;
    expect(parted.items).toHaveLength(2);
    expect(rows(parted)).toContainEqual(bought(id));
    expect(parted.items.find((i) => i.id !== id)).toMatchObject({ checked: false, content: { ingredientId: source ? w.t : w.s, missing: g(left) } });
  });

  it("neither bought: one row for all of it, then two again", async () => {
    const w = await week({ target: true });
    const undo = await merge(w.s, w.t);
    const { list } = await again(w.c, w.list.id);
    expect(list.items).toMatchObject([{ id: row(w.list, w.tName).id, content: { ingredientId: w.t, required: g(500) } }]);
    await undo();
    const parted = (await again(w.c, list.id)).list;
    expect(parted.items.map((i) => [i.content!.ingredientId, i.content!.required!.value]).sort()).toEqual([[w.s, "200"], [w.t, "300"]].sort());
  });
});

describe("«Basta così», already said", () => {
  /** 400 g needed, some of it at the seaside, nobody knows how much, 300 g in the pantry of the list. */
  async function answered() {
    const w = await week();
    await tick(w.c, w.list, w.sName);
    await store(w.c, w.list, w.sName, (await pantryOf(w.c, "Mare")).id, null);
    expect((await w.c.req("POST", `/pantries/${w.pantry.id}/lots`, { ingredientId: w.s, quantityState: "known", quantity: g(300) })).status).toBe(201);
    await put(w.c, w.cal.id, WED, "dinner", w.ofS, 2);
    const asked = row((await refresh(w.c, w.list.id)).list, w.sName);
    expect(asked).toMatchObject({ checked: true, toCheck: true });
    const enough = async () => {
      const now = (await get(w.c, w.list.id)).items.find((i) => i.id === asked.id)!;
      expect((await w.c.req("PATCH", `/shopping-lists/${w.list.id}/items/${now.id}`, { expectedVersion: now.version, enough: true })).status).toBe(200);
    };
    await enough();
    const throwAway = async () => {
      const { lots } = (await w.c.req("GET", `/pantries/${w.pantry.id}`)).json as PantryDetail;
      expect((await w.c.req("DELETE", `/pantries/${w.pantry.id}/lots/${lots[0]!.id}`)).status).toBe(204);
    };
    const toCheck = async () => {
      const { list } = await again(w.c, w.list.id);
      expect(list.items.map((i) => [i.id, i.checked])).toEqual([[asked.id, true]]);
      return list.items[0]!.toCheck;
    };
    return { ...w, enough, throwAway, toCheck };
  }

  it("stays said after the merge and after the undo", async () => {
    const w = await answered();
    expect(await w.toCheck()).toBe(false);
    const undo = await merge(w.s, w.t);
    expect(await w.toCheck()).toBe(false);
    expect(await w.toCheck()).toBe(false);
    await undo();
    expect(await w.toCheck()).toBe(false);
    await w.throwAway();
    expect(await w.toCheck()).toBe(true);
  });

  it("comes back when the pantry has less; what is said then is about both, and not about one after the undo", async () => {
    const w = await answered();
    const undo = await merge(w.s, w.t);
    await w.throwAway();
    expect(await w.toCheck()).toBe(true);
    await w.enough();
    expect(await w.toCheck()).toBe(false);
    await undo();
    expect(await w.toCheck()).toBe(true);
    await w.enough();
    expect(await w.toCheck()).toBe(false);
  });
});

describe("a food measured another way", () => {
  /**
   * `s` in millilitres, pieces or nobody knows what, `t` in grams, and what says how much one is of
   * the other: it goes to `t` with the merge. 200 g of `t` for the meal, both ways.
   */
  async function measured(dimension: "volume" | "count" | null, unit: "ml" | "piece", amount: string, factor: string) {
    const f = await pair();
    await ctx.db.execute(sql`update ingredients set base_dimension = ${dimension} where id = ${f.s}`);
    await ctx.db.execute(sql`insert into unit_conversions (ingredient_id, from_unit, to_unit, factor, provenance, status) values (${f.s}, ${unit}, 'g', ${factor}, 'prova', 'approved')`);
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const [ofS, ofT] = [await recipe(c, input("Con il primo", 2, `${amount} ${f.sName}`)), await recipe(c, input("Con il secondo", 2, `300 g di ${f.tName}`))];
    await put(c, cal.id, MON, "dinner", ofS, 2);
    const list = await shop(c, cal.id, { from: MON, to: SAT, pantryId: null });
    expect(list.items).toMatchObject([{ content: { ingredientId: f.s, required: { unit } } }]);
    await tick(c, list, f.sName);
    return { ...f, c, cal, ofT, list, id: list.items[0]!.id };
  }

  it.each([
    ["millilitres", "volume", "ml", "200 ml di", "1"],
    ["pieces", "count", "piece", "2", "100"],
    ["millilitres, with no dimension of its own", null, "ml", "200 ml di", "1"],
  ] as const)("bought in %s, then in grams: nothing to buy again, only what is new, and the undo finds it as it was", async (_what, dimension, unit, amount, factor) => {
    const w = await measured(dimension, unit, amount, factor);
    const stored = async () => (await ctx.db.execute<{ content: unknown }>(sql`select content from shopping_items where id = ${w.id}`))[0]!.content;
    const before = await stored();
    const undo = await merge(w.s, w.t);
    const { preview, list } = await again(w.c, w.list.id);
    expect(preview.changes.filter((x) => x.kind !== "unchanged_checked")).toEqual([]);
    expect(rows(list)).toEqual([bought(w.id)]);
    await put(w.c, w.cal.id, WED, "dinner", w.ofT, 2);
    expect(rows((await refresh(w.c, list.id)).list)).toEqual([bought(w.id, "300")]);
    expect(await stored()).toEqual(before);

    await undo();
    const parted = (await again(w.c, list.id)).list;
    expect(parted.items).toHaveLength(2);
    expect(rows(parted)).toContainEqual(bought(w.id));
    expect(parted.items.find((i) => i.id !== w.id)).toMatchObject({ checked: false, content: { ingredientId: w.t, missing: g(300) } });
  });
});

describe("a food only its owner sees, in a recipe shared with the house", () => {
  /** Alice proposed `s` and cooks it for the house; Bob makes the list, where it is a line nobody recognised. */
  async function shared() {
    const f = await pair();
    const w = await houseOf(await ctx.account(), await ctx.account());
    const [alice, bob] = [w.bianca, w.giulia];
    const secret = `segretino${f.sName}`;
    const proposed = await alice.req("POST", "/ingredients/proposals", { name: secret, baseDimension: "mass" });
    expect(proposed.status).toBe(201);
    const s = proposed.json.id as string;
    const ofS = await recipe(alice, input("Della nonna", 2, `200 g di ${secret}`));
    // Written by Alice, the line has the name of the food: in the recipe the house reads another one.
    await ctx.db.execute(sql`update recipe_ingredients set raw_text = '200 g di quello buono', name = 'quello buono' where recipe_version_id = ${ofS.shownVersion.id}`);
    expect((await ctx.db.execute<{ id: string }>(sql`select ingredient_id as id from recipe_ingredients where recipe_version_id = ${ofS.shownVersion.id}`)).map((x) => x.id)).toEqual([s]);
    const ofT = await recipe(bob, input("Con il secondo", 2, `300 g di ${f.tName}`));
    for (const [c, r] of [[alice, ofS], [bob, ofT]] as const) expect((await c.req("PUT", `/houses/${w.house.id}/recipe-shares/${r.id}`)).status).toBe(200);
    await put(alice, w.cal.id, MON, "dinner", ofS, 2);
    const list = await shop(bob, w.cal.id, { from: MON, to: SAT, pantryId: null });
    expect(list.items).toMatchObject([{ content: { ingredientId: null, required: g(200) } }]);
    expect(list.items[0]!.content!.requirementIds[0]).toMatch(/^line:/);
    return { ...f, s, secret, bob, cal: w.cal, ofT, list, id: list.items[0]!.id };
  }

  it("bought: it is still bought after the merge, and the undo finds the line; its private name is never said", async () => {
    const w = await shared();
    expect((await w.bob.req("PUT", `/shopping-lists/${w.list.id}/items/${w.id}/check`, { checked: true })).status).toBe(200);
    const undo = await merge(w.s, w.t);
    const { preview, list } = await again(w.bob, w.list.id);
    expect(preview.changes.filter((x) => x.kind !== "unchanged_checked")).toEqual([]);
    expect(rows(list)).toEqual([bought(w.id)]);
    await put(w.bob, w.cal.id, WED, "dinner", w.ofT, 2);
    const grown = await refresh(w.bob, list.id);
    expect(rows(grown.list)).toEqual([bought(w.id, "300")]);

    await undo();
    const parted = await again(w.bob, list.id);
    expect(parted.list.items).toHaveLength(2);
    expect(rows(parted.list)).toContainEqual(bought(w.id));
    expect(parted.list.items.find((i) => i.id !== w.id)).toMatchObject({ checked: false, content: { ingredientId: w.t, missing: g(300) } });
    for (const seen of [preview, list, grown, parted]) expect(JSON.stringify(seen)).not.toContain(w.secret);
  });

  it("not bought: it changes food, and is a line again after the undo", async () => {
    const w = await shared();
    const undo = await merge(w.s, w.t);
    const { list } = await again(w.bob, w.list.id);
    expect(list.items).toMatchObject([{ id: w.id, name: w.tName, checked: false, content: { ingredientId: w.t, required: g(200) } }]);
    await undo();
    const parted = (await again(w.bob, list.id)).list;
    expect(parted.items).toMatchObject([{ checked: false, content: { ingredientId: null, required: g(200) } }]);
    expect(JSON.stringify(parted)).not.toContain(w.secret);
  });
});

describe("the account of who proposed the food is deleted after the merge", () => {
  it("the row of the house keeps its place: the food is asked for once", async () => {
    const f = await pair();
    const w = await houseOf(await ctx.account(), await ctx.account());
    const [alice, bob] = [w.bianca, w.giulia];
    const name = `segretino${f.sName}`;
    const s = (await alice.req("POST", "/ingredients/proposals", { name, baseDimension: "mass" })).json.id as string;
    const ofS = await recipe(alice, input("Della nonna", 2, `200 g di ${name}`));
    const ofT = await recipe(bob, input("Con il secondo", 2, `300 g di ${f.tName}`));
    for (const [c, r] of [[alice, ofS], [bob, ofT]] as const) expect((await c.req("PUT", `/houses/${w.house.id}/recipe-shares/${r.id}`)).status).toBe(200);
    await put(alice, w.cal.id, MON, "dinner", ofS, 2);
    const list = await shop(alice, w.cal.id, { from: MON, to: SAT, pantryId: null });
    expect(list.items).toMatchObject([{ content: { ingredientId: s } }]);
    await tick(alice, list, name);
    const { id } = list.items[0]!;
    await merge(s, f.t);
    await put(bob, w.cal.id, WED, "dinner", ofT, 2);
    expect(rows((await refresh(bob, list.id)).list)).toEqual([bought(id, "300")]);

    expect((await alice.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect(await ctx.db.execute(sql`select 1 from ingredients where id = ${s}`)).toHaveLength(0);
    await put(bob, w.cal.id, THU, "dinner", ofT, 2);
    const after = (await refresh(bob, list.id)).list;
    // 600 g for the two meals, and the 200 g bought are there: as for a row of any other food.
    expect(rows(after)).toEqual([bought(id, "400")]);
  });
});

describe("a preview made before", () => {
  it("is not applied after a merge of its foods, nor after the undo; one that has none of them is", async () => {
    const w = await week();
    const previewed = async () => {
      const list = await get(w.c, w.list.id);
      const res = await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list));
      return res.json as Recalculation;
    };
    const applied = async (p: Recalculation) => w.c.req("POST", `/shopping-lists/${w.list.id}/apply-recalculation`, { recalculationId: p.recalculationId, expectedVersion: p.baseListVersion });
    const before = await previewed();
    const undo = await merge(w.s, w.t);
    const refused = await applied(before);
    expect([refused.status, refused.json.error]).toMatchObject([409, { code: "VERSION_CONFLICT", retryable: true }]);
    const during = await previewed();
    await undo();
    expect((await applied(during)).status).toBe(409);
    const after = await previewed();
    const others = await pair();
    await merge(others.s, others.t);
    expect((await applied(after)).status).toBe(200);
  });

  it.each([["the pantry covers", true], ["only a row of the list still has", false]])("is not applied after a merge of a food that %s", async (_which, covered) => {
    const w = await week();
    await tick(w.c, w.list, w.sName);
    if (covered) expect((await w.c.req("POST", `/pantries/${w.pantry.id}/lots`, { ingredientId: w.s, quantityState: "known", quantity: g(500) })).status).toBe(201);
    const other = await recipe(w.c, input("Con altro", 2, `100 g di ${(await pair()).sName}`));
    await put(w.c, w.cal.id, WED, "dinner", other, 2);
    const list = (await refresh(w.c, w.list.id)).list;
    const body = same(list);
    const preview = async () => {
      const res = await w.c.req("POST", `/shopping-lists/${w.list.id}/recalculate`, covered ? body : { ...body, recipes: body.recipes.filter((r) => r.recipeVersionId === other.shownVersion.id) });
      expect(res.status, JSON.stringify(res.json)).toBe(201);
      return res.json as Recalculation;
    };
    const applied = async (p: Recalculation) => w.c.req("POST", `/shopping-lists/${w.list.id}/apply-recalculation`, { recalculationId: p.recalculationId, expectedVersion: p.baseListVersion });
    const before = await preview();
    await merge(w.s, w.t);
    const refused = await applied(before);
    expect([refused.status, refused.json.error]).toMatchObject([409, { code: "VERSION_CONFLICT", retryable: true }]);
    expect((await applied(await preview())).status).toBe(200);
  });

  it("«Fai la spesa» on the open list, with no preview, finds the row too", async () => {
    const w = await week();
    await tick(w.c, w.list, w.sName);
    const { id } = row(w.list, w.sName);
    await merge(w.s, w.t);
    await put(w.c, w.cal.id, TUE, "dinner", w.ofT, 2);
    expect(rows(await shop(w.c, w.cal.id, { from: TUE, to: TUE, listId: w.list.id }, 200))).toEqual([bought(id, "300")]);
  });

  it.each(["merge", "undo"] as const)("«Fai la spesa» on the open list, with a %s between the count and the writing: nothing is written, and trying again counts anew", async (what) => {
    const w = await week();
    await tick(w.c, w.list, w.sName);
    const { id } = row(w.list, w.sName);
    const undo = what === "undo" ? await merge(w.s, w.t) : null;
    await put(w.c, w.cal.id, TUE, "dinner", w.ofT, 2);
    // The same request both times, with its key: a refusal is not what it answers for ever.
    const before = await get(w.c, w.list.id);
    const add = () => w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: TUE, to: TUE, listId: w.list.id, expectedVersion: before.version }, { "idempotency-key": "la-stessa" });

    const refused = await between(w.list.id, add, () => (undo ? undo() : merge(w.s, w.t)));
    expect([refused.status, refused.json.error]).toMatchObject([409, { code: "VERSION_CONFLICT", retryable: true, currentVersion: before.version }]);
    expect(await get(w.c, w.list.id)).toMatchObject({ version: before.version, selections: before.selections, items: before.items });

    expect((await add()).status).toBe(200);
    const after = await get(w.c, w.list.id);
    if (!undo) return expect(rows(after)).toEqual([bought(id, "300")]);
    expect(rows(after)).toContainEqual(bought(id));
    expect(after.items.filter((i) => i.id !== id)).toMatchObject([{ checked: false, content: { ingredientId: w.t, missing: g(300) } }]);
  });
});

describe("the list of a room", () => {
  /** A wheel of two, where both pick a recipe with that ingredient: whichever wins, the list gets it. */
  async function room() {
    const [host, guest] = [await ctx.account(), await ctx.account()];
    const made = (await host.req("POST", "/rooms", { displayName: "Anna", mode: "wheel", settings: { people: 2 } })).json as RoomCreated;
    const path = `/rooms/${made.room.id}`;
    expect((await guest.req("POST", "/rooms/join", { token: made.inviteToken, displayName: "Bruno" })).status).toBe(200);
    let draws = 0;
    const draw = async (ingredients: string) => {
      for (const c of [host, guest]) {
        const r = await recipe(c, input(`Piatto ${draws}`, 2, ingredients));
        expect((await c.req("PUT", `${path}/wheel/pick`, { kind: "recipe", recipeId: r.id })).status).toBe(200);
      }
      const spun = await host.req("POST", `${path}/wheel/draws`, { expectedDraws: draws++ });
      expect(spun.status, JSON.stringify(spun.json)).toBe(201);
      const drawId = (spun.json as RoomView).wheel.draws.find((d) => d.seq === draws)!.id;
      return () => host.req("POST", `${path}/list/recipes`, { drawId });
    };
    const cook = async (ingredients: string) => {
      const added = await (await draw(ingredients))();
      expect(added.status, JSON.stringify(added.json)).toBe(201);
      return list();
    };
    const list = async () => (await guest.req("GET", `${path}/list`)).json as ShoppingList;
    const check = async (id: string) => expect((await guest.req("PUT", `${path}/list/items/${id}/check`, { checked: true })).status).toBe(200);
    return { host, guest, path, draw, cook, list, check };
  }

  it("a recipe added after the merge finds the row already bought, and one after the undo too; the copy has the same rows", async () => {
    const f = await pair();
    const r = await room();
    const first = await r.cook(`200 g di ${f.sName}`);
    expect(first.items).toMatchObject([{ content: { ingredientId: f.s, required: g(200) } }]);
    const { id } = first.items[0]!;
    await r.check(id);
    const undo = await merge(f.s, f.t);
    expect(rows(await r.cook(`300 g di ${f.tName}`))).toEqual([bought(id, "300")]);

    await undo();
    const parted = await r.cook(`100 g di ${f.sName}`);
    expect(rows(parted)).toContainEqual(bought(id, "100"));
    expect(parted.items.filter((i) => i.id !== id)).toMatchObject([{ checked: false, content: { ingredientId: f.t, required: g(300) } }]);
    await r.check(parted.items.find((i) => i.id !== id)!.id);

    // Merged again, the two rows bought are one need: the copy keeps them both.
    await merge(f.s, f.t);
    const both = await r.cook(`50 g di ${f.tName}`);
    expect(both.items.map((i) => i.checked)).toEqual([true, true]);
    const copied = await r.guest.req("POST", `${r.path}/list/copy`);
    expect(copied.status, JSON.stringify(copied.json)).toBe(201);
    const state = (l: ShoppingList) => l.items.map((i) => [i.name, i.checked, i.topUp?.value ?? null]).sort();
    expect(state(await get(r.guest, copied.json.listId))).toEqual(state(both));
  });

  it.each(["merge", "undo"] as const)("a %s between the count and the writing: nothing is written, and trying again counts anew", async (what) => {
    const f = await pair();
    const r = await room();
    const first = await r.cook(`200 g di ${f.sName}`);
    const { id } = first.items[0]!;
    await r.check(id);
    const undo = what === "undo" ? await merge(f.s, f.t) : null;
    const add = await r.draw(`300 g di ${f.tName}`);
    const before = await r.list();
    const { version } = (await r.host.req("GET", r.path)).json as RoomView;

    const refused = await between(first.id, add, () => (undo ? undo() : merge(f.s, f.t)));
    // The version of the room: the client would send any other one again by itself, and be refused.
    expect([refused.status, refused.json.error]).toMatchObject([409, { code: "VERSION_CONFLICT", retryable: true, currentVersion: version }]);
    expect(await r.list()).toMatchObject({ version: before.version, items: before.items });

    expect((await add()).status).toBe(201);
    const after = await r.list();
    if (!undo) return expect(rows(after)).toEqual([bought(id, "300")]);
    expect(rows(after)).toContainEqual(bought(id));
    expect(after.items.filter((i) => i.id !== id)).toMatchObject([{ checked: false, content: { ingredientId: f.t, required: g(300) } }]);
  });
});
