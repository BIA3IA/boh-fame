import {
  HouseCreate,
  HouseInviteCreate,
  HouseInvitePreviewRequest,
  HouseJoin,
  HouseLeave,
  HouseMemberPatch,
  HousePatch,
  type HouseInviteCreated,
  type HouseInvitePreview,
} from "@boh/contracts";
import { schema as s } from "@boh/db";
import { zonedDate } from "@boh/domain";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { syncHouseTable } from "../calendar/table.ts";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { assertManages, houseAccess, sameName } from "../houses/access.ts";
import { loadRecipeShares } from "../houses/recipe-shares.ts";
import {
  activeMembers,
  assertHouseRoom,
  bumpHouse,
  canInvite,
  countAdmins,
  detachHousePantries,
  endMembership,
  houseSummaries,
  invalidHouseInvite,
  lastAdmin,
  loadHouseDetail,
  loadInvites,
  lockPrincipal,
  revokeNonManagerInvites,
  settingsOf,
  toInvite,
} from "../houses/service.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireAccount } from "../security/session.ts";
import { consumeInvite, inviteHash, newInviteToken, validInvite } from "../sharing/invites.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Valid links one house can have at once: enough for any real house, a bound against abuse. */
const MAX_VALID_INVITES = 20;

const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

async function findHouseInvite(db: AppEnv["Variables"]["deps"]["db"], token: string, now: Date) {
  const [row] = await db
    .select({ invite: s.houseInvites, house: s.houses, inviterName: s.houseMembers.displayName })
    .from(s.houseInvites)
    .innerJoin(s.houses, eq(s.houses.id, s.houseInvites.houseId))
    .innerJoin(s.houseMembers, eq(s.houseMembers.id, s.houseInvites.createdByMemberId))
    .where(and(eq(s.houseInvites.tokenHash, inviteHash(token)), validInvite("house", now)));
  return row ?? null;
}

/**
 * Every house route needs an account: 401 without a session, 403 for guests,
 * checked before any id is looked at (§8.1). The preview is the exception: it
 * answers everyone the same way (§5.3).
 */
export const houseRoutes = new Hono<AppEnv>()
  .get("/houses", async (c) => {
    const session = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await houseSummaries(c.get("deps").db, session.principalId), maxHouses: c.get("deps").config.HOUSES_PER_PERSON });
  })
  /** The creator is the first admin (§3.1). At most HOUSES_PER_PERSON active houses per person. */
  .post("/houses", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, HouseCreate);
    const { db, config } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, "houses.create", body, async () => {
      const now = nowOf(c);
      const houseId = await db.transaction(async (tx) => {
        await lockPrincipal(tx, session.principalId);
        await assertHouseRoom(tx, config, session.principalId);
        const [house] = await tx.insert(s.houses).values({ name: body.name, createdByPrincipalId: session.principalId, createdAt: now }).returning({ id: s.houses.id });
        await tx.insert(s.houseMembers).values({ houseId: house!.id, principalId: session.principalId, displayName: body.displayName, role: "admin", joinedAt: now });
        return house!.id;
      });
      return { status: 201 as const, body: { houseId } };
    });
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadHouseDetail(db, config, result.body.houseId, session.principalId), 201);
  })
  /** What the visitor reads before joining (§5.3): the same for everyone, nothing personal. */
  .post("/houses/invite-preview", async (c) => {
    const body = await jsonBody(c, HouseInvitePreviewRequest);
    const { db, config } = c.get("deps");
    const now = nowOf(c);
    const found = await findHouseInvite(db, body.token, now);
    if (!found) throw invalidHouseInvite();
    const session = c.get("session");
    let memberOfHouseId: string | null = null;
    if (session) {
      const [mine] = await db
        .select()
        .from(s.houseMembers)
        .where(and(eq(s.houseMembers.houseId, found.house.id), eq(s.houseMembers.principalId, session.principalId)));
      // Removed with a link made before the removal: the same answer as an invalid link (§5.3).
      if (mine?.state === "removed" && mine.removedAt && found.invite.createdAt <= mine.removedAt) throw invalidHouseInvite();
      if (mine?.state === "active") memberOfHouseId = found.house.id;
    }
    const [{ n } = { n: 0 }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(s.houseMembers)
      .where(and(eq(s.houseMembers.houseId, found.house.id), eq(s.houseMembers.state, "active")));
    const out: HouseInvitePreview = {
      houseName: found.house.name,
      inviterName: found.inviterName,
      memberCount: n,
      maxMembers: config.HOUSE_MAX_MEMBERS,
      expiresAt: found.invite.expiresAt.toISOString(),
      memberOfHouseId,
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(out);
  })
  /**
   * Join with a link (§5, A.4): lock the house, then the person, check every
   * limit, and only then spend the use. Any failure rolls back: the link keeps
   * its use. The link lets people in as members, nothing more (§8.8).
   */
  .post("/houses/join", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, HouseJoin);
    const { db, config } = c.get("deps");
    const now = nowOf(c);
    const found = await findHouseInvite(db, body.token, now);
    if (!found) throw invalidHouseInvite();
    const houseId = found.house.id;
    await db.transaction(async (tx) => {
      const [house] = await tx.select().from(s.houses).where(eq(s.houses.id, houseId)).for("update");
      if (!house) throw invalidHouseInvite();
      await lockPrincipal(tx, session.principalId);
      const [existing] = await tx
        .select()
        .from(s.houseMembers)
        .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.principalId, session.principalId)));
      // Already in: nothing to do, and the link keeps its use.
      if (existing?.state === "active") return;
      if (existing?.state === "removed" && existing.removedAt && found.invite.createdAt <= existing.removedAt) throw invalidHouseInvite();
      const members = await activeMembers(tx, houseId);
      if (members.length >= config.HOUSE_MAX_MEMBERS) {
        throw new AppError(409, "HOUSE_FULL", `La casa è piena: al massimo ${config.HOUSE_MAX_MEMBERS} persone.`);
      }
      await assertHouseRoom(tx, config, session.principalId);
      const taken = members.find((m) => sameName(m.displayName, body.displayName));
      if (taken) {
        throw new AppError(409, "NAME_TAKEN", `C'è già una ${taken.displayName} in casa: scegli un altro nome.`, { fieldErrors: { displayName: ["Nome già usato in questa casa"] } });
      }
      const used = await consumeInvite(tx, "house", body.token, now);
      if (!used) throw invalidHouseInvite();
      // Coming back is joining again as a newcomer: member, joined now, the name chosen now (§3.4, A.2).
      const values = {
        displayName: body.displayName,
        role: "member" as const,
        state: "active" as const,
        invitedByMemberId: found.invite.createdByMemberId,
        joinedAt: now,
        leftAt: null,
        removedAt: null,
      };
      if (existing) {
        await tx
          .update(s.houseMembers)
          .set({ ...values, version: sql`${s.houseMembers.version} + 1` })
          .where(eq(s.houseMembers.id, existing.id));
      } else {
        await tx.insert(s.houseMembers).values({ ...values, houseId, principalId: session.principalId });
      }
      await bumpHouse(tx, houseId);
      // At the table from today on (calendario.md §6): the open meals that follow it count one more.
      await syncHouseTable(tx, houseId, zonedDate(now));
    });
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadHouseDetail(db, config, houseId, session.principalId));
  })
  .get("/houses/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadHouseDetail(db, config, id, session.principalId));
  })
  /** Name and «Anche gli altri possono invitare»: admins only. Turning it off revokes members' links (§5.2). */
  .patch("/houses/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, HousePatch);
    const { db, config } = c.get("deps");
    await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      assertManages(a);
      // Only the keys sent change: `settings: {}` leaves the switch as it is.
      const wanted = body.settings?.membersCanInvite;
      const settings = { ...settingsOf(a.house), ...(wanted !== undefined ? { membersCanInvite: wanted } : {}) };
      const unchanged = (body.name === undefined || body.name === a.house.name) && JSON.stringify(settings) === JSON.stringify(settingsOf(a.house));
      if (unchanged) return;
      if (a.house.version !== body.expectedVersion) throw versionConflict(a.house.version);
      await tx
        .update(s.houses)
        .set({ ...(body.name !== undefined ? { name: body.name } : {}), settings, version: sql`${s.houses.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.houses.id, id));
      if (!settings.membersCanInvite) await revokeNonManagerInvites(tx, id, nowOf(c));
    });
    return c.json(await loadHouseDetail(db, config, id, session.principalId));
  })
  /** Deletes the house's pantries, lists, invites and members. Personal history stays (§6.3). */
  .delete("/houses/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      assertManages(a);
      await detachHousePantries(tx, id, null);
      await tx.delete(s.houses).where(eq(s.houses.id, id));
    });
    return c.body(null, 204);
  })
  .get("/houses/:id/invites", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const a = await houseAccess(db, id, session.principalId);
    if (!canInvite(a)) throw new AppError(403, "FORBIDDEN", "In questa casa gli inviti li crea chi la gestisce.");
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await loadInvites(db, a, nowOf(c)) });
  })
  /** One use and 7 days by default (§5.1). The token is returned once; only its hash is kept. */
  .post("/houses/:id/invites", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, HouseInviteCreate);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const token = newInviteToken();
    const out = await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      if (!canInvite(a)) throw new AppError(403, "FORBIDDEN", "In questa casa gli inviti li crea chi la gestisce.");
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(s.houseInvites)
        .where(and(eq(s.houseInvites.houseId, id), validInvite("house", now)));
      if (n >= MAX_VALID_INVITES) throw new AppError(409, "LIMIT_REACHED", `Ci sono già ${MAX_VALID_INVITES} link validi: revocane qualcuno prima di crearne altri.`);
      const [invite] = await tx
        .insert(s.houseInvites)
        .values({ houseId: id, tokenHash: inviteHash(token), createdByMemberId: a.member.id, maxUses: body.maxUses, createdAt: now, expiresAt: new Date(now.getTime() + body.expiresInDays * DAY_MS) })
        .returning();
      return toInvite(invite!, a.member.displayName, a.member.id);
    });
    c.header("Cache-Control", "private, no-store");
    const created: HouseInviteCreated = { invite: out, token };
    return c.json(created, 201);
  })
  /** Admins revoke any link; a member only the ones they made (§3.1). */
  .delete("/houses/:id/invites/:inviteId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const inviteId = uuidParam(c, "inviteId");
    const { db } = c.get("deps");
    await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      const [invite] = await tx.select().from(s.houseInvites).where(and(eq(s.houseInvites.id, inviteId), eq(s.houseInvites.houseId, id)));
      if (!invite) throw notFound();
      if (a.role !== "admin" && invite.createdByMemberId !== a.member.id) throw new AppError(403, "FORBIDDEN", "Puoi revocare solo i link che hai creato tu.");
      await tx.update(s.houseInvites).set({ revokedAt: sql`now()` }).where(and(eq(s.houseInvites.id, inviteId), isNull(s.houseInvites.revokedAt)));
    });
    return c.body(null, 204);
  })
  /**
   * Name or remove admins. Never zero admins: two admins demoting each other
   * at once are serialized by the house lock, and the second is refused (A.4).
   */
  .patch("/houses/:id/members/:memberId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const memberId = uuidParam(c, "memberId");
    const body = await jsonBody(c, HouseMemberPatch);
    const { db, config } = c.get("deps");
    await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      assertManages(a);
      const [target] = await tx
        .select()
        .from(s.houseMembers)
        .where(and(eq(s.houseMembers.id, memberId), eq(s.houseMembers.houseId, id), eq(s.houseMembers.state, "active")));
      if (!target) throw notFound();
      if (target.role === body.role) return;
      if (body.role === "member" && (await countAdmins(tx, id, target.id)) === 0) throw lastAdmin();
      await tx
        .update(s.houseMembers)
        .set({ role: body.role, version: sql`${s.houseMembers.version} + 1` })
        .where(eq(s.houseMembers.id, target.id));
      // The implicit manager names admins «come gli altri» (§3.1) and keeps managing: naming the
      // first explicit admin would otherwise demote them silently and revoke their links.
      if (a.implicitManager && body.role === "admin" && target.id !== a.member.id) {
        await tx
          .update(s.houseMembers)
          .set({ role: "admin", version: sql`${s.houseMembers.version} + 1` })
          .where(eq(s.houseMembers.id, a.member.id));
      }
      if (!settingsOf(a.house).membersCanInvite) await revokeNonManagerInvites(tx, id, nowOf(c));
      await bumpHouse(tx, id);
    });
    return c.json(await loadHouseDetail(db, config, id, session.principalId));
  })
  /** Remove someone: like leaving, without the copies; their old links stop working (§6.3). */
  .delete("/houses/:id/members/:memberId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const memberId = uuidParam(c, "memberId");
    const { db, config } = c.get("deps");
    await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      assertManages(a);
      const [target] = await tx
        .select()
        .from(s.houseMembers)
        .where(and(eq(s.houseMembers.id, memberId), eq(s.houseMembers.houseId, id), eq(s.houseMembers.state, "active")));
      if (!target) throw notFound();
      if (target.id === a.member.id) throw new AppError(422, "VALIDATION_FAILED", "Per andartene usa «Esci dalla casa».");
      if (target.role === "admin" && (await countAdmins(tx, id, target.id)) === 0) throw lastAdmin();
      await endMembership(tx, id, target, "removed", nowOf(c));
      await bumpHouse(tx, id);
    });
    return c.json(await loadHouseDetail(db, config, id, session.principalId));
  })
  /**
   * Leave (§6.2–6.3). The last admin names who manages next; the last person
   * confirms that the house goes with everything in it.
   */
  .post("/houses/:id/leave", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, HouseLeave);
    const { db } = c.get("deps");
    const deleted = await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      const others = (await activeMembers(tx, id)).filter((m) => m.id !== a.member.id);
      if (others.length === 0) {
        if (!body.deleteHouse) {
          throw new AppError(409, "LAST_MEMBER", "Sei l'ultima persona: uscendo elimini la casa con dispense, liste e calendario.", { details: { lastMember: true } });
        }
        await detachHousePantries(tx, id, null);
        await tx.delete(s.houses).where(eq(s.houses.id, id));
        return true;
      }
      const successor = body.successorMemberId ? others.find((m) => m.id === body.successorMemberId) : undefined;
      if (body.successorMemberId && !successor) throw notFound();
      const lastExplicitAdmin = a.member.role === "admin" && others.every((m) => m.role !== "admin");
      if (lastExplicitAdmin && !successor) throw lastAdmin();
      if (successor && successor.role !== "admin" && (lastExplicitAdmin || a.implicitManager)) {
        await tx
          .update(s.houseMembers)
          .set({ role: "admin", version: sql`${s.houseMembers.version} + 1` })
          .where(eq(s.houseMembers.id, successor.id));
      }
      await endMembership(tx, id, a.member, "left", nowOf(c));
      await bumpHouse(tx, id);
      return false;
    });
    return c.json({ deleted });
  })
  /** The private recipes shared with the house, for every member (condivisione.md §4). */
  .get("/houses/:id/recipe-shares", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const a = await houseAccess(db, id, session.principalId);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await loadRecipeShares(db, a) });
  })
  /**
   * «Condividi con Casa Milano»: only one's own recipe; anyone else's answers 404 like a recipe
   * that does not exist (§12). Sharing twice changes nothing. The house row is locked as leaving
   * locks it, so a share never outlives the membership of who made it.
   */
  .put("/houses/:id/recipe-shares/:recipeId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const recipeId = uuidParam(c, "recipeId");
    const { db } = c.get("deps");
    const share = await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      const [own] = await tx
        .select({ id: s.recipes.id })
        .from(s.recipes)
        .where(and(eq(s.recipes.id, recipeId), eq(s.recipes.ownerPrincipalId, session.principalId)));
      if (!own) throw notFound();
      await tx.insert(s.houseRecipeShares).values({ houseId: id, recipeId, sharedByMemberId: a.member.id }).onConflictDoNothing();
      const [row] = await loadRecipeShares(tx, a, recipeId);
      return row!;
    });
    return c.json(share);
  })
  /** Take a share back: who shared it, or who manages the house; another member gets 403 (§12). */
  .delete("/houses/:id/recipe-shares/:recipeId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const recipeId = uuidParam(c, "recipeId");
    const { db } = c.get("deps");
    await db.transaction(async (tx) => {
      const a = await houseAccess(tx, id, session.principalId, true);
      const [share] = await tx
        .select()
        .from(s.houseRecipeShares)
        .where(and(eq(s.houseRecipeShares.houseId, id), eq(s.houseRecipeShares.recipeId, recipeId)));
      if (!share) throw notFound();
      if (share.sharedByMemberId !== a.member.id) assertManages(a, "Può togliere la condivisione solo chi l'ha fatta, o chi gestisce la casa.");
      await tx.delete(s.houseRecipeShares).where(and(eq(s.houseRecipeShares.houseId, id), eq(s.houseRecipeShares.recipeId, recipeId)));
    });
    return c.body(null, 204);
  });
