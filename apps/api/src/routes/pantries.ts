import { createHash } from "node:crypto";
import {
  DeclaredAllergens,
  ExpirySuggestionsRequest,
  InventoryEventCreate,
  type InventoryEventApply,
  type LotLastEvent,
  type LotStateSnapshot,
  MoveToHouse,
  PantryCreate,
  PantryLotCreate,
  PantryLotOpen,
  PantryLotPatch,
  PantryLotStillGood,
  PantryPatch,
  ShelfLife,
  type ExpirySuggestion,
  type InventoryEventResult,
  type PantryDetail,
  type PantryLot,
  type PantrySummary,
  type PurchaseAdjustment,
  type Quantity,
  openFoodFactsAttribution,
} from "@boh/contracts";
import { effectiveIngredients, holdEffectiveIngredients, ingredientOrMergedInto, loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { D, defaultStorageFor, fromBase, isLotExpired, parseBarcode, suggestExpiry, toBase, toDecimalString, zonedDate } from "@boh/domain";
import { and, asc, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { labelAllergens } from "../barcodes/service.ts";
import { LOT_SPLIT_ACTION } from "../catalog/merge.ts";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { dec } from "../pricing/visibility.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireAccount } from "../security/session.ts";
import { houseAccess, pantryVisible } from "../houses/access.ts";
import { readerOf, type Reader } from "../houses/service.ts";
import { houseNames } from "../lists/service.ts";
import { holdInOrder, inTransaction } from "../transaction.ts";

type PantryRow = typeof s.pantries.$inferSelect;
type LotRow = typeof s.pantryLots.$inferSelect;

const toSummary = (p: PantryRow, reader: Reader): PantrySummary => {
  const house = p.houseId ? reader.houses.get(p.houseId) : undefined;
  return {
    id: p.id,
    name: p.name,
    owner: p.houseId ? { kind: "house", houseId: p.houseId, houseName: house?.name ?? "" } : { kind: "me" },
    canDelete: p.houseId ? !!house && (house.manages || p.createdByPrincipalId === reader.principalId) : p.ownerPrincipalId === reader.principalId,
    version: p.version,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
};

/**
 * Every query goes through the shared filter: the pantry is mine or of a house
 * I am in (docs/algoritmi/condivisione.md §8.4). Knowing a UUID grants nothing (AC-49).
 */
const owned = (principalId: string, id: string) => and(eq(s.pantries.id, id), pantryVisible(principalId));

export async function pantrySummaries(db: Database | Tx, principalId: string, where: SQL | undefined): Promise<PantrySummary[]> {
  const reader = await readerOf(db, principalId);
  const rows = await db.select().from(s.pantries).where(and(where, pantryVisible(principalId))).orderBy(asc(s.pantries.createdAt), asc(s.pantries.id));
  return rows.map((p) => toSummary(p, reader));
}

function toLot(l: LotRow, ingredientName: string, today: string, lastEvent: LotLastEvent | null): PantryLot {
  return {
    id: l.id,
    ingredient: { id: l.ingredientId, name: ingredientName },
    quantityState: l.quantityState,
    quantity: l.quantity !== null && l.unit ? { value: dec(l.quantity), unit: l.unit } : null,
    storage: l.storage,
    openedOn: l.openedOn,
    expiresOn: l.expiresOn,
    // A date written without a source (e.g. by the previous release) reads as "user" (frigo.md A.1).
    expirySource: l.expiresOn !== null ? (l.expirySource ?? "user") : null,
    packageQuantity: l.packageQuantity !== null && l.unit ? { value: dec(l.packageQuantity), unit: l.unit } : null,
    expired: isLotExpired(l, today),
    note: l.note,
    // Written in a way we no longer read: it may say anything, so «da controllare».
    declaredAllergens: DeclaredAllergens.nullable().catch({ contains: [], mayContain: [], incomplete: true }).parse(l.declaredAllergens),
    allergensAttribution: l.declaredAllergens && l.gtin ? openFoodFactsAttribution(l.gtin) : null,
    lastEvent,
    version: l.version,
    createdAt: l.createdAt.toISOString(),
    updatedAt: l.updatedAt.toISOString(),
  };
}

/** Convert a package quantity to the lot's unit, rejecting incompatible dimensions. */
function packageInLotUnit(pkg: Quantity | null | undefined, lotUnit: LotRow["unit"]): string | null {
  if (!pkg || !lotUnit) return null;
  if (pkg.unit === lotUnit) return pkg.value;
  const a = toBase(pkg);
  const b = toBase({ value: "1", unit: lotUnit });
  if (a.dimension !== b.dimension) {
    throw new AppError(422, "VALIDATION_FAILED", "L'unità della confezione non si confronta con quella della scorta.", {
      fieldErrors: { packageQuantity: ["Unità diversa da quella della scorta"] },
    });
  }
  return toDecimalString(a.value.div(b.value));
}

export async function loadPantryDetail(db: Database | Tx, principalId: string, id: string, now: Date): Promise<PantryDetail | null> {
  const [pantry] = await db.select().from(s.pantries).where(owned(principalId, id));
  if (!pantry) return null;
  // A lot shows the ingredient it reads as: a merged one as its target; one of another house
  // member's private ingredients is not shown (alimenti.md §3.4, §3.6).
  const eff = effectiveIngredients(principalId);
  const rows = await db
    .select({ lot: s.pantryLots, ingredientId: eff.id, name: eff.canonicalName })
    .from(s.pantryLots)
    .innerJoin(eff, eq(eff.sourceId, s.pantryLots.ingredientId))
    .where(eq(s.pantryLots.pantryId, id))
    .orderBy(asc(eff.canonicalName), asc(s.pantryLots.createdAt), asc(s.pantryLots.id));
  const today = zonedDate(now);
  const last = await lastLotEvents(db, pantry, principalId, rows.map((r) => r.lot));
  return { ...toSummary(pantry, await readerOf(db, principalId)), lots: rows.map((r) => toLot({ ...r.lot, ingredientId: r.ingredientId }, r.name, today, last.get(r.lot.id) ?? null)) };
}

/** What a «Finito» or «Buttato» did to one lot, kept in the event's result (frigo.md §4.3). */
interface TouchedLot {
  lotId: string;
  ingredientId: string;
  before: LotStateSnapshot;
  after: LotStateSnapshot;
  /** The lot's version right after the event: the event is "the latest" only while it still matches. */
  version: number;
  /** Discarded only: the part thrown away (null when the whole lot of unknown quantity went). */
  discarded?: Quantity | null;
  partial?: boolean;
  reason?: string | null;
}
interface StoredResult {
  notSubtracted: InventoryEventResult["notSubtracted"];
  lots?: TouchedLot[];
  /** A purchase: the lot each line went into, in order (frigo.md §4.1). */
  purchased?: Array<{ lotId: string; ingredientId: string; before: LotStateSnapshot | null; after: LotStateSnapshot }>;
  /** A purchase from a shopping list: which list and rows, and the request's hash for a replay. */
  fromList?: { listId: string; itemIds: string[]; alreadyAdded: string[]; requestHash: string };
}

const RECENT_EVENTS = 200;

/**
 * The last «Finito» or «Buttato» of each lot, shown while the lot is still as
 * the event left it (same version). Names come from the house, never from the
 * account: only for a house pantry, and only the name used in that house.
 * Only the newest RECENT_EVENTS are read: an older finished lot shows a plain «Finito».
 */
async function lastLotEvents(db: Database | Tx, pantry: PantryRow, principalId: string, lots: LotRow[]): Promise<Map<string, LotLastEvent>> {
  const out = new Map<string, LotLastEvent>();
  if (lots.length === 0) return out;
  const version = new Map(lots.map((l) => [l.id, l.version]));
  const events = await db
    .select({ type: s.inventoryEvents.type, result: s.inventoryEvents.result, by: s.inventoryEvents.createdByPrincipalId, at: s.inventoryEvents.createdAt })
    .from(s.inventoryEvents)
    .where(and(eq(s.inventoryEvents.pantryId, pantry.id), inArray(s.inventoryEvents.type, ["finished", "discarded"])))
    .orderBy(desc(s.inventoryEvents.createdAt), desc(s.inventoryEvents.id))
    .limit(RECENT_EVENTS);
  // Names come from the house, in any state: who left is still named (condivisione.md §6.2).
  const names = pantry.houseId && events.some((e) => e.by !== principalId) ? await houseNames(db, pantry.houseId) : null;
  for (const e of events) {
    for (const t of (e.result as StoredResult).lots ?? []) {
      if (out.has(t.lotId) || version.get(t.lotId) !== t.version) continue;
      out.set(t.lotId, {
        type: e.type as LotLastEvent["type"],
        at: e.at.toISOString(),
        byMe: e.by === principalId,
        by: names && e.by !== principalId ? (names.get(e.by ?? "") ?? { name: null, inHouse: false }) : null,
        reason: (t.reason as LotLastEvent["reason"]) ?? null,
        quantity: t.partial && t.discarded ? t.discarded : null,
      });
    }
  }
  return out;
}

/** Lot changes are structural for quotes: the pantry version moves too (spec §21.4). */
const bumpPantry = (tx: Tx, id: string) =>
  tx.update(s.pantries).set({ version: sql`${s.pantries.version} + 1`, updatedAt: sql`now()` }).where(eq(s.pantries.id, id));

export async function requireOwnedPantry(tx: Database | Tx, principalId: string, id: string, lock = false): Promise<PantryRow> {
  const q = tx.select().from(s.pantries).where(owned(principalId, id));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw notFound();
  // Whoever held it may have taken this person out of the house: looked at again, now that it's ours.
  return lock ? requireOwnedPantry(tx, principalId, id) : row;
}

function sameLotState(
  l: LotRow,
  next: {
    quantityState: string;
    quantity: Quantity | null;
    storage: LotRow["storage"];
    openedOn: string | null;
    expiresOn: string | null;
    expirySource: LotRow["expirySource"];
    packageQuantity: string | null;
    note: string | null;
  },
): boolean {
  const q = next.quantity;
  const samePkg = next.packageQuantity === null ? l.packageQuantity === null : l.packageQuantity !== null && new D(l.packageQuantity).eq(next.packageQuantity);
  return (
    l.quantityState === next.quantityState &&
    l.storage === next.storage &&
    l.openedOn === next.openedOn &&
    l.expiresOn === next.expiresOn &&
    l.expirySource === next.expirySource &&
    samePkg &&
    l.note === next.note &&
    (q === null ? l.quantity === null : l.quantity !== null && new D(l.quantity).eq(q.value) && l.unit === q.unit)
  );
}

const snapshot = (l: Pick<LotRow, "quantityState" | "quantity" | "unit">): LotStateSnapshot => ({
  quantityState: l.quantityState,
  quantity: l.quantity !== null && l.unit ? { value: dec(l.quantity), unit: l.unit } : null,
});

/** Same state and the same amount: 250 g and 0,25 kg are not a correction. */
function sameSnapshot(a: LotStateSnapshot, b: LotStateSnapshot): boolean {
  if (a.quantityState !== b.quantityState) return false;
  if (a.quantity === null || b.quantity === null) return a.quantity === b.quantity;
  const x = toBase(a.quantity);
  const y = toBase(b.quantity);
  return x.dimension === y.dimension && x.value.eq(y.value);
}

const hashOf = (type: string, adjustments: unknown) => createHash("sha256").update(JSON.stringify({ type, adjustments })).digest("hex");

/**
 * Write one event (append-only) inside the caller's transaction. The lot
 * routes use it for corrections, with a server operation id (`lot:…`).
 */
async function insertEvent(
  tx: Tx,
  pantryId: string,
  principalId: string,
  e: { type: (typeof s.inventoryEventType.enumValues)[number]; operationId: string; adjustments: unknown; result: StoredResult | Record<string, unknown> },
): Promise<string> {
  // No ON CONFLICT: a duplicate id is a unique violation and rolls the whole change back,
  // so an effect is never committed without its event.
  // The clock, read with the pantry locked, and not the start of the transaction, which may have
  // waited for that lock: undoing a merge compares the two (catalog/merge.ts).
  const [row] = await tx
    .insert(s.inventoryEvents)
    .values({ pantryId, type: e.type, operationId: e.operationId, payloadHash: hashOf(e.type, e.adjustments), adjustments: e.adjustments, result: e.result, createdByPrincipalId: principalId, createdAt: sql`clock_timestamp()` })
    .returning({ id: s.inventoryEvents.id });
  return row!.id;
}

/** Lots of the pantry, by id; any other id (another pantry's, a deleted one) answers 404. */
async function lotsOf(tx: Tx, pantryId: string, ids: string[]): Promise<Map<string, LotRow>> {
  const rows = ids.length ? await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.pantryId, pantryId), inArray(s.pantryLots.id, ids))) : [];
  if (rows.length !== new Set(ids).size) throw notFound();
  return new Map(rows.map((l) => [l.id, l]));
}

const ABSENT = { quantityState: "absent", quantity: null, unit: null } as const;

async function setLot(tx: Tx, lot: LotRow, values: { quantityState: LotRow["quantityState"]; quantity: string | null; unit: LotRow["unit"] }): Promise<number> {
  const packageQuantity = lot.packageQuantity !== null && lot.unit
    ? packageInLotUnit({ value: dec(lot.packageQuantity)!, unit: lot.unit }, values.unit)
    : null;
  const [row] = await tx
    .update(s.pantryLots)
    .set({ ...values, packageQuantity, version: sql`${s.pantryLots.version} + 1`, updatedAt: sql`now()` })
    .where(eq(s.pantryLots.id, lot.id))
    .returning({ version: s.pantryLots.version });
  return row!.version;
}

/** «Finito» (frigo.md §4.3): the lot, or every lot of the ingredient, becomes absent. */
async function applyFinished(
  tx: Tx,
  id: string,
  principalId: string,
  adjustments: Array<{ ingredientId: string; lotId?: string | undefined }>,
): Promise<TouchedLot[]> {
  const touched: TouchedLot[] = [];
  // The ingredient id is the one the pantry shows: a merged one reads as its target, and its lots
  // include those still stored on what was merged into it (alimenti.md §3.6).
  const lotsById = await lotsOf(tx, id, adjustments.flatMap((a) => (a.lotId ? [a.lotId] : [])));
  const effective = await loadEffectiveIngredients(tx, [...adjustments.map((a) => a.ingredientId), ...[...lotsById.values()].map((l) => l.ingredientId)], principalId);
  for (const adj of adjustments) {
    const ingredientId = effective.get(adj.ingredientId)?.id;
    if (!ingredientId) throw notFound();
    let lots: LotRow[];
    if (adj.lotId) {
      const lot = lotsById.get(adj.lotId)!;
      if (effective.get(lot.ingredientId)?.id !== ingredientId) throw notFound();
      lots = [lot];
    } else {
      lots = await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.pantryId, id), ingredientOrMergedInto(s.pantryLots.ingredientId, [ingredientId])));
      if (lots.length === 0) throw notFound();
    }
    for (const l of lots) {
      if (l.quantityState === "absent" || touched.some((t) => t.lotId === l.id)) continue;
      const version = await setLot(tx, l, ABSENT);
      touched.push({ lotId: l.id, ingredientId: l.ingredientId, before: snapshot(l), after: snapshot(ABSENT), version });
    }
  }
  return touched;
}

/**
 * «Buttato» (frigo.md §4.3, A.2): like a consumption of one precise lot, even an
 * expired one; without a quantity, the whole lot. Never below zero: what was not
 * there comes back as not subtracted. It is not a consumption for the rhythm.
 */
async function applyDiscarded(
  tx: Tx,
  id: string,
  adjustments: Array<{ lotId: string; quantity: Quantity | null; reason: string | null }>,
): Promise<{ touched: TouchedLot[]; notSubtracted: InventoryEventResult["notSubtracted"] }> {
  const lots = await lotsOf(tx, id, adjustments.map((a) => a.lotId));
  const touched: TouchedLot[] = [];
  const notSubtracted: InventoryEventResult["notSubtracted"] = [];
  for (const adj of adjustments) {
    const l = lots.get(adj.lotId)!;
    if (l.quantityState === "absent") continue; // already gone, e.g. two phones at once
    const before = snapshot(l);
    if (adj.quantity === null) {
      const version = await setLot(tx, l, ABSENT);
      touched.push({ lotId: l.id, ingredientId: l.ingredientId, before, after: snapshot(ABSENT), version, discarded: before.quantity, partial: false, reason: adj.reason });
      continue;
    }
    if (l.quantityState !== "known" || !before.quantity) {
      throw new AppError(422, "VALIDATION_FAILED", "Di questa scorta non sai quanto c'è: si butta tutta.", { fieldErrors: { quantity: ["Solo per le quantità note"] } });
    }
    const have = toBase(before.quantity);
    const want = toBase(adj.quantity);
    if (have.dimension !== want.dimension) {
      throw new AppError(422, "VALIDATION_FAILED", "Questa unità non si confronta con quella della scorta.", { fieldErrors: { quantity: ["Unità diversa"] } });
    }
    const take = D.min(have.value, want.value);
    const left = have.value.minus(take);
    const after = left.lte(0) ? ABSENT : (() => { const q = fromBase({ dimension: have.dimension, value: left }); return { quantityState: "known" as const, quantity: q.value, unit: q.unit }; })();
    const version = await setLot(tx, l, after);
    const thrown = fromBase({ dimension: have.dimension, value: take });
    touched.push({ lotId: l.id, ingredientId: l.ingredientId, before, after: snapshot(after), version, discarded: thrown, partial: left.gt(0), reason: adj.reason });
    const rest = want.value.minus(take);
    if (rest.gt(0)) notSubtracted.push({ ingredientId: l.ingredientId, quantity: { value: toDecimalString(rest), unit: fromBase({ dimension: want.dimension, value: rest }).unit } });
  }
  return { touched, notSubtracted };
}

/**
 * Apply a fact the user confirmed inside the caller's transaction (spec §10.5,
 * §21.5, frigo.md §4): the operation id is unique per pantry forever, so a
 * retry replays the first result instead of applying it twice (AC-34).
 */
export async function applyInventoryEvent(
  tx: Tx,
  principalId: string,
  id: string,
  body: InventoryEventApply,
  now: Date,
  /** Written into the event's result too: where a purchase came from (a shopping list). */
  extra: Pick<StoredResult, "fromList"> = {},
): Promise<{ eventId: string; replayed: boolean; notSubtracted: InventoryEventResult["notSubtracted"] }> {
  await requireOwnedPantry(tx, principalId, id, true);
  const payloadHash = hashOf(body.type, body.adjustments);
  const [existing] = await tx
    .select()
    .from(s.inventoryEvents)
    .where(and(eq(s.inventoryEvents.pantryId, id), eq(s.inventoryEvents.operationId, body.operationId)));
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Questa operazione è già stata registrata con dati diversi.");
    }
    return { eventId: existing.id, replayed: true, notSubtracted: (existing.result as StoredResult).notSubtracted };
  }

  let result: StoredResult;
  if (body.type === "finished") {
    result = { notSubtracted: [], lots: await applyFinished(tx, id, principalId, body.adjustments) };
  } else if (body.type === "discarded") {
    const { touched, notSubtracted } = await applyDiscarded(tx, id, body.adjustments);
    result = { notSubtracted, lots: touched };
  } else if (body.type === "purchase") {
    result = { notSubtracted: [], purchased: await applyPurchase(tx, id, principalId, body.adjustments) };
  } else {
    result = { notSubtracted: await applyConsumption(tx, id, principalId, body.adjustments, zonedDate(now)) };
  }
  result = { ...result, ...extra };
  const eventId = await insertEvent(tx, id, principalId, { type: body.type, operationId: body.operationId, adjustments: body.adjustments, result });
  await bumpPantry(tx, id);
  return { eventId, replayed: false, notSubtracted: result.notSubtracted };
}

/** Every lot of the ingredient in the pantry, also those left on what was merged into it (alimenti.md §3.6). */
const lotsOfIngredient = (tx: Tx, pantryId: string, ingredientId: string) =>
  tx
    .select()
    .from(s.pantryLots)
    .where(and(eq(s.pantryLots.pantryId, pantryId), ingredientOrMergedInto(s.pantryLots.ingredientId, [ingredientId])))
    .orderBy(sql`${s.pantryLots.expiresOn} asc nulls last`, asc(s.pantryLots.createdAt), asc(s.pantryLots.id));

/** Someone else's private ingredient is unknown here, as a missing one (alimenti.md §3.4). */
async function effectiveOf(tx: Tx, principalId: string, ids: string[]) {
  const effective = await holdEffectiveIngredients(tx, ids, principalId);
  if (ids.some((i) => !effective.has(i))) {
    throw new AppError(422, "VALIDATION_FAILED", "Ingrediente sconosciuto.", { fieldErrors: { adjustments: ["Ingrediente sconosciuto"] } });
  }
  return effective;
}

/**
 * A purchase (frigo.md §4.1, A.2), with the real quantities:
 * - a known amount without a date adds up to a known lot without a date, in the same dimension;
 * - with a date it is a lot of its own: the milk of the 22nd and that of the 29th stay apart;
 * - without a quantity it is «c'è, non so quanto», never a number; one such lot is enough;
 * - a new lot reuses a finished (absent) lot of the ingredient, so finished lots do not pile up.
 * New lots count in the limits of `POST /pantries/:id/lots`: 300 in use, 2000 in all.
 */
async function applyPurchase(tx: Tx, id: string, principalId: string, adjustments: PurchaseAdjustment[]): Promise<NonNullable<StoredResult["purchased"]>> {
  const effective = await effectiveOf(tx, principalId, adjustments.map((a) => a.ingredientId));
  const [{ inUse, all } = { inUse: 0, all: 0 }] = await tx
    .select({ inUse: sql<number>`(count(*) filter (where ${s.pantryLots.quantityState} <> 'absent'))::int`, all: sql<number>`count(*)::int` })
    .from(s.pantryLots)
    .where(eq(s.pantryLots.pantryId, id));
  let used = inUse;
  let total = all;
  const out: NonNullable<StoredResult["purchased"]> = [];
  for (const adj of adjustments) {
    const ingredientId = effective.get(adj.ingredientId)!.id;
    const expiresOn = adj.expiresOn ?? null;
    const storage = adj.storage ?? null;
    const expirySource = expiresOn ? (adj.expirySource ?? "user") : null;
    const lots = await lotsOfIngredient(tx, id, ingredientId);
    const want = adj.quantity ? toBase(adj.quantity) : null;
    const pkgQty = want ? packageInLotUnit(adj.packageQuantity, adj.quantity!.unit) : null;
    const record = (lotId: string, before: LotStateSnapshot | null, after: LotStateSnapshot) => out.push({ lotId, ingredientId, before, after });

    if (want && expiresOn === null) {
      // Without a date, sum into a known, still closed lot without a date and with the same storage (frigo.md A.2).
      // Never into one with a barcode: its label says nothing of what is bought now.
      const target = lots.find(
        (l) => l.quantityState === "known" && l.gtin === null && l.openedOn === null && l.expiresOn === null && l.storage === storage && l.unit && toBase({ value: dec(l.quantity!), unit: l.unit }).dimension === want.dimension,
      );
      if (target) {
        const q = fromBase({ dimension: want.dimension, value: toBase({ value: dec(target.quantity!), unit: target.unit! }).value.plus(want.value) });
        const nextPkg = pkgQty !== null ? packageInLotUnit(adj.packageQuantity, q.unit) : target.packageQuantity !== null && target.unit ? packageInLotUnit({ value: dec(target.packageQuantity)!, unit: target.unit }, q.unit) : null;
        await tx
          .update(s.pantryLots)
          .set({ quantityState: "known", quantity: q.value, unit: q.unit, packageQuantity: nextPkg, version: sql`${s.pantryLots.version} + 1`, updatedAt: sql`now()` })
          .where(eq(s.pantryLots.id, target.id));
        record(target.id, snapshot(target), { quantityState: "known", quantity: q });
        continue;
      }
    }
    const same = want ? undefined : lots.find((l) => l.quantityState === "present_unknown" && l.gtin === null && l.openedOn === null && l.expiresOn === expiresOn && l.storage === storage);
    if (same) {
      // Already «c'è, non so quanto», closed, with that date and storage: buying more of an unknown amount changes nothing.
      record(same.id, snapshot(same), snapshot(same));
      continue;
    }
    const values = want
      ? { quantityState: "known" as const, quantity: adj.quantity!.value, unit: adj.quantity!.unit }
      : { quantityState: "present_unknown" as const, quantity: null, unit: null };
    const after: LotStateSnapshot = { quantityState: values.quantityState, quantity: adj.quantity };
    if (used >= 300) throw new AppError(409, "LIMIT_REACHED", "Questa dispensa ha già 300 elementi.");
    const absent = lots.find((l) => l.quantityState === "absent");
    if (absent) {
      await tx
        .update(s.pantryLots)
        // A new lot in an old row: it starts now, so «earliest first» does not take it for an old one.
        .set({ ...values, ingredientId, productId: null, gtin: null, declaredAllergens: null, storage, openedOn: null, expiresOn, expirySource, packageQuantity: pkgQty, note: null, version: sql`${s.pantryLots.version} + 1`, createdAt: sql`now()`, updatedAt: sql`now()` })
        .where(eq(s.pantryLots.id, absent.id));
      record(absent.id, snapshot(absent), after);
    } else {
      if (total >= 2000) throw new AppError(409, "LIMIT_REACHED", "Questa dispensa ha troppi elementi finiti: togline qualcuno dai Finiti.");
      const [lot] = await tx
        .insert(s.pantryLots)
        .values({ pantryId: id, ingredientId, ...values, storage, openedOn: null, expiresOn, expirySource, packageQuantity: pkgQty })
        .returning({ id: s.pantryLots.id });
      record(lot!.id, null, after);
      total++;
    }
    used++;
  }
  return out;
}

/**
 * A consumption, as before step 1 of frigo.md: known lots only, earliest expiry first, never
 * below zero. The adjustment is for the ingredient it reads as for the caller: a merged one is
 * its target, and its lots include those left on what was merged into it (alimenti.md §3.6).
 */
async function applyConsumption(tx: Tx, id: string, principalId: string, adjustments: Array<{ ingredientId: string; quantity: Quantity }>, today: string): Promise<InventoryEventResult["notSubtracted"]> {
  const effective = await effectiveOf(tx, principalId, adjustments.map((a) => a.ingredientId));
  const notSubtracted: InventoryEventResult["notSubtracted"] = [];
  for (const adj of adjustments) {
    const want = toBase(adj.quantity);
    const lots = (await lotsOfIngredient(tx, id, effective.get(adj.ingredientId)!.id)).filter(
      (l) => !isLotExpired(l, today) && l.quantityState === "known" && l.unit && toBase({ value: dec(l.quantity!), unit: l.unit }).dimension === want.dimension,
    );
    let rest = want.value;
    for (const l of lots) {
      if (rest.lte(0)) break;
      const have = toBase({ value: dec(l.quantity!), unit: l.unit! }).value;
      const take = D.min(have, rest);
      rest = rest.minus(take);
      const left = have.minus(take);
      if (left.lte(0)) {
        await setLot(tx, l, ABSENT);
      } else {
        const q = fromBase({ dimension: want.dimension, value: left });
        await setLot(tx, l, { quantityState: "known", quantity: q.value, unit: q.unit });
      }
    }
    if (rest.gt(0)) notSubtracted.push({ ingredientId: adj.ingredientId, quantity: { value: toDecimalString(rest), unit: fromBase({ dimension: want.dimension, value: rest }).unit } });
  }
  return notSubtracted;
}

const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

export const pantryRoutes = new Hono<AppEnv>()
  /** The caller's own pantries; a house's are under /houses/:id/pantries. */
  .get("/pantries", async (c) => {
    const session = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await pantrySummaries(c.get("deps").db, session.principalId, eq(s.pantries.ownerPrincipalId, session.principalId)) });
  })
  .post("/pantries", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, PantryCreate);
    const result = await withIdempotency(c, session.principalId, "pantries.create", body, async () => {
      const [row] = await c
        .get("deps")
        .db.insert(s.pantries)
        .values({ ownerPrincipalId: session.principalId, createdByPrincipalId: session.principalId, name: body.name })
        .returning();
      return { status: 201, body: toSummary(row!, await readerOf(c.get("deps").db, session.principalId)) };
    });
    return c.json(result.body, result.status);
  })
  .get("/pantries/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const detail = await loadPantryDetail(c.get("deps").db, session.principalId, id, nowOf(c));
    if (!detail) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(detail);
  })
  .patch("/pantries/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, PantryPatch);
    const { db } = c.get("deps");
    const row = await inTransaction(db, async (tx) => {
      const pantry = await requireOwnedPantry(tx, session.principalId, id, true);
      if (pantry.version !== body.expectedVersion) throw versionConflict(pantry.version);
      const [renamed] = await tx.update(s.pantries).set({ name: body.name, version: sql`${s.pantries.version} + 1`, updatedAt: sql`now()` }).where(eq(s.pantries.id, id)).returning();
      return renamed!;
    });
    return c.json(toSummary(row, await readerOf(db, session.principalId)));
  })
  /** A house's pantry goes for good only by an admin or by who created it (§6.1). */
  .delete("/pantries/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    await inTransaction(db, async (tx) => {
      // The calendars that take from it come before it (condivisione.md A.4): the delete empties their
      // choice, and each of them may be held by a «Ho cucinato» waiting for this same pantry.
      await requireOwnedPantry(tx, session.principalId, id);
      await holdInOrder(tx, { calendars: sql`pantry_id = ${id}::uuid` });
      const pantry = await requireOwnedPantry(tx, session.principalId, id, true);
      if (pantry.houseId) {
        const a = await houseAccess(tx, pantry.houseId, session.principalId);
        if (a.role !== "admin" && pantry.createdByPrincipalId !== session.principalId) {
          throw new AppError(403, "FORBIDDEN", "Una dispensa di casa la elimina chi la gestisce o chi l'ha creata.");
        }
      }
      await tx.delete(s.pantries).where(eq(s.pantries.id, id));
    });
    return c.body(null, 204);
  })
  /**
   * «Porta in casa» (§4): one's own pantry becomes the house's. There is no way
   * back except a copy. Someone else's pantry, or a house one is not in: 404.
   */
  .post("/pantries/:id/move-to-house", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MoveToHouse);
    const { db } = c.get("deps");
    await inTransaction(db, async (tx) => {
      await houseAccess(tx, body.houseId, session.principalId, true);
      const [row] = await tx
        .update(s.pantries)
        .set({ ownerPrincipalId: null, houseId: body.houseId, version: sql`${s.pantries.version} + 1`, updatedAt: sql`now()` })
        .where(and(eq(s.pantries.id, id), eq(s.pantries.ownerPrincipalId, session.principalId)))
        .returning({ id: s.pantries.id });
      if (!row) throw notFound();
    });
    return c.json((await loadPantryDetail(db, session.principalId, id, nowOf(c)))!);
  })
  /** «Copia tra le mie»: a personal copy of a pantry one can see; the original is untouched. */
  .post("/pantries/:id/copy", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `pantries.copy:${id}`, {}, async () => {
      const copyId = await inTransaction(db, async (tx) => {
        const pantry = await requireOwnedPantry(tx, session.principalId, id);
        const [copy] = await tx
          .insert(s.pantries)
          .values({ ownerPrincipalId: session.principalId, createdByPrincipalId: session.principalId, name: pantry.name })
          .returning({ id: s.pantries.id });
        // Only what the copier sees, as they see it: a merged ingredient as its target; a lot on
        // another member's private ingredient stays behind (alimenti.md §3.4, §3.6).
        const all = await tx.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, id));
        const eff = await holdEffectiveIngredients(tx, all.map((l) => l.ingredientId), session.principalId);
        const lots = all.filter((l) => eff.has(l.ingredientId));
        if (lots.length)
          await tx.insert(s.pantryLots).values(
            lots.map((l) => ({
              pantryId: copy!.id,
              ingredientId: eff.get(l.ingredientId)!.id,
              productId: l.productId,
              quantityState: l.quantityState,
              quantity: l.quantity,
              unit: l.unit,
              storage: l.storage,
              openedOn: l.openedOn,
              expiresOn: l.expiresOn,
              expirySource: l.expirySource,
              packageQuantity: l.packageQuantity,
              note: l.note,
              gtin: l.gtin,
              declaredAllergens: l.declaredAllergens,
            })),
          );
        return copy!.id;
      });
      return { status: 201, body: (await loadPantryDetail(db, session.principalId, copyId, nowOf(c)))! };
    });
    return c.json(result.body, result.status);
  })
  .get("/houses/:houseId/pantries", async (c) => {
    const session = requireAccount(c);
    const houseId = uuidParam(c, "houseId");
    const { db } = c.get("deps");
    await houseAccess(db, houseId, session.principalId);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await pantrySummaries(db, session.principalId, eq(s.pantries.houseId, houseId)) });
  })
  /** Every member can add a pantry to the house (§6.1). */
  .post("/houses/:houseId/pantries", async (c) => {
    const session = requireAccount(c);
    const houseId = uuidParam(c, "houseId");
    const body = await jsonBody(c, PantryCreate);
    const { db } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `houses.pantries.create:${houseId}`, body, async () => {
      const [row] = await inTransaction(db, async (tx) => {
        await houseAccess(tx, houseId, session.principalId, true);
        return tx.insert(s.pantries).values({ houseId, createdByPrincipalId: session.principalId, name: body.name }).returning();
      });
      return { status: 201, body: toSummary(row!, await readerOf(db, session.principalId)) };
    });
    return c.json(result.body, result.status);
  })
  /** A lot with a known quantity, or "ce l'ho ma non so quanto" (spec §10.1–10.2). */
  .post("/pantries/:id/lots", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, PantryLotCreate);
    const { db } = c.get("deps");
    const code = body.gtin ? parseBarcode(body.gtin) : null;
    if (code && (!code.ok || code.kind === "not_food")) {
      throw new AppError(422, "VALIDATION_FAILED", "Questo codice a barre non è di un prodotto.", { fieldErrors: { gtin: ["Codice non valido"] } });
    }
    const result = await withIdempotency(c, session.principalId, `pantries.lots.create:${id}`, body, async () => {
      await inTransaction(db, async (tx) => {
        await requireOwnedPantry(tx, session.principalId, id, true);
        // Someone else's private ingredient is as unknown as a missing one; a merged one is stored
        // as its target (alimenti.md §3.4, §3.6).
        const ing = (await holdEffectiveIngredients(tx, [body.ingredientId], session.principalId)).get(body.ingredientId);
        if (!ing) throw new AppError(422, "VALIDATION_FAILED", "Ingrediente sconosciuto.", { fieldErrors: { ingredientId: ["Sconosciuto"] } });
        // Finished lots stay as history and do not count (frigo.md A.1).
        const [{ n } = { n: 0 }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(s.pantryLots)
          .where(and(eq(s.pantryLots.pantryId, id), ne(s.pantryLots.quantityState, "absent")));
        if (n >= 300) throw new AppError(409, "LIMIT_REACHED", "Questa dispensa ha già 300 elementi.");
        // Finished lots are history, but not without end: a hard cap on every row.
        const [{ all } = { all: 0 }] = await tx.select({ all: sql<number>`count(*)::int` }).from(s.pantryLots).where(eq(s.pantryLots.pantryId, id));
        if (all >= 2000) throw new AppError(409, "LIMIT_REACHED", "Questa dispensa ha troppi elementi finiti: togline qualcuno dai Finiti.");
        const expirySource = body.expiresOn ? (body.expirySource ?? "user") : null;
        const packageQuantity = body.quantityState === "known" && body.quantity ? packageInLotUnit(body.packageQuantity, body.quantity.unit) : null;
        const [lot] = await tx
          .insert(s.pantryLots)
          .values({
            pantryId: id,
            ingredientId: ing.id,
            quantityState: body.quantityState,
            quantity: body.quantity?.value ?? null,
            unit: body.quantity?.unit ?? null,
            storage: body.storage,
            openedOn: body.openedOn,
            expiresOn: body.expiresOn,
            expirySource,
            packageQuantity,
            note: body.note,
            gtin: code?.gtin ?? null,
            declaredAllergens: code ? await labelAllergens(tx, code) : null,
          })
          .returning();
        // A lot added by hand with a known quantity is a purchase; otherwise a correction from nothing (frigo.md A.2).
        const after = snapshot(lot!);
        await insertEvent(
          tx,
          id,
          session.principalId,
          after.quantity
            ? { type: "purchase", operationId: `lot:${lot!.id}:add`, adjustments: [{ ingredientId: lot!.ingredientId, lotId: lot!.id, quantity: after.quantity, expiresOn: lot!.expiresOn }], result: { notSubtracted: [] } }
            : { type: "correction", operationId: `lot:${lot!.id}:add`, adjustments: [{ lotId: lot!.id, ingredientId: lot!.ingredientId, before: null, after }], result: {} },
        );
        await bumpPantry(tx, id);
      });
      return { status: 201, body: (await loadPantryDetail(db, session.principalId, id, nowOf(c)))! };
    });
    return c.json(result.body, result.status);
  })
  .patch("/pantries/:id/lots/:lotId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lotId = uuidParam(c, "lotId");
    const body = await jsonBody(c, PantryLotPatch);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    await inTransaction(db, async (tx) => {
      await requireOwnedPantry(tx, session.principalId, id, true);
      const [lot] = await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.pantryId, id)));
      if (!lot) throw notFound();
      const nextStorage = body.storage !== undefined ? body.storage : lot.storage;
      const nextOpenedOn = body.openedOn !== undefined ? body.openedOn : lot.openedOn;
      const nextExpirySource =
        body.expiresOn === null
          ? null
          : body.expirySource !== undefined
            ? body.expirySource
            : body.expiresOn !== lot.expiresOn
              ? "user"
              : lot.expirySource;
      const nextPkg =
        body.quantityState === "known" && body.quantity
          ? body.packageQuantity !== undefined
            ? packageInLotUnit(body.packageQuantity, body.quantity.unit)
            : lot.packageQuantity !== null && lot.unit && toBase({ value: "1", unit: lot.unit }).dimension === toBase(body.quantity).dimension
              ? // Not sent, so inherited; from grams to pieces the old package says nothing, it becomes unknown.
                packageInLotUnit({ value: dec(lot.packageQuantity)!, unit: lot.unit }, body.quantity.unit)
              : null
          : null;
      const next = {
        quantityState: body.quantityState,
        quantity: body.quantity,
        storage: nextStorage,
        openedOn: nextOpenedOn,
        expiresOn: body.expiresOn,
        expirySource: nextExpirySource,
        packageQuantity: nextPkg,
        note: body.note,
      };
      if (lot.version !== body.expectedVersion) {
        // Same desired state twice is a success, not a conflict (spec §21.4).
        if (sameLotState(lot, next)) return;
        throw versionConflict(lot.version);
      }
      const [updated] = await tx
        .update(s.pantryLots)
        .set({
          quantityState: next.quantityState,
          quantity: next.quantity?.value ?? null,
          unit: next.quantity?.unit ?? null,
          storage: next.storage,
          openedOn: next.openedOn,
          expiresOn: next.expiresOn,
          expirySource: next.expirySource,
          packageQuantity: next.packageQuantity,
          note: next.note,
          version: sql`${s.pantryLots.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.version, body.expectedVersion)))
        .returning();
      if (!updated) throw versionConflict(lot.version);
      // A new quantity or state is a correction; also updating an expired lot's date keeps the old date in history (frigo.md §4.3, §6.3).
      const before = snapshot(lot);
      const after = snapshot(updated);
      const extendedExpired = lot.expiresOn !== null && lot.expiresOn < today && updated.expiresOn !== lot.expiresOn;
      if (!sameSnapshot(before, after) || extendedExpired) {
        await insertEvent(tx, id, session.principalId, {
          type: "correction",
          operationId: `lot:${lotId}:v${lot.version}`,
          adjustments: [
            {
              lotId,
              ingredientId: lot.ingredientId,
              before,
              after,
              ...(extendedExpired ? { stillGood: true, beforeExpiresOn: lot.expiresOn, afterExpiresOn: updated.expiresOn } : {}),
            },
          ],
          result: {},
        });
      }
      await bumpPantry(tx, id);
    });
    return c.json((await loadPantryDetail(db, session.principalId, id, nowOf(c)))!);
  })
  /**
   * «L'ho aperto» (frigo.md §6.2, A.2): sets openedOn = today and optionally updates the confirmed
   * expiry date and storage. On a closed multipack (`quantity > packageQuantity`), splits out one
   * package into a new opened lot and keeps the rest closed, with no quantity event.
   */
  .post("/pantries/:id/lots/:lotId/open", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lotId = uuidParam(c, "lotId");
    const body = await jsonBody(c, PantryLotOpen);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    await inTransaction(db, async (tx) => {
      await requireOwnedPantry(tx, session.principalId, id, true);
      const [lot] = await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.pantryId, id)));
      if (!lot) throw notFound();
      if (lot.version !== body.expectedVersion) throw versionConflict(lot.version);
      if (lot.quantityState === "absent") {
        throw new AppError(422, "VALIDATION_FAILED", "Questo elemento è già finito.");
      }
      const nextStorage = body.storage !== undefined ? body.storage : lot.storage;
      const nextExpiresOn = body.expiresOn !== undefined ? body.expiresOn : lot.expiresOn;
      const nextExpirySource =
        nextExpiresOn === null
          ? null
          : body.expiresOn !== undefined
            ? (body.expirySource ?? "user")
            : lot.expirySource;

      const canSplit =
        lot.openedOn === null &&
        lot.quantityState === "known" &&
        lot.quantity !== null &&
        lot.unit !== null &&
        lot.packageQuantity !== null &&
        new D(lot.quantity).gt(lot.packageQuantity);

      if (canSplit) {
        const [{ inUse, all } = { inUse: 0, all: 0 }] = await tx
          .select({ inUse: sql<number>`(count(*) filter (where ${s.pantryLots.quantityState} <> 'absent'))::int`, all: sql<number>`count(*)::int` })
          .from(s.pantryLots)
          .where(eq(s.pantryLots.pantryId, id));
        if (inUse >= 300) throw new AppError(409, "LIMIT_REACHED", "Questa dispensa ha già 300 elementi.");
        if (all >= 2000) throw new AppError(409, "LIMIT_REACHED", "Questa dispensa ha troppi elementi finiti: togline qualcuno dai Finiti.");

        const remaining = toDecimalString(new D(lot.quantity!).minus(lot.packageQuantity!));
        const [closedUpdated] = await tx
          .update(s.pantryLots)
          .set({ quantity: remaining, version: sql`${s.pantryLots.version} + 1`, updatedAt: sql`now()` })
          .where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.version, body.expectedVersion)))
          .returning({ id: s.pantryLots.id });
        if (!closedUpdated) throw versionConflict(lot.version);

        const [opened] = await tx.insert(s.pantryLots).values({
          pantryId: id,
          ingredientId: lot.ingredientId,
          productId: lot.productId,
          quantityState: "known",
          quantity: lot.packageQuantity,
          unit: lot.unit,
          storage: nextStorage,
          openedOn: today,
          expiresOn: nextExpiresOn,
          expirySource: nextExpirySource,
          packageQuantity: lot.packageQuantity,
          note: lot.note,
          gtin: lot.gtin,
          declaredAllergens: lot.declaredAllergens,
        }).returning({ id: s.pantryLots.id });
        // Undoing a merge of the food takes this one back with the lot it came from. Nobody's name:
        // it only says that a lot was opened.
        if (await tx.$count(s.ingredients, eq(s.ingredients.mergedIntoId, lot.ingredientId))) {
          await tx.insert(s.auditEvents).values({ action: LOT_SPLIT_ACTION, resourceType: "pantry_lots", resourceId: opened!.id, diff: { from: lot.id } });
        }
      } else {
        const [updated] = await tx
          .update(s.pantryLots)
          .set({
            storage: nextStorage,
            openedOn: today,
            expiresOn: nextExpiresOn,
            expirySource: nextExpirySource,
            version: sql`${s.pantryLots.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.version, body.expectedVersion)))
          .returning({ id: s.pantryLots.id });
        if (!updated) throw versionConflict(lot.version);
      }
      await bumpPantry(tx, id);
    });
    return c.json((await loadPantryDetail(db, session.principalId, id, nowOf(c)))!);
  })
  /**
   * «Ancora buono» on an expired lot (frigo.md §6.3): updates expiresOn with a new user-written
   * date (`expirySource: "user"`) and records a `correction` event so the old date stays in history.
   */
  .post("/pantries/:id/lots/:lotId/still-good", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lotId = uuidParam(c, "lotId");
    const body = await jsonBody(c, PantryLotStillGood);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    if (body.expiresOn < today) {
      throw new AppError(422, "VALIDATION_FAILED", "La nuova data deve essere da oggi in poi.", {
        fieldErrors: { expiresOn: ["Scegli oggi o una data futura"] },
      });
    }
    await inTransaction(db, async (tx) => {
      await requireOwnedPantry(tx, session.principalId, id, true);
      const [lot] = await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.pantryId, id)));
      if (!lot) throw notFound();
      if (lot.version !== body.expectedVersion) throw versionConflict(lot.version);
      if (lot.quantityState === "absent") {
        throw new AppError(422, "VALIDATION_FAILED", "Questo elemento è già finito.");
      }
      const [updated] = await tx
        .update(s.pantryLots)
        .set({
          expiresOn: body.expiresOn,
          expirySource: "user",
          version: sql`${s.pantryLots.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.version, body.expectedVersion)))
        .returning();
      if (!updated) throw versionConflict(lot.version);
      await insertEvent(tx, id, session.principalId, {
        type: "correction",
        operationId: `lot:${lotId}:v${lot.version}`,
        adjustments: [
          {
            lotId,
            ingredientId: lot.ingredientId,
            before: snapshot(lot),
            after: snapshot(updated),
            stillGood: true,
            beforeExpiresOn: lot.expiresOn,
            afterExpiresOn: body.expiresOn,
          },
        ],
        result: {},
      });
      await bumpPantry(tx, id);
    });
    return c.json((await loadPantryDetail(db, session.principalId, id, nowOf(c)))!);
  })
  /**
   * Proposed storage and expiry dates from the catalogue (frigo.md §6.2, A.3).
   * Purely a suggestion: nothing is saved until the person confirms.
   */
  .post("/pantries/:id/expiry-suggestions", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ExpirySuggestionsRequest);
    const { db } = c.get("deps");
    await requireOwnedPantry(db, session.principalId, id);
    const today = zonedDate(nowOf(c));
    const effective = await loadEffectiveIngredients(
      db,
      body.items.map((i) => i.ingredientId),
      session.principalId,
    );
    if (body.items.some((i) => !effective.has(i.ingredientId))) {
      throw new AppError(422, "VALIDATION_FAILED", "Ingrediente sconosciuto.", { fieldErrors: { items: ["Ingrediente sconosciuto"] } });
    }
    const lotIds = body.items.flatMap((i) => (i.lotId ? [i.lotId] : []));
    const lotsById = lotIds.length
      ? new Map(
          (await db.select().from(s.pantryLots).where(and(eq(s.pantryLots.pantryId, id), inArray(s.pantryLots.id, lotIds)))).map((l) => [l.id, l]),
        )
      : new Map<string, LotRow>();
    if (lotsById.size !== new Set(lotIds).size) throw notFound();

    const items: ExpirySuggestion[] = body.items.map((item) => {
      const ing = effective.get(item.ingredientId)!;
      const lot = item.lotId ? lotsById.get(item.lotId) : undefined;
      const parsedShelfLife = ing.shelfLife ? ShelfLife.safeParse(ing.shelfLife) : null;
      const shelfLife = parsedShelfLife?.success ? parsedShelfLife.data : null;
      const storage = item.storage !== undefined ? item.storage : (lot?.storage ?? defaultStorageFor(shelfLife, ing.department));
      const currentExpiresOn = item.currentExpiresOn !== undefined ? item.currentExpiresOn : (lot?.expiresOn ?? null);
      const currentSource =
        item.currentSource !== undefined
          ? item.currentSource
          : lot?.expiresOn
            ? (lot.expirySource ?? "user")
            : null;
      const suggestedExpiresOn = suggestExpiry({
        shelfLife,
        action: item.action,
        storage,
        today,
        purchasedOn: item.purchasedOn ?? today,
        currentExpiresOn,
        currentSource,
      });
      return {
        ingredientId: ing.id,
        lotId: item.lotId ?? null,
        action: item.action,
        storage,
        suggestedExpiresOn,
      };
    });
    return c.json({ today, items });
  })
  .delete("/pantries/:id/lots/:lotId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lotId = uuidParam(c, "lotId");
    const expected = c.req.query("expectedVersion");
    if (expected !== undefined && !/^\d{1,9}$/.test(expected)) throw new AppError(422, "VALIDATION_FAILED", "Versione non valida.");
    const { db } = c.get("deps");
    await inTransaction(db, async (tx) => {
      await requireOwnedPantry(tx, session.principalId, id, true);
      const [lot] = await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.pantryId, id)));
      if (!lot) throw notFound();
      if (expected !== undefined && lot.version !== Number(expected)) throw versionConflict(lot.version);
      await tx.delete(s.pantryLots).where(eq(s.pantryLots.id, lotId));
      // The lot goes, the fact stays (frigo.md §4.3).
      await insertEvent(tx, id, session.principalId, {
        type: "correction",
        operationId: `lot:${lotId}:delete`,
        adjustments: [{ lotId, ingredientId: lot.ingredientId, before: snapshot(lot), after: null }],
        result: {},
      });
      await bumpPantry(tx, id);
    });
    return c.body(null, 204);
  })
  /**
   * A confirmed fact (spec §10.5, frigo.md §4): purchase, consumption, «Finito»
   * or «Buttato». One transaction per pantry, serialized; the operation id is
   * stored with the effect, so a retry after a timeout never applies it twice
   * (AC-34). Every member of a house acts on its pantries (condivisione.md §6.1).
   */
  .post("/pantries/:id/inventory-events", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, InventoryEventCreate);
    const { db } = c.get("deps");
    const outcome = await inTransaction(db, (tx) => applyInventoryEvent(tx, session.principalId, id, body, nowOf(c)));
    const pantry = (await loadPantryDetail(db, session.principalId, id, nowOf(c)))!;
    const out: InventoryEventResult = { eventId: outcome.eventId, operationId: body.operationId, replayed: outcome.replayed, pantry, notSubtracted: outcome.notSubtracted };
    return c.json(out, outcome.replayed ? 200 : 201);
  });
