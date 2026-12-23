import { QuoteRecipeInput, RoomConstraints, RoomSettings, type RoomState } from "@boh/contracts";
import { effectiveIngredients, loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { isPublicVisibility } from "@boh/contracts";
import { planRecalculation, unionConstraints, type EngineLot, type RoomConstraintSet } from "@boh/domain";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Config } from "../config.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { Deps } from "../http/env.ts";
import { applyPlan, assertFoodsUnchanged, computeProposal, existingOf, FOODS_CHANGED, foodsNow, listContext, recipeItemValues, writeSelections } from "../lists/service.ts";
import type { RoomEvaluation } from "../pricing/quote-service.ts";
import { dec, loadVisibleContext } from "../pricing/visibility.ts";
import { inviteHash, newInviteToken, validInvite } from "../sharing/invites.ts";

type Db = Database | Tx;
export type RoomRow = typeof s.rooms.$inferSelect;
export type MemberRow = typeof s.roomMembers.$inferSelect;
export type RecipeInput = z.output<typeof QuoteRecipeInput>;

export const nowOf = (deps: Deps) => deps.now?.() ?? new Date();

/** Stable member order everywhere (list, progress, wheel slices): host first, then by arrival. */
export const memberOrder = [sql`case when ${s.roomMembers.role} = 'host' then 0 else 1 end`, asc(s.roomMembers.joinedAt), asc(s.roomMembers.id)] as const;

/** `expired` is derived, never stored: a closed room stays closed (spec §14.4). */
export function effectiveState(room: Pick<RoomRow, "state" | "expiresAt">, now: Date): RoomState {
  if (room.state === "closed") return "closed";
  if (room.expiresAt.getTime() <= now.getTime()) return "expired";
  return room.state;
}

export const settingsOf = (room: Pick<RoomRow, "settings">): RoomSettings => RoomSettings.parse(room.settings);

/** The settings to work out costs with: a store the room may no longer use counts as no store. */
export async function usableSettings(db: Db, config: Config, room: RoomRow): Promise<RoomSettings> {
  const settings = settingsOf(room);
  if (!settings.salesContextId || (await loadVisibleContext(db, config, settings.salesContextId, room.hostPrincipalId, true))) return settings;
  return { ...settings, salesContextId: null };
}

/** Diners: the host's number, or (null) as many as the room's active members, at least 1. */
export const dinersOf = (settings: RoomSettings, activeMemberCount: number): number => settings.people ?? Math.min(50, Math.max(1, activeMemberCount));
export const constraintsOf = (member: Pick<MemberRow, "constraints">): RoomConstraints => RoomConstraints.parse(member.constraints);

/**
 * The room and the caller's active membership, or 404: a stranger, a member
 * who left or was removed and a malformed id all look the same (AC-49).
 */
export async function access(db: Db, roomId: string, principalId: string, lock = false): Promise<{ room: RoomRow; member: MemberRow }> {
  const q = db.select().from(s.rooms).where(eq(s.rooms.id, roomId));
  const [room] = lock ? await q.for("update") : await q;
  if (!room) throw notFound();
  const [member] = await db
    .select()
    .from(s.roomMembers)
    .where(and(eq(s.roomMembers.roomId, roomId), eq(s.roomMembers.principalId, principalId), eq(s.roomMembers.state, "active")));
  if (!member) throw notFound();
  return { room, member };
}

/** After expiry or closing the room is read-only (spec §14.7, AC-44). */
export function assertWritable(room: RoomRow, now: Date) {
  const state = effectiveState(room, now);
  if (state === "expired") throw new AppError(410, "GONE", "La stanza è scaduta: puoi ancora rileggerla, ma non si può più cambiare niente.");
  if (state === "closed") throw new AppError(410, "GONE", "La stanza è chiusa: puoi ancora rileggerla, ma non si può più cambiare niente.");
}

/** The role comes from the membership row, never from the invite or the browser (spec §21.6). */
export function assertHost(member: MemberRow) {
  if (member.role !== "host") throw new AppError(403, "FORBIDDEN", "Questa azione spetta a chi ha creato la stanza.");
}

export function assertMode(room: RoomRow, mode: RoomRow["mode"]) {
  if (room.mode !== mode)
    throw new AppError(409, "VERSION_CONFLICT", mode === "wheel" ? "La stanza ora vota: la ruota non è attiva." : "La stanza ora gioca con la ruota: il voto non è attivo.", {
      currentVersion: room.version,
      retryable: true,
    });
}

// ---------------------------------------------------------------------------
// Invites (spec §14.3, §23.2)
// ---------------------------------------------------------------------------

/**
 * Room links use the shared invite model (docs/algoritmi/condivisione.md §5.4)
 * with values that change nothing: no use limit, made by the host, expiring
 * with the room.
 */
export async function createInvite(tx: Db, room: Pick<RoomRow, "id" | "expiresAt" | "hostPrincipalId">): Promise<string> {
  const token = newInviteToken();
  const [host] = await tx
    .select({ id: s.roomMembers.id })
    .from(s.roomMembers)
    .where(and(eq(s.roomMembers.roomId, room.id), eq(s.roomMembers.principalId, room.hostPrincipalId)));
  await tx.insert(s.roomInvites).values({ roomId: room.id, tokenHash: inviteHash(token), expiresAt: room.expiresAt, createdByMemberId: host?.id ?? null });
  return token;
}

export async function findInvite(db: Db, token: string, now: Date) {
  const [row] = await db
    .select({ invite: s.roomInvites, room: s.rooms })
    .from(s.roomInvites)
    .innerJoin(s.rooms, eq(s.rooms.id, s.roomInvites.roomId))
    .where(and(eq(s.roomInvites.tokenHash, inviteHash(token)), validInvite("room", now)));
  return row ?? null;
}

export const invalidInvite = () => new AppError(404, "NOT_FOUND", "Questo invito non vale più: chiedi un link nuovo a chi ha creato la stanza.");

// ---------------------------------------------------------------------------
// Members, constraints and shared availability
// ---------------------------------------------------------------------------

export async function activeMembers(db: Db, roomId: string): Promise<MemberRow[]> {
  return db
    .select()
    .from(s.roomMembers)
    .where(and(eq(s.roomMembers.roomId, roomId), eq(s.roomMembers.state, "active")))
    .orderBy(...memberOrder);
}

/** Union of the members' hard constraints and the represented diners' (spec §14.2). */
export function aggregateConstraints(members: ReadonlyArray<Pick<MemberRow, "constraints">>, settings: RoomSettings): RoomConstraintSet {
  return unionConstraints([...members.map(constraintsOf), settings.representedGuestConstraints]);
}

export type SharedItemRow = {
  id: string;
  memberId: string;
  ingredientId: string;
  name: string;
  quantityState: "known" | "present_unknown" | "absent" | "check_expiry";
  quantity: string | null;
  unit: "mg" | "g" | "kg" | "ml" | "cl" | "l" | "piece" | null;
  createdAt: Date;
};

/**
 * What active members explicitly copied in: never anything else from their pantries. Each item
 * is the ingredient it reads as for `principalId` (the viewer, or the host who evaluates): a
 * merged one as its target; one of another member's private ingredients is left out
 * (alimenti.md §3.4, §3.6).
 */
export async function sharedItems(db: Db, roomId: string, principalId: string | null): Promise<SharedItemRow[]> {
  const eff = effectiveIngredients(principalId);
  const rows = await db
    .select({
      id: s.roomSharedItems.id,
      memberId: s.roomSharedItems.memberId,
      ingredientId: eff.id,
      name: eff.canonicalName,
      quantityState: s.roomSharedItems.quantityState,
      quantity: s.roomSharedItems.quantity,
      unit: s.roomSharedItems.unit,
      createdAt: s.roomSharedItems.createdAt,
    })
    .from(s.roomSharedItems)
    .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.roomSharedItems.memberId))
    .innerJoin(eff, eq(eff.sourceId, s.roomSharedItems.ingredientId))
    .where(and(eq(s.roomSharedItems.roomId, roomId), eq(s.roomMembers.state, "active")))
    .orderBy(asc(eff.canonicalName), asc(s.roomSharedItems.id));
  return rows.map((r) => ({ ...r, quantity: dec(r.quantity) }));
}

/** Lots kept from before (a round's snapshot) as `principalId` reads them now; unknown ones are dropped. */
export async function readLots(db: Db, lots: EngineLot[], principalId: string): Promise<EngineLot[]> {
  const eff = await loadEffectiveIngredients(db, lots.map((l) => l.ingredientId), principalId);
  return lots.filter((l) => eff.has(l.ingredientId)).map((l) => ({ ...l, ingredientId: eff.get(l.ingredientId)!.id }));
}

export const lotsOf = (items: ReadonlyArray<SharedItemRow>): EngineLot[] =>
  items.map((i) => ({
    lotId: i.id,
    ingredientId: i.ingredientId,
    state: i.quantityState,
    quantity: i.quantity !== null && i.unit ? { value: i.quantity, unit: i.unit } : null,
    expiresOn: null,
    createdAt: i.createdAt.toISOString(),
  }));

// ---------------------------------------------------------------------------
// Recipes readable through the room (spec §14.6, AC-43)
// ---------------------------------------------------------------------------

/**
 * Revisions a member may read inside the room: those shared by active members,
 * the candidates of its rounds and the recipes on its wheel. Nothing else of
 * anybody's private catalog.
 */
export async function roomVersionIds(db: Db, roomId: string): Promise<Set<string>> {
  const [shares, candidates, picks, draws] = await Promise.all([
    db
      .select({ v: s.roomRecipeShares.recipeVersionId })
      .from(s.roomRecipeShares)
      .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.roomRecipeShares.memberId))
      .where(and(eq(s.roomRecipeShares.roomId, roomId), eq(s.roomMembers.state, "active"))),
    db
      .select({ v: s.roundCandidates.recipeVersionId })
      .from(s.roundCandidates)
      .innerJoin(s.rounds, eq(s.rounds.id, s.roundCandidates.roundId))
      .where(eq(s.rounds.roomId, roomId)),
    db
      .select({ v: s.wheelPicks.recipeVersionId })
      .from(s.wheelPicks)
      .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.wheelPicks.memberId))
      .where(and(eq(s.wheelPicks.roomId, roomId), eq(s.roomMembers.state, "active"))),
    db.select({ entries: s.wheelDraws.entries }).from(s.wheelDraws).where(eq(s.wheelDraws.roomId, roomId)),
  ]);
  const out = new Set<string>();
  for (const r of [...shares, ...candidates, ...picks]) if (r.v) out.add(r.v);
  for (const d of draws) for (const e of d.entries as Array<{ recipeVersionId: string | null }>) if (e.recipeVersionId) out.add(e.recipeVersionId);
  return out;
}

/** A room evaluates as its host (spec §14.3): the shared items as the host reads them. */
export async function roomEvaluation(db: Db, roomId: string, hostPrincipalId: string, lots?: EngineLot[]): Promise<RoomEvaluation> {
  return { allowedVersionIds: await roomVersionIds(db, roomId), lots: lots ?? lotsOf(await sharedItems(db, roomId, hostPrincipalId)) };
}

/** Cards of some revisions: title, time, image only when the source allows it (never rehosted). */
export async function recipeCards(db: Db, versionIds: string[]) {
  const out = new Map<
    string,
    { recipeId: string; recipeVersionId: string; title: string; imageUrl: string | null; imageAlt: string | null; totalMinutes: number | null; difficulty: "very_easy" | "easy" | "medium" | "hard" | "unknown"; isPublic: boolean; ownerPrincipalId: string | null; yieldKind: string; yieldValue: string | null }
  >();
  if (versionIds.length === 0) return out;
  const rows = await db
    .select({
      recipeId: s.recipes.id,
      versionId: s.recipeVersions.id,
      title: s.recipeVersions.title,
      imageUrl: s.recipeVersions.imageUrl,
      imageAlt: s.recipeVersions.imageAlt,
      totalMinutes: s.recipeVersions.totalMinutes,
      difficulty: s.recipeVersions.difficulty,
      visibility: s.recipes.visibility,
      status: s.recipes.status,
      owner: s.recipes.ownerPrincipalId,
      sourceKey: s.recipeSources.key,
      permissions: s.recipeSources.permissions,
      yieldKind: s.recipeVersions.yieldKind,
      yieldValue: s.recipeVersions.yieldValue,
    })
    .from(s.recipeVersions)
    .innerJoin(s.recipes, eq(s.recipes.id, s.recipeVersions.recipeId))
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    .where(inArray(s.recipeVersions.id, versionIds));
  for (const r of rows) {
    const images = r.sourceKey === "own" || (r.permissions as { publishImagesAllowed?: boolean }).publishImagesAllowed === true;
    out.set(r.versionId, {
      recipeId: r.recipeId,
      recipeVersionId: r.versionId,
      title: r.title,
      imageUrl: images ? r.imageUrl : null,
      imageAlt: images ? r.imageAlt : null,
      totalMinutes: r.totalMinutes,
      difficulty: r.difficulty,
      isPublic: isPublicVisibility(r.visibility) && r.status === "ready",
      ownerPrincipalId: r.owner,
      yieldKind: r.yieldKind,
      yieldValue: dec(r.yieldValue),
    });
  }
  return out;
}

export { compatibilityData } from "../dietary/service.ts";

/**
 * The constraints as `principalId` (who evaluates) reads them, and the names of the excluded
 * ingredients, to recognise them in unrecognised recipe lines too. A merged ingredient is
 * excluded as its target, which is what recipe lines read as (alimenti.md §3.6). Another
 * member's private ingredient keeps its id and has no name here: lines using it read as
 * unrecognised for `principalId`, so the recipe is «da controllare», never «compatible».
 */
export async function readConstraints(db: Db, constraints: RoomConstraintSet, principalId: string | null): Promise<{ constraints: RoomConstraintSet; names: Array<{ id: string; name: string }> }> {
  const eff = await loadEffectiveIngredients(db, constraints.excludedIngredientIds, principalId);
  const excludedIngredientIds = [...new Set(constraints.excludedIngredientIds.map((id) => eff.get(id)?.id ?? id))].sort();
  const names: Array<{ id: string; name: string }> = [];
  for (const i of eff.values()) if (!names.some((n) => n.id === i.id)) names.push({ id: i.id, name: i.canonicalName });
  return { constraints: { ...constraints, excludedIngredientIds }, names };
}

/** Portions follow the room's diners when the recipe's yield is in people (never pieces → people). */
export function candidateInput(recipeVersionId: string, yieldKind: string, yieldValue: string | null, people: number): RecipeInput {
  const scalable = yieldKind === "servings" && yieldValue !== null;
  return QuoteRecipeInput.parse({ recipeVersionId, targetYield: scalable ? { kind: "servings", value: String(people) } : null });
}

// ---------------------------------------------------------------------------
// Rounds
// ---------------------------------------------------------------------------

/**
 * The current round stops counting (spec §14.4): its votes stay as history,
 * the room goes back to the lobby with a plain explanation for everyone.
 */
export async function invalidateActiveRound(tx: Tx, room: RoomRow, reason: string) {
  if (!room.activeRoundId) return false;
  await tx
    .update(s.rounds)
    .set({ status: "invalidated", invalidatedReason: reason })
    .where(and(eq(s.rounds.id, room.activeRoundId), sql`${s.rounds.status} <> 'invalidated'`));
  await tx
    .update(s.rooms)
    .set({ state: "lobby", activeRoundId: null, chosenCandidateId: null, notice: reason, version: sql`${s.rooms.version} + 1`, updatedAt: sql`now()` })
    .where(eq(s.rooms.id, room.id));
  return true;
}

export const bumpRoom = (tx: Db, roomId: string) =>
  tx.update(s.rooms).set({ version: sql`${s.rooms.version} + 1`, updatedAt: sql`now()` }).where(eq(s.rooms.id, roomId));

// ---------------------------------------------------------------------------
// Shared list (spec §14.6, §15.4)
// ---------------------------------------------------------------------------

/**
 * Add a recipe to the room's list: one list per room, owned by the host,
 * priced in the room's store with the shared availability only. A second
 * recipe re-plans the list on its current rows, so ticks and manual rows stay.
 * `inTx` runs first in the write transaction, with the room locked.
 */
export async function addToRoomList(
  db: Database,
  config: Config,
  room: RoomRow,
  input: RecipeInput,
  now: Date,
  options: { lots?: EngineLot[]; inTx?: (tx: Tx, room: RoomRow) => Promise<void> } = {},
): Promise<string> {
  const settings = await usableSettings(db, config, room);
  const [existing] = await db.select({ id: s.shoppingLists.id }).from(s.shoppingLists).where(eq(s.shoppingLists.roomId, room.id));
  const previous = existing
    ? await db.select().from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, existing.id)).orderBy(asc(s.listRecipeSelections.position))
    : [];
  const already = previous.some((p) => p.recipeVersionId === input.recipeVersionId);
  const recipes = already ? previous.map((p) => QuoteRecipeInput.parse(p.input)) : [...previous.map((p) => QuoteRecipeInput.parse(p.input)), input];
  const evaluation = await roomEvaluation(db, room.id, room.hostPrincipalId, options.lots);
  const allowed = new Set([...evaluation.allowedVersionIds, input.recipeVersionId, ...previous.map((p) => p.recipeVersionId).filter((x): x is string => !!x)]);
  const { proposal } = await computeProposal(
    db,
    config,
    room.hostPrincipalId,
    { recipes, pantryId: null, salesContextId: settings.salesContextId, loyaltyEligibility: false, sufficiencyConfirmations: [], houseId: null },
    now,
    { allowedVersionIds: allowed, lots: evaluation.lots },
  );

  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(s.rooms).where(eq(s.rooms.id, room.id)).for("update");
    if (!locked) throw notFound();
    if (options.inTx) await options.inTx(tx, locked);
    const [list] = await tx.select().from(s.shoppingLists).where(eq(s.shoppingLists.roomId, room.id)).for("update");
    if (!list) {
      const [created] = await tx
        .insert(s.shoppingLists)
        .values({ ownerPrincipalId: room.hostPrincipalId, roomId: room.id, name: (room.name ? `Spesa di «${room.name}»` : "Spesa della stanza").slice(0, 160), ...listContext(proposal, now) })
        .returning({ id: s.shoppingLists.id });
      await writeSelections(tx, created!.id, proposal);
      if (proposal.items.length) await tx.insert(s.shoppingItems).values(proposal.items.map((i) => recipeItemValues(created!.id, i)));
      await bumpRoom(tx, room.id);
      return created!.id;
    }
    if (existing?.id !== list.id) throw new AppError(409, "VERSION_CONFLICT", "La lista della stanza è cambiata proprio ora. Riprova.", { retryable: true, currentVersion: list.version });
    if (already) return list.id;
    const items = await tx.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id));
    // With the version of the room, the one its host sends: with any other the client tries again by itself.
    await assertFoodsUnchanged(tx, proposal, items, locked.version, FOODS_CHANGED);
    await applyPlan(tx, list.id, planRecalculation(items.map((i) => existingOf(i)), proposal.items, { foods: await foodsNow(tx, items, proposal) }).ops);
    await writeSelections(tx, list.id, proposal);
    await tx
      .update(s.shoppingLists)
      .set({ ...listContext(proposal, now), version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
      .where(eq(s.shoppingLists.id, list.id));
    await bumpRoom(tx, room.id);
    return list.id;
  });
}
