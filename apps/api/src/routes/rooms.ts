import { createHash } from "node:crypto";
import {
  isPublicVisibility,
  ChooseRequest,
  ConstraintsPut,
  InvitePreviewRequest,
  ItemCheck,
  ItemPatch,
  ManualItemCreate,
  RecipeShareCreate,
  RoomCreate,
  RoomJoin,
  RoomListAdd,
  RoomPatch,
  RoundCreate,
  ScanMatchesRequest,
  SharedItemsPut,
  SuggestionsRequest,
  TastePut,
  VotePut,
  WheelDrawCreate,
  WheelPickPut,
  type Budget,
  type CandidateEstimate,
  type InvitePreview,
  type Quote,
  type RecipeDetail,
  type RoomConstraints,
  type RoomSettings,
  type RoomSummary,
  type Occasion,
  type Suggestion,
  type SuggestionsResponse,
} from "@boh/contracts";
import { holdEffectiveIngredients, loadEffectiveIngredients, publicRecipeSql, recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
import { compatibilityNotes, costGaps, pickWheelIndex, planRoomSuggestions, recipeCompatibility, RESULT_RULES_VERSION, sameConstraints, splitByDietary, WHEEL_MAX_ENTRIES, deriveRoundResults, zonedDate, type Compatibility, type EngineResult, type TasteProfile } from "@boh/domain";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { scanMatches, takenBy } from "../lists/scan.ts";
import { applyCheck, bumpList, forRecipePatch, loadRoomList, recipeItemValues, recipeOfList, settledRow, stillUnticked, toBuyPatch, toItem } from "../lists/service.ts";
import { evaluateRecipes, loadPantryLots, storeQuote, type Evaluation } from "../pricing/quote-service.ts";
import { loadContextForSession, loadVisibleContext } from "../pricing/visibility.ts";
import {
  access,
  activeMembers,
  addToRoomList,
  aggregateConstraints,
  assertHost,
  assertMode,
  assertWritable,
  bumpRoom,
  candidateInput,
  compatibilityData,
  constraintsOf,
  readConstraints,
  readLots,
  createInvite,
  effectiveState,
  findInvite,
  invalidateActiveRound,
  invalidInvite,
  lotsOf,
  memberOrder,
  nowOf,
  recipeCards,
  roomVersionIds,
  settingsOf,
  dinersOf,
  sharedItems,
  usableSettings,
  type RoomRow,
} from "../rooms/service.ts";
import { loadRoomView, storeNameOf, type CandidateSummary, type RoundSnapshot, type WheelEntry } from "../rooms/view.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { cryptoRandom } from "../security/random.ts";
import { ACCOUNT_KINDS, hasAccount, requireAccount, requireSession } from "../security/session.ts";
import { baseColumns, catalogConditions, loadDetail, type BaseRow } from "./recipes.ts";
import { seasonalProduce } from "./recommendations.ts";
import { loadTable } from "../recommend/load.ts";
import { evaluateBatch } from "../search/evaluate.ts";
import { consumeInvite } from "../sharing/invites.ts";

type C = Context<AppEnv>;
const HOUR_MS = 3_600_000;

const toBudget = (b: RoomSettings["budget"]): Budget | null => (b ? { amountCents: b.amountCents, mode: "total", basis: "missing_purchase", strict: b.strict } : null);

async function view(c: C, roomId: string, status: 200 | 201 = 200) {
  const session = requireSession(c);
  const { db, config } = c.get("deps");
  c.header("Cache-Control", "private, no-store");
  return c.json(await loadRoomView(db, config, roomId, session.principalId, nowOf(c.get("deps"))), status);
}

/**
 * Excluded ingredients must exist for whoever sets them: someone else's private ingredient is as
 * unknown as a missing one (alimenti.md §3.4). The store must be visible to whoever sets it.
 */
async function validateConstraints(db: Database, constraints: RoomConstraints, field: string, principalId: string) {
  const ids = [...new Set(constraints.excludedIngredientIds)];
  if (ids.length === 0) return;
  const found = await loadEffectiveIngredients(db, ids, principalId);
  if (found.size !== ids.length) throw new AppError(422, "VALIDATION_FAILED", "Un ingrediente da escludere non esiste.", { fieldErrors: { [field]: ["Ingrediente sconosciuto"] } });
}

async function validateSettings(c: C, settings: RoomSettings) {
  const { db, config } = c.get("deps");
  // Rooms are open to guests, with public stores; a private store needs its owner's account.
  if (settings.salesContextId) {
    const store = await loadContextForSession(db, config, settings.salesContextId, c.get("session"));
    if (!store) throw notFound();
    if (store.accountOnly) {
      const why = "I prezzi di questo negozio li vede solo chi ha un account, e in una stanza si entra anche senza. Scegli un altro negozio.";
      throw new AppError(422, "VALIDATION_FAILED", why, { fieldErrors: { "settings.salesContextId": [why] } });
    }
  }
  await validateConstraints(db, settings.representedGuestConstraints, "settings.representedGuestConstraints", requireSession(c).principalId);
}

/** What the room reads of it: everything in sentences. */
const roomCompatibility = (c: Compatibility) => ({ status: c.status, notes: compatibilityNotes(c), contains: c.contains });

const estimateOf = (ev: Evaluation): CandidateEstimate | null => {
  if (!ev.ctx) return null;
  const m = ev.result.costs.missingPurchase;
  return {
    totalCents: m.totalCents,
    estimatedTotalCents: m.estimatedTotalCents,
    knownSubtotalCents: m.knownSubtotalCents,
    estimatedSubtotalCents: m.estimatedSubtotalCents,
    gaps: costGaps(m),
    coverage: m.coverage,
    budgetStatus: ev.result.budget?.status ?? null,
    dataMode: ev.ctx.ctx.dataMode,
  };
};

/**
 * What makes two quotes "the same proposal" for the recheck: totals and what to buy, at which price.
 * Without `estimatedSubtotalCents`: older quotes don't have it, and the lines already say it.
 */
function fingerprint(r: Pick<EngineResult, "costs" | "purchaseLines">): string {
  const m = r.costs.missingPurchase;
  const lines = r.purchaseLines
    .filter((l) => l.metric === "missing_purchase")
    .map((l) => `${l.productId}:${l.packages}:${l.appliedPriceCents}:${l.costCents ?? "?"}`)
    .sort();
  return JSON.stringify([m.totalCents, m.estimatedTotalCents, m.knownSubtotalCents, m.coverage, lines]);
}

/** Category and occasion tags of some revisions, by revision: what the engine reads of a room's candidates. */
async function loadTags(db: Database, versionIds: string[]): Promise<Map<string, Array<{ type: string; slug: string }>>> {
  const out = new Map<string, Array<{ type: string; slug: string }>>();
  if (versionIds.length === 0) return out;
  const rows = await db
    .select({ versionId: s.recipeVersionTags.recipeVersionId, type: s.tags.type, slug: s.tags.slug })
    .from(s.recipeVersionTags)
    .innerJoin(s.tags, eq(s.tags.id, s.recipeVersionTags.tagId))
    .where(and(inArray(s.recipeVersionTags.recipeVersionId, versionIds), inArray(s.tags.type, ["category", "occasion"])))
    .orderBy(asc(s.tags.slug));
  for (const r of rows) {
    const list = out.get(r.versionId) ?? [];
    list.push({ type: r.type, slug: r.slug });
    out.set(r.versionId, list);
  }
  return out;
}

/**
 * Who is at the table for the engine (docs/algoritmi/consigli.md §6, decision 6): the active members
 * who turned on «Usa i miei gusti per i suggerimenti» and have an account, with their taste. Nobody
 * else's cooking records or favourites are read. The represented diners have no saved taste: their
 * constraints count in the hard filters, never in the weights.
 */
async function tableOf(db: Database, members: ReadonlyArray<{ principalId: string; useTaste: boolean }>, now: Date): Promise<TasteProfile[]> {
  const consenting = members.filter((m) => m.useTaste).map((m) => m.principalId);
  if (consenting.length === 0) return [];
  const accounts = await db
    .select({ id: s.principals.id })
    .from(s.principals)
    .where(and(inArray(s.principals.id, consenting), inArray(s.principals.kind, ACCOUNT_KINDS)));
  const ids = new Set(accounts.map((a) => a.id));
  return loadTable(
    db,
    consenting.filter((p) => ids.has(p)),
    now,
  );
}

const gone = () => new AppError(410, "GONE", "La stanza è scaduta o chiusa: non si può più cambiare niente.");

export const roomRoutes = new Hono<AppEnv>()
  /** Rooms this browser belongs to, newest first. */
  .get("/rooms", async (c) => {
    const session = c.get("session");
    if (!session) return c.json({ items: [] });
    const { db } = c.get("deps");
    const now = nowOf(c.get("deps"));
    const rows = await db
      .select({ room: s.rooms, role: s.roomMembers.role })
      .from(s.roomMembers)
      .innerJoin(s.rooms, eq(s.rooms.id, s.roomMembers.roomId))
      .where(and(eq(s.roomMembers.principalId, session.principalId), eq(s.roomMembers.state, "active")))
      .orderBy(sql`${s.rooms.updatedAt} desc`, asc(s.rooms.id))
      .limit(30);
    const counts = rows.length
      ? await db
          .select({ roomId: s.roomMembers.roomId, n: sql<number>`count(*)::int` })
          .from(s.roomMembers)
          .where(and(inArray(s.roomMembers.roomId, rows.map((r) => r.room.id)), eq(s.roomMembers.state, "active")))
          .groupBy(s.roomMembers.roomId)
      : [];
    const items: RoomSummary[] = rows.map(({ room, role }) => ({
      id: room.id,
      name: room.name,
      mode: room.mode,
      state: effectiveState(room, now),
      role,
      memberCount: counts.find((x) => x.roomId === room.id)?.n ?? 1,
      expiresAt: room.expiresAt.toISOString(),
    }));
    c.header("Cache-Control", "private, no-store");
    return c.json({ items });
  })
  /**
   * The creator becomes the host (spec §14.3). The invite token is returned
   * once and only its hash is stored; a replayed creation gets a fresh token.
   */
  .post("/rooms", async (c) => {
    const session = requireSession(c);
    const body = await jsonBody(c, RoomCreate);
    const deps = c.get("deps");
    await validateSettings(c, body.settings);
    await validateConstraints(deps.db, body.constraints, "constraints", session.principalId);
    let token: string | null = null;
    const result = await withIdempotency(c, session.principalId, "rooms.create", body, async () => {
      const now = nowOf(deps);
      const roomId = await deps.db.transaction(async (tx) => {
        const [room] = await tx
          .insert(s.rooms)
          .values({ hostPrincipalId: session.principalId, name: body.name, mode: body.mode, settings: body.settings, expiresAt: new Date(now.getTime() + deps.config.ROOM_TTL_HOURS * HOUR_MS), createdAt: now })
          .returning();
        await tx.insert(s.roomMembers).values({ roomId: room!.id, principalId: session.principalId, displayName: body.displayName, role: "host", constraints: body.constraints, joinedAt: now });
        token = await createInvite(tx, room!);
        return room!.id;
      });
      return { status: 201 as const, body: { roomId } };
    });
    const { roomId } = result.body;
    if (!token) {
      // Replay of the same creation: the first token was never stored, so issue a new one.
      token = await deps.db.transaction(async (tx) => {
        const { room } = await access(tx, roomId, session.principalId, true);
        await tx.update(s.roomInvites).set({ revokedAt: sql`now()` }).where(and(eq(s.roomInvites.roomId, roomId), isNull(s.roomInvites.revokedAt)));
        return createInvite(tx, room);
      });
    }
    c.header("Cache-Control", "private, no-store");
    return c.json({ room: await loadRoomView(deps.db, deps.config, roomId, session.principalId, nowOf(deps)), inviteToken: token }, 201);
  })
  /** What the visitor reads before joining (spec §14.3): no member names, nothing private. */
  .post("/rooms/invite-preview", async (c) => {
    const body = await jsonBody(c, InvitePreviewRequest);
    const { db, config } = c.get("deps");
    const now = nowOf(c.get("deps"));
    const found = await findInvite(db, body.token, now);
    if (!found) throw invalidInvite();
    const { room } = found;
    const [host] = await db.select({ name: s.roomMembers.displayName }).from(s.roomMembers).where(and(eq(s.roomMembers.roomId, room.id), eq(s.roomMembers.role, "host")));
    const [{ n } = { n: 0 }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(s.roomMembers)
      .where(and(eq(s.roomMembers.roomId, room.id), eq(s.roomMembers.state, "active")));
    const session = c.get("session");
    let memberOfRoomId: string | null = null;
    if (session) {
      const [m] = await db
        .select({ id: s.roomMembers.id })
        .from(s.roomMembers)
        .where(and(eq(s.roomMembers.roomId, room.id), eq(s.roomMembers.principalId, session.principalId), eq(s.roomMembers.state, "active")));
      if (m) memberOfRoomId = room.id;
    }
    const out: InvitePreview = {
      roomName: room.name,
      hostName: host?.name ?? "?",
      mode: room.mode,
      state: effectiveState(room, now),
      memberCount: n,
      maxMembers: config.ROOM_MAX_MEMBERS,
      expiresAt: room.expiresAt.toISOString(),
      memberOfRoomId,
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(out);
  })
  /**
   * Join with the token, a display name and explicit constraints (spec §14.3).
   * The token lets people in and nothing else: the role is always "member".
   * The same session coming back restores its membership.
   */
  .post("/rooms/join", async (c) => {
    const session = requireSession(c);
    const body = await jsonBody(c, RoomJoin);
    const deps = c.get("deps");
    const now = nowOf(deps);
    await validateConstraints(deps.db, body.constraints, "constraints", session.principalId);
    // Only an account has a taste to lend (docs/algoritmi/consigli.md §6): a guest's switch stays off.
    const useTaste = body.useTaste && hasAccount(session);
    const found = await findInvite(deps.db, body.token, now);
    if (!found) throw invalidInvite();
    const roomId = found.room.id;
    await deps.db.transaction(async (tx) => {
      const [room] = await tx.select().from(s.rooms).where(eq(s.rooms.id, roomId)).for("update");
      if (!room) throw invalidInvite();
      const [existing] = await tx.select().from(s.roomMembers).where(and(eq(s.roomMembers.roomId, roomId), eq(s.roomMembers.principalId, session.principalId)));
      if (existing?.state === "active") return;
      assertWritable(room, now);
      if (existing?.state === "removed") throw new AppError(403, "FORBIDDEN", "Sei stato tolto da questa stanza: per rientrare chiedi a chi l'ha creata.");
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(s.roomMembers)
        .where(and(eq(s.roomMembers.roomId, roomId), eq(s.roomMembers.state, "active")));
      if (n >= deps.config.ROOM_MAX_MEMBERS) throw new AppError(409, "ROOM_FULL", `La stanza è piena: al massimo ${deps.config.ROOM_MAX_MEMBERS} persone.`);
      if (existing) {
        await tx
          .update(s.roomMembers)
          .set({ state: "active", displayName: body.displayName, constraints: body.constraints, useTaste, joinedAt: now, leftAt: null, version: sql`${s.roomMembers.version} + 1` })
          .where(eq(s.roomMembers.id, existing.id));
      } else {
        await tx.insert(s.roomMembers).values({ roomId, principalId: session.principalId, displayName: body.displayName, role: "member", constraints: body.constraints, useTaste, joinedAt: now });
      }
      // The use is spent last (docs/algoritmi/condivisione.md, A.2): room links have no limit, so
      // this only counts, but a link revoked meanwhile stops the join.
      if (!(await consumeInvite(tx, "room", body.token, now))) throw invalidInvite();
      await bumpRoom(tx, roomId);
    });
    return view(c, roomId);
  })
  /** Polled every few seconds while visible (spec §14.7): ETag avoids resending the same state. */
  .get("/rooms/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const body = JSON.stringify(await loadRoomView(db, config, id, session.principalId, nowOf(c.get("deps"))));
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    return c.body(body, 200, { "content-type": "application/json; charset=utf-8" });
  })
  /** Host settings (spec §14.2): a change that matters invalidates the round in progress. */
  .patch("/rooms/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, RoomPatch);
    const deps = c.get("deps");
    if (body.settings) await validateSettings(c, body.settings);
    await deps.db.transaction(async (tx) => {
      const { room, member } = await access(tx, id, session.principalId, true);
      assertHost(member);
      assertWritable(room, nowOf(deps));
      if (room.version !== body.expectedVersion) throw versionConflict(room.version);
      const settingsChanged = body.settings !== undefined && JSON.stringify(body.settings) !== JSON.stringify(settingsOf(room));
      const modeChanged = body.mode !== undefined && body.mode !== room.mode;
      if ((settingsChanged || modeChanged) && room.activeRoundId) {
        await invalidateActiveRound(tx, room, modeChanged ? "La stanza ha cambiato modo di scegliere: il voto in corso non vale più." : "Le impostazioni della stanza sono cambiate: serve un nuovo round.");
      }
      await tx
        .update(s.rooms)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.mode !== undefined ? { mode: body.mode } : {}),
          ...(body.settings !== undefined ? { settings: body.settings } : {}),
          version: sql`${s.rooms.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(s.rooms.id, id));
    });
    return view(c, id);
  })
  .post("/rooms/:id/close", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const deps = c.get("deps");
    await deps.db.transaction(async (tx) => {
      const { room, member } = await access(tx, id, session.principalId, true);
      assertHost(member);
      if (room.state === "closed") return;
      await closeRoom(tx, room);
    });
    return view(c, id);
  })
  /**
   * Leave (own membership) or remove (host). The host leaving closes the room
   * (spec §14.2). A voter leaving during a vote invalidates the round: its
   * quorum is frozen and would never complete.
   */
  .delete("/rooms/:id/members/:memberId", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const memberId = uuidParam(c, "memberId");
    const deps = c.get("deps");
    const self = await deps.db.transaction(async (tx) => {
      const { room, member } = await access(tx, id, session.principalId, true);
      const [target] = await tx.select().from(s.roomMembers).where(and(eq(s.roomMembers.id, memberId), eq(s.roomMembers.roomId, id), eq(s.roomMembers.state, "active")));
      if (!target) throw notFound();
      const isSelf = target.id === member.id;
      if (!isSelf) assertHost(member);
      if (isSelf && member.role === "host") {
        if (room.state !== "closed") await closeRoom(tx, room);
        return true;
      }
      await tx
        .update(s.roomMembers)
        .set({ state: isSelf ? "left" : "removed", leftAt: sql`now()`, version: sql`${s.roomMembers.version} + 1` })
        .where(eq(s.roomMembers.id, target.id));
      // What they shared leaves with them; frozen rounds keep their own snapshot.
      await tx.delete(s.roomSharedItems).where(eq(s.roomSharedItems.memberId, target.id));
      await tx.delete(s.roomRecipeShares).where(eq(s.roomRecipeShares.memberId, target.id));
      await tx.delete(s.wheelPicks).where(eq(s.wheelPicks.memberId, target.id));
      if (room.activeRoundId && room.state === "voting") {
        const [included] = await tx
          .select({ id: s.roundMembers.memberId })
          .from(s.roundMembers)
          .where(and(eq(s.roundMembers.roundId, room.activeRoundId), eq(s.roundMembers.memberId, target.id)));
        if (included) {
          await invalidateActiveRound(tx, room, `${target.displayName} ${isSelf ? "è uscito dalla stanza" : "non fa più parte della stanza"}: serve un nuovo round.`);
          return isSelf;
        }
      }
      await bumpRoom(tx, id);
      return isSelf;
    });
    if (self) return c.body(null, 204);
    return view(c, id);
  })
  /** New link, old ones stop working (spec §14.7). Members already inside stay. */
  .post("/rooms/:id/invites/rotate", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const deps = c.get("deps");
    const token = await deps.db.transaction(async (tx) => {
      const { room, member } = await access(tx, id, session.principalId, true);
      assertHost(member);
      assertWritable(room, nowOf(deps));
      await tx.update(s.roomInvites).set({ revokedAt: sql`now()` }).where(and(eq(s.roomInvites.roomId, id), isNull(s.roomInvites.revokedAt)));
      const t = await createInvite(tx, room);
      await bumpRoom(tx, id);
      return t;
    });
    c.header("Cache-Control", "private, no-store");
    return c.json({ inviteToken: token }, 201);
  })
  /** Block new entries without a new link. */
  .delete("/rooms/:id/invites", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const deps = c.get("deps");
    await deps.db.transaction(async (tx) => {
      const { member } = await access(tx, id, session.principalId, true);
      assertHost(member);
      await tx.update(s.roomInvites).set({ revokedAt: sql`now()` }).where(and(eq(s.roomInvites.roomId, id), isNull(s.roomInvites.revokedAt)));
      await bumpRoom(tx, id);
    });
    return view(c, id);
  })
  /**
   * The member's own hard constraints for this room (spec §14.2). A change of
   * an included member invalidates the round or choice at once (AC-39).
   */
  .put("/rooms/:id/me/constraints", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ConstraintsPut);
    const deps = c.get("deps");
    await validateConstraints(deps.db, body.constraints, "constraints", session.principalId);
    await deps.db.transaction(async (tx) => {
      const { room, member } = await access(tx, id, session.principalId, true);
      assertWritable(room, nowOf(deps));
      await tx.update(s.roomMembers).set({ constraints: body.constraints, version: sql`${s.roomMembers.version} + 1` }).where(eq(s.roomMembers.id, member.id));
      if (room.activeRoundId && (room.state === "voting" || room.state === "chosen")) {
        const [round] = await tx.select().from(s.rounds).where(eq(s.rounds.id, room.activeRoundId));
        const included = await tx
          .select({ m: s.roomMembers })
          .from(s.roundMembers)
          .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.roundMembers.memberId))
          .where(eq(s.roundMembers.roundId, room.activeRoundId));
        if (round && included.some((x) => x.m.id === member.id)) {
          const snapshot = round.settingsSnapshot as RoundSnapshot;
          const now = aggregateConstraints(
            included.map((x) => x.m),
            snapshot.settings,
          );
          if (!sameConstraints(now, snapshot.constraints)) {
            await invalidateActiveRound(tx, room, room.state === "chosen" ? "Un vincolo alimentare è cambiato: la scelta non vale più, serve un nuovo round." : "Un vincolo alimentare è cambiato: serve un nuovo round con ricette adatte a tutti.");
            return;
          }
        }
      }
      await bumpRoom(tx, id);
    });
    return view(c, id);
  })
  /**
   * One's own «Usa i miei gusti per i suggerimenti» (docs/algoritmi/consigli.md §6, decision 6):
   * on, the member's feedback, favourites and cooking history weigh in the host's suggestions.
   * Turning it on needs an account (a guest has no saved taste); turning it off never does. It
   * touches no round: rounds keep the candidates the host chose. The room's version does not move:
   * the host's page would reshuffle at once, and say when (so, in a small room, who) changed it;
   * the next request of the suggestions reads the new choice.
   */
  .put("/rooms/:id/me/taste", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, TastePut);
    if (body.useTaste) requireAccount(c);
    const deps = c.get("deps");
    await deps.db.transaction(async (tx) => {
      const { room, member } = await access(tx, id, session.principalId, true);
      assertWritable(room, nowOf(deps));
      if (member.useTaste === body.useTaste) return;
      await tx.update(s.roomMembers).set({ useTaste: body.useTaste, version: sql`${s.roomMembers.version} + 1` }).where(eq(s.roomMembers.id, member.id));
    });
    return view(c, id);
  })
  /**
   * Copy chosen items of one's own pantry into the room (spec §10.6): only the
   * selected lots are read and copied, never the rest of the pantry. Replaces
   * what this member shared before; it counts from the next round.
   */
  .put("/rooms/:id/me/shared-items", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, SharedItemsPut);
    const deps = c.get("deps");
    const { room, member } = await access(deps.db, id, session.principalId);
    assertWritable(room, nowOf(deps));
    let copies: Array<typeof s.roomSharedItems.$inferInsert> = [];
    if (body.pantryId) {
      // Pantries are an account's: a guest can only clear what they shared before.
      requireAccount(c);
      const { lots } = await loadPantryLots(deps.db, session.principalId, body.pantryId);
      const byId = new Map(lots.map((l) => [l.lotId, l]));
      if (body.lotIds.some((l) => !byId.has(l))) throw new AppError(422, "VALIDATION_FAILED", "Una delle cose scelte non è in questa dispensa.");
      copies = body.lotIds
        .map((l) => byId.get(l)!)
        .filter((l) => l.ingredientId && l.state !== "absent")
        .map((l) => ({ roomId: id, memberId: member.id, ingredientId: l.ingredientId!, quantityState: l.state, quantity: l.quantity?.value ?? null, unit: l.quantity?.unit ?? null }));
    }
    await deps.db.transaction(async (tx) => {
      // The lots were read before: the ingredient is the one they read as now (alimenti.md §3.6).
      const eff = await holdEffectiveIngredients(tx, copies.map((x) => x.ingredientId), session.principalId);
      const items = copies.flatMap((x) => (eff.has(x.ingredientId) ? [{ ...x, ingredientId: eff.get(x.ingredientId)!.id }] : []));
      await tx.delete(s.roomSharedItems).where(eq(s.roomSharedItems.memberId, member.id));
      if (items.length) await tx.insert(s.roomSharedItems).values(items);
      await bumpRoom(tx, id);
    });
    return view(c, id);
  })
  /** Share one of one's private recipes with the room (spec §14.6): that revision only. */
  .post("/rooms/:id/recipes", async (c) => {
    // Own recipes are an account's (docs/decisions.md, «Cosa serve l'account»).
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, RecipeShareCreate);
    const deps = c.get("deps");
    const { room, member } = await access(deps.db, id, session.principalId);
    assertWritable(room, nowOf(deps));
    const [recipe] = await deps.db.select().from(s.recipes).where(eq(s.recipes.id, body.recipeId));
    const isPublic = isPublicVisibility(recipe?.visibility ?? "private") && recipe?.status === "ready";
    if (!recipe || (recipe.ownerPrincipalId !== session.principalId && !isPublic)) throw notFound();
    if (isPublic) throw new AppError(422, "VALIDATION_FAILED", "Questa ricetta è già nel catalogo di tutti: non serve condividerla.");
    if (!recipe.currentVersionId) throw notFound();
    await deps.db.transaction(async (tx) => {
      await tx.insert(s.roomRecipeShares).values({ roomId: id, memberId: member.id, recipeId: recipe.id, recipeVersionId: recipe.currentVersionId! }).onConflictDoNothing();
      await bumpRoom(tx, id);
    });
    return view(c, id, 201);
  })
  .delete("/rooms/:id/recipes/:versionId", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const versionId = uuidParam(c, "versionId");
    const deps = c.get("deps");
    const { member } = await access(deps.db, id, session.principalId);
    const deleted = await deps.db
      .delete(s.roomRecipeShares)
      .where(and(eq(s.roomRecipeShares.roomId, id), eq(s.roomRecipeShares.memberId, member.id), eq(s.roomRecipeShares.recipeVersionId, versionId)))
      .returning({ id: s.roomRecipeShares.id });
    if (deleted.length === 0) throw notFound();
    await bumpRoom(deps.db, id);
    return view(c, id);
  })
  /**
   * A recipe readable through the room (AC-43): only revisions shared, voted
   * or spun in this room, only for active members, within the source's limits.
   */
  .get("/rooms/:id/recipes/:versionId", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const versionId = uuidParam(c, "versionId");
    const { db } = c.get("deps");
    await access(db, id, session.principalId);
    if (!(await roomVersionIds(db, id)).has(versionId)) throw notFound();
    const [row] = await db
      .select({ recipeId: s.recipes.id, owner: s.recipes.ownerPrincipalId, sourceKey: s.recipeSources.key, permissions: s.recipeSources.permissions })
      .from(s.recipeVersions)
      .innerJoin(s.recipes, eq(s.recipes.id, s.recipeVersions.recipeId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(eq(s.recipeVersions.id, versionId));
    if (!row) throw notFound();
    const detail = await loadDetail(db, row.recipeId, row.owner, versionId);
    if (!detail) throw notFound();
    const perms = row.permissions as { publishInstructionsAllowed?: boolean; publishImagesAllowed?: boolean };
    const steps = row.sourceKey === "own" || perms.publishInstructionsAllowed === true;
    const images = row.sourceKey === "own" || perms.publishImagesAllowed === true;
    const isMine = row.owner === session.principalId;
    // Only this revision: no history, no edit, no favorites of somebody else.
    const out: RecipeDetail = {
      ...detail,
      isOwn: isMine,
      isFavorite: false,
      imageUrl: images ? detail.imageUrl : null,
      imageAlt: images ? detail.imageAlt : null,
      versions: detail.versions.filter((v) => v.id === versionId),
      steps: steps ? detail.steps : null,
      capabilities: { ...detail.capabilities, canEdit: false, canShowInstructions: steps, canShowImage: images, canEstimateCost: false },
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(out);
  })
  /**
   * Candidates from the room's settings (host), through the recommendation engine
   * (docs/algoritmi/consigli.md §11 step 4; docs/decisions.md «Le stanze passano dal motore»):
   * every recipe the host can open that is ready and fits the time and the search, never one that
   * someone at the table can't eat, nor one that a member who turned on «Usa i miei gusti» would not
   * cook again, nor, with a strict budget («Rigido»), one known to cost more. Then the group's
   * taste, the time of year and the main meal weigh a seeded draw, with variety and the untried
   * quota (`planRoomSuggestions`). No cut before the draw: every candidate is evaluated against the
   * shared availability and the store, then drawn (spec §13.6; appendix A.5).
   */
  .post("/rooms/:id/suggestions", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, SuggestionsRequest);
    const { db, config } = c.get("deps");
    const now = nowOf(c.get("deps"));
    const { room, member } = await access(db, id, session.principalId);
    assertHost(member);
    const settings = settingsOf(room);
    const host = room.hostPrincipalId;
    const ctx = settings.salesContextId ? await loadVisibleContext(db, config, settings.salesContextId, host, true) : null;
    // `planRoomSuggestions` keeps only the ready ones, the host's own drafts included
    // (docs/algoritmi/consigli.md §4, filter 2). The host can still pick one by hand for a round:
    // that is a choice, not a proposal.
    const rows = (await db
      .select(baseColumns)
      .from(s.recipes)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(
        and(
          ...catalogConditions(host, {
            q: body.query,
            categories: [],
            occasions: [],
            attributes: [],
            difficulty: [],
            maxTotalMinutes: settings.maxTotalMinutes,
            mine: false,
          }),
        ),
      )) as BaseRow[];
    const members = await activeMembers(db, id);
    const versionIds = rows.map((r) => r.versionId);
    const lots = lotsOf(await sharedItems(db, id, host));
    // Lines and constraints as the host reads them, who evaluates (alimenti.md §3.4, §3.6).
    const [compat, tags, produce, table, { items }] = await Promise.all([
      compatibilityData(db, versionIds, host),
      loadTags(db, versionIds),
      seasonalProduce(db, versionIds, host),
      tableOf(db, members, now),
      evaluateBatch(db, config, rows, { principalId: host, pantryId: null, lots, shared: true, ctx, people: dinersOf(settings, members.length), budget: toBudget(settings.budget), now }),
    ]);
    const { constraints: union, names } = await readConstraints(db, aggregateConstraints(members, settings), host);
    // «Rigido: non proporre niente che lo superi»: a recipe known to cost more is out (§4, filter 6);
    // an unknown cost is not «over» and stays (spec §7.5: unknown is never cheap, nor expensive).
    const overBudget = (row: BaseRow) => settings.budget?.strict === true && items.get(row.id)?.budget?.status === "over";
    const candidates = rows.filter((row) => !overBudget(row)).map((row) => {
      const own = tags.get(row.versionId) ?? [];
      const categories = own.filter((t) => t.type === "category").map((t) => t.slug);
      const compatibility = recipeCompatibility(compat.get(row.versionId)!, union, { excludedNames: names });
      return {
        id: row.id,
        category: categories[0] ?? null,
        categories,
        totalMinutes: row.totalMinutes,
        occasions: own.filter((t) => t.type === "occasion").map((t) => t.slug as Occasion),
        produce: produce.get(row.versionId) ?? [],
        dietary: compatibility.status,
        status: row.status,
        row,
        compatibility,
      };
    });
    // The room's seed (appendix A.4): reopening the suggestions finds the same ones until the
    // settings, the day or what the table told us change.
    const seed = `room:${room.id}:${createHash("sha256").update(JSON.stringify(settings)).digest("base64url").slice(0, 16)}`;
    const { picks, incompatibleCount } = planRoomSuggestions(candidates, seed, { day: zonedDate(now), table });

    const cards = await recipeCards(
      db,
      picks.map((p) => p.candidate.row.versionId),
    );
    const out: Suggestion[] = [];
    for (const { candidate } of picks) {
      const card = cards.get(candidate.row.versionId);
      const ev = items.get(candidate.id);
      if (!card || !ev) continue;
      out.push({
        recipeId: card.recipeId,
        recipeVersionId: card.recipeVersionId,
        title: card.title,
        imageUrl: card.imageUrl,
        imageAlt: card.imageAlt,
        totalMinutes: card.totalMinutes,
        difficulty: card.difficulty,
        isPublic: card.isPublic,
        compatibility: roomCompatibility(candidate.compatibility),
        extras: ev.extras.extraMax,
        estimateCents: ev.estimate?.totalCents ?? null,
      });
    }
    const response: SuggestionsResponse = { items: out, incompatibleCount };
    c.header("Cache-Control", "private, no-store");
    return c.json(response);
  })
  /**
   * Start a round (host): freeze the active members, the aggregated
   * constraints, the settings, the shared availability and 1–12 candidates
   * with their quotes (spec §14.4). The previous round becomes history.
   */
  .post("/rooms/:id/rounds", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, RoundCreate);
    const deps = c.get("deps");
    const { db, config } = deps;
    const now = nowOf(deps);
    const { room, member } = await access(db, id, session.principalId);
    assertHost(member);
    assertWritable(room, now);
    assertMode(room, "vote");
    if (room.version !== body.expectedVersion) throw versionConflict(room.version);
    const settings = await usableSettings(db, config, room);
    const host = room.hostPrincipalId;

    // Each recipe must be visible to the host or shared into this room by an active member.
    // The host's own recipes count only with an account: a guest's are hidden until sign-in.
    const recipeIds = [...new Set(body.recipeIds)];
    const ownerFilter = hasAccount(session) ? sql` or ${s.recipes.ownerPrincipalId} = ${host}` : sql``;
    const shared = await db
      .select({ recipeId: s.roomRecipeShares.recipeId, versionId: s.roomRecipeShares.recipeVersionId })
      .from(s.roomRecipeShares)
      .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.roomRecipeShares.memberId))
      .where(and(eq(s.roomRecipeShares.roomId, id), eq(s.roomMembers.state, "active"), inArray(s.roomRecipeShares.recipeId, recipeIds)));
    const visible = await db
      .select({ id: s.recipes.id, versionId: s.recipes.currentVersionId })
      .from(s.recipes)
      .where(and(inArray(s.recipes.id, recipeIds), sql`(${publicRecipeSql()}${ownerFilter})`));
    const versionOf = new Map<string, string>();
    for (const v of visible) if (v.versionId) versionOf.set(v.id, v.versionId);
    for (const sh of shared) if (!versionOf.has(sh.recipeId)) versionOf.set(sh.recipeId, sh.versionId);
    if (recipeIds.some((r) => !versionOf.has(r))) throw notFound();
    const versionIds = recipeIds.map((r) => versionOf.get(r)!);

    const members = await activeMembers(db, id);
    const union = aggregateConstraints(members, settings);
    // Frozen with the round: who joins later doesn't change its portions or quotes.
    const people = dinersOf(settings, members.length);
    // Lines and constraints as the host reads them, who evaluates (alimenti.md §3.4, §3.6).
    const [compat, cards] = await Promise.all([compatibilityData(db, versionIds, host), recipeCards(db, versionIds)]);
    const { constraints: readUnion, names } = await readConstraints(db, union, host);
    const compatibilities = versionIds.map((v) => recipeCompatibility(compat.get(v)!, readUnion, { excludedNames: names }));
    const refused = splitByDietary(versionIds.keys(), (i) => compatibilities[i]!.status).excluded.map((i) => cards.get(versionIds[i]!)!.title);
    if (refused.length) {
      throw new AppError(422, "VALIDATION_FAILED", `Non va bene per tutti: ${refused.join(", ")}. Toglila dai candidati.`, { fieldErrors: { recipeIds: refused } });
    }

    const lots = lotsOf(await sharedItems(db, id, host));
    const allowed = new Set([...(await roomVersionIds(db, id)), ...versionIds]);
    const storeName = await storeNameOf(db, config, settings.salesContextId, host);
    const summaries: Array<{ summary: CandidateSummary; quoteId: string | null }> = [];
    for (const [i, versionId] of versionIds.entries()) {
      const card = cards.get(versionId)!;
      const input = candidateInput(versionId, card.yieldKind, card.yieldValue, people);
      const ev = await evaluateRecipes(
        db,
        config,
        host,
        { recipes: [input], pantryId: null, expectedPantryVersion: null, salesContextId: settings.salesContextId, loyaltyEligibility: false, productOverrides: [], sufficiencyConfirmations: [], budget: toBudget(settings.budget), people },
        now,
        { allowedVersionIds: allowed, lots },
      );
      const quote = ev.ctx ? await storeQuote(db, host, ev, now) : null;
      const estimate = estimateOf(ev);
      summaries.push({
        quoteId: quote?.quoteId ?? null,
        summary: {
          recipeId: card.recipeId,
          recipeVersionId: versionId,
          title: card.title,
          imageUrl: card.imageUrl,
          imageAlt: card.imageAlt,
          totalMinutes: card.totalMinutes,
          difficulty: card.difficulty,
          isPublic: card.isPublic,
          compatibility: roomCompatibility(compatibilities[i]!),
          estimate,
          frozenBudgetStatus: estimate?.budgetStatus ?? null,
          input,
        },
      });
    }
    const snapshot: RoundSnapshot = { settings: { ...settings, people }, storeName, constraints: union, lots, allowedVersionIds: [...allowed], rulesVersion: RESULT_RULES_VERSION };

    await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(s.rooms).where(eq(s.rooms.id, id)).for("update");
      if (!locked) throw notFound();
      assertWritable(locked, now);
      if (locked.version !== body.expectedVersion) throw versionConflict(locked.version);
      if (locked.activeRoundId) {
        await tx.update(s.rounds).set({ status: "invalidated", invalidatedReason: "Sostituito da un nuovo round." }).where(and(eq(s.rounds.id, locked.activeRoundId), ne(s.rounds.status, "invalidated")));
      }
      const [{ max } = { max: 0 }] = await tx.select({ max: sql<number>`coalesce(max(${s.rounds.revision}), 0)::int` }).from(s.rounds).where(eq(s.rounds.roomId, id));
      const [round] = await tx.insert(s.rounds).values({ roomId: id, revision: max + 1, settingsSnapshot: snapshot, createdAt: now }).returning({ id: s.rounds.id });
      const current = await activeMembers(tx, id);
      if (current.map((m) => m.id).join() !== members.map((m) => m.id).join()) throw versionConflict(locked.version);
      await tx.insert(s.roundMembers).values(current.map((m) => ({ roundId: round!.id, memberId: m.id })));
      await tx.insert(s.roundCandidates).values(
        summaries.map(({ summary, quoteId }, position) => ({ roundId: round!.id, position, recipeId: summary.recipeId, recipeVersionId: summary.recipeVersionId, summary, quoteId })),
      );
      await tx
        .update(s.rooms)
        .set({ state: "voting", activeRoundId: round!.id, chosenCandidateId: null, notice: null, version: sql`${s.rooms.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.rooms.id, id));
    });
    return view(c, id, 201);
  })
  /**
   * Upsert of one ballot with its own version (spec §21.4): members never
   * conflict with each other; a retry with the same value succeeds without a
   * new version; a stale version for a different value is a 409.
   */
  .put("/rounds/:roundId/votes/:candidateId", async (c) => {
    const session = requireSession(c);
    const roundId = uuidParam(c, "roundId");
    const candidateId = uuidParam(c, "candidateId");
    const body = await jsonBody(c, VotePut);
    const deps = c.get("deps");
    const [round] = await deps.db.select().from(s.rounds).where(eq(s.rounds.id, roundId));
    if (!round) throw notFound();
    const { room, member } = await access(deps.db, round.roomId, session.principalId);
    const vote = await deps.db.transaction(async (tx) => {
      const [included] = await tx.select().from(s.roundMembers).where(and(eq(s.roundMembers.roundId, roundId), eq(s.roundMembers.memberId, member.id)));
      const [candidate] = await tx.select({ id: s.roundCandidates.id }).from(s.roundCandidates).where(and(eq(s.roundCandidates.id, candidateId), eq(s.roundCandidates.roundId, roundId)));
      if (!candidate) throw notFound();
      assertWritable(room, nowOf(deps));
      if (room.activeRoundId !== roundId || round.status !== "voting" || room.state !== "voting") {
        throw new AppError(409, "VERSION_CONFLICT", "Questo round è chiuso o è stato sostituito: il tuo voto non è stato registrato.", { retryable: false });
      }
      if (!included) throw new AppError(403, "FORBIDDEN", "Sei entrato durante questo round: voterai dal prossimo.");
      const [existing] = await tx
        .select()
        .from(s.votes)
        .where(and(eq(s.votes.roundId, roundId), eq(s.votes.memberId, member.id), eq(s.votes.candidateId, candidateId)))
        .for("update");
      if (!existing) {
        if (body.expectedVoteVersion !== 0) throw versionConflict(0);
        const [row] = await tx.insert(s.votes).values({ roundId, memberId: member.id, candidateId, value: body.value }).onConflictDoNothing().returning();
        if (!row) throw new AppError(409, "VERSION_CONFLICT", "Hai votato da un'altra scheda proprio ora: ricarichiamo il tuo voto.", { currentVersion: 1, retryable: true });
        return row;
      }
      if (existing.value === body.value) return existing;
      if (existing.version !== body.expectedVoteVersion) {
        throw new AppError(409, "VERSION_CONFLICT", "Il tuo voto è cambiato da un'altra scheda: ricarichiamo quello attuale.", { currentVersion: existing.version, retryable: true });
      }
      const [row] = await tx
        .update(s.votes)
        .set({ value: body.value, version: sql`${s.votes.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.votes.id, existing.id))
        .returning();
      return row!;
    });
    return c.json({ candidateId, value: vote.value, version: vote.version });
  })
  /**
   * Final choice (spec §14.6): host, round still current, candidate complete
   * and selectable. The quote is rechecked: a change answers 409
   * QUOTE_CHANGED with the new quote and nothing is chosen; a quote of
   * another candidate or round is refused (AC-41, AC-42). The choice creates
   * or extends the room's shared list.
   */
  .post("/rooms/:id/choose", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ChooseRequest);
    const deps = c.get("deps");
    const { db, config } = deps;
    const now = nowOf(deps);
    const { room, member } = await access(db, id, session.principalId);
    assertHost(member);
    // A retry after success replays the result.
    if (room.state === "chosen" && room.activeRoundId === body.roundId && room.chosenCandidateId === body.candidateId) return view(c, id);
    assertWritable(room, now);
    if (room.state !== "voting" || room.activeRoundId !== body.roundId) {
      throw new AppError(409, "VERSION_CONFLICT", "Il round è cambiato nel frattempo: guarda i risultati aggiornati.", { currentVersion: room.version, retryable: true });
    }
    if (room.version !== body.expectedVersion) throw versionConflict(room.version);
    const [round] = await db.select().from(s.rounds).where(eq(s.rounds.id, body.roundId));
    const [candidate] = await db.select().from(s.roundCandidates).where(and(eq(s.roundCandidates.id, body.candidateId), eq(s.roundCandidates.roundId, body.roundId)));
    if (!round || !candidate) throw notFound();
    const snapshot = round.settingsSnapshot as RoundSnapshot;
    const summary = candidate.summary as CandidateSummary;
    // Frozen lots, read now as the host reads the recipe lines: an ingredient merged since the round
    // started is its target (alimenti.md §3.6).
    const frozenLots = await readLots(db, snapshot.lots, room.hostPrincipalId);

    const [memberIds, candidates, votes] = await Promise.all([
      db.select({ id: s.roundMembers.memberId }).from(s.roundMembers).where(eq(s.roundMembers.roundId, round.id)),
      db.select().from(s.roundCandidates).where(eq(s.roundCandidates.roundId, round.id)),
      db.select().from(s.votes).where(eq(s.votes.roundId, round.id)),
    ]);
    const results = deriveRoundResults(
      candidates.map((x) => ({ id: x.id, position: x.position, comparableCents: (x.summary as CandidateSummary).estimate?.totalCents ?? null, totalMinutes: (x.summary as CandidateSummary).totalMinutes })),
      memberIds.map((m) => m.id),
      votes,
    );
    if (!results.find((r) => r.candidateId === candidate.id)?.selectable) {
      throw new AppError(422, "VALIDATION_FAILED", "Si può scegliere solo un accordo o un compromesso, quando hanno votato tutti.");
    }

    // Quote recheck against the frozen context of the round.
    if (snapshot.settings.salesContextId) {
      if (!body.quoteId || body.quoteId !== candidate.quoteId) {
        throw new AppError(422, "VALIDATION_FAILED", "Questa stima non appartiene a questa ricetta o a questo round.", { fieldErrors: { quoteId: ["Stima non valida per questa scelta"] } });
      }
      const ev = await evaluateRecipes(
        db,
        config,
        room.hostPrincipalId,
        {
          recipes: [summary.input],
          pantryId: null,
          expectedPantryVersion: null,
          salesContextId: snapshot.settings.salesContextId,
          loyaltyEligibility: false,
          productOverrides: [],
          sufficiencyConfirmations: [],
          budget: toBudget(snapshot.settings.budget),
          people: snapshot.settings.people,
        },
        now,
        { allowedVersionIds: new Set([...snapshot.allowedVersionIds, summary.recipeVersionId ?? ""]), lots: frozenLots },
      );
      const [prev] = await db.select({ out: s.quotes.outputSnapshot }).from(s.quotes).where(eq(s.quotes.id, candidate.quoteId));
      const previous = prev?.out as Quote | undefined;
      const newEstimate = estimateOf(ev);
      const requiresNewRound = (newEstimate?.budgetStatus ?? null) !== summary.frozenBudgetStatus;
      if (requiresNewRound || !previous || fingerprint(previous) !== fingerprint(ev.result)) {
        const quote = await storeQuote(db, room.hostPrincipalId, ev, now);
        await db
          .update(s.roundCandidates)
          .set({ quoteId: quote.quoteId, summary: { ...summary, estimate: newEstimate } })
          .where(eq(s.roundCandidates.id, candidate.id));
        const prevCents = previous?.costs.missingPurchase.totalCents ?? null;
        const curCents = ev.result.costs.missingPurchase.totalCents;
        throw new AppError(
          409,
          "QUOTE_CHANGED",
          requiresNewRound
            ? "I prezzi sono cambiati e la ricetta non rispetta più il budget come prima: serve un nuovo round."
            : "I prezzi sono cambiati da quando avete votato. Controlla il nuovo totale e conferma di nuovo.",
          { retryable: !requiresNewRound, details: { quoteId: quote.quoteId, previousCents: prevCents, currentCents: curCents, deltaCents: prevCents !== null && curCents !== null ? curCents - prevCents : null, requiresNewRound } },
        );
      }
    } else if (body.quoteId !== null) {
      throw new AppError(422, "VALIDATION_FAILED", "Questa stanza non ha un negozio: la scelta non ha una stima.", { fieldErrors: { quoteId: ["Deve essere vuoto"] } });
    }

    await addToRoomList(db, config, room, summary.input, now, {
      lots: frozenLots,
      inTx: async (tx: Tx, locked: RoomRow) => {
        if (locked.state !== "voting" || locked.activeRoundId !== body.roundId || locked.version !== body.expectedVersion) throw versionConflict(locked.version);
        assertWritable(locked, now);
        await tx.update(s.rounds).set({ status: "chosen" }).where(eq(s.rounds.id, round.id));
        await tx
          .update(s.rooms)
          .set({ state: "chosen", chosenCandidateId: candidate.id, notice: null, version: sql`${s.rooms.version} + 1`, updatedAt: sql`now()` })
          .where(eq(s.rooms.id, id));
      },
    });
    return view(c, id);
  })
  // -------------------------------------------------------------------------
  // Wheel of fortune
  // -------------------------------------------------------------------------
  /** One dish per member: a recipe they can see (a private one is shared into the room) or free text. */
  .put("/rooms/:id/wheel/pick", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, WheelPickPut);
    const deps = c.get("deps");
    const { room, member } = await access(deps.db, id, session.principalId);
    assertWritable(room, nowOf(deps));
    assertMode(room, "wheel");
    let pick: { kind: "recipe" | "text"; title: string; recipeId: string | null; recipeVersionId: string | null; shareOwn: boolean };
    if (body.kind === "text") {
      pick = { kind: "text", title: body.title, recipeId: null, recipeVersionId: null, shareOwn: false };
    } else {
      const [r] = await deps.db
        .select({ id: s.recipes.id, owner: s.recipes.ownerPrincipalId, visibility: s.recipes.visibility, status: s.recipes.status, versionId: s.recipes.currentVersionId, title: s.recipeVersions.title })
        .from(s.recipes)
        .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
        .where(eq(s.recipes.id, body.recipeId));
      const own = hasAccount(session) && r?.owner === session.principalId;
      const pub = !!r && isPublicVisibility(r.visibility) && r.status === "ready";
      let versionId = r?.versionId ?? null;
      if (r && !own && !pub) {
        const [share] = await deps.db
          .select({ v: s.roomRecipeShares.recipeVersionId })
          .from(s.roomRecipeShares)
          .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.roomRecipeShares.memberId))
          .where(and(eq(s.roomRecipeShares.roomId, id), eq(s.roomRecipeShares.recipeId, r.id), eq(s.roomMembers.state, "active")));
        versionId = share?.v ?? null;
      }
      if (!r || !versionId) throw notFound();
      pick = { kind: "recipe", title: r.title, recipeId: r.id, recipeVersionId: versionId, shareOwn: own && !pub };
    }
    await deps.db.transaction(async (tx) => {
      if (pick.shareOwn) {
        await tx.insert(s.roomRecipeShares).values({ roomId: id, memberId: member.id, recipeId: pick.recipeId!, recipeVersionId: pick.recipeVersionId! }).onConflictDoNothing();
      }
      await tx
        .insert(s.wheelPicks)
        .values({ roomId: id, memberId: member.id, kind: pick.kind, title: pick.title, recipeId: pick.recipeId, recipeVersionId: pick.recipeVersionId })
        .onConflictDoUpdate({
          target: [s.wheelPicks.roomId, s.wheelPicks.memberId],
          set: { kind: pick.kind, title: pick.title, recipeId: pick.recipeId, recipeVersionId: pick.recipeVersionId, updatedAt: sql`now()` },
        });
      await bumpRoom(tx, id);
    });
    return view(c, id);
  })
  .delete("/rooms/:id/wheel/pick", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const deps = c.get("deps");
    const { room, member } = await access(deps.db, id, session.principalId);
    assertWritable(room, nowOf(deps));
    await deps.db.transaction(async (tx) => {
      await tx.delete(s.wheelPicks).where(and(eq(s.wheelPicks.roomId, id), eq(s.wheelPicks.memberId, member.id)));
      await bumpRoom(tx, id);
    });
    return view(c, id);
  })
  /**
   * The host spins: the server draws once, with the OS random source, and
   * stores the entries and the winner. A re-spin is a new, visible draw.
   * `expectedDraws` makes a double tap or a retry harmless.
   */
  .post("/rooms/:id/wheel/draws", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, WheelDrawCreate);
    const deps = c.get("deps");
    const now = nowOf(deps);
    await deps.db.transaction(async (tx) => {
      const { room, member } = await access(tx, id, session.principalId, true);
      assertHost(member);
      assertWritable(room, now);
      assertMode(room, "wheel");
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.wheelDraws).where(eq(s.wheelDraws.roomId, id));
      if (n !== body.expectedDraws) throw new AppError(409, "VERSION_CONFLICT", "La ruota è appena stata girata: ecco il risultato.", { currentVersion: n, retryable: false });
      const picks = await tx
        .select({ pick: s.wheelPicks, name: s.roomMembers.displayName })
        .from(s.wheelPicks)
        .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.wheelPicks.memberId))
        .where(and(eq(s.wheelPicks.roomId, id), eq(s.roomMembers.state, "active")))
        .orderBy(...memberOrder);
      if (picks.length < 2) throw new AppError(422, "VALIDATION_FAILED", "Servono almeno due piatti sulla ruota.");
      if (picks.length > WHEEL_MAX_ENTRIES) throw new AppError(422, "VALIDATION_FAILED", `Al massimo ${WHEEL_MAX_ENTRIES} piatti sulla ruota.`);
      const cards = await recipeCards(tx, picks.map((p) => p.pick.recipeVersionId).filter((x): x is string => !!x));
      const entries: WheelEntry[] = picks.map(({ pick, name }) => ({
        memberId: pick.memberId,
        memberName: name,
        kind: pick.kind,
        title: pick.title,
        recipeId: pick.recipeId,
        recipeVersionId: pick.recipeVersionId,
        isPublic: pick.recipeVersionId ? (cards.get(pick.recipeVersionId)?.isPublic ?? false) : false,
      }));
      const winnerIndex = pickWheelIndex(entries.length, cryptoRandom);
      await tx.insert(s.wheelDraws).values({ roomId: id, seq: n + 1, entries, winnerIndex, drawnByMemberId: member.id, createdAt: now });
      await bumpRoom(tx, id);
    });
    return view(c, id, 201);
  })
  /** "Aggiungi alla lista" for the wheel's winner (host): the room's shared list. */
  .post("/rooms/:id/list/recipes", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, RoomListAdd);
    const deps = c.get("deps");
    const now = nowOf(deps);
    const { room, member } = await access(deps.db, id, session.principalId);
    assertHost(member);
    assertWritable(room, now);
    const [draw] = await deps.db.select().from(s.wheelDraws).where(and(eq(s.wheelDraws.id, body.drawId), eq(s.wheelDraws.roomId, id)));
    if (!draw) throw notFound();
    const winner = (draw.entries as WheelEntry[])[draw.winnerIndex];
    if (!winner?.recipeVersionId) throw new AppError(422, "VALIDATION_FAILED", "Il piatto vincente è scritto a mano: aggiungi tu le righe alla lista.");
    const card = (await recipeCards(deps.db, [winner.recipeVersionId])).get(winner.recipeVersionId);
    if (!card) throw notFound();
    const people = dinersOf(settingsOf(room), (await activeMembers(deps.db, id)).length);
    await addToRoomList(deps.db, deps.config, room, candidateInput(winner.recipeVersionId, card.yieldKind, card.yieldValue, people), now);
    return view(c, id, 201);
  })
  // -------------------------------------------------------------------------
  // Shared list (spec §15.4): members tick and add notes or manual rows;
  // structure stays with the host.
  // -------------------------------------------------------------------------
  .get("/rooms/:id/list", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    await access(db, id, session.principalId);
    const list = await loadRoomList(db, config, id);
    if (!list) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(list);
  })
  .post("/rooms/:id/list/items", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ManualItemCreate);
    const deps = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `rooms.list.items.create:${id}`, body, async () => {
      await deps.db.transaction(async (tx) => {
        const { list } = await roomListFor(tx, id, session.principalId, nowOf(deps), true);
        await tx.insert(s.shoppingItems).values({ listId: list.id, origin: "manual", name: body.name, quantityText: body.quantityText, forRecipe: body.recipeId ? await recipeOfList(tx, list.id, body.recipeId) : null, department: body.department, ...(body.checked ? takenBy(session.principalId) : {}) });
        await bumpList(tx, list.id);
      });
      return { status: 201 as const, body: (await loadRoomList(deps.db, deps.config, id))! };
    });
    return c.json(result.body, result.status);
  })
  /** Explicit state per row, never a toggle (AC-32): two members never block each other. */
  .put("/rooms/:id/list/items/:itemId/check", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const body = await jsonBody(c, ItemCheck);
    const deps = c.get("deps");
    const { list } = await roomListFor(deps.db, id, session.principalId, nowOf(deps));
    // Ticks have their own counter: they never block a note or a price on the same row (condivisione.md §10.1).
    return c.json(toItem(await settledRow(deps.db, await applyCheck(deps.db, list.id, itemId, session.principalId, body))));
  })
  /** «Spunta con il codice»: for accounts, like every barcode. The room learns the tick, never the code (codice-a-barre.md §6). */
  .post("/rooms/:id/list/scan-matches", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ScanMatchesRequest);
    const deps = c.get("deps");
    const { list } = await roomListFor(deps.db, id, session.principalId, nowOf(deps));
    c.header("Cache-Control", "private, no-store");
    return c.json(await scanMatches(deps.db, session.principalId, list, body));
  })
  /** Members: note and price paid. Host: also department, name, quantity and recipe of manual rows, and what comes off the list. */
  .patch("/rooms/:id/list/items/:itemId", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const body = await jsonBody(c, ItemPatch);
    const deps = c.get("deps");
    const { list, member } = await roomListFor(deps.db, id, session.principalId, nowOf(deps));
    const [item] = await deps.db.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.listId, list.id)));
    if (!item) throw notFound();
    const structural = body.name !== undefined || body.quantityText !== undefined || body.department !== undefined || body.recipeId !== undefined;
    if (structural && member.role !== "host") throw new AppError(403, "FORBIDDEN", "Nome, quantità, reparto e ricetta li cambia chi ha creato la stanza. Puoi aggiungere una nota.");
    if (body.removed !== undefined) assertHost(member);
    if (item.origin === "recipe" && (body.name !== undefined || body.quantityText !== undefined)) {
      throw new AppError(422, "VALIDATION_FAILED", "Le righe che vengono dalle ricette cambiano con le ricette e le dosi della lista.");
    }
    const patch = {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.quantityText !== undefined ? { quantityText: body.quantityText || null } : {}),
      ...(body.department !== undefined ? { department: body.department } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      ...(body.paidCents !== undefined ? { paidCents: body.paidCents } : {}),
      ...(body.enough ? { toCheck: false } : {}),
      ...(await forRecipePatch(deps.db, item, body.recipeId)),
      ...toBuyPatch(item, body),
    };
    if (Object.entries(patch).every(([k, v]) => (item as Record<string, unknown>)[k] === v)) return c.json(toItem(await settledRow(deps.db, item)));
    const [row] = await deps.db
      .update(s.shoppingItems)
      .set({ ...patch, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.version, body.expectedVersion), stillUnticked(body)))
      .returning();
    if (!row) throw new AppError(409, "VERSION_CONFLICT", "Qualcuno ha appena cambiato questa riga. Ricarichiamo la versione aggiornata: rifai la modifica se serve ancora.", { currentVersion: item.version, retryable: true });
    return c.json(toItem(await settledRow(deps.db, row)));
  })
  .delete("/rooms/:id/list/items/:itemId", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const deps = c.get("deps");
    await deps.db.transaction(async (tx) => {
      const { list, member } = await roomListFor(tx, id, session.principalId, nowOf(deps), true);
      assertHost(member);
      const [item] = await tx.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.listId, list.id)));
      if (!item) throw notFound();
      if (item.origin === "recipe" && item.state === "needed") throw new AppError(422, "VALIDATION_FAILED", "Questa riga viene da una ricetta della stanza.");
      await tx.delete(s.shoppingItems).where(eq(s.shoppingItems.id, itemId));
      await bumpList(tx, list.id);
    });
    return c.body(null, 204);
  })
  /**
   * Copy the shared list into one's private lists (spec §14.7), even after
   * expiry. Only what the list shows is copied: no store, pantry or quote of
   * the host, and recipes the reader cannot see keep only their title.
   */
  .post("/rooms/:id/list/copy", async (c) => {
    // The copy becomes a personal list, and personal lists need an account.
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const deps = c.get("deps");
    const { room } = await access(deps.db, id, session.principalId);
    const [list] = await deps.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.roomId, id));
    if (!list) throw notFound();
    const result = await withIdempotency(c, session.principalId, `rooms.list.copy:${id}`, { listId: list.id }, async () => {
      const [sels, items] = await Promise.all([
        deps.db.select().from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, list.id)).orderBy(asc(s.listRecipeSelections.position)),
        deps.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id)),
      ]);
      const recipeIds = sels.map((x) => x.recipeId).filter((x): x is string => !!x);
      const visible = new Set(
        recipeIds.length
          ? (
              await deps.db
                .select({ id: s.recipes.id })
                .from(s.recipes)
                .where(and(inArray(s.recipes.id, recipeIds), recipeVisibleTo(session.principalId)))
            ).map((r) => r.id)
          : [],
      );
      const ctxVisible = list.salesContextId ? await loadVisibleContext(deps.db, deps.config, list.salesContextId, session.principalId) : null;
      const newId = await deps.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(s.shoppingLists)
          .values({
            ownerPrincipalId: session.principalId,
            name: (room.name ? `Spesa di «${room.name}»` : list.name).slice(0, 160),
            salesContextId: ctxVisible ? list.salesContextId : null,
            dataMode: list.dataMode,
            coveredByPantry: list.coveredByPantry,
            computedAt: list.computedAt,
          })
          .returning({ id: s.shoppingLists.id });
        if (sels.length)
          await tx.insert(s.listRecipeSelections).values(
            sels.map((x) => {
              const ok = x.recipeId !== null && visible.has(x.recipeId);
              return { listId: created!.id, position: x.position, recipeId: ok ? x.recipeId : null, recipeVersionId: ok ? x.recipeVersionId : null, title: x.title, input: x.input };
            }),
          );
        if (items.length)
          await tx.insert(s.shoppingItems).values(
            items.map((i) =>
              i.origin === "recipe" && i.content && i.itemKey
                ? { ...recipeItemValues(created!.id, i.content as Parameters<typeof recipeItemValues>[1]), note: i.note, checked: i.checked, checkedAt: i.checkedAt, state: i.state, topUp: i.topUp, paidCents: i.paidCents, department: i.department }
                : { listId: created!.id, origin: "manual" as const, name: i.name, quantityText: i.quantityText, forRecipe: i.forRecipe, department: i.department, note: i.note, checked: i.checked, checkedAt: i.checkedAt, paidCents: i.paidCents },
            ),
          );
        return created!.id;
      });
      return { status: 201 as const, body: { listId: newId } };
    });
    return c.json(result.body, result.status);
  });

async function closeRoom(tx: Tx, room: RoomRow) {
  await tx.update(s.roomInvites).set({ revokedAt: sql`now()` }).where(and(eq(s.roomInvites.roomId, room.id), isNull(s.roomInvites.revokedAt)));
  await tx
    .update(s.rooms)
    .set({ state: "closed", closedAt: sql`now()`, version: sql`${s.rooms.version} + 1`, updatedAt: sql`now()` })
    .where(eq(s.rooms.id, room.id));
}

/** The room's list for an active member of a writable room. */
async function roomListFor(db: Database | Tx, roomId: string, principalId: string, now: Date, lock = false) {
  const { room, member } = await access(db, roomId, principalId);
  if (effectiveState(room, now) === "expired" || effectiveState(room, now) === "closed") throw gone();
  const q = db.select().from(s.shoppingLists).where(eq(s.shoppingLists.roomId, roomId));
  const [list] = lock ? await q.for("update") : await q;
  if (!list) throw notFound();
  return { room, member, list };
}
