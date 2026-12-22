import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { openRow } from "./meal.ts";

/**
 * «Ho cucinato» from the calendar, step 7 of docs/algoritmi/calendario.md §14. Anna and Bruno share a
 * house with its pantry, and both have today's dinner open on «Ho cucinato»: Anna confirms first, then
 * Bruno, and the spaghetti drop once. Marked as not cooked and cooked again, they drop once more.
 */

async function person(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await signIn(page, "/casa");
  return page;
}

const todayInRome = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome" }).format(new Date());

/** What is not the point of the test goes through the API, as the person signed in on the page. */
async function call<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const res = await page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(`/api/v1${p}`, { method: m!, headers: { accept: "application/json", ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: b } : {}) });
      return { status: r.status, json: await r.json().catch(() => null) };
    },
    [method, path, body === undefined ? "" : JSON.stringify(body)] as const,
  );
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.json)}`).toBeLessThan(300);
  return res.json as T;
}

test("«Ho cucinato»: due persone sullo stesso pasto, la dispensa di casa cala una volta", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const anna = await person(browser, baseURL);
  const bruno = await person(browser, baseURL);

  const house = await call<{ id: string }>(anna, "POST", "/houses", { name: "Casa Prova", displayName: "Anna" });
  const { token } = await call<{ token: string }>(anna, "POST", `/houses/${house.id}/invites`, {});
  await call(bruno, "POST", "/houses/join", { token, displayName: "Bruno" });
  const pantry = await call<{ id: string }>(anna, "POST", `/houses/${house.id}/pantries`, { name: "Cucina" });
  const found = await call<{ items: Array<{ id: string; name: string }> }>(anna, "GET", "/ingredients/suggest?q=spaghetti");
  const spaghetti = found.items.find((i) => i.name === "spaghetti")!;
  await call(anna, "POST", `/pantries/${pantry.id}/lots`, { ingredientId: spaghetti.id, quantityState: "known", quantity: { value: "1000", unit: "g" } });
  const grams = async () => (await call<{ lots: Array<{ quantity: { value: string } | null }> }>(anna, "GET", `/pantries/${pantry.id}`)).lots.reduce((n, l) => n + Number(l.quantity?.value ?? 0), 0);

  const calendars = await call<{ items: Array<{ id: string; owner: { kind: string } }> }>(anna, "GET", "/calendars");
  const calendar = calendars.items.find((c) => c.owner.kind === "house")!;
  const recipes = await call<{ items: Array<{ id: string; title: string }> }>(anna, "GET", "/recipes?q=carbonara");
  const carbonara = recipes.items.find((r) => r.title === "Spaghetti alla carbonara")!;
  await call(anna, "POST", `/calendars/${calendar.id}/meals`, { date: todayInRome(), slot: "dinner", kind: "recipe", recipeId: carbonara.id, servings: 2 });

  // Both open it before either has confirmed.
  const open = async (page: Page) => {
    await page.goto(`/calendario?casa=${house.id}`);
    await page.getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
    const panel = page.getByRole("dialog", { name: /^Cena,/ });
    await openRow(panel, "Ho cucinato");
    await expect(panel.getByRole("button", { name: /Dispensa di Casa Prova/ })).toContainText("Cucina");
    await expect(panel.getByRole("checkbox", { name: /^Spaghetti/ })).toBeChecked();
    return panel;
  };
  const hers = await open(anna);
  const his = await open(bruno);

  await hers.getByLabel("Quanto togli di spaghetti (g)").fill("200");
  await hers.getByRole("button", { name: "Segna come cucinato" }).click();
  await expect(hers.getByRole("status").filter({ hasText: "Dalla dispensa «Cucina» abbiamo tolto 1 ingrediente." })).toBeVisible();
  await expect(hers.getByText(/Cucinato da /)).toBeVisible();
  expect(await grams()).toBe(800);

  // Bruno's page may have asked again meanwhile, and then the button is the one for his history.
  await his.getByRole("button", { name: /^(Segna come cucinato|Aggiungi al tuo storico)$/ }).click();
  await expect(his.getByRole("status").filter({ hasText: "Anna l'ha già segnato: la dispensa è già aggiornata." })).toBeVisible();
  expect(await grams()).toBe(800);
  await bruno.goto("/storico");
  await expect(bruno.getByText("Dal calendario di Casa Prova")).toBeVisible();

  // A mistake: the pantry stays as it is until one cooks it again.
  await openRow(hers, "Cucinato");
  await hers.getByRole("button", { name: "Segna come non cucinato" }).click();
  await expect(hers.getByRole("status").filter({ hasText: "Se la dispensa non torna, sistemala a mano." })).toBeVisible();
  expect(await grams()).toBe(800);
  await openRow(hers, "Ho cucinato");
  await expect(hers.getByRole("checkbox", { name: /^Spaghetti/ })).toBeChecked();
  await hers.getByLabel("Quanto togli di spaghetti (g)").fill("200");
  await hers.getByRole("button", { name: "Segna come cucinato" }).click();
  await expect(hers.getByRole("status").filter({ hasText: "Dalla dispensa «Cucina» abbiamo tolto 1 ingrediente." })).toBeVisible();
  expect(await grams()).toBe(600);

  await anna.context().close();
  await bruno.context().close();
});
