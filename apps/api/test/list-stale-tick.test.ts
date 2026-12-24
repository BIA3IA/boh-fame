import type { ItemSeen, Quantity, RoomCreated, RoomView, ShoppingItem, ShoppingList } from "@boh/contracts";
import { seenOf } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { calendarOf, get, input, put, recipe, refresh, row, shop } from "./week.ts";

/**
 * A tick holds for the amount the person saw (issue #130; docs/algoritmi/condivisione.md A.6): put
 * from a page that is behind, it never says bought what nobody bought.
 */

const NOW = new Date("2026-12-20T10:00:00.000Z");
const MON = "2026-12-21";
const TUE = "2026-12-22";
const SAT = "2026-12-26";
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

const g = (value: string): Quantity => ({ value, unit: "g" });
const check = (c: Client, list: ShoppingList, id: string, body: unknown) => c.req("PUT", `/shopping-lists/${list.id}/items/${id}/check`, body);
const now = async (c: Client, list: ShoppingList, id: string) => (await get(c, list.id)).items.find((i) => i.id === id)!;

/** 200 g of spaghetti on Monday, and eggs. `more`: a second meal, not yet in the list. */
async function week() {
  const c = await ctx.account();
  const cal = await calendarOf(c, "me");
  const pasta = await recipe(c, input("Pasta in bianco", 2, "200 g di spaghetti\n3 uova"));
  const big = await recipe(c, input("Spaghettata", 6, "600 g di spaghetti"));
  await put(c, cal.id, MON, "dinner", pasta, 2);
  const list = await shop(c, cal.id, { from: MON, to: SAT, pantryId: null });
  const spaghetti = row(list, "spaghetti");
  expect(seenOf(spaghetti)).toEqual({ required: g("200"), missing: g("200"), hasUnknownPart: false, quantityText: null, packages: null });
  return { c, cal, list, spaghetti, seen: seenOf(spaghetti), eggs: row(list, "uov"), more: () => put(c, cal.id, TUE, "dinner", big, 6) };
}

describe("a tick from a page that is behind", () => {
  it("the row grew: 409 with the amount of now, no tick, the other ticks stay; ticked again on what it says now, it counts", async () => {
    const w = await week();
    await check(w.c, w.list, w.eggs.id, { checked: true, seen: seenOf(w.eggs) });
    await w.more();
    await refresh(w.c, w.list.id);

    const stale = await check(w.c, w.list, w.spaghetti.id, { checked: true, seen: w.seen });
    expect(stale.status).toBe(409);
    // Not retryable: sent again by itself it would only fail again.
    expect(stale.json.error).toMatchObject({ code: "VERSION_CONFLICT", retryable: false, details: { now: { required: g("800"), missing: g("800"), hasUnknownPart: false, quantityText: null, packages: null } } });
    expect(await now(w.c, w.list, w.spaghetti.id)).toMatchObject({ checked: false, checkVersion: 0, content: { missing: g("800") } });
    expect(await now(w.c, w.list, w.eggs.id)).toMatchObject({ checked: true });

    const again = await check(w.c, w.list, w.spaghetti.id, { checked: true, seen: (stale.json.error.details as { now: ItemSeen }).now });
    expect([again.status, again.json.checked]).toEqual([200, true]);
  });

  it("without the amount (a page opened before the update of the site) it works as before", async () => {
    const w = await week();
    await w.more();
    await refresh(w.c, w.list.id);
    expect((await check(w.c, w.list, w.spaghetti.id, { checked: true })).json).toMatchObject({ checked: true, content: { missing: g("800") } });
  });

  it("what is not the amount is no conflict: a note, a price, a tick already there, one taken away", async () => {
    const w = await week();
    const path = `/shopping-lists/${w.list.id}/items/${w.spaghetti.id}`;
    expect((await w.c.req("PATCH", path, { expectedVersion: w.spaghetti.version, note: "quelli grossi", paidCents: 120 })).status).toBe(200);
    const ticked = await check(w.c, w.list, w.spaghetti.id, { checked: true, seen: w.seen });
    expect([ticked.status, ticked.json.checkVersion]).toEqual([200, 1]);
    // Bought for 200 g, then 600 g more: the same tick, sent again because its answer was lost, changes nothing.
    await w.more();
    await refresh(w.c, w.list.id);
    const replay = await check(w.c, w.list, w.spaghetti.id, { checked: true, seen: w.seen });
    expect([replay.status, replay.json]).toMatchObject([200, { checked: true, checkVersion: 1, topUp: g("600") }]);
    expect((await check(w.c, w.list, w.spaghetti.id, { checked: false, seen: w.seen })).status).toBe(200);
  });

  it("from the offline queue the amount is said first, then whose tick it is", async () => {
    const w = await week();
    await check(w.c, w.list, w.spaghetti.id, { checked: true });
    await check(w.c, w.list, w.spaghetti.id, { checked: false });
    await w.more();
    await refresh(w.c, w.list.id);
    const both = await check(w.c, w.list, w.spaghetti.id, { checked: true, expectedCheckVersion: 0, seen: w.seen });
    expect([both.status, both.json.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    const tick = await check(w.c, w.list, w.spaghetti.id, { checked: true, expectedCheckVersion: 0, seen: seenOf(await now(w.c, w.list, w.spaghetti.id)) });
    expect([tick.status, tick.json.error.code]).toEqual([409, "CHECK_CONFLICT"]);
  });

  it("a row by hand: its words are the amount", async () => {
    const { c, list } = await week();
    const path = `/shopping-lists/${list.id}/items`;
    expect((await c.req("POST", path, { name: "birre", quantityText: "2 bottiglie" })).status).toBe(201);
    const beers = row(await get(c, list.id), "birre");
    expect((await c.req("PATCH", `${path}/${beers.id}`, { expectedVersion: beers.version, quantityText: "6 bottiglie" })).status).toBe(200);
    const stale = await check(c, list, beers.id, { checked: true, seen: seenOf(beers) });
    expect([stale.status, stale.json.error.details]).toMatchObject([409, { now: { quantityText: "6 bottiglie" } }]);
  });

  it("while the list is being updated the tick waits, and then sees the new amount", async () => {
    const w = await week();
    let ticking!: ReturnType<typeof check>;
    await ctx.db.transaction(async (tx) => {
      // What «Aggiorna la lista» writes, still open when the tick arrives.
      await tx.execute(sql`update shopping_items set content = jsonb_set(jsonb_set(content, '{missing,value}', '"800"'), '{required,value}', '"800"'), version = version + 1 where id = ${w.spaghetti.id}`);
      ticking = check(w.c, w.list, w.spaghetti.id, { checked: true, seen: w.seen });
      await expect.poll(async () => (await tx.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`))[0]!.n, { timeout: 10_000 }).toBe(1);
    });
    expect((await ticking).status).toBe(409);
    expect(await now(w.c, w.list, w.spaghetti.id)).toMatchObject({ checked: false, content: { missing: g("800") } });
  });
});

it("the list of a room, the same", async () => {
  const [host, guest] = [await ctx.account(), await ctx.account()];
  const made = (await host.req("POST", "/rooms", { displayName: "Anna", mode: "wheel", settings: { people: 2 } })).json as RoomCreated;
  const path = `/rooms/${made.room.id}`;
  expect((await guest.req("POST", "/rooms/join", { token: made.inviteToken, displayName: "Bruno" })).status).toBe(200);
  const cook = async (draw: number, ingredients: string) => {
    for (const c of [host, guest]) {
      const r = await recipe(c, input(`Piatto ${draw}`, 2, ingredients));
      expect((await c.req("PUT", `${path}/wheel/pick`, { kind: "recipe", recipeId: r.id })).status).toBe(200);
    }
    const spun = (await host.req("POST", `${path}/wheel/draws`, { expectedDraws: draw })).json as RoomView;
    expect((await host.req("POST", `${path}/list/recipes`, { drawId: spun.wheel.draws.find((d) => d.seq === draw + 1)!.id })).status).toBe(201);
    return ((await guest.req("GET", `${path}/list`)).json as ShoppingList).items[0]!;
  };
  const before = await cook(0, "200 g di spaghetti");
  const after = await cook(1, "600 g di spaghetti");
  expect(after).toMatchObject({ id: before.id, content: { missing: g("800") } });
  const put = (item: ShoppingItem) => guest.req("PUT", `${path}/list/items/${item.id}/check`, { checked: true, seen: seenOf(item) });
  const stale = await put(before);
  expect([stale.status, stale.json.error.details]).toMatchObject([409, { now: { missing: g("800") } }]);
  expect((await put(after)).status).toBe(200);
});
