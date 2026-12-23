import type { CandidateEstimate, Compatibility, RoomRecipeCard, RoomSettings, RoomView, RoundView, WheelEntryView } from "@boh/contracts";
import { loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { deriveRoundResults, isEmptyConstraints, memberProgress, type EngineLot, type RoomConstraintSet } from "@boh/domain";
import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Config } from "../config.ts";
import { loadVisibleContext } from "../pricing/visibility.ts";
import { access, activeMembers, aggregateConstraints, constraintsOf, dinersOf, effectiveState, memberOrder, recipeCards, sharedItems, usableSettings, type RecipeInput } from "./service.ts";

type Db = Database | Tx;

/** Frozen inputs of a round (spec §14.4). */
export interface RoundSnapshot {
  /** `people` resolved when the round started: later joins don't change a frozen round. */
  settings: RoomSettings & { people: number };
  storeName: string | null;
  constraints: RoomConstraintSet;
  lots: EngineLot[];
  allowedVersionIds: string[];
  rulesVersion: string;
}

/** Card and estimate of a candidate, frozen at the start of the round (the estimate moves with a recheck). */
export interface CandidateSummary extends RoomRecipeCard {
  compatibility: Compatibility;
  estimate: CandidateEstimate | null;
  /** Budget compliance at the start: a change requires a new round (spec §14.6). */
  frozenBudgetStatus: CandidateEstimate["budgetStatus"];
  input: RecipeInput;
}

export type WheelEntry = Omit<WheelEntryView, "isPublic"> & { isPublic: boolean };

export async function storeNameOf(db: Db, config: Config, salesContextId: string | null, hostPrincipalId: string): Promise<string | null> {
  if (!salesContextId) return null;
  const ctx = await loadVisibleContext(db, config, salesContextId, hostPrincipalId, true);
  return ctx ? (ctx.store?.name ?? ctx.ctx.area ?? null) : null;
}

/**
 * Everything one member may see of a room (spec §20.7 GET /rooms/:id): its
 * own constraints in full, other people's never; aggregates for the host;
 * counts of votes, never who voted what.
 */
export async function loadRoomView(db: Db, config: Config, roomId: string, principalId: string, now: Date): Promise<RoomView> {
  const { room, member: me } = await access(db, roomId, principalId);
  const settings = await usableSettings(db, config, room);
  const isHost = me.role === "host";
  const members = await activeMembers(db, roomId);
  const nameOf = new Map(members.map((m) => [m.id, m.displayName]));

  const [items, shares, picks, draws, invites, round, listRow, storeName] = await Promise.all([
    sharedItems(db, roomId, principalId),
    db
      .select({ memberId: s.roomRecipeShares.memberId, versionId: s.roomRecipeShares.recipeVersionId })
      .from(s.roomRecipeShares)
      .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.roomRecipeShares.memberId))
      .where(and(eq(s.roomRecipeShares.roomId, roomId), eq(s.roomMembers.state, "active")))
      .orderBy(asc(s.roomRecipeShares.createdAt)),
    db
      .select({ pick: s.wheelPicks })
      .from(s.wheelPicks)
      .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.wheelPicks.memberId))
      .where(and(eq(s.wheelPicks.roomId, roomId), eq(s.roomMembers.state, "active")))
      .orderBy(...memberOrder),
    db.select().from(s.wheelDraws).where(eq(s.wheelDraws.roomId, roomId)).orderBy(desc(s.wheelDraws.seq)).limit(20),
    db
      .select({ id: s.roomInvites.id })
      .from(s.roomInvites)
      .where(and(eq(s.roomInvites.roomId, roomId), isNull(s.roomInvites.revokedAt), gt(s.roomInvites.expiresAt, now)))
      .limit(1),
    room.activeRoundId ? loadRound(db, room.activeRoundId, me.id, nameOf) : Promise.resolve(null),
    db.select({ id: s.shoppingLists.id }).from(s.shoppingLists).where(eq(s.shoppingLists.roomId, roomId)),
    storeNameOf(db, config, settings.salesContextId, room.hostPrincipalId),
  ]);

  const drawnVersions = [...new Set(draws.flatMap((d) => (d.entries as WheelEntry[]).map((e) => e.recipeVersionId).filter((x): x is string => !!x)))];
  const liveVersions = new Set(
    drawnVersions.length
      ? (await db.select({ id: s.recipeVersions.id }).from(s.recipeVersions).where(inArray(s.recipeVersions.id, drawnVersions))).map((r) => r.id)
      : [],
  );
  const cards = await recipeCards(db, [...new Set([...shares.map((x) => x.versionId), ...picks.map((p) => p.pick.recipeVersionId).filter((x): x is string => !!x)])]);

  // Availability shared by members, summed per ingredient only when the units agree.
  const availability = new Map<string, { ingredientId: string; name: string; quantity: { value: string; unit: string } | null; unknownQuantity: boolean }>();
  for (const it of items) {
    if (it.quantityState === "absent") continue;
    const known = it.quantityState === "known" && it.quantity !== null && it.unit !== null;
    const prev = availability.get(it.ingredientId);
    if (!prev) {
      availability.set(it.ingredientId, { ingredientId: it.ingredientId, name: it.name, quantity: known ? { value: it.quantity!, unit: it.unit! } : null, unknownQuantity: !known });
    } else if (known && prev.quantity && prev.quantity.unit === it.unit && !prev.unknownQuantity) {
      prev.quantity = { value: addDecimal(prev.quantity.value, it.quantity!), unit: it.unit! };
    } else {
      prev.quantity = null;
      prev.unknownQuantity = true;
    }
  }

  let constraintsSummary: RoomView["constraintsSummary"] = null;
  if (isHost) {
    const union = aggregateConstraints(members, settings);
    // As the host reads them: a merged ingredient by its target, once; another member's private
    // one is not named (alimenti.md §3.4, §3.6).
    const names: Array<{ id: string; name: string }> = [];
    for (const i of (await loadEffectiveIngredients(db, union.excludedIngredientIds, principalId)).values()) {
      if (!names.some((n) => n.id === i.id)) names.push({ id: i.id, name: i.canonicalName });
    }
    constraintsSummary = {
      diet: union.diet,
      excluded: names.sort((a, b) => a.name.localeCompare(b.name, "it")),
      allergens: union.allergens ?? [],
      membersWithConstraints: members.filter((m) => !isEmptyConstraints(constraintsOf(m))).length,
    };
  }

  // Names for the ingredients this viewer already knows about: their own
  // exclusions and, for the host, the represented diners'. Nothing else.
  const knownIds = [...new Set([...constraintsOf(me).excludedIngredientIds, ...(isHost ? settings.representedGuestConstraints.excludedIngredientIds : [])])];
  const ingredientNames: Record<string, string> = {};
  // Keyed by the id the constraint holds; a merged one is named as its target (alimenti.md §3.6).
  for (const [id, i] of await loadEffectiveIngredients(db, knownIds, principalId)) ingredientNames[id] = i.canonicalName;

  let chosen: RoomView["chosen"] = null;
  if (room.chosenCandidateId) {
    const [c] = await db.select().from(s.roundCandidates).where(eq(s.roundCandidates.id, room.chosenCandidateId));
    if (c) chosen = { ...cardOf(c.summary as CandidateSummary, c.recipeVersionId !== null), candidateId: c.id };
  }

  let list: RoomView["list"] = null;
  if (listRow[0]) {
    const [rows, sels] = await Promise.all([
      db.select({ checked: s.shoppingItems.checked, state: s.shoppingItems.state }).from(s.shoppingItems).where(eq(s.shoppingItems.listId, listRow[0].id)),
      db.select({ title: s.listRecipeSelections.title }).from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, listRow[0].id)).orderBy(asc(s.listRecipeSelections.position)),
    ]);
    const live = rows.filter((r) => r.state === "needed");
    list = { id: listRow[0].id, itemCount: live.length, checkedCount: live.filter((r) => r.checked).length, recipeTitles: sels.map((x) => x.title) };
  }

  const roundMemberIds = round ? new Set(round.memberIds) : null;
  return {
    id: room.id,
    name: room.name,
    mode: room.mode,
    state: effectiveState(room, now),
    version: room.version,
    createdAt: room.createdAt.toISOString(),
    expiresAt: room.expiresAt.toISOString(),
    maxMembers: config.ROOM_MAX_MEMBERS,
    me: {
      memberId: me.id,
      role: me.role,
      displayName: me.displayName,
      constraints: constraintsOf(me),
      useTaste: me.useTaste,
      sharedItems: items
        .filter((i) => i.memberId === me.id)
        .map((i) => ({ id: i.id, ingredientId: i.ingredientId, name: i.name, state: i.quantityState, quantity: i.quantity !== null && i.unit ? { value: i.quantity, unit: i.unit } : null })),
    },
    members: members.map((m) => ({
      id: m.id,
      displayName: m.displayName,
      role: m.role,
      isMe: m.id === me.id,
      waiting: room.state === "voting" && roundMemberIds !== null && !roundMemberIds.has(m.id),
      joinedAt: m.joinedAt.toISOString(),
    })),
    settings: {
      people: dinersOf(settings, members.length),
      peopleFixed: settings.people !== null,
      maxTotalMinutes: settings.maxTotalMinutes,
      salesContextId: settings.salesContextId,
      storeName,
      budget: settings.budget,
      representedGuestConstraints: isHost ? settings.representedGuestConstraints : null,
    },
    constraintsSummary,
    ingredientNames,
    sharedAvailability: [...availability.values()].map((a) => ({ ...a, quantity: a.quantity as RoomView["sharedAvailability"][number]["quantity"] })),
    sharedRecipes: shares
      .map((x) => {
        const card = cards.get(x.versionId);
        return card ? { ...publicCard(card), mine: x.memberId === me.id } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null),
    inviteActive: invites.length > 0,
    round: round?.view ?? null,
    notice: room.notice,
    chosen,
    wheel: {
      picks: picks.map(({ pick }) => ({
        memberId: pick.memberId,
        memberName: nameOf.get(pick.memberId) ?? "?",
        kind: pick.kind,
        title: pick.title,
        recipeId: pick.recipeId,
        recipeVersionId: pick.recipeVersionId,
        isPublic: pick.recipeVersionId ? (cards.get(pick.recipeVersionId)?.isPublic ?? false) : false,
        isMine: pick.memberId === me.id,
      })),
      draws: draws.map((d) => ({ id: d.id, seq: d.seq, entries: (d.entries as WheelEntry[]).map((e) => liveEntry(e, liveVersions)), winnerIndex: d.winnerIndex, createdAt: d.createdAt.toISOString() })),
    },
    list,
  };
}

const publicCard = (c: { recipeId: string; recipeVersionId: string; title: string; imageUrl: string | null; imageAlt: string | null; totalMinutes: number | null; difficulty: RoomRecipeCard["difficulty"]; isPublic: boolean }): RoomRecipeCard => ({
  recipeId: c.recipeId,
  recipeVersionId: c.recipeVersionId,
  title: c.title,
  imageUrl: c.imageUrl,
  imageAlt: c.imageAlt,
  totalMinutes: c.totalMinutes,
  difficulty: c.difficulty,
  isPublic: c.isPublic,
});

/**
 * The card a candidate saved. When its recipe has been deleted since (the reference became
 * null), the saved title stays, without a link that would 404.
 */
const cardOf = (sum: CandidateSummary, live: boolean): RoomRecipeCard => ({
  recipeId: live ? sum.recipeId : null,
  recipeVersionId: live ? sum.recipeVersionId : null,
  title: sum.title,
  imageUrl: live ? sum.imageUrl : null,
  imageAlt: live ? sum.imageAlt : null,
  totalMinutes: sum.totalMinutes,
  difficulty: sum.difficulty,
  isPublic: live && sum.isPublic,
});

/** A past draw keeps its slices; one whose recipe is gone becomes a plain title. */
function liveEntry(e: WheelEntry, liveVersions: Set<string>): WheelEntry {
  if (e.kind !== "recipe" || (e.recipeVersionId && liveVersions.has(e.recipeVersionId))) return e;
  return { ...e, kind: "text", recipeId: null, recipeVersionId: null, isPublic: false };
}

async function loadRound(db: Db, roundId: string, myMemberId: string, nameOf: Map<string, string>): Promise<{ view: RoundView; memberIds: string[] } | null> {
  const [round] = await db.select().from(s.rounds).where(eq(s.rounds.id, roundId));
  if (!round) return null;
  const [memberRows, candidates, votes] = await Promise.all([
    db
      .select({ memberId: s.roundMembers.memberId, name: s.roomMembers.displayName, joinedAt: s.roomMembers.joinedAt })
      .from(s.roundMembers)
      .innerJoin(s.roomMembers, eq(s.roomMembers.id, s.roundMembers.memberId))
      .where(eq(s.roundMembers.roundId, roundId))
      .orderBy(...memberOrder),
    db.select().from(s.roundCandidates).where(eq(s.roundCandidates.roundId, roundId)).orderBy(asc(s.roundCandidates.position)),
    db.select().from(s.votes).where(eq(s.votes.roundId, roundId)),
  ]);
  const memberIds = memberRows.map((m) => m.memberId);
  const snapshot = round.settingsSnapshot as RoundSnapshot;
  const summaries = candidates.map((c) => ({ c, sum: c.summary as CandidateSummary }));
  const results = deriveRoundResults(
    summaries.map(({ c, sum }) => ({
      id: c.id,
      position: c.position,
      comparableCents: sum.estimate?.totalCents ?? null,
      totalMinutes: sum.totalMinutes,
    })),
    memberIds,
    votes.map((v) => ({ memberId: v.memberId, candidateId: v.candidateId, value: v.value })),
  );
  const resultOf = new Map(results.map((r) => [r.candidateId, r]));
  const progress = memberProgress(
    memberIds,
    candidates.map((c) => c.id),
    votes.map((v) => ({ memberId: v.memberId, candidateId: v.candidateId, value: v.value })),
  );
  const view: RoundView = {
    id: round.id,
    revision: round.revision,
    status: round.status,
    createdAt: round.createdAt.toISOString(),
    meIncluded: memberIds.includes(myMemberId),
    snapshot: {
      people: snapshot.settings.people,
      storeName: snapshot.storeName,
      budget: snapshot.settings.budget,
      maxTotalMinutes: snapshot.settings.maxTotalMinutes,
      rulesVersion: snapshot.rulesVersion,
      sharedItemCount: snapshot.lots.length,
    },
    candidates: summaries.map(({ c, sum }) => {
      const mine = votes.find((v) => v.candidateId === c.id && v.memberId === myMemberId);
      const r = resultOf.get(c.id)!;
      return {
        ...cardOf(sum, c.recipeVersionId !== null),
        id: c.id,
        position: c.position,
        compatibility: sum.compatibility,
        estimate: sum.estimate,
        quoteId: c.quoteId,
        myVote: mine ? { value: mine.value, version: mine.version } : null,
        result: { outcome: r.outcome, yes: r.yes, maybe: r.maybe, no: r.no, missing: r.missing, selectable: r.selectable, rank: r.rank },
      };
    }),
    progress: progress.map((p) => ({ ...p, displayName: memberRows.find((m) => m.memberId === p.memberId)?.name ?? nameOf.get(p.memberId) ?? "?" })),
  };
  return { view, memberIds };
}

/** Exact sum of two decimal strings with up to 6 decimals, no floats. */
function addDecimal(a: string, b: string): string {
  const scale = 1_000_000n;
  const toInt = (v: string) => {
    const [i, f = ""] = v.split(".");
    return BigInt(i!) * scale + BigInt((f + "000000").slice(0, 6));
  };
  const sum = toInt(a) + toInt(b);
  const int = sum / scale;
  const frac = (sum % scale).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${int}.${frac}` : `${int}`;
}
