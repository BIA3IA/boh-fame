import type { CalendarRules, CalendarSummary, HouseDetail, HouseInviteCreated, Meal, MealComment, PantryDetail, PantrySummary, Recalculation, RecipeDetail, RecipeInput, RecipeList, ShoppingItem, ShoppingList } from "@boh/contracts";
import { addDays, parseIngredientsText, parseStepsText, zonedDate } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { testGtin } from "./off-net.ts";

/**
 * The authorization matrix of houses (docs/algoritmi/condivisione.md §12, and the
 * house calendar and its comments of calendario.md A.6): admin, member, ex member, removed,
 * stranger, guest and no session, on every route that takes a house, pantry, list, calendar,
 * meal or comment id. A last test lists the routes the app registers and fails if one of them is
 * missing here, so a new route cannot be born without its access tests.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let versionId: string;
let recipeId: string;
let spaghettiId: string;

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  const c = new Client(ctx.app);
  const list = (await c.req("GET", "/recipes?q=carbonara")).json as RecipeList;
  recipeId = list.items[0]!.id;
  versionId = ((await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail).shownVersion.id;
  spaghettiId = ((await c.req("GET", "/ingredients/suggest?q=spaghetti")).json.items as Array<{ id: string; name: string }>).find((i) => i.name === "spaghetti")!.id;
});
afterAll(async () => ctx?.dispose());

type Who = "admin" | "member" | "ex" | "removed" | "stranger" | "guest" | "none";
const tomorrow = () => addDays(zonedDate(new Date()), 1);

/** A private recipe of the caller, to share with the house. */
function privateRecipe(title: string): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: "4 persone", kind: "servings", value: "4" },
    times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText("320 g di spaghetti\n4 uova"),
    steps: parseStepsText("Cuocete la pasta."),
  };
}
const OUTSIDERS: Who[] = ["ex", "removed", "stranger"];

/** A house with every kind of caller, and something of the house to act on. */
async function world() {
  const clients = {
    admin: await ctx.account(),
    member: await ctx.account(),
    ex: await ctx.account(),
    removed: await ctx.account(),
    stranger: await ctx.account(),
    guest: new Client(ctx.app),
    none: new Client(ctx.app),
  } satisfies Record<Who, Client>;
  await clients.guest.guest();
  const house = (await clients.admin.req("POST", "/houses", { name: "Casa Prova", displayName: "Anna" })).json as HouseDetail;
  const { token } = (await clients.admin.req("POST", `/houses/${house.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
  const member = (await clients.member.req("POST", "/houses/join", { token, displayName: "Marco" })).json as HouseDetail;
  await clients.ex.req("POST", "/houses/join", { token, displayName: "Ugo" });
  expect((await clients.ex.req("POST", `/houses/${house.id}/leave`, {})).status).toBe(200);
  const removed = (await clients.removed.req("POST", "/houses/join", { token, displayName: "Rita" })).json as HouseDetail;
  expect((await clients.admin.req("DELETE", `/houses/${house.id}/members/${removed.me.memberId}`)).status).toBe(200);
  const pantry = (await clients.admin.req("POST", `/houses/${house.id}/pantries`, { name: "Dispensa di casa" })).json as PantrySummary;
  const withLot = (await clients.admin.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: spaghettiId, quantityState: "present_unknown" })).json as PantryDetail;
  const list = (await clients.admin.req("POST", `/houses/${house.id}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }] })).json as ShoppingList;
  const withItem = (await clients.admin.req("POST", `/shopping-lists/${list.id}/items`, { name: "Tovaglioli" })).json as ShoppingList;
  const invite = (await clients.admin.req("POST", `/houses/${house.id}/invites`, {})).json as HouseInviteCreated;
  // The house calendar, two meals in it, and a recipe of Anna shared with the house.
  const calendar = ((await clients.admin.req("GET", "/calendars")).json.items as CalendarSummary[]).find((x) => x.owner.kind === "house" && x.owner.houseId === house.id)!;
  const meal = (await clients.admin.req("POST", `/calendars/${calendar.id}/meals`, { kind: "free", date: tomorrow(), slot: "dinner", text: "pizza fuori" })).json as Meal;
  const other = (await clients.admin.req("POST", `/calendars/${calendar.id}/meals`, { kind: "free", date: tomorrow(), slot: "lunch", text: "da mamma" })).json as Meal;
  // A guest at the table of the first meal (calendario.md §6).
  const withGuest = (await clients.admin.req("POST", `/meals/${meal.id}/guests`, { name: "Luca" })).json as Meal;
  const shared = (await clients.admin.req("POST", "/recipes", privateRecipe("Panettone farcito"))).json as RecipeDetail;
  expect((await clients.admin.req("PUT", `/houses/${house.id}/recipe-shares/${shared.id}`)).status).toBe(200);
  // A comment of each on the dinner (calendario.md §7).
  const adminComment = (await clients.admin.req("POST", `/meals/${meal.id}/comments`, { body: "Compro io il pesce" })).json as MealComment;
  const memberComment = (await clients.member.req("POST", `/meals/${meal.id}/comments`, { body: "Io torno tardi" })).json as MealComment;
  const personalMealId = await ownMeal(clients.admin);
  const { rules } = (await clients.admin.req("PUT", `/calendars/${calendar.id}/rules`, { slot: "breakfast", weekday: null, foods: ["dolci"] })).json as CalendarRules;
  const personalCommentId = (await clients.admin.req("POST", `/meals/${personalMealId}/comments`, { body: "Appunto privato" })).json.id as string;
  return {
    personalMealId, personalCommentId,
    c: clients,
    house,
    adminMemberId: house.me.memberId,
    memberId: member.me.memberId,
    pantry,
    lotId: withLot.lots[0]!.id,
    list: withItem,
    itemId: withItem.items.find((i) => i.origin === "manual")!.id,
    inviteId: invite.invite.id,
    /** A link with uses left, made before «Rita» was removed. */
    oldToken: token,
    calendarId: calendar.id,
    ruleId: rules[0]!.id,
    mealId: meal.id,
    otherMealId: other.id,
    guestId: withGuest.table!.guests[0]!.id,
    sharedRecipeId: shared.id,
    adminCommentId: adminComment.id,
    memberCommentId: memberComment.id,
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** A personal pantry or list of the caller (for «Porta in casa»). */
async function ownPantry(c: Client) {
  return ((await c.req("POST", "/pantries", { name: "Mia" })).json as PantrySummary).id;
}
async function ownRecipe(c: Client) {
  return ((await c.req("POST", "/recipes", privateRecipe("Ricetta mia"))).json as RecipeDetail).id;
}
/** A meal of the caller's personal calendar, with private comments (calendario.md §7.1). */
/** A meal of one's own calendar; with options, one to be decided. */
async function ownMeal(c: Client, options?: string[]) {
  const mine = ((await c.req("GET", "/calendars")).json.items as CalendarSummary[]).find((x) => x.owner.kind === "me")!;
  return ((await c.req("POST", `/calendars/${mine.id}/meals`, options ? { kind: "undecided", date: tomorrow(), slot: "lunch", options: options.map((text) => ({ kind: "free", text })) } : { kind: "free", date: tomorrow(), slot: "lunch", text: "insalata" })).json as Meal).id;
}
async function ownList(c: Client) {
  return ((await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionId }] })).json as ShoppingList).id;
}

/**
 * A meal to be decided in the house, with an option of each and one of each withdrawn
 * (calendario-proposte.md A.6); one per house, made by the members whoever then tries.
 */
const choices = new WeakMap<object, Promise<Choice>>();
interface Choice {
  mealId: string;
  admin: { open: string; withdrawn: string };
  member: { open: string; withdrawn: string };
  /** An open option of another meal to be decided of the same house. */
  elsewhere: string;
}
function choice(w: World): Promise<Choice> {
  const made = choices.get(w) ?? makeChoice(w);
  choices.set(w, made);
  return made;
}
async function makeChoice(w: World): Promise<Choice> {
  const meal = (await w.c.admin.req("POST", `/calendars/${w.calendarId}/meals`, { kind: "undecided", date: tomorrow(), slot: "snack" })).json as Meal;
  const add = async (who: "admin" | "member", text: string) => (await w.c[who].req("POST", `/meals/${meal.id}/options`, { option: { kind: "free", text } })).json.optionId as string;
  const both = async (who: "admin" | "member") => {
    const withdrawn = await add(who, `ritirata ${who}`);
    expect((await w.c[who].req("DELETE", `/meals/${meal.id}/options/${withdrawn}`)).status).toBe(204);
    return { open: await add(who, `aperta ${who}`), withdrawn };
  };
  const other = (await w.c.admin.req("POST", `/calendars/${w.calendarId}/meals`, { kind: "undecided", date: addDays(tomorrow(), 1), slot: "snack", options: [{ kind: "free", text: "altrove" }] })).json as Meal;
  return { mealId: meal.id, admin: await both("admin"), member: await both("member"), elsewhere: other.vote!.options[0]!.id };
}
const optionPath = async (w: World, who: Who, whose: "own" | "other", state: "open" | "withdrawn" = "open") => {
  const c = await choice(w);
  const owner = (who === "member") === (whose === "own") ? "member" : "admin";
  return `/meals/${c.mealId}/options/${c[owner][state]}`;
};

interface Case {
  method: string;
  /** The route as registered, for the self-check. */
  route: string;
  /** Tells apart two cases of the same route. */
  label?: string;
  path: (w: World, who: Who) => string | Promise<string>;
  body?: (w: World, who: Who) => unknown | Promise<unknown>;
  admin: number;
  member: number;
}

const H = (w: World) => `/houses/${w.house.id}`;
const P = (w: World) => `/pantries/${w.pantry.id}`;
const L = (w: World) => `/shopping-lists/${w.list.id}`;
const C = (w: World) => `/calendars/${w.calendarId}`;
/** A recipe in the house calendar, the only one: something to buy for, in no list yet. */
const recipeMeal = async (w: World, slot: string) => {
  await ctx.db.execute(sql`delete from meals where calendar_id = ${w.calendarId} and kind = 'recipe'`);
  expect((await w.c.admin.req("POST", `${C(w)}/meals`, { kind: "recipe", date: tomorrow(), slot, recipeId })).status).toBe(201);
};
/** A dish of today, one per house: only from its day on a meal can be skipped (calendario.md §9.3). */
const todays = new WeakMap<object, string>();
const todaysMeal = async (w: World) => {
  if (!todays.has(w)) {
    const res = await w.c.admin.req("POST", `${C(w)}/meals`, { kind: "recipe", date: addDays(tomorrow(), -1), slot: "snack", recipeId });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    todays.set(w, (res.json as Meal).id);
  }
  return todays.get(w)!;
};
/** Leftovers of today, from a dish of yesterday, one per house (§5). */
const leftoversOf = new WeakMap<object, string>();
const todaysLeftovers = async (w: World) => {
  if (!leftoversOf.has(w)) {
    const origin = await w.c.admin.req("POST", `${C(w)}/meals`, { kind: "recipe", date: addDays(tomorrow(), -2), slot: "dinner", recipeId });
    const res = await w.c.admin.req("POST", `${C(w)}/meals`, { kind: "leftovers", date: addDays(tomorrow(), -1), slot: "lunch", leftoversOfMealId: (origin.json as Meal).id, servings: 2 });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    leftoversOf.set(w, (res.json as Meal).id);
  }
  return leftoversOf.get(w)!;
};
const M = (w: World) => `/meals/${w.mealId}`;
const ANY_ID = "00000000-0000-4000-8000-00000000abcd";
const canAct = (who: Who) => who === "admin" || who === "member";
/** One's own comment (an outsider tries the admin's); someone else's (the other one's). */
const ownComment = (w: World, who: Who) => `/meal-comments/${who === "member" ? w.memberCommentId : w.adminCommentId}`;
const othersComment = (w: World, who: Who) => `/meal-comments/${who === "admin" ? w.memberCommentId : w.adminCommentId}`;

const CASES: Case[] = [
  // The house, its members and its links
  { method: "GET", route: "/houses/:id", path: H, admin: 200, member: 200 },
  { method: "PATCH", route: "/houses/:id", path: H, body: async (w) => ({ expectedVersion: (await w.c.admin.req("GET", H(w))).json.version, name: "Casa Nuova" }), admin: 200, member: 403 },
  { method: "DELETE", route: "/houses/:id", path: H, admin: 204, member: 403 },
  { method: "GET", route: "/houses/:id/invites", path: (w) => `${H(w)}/invites`, admin: 200, member: 403 },
  { method: "POST", route: "/houses/:id/invites", path: (w) => `${H(w)}/invites`, body: () => ({}), admin: 201, member: 403 },
  { method: "DELETE", route: "/houses/:id/invites/:inviteId", path: (w) => `${H(w)}/invites/${w.inviteId}`, admin: 204, member: 403 },
  { method: "PATCH", route: "/houses/:id/members/:memberId", path: (w) => `${H(w)}/members/${w.memberId}`, body: () => ({ role: "admin" }), admin: 200, member: 403 },
  { method: "DELETE", route: "/houses/:id/members/:memberId", path: (w, who) => `${H(w)}/members/${who === "member" ? w.adminMemberId : w.memberId}`, admin: 200, member: 403 },
  { method: "POST", route: "/houses/:id/leave", path: (w) => `${H(w)}/leave`, body: (w, who) => (who === "admin" ? { successorMemberId: w.memberId } : {}), admin: 200, member: 200 },
  { method: "GET", route: "/houses/:houseId/pantries", path: (w) => `${H(w)}/pantries`, admin: 200, member: 200 },
  { method: "POST", route: "/houses/:houseId/pantries", path: (w) => `${H(w)}/pantries`, body: () => ({ name: "Cantina" }), admin: 201, member: 201 },
  { method: "GET", route: "/houses/:houseId/shopping-lists", path: (w) => `${H(w)}/shopping-lists`, admin: 200, member: 200 },
  { method: "POST", route: "/houses/:houseId/shopping-lists", path: (w) => `${H(w)}/shopping-lists`, body: () => ({ recipes: [{ recipeVersionId: versionId }] }), admin: 201, member: 201 },
  // House pantries
  { method: "GET", route: "/pantries/:id", path: P, admin: 200, member: 200 },
  { method: "PATCH", route: "/pantries/:id", path: P, body: (w) => ({ name: "Dispensa", expectedVersion: w.pantry.version + 1 }), admin: 200, member: 200 },
  { method: "DELETE", route: "/pantries/:id", path: P, admin: 204, member: 403 },
  { method: "POST", route: "/pantries/:id/lots", path: (w) => `${P(w)}/lots`, body: () => ({ ingredientId: spaghettiId, quantityState: "present_unknown" }), admin: 201, member: 201 },
  { method: "PATCH", route: "/pantries/:id/lots/:lotId", path: (w) => `${P(w)}/lots/${w.lotId}`, body: () => ({ expectedVersion: 0, quantityState: "absent" }), admin: 200, member: 200 },
  { method: "POST", route: "/pantries/:id/lots/:lotId/open", path: (w) => `${P(w)}/lots/${w.lotId}/open`, body: () => ({ expectedVersion: 0 }), admin: 200, member: 200 },
  { method: "POST", route: "/pantries/:id/lots/:lotId/still-good", path: (w) => `${P(w)}/lots/${w.lotId}/still-good`, body: () => ({ expectedVersion: 0, expiresOn: "2099-01-01" }), admin: 200, member: 200 },
  { method: "POST", route: "/pantries/:id/expiry-suggestions", path: (w) => `${P(w)}/expiry-suggestions`, body: () => ({ items: [{ ingredientId: spaghettiId, action: "add", storage: "pantry" }] }), admin: 200, member: 200 },
  { method: "DELETE", route: "/pantries/:id/lots/:lotId", path: (w) => `${P(w)}/lots/${w.lotId}`, admin: 204, member: 204 },
  {
    method: "POST",
    route: "/pantries/:id/inventory-events",
    path: (w) => `${P(w)}/inventory-events`,
    body: (_w, who) => ({ operationId: `acquisto-${who}-0001`, type: "purchase", adjustments: [{ ingredientId: spaghettiId, quantity: { value: "500", unit: "g" } }] }),
    admin: 201,
    member: 201,
  },
  // «Porta in casa» one's own pantry: 200 for a member; outsiders try theirs and get 404.
  {
    method: "POST",
    route: "/pantries/:id/move-to-house",
    path: async (w, who) => `/pantries/${who === "guest" || who === "none" ? w.pantry.id : await ownPantry(w.c[who])}/move-to-house`,
    body: (w) => ({ houseId: w.house.id }),
    admin: 200,
    member: 200,
  },
  { method: "POST", route: "/pantries/:id/copy", path: (w) => `${P(w)}/copy`, admin: 201, member: 201 },
  // «Da tenere sempre» and «Da ricomprare» (frigo.md §8.3): every member, like the lots.
  { method: "GET", route: "/pantries/:id/outlook", path: (w) => `${P(w)}/outlook`, admin: 200, member: 200 },
  { method: "PUT", route: "/pantries/:id/staples/:ingredientId", path: (w) => `${P(w)}/staples/${spaghettiId}`, body: () => ({ threshold: { value: "500", unit: "g" } }), admin: 200, member: 200 },
  { method: "DELETE", route: "/pantries/:id/staples/:ingredientId", path: (w) => `${P(w)}/staples/${spaghettiId}`, admin: 204, member: 204 },
  // House lists
  { method: "GET", route: "/shopping-lists/:id", path: L, admin: 200, member: 200 },
  { method: "PATCH", route: "/shopping-lists/:id", path: L, body: (w) => ({ expectedVersion: w.list.version, status: "archived" }), admin: 200, member: 200 },
  { method: "DELETE", route: "/shopping-lists/:id", path: L, admin: 204, member: 403 },
  { method: "POST", route: "/shopping-lists/:id/items", path: (w) => `${L(w)}/items`, body: () => ({ name: "Pane" }), admin: 201, member: 201 },
  { method: "PATCH", route: "/shopping-lists/:id/items/:itemId", path: (w) => `${L(w)}/items/${w.itemId}`, body: () => ({ expectedVersion: 0, note: "Integrale" }), admin: 200, member: 200 },
  { method: "PUT", route: "/shopping-lists/:id/items/:itemId/check", path: (w) => `${L(w)}/items/${w.itemId}/check`, body: () => ({ checked: true }), admin: 200, member: 200 },
  { method: "POST", route: "/shopping-lists/:id/scan-matches", path: (w) => `${L(w)}/scan-matches`, body: () => ({ gtin: testGtin(50_000) }), admin: 200, member: 200 },
  // Read only: whoever sees the list compares it.
  { method: "GET", route: "/shopping-lists/:id/last-look", path: (w) => `${L(w)}/last-look`, admin: 200, member: 200 },
  {
    method: "PUT",
    route: "/shopping-lists/:id/last-look/:ingredientId",
    // Only what the list's pantry keeps always can be put in.
    path: async (w) => {
      await w.c.admin.req("PUT", `${P(w)}/staples/${spaghettiId}`, {});
      const list = (await w.c.admin.req("POST", `${H(w)}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }], pantryId: w.pantry.id })).json as ShoppingList;
      return `/shopping-lists/${list.id}/last-look/${spaghettiId}`;
    },
    admin: 200,
    member: 200,
  },
  { method: "GET", route: "/shopping-lists/:id/stores", path: (w) => `${L(w)}/stores`, admin: 200, member: 200 },
  { method: "GET", route: "/shopping-lists/:id/pantry-change", path: (w) => `${L(w)}/pantry-change`, admin: 200, member: 200 },
  { method: "GET", route: "/shopping-lists/:id/prices", path: (w) => `${L(w)}/prices`, admin: 200, member: 200 },
  // This list has no store: only who can see it is told so.
  { method: "POST", route: "/shopping-lists/:id/prices", path: (w) => `${L(w)}/prices`, body: (w) => ({ expectedVersion: w.list.version }), admin: 422, member: 422 },
  // «Tovaglioli» was typed by hand: it has no product to choose, and only who can see it is told so.
  { method: "GET", route: "/shopping-lists/:id/items/:itemId/products", path: (w) => `${L(w)}/items/${w.itemId}/products`, admin: 422, member: 422 },
  { method: "PUT", route: "/shopping-lists/:id/items/:itemId/product", path: (w) => `${L(w)}/items/${w.itemId}/product`, body: () => ({ productId: crypto.randomUUID() }), admin: 422, member: 422 },
  { method: "DELETE", route: "/shopping-lists/:id/items/:itemId/product", path: (w) => `${L(w)}/items/${w.itemId}/product`, admin: 422, member: 422 },
  { method: "DELETE", route: "/shopping-lists/:id/items/:itemId", path: (w) => `${L(w)}/items/${w.itemId}`, admin: 204, member: 204 },
  { method: "POST", route: "/shopping-lists/:id/recalculate", path: (w) => `${L(w)}/recalculate`, body: () => ({ recipes: [{ recipeVersionId: versionId, targetYield: { kind: "servings", value: "6" } }] }), admin: 201, member: 201 },
  {
    method: "POST",
    route: "/shopping-lists/:id/apply-recalculation",
    path: (w) => `${L(w)}/apply-recalculation`,
    body: async (w, who) => {
      if (!canAct(who)) return { recalculationId: "00000000-0000-4000-8000-00000000abcd", expectedVersion: w.list.version };
      const r = await w.c[who].req("POST", `${L(w)}/recalculate`, { recipes: [{ recipeVersionId: versionId, targetYield: { kind: "servings", value: "6" } }] });
      return { recalculationId: r.json.recalculationId, expectedVersion: w.list.version };
    },
    admin: 200,
    member: 200,
  },
  {
    method: "POST",
    route: "/shopping-lists/:id/move-to-house",
    path: async (w, who) => `/shopping-lists/${who === "guest" || who === "none" ? w.list.id : await ownList(w.c[who])}/move-to-house`,
    body: (w) => ({ houseId: w.house.id }),
    admin: 200,
    member: 200,
  },
  { method: "POST", route: "/shopping-lists/:id/copy", path: (w) => `${L(w)}/copy`, admin: 201, member: 201 },
  {
    method: "POST",
    route: "/shopping-lists/:id/purchases",
    path: (w) => `${L(w)}/purchases`,
    body: (w, who) => ({
      operationId: `acquisti-${who}-0001`,
      pantryId: w.pantry.id,
      lines: [{ itemId: w.list.items.find((i) => i.content?.ingredientId)!.id, quantity: { value: "500", unit: "g" } }],
    }),
    admin: 201,
    member: 201,
  },
  // The house calendar (calendario.md A.6): every member reads and changes everything.
  { method: "GET", route: "/calendars/:id/days", path: (w) => `${C(w)}/days?from=${tomorrow()}&to=${addDays(tomorrow(), 6)}`, admin: 200, member: 200 },
  { method: "GET", route: "/calendars/:id/shopping-list/preview", path: (w) => `${C(w)}/shopping-list/preview?from=${tomorrow()}&to=${tomorrow()}`, admin: 200, member: 200 },
  {
    method: "POST",
    route: "/calendars/:id/shopping-list",
    path: async (w) => {
      await recipeMeal(w, "dessert");
      return `${C(w)}/shopping-list`;
    },
    body: () => ({ from: tomorrow(), to: tomorrow() }),
    admin: 201,
    member: 201,
  },
  {
    method: "POST",
    route: "/shopping-lists/:id/recalculate-from-calendar",
    path: async (w) => {
      await recipeMeal(w, "dessert");
      const list = (await w.c.admin.req("POST", `${C(w)}/shopping-list`, { from: tomorrow(), to: tomorrow() })).json as ShoppingList;
      await recipeMeal(w, "snack");
      return `/shopping-lists/${list.id}/recalculate-from-calendar`;
    },
    admin: 201,
    member: 201,
  },
  { method: "PATCH", route: "/calendars/:id", path: C, body: () => ({ expectedVersion: 0, pinnedSlots: ["dessert"] }), admin: 200, member: 200 },
  // «Regole dei pasti» (calendario.md §14 step 10): of the whole house, like the rest of the calendar.
  { method: "PUT", route: "/calendars/:id/rules", path: (w) => `${C(w)}/rules`, body: () => ({ slot: "dinner", weekday: 4, foods: ["pesce"] }), admin: 200, member: 200 },
  { method: "DELETE", route: "/calendars/:id/rules/:ruleId", path: (w) => `${C(w)}/rules/${w.ruleId}`, admin: 200, member: 200 },
  // «Riempi i giorni vuoti» (calendario.md §4.3): anyone in the house asks for proposals and puts them.
  { method: "POST", route: "/calendars/:id/fill/preview", path: (w) => `${C(w)}/fill/preview`, body: () => ({ from: tomorrow(), to: tomorrow(), slots: ["dinner"] }), admin: 200, member: 200 },
  { method: "POST", route: "/calendars/:id/fill", path: (w) => `${C(w)}/fill`, body: () => ({ items: [{ date: tomorrow(), slot: "dinner", recipeId: ANY_ID }] }), admin: 201, member: 201 },
  { method: "POST", route: "/calendars/:id/suggestions", path: (w) => `${C(w)}/suggestions`, body: () => ({ date: tomorrow(), slot: "dinner" }), admin: 200, member: 200 },
  { method: "POST", route: "/calendars/:id/meals", path: (w) => `${C(w)}/meals`, body: () => ({ kind: "free", date: tomorrow(), slot: "dinner", text: "avanzi" }), admin: 201, member: 201 },
  { method: "PATCH", route: "/meals/:id", path: M, body: () => ({ expectedVersion: 0, note: "compro io il pesce" }), admin: 200, member: 200 },
  { method: "POST", route: "/meals/:id/copy", path: (w) => `${M(w)}/copy`, body: () => ({ date: addDays(tomorrow(), 1), slot: "dinner" }), admin: 201, member: 201 },
  { method: "DELETE", route: "/meals/:id", path: (w) => `${M(w)}?expectedVersion=0`, admin: 204, member: 204 },
  { method: "POST", route: "/meals/:id/restore", path: (w) => `${M(w)}/restore`, admin: 200, member: 200 },
  // «Ho cucinato» and «Saltato» are of the whole house (calendario.md §9): whoever is in marks and unmarks.
  { method: "POST", route: "/meals/:id/skip", path: async (w) => `/meals/${await todaysMeal(w)}/skip`, admin: 200, member: 200 },
  { method: "DELETE", route: "/meals/:id/skip", path: (w) => `${M(w)}/skip`, admin: 200, member: 200 },
  { method: "POST", route: "/meals/:id/eaten", path: async (w) => `/meals/${await todaysLeftovers(w)}/eaten`, admin: 200, member: 200 },
  { method: "DELETE", route: "/meals/:id/cooked", path: (w) => `${M(w)}/cooked?expectedVersion=0`, admin: 200, member: 200 },
  {
    method: "POST",
    route: "/cooking-records",
    label: "su un pasto di casa",
    path: () => "/cooking-records",
    body: async (w) => ({ operationId: crypto.randomUUID(), recipeVersionId: versionId, mealId: await todaysMeal(w), consumption: null }),
    admin: 201,
    member: 201,
  },
  {
    method: "POST",
    route: "/cooking-records/preview",
    label: "su un pasto di casa",
    path: () => "/cooking-records/preview",
    body: (w) => ({ recipe: { recipeVersionId: versionId }, pantryId: w.pantry.id, mealId: w.mealId }),
    admin: 200,
    member: 200,
  },
  {
    method: "POST",
    route: "/meals/swap",
    path: () => "/meals/swap",
    body: (w) => ({ first: { id: w.mealId, expectedVersion: 0 }, second: { id: w.otherMealId, expectedVersion: 0 } }),
    admin: 200,
    member: 200,
  },
  // Comments on the meals of the house (calendario.md A.6): every member reads, writes and marks read;
  // only who wrote one edits or deletes it; only who manages takes away someone else's.
  { method: "GET", route: "/meals/:id/comments", path: (w) => `${M(w)}/comments`, admin: 200, member: 200 },
  { method: "POST", route: "/meals/:id/comments", path: (w) => `${M(w)}/comments`, body: () => ({ body: "Porto io il vino" }), admin: 201, member: 201 },
  { method: "PUT", route: "/meals/:id/comments/read", path: (w) => `${M(w)}/comments/read`, admin: 200, member: 200 },
  ...([
    ["GET", "/meals/:id/comments", (w: World) => `/meals/${w.personalMealId}/comments`, undefined, 200],
    ["POST", "/meals/:id/comments", (w: World) => `/meals/${w.personalMealId}/comments`, { body: "Nota personale" }, 201],
    ["PUT", "/meals/:id/comments/read", (w: World) => `/meals/${w.personalMealId}/comments/read`, {}, 200],
    ["PATCH", "/meal-comments/:id", (w: World) => `/meal-comments/${w.personalCommentId}`, { expectedVersion: 0, body: "Nota corretta" }, 200],
    ["DELETE", "/meal-comments/:id", (w: World) => `/meal-comments/${w.personalCommentId}`, undefined, 204],
    ["POST", "/meal-comments/:id/restore", (w: World) => `/meal-comments/${w.personalCommentId}/restore`, {}, 200],
  ] as const).map(([method, route, path, body, status]) => ({ method, route, label: "personale", path, ...(body ? { body: () => body } : {}), admin: status, member: 404 })),
  { method: "PATCH", route: "/meal-comments/:id", label: "proprio", path: ownComment, body: () => ({ expectedVersion: 0, body: "Compro io il pane" }), admin: 200, member: 200 },
  { method: "PATCH", route: "/meal-comments/:id", label: "di un altro", path: othersComment, body: () => ({ expectedVersion: 0, body: "Cambio il tuo" }), admin: 403, member: 403 },
  { method: "DELETE", route: "/meal-comments/:id", label: "proprio", path: ownComment, admin: 204, member: 204 },
  { method: "DELETE", route: "/meal-comments/:id", label: "di un altro: togliere", path: othersComment, admin: 204, member: 403 },
  { method: "POST", route: "/meal-comments/:id/restore", path: (w, who) => `${ownComment(w, who)}/restore`, admin: 200, member: 200 },
  // «A tavola» (calendario.md §6, step 3): anyone in the house says «Non ci sono» for anyone, adds and takes off guests.
  { method: "PUT", route: "/meals/:id/table/:memberId", path: (w) => `${M(w)}/table/${w.memberId}`, body: () => ({ present: false }), admin: 200, member: 200 },
  { method: "POST", route: "/meals/:id/guests", path: (w) => `${M(w)}/guests`, body: () => ({ name: "Sara", allergens: ["glutine"] }), admin: 201, member: 201 },
  { method: "DELETE", route: "/meals/:id/guests/:guestId", path: (w) => `${M(w)}/guests/${w.guestId}`, admin: 204, member: 204 },
  // A meal to be decided (calendario-proposte.md A.6, step 4a): every member proposes, chooses and takes back.
  { method: "POST", route: "/calendars/:id/meals", label: "da decidere", path: (w) => `${C(w)}/meals`, body: () => ({ kind: "undecided", date: tomorrow(), slot: "dinner" }), admin: 201, member: 201 },
  { method: "POST", route: "/meals/:id/options", path: async (w) => `/meals/${(await choice(w)).mealId}/options`, body: () => ({ option: { kind: "free", text: "sushi" } }), admin: 201, member: 201 },
  { method: "POST", route: "/meals/:id/options", label: "ricetta non condivisa", path: async (w) => `/meals/${(await choice(w)).mealId}/options`, body: async (w, who) => ({ option: { kind: "recipe", recipeId: who === "guest" || who === "none" ? ANY_ID : await ownRecipe(w.c[who]) } }), admin: 404, member: 404 },
  { method: "POST", route: "/meals/:id/options", label: "«Riproponi» di un altro pasto", path: async (w) => `/meals/${(await choice(w)).mealId}/options`, body: async (w) => ({ option: { kind: "again", optionId: (await choice(w)).elsewhere } }), admin: 404, member: 404 },
  { method: "DELETE", route: "/meals/:id/options/:optionId", label: "propria", path: (w, who) => optionPath(w, who, "own"), admin: 204, member: 204 },
  { method: "DELETE", route: "/meals/:id/options/:optionId", label: "di un altro: togliere", path: (w, who) => optionPath(w, who, "other"), admin: 204, member: 403 },
  { method: "POST", route: "/meals/:id/options/:optionId/restore", label: "propria", path: async (w, who) => `${await optionPath(w, who, "own", "withdrawn")}/restore`, admin: 200, member: 200 },
  { method: "POST", route: "/meals/:id/options/:optionId/restore", label: "ritirata da un altro", path: async (w, who) => `${await optionPath(w, who, "other", "withdrawn")}/restore`, admin: 403, member: 403 },
  // «Mi va» (step 4b): for oneself, in a house only; a personal meal has no votes, not even for its owner.
  { method: "PUT", route: "/meals/:id/options/:optionId/vote", path: async (w, who) => `${await optionPath(w, who, "other")}/vote`, body: () => ({ approve: true }), admin: 200, member: 200 },
  { method: "PUT", route: "/meals/:id/options/:optionId/vote", label: "nel personale", path: async (w, who) => `/meals/${who === "admin" || who === "member" ? await ownMeal(w.c[who]) : w.personalMealId}/options/${ANY_ID}/vote`, body: () => ({ approve: true }), admin: 404, member: 404 },
  { method: "PATCH", route: "/meals/:id", label: "scadenza", path: async (w) => `/meals/${(await choice(w)).mealId}`, body: () => ({ expectedVersion: 0, closeRule: "manual" }), admin: 200, member: 200 },
  { method: "POST", route: "/meals/:id/alternatives", path: (w) => `${M(w)}/alternatives`, body: () => ({ expectedVersion: 0, option: { kind: "free", text: "sushi" } }), admin: 201, member: 201 },
  { method: "POST", route: "/meals/:id/decision", path: async (w) => `/meals/${(await choice(w)).mealId}/decision`, body: async (w) => ({ optionId: (await choice(w)).member.open, expectedRound: 1 }), admin: 200, member: 200 },
  // «Gira la ruota» (step 4c): anyone in the house, and the owner in their own calendar.
  { method: "POST", route: "/meals/:id/wheel/draws", path: async (w) => `/meals/${(await choice(w)).mealId}/wheel/draws`, body: () => ({ expectedRound: 1, expectedDraws: 0, scope: "all" }), admin: 201, member: 201 },
  { method: "POST", route: "/meals/:id/wheel/draws", label: "nel personale", path: async (w, who) => `/meals/${who === "admin" || who === "member" ? await ownMeal(w.c[who], ["Pane", "Pizza"]) : w.personalMealId}/wheel/draws`, body: () => ({ expectedRound: 1, expectedDraws: 0, scope: "all" }), admin: 201, member: 201 },
  { method: "POST", route: "/meals/:id/wheel/draws", label: "nel personale di un altro", path: (w) => `/meals/${w.personalMealId}/wheel/draws`, body: () => ({ expectedRound: 1, expectedDraws: 0, scope: "all" }), admin: 409, member: 404 },
  // Whoever is in the house takes back a choice, also someone else's.
  {
    method: "DELETE",
    route: "/meals/:id/decision",
    path: async (w) => {
      const c = await choice(w);
      const decided = (await w.c.admin.req("POST", `/meals/${c.mealId}/decision`, { optionId: c.admin.open, expectedRound: 1 })).json as Meal;
      return `/meals/${c.mealId}/decision?round=1&decidedVersion=${decided.decided?.decidedVersion ?? 0}`;
    },
    admin: 204,
    member: 204,
  },
  { method: "GET", route: "/meals/:id/options/history", path: async (w) => `/meals/${(await choice(w)).mealId}/options/history`, admin: 200, member: 200 },
  // Recipes shared with the house (condivisione.md §12): one's own only; taking one back is for who shared it or manages.
  { method: "GET", route: "/houses/:id/recipe-shares", path: (w) => `${H(w)}/recipe-shares`, admin: 200, member: 200 },
  {
    method: "PUT",
    route: "/houses/:id/recipe-shares/:recipeId",
    path: async (w, who) => `${H(w)}/recipe-shares/${who === "guest" || who === "none" ? ANY_ID : await ownRecipe(w.c[who])}`,
    admin: 200,
    member: 200,
  },
  { method: "DELETE", route: "/houses/:id/recipe-shares/:recipeId", path: (w) => `${H(w)}/recipe-shares/${w.sharedRecipeId}`, admin: 204, member: 403 },
];

async function call(w: World, who: Who, k: Case) {
  const path = await k.path(w, who);
  const body = k.body ? await k.body(w, who) : undefined;
  return w.c[who].req(k.method, path, body);
}

describe("houses: authorization matrix (condivisione.md §12)", () => {
  let shared: World;
  beforeAll(async () => {
    shared = await world();
  }, 60_000);

  for (const k of CASES) {
    it(`${k.method} ${k.route}${k.label ? ` (${k.label})` : ""}`, async () => {
      // Outsiders, guests and visitors change nothing, so one house serves them all.
      for (const who of OUTSIDERS) expect([who, (await call(shared, who, k)).status]).toEqual([who, 404]);
      expect((await call(shared, "guest", k)).status).toBe(403);
      expect((await call(shared, "none", k)).status).toBe(401);
      // Admin and member act on a house of their own each time.
      for (const who of ["admin", "member"] as const) {
        const res = await call(await world(), who, k);
        expect(res.status, `${who}: ${JSON.stringify(res.json)}`).toBe(k[who]);
      }
    });
  }

  it("malformed ids answer 404 on every route, never 400 or 500", async () => {
    let w = shared;
    for (const [i, k] of CASES.entries()) {
      // One person writes at most 120 times a minute, and preparing the cases takes more.
      if (i > 0 && i % 20 === 0) w = await world();
      // Ids in the body (the swap) answer 422 like the rest of the API; this is about the path.
      if (!k.route.includes(":")) continue;
      const path = (await k.path(w, "admin")).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "non-un-id");
      const res = await w.c.admin.req(k.method, path, k.body ? await k.body(w, "admin") : undefined);
      expect([k.method, k.route, res.status]).toEqual([k.method, k.route, 404]);
    }
  }, 60_000);

  it("every registered route that takes a house, pantry, list, calendar, meal or comment id is in the matrix", () => {
    const covered = new Set(CASES.map((k) => `${k.method} ${k.route}`));
    const registered = ctx.app.routes
      .filter((r) => r.method !== "ALL" && (/^\/api\/v1\/(houses|pantries|shopping-lists|calendars|meals|meal-comments)\/:/.test(r.path) || r.path === "/api/v1/meals/swap"))
      .map((r) => `${r.method} ${r.path.replace(/^\/api\/v1/, "")}`);
    expect(registered.length).toBeGreaterThan(20);
    expect([...new Set(registered)].filter((r) => !covered.has(r))).toEqual([]);
  });
});

describe("houses: invites, preview and join (condivisione.md §5, §12)", () => {
  it("the preview answers everyone the same; only who is already in is told so", async () => {
    const w = await world();
    const { token } = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    for (const who of ["admin", "member"] as const) {
      const res = await w.c[who].req("POST", "/houses/invite-preview", { token });
      expect(res.status).toBe(200);
      expect(res.json.memberOfHouseId).toBe(w.house.id);
    }
    for (const who of ["ex", "stranger", "guest", "none"] as const) {
      const res = await w.c[who].req("POST", "/houses/invite-preview", { token });
      expect([who, res.status]).toEqual([who, 200]);
      expect(res.json).toMatchObject({ houseName: "Casa Prova", inviterName: "Anna", memberCount: 2, maxMembers: 6, memberOfHouseId: null });
    }
    // Removed with a link made before the removal: the same answer as a dead link.
    expect((await w.c.removed.req("POST", "/houses/invite-preview", { token })).status).toBe(200);
    const removed = await w.c.removed.req("POST", "/houses/invite-preview", { token: w.oldToken });
    expect(removed.status).toBe(404);
    expect(removed.json.error.message).toContain("non vale più");
    expect((await w.c.stranger.req("POST", "/houses/invite-preview", { token: "x".repeat(32) })).status).toBe(404);
  });

  it("joining: members are already in and spend nothing; guests 403, no session 401; removed people need a new link", async () => {
    const w = await world();
    const created = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, { maxUses: 2 })).json as HouseInviteCreated;
    for (const who of ["admin", "member"] as const) {
      const res = await w.c[who].req("POST", "/houses/join", { token: created.token, displayName: "Doppio" });
      expect(res.status).toBe(200);
    }
    const invites = (await w.c.admin.req("GET", `/houses/${w.house.id}/invites`)).json.items as Array<{ id: string; usesLeft: number }>;
    expect(invites.find((i) => i.id === created.invite.id)!.usesLeft).toBe(2);
    expect((await w.c.guest.req("POST", "/houses/join", { token: created.token, displayName: "Ospite" })).status).toBe(403);
    expect((await w.c.none.req("POST", "/houses/join", { token: created.token, displayName: "Nessuno" })).status).toBe(401);
    expect((await w.c.removed.req("POST", "/houses/join", { token: w.oldToken, displayName: "Rita" })).status).toBe(404);
    const joined = await w.c.stranger.req("POST", "/houses/join", { token: created.token, displayName: "Sara" });
    expect(joined.status).toBe(200);
    expect((joined.json as HouseDetail).me.role).toBe("member");
    expect((joined.json as HouseDetail).members.find((m) => m.displayName === "Sara")!.invitedByName).toBe("Anna");
    // A link made after the removal lets them back in, as a member.
    const fresh = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    const back = await w.c.removed.req("POST", "/houses/join", { token: fresh.token, displayName: "Rita" });
    expect(back.status).toBe(200);
  });

  it("a used-up, revoked or expired link is «non vale più»; one use is the default", async () => {
    const w = await world();
    const one = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    expect(one.invite.maxUses).toBe(1);
    expect((await w.c.stranger.req("POST", "/houses/join", { token: one.token, displayName: "Sara" })).status).toBe(200);
    const late = await ctx.account();
    expect((await late.req("POST", "/houses/invite-preview", { token: one.token })).status).toBe(404);
    expect((await late.req("POST", "/houses/join", { token: one.token, displayName: "Tardi" })).status).toBe(404);
    const revoked = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    expect((await w.c.admin.req("DELETE", `/houses/${w.house.id}/invites/${revoked.invite.id}`)).status).toBe(204);
    expect((await late.req("POST", "/houses/join", { token: revoked.token, displayName: "Tardi" })).status).toBe(404);
  });

  it("the same name twice in a house is refused, ignoring case and accents", async () => {
    const w = await world();
    const { token } = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    const res = await w.c.stranger.req("POST", "/houses/join", { token, displayName: "marcò" });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe("NAME_TAKEN");
    expect(res.json.error.message).toContain("C'è già una Marco in casa");
    // The failed join kept the use.
    expect((await w.c.stranger.req("POST", "/houses/join", { token, displayName: "Sara" })).status).toBe(200);
  });

  it("«Anche gli altri possono invitare»: members invite only with the switch on, see only their links, lose them when it goes off", async () => {
    const w = await world();
    expect((await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).status).toBe(403);
    const on = await w.c.admin.req("PATCH", `/houses/${w.house.id}`, { expectedVersion: (await w.c.admin.req("GET", `/houses/${w.house.id}`)).json.version, settings: { membersCanInvite: true } });
    expect(on.status).toBe(200);
    const mine = (await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    const seen = (await w.c.member.req("GET", `/houses/${w.house.id}/invites`)).json.items as Array<{ id: string; mine: boolean }>;
    expect(seen.map((i) => i.id)).toEqual([mine.invite.id]);
    // A member revokes only their own links.
    expect((await w.c.member.req("DELETE", `/houses/${w.house.id}/invites/${w.inviteId}`)).status).toBe(403);
    const off = await w.c.admin.req("PATCH", `/houses/${w.house.id}`, { expectedVersion: on.json.version, settings: { membersCanInvite: false } });
    expect(off.status).toBe(200);
    expect((await w.c.stranger.req("POST", "/houses/invite-preview", { token: mine.token })).status).toBe(404);
    // The admin's links stay.
    const adminLinks = (await w.c.admin.req("GET", `/houses/${w.house.id}/invites`)).json.items as Array<{ id: string }>;
    expect(adminLinks.map((i) => i.id)).toContain(w.inviteId);
  });

  it("an admin who loses the role keeps their links only with the switch on", async () => {
    const w = await world();
    await w.c.admin.req("PATCH", `/houses/${w.house.id}/members/${w.memberId}`, { role: "admin" });
    const marcoLink = (await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    expect((await w.c.admin.req("PATCH", `/houses/${w.house.id}/members/${w.memberId}`, { role: "member" })).status).toBe(200);
    expect((await w.c.stranger.req("POST", "/houses/invite-preview", { token: marcoLink.token })).status).toBe(404);
  });
});

describe("houses: roles, leaving and removing (condivisione.md §3.1, §6)", () => {
  it("an admin who leaves and comes back is a member: admin actions answer 403", async () => {
    const w = await world();
    await w.c.admin.req("PATCH", `/houses/${w.house.id}/members/${w.memberId}`, { role: "admin" });
    expect((await w.c.admin.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect((await w.c.admin.req("GET", `/houses/${w.house.id}`)).status).toBe(404);
    const { token } = (await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    const back = (await w.c.admin.req("POST", "/houses/join", { token, displayName: "Anna" })).json as HouseDetail;
    expect(back.me.role).toBe("member");
    expect((await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).status).toBe(403);
    expect((await w.c.admin.req("DELETE", `/houses/${w.house.id}/members/${w.memberId}`)).status).toBe(403);
    // The returning person is the newest member, not «the earliest».
    expect(back.members.at(-1)!.displayName).toBe("Anna");
  });

  it("the last admin names a successor before leaving; never zero admins", async () => {
    const w = await world();
    const refused = await w.c.admin.req("POST", `/houses/${w.house.id}/leave`, {});
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe("LAST_ADMIN");
    expect((await w.c.admin.req("PATCH", `/houses/${w.house.id}/members/${w.adminMemberId}`, { role: "member" })).json.error.code).toBe("LAST_ADMIN");
    expect((await w.c.admin.req("POST", `/houses/${w.house.id}/leave`, { successorMemberId: w.memberId })).status).toBe(200);
    const after = (await w.c.member.req("GET", `/houses/${w.house.id}`)).json as HouseDetail;
    expect(after.me.role).toBe("admin");
    expect(after.me.implicitManager).toBe(false);
  });

  it("the last person leaving deletes the house only after confirming", async () => {
    const owner = await ctx.account();
    const h = (await owner.req("POST", "/houses", { name: "Solo io", displayName: "Io" })).json as HouseDetail;
    const pantry = (await owner.req("POST", `/houses/${h.id}/pantries`, { name: "Dispensa" })).json as PantrySummary;
    const refused = await owner.req("POST", `/houses/${h.id}/leave`, {});
    expect(refused.json.error.code).toBe("LAST_MEMBER");
    const res = await owner.req("POST", `/houses/${h.id}/leave`, { deleteHouse: true });
    expect(res.json).toEqual({ deleted: true });
    expect((await owner.req("GET", `/pantries/${pantry.id}`)).status).toBe(404);
  });

  it("who leaves loses access at once, keeps their own things, and their lists drop the house pantry with a note", async () => {
    const w = await world();
    const mine = (await w.c.member.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionId }], pantryId: w.pantry.id })).json as ShoppingList;
    expect(mine.context.pantryId).toBe(w.pantry.id);
    const ownPantryId = await ownPantry(w.c.member);
    await w.c.admin.req("PATCH", `/houses/${w.house.id}`, { expectedVersion: (await w.c.admin.req("GET", `/houses/${w.house.id}`)).json.version, settings: { membersCanInvite: true } });
    const link = (await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    expect((await w.c.member.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    for (const path of [`/houses/${w.house.id}`, `/pantries/${w.pantry.id}`, `/shopping-lists/${w.list.id}`]) expect((await w.c.member.req("GET", path)).status).toBe(404);
    const after = (await w.c.member.req("GET", `/shopping-lists/${mine.id}`)).json as ShoppingList;
    expect(after.context.pantryId).toBeNull();
    expect(after.notice).toBe("pantry_left_house");
    expect((await w.c.member.req("GET", `/pantries/${ownPantryId}`)).status).toBe(200);
    expect((await w.c.stranger.req("POST", "/houses/invite-preview", { token: link.token })).status).toBe(404);
    // What they wrote stays to the house, with their name and «non è più in casa».
    const house = (await w.c.admin.req("GET", `/shopping-lists/${w.list.id}`)).json as ShoppingList;
    expect(house.items.length).toBeGreaterThan(0);
  });

  it("the earliest member manages a house left without admins (DELETE /me/data)", async () => {
    const w = await world();
    const third = await ctx.account();
    const { token } = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    await third.req("POST", "/houses/join", { token, displayName: "Terza" });
    expect((await w.c.admin.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const seen = (await w.c.member.req("GET", `/houses/${w.house.id}`)).json as HouseDetail;
    expect(seen.me).toMatchObject({ role: "admin", implicitManager: true, canInvite: true });
    expect(seen.members.find((m) => m.displayName === "Marco")!.manages).toBe(true);
    expect((await third.req("GET", `/houses/${w.house.id}`)).json.me.role).toBe("member");
    expect((await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).status).toBe(201);
    const thirdId = seen.members.find((m) => m.displayName === "Terza")!.id;
    expect((await w.c.member.req("DELETE", `/houses/${w.house.id}/members/${thirdId}`)).status).toBe(200);
  });

  it("the implicit manager who names an admin becomes one too: they keep managing and their links", async () => {
    const w = await world();
    const third = await ctx.account();
    const { token } = (await w.c.admin.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    await third.req("POST", "/houses/join", { token, displayName: "Terza" });
    expect((await w.c.admin.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const marcoLink = (await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    const thirdId = ((await w.c.member.req("GET", `/houses/${w.house.id}`)).json as HouseDetail).members.find((m) => m.displayName === "Terza")!.id;
    const after = (await w.c.member.req("PATCH", `/houses/${w.house.id}/members/${thirdId}`, { role: "admin" })).json as HouseDetail;
    expect(after.me).toMatchObject({ role: "admin", implicitManager: false });
    expect(after.members.filter((m) => m.role === "admin").map((m) => m.displayName).sort()).toEqual(["Marco", "Terza"]);
    expect((await w.c.stranger.req("POST", "/houses/invite-preview", { token: marcoLink.token })).status).toBe(200);
  });

  it("PATCH with `settings: {}` changes nothing: the switch stays as it is", async () => {
    const w = await world();
    const on = (await w.c.admin.req("PATCH", `/houses/${w.house.id}`, { expectedVersion: (await w.c.admin.req("GET", `/houses/${w.house.id}`)).json.version, settings: { membersCanInvite: true } })).json as HouseDetail;
    const memberLink = (await w.c.member.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    const same = (await w.c.admin.req("PATCH", `/houses/${w.house.id}`, { expectedVersion: on.version, name: "Casa Nuova", settings: {} })).json as HouseDetail;
    expect(same).toMatchObject({ name: "Casa Nuova", settings: { membersCanInvite: true } });
    expect((await w.c.stranger.req("POST", "/houses/invite-preview", { token: memberLink.token })).status).toBe(200);
  });

  it("personal pantries and lists of another member stay 404 to the house", async () => {
    const w = await world();
    const pantryId = await ownPantry(w.c.member);
    const listId = await ownList(w.c.member);
    for (const who of ["admin", "stranger"] as const) {
      expect((await w.c[who].req("GET", `/pantries/${pantryId}`)).status).toBe(404);
      expect((await w.c[who].req("GET", `/shopping-lists/${listId}`)).status).toBe(404);
      expect((await w.c[who].req("POST", `/pantries/${pantryId}/move-to-house`, { houseId: w.house.id })).status).toBe(404);
      expect((await w.c[who].req("POST", `/shopping-lists/${listId}/move-to-house`, { houseId: w.house.id })).status).toBe(404);
    }
    // And the house lists of someone else never appear among «Le tue liste».
    expect(((await w.c.member.req("GET", "/shopping-lists")).json.items as Array<{ id: string }>).map((l) => l.id)).toEqual([listId]);
  });

  it("a room's list never passes through the list routes, not even for the host who is in a house", async () => {
    const w = await world();
    const room = await w.c.admin.req("POST", "/rooms", { name: "Cena", displayName: "Anna" });
    expect(room.status).toBe(201);
    const roomId = room.json.room.id as string;
    const listInRoom = await ctx.db.execute<{ id: string }>(
      (await import("drizzle-orm")).sql`insert into shopping_lists (owner_principal_id, room_id, name) select host_principal_id, id, 'Spesa' from rooms where id = ${roomId} returning id`,
    );
    const id = listInRoom[0]!.id;
    for (const path of [`/shopping-lists/${id}`, `/shopping-lists/${id}/copy`]) {
      expect((await w.c.admin.req(path.endsWith("copy") ? "POST" : "GET", path)).status).toBe(404);
    }
    expect((await w.c.admin.req("POST", `/shopping-lists/${id}/move-to-house`, { houseId: w.house.id })).status).toBe(404);
  });

  it("ids of another house in the path or the body answer 404", async () => {
    const a = await world();
    const b = await world();
    // Pantry of house B in a list of house A.
    expect((await a.c.admin.req("POST", `/shopping-lists/${a.list.id}/recalculate`, { recipes: [{ recipeVersionId: versionId }], pantryId: b.pantry.id })).status).toBe(404);
    // A personal pantry of the caller in a house list: still not the house's.
    const own = await ownPantry(a.c.admin);
    expect((await a.c.admin.req("POST", `/houses/${a.house.id}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }], pantryId: own })).status).toBe(404);
    // A row of another list, a link or a member of another house.
    expect((await a.c.admin.req("PUT", `/shopping-lists/${a.list.id}/items/${b.itemId}/check`, { checked: true })).status).toBe(404);
    expect((await a.c.admin.req("DELETE", `/houses/${a.house.id}/invites/${b.inviteId}`)).status).toBe(404);
    expect((await a.c.admin.req("PATCH", `/houses/${a.house.id}/members/${b.memberId}`, { role: "admin" })).status).toBe(404);
    expect((await a.c.admin.req("DELETE", `/pantries/${a.pantry.id}/lots/${b.lotId}`)).status).toBe(404);
  });
});

describe("houses: pantries and lists of the house (condivisione.md §4, §6.1, §10)", () => {
  it("«Porta in casa» and «Copia tra le mie»: the house owns it, a copy comes back", async () => {
    const w = await world();
    const pantryId = await ownPantry(w.c.member);
    await w.c.member.req("POST", `/pantries/${pantryId}/lots`, { ingredientId: spaghettiId, quantityState: "known", quantity: { value: "300", unit: "g" } });
    const moved = (await w.c.member.req("POST", `/pantries/${pantryId}/move-to-house`, { houseId: w.house.id })).json as PantryDetail;
    expect(moved.owner).toEqual({ kind: "house", houseId: w.house.id, houseName: "Casa Prova" });
    expect((await w.c.admin.req("GET", `/pantries/${pantryId}`)).json.lots).toHaveLength(1);
    expect(((await w.c.member.req("GET", "/pantries")).json.items as unknown[]).length).toBe(0);
    const copy = (await w.c.admin.req("POST", `/pantries/${pantryId}/copy`)).json as PantryDetail;
    expect(copy.owner).toEqual({ kind: "me" });
    expect(copy.lots[0]!.quantity).toEqual({ value: "300", unit: "g" });
    expect((await w.c.member.req("GET", `/pantries/${copy.id}`)).status).toBe(404);

    const listId = await ownList(w.c.member);
    const listMoved = (await w.c.member.req("POST", `/shopping-lists/${listId}/move-to-house`, { houseId: w.house.id })).json as ShoppingList;
    expect(listMoved.owner.kind).toBe("house");
    const houseLists = (await w.c.admin.req("GET", `/houses/${w.house.id}/shopping-lists`)).json.items as Array<{ id: string }>;
    expect(houseLists.map((l) => l.id)).toContain(listId);
    const listCopy = (await w.c.admin.req("POST", `/shopping-lists/${listId}/copy`)).json as ShoppingList;
    expect(listCopy.owner).toEqual({ kind: "me" });
    expect(listCopy.items.length).toBe(listMoved.items.length);
  });

  it("moving a list computed with a personal pantry drops that pantry: the house never reads it", async () => {
    const w = await world();
    const pantryId = await ownPantry(w.c.member);
    const list = (await w.c.member.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionId }], pantryId })).json as ShoppingList;
    const moved = (await w.c.member.req("POST", `/shopping-lists/${list.id}/move-to-house`, { houseId: w.house.id })).json as ShoppingList;
    expect(moved.context.pantryId).toBeNull();
    expect(JSON.stringify((await w.c.admin.req("GET", `/shopping-lists/${list.id}`)).json)).not.toContain(pantryId);
  });

  it("what a personal pantry covered leaves with it: the house never reads «già in casa: spaghetti» from it", async () => {
    const w = await world();
    const pantryId = await ownPantry(w.c.member);
    expect((await w.c.member.req("POST", `/pantries/${pantryId}/lots`, { ingredientId: spaghettiId, quantityState: "known", quantity: { value: "5", unit: "kg" } })).status).toBe(201);
    const list = (await w.c.member.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionId }], pantryId })).json as ShoppingList;
    expect(list.coveredByPantry).toContain("spaghetti");
    const moved = (await w.c.member.req("POST", `/shopping-lists/${list.id}/move-to-house`, { houseId: w.house.id })).json as ShoppingList;
    expect(moved).toMatchObject({ coveredByPantry: [], notice: "pantry_not_in_house" });
    const seen = (await w.c.admin.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    expect(seen).toMatchObject({ coveredByPantry: [], notice: "pantry_not_in_house" });
    // A list computed with the house's own pantry keeps it, and its «già in casa», when it moves in.
    const withHouse = (await w.c.admin.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionId }], pantryId: w.pantry.id })).json as ShoppingList;
    const kept = (await w.c.admin.req("POST", `/shopping-lists/${withHouse.id}/move-to-house`, { houseId: w.house.id })).json as ShoppingList;
    expect(kept).toMatchObject({ context: { pantryId: w.pantry.id }, coveredByPantry: withHouse.coveredByPantry, notice: null });
  });

  it("a personal list stays out of every cache; a house list can be revalidated with its ETag", async () => {
    const w = await world();
    const mine = await ownList(w.c.member);
    expect((await w.c.member.req("GET", `/shopping-lists/${mine}`)).headers.get("cache-control")).toBe("private, no-store");
    expect((await w.c.member.req("GET", `/shopping-lists/${w.list.id}`)).headers.get("cache-control")).toBe("private, no-cache");
  });

  it("members archive a house list; only who manages the house or created it deletes it for good", async () => {
    const w = await world();
    const byMember = (await w.c.member.req("POST", `/houses/${w.house.id}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }] })).json as ShoppingList;
    expect(byMember.canDelete).toBe(true);
    const seenByAdmin = (await w.c.admin.req("GET", `/shopping-lists/${byMember.id}`)).json as ShoppingList;
    expect(seenByAdmin.canDelete).toBe(true);
    const adminList = (await w.c.member.req("GET", `/shopping-lists/${w.list.id}`)).json as ShoppingList;
    expect(adminList.canDelete).toBe(false);
    expect((await w.c.member.req("PATCH", `/shopping-lists/${w.list.id}`, { expectedVersion: adminList.version, status: "archived" })).status).toBe(200);
    expect((await w.c.member.req("DELETE", `/shopping-lists/${byMember.id}`)).status).toBe(204);
  });

  it("ticks say who ticked, never move the row version, and a price on the same row never conflicts", async () => {
    const w = await world();
    const row = w.list.items.find((i) => i.origin === "manual")!;
    expect(row.addedBy).toEqual({ name: "Anna", inHouse: true });
    const [tick, price] = await Promise.all([
      w.c.member.req("PUT", `/shopping-lists/${w.list.id}/items/${row.id}/check`, { checked: true }),
      w.c.admin.req("PATCH", `/shopping-lists/${w.list.id}/items/${row.id}`, { expectedVersion: row.version, paidCents: 250 }),
    ]);
    expect([tick.status, price.status]).toEqual([200, 200]);
    const after = ((await w.c.admin.req("GET", `/shopping-lists/${w.list.id}`)).json as ShoppingList).items.find((i) => i.id === row.id)!;
    expect(after).toMatchObject({ checked: true, paidCents: 250, version: row.version + 1, checkVersion: 1, checkedBy: { name: "Marco", inHouse: true } });
    // A tick does not move the list version either: a recalculation in progress is not blocked.
    expect(((await w.c.admin.req("GET", `/shopping-lists/${w.list.id}`)).json as ShoppingList).version).toBe(w.list.version);
    // Taking the tick away is said too, with who did it (§10.3: «Giulia ha tolto la spunta»).
    const untick = (await w.c.admin.req("PUT", `/shopping-lists/${w.list.id}/items/${row.id}/check`, { checked: false })).json as ShoppingItem;
    expect(untick).toMatchObject({ checked: false, checkedAt: null, checkVersion: 2, checkedBy: { name: "Anna", inHouse: true } });
  });

  it("offline ticks: applied if nobody touched the tick, else the other person's state is kept (409)", async () => {
    const w = await world();
    const row = w.list.items.find((i) => i.origin === "manual")!;
    const path = `/shopping-lists/${w.list.id}/items/${row.id}/check`;
    // Bianca, offline, ticks; meanwhile nobody else touched it: applied.
    expect((await w.c.admin.req("PUT", path, { checked: true, expectedCheckVersion: 0 })).json.checkVersion).toBe(1);
    // Giulia, offline since version 0, unticks: someone ticked meanwhile, their tick stays.
    const conflict = await w.c.member.req("PUT", path, { checked: false, expectedCheckVersion: 0 });
    expect(conflict.status).toBe(409);
    expect(conflict.json.error.code).toBe("CHECK_CONFLICT");
    expect(conflict.json.error.details).toEqual({ checked: true, checkVersion: 1 });
    // Already in the wanted state: done, whatever the counter.
    expect((await w.c.member.req("PUT", path, { checked: true, expectedCheckVersion: 0 })).status).toBe(200);
    // Online, the last tick wins.
    expect((await w.c.member.req("PUT", path, { checked: false })).json.checked).toBe(false);
  });

  it("the list answers 304 while nothing changed (polling every 4 s)", async () => {
    const w = await world();
    const first = await w.c.member.req("GET", `/shopping-lists/${w.list.id}`);
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy();
    expect((await w.c.member.req("GET", `/shopping-lists/${w.list.id}`, undefined, { "if-none-match": etag })).status).toBe(304);
    await w.c.admin.req("PUT", `/shopping-lists/${w.list.id}/items/${w.itemId}/check`, { checked: true });
    expect((await w.c.member.req("GET", `/shopping-lists/${w.list.id}`, undefined, { "if-none-match": etag })).status).toBe(200);
  });

  it("a house list shows the store another member chose; the reader may not be able to use it", async () => {
    const w = await world();
    const ctxRes = await w.c.admin.req("POST", "/sales-contexts/manual", { storeName: "Bottega di Anna", city: "Milano" });
    expect(ctxRes.status).toBe(201);
    const list = (await w.c.admin.req("POST", `/houses/${w.house.id}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }], salesContextId: ctxRes.json.id })).json as ShoppingList;
    expect(list.context).toMatchObject({ storeName: "Bottega di Anna", storeUsable: true });
    const seen = (await w.c.member.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    expect(seen.context).toMatchObject({ storeName: "Bottega di Anna", storeUsable: false });
    // The quote is Anna's: Marco's view of the list does not point at it, nor does his copy.
    expect(list.context.quoteId).not.toBeNull();
    expect(seen.context.quoteId).toBeNull();
    const copy = (await w.c.member.req("POST", `/shopping-lists/${list.id}/copy`)).json as ShoppingList;
    expect(copy.context.quoteId).toBeNull();
    expect((await w.c.member.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: versionId }], salesContextId: ctxRes.json.id })).status).toBe(404);
  });

  it("replaying an applied recalculation answers with the list as the caller sees it, not as who applied it", async () => {
    const w = await world();
    const ctxRes = await w.c.admin.req("POST", "/sales-contexts/manual", { storeName: "Bottega di Anna", city: "Milano" });
    const list = (await w.c.member.req("POST", `/houses/${w.house.id}/shopping-lists`, { recipes: [{ recipeVersionId: versionId }] })).json as ShoppingList;
    const preview = (await w.c.admin.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: versionId }], salesContextId: ctxRes.json.id })).json as Recalculation;
    const applied = (await w.c.admin.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: list.version })).json as ShoppingList;
    expect(applied.context).toMatchObject({ storeUsable: true, quoteId: expect.any(String) });
    const replay = await w.c.member.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: list.version });
    expect(replay.status).toBe(200);
    expect((replay.json as ShoppingList).context).toMatchObject({ storeUsable: false, quoteId: null });
    expect((replay.json as ShoppingList).version).toBe(applied.version);
  });
});
