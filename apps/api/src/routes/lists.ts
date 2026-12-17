import {
  ApplyRecalculation,
  ItemCheck,
  ItemPatch,
  ManualItemCreate,
  RecalculationRequest,
  ShoppingListCreate,
  ShoppingListPatch,
  type ProposedItem,
  type Quantity,
  type Recalculation,
  type ShoppingList,
} from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { planRecalculation, type ExistingItem } from "@boh/domain";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { bumpList, computeProposal, listSummaries, loadList, recipeItemValues, requireList, toItem, type Proposal } from "../lists/service.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireSession } from "../security/session.ts";

/** Recalculation previews expire after 15 minutes (spec §15.3). */
const RECALC_TTL_MS = 15 * 60_000;

const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

function defaultName(titles: string[]): string {
  if (titles.length === 0) return "Lista della spesa";
  const name = titles.length === 1 ? titles[0]! : `${titles[0]} e altre ${titles.length - 1}`;
  return name.slice(0, 160);
}

async function writeSelections(tx: Tx, listId: string, proposal: Proposal) {
  await tx.delete(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, listId));
  if (proposal.selections.length)
    await tx.insert(s.listRecipeSelections).values(
      proposal.selections.map((sel) => ({ listId, position: sel.position, recipeId: sel.recipeId, recipeVersionId: sel.recipeVersionId, title: sel.title, input: sel.input })),
    );
}

const listContext = (proposal: Proposal, now: Date) => ({
  salesContextId: proposal.salesContextId,
  pantryId: proposal.pantryId,
  loyaltyEligibility: proposal.loyaltyEligibility,
  sourceQuoteId: proposal.quoteId,
  dataMode: proposal.dataMode,
  coveredByPantry: proposal.coveredByPantry,
  computedAt: now,
});

async function requireItem(tx: Tx | AppEnv["Variables"]["deps"]["db"], listId: string, itemId: string) {
  const [row] = await tx.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.listId, listId)));
  if (!row) throw notFound();
  return row;
}

export const listRoutes = new Hono<AppEnv>()
  .get("/shopping-lists", async (c) => {
    const session = requireSession(c);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await listSummaries(c.get("deps").db, session.principalId) });
  })
  /** From one or more recipes (spec §15.1). Unresolved quantities become rows to complete. */
  .post("/shopping-lists", async (c) => {
    const session = requireSession(c);
    const body = await jsonBody(c, ShoppingListCreate);
    const { db, config } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, "lists.create", body, async () => {
      const now = nowOf(c);
      const { proposal } = await computeProposal(db, config, session.principalId, body, now);
      const listId = await db.transaction(async (tx) => {
        const [list] = await tx
          .insert(s.shoppingLists)
          .values({ ownerPrincipalId: session.principalId, name: body.name ?? defaultName(proposal.selections.map((x) => x.title)), ...listContext(proposal, now) })
          .returning({ id: s.shoppingLists.id });
        await writeSelections(tx, list!.id, proposal);
        if (proposal.items.length) await tx.insert(s.shoppingItems).values(proposal.items.map((i) => recipeItemValues(list!.id, i)));
        return list!.id;
      });
      return { status: 201, body: (await loadList(db, config, session.principalId, listId))! };
    });
    return c.json(result.body, result.status);
  })
  .get("/shopping-lists/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const list = await loadList(db, config, session.principalId, id);
    if (!list) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(list);
  })
  .patch("/shopping-lists/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ShoppingListPatch);
    const { db, config } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    const unchanged = (body.name === undefined || body.name === list.name) && (body.status === undefined || body.status === list.status);
    if (!unchanged) {
      const [row] = await db
        .update(s.shoppingLists)
        .set({ ...(body.name ? { name: body.name } : {}), ...(body.status ? { status: body.status } : {}), version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
        .where(and(eq(s.shoppingLists.id, id), eq(s.shoppingLists.version, body.expectedVersion)))
        .returning({ id: s.shoppingLists.id });
      if (!row) throw versionConflict(list.version);
    }
    return c.json((await loadList(db, config, session.principalId, id))!);
  })
  .delete("/shopping-lists/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    await requireList(db, session.principalId, id);
    await db.delete(s.shoppingLists).where(and(eq(s.shoppingLists.id, id), eq(s.shoppingLists.ownerPrincipalId, session.principalId)));
    return c.body(null, 204);
  })
  /** A manual row is a note, never an ingredient of a recipe (spec §15.1). */
  .post("/shopping-lists/:id/items", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ManualItemCreate);
    const { db, config } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `lists.items.create:${id}`, body, async () => {
      await db.transaction(async (tx) => {
        await requireList(tx, session.principalId, id, true);
        await tx.insert(s.shoppingItems).values({ listId: id, origin: "manual", name: body.name, quantityText: body.quantityText, department: body.department });
        await bumpList(tx, id);
      });
      return { status: 201, body: (await loadList(db, config, session.principalId, id))! };
    });
    return c.json(result.body, result.status);
  })
  .patch("/shopping-lists/:id/items/:itemId", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const body = await jsonBody(c, ItemPatch);
    const { db } = c.get("deps");
    await requireList(db, session.principalId, id);
    const item = await requireItem(db, id, itemId);
    if (item.origin === "recipe" && (body.name !== undefined || body.quantityText !== undefined)) {
      throw new AppError(422, "VALIDATION_FAILED", "Le righe che vengono dalle ricette cambiano con le ricette e le dosi della lista.");
    }
    const patch = {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.quantityText !== undefined ? { quantityText: body.quantityText || null } : {}),
      ...(body.department !== undefined ? { department: body.department } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      ...(body.paidCents !== undefined ? { paidCents: body.paidCents } : {}),
    };
    const same = Object.entries(patch).every(([k, v]) => (item as Record<string, unknown>)[k] === v);
    if (same) return c.json(toItem(item));
    const [row] = await db
      .update(s.shoppingItems)
      .set({ ...patch, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.version, body.expectedVersion)))
      .returning();
    if (!row) throw versionConflict(item.version);
    return c.json(toItem(row));
  })
  /**
   * Explicit desired state per row (spec §15.2, §21.4): a retry with the same
   * state succeeds without a new version; two rows never block each other.
   */
  .put("/shopping-lists/:id/items/:itemId/check", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const body = await jsonBody(c, ItemCheck);
    const { db } = c.get("deps");
    await requireList(db, session.principalId, id);
    const [row] = await db
      .update(s.shoppingItems)
      .set({ checked: body.checked, checkedAt: body.checked ? sql`now()` : null, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.listId, id), sql`${s.shoppingItems.checked} <> ${body.checked}`))
      .returning();
    if (row) return c.json(toItem(row));
    return c.json(toItem(await requireItem(db, id, itemId)));
  })
  .delete("/shopping-lists/:id/items/:itemId", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const itemId = uuidParam(c, "itemId");
    const { db } = c.get("deps");
    await db.transaction(async (tx) => {
      await requireList(tx, session.principalId, id, true);
      const item = await requireItem(tx, id, itemId);
      if (item.origin === "recipe" && item.state === "needed") {
        throw new AppError(422, "VALIDATION_FAILED", "Questa riga viene da una ricetta: togli la ricetta o cambia le dosi per non averla più.");
      }
      await tx.delete(s.shoppingItems).where(eq(s.shoppingItems.id, itemId));
      await bumpList(tx, id);
    });
    return c.body(null, 204);
  })
  /** Server preview of a change of recipes, portions, pantry or store (spec §15.3). */
  .post("/shopping-lists/:id/recalculate", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, RecalculationRequest);
    const { db, config } = c.get("deps");
    const list = await requireList(db, session.principalId, id);
    const now = nowOf(c);
    const { proposal } = await computeProposal(db, config, session.principalId, body, now);
    const items = await db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, id));
    const plan = planRecalculation(items.map(existingOf), proposal.items);
    const expiresAt = new Date(now.getTime() + RECALC_TTL_MS);
    const [row] = await db
      .insert(s.listRecalculations)
      .values({
        listId: id,
        baseListVersion: list.version,
        pantryVersion: proposal.pantryVersion,
        inputSnapshot: body,
        proposedQuoteId: proposal.quoteId,
        proposal,
        proposedDiff: { changes: plan.changes, manualKept: plan.manualKept },
        expiresAt,
        createdAt: now,
      })
      .returning({ id: s.listRecalculations.id });
    const out: Recalculation = {
      recalculationId: row!.id,
      listId: id,
      baseListVersion: list.version,
      expiresAt: expiresAt.toISOString(),
      quoteId: proposal.quoteId,
      changes: plan.changes,
      manualKept: plan.manualKept,
      selections: proposal.selections.map((sel) => ({ title: sel.title, targetYield: sel.input.targetYield?.value ?? null })),
    };
    return c.json(out, 201);
  })
  /**
   * Apply accepts only the server preview id and the expected version: no
   * rows or totals from the browser (spec §15.3, AC-33). A retry replays.
   */
  .post("/shopping-lists/:id/apply-recalculation", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, ApplyRecalculation);
    const { db, config } = c.get("deps");
    const now = nowOf(c);
    const outcome = await db.transaction(async (tx) => {
      const list = await requireList(tx, session.principalId, id, true);
      const [recalc] = await tx
        .select()
        .from(s.listRecalculations)
        .where(and(eq(s.listRecalculations.id, body.recalculationId), eq(s.listRecalculations.listId, id)))
        .for("update");
      if (!recalc) throw notFound();
      if (recalc.appliedAt) return { replay: recalc.appliedResult as ShoppingList };
      if (recalc.expiresAt.getTime() <= now.getTime()) throw new AppError(410, "GONE", "Questa proposta di aggiornamento è scaduta. Ricalcola la lista.");
      if (list.version !== body.expectedVersion || list.version !== recalc.baseListVersion) throw versionConflict(list.version);
      const proposal = recalc.proposal as Proposal;
      if (proposal.pantryId) {
        const [p] = await tx.select({ version: s.pantries.version }).from(s.pantries).where(eq(s.pantries.id, proposal.pantryId));
        if (!p || p.version !== proposal.pantryVersion) {
          throw new AppError(409, "VERSION_CONFLICT", "La dispensa è cambiata dopo l'anteprima. Ricalcola la lista: le tue spunte restano.", { retryable: true, currentVersion: list.version });
        }
      }
      // Re-plan on the rows as they are now: ticks added since the preview are kept.
      const items = await tx.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, id));
      const plan = planRecalculation(items.map(existingOf), proposal.items);
      for (const op of plan.ops) {
        if (op.op === "add") await tx.insert(s.shoppingItems).values(recipeItemValues(id, op.item));
        else if (op.op === "update")
          await tx
            .update(s.shoppingItems)
            .set({ content: op.item, name: op.item.name.slice(0, 300), department: op.item.department, state: "needed", topUp: null, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
            .where(eq(s.shoppingItems.id, op.itemId));
        // The snapshot of what was bought stays; only the top-up and the state move.
        else if (op.op === "keep_checked")
          await tx
            .update(s.shoppingItems)
            .set({ state: "needed", topUp: op.topUp, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
            .where(eq(s.shoppingItems.id, op.itemId));
        else if (op.op === "not_needed")
          await tx.update(s.shoppingItems).set({ state: "not_needed", topUp: null, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` }).where(eq(s.shoppingItems.id, op.itemId));
        else await tx.delete(s.shoppingItems).where(eq(s.shoppingItems.id, op.itemId));
      }
      await writeSelections(tx, id, proposal);
      await tx
        .update(s.shoppingLists)
        .set({ ...listContext(proposal, now), version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.shoppingLists.id, id));
      const applied = (await loadList(tx, config, session.principalId, id))!;
      await tx.update(s.listRecalculations).set({ appliedAt: now, appliedResult: applied }).where(eq(s.listRecalculations.id, recalc.id));
      return { applied };
    });
    return c.json("replay" in outcome ? outcome.replay : outcome.applied, 200);
  });

function existingOf(r: typeof s.shoppingItems.$inferSelect): ExistingItem {
  return { id: r.id, origin: r.origin, content: (r.content as ProposedItem | null) ?? null, checked: r.checked, state: r.state, topUp: (r.topUp as Quantity | null) ?? null };
}

