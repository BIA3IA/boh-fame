import type { PantryDetail, RecipeDetail, RoomCreated, RoomView, ShoppingItem, ShoppingList, SuggestionsResponse } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Group rooms and the wheel game (spec §14, §15.4, M5): authorization,
 * frozen quorum, per-vote versions, quote recheck, shared list, expiry.
 * Every participant is a separate cookie jar, like a separate browser.
 */

let clock = Date.now();
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, env: { ROOM_MAX_MEMBERS: "5", ROOM_TTL_HOURS: "72" }, now: () => new Date(clock) });
});
afterAll(async () => ctx?.dispose());

async function person() {
  const c = new Client(ctx.app);
  await c.guest();
  return c;
}

async function createRoom(host: Client, extra: Record<string, unknown> = {}) {
  const res = await host.req("POST", "/rooms", { displayName: "Anna", ...extra });
  expect(res.status).toBe(201);
  return res.json as RoomCreated;
}

async function join(c: Client, token: string, displayName: string, constraints?: Record<string, unknown>) {
  return c.req("POST", "/rooms/join", { token, displayName, ...(constraints ? { constraints } : {}) });
}

const get = async (c: Client, id: string) => (await c.req("GET", `/rooms/${id}`)).json as RoomView;

async function catalog(c: Client, q: string): Promise<RecipeDetail> {
  const list = await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`);
  return (await c.req("GET", `/recipes/${list.json.items[0].id}`)).json as RecipeDetail;
}

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}

/** A room with host + two members, in vote mode, with the demo store. */
async function trio(settings: Record<string, unknown> = {}) {
  const [a, b, c] = [await person(), await person(), await person()];
  const created = await createRoom(a, { name: "Cena del venerdì", settings: { people: 3, salesContextId: DEMO_IDS.contextAlfa, ...settings } });
  expect((await join(b, created.inviteToken, "Bruno")).status).toBe(200);
  expect((await join(c, created.inviteToken, "Carla")).status).toBe(200);
  return { a, b, c, id: created.room.id, token: created.inviteToken };
}

async function startRound(host: Client, id: string, queries: string[]) {
  const ids: string[] = [];
  for (const q of queries) ids.push((await catalog(host, q)).id);
  const room = await get(host, id);
  const res = await host.req("POST", `/rooms/${id}/rounds`, { expectedVersion: room.version, recipeIds: ids });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as RoomView;
}

const vote = (c: Client, roundId: string, candidateId: string, value: "yes" | "maybe" | "no", expectedVoteVersion = 0) =>
  c.req("PUT", `/rounds/${roundId}/votes/${candidateId}`, { value, expectedVoteVersion });

describe("rooms: creation, invites and roles (spec §14.2–14.3, §23.2)", () => {
  it("without a count the diners follow who joins; a round freezes them; the host's number stays", async () => {
    const [a, b, c] = [await person(), await person(), await person()];
    const created = await createRoom(a);
    const id = created.room.id;
    expect(created.room.settings).toMatchObject({ people: 1, peopleFixed: false });
    expect((await join(b, created.inviteToken, "Bruno")).status).toBe(200);
    expect((await get(a, id)).settings).toMatchObject({ people: 2, peopleFixed: false });

    const started = await startRound(a, id, ["carbonara"]);
    expect(started.round?.snapshot.people).toBe(2);
    // Someone joining during the vote counts from the next round, not this one.
    expect((await join(c, created.inviteToken, "Carla")).status).toBe(200);
    const during = await get(a, id);
    expect(during.settings.people).toBe(3);
    expect(during.round?.snapshot.people).toBe(2);

    // The host's own number replaces the count and no longer moves.
    const fixed = await a.req("PATCH", `/rooms/${id}`, { expectedVersion: during.version, settings: { people: 6 } });
    expect(fixed.status, JSON.stringify(fixed.json)).toBe(200);
    expect((fixed.json as RoomView).settings).toMatchObject({ people: 6, peopleFixed: true });
  });

  it("AC-36: the creator is host; a guest joins with the token and is never promoted", async () => {
    const a = await person();
    const created = await createRoom(a, { name: "Pizza?" });
    expect(created.room.me.role).toBe("host");
    expect(created.inviteToken.length).toBeGreaterThanOrEqual(32);

    // The preview needs no session and shows no member names besides the host's.
    const anon = new Client(ctx.app);
    const preview = await anon.req("POST", "/rooms/invite-preview", { token: created.inviteToken });
    expect(preview.status).toBe(200);
    expect(preview.json).toMatchObject({ roomName: "Pizza?", hostName: "Anna", memberCount: 1, memberOfRoomId: null });

    const b = await person();
    const joined = await join(b, created.inviteToken, "Bruno");
    expect(joined.status).toBe(200);
    const view = joined.json as RoomView;
    expect(view.me.role).toBe("member");
    expect(view.members.map((m) => [m.displayName, m.role])).toEqual([
      ["Anna", "host"],
      ["Bruno", "member"],
    ]);
    // Joining again with the same session restores the membership, still a member.
    expect(((await join(b, created.inviteToken, "Bruno di nuovo")).json as RoomView).me.role).toBe("member");

    // Host-only operations are refused to the member.
    expect((await b.req("PATCH", `/rooms/${view.id}`, { expectedVersion: view.version, settings: { people: 9 } })).status).toBe(403);
    expect((await b.req("POST", `/rooms/${view.id}/invites/rotate`)).status).toBe(403);
    expect((await b.req("POST", `/rooms/${view.id}/rounds`, { expectedVersion: view.version, recipeIds: [(await catalog(b, "carbonara")).id] })).status).toBe(403);
    expect((await b.req("POST", `/rooms/${view.id}/close`)).status).toBe(403);
    // Represented diners and the aggregate stay with the host.
    expect(view.settings.representedGuestConstraints).toBeNull();
    expect(view.constraintsSummary).toBeNull();
  });

  it("AC-49: a stranger gets 404 for a real room id, a malformed id or a guessed token; CSRF is refused", async () => {
    const a = await person();
    const { room } = await createRoom(a);
    const stranger = await person();
    expect((await stranger.req("GET", `/rooms/${room.id}`)).status).toBe(404);
    expect((await stranger.req("GET", "/rooms/not-a-uuid")).status).toBe(404);
    expect((await stranger.req("GET", `/rooms/${room.id}/list`)).status).toBe(404);
    expect((await stranger.req("PUT", `/rooms/${room.id}/me/constraints`, { constraints: { diet: "vegano" } })).status).toBe(404);
    expect((await join(stranger, "A".repeat(32), "Ladro")).status).toBe(404);
    expect((await a.req("POST", "/rooms", { displayName: "X" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await a.req("POST", "/rooms", { displayName: "" })).status).toBe(422);
    expect((await new Client(ctx.app).req("POST", "/rooms", { displayName: "Senza sessione" })).status).toBe(401);
  });

  it("idempotent creation: the same key gives the same room and a fresh link that replaces the first", async () => {
    const a = await person();
    const key = crypto.randomUUID();
    const first = await a.req("POST", "/rooms", { displayName: "Anna" }, { "idempotency-key": key });
    const second = await a.req("POST", "/rooms", { displayName: "Anna" }, { "idempotency-key": key });
    expect(first.json.room.id).toBe(second.json.room.id);
    expect(second.json.inviteToken).not.toBe(first.json.inviteToken);
    const [{ n } = { n: -1 }] = (await ctx.db.execute(sql`select count(*)::int as n from rooms where host_principal_id = (select principal_id from room_members where room_id = ${first.json.room.id} limit 1)`)) as unknown as Array<{ n: number }>;
    expect(n).toBe(1);
    expect((await join(await person(), first.json.inviteToken, "Tardi")).status).toBe(404);
    expect((await join(await person(), second.json.inviteToken, "Bene")).status).toBe(200);
  });

  it("the invite stores only a hash and can be rotated or revoked; a removed member cannot come back", async () => {
    const a = await person();
    const created = await createRoom(a);
    const rows = await ctx.db.select().from(s.roomInvites).where(eq(s.roomInvites.roomId, created.room.id));
    expect(JSON.stringify(rows)).not.toContain(created.inviteToken);

    const rotated = await a.req("POST", `/rooms/${created.room.id}/invites/rotate`);
    expect(rotated.status).toBe(201);
    expect((await join(await person(), created.inviteToken, "Vecchio link")).status).toBe(404);
    const c = await person();
    const joined = (await join(c, rotated.json.inviteToken, "Carla")).json as RoomView;

    const removed = await a.req("DELETE", `/rooms/${created.room.id}/members/${joined.me.memberId}`);
    expect(removed.status).toBe(200);
    expect((await c.req("GET", `/rooms/${created.room.id}`)).status).toBe(404);
    expect((await join(c, rotated.json.inviteToken, "Carla")).status).toBe(403);

    expect((await a.req("DELETE", `/rooms/${created.room.id}/invites`)).status).toBe(200);
    expect((await join(await person(), rotated.json.inviteToken, "Dopo la revoca")).status).toBe(404);
    expect((await get(a, created.room.id)).inviteActive).toBe(false);
  });

  it("ROOM_MAX_MEMBERS: the room refuses one person too many", async () => {
    const a = await person();
    const { inviteToken } = await createRoom(a);
    for (let i = 0; i < 4; i++) expect((await join(await person(), inviteToken, `Amico ${i}`)).status).toBe(200);
    const late = await join(await person(), inviteToken, "Sesto");
    expect(late.status).toBe(409);
    expect(late.json.error.code).toBe("ROOM_FULL");
  });

  it("GET supports ETag: an unchanged room answers 304 to polling", async () => {
    const a = await person();
    const { room } = await createRoom(a);
    const first = await a.req("GET", `/rooms/${room.id}`);
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy();
    expect((await a.req("GET", `/rooms/${room.id}`, undefined, { "if-none-match": etag })).status).toBe(304);
    await a.req("PATCH", `/rooms/${room.id}`, { expectedVersion: room.version, name: "Nuovo nome" });
    expect((await a.req("GET", `/rooms/${room.id}`, undefined, { "if-none-match": etag })).status).toBe(200);
  });
});

describe("privacy: pantries and private recipes (spec §10.6, §14.6, AC-35, AC-43)", () => {
  it("only lots explicitly shared reach the room; the rest of the pantry never does", async () => {
    const { a, b, c, id } = await trio();
    // Pantries are an account's; the room itself stays open to guests.
    await ctx.account(a);
    await ctx.account(b);
    const pantry = (await a.req("POST", "/pantries", { name: "Dispensa segreta di Anna" })).json as PantryDetail;
    await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: await ingredientId(a, "spaghetti"), quantityState: "known", quantity: { value: "500", unit: "g" } });
    await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: await ingredientId(a, "basilico"), quantityState: "present_unknown" });
    const full = (await a.req("GET", `/pantries/${pantry.id}`)).json as PantryDetail;
    const spaghetti = full.lots.find((l) => l.ingredient.name === "spaghetti")!;

    // Somebody else's pantry cannot be shared, and foreign lots are refused.
    expect((await b.req("PUT", `/rooms/${id}/me/shared-items`, { pantryId: pantry.id, lotIds: [spaghetti.id] })).status).toBe(404);
    const guest = await c.req("PUT", `/rooms/${id}/me/shared-items`, { pantryId: pantry.id, lotIds: [spaghetti.id] });
    expect([guest.status, guest.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
    // A guest can still clear what they shared.
    expect((await c.req("PUT", `/rooms/${id}/me/shared-items`, { pantryId: null, lotIds: [] })).status).toBe(200);
    const shared = await a.req("PUT", `/rooms/${id}/me/shared-items`, { pantryId: pantry.id, lotIds: [spaghetti.id] });
    expect(shared.status).toBe(200);

    const seenByB = await b.req("GET", `/rooms/${id}`);
    const body = JSON.stringify(seenByB.json);
    expect((seenByB.json as RoomView).sharedAvailability.map((x) => x.name)).toEqual(["spaghetti"]);
    expect(body).not.toContain("basilico");
    expect(body).not.toContain("Dispensa segreta");
    expect(body).not.toContain(pantry.id);
  });

  it("a shared private recipe is readable only through the membership; removal revokes it", async () => {
    const { a, b, c, id } = await trio();
    // Own recipes are an account's; c stays a guest.
    await ctx.account(a);
    await ctx.account(b);
    const own = await b.req("POST", "/recipes", {
      title: "Pasta segreta di Bruno",
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
      difficulty: "easy",
      categories: [],
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText("200 g di spaghetti\nsale q.b."),
      steps: parseStepsText("Cuocete la pasta."),
    });
    expect(own.status).toBe(201);
    const recipeId = own.json.id as string;
    const versionId = own.json.shownVersion.id as string;
    // Before sharing nobody else can read it, not even through the room.
    expect((await a.req("GET", `/rooms/${id}/recipes/${versionId}`)).status).toBe(404);
    expect((await a.req("POST", `/rooms/${id}/recipes`, { recipeId })).status).toBe(404);

    expect((await b.req("POST", `/rooms/${id}/recipes`, { recipeId })).status).toBe(201);
    const view = await get(c, id);
    expect(view.sharedRecipes.map((r) => [r.title, r.mine])).toEqual([["Pasta segreta di Bruno", false]]);
    const read = await c.req("GET", `/rooms/${id}/recipes/${versionId}`);
    expect(read.status).toBe(200);
    expect(read.json.capabilities.canEdit).toBe(false);
    expect(read.json.steps).not.toBeNull();
    // It stays private outside the room.
    expect((await c.req("GET", `/recipes/${recipeId}`)).status).toBe(404);
    expect((await (await person()).req("GET", `/rooms/${id}/recipes/${versionId}`)).status).toBe(404);

    // The host can put it in a round although it is not theirs.
    const room = await get(a, id);
    expect((await a.req("POST", `/rooms/${id}/rounds`, { expectedVersion: room.version, recipeIds: [recipeId] })).status).toBe(201);

    // Removing a member revokes their access.
    await a.req("DELETE", `/rooms/${id}/members/${view.me.memberId}`);
    expect((await c.req("GET", `/rooms/${id}/recipes/${versionId}`)).status).toBe(404);
  });
});

describe("rounds and votes (spec §14.4–14.5, fixture F)", () => {
  it("AC-37/38: absent votes never count; members vote concurrently on their own versions; retries do not duplicate", async () => {
    const { a, b, c, id } = await trio();
    const view = await startRound(a, id, ["carbonara", "aglio", "pomodoro"]);
    const round = view.round!;
    expect(view.state).toBe("voting");
    expect(round.candidates).toHaveLength(3);
    expect(round.candidates[0]!.quoteId).not.toBeNull();
    expect(round.snapshot.storeName).not.toBeNull();
    const [p1, p2] = round.candidates;

    // Two yes and one absent: pending, not selectable.
    const [ra, rb] = await Promise.all([vote(a, round.id, p1!.id, "yes"), vote(b, round.id, p1!.id, "yes")]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    let r = (await get(c, id)).round!;
    expect(r.candidates[0]!.result).toMatchObject({ outcome: "pending", yes: 2, missing: 1, selectable: false });
    expect(r.progress.find((p) => p.displayName === "Carla")).toMatchObject({ voted: 0, total: 3 });

    // Retry of the same intent: same version, one row.
    const again = await vote(a, round.id, p1!.id, "yes", 0);
    expect(again.status).toBe(200);
    expect(again.json.version).toBe(1);
    const rows = await ctx.db.select().from(s.votes).where(and(eq(s.votes.roundId, round.id), eq(s.votes.candidateId, p1!.id)));
    expect(rows).toHaveLength(2);
    // Changing it needs the current version; a stale one is a 409.
    expect((await vote(a, round.id, p1!.id, "maybe", 0)).status).toBe(409);
    const changed = await vote(a, round.id, p1!.id, "maybe", 1);
    expect(changed.json).toMatchObject({ value: "maybe", version: 2 });

    await vote(c, round.id, p1!.id, "maybe");
    r = (await get(b, id)).round!;
    expect(r.candidates[0]!.result).toMatchObject({ outcome: "compromise", selectable: true });
    // Counts only: nobody sees who voted what.
    expect(JSON.stringify(r)).not.toMatch(/"memberId":"[^"]+","value"/);
    expect(r.candidates[0]!.myVote).toMatchObject({ value: "yes", version: 1 });

    // A veto is visible while votes are still missing (fixture F, last row).
    await vote(a, round.id, p2!.id, "no");
    r = (await get(a, id)).round!;
    expect(r.candidates[1]!.result).toMatchObject({ outcome: "not_shared", missing: 2, selectable: false });
    expect(r.candidates[1]!.result.rank).toBe(3);

    // Bad values are refused.
    expect((await vote(a, round.id, p2!.id, "forse" as "yes")).status).toBe(422);
  });

  it("AC-40: a newcomer waits for a new round; leaving during a vote invalidates it; the host leaving closes the room", async () => {
    const { a, b, c, id, token } = await trio();
    const view = await startRound(a, id, ["carbonara"]);
    const d = await person();
    const late = (await join(d, token, "Dario")).json as RoomView;
    expect(late.members.find((m) => m.isMe)!.waiting).toBe(true);
    expect(late.round!.meIncluded).toBe(false);
    expect((await vote(d, view.round!.id, view.round!.candidates[0]!.id, "yes")).status).toBe(403);

    // Carla leaves: the frozen quorum can never complete, so the round stops counting.
    const carla = await get(c, id);
    expect((await c.req("DELETE", `/rooms/${id}/members/${carla.me.memberId}`)).status).toBe(204);
    const after = await get(b, id);
    expect(after.state).toBe("lobby");
    expect(after.round).toBeNull();
    expect(after.notice).toContain("Carla");
    expect((await vote(b, view.round!.id, view.round!.candidates[0]!.id, "yes")).status).toBe(409);

    // The host leaving closes the room for everyone.
    const host = await get(a, id);
    expect((await a.req("DELETE", `/rooms/${id}/members/${host.me.memberId}`)).status).toBe(204);
    expect((await get(b, id)).state).toBe("closed");
    expect((await b.req("PUT", `/rooms/${id}/me/constraints`, { constraints: { diet: null } })).status).toBe(410);
  });

  it("AC-39: a hard constraint changed in the room invalidates the round; incompatible recipes are refused", async () => {
    const { a, b, id } = await trio();
    const view = await startRound(a, id, ["carbonara", "aglio"]);
    expect(view.round).not.toBeNull();
    const changed = await b.req("PUT", `/rooms/${id}/me/constraints`, { constraints: { diet: "vegetariano", excludedIngredientIds: [] } });
    expect(changed.status).toBe(200);
    const after = changed.json as RoomView;
    expect(after.state).toBe("lobby");
    expect(after.notice).toMatch(/vincolo/);
    expect(after.me.constraints.diet).toBe("vegetariano");
    // The host sees the aggregate without names; Bruno's detail stays his.
    const hostView = await get(a, id);
    expect(hostView.constraintsSummary).toMatchObject({ diet: "vegetariano", membersWithConstraints: 1 });
    expect(JSON.stringify(hostView.constraintsSummary)).not.toContain("Bruno");

    // Carbonara has guanciale: not vegetarian, refused as a candidate.
    const carbonara = await catalog(a, "carbonara");
    const refused = await a.req("POST", `/rooms/${id}/rounds`, { expectedVersion: hostView.version, recipeIds: [carbonara.id] });
    expect(refused.status).toBe(422);
    expect(refused.json.error.message).toContain(carbonara.title);
    // Suggestions never propose it.
    const sugg = (await a.req("POST", `/rooms/${id}/suggestions`, {})).json as SuggestionsResponse;
    expect(sugg.items.map((x) => x.recipeId)).not.toContain(carbonara.id);
    expect(sugg.incompatibleCount).toBeGreaterThan(0);
    expect((await b.req("POST", `/rooms/${id}/suggestions`, {})).status).toBe(403);
  });
});

describe("final choice and shared list (spec §14.6, §15.4)", () => {
  async function agreedRound() {
    const t = await trio();
    const view = await startRound(t.a, t.id, ["carbonara", "aglio"]);
    const round = view.round!;
    const target = round.candidates[0]!;
    for (const who of [t.a, t.b, t.c]) await vote(who, round.id, target.id, "yes");
    return { ...t, round, target };
  }

  it("refuses a non-selectable candidate and a quote of another candidate (AC-42)", async () => {
    const { a, id, round, target } = await agreedRound();
    const other = round.candidates[1]!;
    const version = (await get(a, id)).version;
    const notAgreed = await a.req("POST", `/rooms/${id}/choose`, { roundId: round.id, candidateId: other.id, quoteId: other.quoteId, expectedVersion: version });
    expect(notAgreed.status).toBe(422);
    const wrongQuote = await a.req("POST", `/rooms/${id}/choose`, { roundId: round.id, candidateId: target.id, quoteId: other.quoteId, expectedVersion: version });
    expect(wrongQuote.status).toBe(422);
    expect(wrongQuote.json.error.fieldErrors.quoteId).toBeTruthy();
  });

  it("AC-41: a changed price answers QUOTE_CHANGED with the new quote; confirming it chooses and creates the shared list", async () => {
    const { a, b, c, id, round, target } = await agreedRound();
    const quote = (await ctx.db.select().from(s.quotes).where(eq(s.quotes.id, target.quoteId!)))[0]!;
    const productId = (quote.outputSnapshot as { purchaseLines: Array<{ productId: string; metric: string }> }).purchaseLines.find((l) => l.metric === "missing_purchase")!.productId;
    await ctx.db.execute(sql`update price_observations set price_cents = price_cents + 37 where product_id = ${productId} and context_id = ${DEMO_IDS.contextAlfa}`);

    const version = (await get(a, id)).version;
    const first = await a.req("POST", `/rooms/${id}/choose`, { roundId: round.id, candidateId: target.id, quoteId: target.quoteId, expectedVersion: version });
    expect(first.status).toBe(409);
    expect(first.json.error.code).toBe("QUOTE_CHANGED");
    const details = first.json.error.details;
    expect(details.quoteId).not.toBe(target.quoteId);
    expect(details.requiresNewRound).toBe(false);
    expect((await get(a, id)).state).toBe("voting");
    // The old quote id no longer chooses.
    expect((await a.req("POST", `/rooms/${id}/choose`, { roundId: round.id, candidateId: target.id, quoteId: target.quoteId, expectedVersion: version })).status).toBe(422);

    const ok = await a.req("POST", `/rooms/${id}/choose`, { roundId: round.id, candidateId: target.id, quoteId: details.quoteId, expectedVersion: version });
    expect(ok.status).toBe(200);
    const chosen = ok.json as RoomView;
    expect(chosen.state).toBe("chosen");
    expect(chosen.chosen?.candidateId).toBe(target.id);
    expect(chosen.list?.recipeTitles).toEqual([target.title]);
    // A retry replays the same result.
    expect((await a.req("POST", `/rooms/${id}/choose`, { roundId: round.id, candidateId: target.id, quoteId: details.quoteId, expectedVersion: version })).status).toBe(200);
    // Votes are locked after the choice.
    expect((await vote(b, round.id, target.id, "no", 1)).status).toBe(409);

    // Shared list: members read and tick, two rows in parallel (AC-32).
    const list = (await b.req("GET", `/rooms/${id}/list`)).json as ShoppingList;
    expect(list.items.length).toBeGreaterThan(1);
    expect(list.context.pantryId).toBeNull();
    const [i1, i2] = list.items;
    const [t1, t2] = await Promise.all([
      b.req("PUT", `/rooms/${id}/list/items/${i1!.id}/check`, { checked: true }),
      c.req("PUT", `/rooms/${id}/list/items/${i2!.id}/check`, { checked: true }),
    ]);
    expect([t1.status, t2.status]).toEqual([200, 200]);
    const retry = await b.req("PUT", `/rooms/${id}/list/items/${i1!.id}/check`, { checked: true });
    expect(retry.json.version).toBe(t1.json.version);
    // Members add manual rows and notes; structure stays with the host.
    expect((await c.req("POST", `/rooms/${id}/list/items`, { name: "Tovaglioli" })).status).toBe(201);
    expect((await b.req("PATCH", `/rooms/${id}/list/items/${i2!.id}`, { expectedVersion: t2.json.version, department: "altro" })).status).toBe(403);
    const noted = await b.req("PATCH", `/rooms/${id}/list/items/${i2!.id}`, { expectedVersion: t2.json.version, note: "quello in offerta" });
    expect(noted.status).toBe(200);
    const stale = await c.req("PATCH", `/rooms/${id}/list/items/${i2!.id}`, { expectedVersion: t2.json.version, note: "no, l'altro" });
    expect(stale.status).toBe(409);
    expect(stale.json.error.message).toMatch(/Qualcuno ha appena cambiato/);
    // The room list is not one of the host's private lists, nor reachable by its id there.
    // Personal lists need an account: a guest is told so, and cannot copy the room's list.
    expect((await c.req("POST", `/rooms/${id}/list/copy`)).json.error.code).toBe("ACCOUNT_REQUIRED");
    await ctx.account(a);
    await ctx.account(b);
    await ctx.account(c);
    expect(((await a.req("GET", "/shopping-lists")).json.items as Array<{ id: string }>).map((l) => l.id)).not.toContain(list.id);
    expect((await a.req("GET", `/shopping-lists/${list.id}`)).status).toBe(404);
    expect((await b.req("GET", `/shopping-lists/${list.id}`)).status).toBe(404);

    // Anybody adds something for a recipe; which one it is, and what comes off the list, is up to the host.
    const recipeId = list.items.flatMap((i) => i.content?.recipes ?? [])[0]!.recipeId;
    const withCups = (await a.req("POST", `/rooms/${id}/list/items`, { name: "Bicchieri", recipeId })).json as ShoppingList;
    const cups = withCups.items.find((i) => i.name === "Bicchieri")!;
    expect(cups.forRecipe).toEqual({ recipeId, title: target.title });
    const left = withCups.items.find((i) => i.origin === "recipe" && !i.checked)!;
    const patch = (who: Client, item: ShoppingItem, body: Record<string, unknown>) => who.req("PATCH", `/rooms/${id}/list/items/${item.id}`, { ...body, expectedVersion: item.version });
    expect((await patch(b, cups, { recipeId: null })).status).toBe(403);
    expect((await patch(b, left, { removed: true })).status).toBe(403);
    const off = await patch(a, left, { removed: true });
    expect(off.json).toMatchObject({ state: "not_needed", content: { removed: true } });

    // Copy into one's own lists.
    const copy = await c.req("POST", `/rooms/${id}/list/copy`);
    expect(copy.status).toBe(201);
    const mine = (await c.req("GET", `/shopping-lists/${copy.json.listId}`)).json as ShoppingList;
    expect(mine.items.length).toBe(list.items.length + 2);
    expect(mine.items.find((i) => i.name === "Bicchieri")!.forRecipe).toEqual(cups.forRecipe);
    expect(mine.items.find((i) => i.name === left.name)).toMatchObject({ state: "not_needed", content: { removed: true } });
    expect(mine.context.pantryId).toBeNull();
  });

  it("what somebody put in without an amount is asked in the shared list, and any member answers, guests too", async () => {
    const t = await trio();
    await ctx.account(t.a);
    const pantry = (await t.a.req("POST", "/pantries", { name: "Casa di Anna" })).json as PantryDetail;
    await t.a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: await ingredientId(t.a, "spaghetti"), quantityState: "present_unknown" });
    const lot = ((await t.a.req("GET", `/pantries/${pantry.id}`)).json as PantryDetail).lots[0]!;
    expect((await t.a.req("PUT", `/rooms/${t.id}/me/shared-items`, { pantryId: pantry.id, lotIds: [lot.id] })).status).toBe(200);
    const round = (await startRound(t.a, t.id, ["carbonara", "aglio"])).round!;
    const target = round.candidates[0]!;
    for (const who of [t.a, t.b, t.c]) await vote(who, round.id, target.id, "yes");
    const chosen = await t.a.req("POST", `/rooms/${t.id}/choose`, { roundId: round.id, candidateId: target.id, quoteId: target.quoteId, expectedVersion: (await get(t.a, t.id)).version });
    expect(chosen.status, JSON.stringify(chosen.json)).toBe(200);

    const read = async () => (await t.b.req("GET", `/rooms/${t.id}/list`)).json as ShoppingList;
    const list = await read();
    const row = list.items.find((i) => i.name === "spaghetti")!;
    expect(row).toMatchObject({ state: "needed", content: { product: null, pantryCheck: { reason: "unknown_quantity" } } });
    expect(row.content!.pantryCheck!.answer).toBeUndefined();
    const answer = (c: Client, pantryAnswer: string, expectedVersion: number) => c.req("PATCH", `/rooms/${t.id}/list/items/${row.id}`, { pantryAnswer, expectedVersion });
    const have = await answer(t.c, "have", row.version);
    expect(have.status, JSON.stringify(have.json)).toBe(200);
    expect((await read()).items.find((i) => i.id === row.id)).toMatchObject({ state: "not_needed", content: { pantryCheck: { answer: "have" } } });
    // Bruno had the old row on the phone.
    expect((await answer(t.b, "buy", row.version)).status).toBe(409);
    expect((await answer(t.b, "buy", have.json.version)).json).toMatchObject({ state: "needed", content: { pantryCheck: { answer: "buy" } } });
    expect((await answer(await person(), "have", row.version)).status).toBe(404);
    // Bruno ticks it after Carla said again that it is there: it was bought.
    const latest = (await read()).items.find((i) => i.id === row.id)!;
    expect((await answer(t.c, "have", latest.version)).status).toBe(200);
    const ticked = await t.b.req("PUT", `/rooms/${t.id}/list/items/${row.id}/check`, { checked: true });
    expect(ticked.status, JSON.stringify(ticked.json)).toBe(200);
    expect((await read()).items.find((i) => i.id === row.id)).toMatchObject({ checked: true, state: "needed", content: { pantryCheck: { answer: "buy" } } });
  });

  it("a budget no longer respected asks for a new round", async () => {
    const t = await trio();
    // Find a fully priced recipe, then set the budget a cent above it.
    const sugg = (await t.a.req("POST", `/rooms/${t.id}/suggestions`, {})).json as SuggestionsResponse;
    const priced = sugg.items.find((x) => x.estimateCents !== null)!;
    expect(priced).toBeTruthy();
    let v = (await get(t.a, t.id)).version;
    const patched = await t.a.req("PATCH", `/rooms/${t.id}`, { expectedVersion: v, settings: { people: 3, salesContextId: DEMO_IDS.contextAlfa, budget: { amountCents: priced.estimateCents! + 1 } } });
    expect(patched.status).toBe(200);
    v = (patched.json as RoomView).version;
    const started = await t.a.req("POST", `/rooms/${t.id}/rounds`, { expectedVersion: v, recipeIds: [priced.recipeId] });
    expect(started.status).toBe(201);
    const view = started.json as RoomView;
    const cand = view.round!.candidates[0]!;
    expect(cand.estimate!.budgetStatus).toBe("within");
    for (const who of [t.a, t.b, t.c]) await vote(who, view.round!.id, cand.id, "yes");
    const quote = (await ctx.db.select().from(s.quotes).where(eq(s.quotes.id, cand.quoteId!)))[0]!;
    const productId = (quote.outputSnapshot as { purchaseLines: Array<{ productId: string; metric: string }> }).purchaseLines.find((l) => l.metric === "missing_purchase")!.productId;
    await ctx.db.execute(sql`update price_observations set price_cents = price_cents + 500 where product_id = ${productId} and context_id = ${DEMO_IDS.contextAlfa}`);
    v = (await get(t.a, t.id)).version;
    const res = await t.a.req("POST", `/rooms/${t.id}/choose`, { roundId: view.round!.id, candidateId: cand.id, quoteId: cand.quoteId, expectedVersion: v });
    expect(res.status).toBe(409);
    expect(res.json.error.details.requiresNewRound).toBe(true);
    // Even with the new quote it cannot be chosen in this round.
    const again = await t.a.req("POST", `/rooms/${t.id}/choose`, { roundId: view.round!.id, candidateId: cand.id, quoteId: res.json.error.details.quoteId, expectedVersion: v });
    expect(again.status).toBe(409);
    expect(again.json.error.details.requiresNewRound).toBe(true);
  });
});

describe("expiry (spec §14.7, AC-44)", () => {
  it("after ROOM_TTL_HOURS the room is read-only and its invite no longer works", async () => {
    const { a, b, id, token } = await trio();
    clock += 73 * 3_600_000;
    try {
      const view = await get(b, id);
      expect(view.state).toBe("expired");
      expect((await b.req("PUT", `/rooms/${id}/me/constraints`, { constraints: { diet: null } })).status).toBe(410);
      expect((await a.req("PATCH", `/rooms/${id}`, { expectedVersion: view.version, name: "Tardi" })).status).toBe(410);
      expect((await join(await person(), token, "Ritardatario")).status).toBe(404);
    } finally {
      clock -= 73 * 3_600_000;
    }
  });
});

describe("wheel of fortune", () => {
  async function wheelRoom() {
    const [a, b, c] = [await person(), await person(), await person()];
    const created = await createRoom(a, { mode: "wheel", settings: { people: 3, salesContextId: DEMO_IDS.contextAlfa } });
    await join(b, created.inviteToken, "Bruno");
    await join(c, created.inviteToken, "Carla");
    const id = created.room.id;
    expect((await a.req("PUT", `/rooms/${id}/wheel/pick`, { kind: "recipe", recipeId: (await catalog(a, "carbonara")).id })).status).toBe(200);
    expect((await b.req("PUT", `/rooms/${id}/wheel/pick`, { kind: "recipe", recipeId: (await catalog(b, "aglio")).id })).status).toBe(200);
    expect((await c.req("PUT", `/rooms/${id}/wheel/pick`, { kind: "text", title: "Sushi da asporto" })).status).toBe(200);
    return { a, b, c, id };
  }

  it("draws once on the server; every member sees the same winner; only the host spins; re-spins are visible", async () => {
    const { a, b, c, id } = await wheelRoom();
    expect((await b.req("POST", `/rooms/${id}/wheel/draws`, { expectedDraws: 0 })).status).toBe(403);
    const spun = await a.req("POST", `/rooms/${id}/wheel/draws`, { expectedDraws: 0 });
    expect(spun.status).toBe(201);
    // A double tap or a retry never spins twice.
    expect((await a.req("POST", `/rooms/${id}/wheel/draws`, { expectedDraws: 0 })).status).toBe(409);
    const [va, vb, vc] = await Promise.all([get(a, id), get(b, id), get(c, id)]);
    expect(va.wheel.draws).toHaveLength(1);
    for (const v of [vb, vc]) expect(v.wheel.draws).toEqual(va.wheel.draws);
    const draw = va.wheel.draws[0]!;
    // Host first, then by arrival (Bruno and Carla joined in the same instant here).
    expect(draw.entries[0]!.title).toBe("Spaghetti alla carbonara");
    expect(draw.entries.map((e) => e.title)).toContain("Sushi da asporto");
    expect(draw.winnerIndex).toBeGreaterThanOrEqual(0);
    expect(draw.winnerIndex).toBeLessThan(3);
    const stored = await ctx.db.select().from(s.wheelDraws).where(eq(s.wheelDraws.roomId, id));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.winnerIndex).toBe(draw.winnerIndex);

    const respin = await a.req("POST", `/rooms/${id}/wheel/draws`, { expectedDraws: 1 });
    expect(respin.status).toBe(201);
    const history = (await get(c, id)).wheel.draws;
    expect(history.map((d) => d.seq)).toEqual([2, 1]);
  });

  it("needs two dishes; the winner goes to the shared list (host only); a vote round is refused in wheel mode", async () => {
    const [a, b] = [await person(), await person()];
    const created = await createRoom(a, { mode: "wheel", settings: { people: 2 } });
    const id = created.room.id;
    await join(b, created.inviteToken, "Bruno");
    await a.req("PUT", `/rooms/${id}/wheel/pick`, { kind: "recipe", recipeId: (await catalog(a, "aglio")).id });
    expect((await a.req("POST", `/rooms/${id}/wheel/draws`, { expectedDraws: 0 })).status).toBe(422);
    await b.req("PUT", `/rooms/${id}/wheel/pick`, { kind: "recipe", recipeId: (await catalog(b, "carbonara")).id });
    const spun = (await a.req("POST", `/rooms/${id}/wheel/draws`, { expectedDraws: 0 })).json as RoomView;
    const draw = spun.wheel.draws[0]!;
    expect((await b.req("POST", `/rooms/${id}/list/recipes`, { drawId: draw.id })).status).toBe(403);
    const added = await a.req("POST", `/rooms/${id}/list/recipes`, { drawId: draw.id });
    expect(added.status).toBe(201);
    expect((added.json as RoomView).list?.recipeTitles).toEqual([draw.entries[draw.winnerIndex]!.title]);
    expect((await b.req("GET", `/rooms/${id}/list`)).status).toBe(200);
    const v = await get(a, id);
    expect((await a.req("POST", `/rooms/${id}/rounds`, { expectedVersion: v.version, recipeIds: [(await catalog(a, "aglio")).id] })).status).toBe(409);
  });

  it("a private recipe picked for the wheel is shared into the room, and readable by members", async () => {
    const [a, b] = [await person(), await person()];
    const created = await createRoom(a, { mode: "wheel" });
    const id = created.room.id;
    await join(b, created.inviteToken, "Bruno");
    await ctx.account(b);
    const own = await b.req("POST", "/recipes", {
      title: "Frittata di Bruno",
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
      difficulty: "easy",
      categories: [],
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText("4 uova\nsale q.b."),
      steps: parseStepsText("Sbattete le uova e cuocete."),
    });
    expect((await b.req("PUT", `/rooms/${id}/wheel/pick`, { kind: "recipe", recipeId: own.json.id })).status).toBe(200);
    const view = await get(a, id);
    const pick = view.wheel.picks.find((p) => p.memberName === "Bruno")!;
    expect(pick.isPublic).toBe(false);
    expect((await a.req("GET", `/rooms/${id}/recipes/${pick.recipeVersionId}`)).status).toBe(200);
    // A private recipe of someone else that was not shared cannot be picked.
    const own2 = await b.req("POST", "/recipes", { ...own.json, title: "Segreta", ingredients: parseIngredientsText("1 uovo"), steps: parseStepsText("Niente.") });
    if (own2.status === 201) expect((await a.req("PUT", `/rooms/${id}/wheel/pick`, { kind: "recipe", recipeId: own2.json.id })).status).toBe(404);
  });
});

describe("rooms in the personal export (spec §16.2)", () => {
  it("exports the member's own name, constraints, votes and pick, never the others'", async () => {
    const { a, b, id } = await trio();
    const round = (await startRound(a, id, ["carbonara", "aglio"])).round!;
    const candidate = round.candidates[0]!;
    expect((await b.req("PUT", `/rounds/${round.id}/votes/${candidate.id}`, { value: "yes", expectedVoteVersion: 0 })).status).toBe(200);
    const out = (await b.req("GET", "/me/export")).json as { rooms: Array<Record<string, unknown>> };
    expect(out.rooms).toHaveLength(1);
    const room = out.rooms[0]!;
    expect(room).toMatchObject({ roomId: id, role: "member", state: "active" });
    expect(room.votes).toEqual([expect.objectContaining({ roundId: round.id, candidateTitle: candidate.title, value: "yes" })]);
    const text = JSON.stringify(out.rooms);
    for (const m of (await get(a, id)).members.filter((x) => x.displayName !== room.displayName)) expect(text).not.toContain(m.displayName);
  });
});
