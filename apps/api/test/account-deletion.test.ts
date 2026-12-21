import type { CalendarSummary, HouseDetail, HouseInviteCreated, Meal, PantrySummary, RecipeDetail, RecipeInput, ShoppingList } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { addDays, parseIngredientsText, parseStepsText, zonedDate } from "@boh/domain";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { type Client, createTestContext } from "./harness.ts";

/**
 * An account goes while something of it stays to its house. One deletion touches the same row more
 * than once, and Postgres then checks all its foreign keys again, also towards rows already gone
 * (23503): `erasePrincipals` makes the checks wait. The order of the deletion follows the order the
 * keys were created in, which a restore changes, so everything here runs in both.
 */

type Ctx = Awaited<ReturnType<typeof createTestContext>>;

/** The foreign keys created again table by table, as `pg_restore` does. */
async function likeARestore(ctx: Ctx) {
  const keys = await ctx.db.execute<{ table: string; name: string; def: string }>(sql`
    select t.relname as table, c.conname as name, pg_get_constraintdef(c.oid) as def
    from pg_constraint c join pg_class t on t.oid = c.conrelid
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace order by t.relname, c.conname`);
  expect(keys.length).toBeGreaterThan(50);
  await ctx.db.transaction(async (tx) => {
    for (const k of keys) await tx.execute(sql`alter table ${sql.identifier(k.table)} drop constraint ${sql.identifier(k.name)}`);
    for (const k of keys) await tx.execute(sql`alter table ${sql.identifier(k.table)} add constraint ${sql.identifier(k.name)} ${sql.raw(k.def)}`);
  });
}

const input: RecipeInput = {
  title: "Farro in bianco",
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
  difficulty: "easy",
  categories: [],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText("200 g di farro"),
  steps: parseStepsText("Cuocete e servite."),
};

const long = "2020-01-01T00:00:00.000Z";

const ok = <T,>(res: { status: number; json: unknown }): T => {
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
  return res.json as T;
};
const idOf = async (c: Client) => ok<{ principalId: string }>(await c.req("GET", "/me")).principalId;

it("every foreign key can wait for the end of a transaction (packages/db/src/migrate.ts)", async () => {
  const ctx = await createTestContext();
  const rigid = await ctx.db.execute(sql`select conname from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace and not condeferrable`);
  expect([...rigid]).toEqual([]);
  await ctx.dispose();
});

describe.each([
  ["as migrated", async () => {}],
  ["after a restore", likeARestore],
] as const)("the account goes, what is the house's stays: %s", (_name, prepare) => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext();
    await prepare(ctx);
  });
  afterAll(async () => {
    await ctx.dispose();
  });

  const idle = async (...people: Client[]) => {
    for (const c of people) await ctx.db.execute(sql`update principals set expires_at = ${long}::timestamptz, last_active_at = ${long}::timestamptz where id = ${await idOf(c)}`);
  };
  const errors: unknown[] = [];
  const nightly = () => runRetention(ctx.db, ctx.config, new Date(), { log: { error: (_m, f) => errors.push(f) } });
  const eraseMe = async (c: Client) => {
    const res = await c.req("DELETE", "/me/data", { confirm: true });
    expect(res.status, JSON.stringify(res.json)).toBe(204);
  };
  /** The two ways an account goes. */
  const BOTH: Array<[string, (...people: Client[]) => Promise<void>]> = [
    [
      "DELETE /me/data",
      async (...people) => {
        for (const c of people) await eraseMe(c);
      },
    ],
    [
      "the nightly cleanup",
      async (...people) => {
        await idle(...people);
        errors.length = 0;
        expect((await nightly()).accounts).toBe(people.length);
        expect(errors).toEqual([]);
      },
    ],
  ];

  async function home() {
    const [bianca, giulia, marco] = [await ctx.account(), await ctx.account(), await ctx.account()];
    const house = ok<HouseDetail>(await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" }));
    const { token } = ok<HouseInviteCreated>(await bianca.req("POST", `/houses/${house.id}/invites`, { maxUses: 5 }));
    ok(await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" }));
    ok(await marco.req("POST", "/houses/join", { token, displayName: "Marco" }));
    const calendar = ok<{ items: CalendarSummary[] }>(await bianca.req("GET", "/calendars")).items.find((x) => x.owner.kind === "house")!;
    return { bianca, giulia, marco, house, calendar };
  }

  /** A list with one row bought and put in the pantry of who made it. */
  async function boughtList(c: Client) {
    const pantry = ok<PantrySummary>(await c.req("POST", "/pantries", { name: "La mia" }));
    const farro = ok<RecipeDetail>(await c.req("POST", "/recipes", input));
    const list = ok<ShoppingList>(await c.req("POST", "/shopping-lists", { name: "Spesa", recipes: [{ recipeVersionId: farro.shownVersion.id }], pantryId: pantry.id }));
    const item = list.items.find((i) => i.name.toLowerCase().includes("farro"))!;
    ok(await c.req("PUT", `/shopping-lists/${list.id}/items/${item.id}/check`, { checked: true }));
    ok(await c.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: crypto.randomUUID(), pantryId: pantry.id, lines: [{ itemId: item.id, quantity: { value: "200", unit: "g" } }] }));
    return { pantry, list, item };
  }

  it.each(BOTH)("%s: a list with a purchase in one's own pantry goes with them", async (_how, go) => {
    const c = await ctx.account();
    const { pantry, list } = await boughtList(c);
    await go(c);
    expect(await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, list.id))).toHaveLength(0);
    expect(await ctx.db.select().from(s.pantries).where(eq(s.pantries.id, pantry.id))).toHaveLength(0);
  });

  it.each(BOTH)("%s: the same list given to the house stays, bought, without a name", async (_how, go) => {
    const h = await home();
    const { pantry, list, item } = await boughtList(h.giulia);
    ok(await h.giulia.req("POST", `/shopping-lists/${list.id}/move-to-house`, { houseId: h.house.id }));
    await go(h.giulia);
    const after = ok<ShoppingList>(await h.bianca.req("GET", `/shopping-lists/${list.id}`));
    expect(after.items.find((i) => i.id === item.id)).toMatchObject({ checked: true, checkedBy: { name: null, inHouse: false } });
    const [row] = await ctx.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.id, item.id));
    expect(row).toMatchObject({ addedToPantryEventId: null, addedToPantryByPrincipalId: null, checkedByPrincipalId: null });
    const [kept] = await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, list.id));
    expect(kept).toMatchObject({ houseId: h.house.id, pantryId: null, createdByPrincipalId: null });
    expect(await ctx.db.select().from(s.pantries).where(eq(s.pantries.id, pantry.id))).toHaveLength(0);
  });

  it.each(BOTH)("%s: a meal of the house with a recipe of one and written by the other, and both go", async (_how, go) => {
    const h = await home();
    const ids: string[] = [];
    for (const [cook, writer] of [[h.giulia, h.marco], [h.marco, h.giulia], [h.giulia, h.giulia]] as const) {
      const r = ok<RecipeDetail>(await cook.req("POST", "/recipes", { ...input, title: `Farro ${ids.length}` }));
      ok(await cook.req("PUT", `/houses/${h.house.id}/recipe-shares/${r.id}`));
      const meal = ok<Meal>(await writer.req("POST", `/calendars/${h.calendar.id}/meals`, { kind: "recipe", date: addDays(zonedDate(new Date()), 1), slot: "dinner", recipeId: r.id, servings: 2 }));
      ok(await writer.req("PATCH", `/meals/${meal.id}`, { expectedVersion: meal.version, note: "con il basilico" }));
      ids.push(meal.id);
    }
    await go(h.giulia, h.marco);
    const meals = await ctx.db.select().from(s.meals).where(inArray(s.meals.id, ids));
    expect(meals).toHaveLength(3);
    for (const m of meals) expect(m).toMatchObject({ recipeId: null, createdByPrincipalId: null, updatedByPrincipalId: null, note: "con il basilico" });
  });

  it.each(BOTH)("%s: a food they proposed, in their recipe and in the pantry of the house", async (_how, go) => {
    const h = await home();
    const mine = ok<{ id: string }>(await h.giulia.req("POST", "/ingredients/proposals", { name: "Farina di carrube", pluralName: null, baseDimension: "mass", department: null }));
    const recipe = await h.giulia.req("POST", "/recipes", { ...input, title: "Torta", ingredients: input.ingredients.map((x) => ({ ...x, ingredientId: mine.id })) });
    ok(recipe);
    const pantry = ok<PantrySummary>(await h.bianca.req("POST", `/houses/${h.house.id}/pantries`, { name: "Dispensa" }));
    ok(await h.giulia.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: mine.id, quantityState: "known", quantity: { value: "300", unit: "g" } }));
    await go(h.giulia);
    expect(await ctx.db.select().from(s.ingredients).where(eq(s.ingredients.id, mine.id))).toHaveLength(0);
    expect(await ctx.db.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, pantry.id))).toHaveLength(0);
    ok(await h.bianca.req("GET", `/pantries/${pantry.id}`));
  });

  it("one account that can't go is written in the log, stays, and doesn't keep the others", async () => {
    const [stuck, other] = [await ctx.account(), await ctx.account()];
    const id = await idOf(stuck);
    await ctx.db.execute(sql`create table if not exists test_anchor (principal_id uuid not null references principals(id))`);
    await ctx.db.execute(sql`insert into test_anchor values (${id}::uuid)`);
    const otherId = await idOf(other);
    await idle(stuck, other);
    errors.length = 0;
    expect((await nightly()).accounts).toBe(1);
    expect(errors).toEqual([expect.objectContaining({ dbCode: "23503" })]);
    expect((await ctx.db.select({ id: s.principals.id }).from(s.principals).where(inArray(s.principals.id, [id, otherId]))).map((p) => p.id)).toEqual([id]);
    // From the account page: refused, and still signed in.
    await ctx.db.execute(sql`update principals set expires_at = now() + interval '1 day', last_active_at = now() where id = ${id}`);
    expect((await stuck.req("DELETE", "/me/data", { confirm: true })).status).toBe(500);
    expect((await stuck.req("GET", "/me")).json).toMatchObject({ principalId: id });
    await ctx.db.execute(sql`drop table test_anchor`);
    await eraseMe(stuck);
  });
  it("crossing someone's writing (a deadlock) tries again instead of failing", async () => {
    const c = await ctx.account();
    const id = await idOf(c);
    const pantry = ok<PantrySummary>(await c.req("POST", "/pantries", { name: "Dispensa" }));
    let erasing: Promise<void> | undefined;
    // Another tab of theirs holds the pantry; the deletion waits for it; then the tab needs the account.
    await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from pantries where id = ${pantry.id} for update`);
      erasing = eraseMe(c);
      for (let i = 0; ; i++) {
        const [w] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (w!.n > 0) break;
        if (i > 200) throw new Error("the deletion never waited");
        await new Promise((r) => setTimeout(r, 10));
      }
      await tx.execute(sql`select 1 from principals where id = ${id} for key share`);
    });
    await erasing;
    expect(await ctx.db.select().from(s.principals).where(eq(s.principals.id, id))).toHaveLength(0);
  });
});
