import type { HouseDetail, HouseInviteCreated, PantrySummary, RecipeDetail, RecipeList, ShoppingList } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { type Client, createTestContext } from "./harness.ts";

/**
 * Houses with several people at once (docs/algoritmi/condivisione.md §3.4, §10,
 * A.4) and what happens when an account goes (§6.4, §9.3).
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let versionId: string;

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  const c = await ctx.account();
  const list = (await c.req("GET", "/recipes?q=carbonara")).json as RecipeList;
  versionId = ((await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail).shownVersion.id;
});
afterAll(async () => ctx?.dispose());

async function newHouse(name = "Casa Corse") {
  const admin = await ctx.account();
  const house = (await admin.req("POST", "/houses", { name, displayName: "Anna" })).json as HouseDetail;
  return { admin, house };
}

async function invite(c: Client, houseId: string, maxUses = 1) {
  const res = await c.req("POST", `/houses/${houseId}/invites`, { maxUses });
  expect(res.status).toBe(201);
  return res.json as HouseInviteCreated;
}

async function usesLeft(c: Client, houseId: string, inviteId: string) {
  return ((await c.req("GET", `/houses/${houseId}/invites`)).json.items as Array<{ id: string; usesLeft: number }>).find((i) => i.id === inviteId)?.usesLeft ?? 0;
}

describe("houses: concurrent changes (condivisione.md A.4, §12 «Corse»)", () => {
  it("two people on the last use of a link: exactly one gets in", async () => {
    const { admin, house } = await newHouse();
    const link = await invite(admin, house.id, 1);
    const [a, b] = [await ctx.account(), await ctx.account()];
    const results = await Promise.all([a.req("POST", "/houses/join", { token: link.token, displayName: "Bea" }), b.req("POST", "/houses/join", { token: link.token, displayName: "Carlo" })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(results.find((r) => r.status === 404)!.json.error.message).toContain("non vale più");
    expect(((await admin.req("GET", `/houses/${house.id}`)).json as HouseDetail).members).toHaveLength(2);
  });

  it("the seventh person gets «la casa è piena» and the link keeps its use", async () => {
    const { admin, house } = await newHouse();
    const fill = await invite(admin, house.id, 5);
    for (const name of ["Bea", "Carlo", "Dario", "Ela", "Fabio"]) {
      expect((await (await ctx.account()).req("POST", "/houses/join", { token: fill.token, displayName: name })).status).toBe(200);
    }
    const last = await invite(admin, house.id, 1);
    const res = await (await ctx.account()).req("POST", "/houses/join", { token: last.token, displayName: "Gino" });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe("HOUSE_FULL");
    expect(await usesLeft(admin, house.id, last.invite.id)).toBe(1);
  });

  it("one person joining two houses at once never passes five houses", async () => {
    const me = await ctx.account();
    for (let i = 0; i < 4; i++) expect((await me.req("POST", "/houses", { name: `Casa ${i}`, displayName: "Io" })).status).toBe(201);
    const x = await newHouse("Casa X");
    const y = await newHouse("Casa Y");
    const [lx, ly] = [await invite(x.admin, x.house.id), await invite(y.admin, y.house.id)];
    const results = await Promise.all([me.req("POST", "/houses/join", { token: lx.token, displayName: "Io" }), me.req("POST", "/houses/join", { token: ly.token, displayName: "Io" })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.json.error.code).toBe("HOUSE_LIMIT");
    expect(((await me.req("GET", "/houses")).json.items as unknown[]).length).toBe(5);
    expect((await me.req("POST", "/houses", { name: "Sesta", displayName: "Io" })).json.error.code).toBe("HOUSE_LIMIT");
    // The refused join kept its use.
    const refused = results[0]!.status === 409 ? x : y;
    const refusedLink = refused === x ? lx : ly;
    expect(await usesLeft(refused.admin, refused.house.id, refusedLink.invite.id)).toBe(1);
  });

  it("two admins taking the role from each other at once: one admin always remains", async () => {
    const { admin, house } = await newHouse();
    const other = await ctx.account();
    const joined = (await other.req("POST", "/houses/join", { token: (await invite(admin, house.id)).token, displayName: "Bea" })).json as HouseDetail;
    await admin.req("PATCH", `/houses/${house.id}/members/${joined.me.memberId}`, { role: "admin" });
    const results = await Promise.all([
      admin.req("PATCH", `/houses/${house.id}/members/${joined.me.memberId}`, { role: "member" }),
      other.req("PATCH", `/houses/${house.id}/members/${house.me.memberId}`, { role: "member" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    const admins = await ctx.db.select().from(s.houseMembers).where(sql`${s.houseMembers.houseId} = ${house.id} and ${s.houseMembers.role} = 'admin'`);
    expect(admins).toHaveLength(1);

    // Each one stepping down at once: the second hears «Resteresti senza nessuno che gestisce la casa».
    const adminIsAnna = admins[0]!.id === house.me.memberId;
    const [survivor, survivorId, loser, loserId] = adminIsAnna
      ? [admin, house.me.memberId, other, joined.me.memberId]
      : [other, joined.me.memberId, admin, house.me.memberId];
    expect((await survivor.req("PATCH", `/houses/${house.id}/members/${loserId}`, { role: "admin" })).status).toBe(200);
    const both = await Promise.all([
      survivor.req("PATCH", `/houses/${house.id}/members/${survivorId}`, { role: "member" }),
      loser.req("PATCH", `/houses/${house.id}/members/${loserId}`, { role: "member" }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.json.error.message).toContain("Resteresti senza nessuno che gestisce la casa");
    expect(await ctx.db.select().from(s.houseMembers).where(sql`${s.houseMembers.houseId} = ${house.id} and ${s.houseMembers.role} = 'admin'`)).toHaveLength(1);
  });

  it("opposite ticks on the same row: no error, the last one wins", async () => {
    const { admin, house } = await newHouse();
    const other = await ctx.account();
    await other.req("POST", "/houses/join", { token: (await invite(admin, house.id)).token, displayName: "Bea" });
    const list = (await admin.req("POST", `/houses/${house.id}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }] })).json as ShoppingList;
    const row = list.items[0]!;
    const path = `/shopping-lists/${list.id}/items/${row.id}/check`;
    const results = await Promise.all([admin.req("PUT", path, { checked: true }), other.req("PUT", path, { checked: true }), other.req("PUT", path, { checked: false })]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const final = ((await admin.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList).items.find((i) => i.id === row.id)!;
    expect(typeof final.checked).toBe("boolean");
    expect(final.version).toBe(row.version);
  });

  it("an old room link without a limit still lets two different people in", async () => {
    const host = await ctx.account();
    const room = await host.req("POST", "/rooms", { name: "Cena", displayName: "Anna" });
    const token = room.json.inviteToken as string;
    const [a, b] = [await ctx.account(), await ctx.account()];
    await a.guest();
    expect((await a.req("POST", "/rooms/join", { token, displayName: "Bea" })).status).toBe(200);
    expect((await b.req("POST", "/rooms/join", { token, displayName: "Carlo" })).status).toBe(200);
    const [inv] = await ctx.db.select().from(s.roomInvites).where(eq(s.roomInvites.roomId, room.json.room.id));
    expect(inv).toMatchObject({ maxUses: null, uses: 2 });
    expect(inv!.createdByMemberId).not.toBeNull();
  });
});

describe("houses: account deletion and retention (condivisione.md §6.4, §9.3)", () => {
  /** A house where Bea ticked and added rows, created a pantry, a list and a link. */
  async function busyHouse() {
    const { admin, house } = await newHouse("Casa Viva");
    const bea = await ctx.account();
    await admin.req("PATCH", `/houses/${house.id}`, { expectedVersion: house.version, settings: { membersCanInvite: true } });
    const beaJoined = (await bea.req("POST", "/houses/join", { token: (await invite(admin, house.id)).token, displayName: "Bea" })).json as HouseDetail;
    const list = (await admin.req("POST", `/houses/${house.id}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }] })).json as ShoppingList;
    const added = (await bea.req("POST", `/shopping-lists/${list.id}/items`, { name: "Tovaglioli" })).json as ShoppingList;
    const manual = added.items.find((i) => i.origin === "manual")!;
    await bea.req("PUT", `/shopping-lists/${list.id}/items/${list.items[0]!.id}/check`, { checked: true });
    const beaPantry = (await bea.req("POST", `/houses/${house.id}/pantries`, { name: "Cantina" })).json as PantrySummary;
    const beaLink = await invite(bea, house.id, 2);
    return { admin, house, bea, beaMemberId: beaJoined.me.memberId, list, manualId: manual.id, tickedId: list.items[0]!.id, beaPantry, beaLink };
  }

  it("the export holds one's own house rows only", async () => {
    const h = await busyHouse();
    await h.admin.req("POST", `/shopping-lists/${h.list.id}/items`, { name: "Pane di Anna" });
    const exp = (await h.bea.req("GET", "/me/export")).json;
    expect(exp.houses).toHaveLength(1);
    expect(exp.houses[0]).toMatchObject({ houseName: "Casa Viva", displayName: "Bea", role: "member", state: "active" });
    expect(exp.houses[0].rowsAdded.map((r: { name: string }) => r.name)).toEqual(["Tovaglioli"]);
    expect(exp.houses[0].rowsTicked).toHaveLength(1);
    expect(JSON.stringify(exp)).not.toContain("Pane di Anna");
    // Anna writes a note on Bea's row: the row is no longer Bea's text alone, so it leaves the export.
    const row = ((await h.admin.req("GET", `/shopping-lists/${h.list.id}`)).json as ShoppingList).items.find((i) => i.id === h.manualId)!;
    expect((await h.admin.req("PATCH", `/shopping-lists/${h.list.id}/items/${h.manualId}`, { expectedVersion: row.version, note: "quelli di Anna" })).status).toBe(200);
    const after = (await h.bea.req("GET", "/me/export")).json;
    expect(after.houses[0].rowsAdded).toEqual([expect.objectContaining({ name: null, changedLater: true })]);
    expect(JSON.stringify(after)).not.toContain("quelli di Anna");
    // The house's pantries and lists are not one's own: they are not in the personal sections.
    expect(exp.pantries).toHaveLength(0);
    expect(exp.shoppingLists).toHaveLength(0);
  });

  it("DELETE /me/data: the house keeps what they wrote, without their name; their links go", async () => {
    const h = await busyHouse();
    expect((await h.bea.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const list = (await h.admin.req("GET", `/shopping-lists/${h.list.id}`)).json as ShoppingList;
    expect(list.items.find((i) => i.id === h.manualId)!.addedBy).toEqual({ name: null, inHouse: false });
    expect(list.items.find((i) => i.id === h.tickedId)).toMatchObject({ checked: true, checkedBy: { name: null, inHouse: false } });
    expect((await h.admin.req("GET", `/pantries/${h.beaPantry.id}`)).status).toBe(200);
    const [pantry] = await ctx.db.select().from(s.pantries).where(eq(s.pantries.id, h.beaPantry.id));
    expect(pantry!.createdByPrincipalId).toBeNull();
    expect(await ctx.db.select().from(s.houseInvites).where(eq(s.houseInvites.id, h.beaLink.invite.id))).toHaveLength(0);
    const detail = (await h.admin.req("GET", `/houses/${h.house.id}`)).json as HouseDetail;
    expect(detail.members.map((m) => m.displayName)).toEqual(["Anna"]);
  });

  it("runRetention of an idle account: same effects; the earliest member manages; an empty house goes", async () => {
    const h = await busyHouse();
    const third = await ctx.account();
    await third.req("POST", "/houses/join", { token: (await invite(h.admin, h.house.id)).token, displayName: "Carla" });
    const adminId = (await h.admin.req("GET", "/me")).json.principalId as string;
    const long = new Date(Date.now() - 3 * 365 * 24 * 3600 * 1000).toISOString();
    await ctx.db.execute(sql`update principals set expires_at = ${long}::timestamptz, last_active_at = ${long}::timestamptz where id = ${adminId}`);
    const counts = await runRetention(ctx.db, ctx.config, new Date());
    expect(counts.accounts).toBeGreaterThanOrEqual(1);
    const seen = (await h.bea.req("GET", `/houses/${h.house.id}`)).json as HouseDetail;
    expect(seen.me).toMatchObject({ role: "admin", implicitManager: true });
    const carla = seen.members.find((m) => m.displayName === "Carla")!;
    expect((await h.bea.req("DELETE", `/houses/${h.house.id}/members/${carla.id}`)).status).toBe(200);
    expect((await h.bea.req("POST", `/houses/${h.house.id}/invites`, {})).status).toBe(201);
    expect((await h.bea.req("GET", `/shopping-lists/${h.list.id}`)).status).toBe(200);

    // Bea goes too, without leaving: nobody lives in the house any more, and the cleanup deletes it.
    const beaId = (await h.bea.req("GET", "/me")).json.principalId as string;
    await ctx.db.execute(sql`update principals set expires_at = ${long}::timestamptz, last_active_at = ${long}::timestamptz where id = ${beaId}`);
    const after = await runRetention(ctx.db, ctx.config, new Date());
    expect(after.houses).toBeGreaterThanOrEqual(1);
    expect(await ctx.db.select().from(s.houses).where(eq(s.houses.id, h.house.id))).toHaveLength(0);
    expect(await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, h.list.id))).toHaveLength(0);
    expect((await runRetention(ctx.db, ctx.config, new Date())).houses).toBe(0);
  });

  it("links expired or revoked more than 30 days ago are cleaned up", async () => {
    const { admin, house } = await newHouse();
    const link = await invite(admin, house.id);
    await admin.req("DELETE", `/houses/${house.id}/invites/${link.invite.id}`);
    const old = new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString();
    await ctx.db.execute(sql`update house_invites set revoked_at = ${old}::timestamptz where id = ${link.invite.id}`);
    expect((await runRetention(ctx.db, ctx.config, new Date())).houseInvites).toBeGreaterThanOrEqual(1);
    expect(await ctx.db.select().from(s.houseInvites).where(eq(s.houseInvites.id, link.invite.id))).toHaveLength(0);
  });
});
