import { HouseSettings, type HouseDetail, type HouseInvite, type HouseSummary } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { zonedDate } from "@boh/domain";
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Config } from "../config.ts";
import { PANTRY_LEFT_HOUSE } from "../calendar/pantry.ts";
import { syncHouseTable } from "../calendar/table.ts";
import { AppError } from "../http/errors.ts";
import { validInvite } from "../sharing/invites.ts";
import { houseAccess, implicitManagerId, type HouseAccess, type HouseMemberRow } from "./access.ts";
import { undecidedByHouse, unreadByHouse } from "../calendar/comments.ts";
import { holdInOrder } from "../transaction.ts";

type Db = Database | Tx;

export const settingsOf = (house: { settings: unknown }): HouseSettings => HouseSettings.parse(house.settings);

export const canInvite = (a: HouseAccess) => a.role === "admin" || settingsOf(a.house).membersCanInvite;

/** Every list a person's own lists computed with a pantry of this house loses it (§6.2). */
/** A list brought into a house lost a pantry that is not of that house (§7.4). */
export const PANTRY_NOT_IN_HOUSE = "pantry_not_in_house";

export async function activeMembers(db: Db, houseId: string): Promise<HouseMemberRow[]> {
  return db
    .select()
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.state, "active")))
    .orderBy(asc(s.houseMembers.joinedAt), asc(s.houseMembers.id));
}

export async function loadHouseDetail(db: Db, config: Config, houseId: string, principalId: string): Promise<HouseDetail> {
  const a = await houseAccess(db, houseId, principalId);
  const inviter = alias(s.houseMembers, "inviter");
  const rows = await db
    .select({ m: s.houseMembers, invitedByName: inviter.displayName })
    .from(s.houseMembers)
    .leftJoin(inviter, eq(inviter.id, s.houseMembers.invitedByMemberId))
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.state, "active")))
    .orderBy(asc(s.houseMembers.joinedAt), asc(s.houseMembers.id));
  const implicit = await implicitManagerId(db, houseId);
  return {
    id: a.house.id,
    name: a.house.name,
    settings: settingsOf(a.house),
    version: a.house.version,
    createdAt: a.house.createdAt.toISOString(),
    maxMembers: config.HOUSE_MAX_MEMBERS,
    me: { memberId: a.member.id, displayName: a.member.displayName, role: a.role, implicitManager: a.implicitManager, canInvite: canInvite(a) },
    members: rows.map(({ m, invitedByName }) => ({
      id: m.id,
      displayName: m.displayName,
      role: m.role,
      manages: m.role === "admin" || m.id === implicit,
      joinedAt: m.joinedAt.toISOString(),
      invitedByName,
      isMe: m.principalId === principalId,
    })),
  };
}

/** What a reader may do with a pantry or a list depends on who they are in its house. */
export interface Reader {
  principalId: string;
  /** Houses the reader is in, with the name and whether they manage it. */
  houses: Map<string, { name: string; manages: boolean }>;
}

export async function readerOf(db: Db, principalId: string): Promise<Reader> {
  const houses = await houseSummaries(db, principalId);
  return { principalId, houses: new Map(houses.map((h) => [h.id, { name: h.name, manages: h.role === "admin" }])) };
}

export async function houseSummaries(db: Db, principalId: string): Promise<HouseSummary[]> {
  const rows = await db
    .select({ house: s.houses, member: s.houseMembers })
    .from(s.houseMembers)
    .innerJoin(s.houses, eq(s.houses.id, s.houseMembers.houseId))
    .where(and(eq(s.houseMembers.principalId, principalId), eq(s.houseMembers.state, "active")))
    .orderBy(asc(s.houseMembers.joinedAt), asc(s.houses.id));
  if (rows.length === 0) return [];
  const counts = await db
    .select({ houseId: s.houseMembers.houseId, n: sql<number>`count(*)::int` })
    .from(s.houseMembers)
    .where(and(inArray(s.houseMembers.houseId, rows.map((r) => r.house.id)), eq(s.houseMembers.state, "active")))
    .groupBy(s.houseMembers.houseId);
  const now = new Date();
  const unread = await unreadByHouse(db, principalId, zonedDate(now));
  const undecided = await undecidedByHouse(db, principalId, rows.map((r) => r.house.id), now);
  const out: HouseSummary[] = [];
  for (const { house, member } of rows) {
    const manages = member.role === "admin" || (await implicitManagerId(db, house.id)) === member.id;
    out.push({
      id: house.id,
      name: house.name,
      role: manages ? "admin" : "member",
      memberCount: counts.find((c) => c.houseId === house.id)?.n ?? 1,
      newCalendarComments: unread.get(house.id) ?? 0,
      mealsToDecide: undecided.get(house.id)?.total ?? 0,
      firstToDecide: undecided.get(house.id)?.first ?? null,
    });
  }
  return out;
}

export async function loadInvites(db: Db, a: HouseAccess, now: Date): Promise<HouseInvite[]> {
  const creator = alias(s.houseMembers, "creator");
  const rows = await db
    .select({ invite: s.houseInvites, createdByName: creator.displayName })
    .from(s.houseInvites)
    .innerJoin(creator, eq(creator.id, s.houseInvites.createdByMemberId))
    .where(
      and(
        eq(s.houseInvites.houseId, a.house.id),
        validInvite("house", now),
        // A member who may invite sees only their own links (§12, «Leggere gli inviti attivi»).
        a.role === "admin" ? undefined : eq(s.houseInvites.createdByMemberId, a.member.id),
      ),
    )
    .orderBy(asc(s.houseInvites.createdAt), asc(s.houseInvites.id));
  return rows.map(({ invite, createdByName }) => toInvite(invite, createdByName, a.member.id));
}

export function toInvite(invite: typeof s.houseInvites.$inferSelect, createdByName: string, myMemberId: string): HouseInvite {
  return {
    id: invite.id,
    createdByName,
    createdAt: invite.createdAt.toISOString(),
    expiresAt: invite.expiresAt.toISOString(),
    maxUses: invite.maxUses,
    usesLeft: Math.max(0, invite.maxUses - invite.uses),
    mine: invite.createdByMemberId === myMemberId,
  };
}

/** Lock the person's row: two joins or creations at once never pass the per-person limit (A.4, step 2). */
export async function lockPrincipal(tx: Tx, principalId: string) {
  await tx.select({ id: s.principals.id }).from(s.principals).where(eq(s.principals.id, principalId)).for("update");
}

export async function assertHouseRoom(tx: Tx, config: Config, principalId: string, exceptHouseId: string | null = null) {
  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(s.houseMembers)
    .where(
      and(
        eq(s.houseMembers.principalId, principalId),
        eq(s.houseMembers.state, "active"),
        exceptHouseId ? ne(s.houseMembers.houseId, exceptHouseId) : undefined,
      ),
    );
  if (n >= config.HOUSES_PER_PERSON) {
    throw new AppError(409, "HOUSE_LIMIT", `Sei già in ${config.HOUSES_PER_PERSON} case: per entrare in un'altra esci prima da una.`);
  }
}

const revoke = (tx: Tx, where: ReturnType<typeof and>) =>
  tx.update(s.houseInvites).set({ revokedAt: sql`now()` }).where(and(isNull(s.houseInvites.revokedAt), where));

/** When a member leaves or is removed, their links stop working (§5.2). */
export const revokeInvitesOf = (tx: Tx, memberId: string) => revoke(tx, eq(s.houseInvites.createdByMemberId, memberId));

/**
 * With «Anche gli altri possono invitare» off, only those who manage the house
 * keep valid links: called when the switch goes off and after a role change (§5.2).
 */
export async function revokeNonManagerInvites(tx: Tx, houseId: string, now: Date) {
  const implicit = await implicitManagerId(tx, houseId);
  const nonManagers = tx
    .select({ id: s.houseMembers.id })
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.role, "member"), implicit ? ne(s.houseMembers.id, implicit) : undefined));
  await revoke(tx, and(eq(s.houseInvites.houseId, houseId), gt(s.houseInvites.expiresAt, now), inArray(s.houseInvites.createdByMemberId, nonManagers)));
}

/**
 * A person's own lists computed with a pantry of this house lose it, with a
 * note, so the next recalculation does not fail (§6.2). With no principal:
 * everyone's lists (the house is being deleted).
 */
async function detachHousePantries(tx: Tx, houseId: string, principalId: string | null) {
  const housePantries = tx.select({ id: s.pantries.id }).from(s.pantries).where(eq(s.pantries.houseId, houseId));
  await tx
    .update(s.shoppingLists)
    .set({ pantryId: null, notice: PANTRY_LEFT_HOUSE, version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
    .where(
      and(
        isNotNull(s.shoppingLists.ownerPrincipalId),
        principalId ? eq(s.shoppingLists.ownerPrincipalId, principalId) : undefined,
        inArray(s.shoppingLists.pantryId, housePantries),
      ),
    );
}

/**
 * The same for the personal calendars that took from a pantry of this house (calendario.md §9.2):
 * they say «Scegli una dispensa» until another is chosen. The caller holds them already.
 */
async function detachCalendarPantries(tx: Tx, houseId: string, principalId: string | null) {
  await tx
    .update(s.calendars)
    .set({ pantryId: null, notice: PANTRY_LEFT_HOUSE, version: sql`${s.calendars.version} + 1`, updatedAt: sql`now()` })
    .where(
      and(
        isNotNull(s.calendars.ownerPrincipalId),
        principalId ? eq(s.calendars.ownerPrincipalId, principalId) : undefined,
        inArray(s.calendars.pantryId, tx.select({ id: s.pantries.id }).from(s.pantries).where(eq(s.pantries.houseId, houseId))),
      ),
    );
}

/**
 * The house with its calendar, pantries, lists and members. The caller holds the house's row; the
 * rest is taken here before anything changes, in the one order (A.4): left to the cascade, the
 * lists would come before the pantry that somebody putting the shopping away already holds.
 */
export async function deleteHouse(tx: Tx, houseId: string) {
  const ofHouse = sql`house_id = ${houseId}::uuid`;
  await holdInOrder(tx, {
    calendars: sql`${ofHouse} or pantry_id in (select id from pantries where ${ofHouse})`,
    pantries: ofHouse,
    shopping_lists: sql`${ofHouse} or pantry_id in (select id from pantries where ${ofHouse})`,
  });
  await detachCalendarPantries(tx, houseId, null);
  await detachHousePantries(tx, houseId, null);
  await tx.delete(s.houses).where(eq(s.houses.id, houseId));
}

/** Leaving and being removed share the same effects; only the state differs (§6.2, §6.3). */
export async function endMembership(tx: Tx, houseId: string, member: HouseMemberRow, state: "left" | "removed", now: Date) {
  await tx
    .update(s.houseMembers)
    .set(
      state === "left"
        ? { state, leftAt: now, version: sql`${s.houseMembers.version} + 1` }
        : { state, removedAt: now, version: sql`${s.houseMembers.version} + 1` },
    )
    .where(eq(s.houseMembers.id, member.id));
  await revokeInvitesOf(tx, member.id);
  // Their recipes stop being shared with the house: calendar and lists keep the saved title with
  // «ricetta non più condivisa» (§6.2). The row stays `left`/`removed`, so the cascade alone wouldn't.
  await tx.delete(s.houseRecipeShares).where(eq(s.houseRecipeShares.sharedByMemberId, member.id));
  // From the day after, they are no longer at the table: the open meals that follow it recount (calendario.md §6).
  const today = zonedDate(now);
  // The house's calendar and their own, together and by id: the second one may lose its pantry (A.4).
  const mine = member.principalId ? sql` or owner_principal_id = ${member.principalId}::uuid` : sql``;
  await holdInOrder(tx, { calendars: sql`house_id = ${houseId}::uuid${mine}` });
  await syncHouseTable(tx, houseId, today);
  if (member.principalId) await detachCalendarPantries(tx, houseId, member.principalId);
  // Lists after the calendar (A.4).
  await detachHousePantries(tx, houseId, member.principalId);
  // Their «Non ci sono» after that day means nothing any more, and coming back is joining anew:
  // the row is reused, so an old absence would hide them from a dinner they never said no to.
  // Deleted under the calendar's lock, taken above (A.4).
  await tx
    .delete(s.mealAbsences)
    .where(
      and(
        eq(s.mealAbsences.houseMemberId, member.id),
        inArray(s.mealAbsences.mealId, tx.select({ id: s.meals.id }).from(s.meals).where(sql`${s.meals.date} > ${today}::date`)),
      ),
    );
}

export const bumpHouse = (tx: Tx, houseId: string) =>
  tx.update(s.houses).set({ version: sql`${s.houses.version} + 1`, updatedAt: sql`now()` }).where(eq(s.houses.id, houseId));

export async function countAdmins(tx: Db, houseId: string, exceptMemberId: string | null = null): Promise<number> {
  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(s.houseMembers)
    .where(
      and(
        eq(s.houseMembers.houseId, houseId),
        eq(s.houseMembers.state, "active"),
        eq(s.houseMembers.role, "admin"),
        exceptMemberId ? ne(s.houseMembers.id, exceptMemberId) : undefined,
      ),
    );
  return n;
}

export const lastAdmin = () =>
  new AppError(409, "LAST_ADMIN", "Resteresti senza nessuno che gestisce la casa: prima nomina un'altra persona.", { details: { needsSuccessor: true } });

export const invalidHouseInvite = () => new AppError(404, "NOT_FOUND", "Questo invito non vale più: chiedi un link nuovo a chi ti ha invitato.");
