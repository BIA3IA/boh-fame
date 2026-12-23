import type { HouseDetail, HouseInviteCreated, PantryOutlook, PantrySummary, Recalculation, ShoppingList } from "@boh/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { apply, calendarOf, get, input, put, recipe, versionOf } from "./week.ts";

/**
 * «Fai una lista» (docs/algoritmi/spesa.md §3.6): one call makes the list from the days of the
 * calendar, the chosen «Da ricomprare» and lines written by hand. Sunday 20 December 2026 here.
 */

const NOW = new Date("2026-12-20T10:00:00.000Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

const MON = "2026-12-21";
const SUN = "2026-12-27";
const CARBONARA = "200 g di spaghetti\n150 g di guanciale\n2 uova\n60 g di pecorino\npepe nero q.b.";

let keySeq = 0;
const key = () => `00000000-0000-4000-9000-${String(++keySeq).padStart(12, "0")}`;
const guided = (c: Client, body: Record<string, unknown>, k = key()) => c.req("POST", "/shopping-lists/guided", body, { "idempotency-key": k });
async function made(c: Client, body: Record<string, unknown>): Promise<ShoppingList> {
  const res = await guided(c, body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as ShoppingList;
}

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}
const pantryOf = async (c: Client, path = "/pantries") => (await c.req("POST", path, { name: "Casa" })).json as PantrySummary;
const staple = async (c: Client, pantryId: string, ingredient: string) => {
  const res = await c.req("PUT", `/pantries/${pantryId}/staples/${ingredient}`, {});
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
};
const byOrigin = (l: ShoppingList, origin: string) => l.items.filter((i) => i.origin === origin).map((i) => i.name).sort();
const listCount = async (c: Client) => ((await c.req("GET", "/shopping-lists")).json.items as unknown[]).length;

describe("«Fai una lista»", () => {
  it("only lines written by hand: one row each, none empty or twice; the same request again makes no second list", async () => {
    const c = await ctx.account();
    const body = { freeItems: ["Latte", "  latte ", "pane   integrale", "carta forno"] };
    const k = key();
    const first = await guided(c, body, k);
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    const list = first.json as ShoppingList;
    expect(byOrigin(list, "manual")).toEqual(["Latte", "carta forno", "pane integrale"].sort());
    expect(list.selections).toEqual([]);
    expect(list.items.every((i) => i.department === "altro" && i.quantityText === null)).toBe(true);
    const again = await guided(c, body, k);
    expect(again.json.id).toBe(list.id);
    expect(await listCount(c)).toBe(1);
  });

  it("two taps at once with the same key: one list, both get it", async () => {
    const c = await ctx.account();
    const k = key();
    const [a, b] = await Promise.all([guided(c, { freeItems: ["pane"] }, k), guided(c, { freeItems: ["pane"] }, k)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.json.id).toBe(b.json.id);
    expect(await listCount(c)).toBe(1);
  });

  it("refuses a request with nothing in it, and «Da ricomprare» that is not to buy any more", async () => {
    const c = await ctx.account();
    expect((await guided(c, {})).status).toBe(422);
    const p = await pantryOf(c);
    const res = await guided(c, { pantryId: p.id, restockIngredientIds: [await ingredientId(c, "latte intero")] });
    expect([res.status, res.json.error.message]).toEqual([422, "Non c'è più niente da mettere in lista: quello da ricomprare è già stato preso."]);
    expect(await listCount(c)).toBe(0);
  });

  it("the days of the calendar, the chosen «Da ricomprare» and the hand lines; a staple the recipe also uses keeps its row", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const carbonara = await recipe(c, input("Carbonara", 2, CARBONARA));
    const meal = await put(c, cal.id, MON, "dinner", carbonara, 2);
    const p = await pantryOf(c);
    const [guanciale, latte, burro] = [await ingredientId(c, "guanciale"), await ingredientId(c, "latte intero"), await ingredientId(c, "burro")];
    for (const i of [guanciale, latte, burro]) await staple(c, p.id, i);
    const outlook = (await c.req("GET", `/pantries/${p.id}/outlook`)).json as PantryOutlook;
    expect(outlook.restock.map((r) => r.ingredient.id).sort()).toEqual([guanciale, latte, burro].sort());

    const list = await made(c, {
      calendar: { calendarId: cal.id, from: MON, to: SUN },
      pantryId: p.id,
      // The butter was left out on the page.
      restockIngredientIds: [guanciale, latte],
      freeItems: ["Latte intero", "pane"],
    });
    expect(list.selections.map((x) => x.meal?.id)).toEqual([meal.id]);
    // The guanciale is two needs, the recipe's and the finished staple; the milk written by hand is not twice.
    expect(byOrigin(list, "restock")).toEqual(["guanciale", "latte intero"]);
    expect(byOrigin(list, "recipe")).toContain("guanciale");
    expect(byOrigin(list, "manual")).toEqual(["pane"]);
    // Without the recipe the staple stays.
    const res = await c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const after = await apply(c, await get(c, list.id), res.json as Recalculation);
    expect(byOrigin(after, "restock")).toEqual(["guanciale", "latte intero"]);
    // The meal is in this list now: another «Fai una lista» on the same days finds nothing to cook.
    const again = await guided(c, { calendar: { calendarId: cal.id, from: MON, to: SUN } });
    expect(again.status).toBe(422);
  });

  it("someone else's calendar or pantry, or a house of others: 404 and no list", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const calB = await calendarOf(b, "me");
    await put(b, calB.id, MON, "dinner", await recipe(b, input("Carbonara", 2, CARBONARA)), 2);
    expect((await guided(a, { calendar: { calendarId: calB.id, from: MON, to: SUN } })).status).toBe(404);
    expect((await guided(a, { pantryId: (await pantryOf(b)).id, freeItems: ["pane"] })).status).toBe(404);
    const h = (await b.req("POST", "/houses", { name: "Casa B", displayName: "B" })).json as HouseDetail;
    expect((await guided(a, { houseId: h.id, freeItems: ["pane"] })).status).toBe(404);
    expect(await listCount(a)).toBe(0);
  });

  it("a house list: the house's calendar and pantry only, and the other members see it", async () => {
    const bianca = await ctx.account();
    const giulia = await ctx.account();
    const h = (await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json as HouseDetail;
    const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, {})).json as HouseInviteCreated;
    await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" });
    const houseCal = await calendarOf(bianca, "house");
    const mine = await calendarOf(bianca, "me");
    await put(bianca, houseCal.id, MON, "dinner", await recipe(bianca, input("Carbonara", 2, CARBONARA), "public"), 2);
    await put(bianca, mine.id, MON, "lunch", await recipe(bianca, input("Carbonara mia", 2, CARBONARA)), 2);

    // My calendar does not go in a house list, nor my pantry.
    expect((await guided(bianca, { houseId: h.id, calendar: { calendarId: mine.id, from: MON, to: SUN } })).status).toBe(404);
    expect((await guided(bianca, { houseId: h.id, pantryId: (await pantryOf(bianca)).id, freeItems: ["pane"] })).status).toBe(404);
    const housePantry = await pantryOf(bianca, `/houses/${h.id}/pantries`);
    const list = await made(bianca, { houseId: h.id, calendar: { calendarId: houseCal.id, from: MON, to: SUN }, pantryId: housePantry.id, freeItems: ["pane"] });
    expect(list.owner).toMatchObject({ kind: "house", houseId: h.id });
    expect((await giulia.req("GET", `/shopping-lists/${list.id}`)).status).toBe(200);

    // Who has left the house doesn't get a house list back by replaying the key.
    const k = key();
    expect((await guided(giulia, { houseId: h.id, freeItems: ["sale"] }, k)).status).toBe(201);
    expect((await giulia.req("POST", `/houses/${h.id}/leave`, {})).status).toBeLessThan(300);
    expect((await guided(giulia, { houseId: h.id, freeItems: ["sale"] }, k)).status).toBe(404);
  });

  it("the last recipe can be taken out: what was written by hand stays", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Carbonara", 2, CARBONARA));
    const created = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionOf(r) }] });
    expect(created.status).toBe(201);
    const list = created.json as ShoppingList;
    const add = await c.req("POST", `/shopping-lists/${list.id}/items`, { name: "pane" });
    expect(add.status, JSON.stringify(add.json)).toBeLessThan(300);
    const res = await c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const after = await apply(c, await get(c, list.id), res.json as Recalculation);
    expect(after.selections).toEqual([]);
    expect(byOrigin(after, "recipe")).toEqual([]);
    expect(byOrigin(after, "manual")).toEqual(["pane"]);
  });
});
