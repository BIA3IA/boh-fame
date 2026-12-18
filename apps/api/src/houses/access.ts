import { schema as s, type Database, type Tx } from "@boh/db";
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { AppError, notFound } from "../http/errors.ts";

/**
 * The shared access rules of houses (docs/algoritmi/condivisione.md §8 and
 * appendice A.1). Every query of pantries and lists goes through one filter:
 * the row is mine, or it belongs to a house I am an active member of.
 */

type Db = Database | Tx;
export type HouseRow = typeof s.houses.$inferSelect;
export type HouseMemberRow = typeof s.houseMembers.$inferSelect;

/** Houses where the principal is an active member, as a subquery. */
export const activeHouseIds = (principalId: string) =>
  sql`(select ${s.houseMembers.houseId} from ${s.houseMembers} where ${s.houseMembers.principalId} = ${principalId} and ${s.houseMembers.state} = 'active')`;

/** «Posso vedere questa dispensa»: mine, or of a house I am in. */
export const pantryVisible = (principalId: string): SQL =>
  or(eq(s.pantries.ownerPrincipalId, principalId), inArray(s.pantries.houseId, activeHouseIds(principalId)))!;

/**
 * «Posso vedere questa lista»: mine or of a house I am in, and never a room's
 * list (the host would otherwise see and change it as their own).
 */
export const listVisible = (principalId: string): SQL =>
  and(isNull(s.shoppingLists.roomId), or(eq(s.shoppingLists.ownerPrincipalId, principalId), inArray(s.shoppingLists.houseId, activeHouseIds(principalId))))!;

export interface HouseAccess {
  house: HouseRow;
  member: HouseMemberRow;
  /** Effective role: «admin» also for the implicit manager. */
  role: "admin" | "member";
  /** Manages only because the house has no active admin and this is its earliest member (§3.1). */
  implicitManager: boolean;
}

/**
 * The earliest active member of a house without any active admin: they manage
 * it. Nobody promotes them; it is computed on every check (§3.1, A.1).
 */
export async function implicitManagerId(db: Db, houseId: string): Promise<string | null> {
  const [admin] = await db
    .select({ id: s.houseMembers.id })
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.state, "active"), eq(s.houseMembers.role, "admin")))
    .limit(1);
  if (admin) return null;
  const [first] = await db
    .select({ id: s.houseMembers.id })
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.state, "active")))
    .orderBy(asc(s.houseMembers.joinedAt), asc(s.houseMembers.id))
    .limit(1);
  return first?.id ?? null;
}

/**
 * The house and the caller's active membership with its effective role, or
 * 404: a stranger, an ex member, a removed member and a malformed id all get
 * the same answer (§8.3). With `lock` the house row is locked first (A.4).
 */
export async function houseAccess(db: Db, houseId: string, principalId: string, lock = false): Promise<HouseAccess> {
  const q = db.select().from(s.houses).where(eq(s.houses.id, houseId));
  const [house] = lock ? await q.for("update") : await q;
  if (!house) throw notFound();
  const [member] = await db
    .select()
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.principalId, principalId), eq(s.houseMembers.state, "active")));
  if (!member) throw notFound();
  if (member.role === "admin") return { house, member, role: "admin", implicitManager: false };
  const implicit = (await implicitManagerId(db, houseId)) === member.id;
  return { house, member, role: implicit ? "admin" : "member", implicitManager: implicit };
}

/** Roles come from the membership, never from the browser. A member already sees the house: 403, not 404 (§8.5). */
export function assertManages(a: HouseAccess, message = "Questa azione spetta a chi gestisce la casa.") {
  if (a.role !== "admin") throw new AppError(403, "FORBIDDEN", message);
}

/** Names compare without case and accents: «Giulia» and «giulià» are the same person in a house. */
export function sameName(a: string, b: string): boolean {
  const norm = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").trim().toLocaleLowerCase("it");
  return norm(a) === norm(b);
}
