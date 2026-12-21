import type { ExpirySuggestionsResponse, PantryDetail, PantryOutlook } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 4 of docs/algoritmi/frigo.md §10: storage place, «aperto il», proposed expiry dates,
 * «L'ho aperto» (including multipack split), «Ancora buono» with history event, outlook.expiring,
 * and rollback compatibility (expires_on with null expiry_source reads as "user").
 */

const FIXED_NOW = new Date("2026-12-21T11:00:00Z"); // 2026-12-21 in Europe/Rome

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => FIXED_NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}

async function createPantry(c: Client, name = "Casa"): Promise<PantryDetail> {
  const created = await c.req("POST", "/pantries", { name });
  expect(created.status).toBe(201);
  return (await c.req("GET", `/pantries/${created.json.id}`)).json as PantryDetail;
}

async function eventsOf(pantryId: string) {
  return ctx.db.select().from(s.inventoryEvents).where(eq(s.inventoryEvents.pantryId, pantryId)).orderBy(asc(s.inventoryEvents.createdAt), asc(s.inventoryEvents.id));
}

describe("POST /pantries/:id/expiry-suggestions (frigo.md §6.2, A.3)", () => {
  it("proposes storage and conservative expiry dates from the catalogue for all 4 actions", async () => {
    const a = await ctx.account();
    const p = await createPantry(a);
    const panna = await ingredientId(a, "panna da cucina");
    const pollo = await ingredientId(a, "petto di pollo");
    const sale = await ingredientId(a, "sale fino");

    const res = await a.req("POST", `/pantries/${p.id}/expiry-suggestions`, {
      items: [
        // panna: default pantry, closed 90-180d -> +90d = 2027-03-21
        { ingredientId: panna, action: "add" },
        // panna opened in fridge with existing date 2027-03-21 -> +2d = 2026-12-23
        { ingredientId: panna, action: "open", storage: "fridge", currentExpiresOn: "2027-03-21", currentSource: "user" },
        // pollo moved to freezer -> +90d = 2027-03-21
        { ingredientId: pollo, action: "to_freezer", storage: "freezer", currentExpiresOn: "2026-12-23", currentSource: "user" },
        // pollo thawed from freezer -> fridge open min (+1d = 2026-12-22)
        { ingredientId: pollo, action: "from_freezer", storage: "fridge", currentExpiresOn: "2027-03-21", currentSource: "suggested" },
        // user-written date on add is never overwritten
        { ingredientId: pollo, action: "add", storage: "fridge", currentExpiresOn: "2026-12-29", currentSource: "user" },
        // ingredient without shelfLife in catalogue -> null suggestion, storage from department
        { ingredientId: sale, action: "add" },
      ],
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const body = res.json as ExpirySuggestionsResponse;
    expect(body.today).toBe("2026-12-21");
    expect(body.items).toEqual([
      { ingredientId: panna, lotId: null, action: "add", storage: "pantry", suggestedExpiresOn: "2027-03-21" },
      { ingredientId: panna, lotId: null, action: "open", storage: "fridge", suggestedExpiresOn: "2026-12-23" },
      { ingredientId: pollo, lotId: null, action: "to_freezer", storage: "freezer", suggestedExpiresOn: "2027-03-21" },
      { ingredientId: pollo, lotId: null, action: "from_freezer", storage: "fridge", suggestedExpiresOn: "2026-12-22" },
      { ingredientId: pollo, lotId: null, action: "add", storage: "fridge", suggestedExpiresOn: "2026-12-29" },
      { ingredientId: sale, lotId: null, action: "add", storage: "pantry", suggestedExpiresOn: null },
    ]);
  });

  it("answers 404 on foreign or malformed pantry id and foreign lotId, 401 for guest", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const guest = new Client(ctx.app);
    const pA = await createPantry(a);
    const pB = await createPantry(b);
    const latte = await ingredientId(a, "latte intero");
    const addedB = (await b.req("POST", `/pantries/${pB.id}/lots`, { ingredientId: latte, quantityState: "present_unknown" })).json as PantryDetail;
    const foreignLotId = addedB.lots[0]!.id;

    expect((await b.req("POST", `/pantries/${pA.id}/expiry-suggestions`, { items: [{ ingredientId: latte, action: "add" }] })).status).toBe(404);
    expect((await a.req("POST", "/pantries/not-a-uuid/expiry-suggestions", { items: [{ ingredientId: latte, action: "add" }] })).status).toBe(404);
    expect((await guest.req("POST", `/pantries/${pA.id}/expiry-suggestions`, { items: [{ ingredientId: latte, action: "add" }] })).status).toBe(401);
    expect((await a.req("POST", `/pantries/${pA.id}/expiry-suggestions`, { items: [{ ingredientId: latte, lotId: foreignLotId, action: "open" }] })).status).toBe(404);
  });
});

describe("storage, «L'ho aperto», «Ancora buono» and rollback compatibility", () => {
  it("stores storage/expirySource/packageQuantity and reads legacy null expiry_source as user", async () => {
    const a = await ctx.account();
    const p = await createPantry(a);
    const latte = await ingredientId(a, "latte intero");

    // Confirmed suggested expiry
    const r1 = await a.req("POST", `/pantries/${p.id}/lots`, {
      ingredientId: latte,
      quantityState: "known",
      quantity: { value: "1", unit: "l" },
      storage: "fridge",
      expiresOn: "2026-12-26",
      expirySource: "suggested",
    });
    expect(r1.status).toBe(201);
    const lot1 = (r1.json as PantryDetail).lots[0]!;
    expect(lot1).toMatchObject({ storage: "fridge", openedOn: null, expiresOn: "2026-12-26", expirySource: "suggested", expired: false });

    // Date written without expirySource defaults to "user"
    const r2 = await a.req("POST", `/pantries/${p.id}/lots`, {
      ingredientId: latte,
      quantityState: "known",
      quantity: { value: "500", unit: "ml" },
      expiresOn: "2026-12-28",
    });
    expect(r2.status).toBe(201);
    const lot2 = (r2.json as PantryDetail).lots.find((l) => l.expiresOn === "2026-12-28")!;
    expect(lot2.expirySource).toBe("user");

    // Simulate rollback write: expiry_source NULL in DB with expires_on set -> reads as "user"
    await ctx.db.update(s.pantryLots).set({ expirySource: null }).where(eq(s.pantryLots.id, lot2.id));
    const reloaded = (await a.req("GET", `/pantries/${p.id}`)).json as PantryDetail;
    expect(reloaded.lots.find((l) => l.id === lot2.id)!.expirySource).toBe("user");
  });

  it("«L'ho aperto» sets openedOn on a single lot and splits one package off a multipack without writing a quantity event", async () => {
    const a = await ctx.account();
    const p = await createPantry(a);
    const latte = await ingredientId(a, "latte intero");

    // Single lot: opens in place
    const singleRes = await a.req("POST", `/pantries/${p.id}/lots`, {
      ingredientId: latte,
      quantityState: "known",
      quantity: { value: "1", unit: "l" },
      storage: "fridge",
      expiresOn: "2026-12-28",
      expirySource: "user",
      packageQuantity: { value: "1", unit: "l" },
    });
    const singleLot = (singleRes.json as PantryDetail).lots[0]!;
    const opened = await a.req("POST", `/pantries/${p.id}/lots/${singleLot.id}/open`, {
      expectedVersion: singleLot.version,
      expiresOn: "2026-12-24",
      expirySource: "suggested",
    });
    expect(opened.status).toBe(200);
    expect((opened.json as PantryDetail).lots).toHaveLength(1);
    expect((opened.json as PantryDetail).lots[0]).toMatchObject({
      id: singleLot.id,
      openedOn: "2026-12-21",
      expiresOn: "2026-12-24",
      expirySource: "suggested",
    });

    // Multipack (2 × 1 l): opening splits 1 l opened + 1 l still closed, no new inventory_events
    const multiRes = await a.req("POST", `/pantries/${p.id}/lots`, {
      ingredientId: latte,
      quantityState: "known",
      quantity: { value: "2", unit: "l" },
      storage: "pantry",
      expiresOn: "2027-03-21",
      expirySource: "user",
      packageQuantity: { value: "1", unit: "l" },
    });
    const multiLot = (multiRes.json as PantryDetail).lots.find((l) => l.quantity?.value === "2")!;
    const eventsBefore = (await eventsOf(p.id)).length;

    const split = await a.req("POST", `/pantries/${p.id}/lots/${multiLot.id}/open`, {
      expectedVersion: multiLot.version,
      storage: "fridge",
      expiresOn: "2026-12-24",
      expirySource: "suggested",
    });
    expect(split.status).toBe(200);
    const lotsAfter = (split.json as PantryDetail).lots;
    expect(lotsAfter).toHaveLength(3);
    const remainingClosed = lotsAfter.find((l) => l.id === multiLot.id)!;
    expect(remainingClosed).toMatchObject({ quantity: { value: "1", unit: "l" }, openedOn: null, storage: "pantry", expiresOn: "2027-03-21" });
    const newOpened = lotsAfter.find((l) => l.id !== singleLot.id && l.id !== multiLot.id)!;
    expect(newOpened).toMatchObject({
      quantity: { value: "1", unit: "l" },
      packageQuantity: { value: "1", unit: "l" },
      openedOn: "2026-12-21",
      storage: "fridge",
      expiresOn: "2026-12-24",
      expirySource: "suggested",
    });
    expect((await eventsOf(p.id)).length).toBe(eventsBefore);

    // Version conflict returns 409
    const stale = await a.req("POST", `/pantries/${p.id}/lots/${multiLot.id}/open`, { expectedVersion: multiLot.version });
    expect(stale.status).toBe(409);
  });

  it("«Ancora buono» updates an expired lot with a user date and records a correction event with the old date", async () => {
    const a = await ctx.account();
    const p = await createPantry(a);
    const latte = await ingredientId(a, "latte intero");

    const created = (await a.req("POST", `/pantries/${p.id}/lots`, {
      ingredientId: latte,
      quantityState: "known",
      quantity: { value: "1", unit: "l" },
      storage: "fridge",
      expiresOn: "2026-12-19",
      expirySource: "user",
    })).json as PantryDetail;
    const lot = created.lots[0]!;
    expect(lot.expired).toBe(true);

    // Rejects a past date
    const past = await a.req("POST", `/pantries/${p.id}/lots/${lot.id}/still-good`, { expectedVersion: lot.version, expiresOn: "2026-12-20" });
    expect(past.status).toBe(422);

    // Accepts today or future, marks user source, writes correction event preserving old date
    const ok = await a.req("POST", `/pantries/${p.id}/lots/${lot.id}/still-good`, { expectedVersion: lot.version, expiresOn: "2026-12-23" });
    expect(ok.status).toBe(200);
    const updated = (ok.json as PantryDetail).lots[0]!;
    expect(updated).toMatchObject({ expiresOn: "2026-12-23", expirySource: "user", expired: false });

    const events = await eventsOf(p.id);
    const corr = events.find((e) => e.type === "correction");
    expect(corr).toBeTruthy();
    expect(corr!.adjustments).toEqual([
      expect.objectContaining({
        lotId: lot.id,
        stillGood: true,
        beforeExpiresOn: "2026-12-19",
        afterExpiresOn: "2026-12-23",
      }),
    ]);
  });
});

describe("GET /pantries/:id/outlook expiring (frigo.md §6.3, A.6)", () => {
  it("lists expired and 0–3 day expiring lots in chronological order, ignoring >3 days, undated and absent", async () => {
    const a = await ctx.account();
    const p = await createPantry(a);
    const latte = await ingredientId(a, "latte intero");
    const burro = await ingredientId(a, "burro");
    const pollo = await ingredientId(a, "petto di pollo");
    const pasta = await ingredientId(a, "spaghetti");

    await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: pollo, quantityState: "known", quantity: { value: "300", unit: "g" }, storage: "fridge", expiresOn: "2026-12-20" });
    await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: latte, quantityState: "known", quantity: { value: "1", unit: "l" }, storage: "fridge", expiresOn: "2026-12-21", expirySource: "suggested" });
    await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: burro, quantityState: "present_unknown", storage: "fridge", expiresOn: "2026-12-24" });
    // > 3 days: excluded
    await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: pasta, quantityState: "known", quantity: { value: "500", unit: "g" }, storage: "pantry", expiresOn: "2026-12-25" });
    // undated: excluded
    await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: pasta, quantityState: "present_unknown", storage: "pantry" });
    // absent: excluded
    await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: latte, quantityState: "absent", expiresOn: "2026-12-21" });

    const res = await a.req("GET", `/pantries/${p.id}/outlook`);
    expect(res.status).toBe(200);
    const outlook = res.json as PantryOutlook;
    expect(outlook.expiring).toMatchObject([
      { ingredient: { name: "petto di pollo" }, expiresOn: "2026-12-20", status: "expired", daysLeft: -1, storage: "fridge" },
      { ingredient: { name: "latte intero" }, expiresOn: "2026-12-21", status: "expiring", daysLeft: 0, expirySource: "suggested" },
      { ingredient: { name: "burro" }, expiresOn: "2026-12-24", status: "expiring", daysLeft: 3, quantity: null },
    ]);
  });
});
