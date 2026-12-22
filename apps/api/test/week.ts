import type { CalendarSummary, HouseDetail, HouseInviteCreated, Meal, Recalculation, RecipeDetail, RecipeInput, ShoppingList } from "@boh/contracts";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { expect } from "vitest";
import type { Client } from "./harness.ts";

/** What the tests of «La spesa della settimana» share: recipes, meals, «Fai la spesa», «Aggiorna la lista». */

export const input = (title: string, people: number, ingredients: string, raw?: string): RecipeInput => ({
  title,
  description: null,
  yield: raw ? { raw, kind: "pieces", value: String(people) } : { raw: `${people} persone`, kind: "servings", value: String(people) },
  times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
  difficulty: "easy",
  categories: [],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText(ingredients),
  steps: parseStepsText("Cuocete e servite."),
});

let published = 0;
export async function recipe(c: Client, r: RecipeInput, visibility: "public" | "private" = "private"): Promise<RecipeDetail> {
  // Two public recipes can't share a title.
  const title = visibility === "public" ? `${r.title} ${++published}` : r.title;
  const res = await c.req("POST", "/recipes", { ...r, title, visibility });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as RecipeDetail;
}

export async function calendarOf(c: Client, kind: "me" | "house"): Promise<CalendarSummary> {
  return ((await c.req("GET", "/calendars")).json.items as CalendarSummary[]).find((x) => x.owner.kind === kind)!;
}

export async function put(c: Client, calendarId: string, date: string, slot: string, what: RecipeDetail | string, servings?: number): Promise<Meal> {
  const res = await c.req("POST", `/calendars/${calendarId}/meals`, typeof what === "string" ? { kind: "free", date, slot, text: what } : { kind: "recipe", date, slot, recipeId: what.id, ...(servings ? { servings } : {}) });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Meal;
}

export async function shop(c: Client, calendarId: string, body: Record<string, unknown>, status = 201): Promise<ShoppingList> {
  const res = await c.req("POST", `/calendars/${calendarId}/shopping-list`, body);
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json as ShoppingList;
}

export const get = async (c: Client, id: string) => (await c.req("GET", `/shopping-lists/${id}`)).json as ShoppingList;
export const changesOf = async (c: Client, id: string) => (await get(c, id)).calendar!.changes;

export async function apply(c: Client, list: ShoppingList, preview: Recalculation): Promise<ShoppingList> {
  const res = await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: preview.baseListVersion });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as ShoppingList;
}

/** «Aggiorna la lista»: preview, then apply. */
export async function refresh(c: Client, id: string) {
  const res = await c.req("POST", `/shopping-lists/${id}/recalculate-from-calendar`);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const preview = res.json as Recalculation;
  return { preview, list: await apply(c, await get(c, id), preview) };
}

export const needs = (l: ShoppingList) =>
  Object.fromEntries(l.items.filter((i) => i.origin === "recipe" && i.state === "needed").map((i) => [i.name.toLowerCase(), i.content!.required ? `${i.content!.required.value} ${i.content!.required.unit}` : null]));
export const row = (l: ShoppingList, name: string) => l.items.find((i) => i.name.toLowerCase().includes(name))!;
export const versionOf = (r: RecipeDetail) => r.shownVersion.id;

/** Casa Milano: Bianca and Giulia, with its calendar. */
export async function houseOf(bianca: Client, giulia: Client) {
  const h = (await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json as HouseDetail;
  const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, {})).json as HouseInviteCreated;
  await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" });
  return { bianca, giulia, house: h, cal: await calendarOf(bianca, "house") };
}
