import type { Meal, ShoppingList } from "@boh/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { calendarOf, input, put, recipe, shop } from "./week.ts";

/**
 * Segnalazione del 24/12/2026: una «Spesa» dal calendario 28/12–3/1 sembrava senza qualche pasto, e le righe
 * Aglio e Basilico non nominavano «Gnocchi alla sorrentina». Every meal of the days counts, wherever it was
 * dragged, whatever it was replaced with, every dish of a slot, and each row names every recipe in it.
 * Here it is 00:30 of Monday 28 December in Rome, still Sunday in UTC.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => new Date("2026-12-27T23:30:00Z") });
});
afterAll(async () => ctx?.dispose());

const titlesOf = (l: ShoppingList, name: string) =>
  l.items
    .filter((i) => i.origin === "recipe" && i.name.toLowerCase().includes(name))
    .flatMap((i) => i.content!.recipes.map((r) => r.title))
    .sort();

async function move(c: Client, meal: Meal, change: Record<string, unknown>): Promise<Meal> {
  const res = await c.req("PATCH", `/meals/${meal.id}`, { expectedVersion: meal.version, ...change });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as Meal;
}

describe("a list from the calendar takes every meal of its days", () => {
  it("dragged, replaced, several dishes in a slot, both edge days; rows name every recipe", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const gnocchi = await recipe(c, input("Gnocchi di prova", 4, "800 g di gnocchi\n1 spicchio d'aglio\n6 foglie di basilico\n400 g di passata di pomodoro"));
    const pasta = await recipe(c, input("Pasta di prova", 4, "320 g di spaghetti\n2 spicchi d'aglio\nbasilico q.b."));
    const soup = await recipe(c, input("Zuppa di prova", 2, "200 g di ceci\n1 spicchio d'aglio\n2 foglie di alloro"));
    const salad = await recipe(c, input("Insalata di prova", 2, "1 cespo di lattuga\n4 foglie di basilico"));
    const before = await recipe(c, input("Pasta del giorno prima", 2, "200 g di farfalle"));
    const after = await recipe(c, input("Pasta del giorno dopo", 2, "200 g di penne"));

    // First and last day of the range, and one either side that stays out.
    await put(c, cal.id, "2026-12-27", "dinner", before, 2);
    await put(c, cal.id, "2026-12-28", "lunch", gnocchi, 4);
    await put(c, cal.id, "2027-01-03", "dinner", pasta, 4);
    await put(c, cal.id, "2027-01-04", "lunch", after, 2);
    // Two dishes in one slot.
    await put(c, cal.id, "2026-12-30", "dinner", soup, 2);
    await put(c, cal.id, "2026-12-30", "dinner", salad, 2);
    // Dragged from outside the range into it, and from one day of it to another.
    const dragged = await put(c, cal.id, "2027-01-05", "dinner", soup, 2);
    await move(c, dragged, { date: "2027-01-01" });
    const inside = await put(c, cal.id, "2026-12-29", "lunch", salad, 2);
    await move(c, inside, { date: "2027-01-02", slot: "dinner" });
    // Replaced: the pasta of the 31st becomes gnocchi.
    const replaced = await put(c, cal.id, "2026-12-31", "dinner", pasta, 4);
    await move(c, replaced, { recipeId: gnocchi.id });

    const list = await shop(c, cal.id, { from: "2026-12-28", to: "2027-01-03" });
    expect(list.selections.map((s) => s.title).sort()).toEqual(["Gnocchi di prova", "Gnocchi di prova", "Insalata di prova", "Insalata di prova", "Pasta di prova", "Zuppa di prova", "Zuppa di prova"].sort());
    expect(list.items.map((i) => i.name.toLowerCase()).join(" ")).not.toMatch(/farfalle|penne/);
    expect(titlesOf(list, "aglio")).toEqual(["Gnocchi di prova", "Pasta di prova", "Zuppa di prova"]);
    expect(titlesOf(list, "basilico")).toEqual(["Gnocchi di prova", "Insalata di prova", "Pasta di prova"]);
    expect(titlesOf(list, "alloro")).toEqual(["Zuppa di prova"]);
    // 800 g of gnocchi for each of the two meals of gnocchi.
    expect(list.items.find((i) => i.name.toLowerCase().includes("gnocchi"))!.content!.required).toEqual({ value: "1600", unit: "g" });
  });
});
