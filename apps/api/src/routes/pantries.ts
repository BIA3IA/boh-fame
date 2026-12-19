import { createHash } from "node:crypto";
import {
  InventoryEventCreate,
  MoveToHouse,
  PantryCreate,
  PantryLotCreate,
  PantryLotPatch,
  PantryPatch,
  type InventoryEventResult,
  type PantryDetail,
  type PantryLot,
  type PantrySummary,
  type Quantity,
} from "@boh/contracts";
import { effectiveIngredients, ingredientOrMergedInto, loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { D, fromBase, toBase, toDecimalString, zonedDate } from "@boh/domain";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { dec } from "../pricing/visibility.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireAccount } from "../security/session.ts";
import { houseAccess, pantryVisible } from "../houses/access.ts";
import { readerOf, type Reader } from "../houses/service.ts";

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

function toLot(l: LotRow, ingredientName: string, today: string): PantryLot {
  return {
    id: l.id,
    ingredient: { id: l.ingredientId, name: ingredientName },
    quantityState: l.quantityState,
    quantity: l.quantity !== null && l.unit ? { value: dec(l.quantity), unit: l.unit } : null,
    expiresOn: l.expiresOn,
    expired: l.expiresOn !== null && l.expiresOn < today,
    note: l.note,
    version: l.version,
    createdAt: l.createdAt.toISOString(),
    updatedAt: l.updatedAt.toISOString(),
  };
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
  return { ...toSummary(pantry, await readerOf(db, principalId)), lots: rows.map((r) => toLot({ ...r.lot, ingredientId: r.ingredientId }, r.name, today)) };
}

/** Lot changes are structural for quotes: the pantry version moves too (spec §21.4). */
const bumpPantry = (tx: Tx, id: string) =>
  tx.update(s.pantries).set({ version: sql`${s.pantries.version} + 1`, updatedAt: sql`now()` }).where(eq(s.pantries.id, id));

export async function requireOwnedPantry(tx: Database | Tx, principalId: string, id: string, lock = false): Promise<PantryRow> {
  const q = tx.select().from(s.pantries).where(owned(principalId, id));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw notFound();
  return row;
}

function sameLotState(l: LotRow, body: { quantityState: string; quantity: Quantity | null; expiresOn: string | null; note: string | null }): boolean {
  const q = body.quantity;
  return (
    l.quantityState === body.quantityState &&
    l.expiresOn === body.expiresOn &&
    l.note === body.note &&
    (q === null ? l.quantity === null : l.quantity !== null && new D(l.quantity).eq(q.value) && l.unit === q.unit)
  );
}

/**
 * Apply a confirmed purchase or consumption inside the caller's transaction
 * (spec §10.5, §21.5): the operation id is unique per pantry forever, so a
 * retry replays the first result instead of subtracting twice (AC-34).
 */
export async function applyInventoryEvent(
  tx: Tx,
  principalId: string,
  id: string,
  body: { operationId: string; type: "purchase" | "consumption"; adjustments: Array<{ ingredientId: string; quantity: Quantity }> },
): Promise<{ eventId: string; replayed: boolean; notSubtracted: InventoryEventResult["notSubtracted"] }> {
  await requireOwnedPantry(tx, principalId, id, true);
  const payloadHash = createHash("sha256").update(JSON.stringify({ type: body.type, adjustments: body.adjustments })).digest("hex");
  const [existing] = await tx
    .select()
    .from(s.inventoryEvents)
    .where(and(eq(s.inventoryEvents.pantryId, id), eq(s.inventoryEvents.operationId, body.operationId)));
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Questa operazione è già stata registrata con dati diversi.");
    }
    return { eventId: existing.id, replayed: true, notSubtracted: (existing.result as { notSubtracted: InventoryEventResult["notSubtracted"] }).notSubtracted };
  }

  // Each adjustment is for the ingredient it reads as for the caller: a merged one is its target,
  // and its lots include those left on what was merged into it (alimenti.md §3.6). Someone
  // else's private ingredient is unknown here, as a missing one.
  const effective = await loadEffectiveIngredients(tx, body.adjustments.map((a) => a.ingredientId), principalId);
  if (body.adjustments.some((a) => !effective.has(a.ingredientId))) {
    throw new AppError(422, "VALIDATION_FAILED", "Ingrediente sconosciuto.", { fieldErrors: { adjustments: ["Ingrediente sconosciuto"] } });
  }
  const notSubtracted: InventoryEventResult["notSubtracted"] = [];
  for (const adj of body.adjustments) {
    const want = toBase(adj.quantity);
    const ingredientId = effective.get(adj.ingredientId)!.id;
    const lots = await tx
      .select()
      .from(s.pantryLots)
      .where(and(eq(s.pantryLots.pantryId, id), ingredientOrMergedInto(s.pantryLots.ingredientId, [ingredientId]), eq(s.pantryLots.quantityState, "known")))
      .orderBy(sql`${s.pantryLots.expiresOn} asc nulls last`, asc(s.pantryLots.createdAt), asc(s.pantryLots.id));
    const sameDim = lots.filter((l) => l.unit && toBase({ value: dec(l.quantity!), unit: l.unit }).dimension === want.dimension);
    if (body.type === "purchase") {
      const target = sameDim.find((l) => l.expiresOn === null);
      if (target) {
        const sum = toBase({ value: dec(target.quantity!), unit: target.unit! }).value.plus(want.value);
        const q = fromBase({ dimension: want.dimension, value: sum });
        await tx
          .update(s.pantryLots)
          .set({ quantity: q.value, unit: q.unit, version: sql`${s.pantryLots.version} + 1`, updatedAt: sql`now()` })
          .where(eq(s.pantryLots.id, target.id));
      } else {
        await tx.insert(s.pantryLots).values({
          pantryId: id,
          ingredientId,
          quantityState: "known",
          quantity: adj.quantity.value,
          unit: adj.quantity.unit,
        });
      }
      continue;
    }
    // Consumption: subtract from known lots, earliest expiry first; never below zero.
    let rest = want.value;
    for (const l of sameDim) {
      if (rest.lte(0)) break;
      const have = toBase({ value: dec(l.quantity!), unit: l.unit! }).value;
      const take = D.min(have, rest);
      rest = rest.minus(take);
      const left = have.minus(take);
      if (left.lte(0)) {
        await tx
          .update(s.pantryLots)
          .set({ quantityState: "absent", quantity: null, unit: null, version: sql`${s.pantryLots.version} + 1`, updatedAt: sql`now()` })
          .where(eq(s.pantryLots.id, l.id));
      } else {
        const q = fromBase({ dimension: want.dimension, value: left });
        await tx
          .update(s.pantryLots)
          .set({ quantity: q.value, unit: q.unit, version: sql`${s.pantryLots.version} + 1`, updatedAt: sql`now()` })
          .where(eq(s.pantryLots.id, l.id));
      }
    }
    if (rest.gt(0)) notSubtracted.push({ ingredientId: adj.ingredientId, quantity: { value: toDecimalString(rest), unit: fromBase({ dimension: want.dimension, value: rest }).unit } });
  }
  const [event] = await tx
    .insert(s.inventoryEvents)
    .values({
      pantryId: id,
      type: body.type,
      operationId: body.operationId,
      payloadHash,
      adjustments: body.adjustments,
      result: { notSubtracted },
      createdByPrincipalId: principalId,
    })
    .returning({ id: s.inventoryEvents.id });
  await bumpPantry(tx, id);
  return { eventId: event!.id, replayed: false, notSubtracted };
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
    const [row] = await db
      .update(s.pantries)
      .set({ name: body.name, version: sql`${s.pantries.version} + 1`, updatedAt: sql`now()` })
      .where(and(owned(session.principalId, id), eq(s.pantries.version, body.expectedVersion)))
      .returning();
    if (row) return c.json(toSummary(row, await readerOf(db, session.principalId)));
    const [current] = await db.select({ version: s.pantries.version }).from(s.pantries).where(owned(session.principalId, id));
    if (!current) throw notFound();
    throw versionConflict(current.version);
  })
  /** A house's pantry goes for good only by an admin or by who created it (§6.1). */
  .delete("/pantries/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    await db.transaction(async (tx) => {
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
    await db.transaction(async (tx) => {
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
      const copyId = await db.transaction(async (tx) => {
        const pantry = await requireOwnedPantry(tx, session.principalId, id);
        const [copy] = await tx
          .insert(s.pantries)
          .values({ ownerPrincipalId: session.principalId, createdByPrincipalId: session.principalId, name: pantry.name })
          .returning({ id: s.pantries.id });
        // Only what the copier sees, as they see it: a merged ingredient as its target; a lot on
        // another member's private ingredient stays behind (alimenti.md §3.4, §3.6).
        const all = await tx.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, id));
        const eff = await loadEffectiveIngredients(tx, all.map((l) => l.ingredientId), session.principalId);
        const lots = all.filter((l) => eff.has(l.ingredientId));
        if (lots.length)
          await tx.insert(s.pantryLots).values(
            lots.map((l) => ({ pantryId: copy!.id, ingredientId: eff.get(l.ingredientId)!.id, productId: l.productId, quantityState: l.quantityState, quantity: l.quantity, unit: l.unit, expiresOn: l.expiresOn, note: l.note })),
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
      const [row] = await db.transaction(async (tx) => {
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
    const result = await withIdempotency(c, session.principalId, `pantries.lots.create:${id}`, body, async () => {
      await db.transaction(async (tx) => {
        await requireOwnedPantry(tx, session.principalId, id, true);
        // Someone else's private ingredient is as unknown as a missing one; a merged one is stored
        // as its target (alimenti.md §3.4, §3.6).
        const ing = (await loadEffectiveIngredients(tx, [body.ingredientId], session.principalId)).get(body.ingredientId);
        if (!ing) throw new AppError(422, "VALIDATION_FAILED", "Ingrediente sconosciuto.", { fieldErrors: { ingredientId: ["Sconosciuto"] } });
        const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.pantryLots).where(eq(s.pantryLots.pantryId, id));
        if (n >= 300) throw new AppError(409, "LIMIT_REACHED", "Questa dispensa ha già 300 elementi.");
        await tx.insert(s.pantryLots).values({
          pantryId: id,
          ingredientId: ing.id,
          quantityState: body.quantityState,
          quantity: body.quantity?.value ?? null,
          unit: body.quantity?.unit ?? null,
          expiresOn: body.expiresOn,
          note: body.note,
        });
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
    await db.transaction(async (tx) => {
      await requireOwnedPantry(tx, session.principalId, id, true);
      const [lot] = await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.pantryId, id)));
      if (!lot) throw notFound();
      if (lot.version !== body.expectedVersion) {
        // Same desired state twice is a success, not a conflict (spec §21.4).
        if (sameLotState(lot, body)) return;
        throw versionConflict(lot.version);
      }
      await tx
        .update(s.pantryLots)
        .set({
          quantityState: body.quantityState,
          quantity: body.quantity?.value ?? null,
          unit: body.quantity?.unit ?? null,
          expiresOn: body.expiresOn,
          note: body.note,
          version: sql`${s.pantryLots.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.version, body.expectedVersion)));
      await bumpPantry(tx, id);
    });
    return c.json((await loadPantryDetail(db, session.principalId, id, nowOf(c)))!);
  })
  .delete("/pantries/:id/lots/:lotId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lotId = uuidParam(c, "lotId");
    const expected = c.req.query("expectedVersion");
    if (expected !== undefined && !/^\d{1,9}$/.test(expected)) throw new AppError(422, "VALIDATION_FAILED", "Versione non valida.");
    const { db } = c.get("deps");
    await db.transaction(async (tx) => {
      await requireOwnedPantry(tx, session.principalId, id, true);
      const [lot] = await tx.select().from(s.pantryLots).where(and(eq(s.pantryLots.id, lotId), eq(s.pantryLots.pantryId, id)));
      if (!lot) throw notFound();
      if (expected !== undefined && lot.version !== Number(expected)) throw versionConflict(lot.version);
      await tx.delete(s.pantryLots).where(eq(s.pantryLots.id, lotId));
      await bumpPantry(tx, id);
    });
    return c.body(null, 204);
  })
  /**
   * Confirmed purchase or consumption (spec §10.5). One transaction per
   * pantry, serialized; the operation id is stored with the effect, so a retry
   * after a timeout never applies it twice (AC-34).
   */
  .post("/pantries/:id/inventory-events", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, InventoryEventCreate);
    const { db } = c.get("deps");
    const outcome = await db.transaction((tx) => applyInventoryEvent(tx, session.principalId, id, body));
    const pantry = (await loadPantryDetail(db, session.principalId, id, nowOf(c)))!;
    const out: InventoryEventResult = { eventId: outcome.eventId, operationId: body.operationId, replayed: outcome.replayed, pantry, notSubtracted: outcome.notSubtracted };
    return c.json(out, outcome.replayed ? 200 : 201);
  });
