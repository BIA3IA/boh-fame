import type { HouseDetail, HouseInviteCreated, InventoryEventResult, PantryDetail, PantryLot, PantrySummary } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 1 of docs/algoritmi/frigo.md §10: «Finito», «Buttato» and the
 * correction as recorded facts (§4.3, A.2). Append-only, applied once per
 * operation id (spec §21.5), never below zero, 404 for what is not yours.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

let opSeq = 0;
const op = () => `00000000-0000-4000-8000-${String(++opSeq).padStart(12, "0")}`;

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}

async function pantryWith(c: Client, lots: Array<{ ingredientId: string; quantityState: string; quantity?: { value: string; unit: string } }>, path = "/pantries"): Promise<PantryDetail> {
  const created = await c.req("POST", path, { name: "Casa" });
  let detail = (await c.req("GET", `/pantries/${created.json.id}`)).json as PantryDetail;
  for (const l of lots) detail = (await c.req("POST", `/pantries/${detail.id}/lots`, l)).json as PantryDetail;
  return detail;
}

const lotOf = (p: PantryDetail, ingredient: string, state?: string): PantryLot => p.lots.find((l) => l.ingredient.id === ingredient && (!state || l.quantityState === state))!;

async function eventsOf(pantryId: string) {
  return ctx.db.select().from(s.inventoryEvents).where(eq(s.inventoryEvents.pantryId, pantryId)).orderBy(asc(s.inventoryEvents.createdAt), asc(s.inventoryEvents.id));
}

describe("«Finito» (frigo.md §4.3)", () => {
  it("one lot becomes absent, once, even when the phone sends it again; who and when are recorded", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryWith(a, [
      { ingredientId: latte, quantityState: "known", quantity: { value: "1", unit: "l" } },
      { ingredientId: latte, quantityState: "present_unknown" },
    ]);
    const lot = lotOf(p, latte, "known");
    const body = { operationId: op(), type: "finished", adjustments: [{ ingredientId: latte, lotId: lot.id }] };

    const results = await Promise.all([1, 2, 3].map(() => a.req("POST", `/pantries/${p.id}/inventory-events`, body)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const after = (results[0]!.json as InventoryEventResult).pantry;
    const done = after.lots.find((l) => l.id === lot.id)!;
    expect(done.quantityState).toBe("absent");
    expect(done.quantity).toBeNull();
    expect(done.lastEvent).toMatchObject({ type: "finished", byMe: true, by: null, reason: null, quantity: null });
    // Only that lot: the other one of the same ingredient is still there.
    expect(lotOf(after, latte, "present_unknown").lastEvent).toBeNull();

    const events = (await eventsOf(p.id)).filter((e) => e.type === "finished");
    expect(events).toHaveLength(1);
    expect(events[0]!.createdByPrincipalId).toBe((await a.req("GET", "/me")).json.principalId);
    expect(events[0]!.result).toMatchObject({ lots: [{ lotId: lot.id, before: { quantityState: "known", quantity: { value: "1", unit: "l" } }, after: { quantityState: "absent", quantity: null } }] });

    // The same id with another content is not a retry.
    const other = await a.req("POST", `/pantries/${p.id}/inventory-events`, { ...body, adjustments: [{ ingredientId: latte }] });
    expect(other.status).toBe(409);
    expect(other.json.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("on the ingredient, every lot of it becomes absent, «ce l'ho ma non so quanto» included", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const burro = await ingredientId(a, "burro");
    const p = await pantryWith(a, [
      { ingredientId: latte, quantityState: "known", quantity: { value: "1", unit: "l" } },
      { ingredientId: latte, quantityState: "present_unknown" },
      { ingredientId: burro, quantityState: "known", quantity: { value: "250", unit: "g" } },
    ]);
    const res = await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "finished", adjustments: [{ ingredientId: latte }] });
    expect(res.status).toBe(201);
    const lots = (res.json as InventoryEventResult).pantry.lots;
    expect(lots.filter((l) => l.ingredient.id === latte).map((l) => l.quantityState)).toEqual(["absent", "absent"]);
    expect(lots.find((l) => l.ingredient.id === burro)!.quantity).toEqual({ value: "250", unit: "g" });
  });

  it("finished lots do not count in the limit of 300 (frigo.md A.1)", async () => {
    const a = await ctx.account();
    const burro = await ingredientId(a, "burro");
    const p = await pantryWith(a, [{ ingredientId: burro, quantityState: "present_unknown" }]);
    await ctx.db.execute(
      sql`insert into pantry_lots (pantry_id, ingredient_id, quantity_state) select ${p.id}, ${burro}, 'absent' from generate_series(1, 299)`,
    );
    expect((await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: burro, quantityState: "present_unknown" })).status).toBe(201);
    expect((await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: burro, quantityState: "present_unknown" })).status).toBe(201);
    await ctx.db.execute(
      sql`insert into pantry_lots (pantry_id, ingredient_id, quantity_state) select ${p.id}, ${burro}, 'present_unknown' from generate_series(1, 297)`,
    );
    expect((await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: burro, quantityState: "present_unknown" })).status).toBe(409);
    // Finished lots stay as history, but under a hard cap of 2000 rows.
    await ctx.db.execute(sql`update pantry_lots set quantity_state = 'absent' where pantry_id = ${p.id}`);
    await ctx.db.execute(
      sql`insert into pantry_lots (pantry_id, ingredient_id, quantity_state) select ${p.id}, ${burro}, 'absent' from generate_series(1, 1401)`,
    );
    const full = await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: burro, quantityState: "present_unknown" });
    expect(full.status).toBe(409);
    expect(full.json.error.message).toMatch(/Finiti/);
  });
});

describe("«Buttato» (frigo.md §4.3)", () => {
  it("a part, then the rest: never below zero, with the reason; the part shows as the latest event", async () => {
    const a = await ctx.account();
    const latte = await ingredientId(a, "latte intero");
    const p = await pantryWith(a, [{ ingredientId: latte, quantityState: "known", quantity: { value: "0.5", unit: "l" } }]);
    const lot = p.lots[0]!;

    const part = await a.req("POST", `/pantries/${p.id}/inventory-events`, {
      operationId: op(),
      type: "discarded",
      adjustments: [{ lotId: lot.id, quantity: { value: "200", unit: "ml" }, reason: "spoiled" }],
    });
    expect(part.status).toBe(201);
    const left = (part.json as InventoryEventResult).pantry.lots[0]!;
    expect(left.quantity).toEqual({ value: "300", unit: "ml" });
    expect(left.lastEvent).toMatchObject({ type: "discarded", reason: "spoiled", quantity: { value: "200", unit: "ml" }, byMe: true });

    const body = { operationId: op(), type: "discarded", adjustments: [{ lotId: lot.id, quantity: { value: "0.4", unit: "l" } }] };
    const all = await Promise.all([1, 2].map(() => a.req("POST", `/pantries/${p.id}/inventory-events`, body)));
    expect(all.map((r) => r.status).sort()).toEqual([200, 201]);
    for (const r of all) expect((r.json as InventoryEventResult).notSubtracted).toEqual([{ ingredientId: latte, quantity: { value: "100", unit: "ml" } }]);
    const gone = (all[0]!.json as InventoryEventResult).pantry.lots[0]!;
    expect(gone.quantityState).toBe("absent");
    expect(gone.lastEvent).toMatchObject({ type: "discarded", reason: null, quantity: null });

    // A third time on a lot that is already gone changes nothing and goes nowhere below zero.
    const again = await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "discarded", adjustments: [{ lotId: lot.id }] });
    expect(again.status).toBe(201);
    expect((again.json as InventoryEventResult).pantry.lots[0]!.quantityState).toBe("absent");
    const rows = await ctx.db.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, p.id));
    expect(rows.every((r) => r.quantity === null || Number(r.quantity) >= 0)).toBe(true);
  });

  it("the whole lot when no quantity is given, «non so quanto» too; a part of an unknown or of another unit is refused", async () => {
    const a = await ctx.account();
    const basilico = await ingredientId(a, "basilico");
    const burro = await ingredientId(a, "burro");
    const p = await pantryWith(a, [
      { ingredientId: basilico, quantityState: "present_unknown" },
      { ingredientId: burro, quantityState: "known", quantity: { value: "250", unit: "g" } },
    ]);
    const unknown = lotOf(p, basilico);
    const known = lotOf(p, burro);
    const partOfUnknown = await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "discarded", adjustments: [{ lotId: unknown.id, quantity: { value: "10", unit: "g" } }] });
    expect(partOfUnknown.status).toBe(422);
    const otherUnit = await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "discarded", adjustments: [{ lotId: known.id, quantity: { value: "1", unit: "piece" } }] });
    expect(otherUnit.status).toBe(422);
    const zero = await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "discarded", adjustments: [{ lotId: known.id, quantity: { value: "0", unit: "g" } }] });
    expect(zero.status).toBe(422);
    // Nothing of a refused request was applied.
    expect(((await a.req("GET", `/pantries/${p.id}`)).json as PantryDetail).lots.map((l) => l.quantityState).sort()).toEqual(["known", "present_unknown"]);

    const res = await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "discarded", adjustments: [{ lotId: unknown.id, reason: "expired" }] });
    expect(res.status).toBe(201);
    expect(lotOf((res.json as InventoryEventResult).pantry, basilico).lastEvent).toMatchObject({ type: "discarded", reason: "expired", quantity: null });
  });
});

describe("ids that are not yours", () => {
  it("a lot of another pantry, a lot of another ingredient, a foreign pantry or a malformed id: 404, and nothing moves", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const burro = await ingredientId(a, "burro");
    const latte = await ingredientId(a, "latte intero");
    const mine = await pantryWith(a, [{ ingredientId: burro, quantityState: "known", quantity: { value: "250", unit: "g" } }]);
    const theirs = await pantryWith(b, [{ ingredientId: burro, quantityState: "known", quantity: { value: "100", unit: "g" } }]);
    const theirLot = theirs.lots[0]!.id;
    const post = (c: Client, pantryId: string, body: object) => c.req("POST", `/pantries/${pantryId}/inventory-events`, { operationId: op(), ...body });

    expect((await post(a, mine.id, { type: "finished", adjustments: [{ ingredientId: burro, lotId: theirLot }] })).status).toBe(404);
    expect((await post(a, mine.id, { type: "discarded", adjustments: [{ lotId: theirLot }] })).status).toBe(404);
    expect((await post(a, mine.id, { type: "finished", adjustments: [{ ingredientId: latte, lotId: mine.lots[0]!.id }] })).status).toBe(404);
    expect((await post(a, mine.id, { type: "finished", adjustments: [{ ingredientId: latte }] })).status).toBe(404);
    expect((await post(a, theirs.id, { type: "finished", adjustments: [{ ingredientId: burro }] })).status).toBe(404);
    expect((await post(a, "not-a-uuid", { type: "finished", adjustments: [{ ingredientId: burro }] })).status).toBe(404);
    // Two lots, one foreign: the whole request is refused, the own one included.
    expect((await post(a, mine.id, { type: "discarded", adjustments: [{ lotId: mine.lots[0]!.id }, { lotId: theirLot }] })).status).toBe(404);

    expect(((await b.req("GET", `/pantries/${theirs.id}`)).json as PantryDetail).lots[0]!.quantity).toEqual({ value: "100", unit: "g" });
    expect(((await a.req("GET", `/pantries/${mine.id}`)).json as PantryDetail).lots[0]!.quantity).toEqual({ value: "250", unit: "g" });
    expect((await eventsOf(theirs.id)).filter((e) => e.type !== "purchase")).toEqual([]);
  });

  it("an operation id with a colon belongs to the server and is refused", async () => {
    const a = await ctx.account();
    const burro = await ingredientId(a, "burro");
    const p = await pantryWith(a, [{ ingredientId: burro, quantityState: "present_unknown" }]);
    const res = await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: `lot:${p.lots[0]!.id}:v0`, type: "finished", adjustments: [{ ingredientId: burro }] });
    expect(res.status).toBe(422);
  });
});

describe("the correction is a recorded fact (frigo.md §4.3, A.2)", () => {
  it("adding, changing quantity or state, and removing write one event each; a date alone does not", async () => {
    const a = await ctx.account();
    const burro = await ingredientId(a, "burro");
    const sale = await ingredientId(a, "sale fino");
    const p = await pantryWith(a, [
      { ingredientId: burro, quantityState: "known", quantity: { value: "250", unit: "g" } },
      { ingredientId: sale, quantityState: "present_unknown" },
    ]);
    const lot = lotOf(p, burro);
    let events = await eventsOf(p.id);
    expect(events.map((e) => [e.type, e.operationId])).toEqual([
      ["purchase", `lot:${lot.id}:add`],
      ["correction", `lot:${lotOf(p, sale).id}:add`],
    ]);
    expect(events[1]!.adjustments).toEqual([{ lotId: lotOf(p, sale).id, ingredientId: sale, before: null, after: { quantityState: "present_unknown", quantity: null } }]);

    const patch = { expectedVersion: lot.version, quantityState: "known", quantity: { value: "100", unit: "g" } };
    expect((await a.req("PATCH", `/pantries/${p.id}/lots/${lot.id}`, patch)).status).toBe(200);
    expect((await a.req("PATCH", `/pantries/${p.id}/lots/${lot.id}`, patch)).status).toBe(200); // the same desired state again
    const dateOnly = await a.req("PATCH", `/pantries/${p.id}/lots/${lot.id}`, { ...patch, expectedVersion: lot.version + 1, expiresOn: "2030-01-31" });
    expect(dateOnly.status).toBe(200);
    // The same amount in another unit is not a correction either.
    const unitOnly = await a.req("PATCH", `/pantries/${p.id}/lots/${lot.id}`, { ...patch, expectedVersion: lot.version + 2, expiresOn: "2030-01-31", quantity: { value: "0.1", unit: "kg" } });
    expect(unitOnly.status).toBe(200);
    events = await eventsOf(p.id);
    expect(events.filter((e) => e.type === "correction")).toHaveLength(2);
    expect(events.at(-1)!.adjustments).toEqual([
      { lotId: lot.id, ingredientId: burro, before: { quantityState: "known", quantity: { value: "250", unit: "g" } }, after: { quantityState: "known", quantity: { value: "100", unit: "g" } } },
    ]);

    // A finished lot brought back by hand: a correction, and «Finito» is no longer its latest word.
    await a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "finished", adjustments: [{ ingredientId: sale }] });
    const finished = lotOf(((await a.req("GET", `/pantries/${p.id}`)).json as PantryDetail), sale);
    expect(finished.lastEvent?.type).toBe("finished");
    const back = await a.req("PATCH", `/pantries/${p.id}/lots/${finished.id}`, { expectedVersion: finished.version, quantityState: "present_unknown" });
    expect(lotOf(back.json as PantryDetail, sale).lastEvent).toBeNull();

    expect((await a.req("DELETE", `/pantries/${p.id}/lots/${lot.id}`)).status).toBe(204);
    expect((await a.req("DELETE", `/pantries/${p.id}/lots/${lot.id}`)).status).toBe(404);
    const last = (await eventsOf(p.id)).at(-1)!;
    expect(last.type).toBe("correction");
    expect(last.adjustments).toEqual([{ lotId: lot.id, ingredientId: burro, before: { quantityState: "known", quantity: { value: "0.1", unit: "kg" } }, after: null }]);
  });
});

describe("a house pantry (condivisione.md §6.1, frigo.md §8.3)", () => {
  it("every member marks finished or thrown away; the others see who; an ex member and a stranger get 404", async () => {
    const admin = await ctx.account();
    const member = await ctx.account();
    const ex = await ctx.account();
    const stranger = await ctx.account();
    const house = (await admin.req("POST", "/houses", { name: "Casa Prova", displayName: "Anna" })).json as HouseDetail;
    const { token } = (await admin.req("POST", `/houses/${house.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
    await member.req("POST", "/houses/join", { token, displayName: "Marco" });
    await ex.req("POST", "/houses/join", { token, displayName: "Ugo" });
    expect((await ex.req("POST", `/houses/${house.id}/leave`, {})).status).toBe(200);

    const latte = await ingredientId(admin, "latte intero");
    const burro = await ingredientId(admin, "burro");
    const pantry = (await admin.req("POST", `/houses/${house.id}/pantries`, { name: "Dispensa di casa" })).json as PantrySummary;
    await admin.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: latte, quantityState: "present_unknown" });
    const p = (await admin.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: burro, quantityState: "known", quantity: { value: "250", unit: "g" } })).json as PantryDetail;

    for (const outsider of [ex, stranger]) {
      expect((await outsider.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "finished", adjustments: [{ ingredientId: latte }] })).status).toBe(404);
      expect((await outsider.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "discarded", adjustments: [{ lotId: lotOf(p, burro).id }] })).status).toBe(404);
    }

    expect((await member.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: op(), type: "finished", adjustments: [{ ingredientId: latte }] })).status).toBe(201);
    const thrown = await member.req("POST", `/pantries/${p.id}/inventory-events`, {
      operationId: op(),
      type: "discarded",
      adjustments: [{ lotId: lotOf(p, burro).id, quantity: { value: "50", unit: "g" }, reason: "expired" }],
    });
    expect(thrown.status).toBe(201);
    // Marco sees it as his; Anna sees Marco's name from the house, nothing from his account.
    expect(lotOf((thrown.json as InventoryEventResult).pantry, latte).lastEvent).toMatchObject({ byMe: true, by: null });
    const seen = (await admin.req("GET", `/pantries/${p.id}`)).json as PantryDetail;
    expect(lotOf(seen, latte).lastEvent).toMatchObject({ type: "finished", byMe: false, by: { name: "Marco", inHouse: true } });
    expect(lotOf(seen, burro).lastEvent).toMatchObject({ type: "discarded", byMe: false, by: { name: "Marco", inHouse: true }, reason: "expired", quantity: { value: "50", unit: "g" } });
    expect(lotOf(seen, burro).quantity).toEqual({ value: "200", unit: "g" });

    // Marco leaves: his events keep his name, marked as no longer in the house (condivisione.md §6.2).
    expect((await member.req("POST", `/houses/${house.id}/leave`, {})).status).toBe(200);
    const later = (await admin.req("GET", `/pantries/${p.id}`)).json as PantryDetail;
    expect(lotOf(later, latte).lastEvent?.by).toEqual({ name: "Marco", inHouse: false });
  });
});
