import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";
import { openOptions } from "./list.ts";

/**
 * «Fai una lista» (docs/algoritmi/spesa.md §3.6): from «Boh, lista» one button, one page with only
 * the sources that have something already chosen, what the list will hold, one tap. Nothing is
 * written before it. Then the list shows what to buy first and the rest in closed rows.
 */

/** Same calls as the app, from the signed-in page: what the person did elsewhere before. */
async function call<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const { status, json } = await page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(`/api/v1${path}`, {
        method,
        headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: res.status === 204 ? null : await res.json() };
    },
    { method, path, body },
  );
  expect(status, `${method} ${path}: ${JSON.stringify(json)}`).toBeLessThan(300);
  return json as T;
}

const todayInRome = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());

test("senza calendario né dispensa: due righe scritte e la lista c'è", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/liste");
  const width = await watchPageWidth(page);
  await page.getByRole("link", { name: "Fai una lista" }).click();
  await expect(page).toHaveURL(/\/liste\/nuova$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Boh, lista nuova");
  // No calendar meals and no pantry: only the box to write in.
  await expect(page.getByRole("heading", { name: "Dal calendario" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Da ricomprare" })).toHaveCount(0);
  const create = page.getByRole("button", { name: "Crea la lista" });
  await expect(create).toBeDisabled();

  // Leaving now writes nothing.
  await page.getByRole("link", { name: "Torna alle liste" }).click();
  await expect(page.getByText("Nessuna lista per ora")).toBeVisible();
  await page.getByRole("link", { name: "Fai una lista" }).first().click();

  await page.getByLabel("Una cosa per riga").fill("latte\ncarta forno\n\nLatte");
  const preview = page.getByRole("region", { name: "Nella lista" });
  await expect(preview).toContainText("Scritto da te: latte, carta forno");
  await create.click();

  await expect(page).toHaveURL(/\/liste\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("checkbox", { name: /^Latte/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Carta forno/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Latte/ })).toHaveCount(1);
  // The rest behind «Opzioni»: the recipes are there, empty.
  await openOptions(page, "Ricette, negozio e dispensa");
  await expect(page.getByText("Nessuna ricetta.", { exact: false })).toBeVisible();
  expect((await width.widest()).scrollWidth).toBeLessThanOrEqual((await width.widest()).screenWidth);

  await page.goto("/liste");
  await expect(page.locator("main").getByRole("link", { name: /^Spesa di / })).toHaveCount(1);
});

test("calendario e «Da ricomprare» già scelti: si toglie una cosa e si crea con un tocco", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/liste");

  // Dinner tonight from a recipe, and two things to keep always, missing from the pantry.
  const found = await call<{ items: Array<{ id: string; title: string }> }>(page, "GET", "/recipes?q=carbonara");
  const carbonara = found.items.find((r) => r.title === "Spaghetti alla carbonara")!;
  const calendars = await call<{ items: Array<{ id: string; owner: { kind: string } }> }>(page, "GET", "/calendars");
  const calendar = calendars.items.find((c) => c.owner.kind === "me")!;
  await call(page, "POST", `/calendars/${calendar.id}/meals`, { kind: "recipe", date: todayInRome(), slot: "dinner", recipeId: carbonara.id, servings: 2 });
  const pantry = await call<{ id: string }>(page, "POST", "/pantries", { name: "Casa" });
  for (const name of ["latte intero", "burro"]) {
    const hits = await call<{ items: Array<{ id: string; name: string }> }>(page, "GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
    await call(page, "PUT", `/pantries/${pantry.id}/staples/${hits.items.find((i) => i.name === name)!.id}`, {});
  }

  await page.getByRole("link", { name: "Fai una lista" }).click();
  await expect(page.getByRole("checkbox", { name: /Le ricette di 1 pasto/ })).toBeChecked();
  const latte = page.getByRole("checkbox", { name: /^Latte intero/ });
  const burro = page.getByRole("checkbox", { name: /^Burro/ });
  await expect(latte).toBeChecked();
  await expect(burro).toBeChecked();
  await burro.uncheck();
  const preview = page.getByRole("region", { name: "Nella lista" });
  await expect(preview).toContainText("Quello che manca per 1 pasto");
  await expect(preview).toContainText("Da ricomprare: latte intero");
  await expect(preview).not.toContainText("burro");

  await page.getByRole("button", { name: "Crea la lista" }).click();
  await expect(page).toHaveURL(/\/liste\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("checkbox", { name: /^Spaghetti/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Latte intero/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Burro/ })).toHaveCount(0);

  // Again: the meal is in that list and the milk too; only the butter is left to choose.
  await page.goto("/liste/nuova");
  await expect(page.getByRole("checkbox", { name: /^Burro/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^Latte intero/ })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Le ricette di/ })).toHaveCount(0);
});

/** The public demo store (`DEMO_IDS.contextAlfa` in packages/db): there guanciale is sold in two packages. */
const DEMO_STORE = "00000000-0000-4000-8000-0000000000c1";

test("«Cambia prodotto»: la scelta resta dopo una ricarica e nella lista dopo, e si può togliere", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/liste");
  const found = await call<{ items: Array<{ id: string; title: string }> }>(page, "GET", "/recipes?q=carbonara");
  const carbonara = found.items.find((r) => r.title === "Spaghetti alla carbonara")!;
  const { shownVersion } = await call<{ shownVersion: { id: string } }>(page, "GET", `/recipes/${carbonara.id}`);
  const newList = async () => {
    const list = await call<{ id: string }>(page, "POST", "/shopping-lists", { recipes: [{ recipeVersionId: shownVersion.id }], salesContextId: DEMO_STORE });
    await page.goto(`/liste/${list.id}`);
  };
  const row = page.getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: /^Guanciale/ }) });
  const edit = row.getByRole("button", { name: /^Dettagli di guanciale$/i });
  const change = row.getByRole("button", { name: "Cambia prodotto" });
  const cubes = row.getByRole("button", { name: /^Guanciale a cubetti/ });
  const piece = row.getByRole("button", { name: /^Guanciale stagionato, trancio/ });
  const cheapest = row.getByRole("button", { name: "Torna al più economico" });
  const choice = row.getByText("La tua scelta: +2,61 € rispetto al più economico");

  await newList();
  await expect(row).toContainText("3,29 €");
  await expect(choice).toHaveCount(0);
  await edit.click();
  await change.click();
  await expect(cubes).toHaveAttribute("aria-pressed", "true");
  await expect(piece).toHaveAttribute("aria-pressed", "false");
  await expect(cheapest).toHaveCount(0);
  await piece.click();

  // The panel closes and the row has the other product, with its price.
  await expect(piece).toHaveCount(0);
  await expect(change).toBeFocused();
  await expect(choice).toBeVisible();
  await expect(row).toContainText("5,90 €");
  await page.reload();
  await expect(choice).toBeVisible();
  await expect(row).toContainText("5,90 €");

  // The next list starts from the choice.
  await newList();
  await expect(choice).toBeVisible();
  await expect(row).toContainText("5,90 €");
  await edit.click();
  await change.click();
  await expect(piece).toHaveAttribute("aria-pressed", "true");
  await cheapest.click();
  await expect(choice).toHaveCount(0);
  await expect(row).toContainText("3,29 €");
  await page.reload();
  await expect(row).toContainText("3,29 €");
  await expect(choice).toHaveCount(0);
});
