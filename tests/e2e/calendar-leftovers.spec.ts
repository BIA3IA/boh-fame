import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { openRow } from "./meal.ts";

/**
 * «Avanzi», step 9 of docs/algoritmi/calendario.md §14 (§5). Next Monday's carbonara for 2 is cooked
 * for Tuesday's lunch too: the shopping counts it for 4 and says why, and once it is deleted the
 * leftovers stay, with the notice. Then today's leftovers are marked as eaten.
 */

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

const todayInRome = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome" }).format(new Date());
const plus = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

test("avanzi: 2 + 2 nella spesa, l'origine eliminata, «Mangiati»", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/calendario");
  const today = todayInRome();
  const monday = plus(today, 7 - ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  const { items } = await call<{ items: Array<{ id: string }> }>(page, "GET", "/calendars");
  const recipes = await call<{ items: Array<{ id: string; title: string }> }>(page, "GET", "/recipes?q=carbonara");
  const carbonara = recipes.items.find((r) => r.title === "Spaghetti alla carbonara")!;
  const put = (body: object) => call<{ id: string }>(page, "POST", `/calendars/${items[0]!.id}/meals`, body);
  await put({ kind: "recipe", date: monday, slot: "dinner", recipeId: carbonara.id, servings: 2 });

  await page.goto(`/calendario?settimana=${monday}`);
  const origin = page.getByRole("button", { name: /^Spaghetti alla carbonara/ });
  const left = page.getByRole("button", { name: /^Avanzi di Spaghetti alla carbonara/ });
  await origin.click();
  let panel = page.getByRole("dialog", { name: /^Cena, lunedì/ });
  await openRow(panel, "Cucina anche per un altro pasto");
  await panel.getByRole("button", { name: "Metti gli avanzi" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Avanzi messi a pranzo di martedì" })).toBeVisible();
  await expect(panel.getByText("2 porzioni, si cucina per 4")).toBeVisible();
  await expect(left).toHaveAccessibleName(/2 porzioni/);

  await page.goto(`/calendario?settimana=${monday}`);
  await page.getByRole("button", { name: "Crea la lista della spesa" }).click();
  const dialog = page.getByRole("dialog", { name: "Lista della spesa dai pasti" });
  await expect(dialog.getByRole("status")).toHaveText("Aggiungo 1 pasto.");
  await dialog.getByRole("button", { name: "Crea lista con 1 pasto" }).click();
  await expect(page).toHaveURL(/\/liste\/[0-9a-f-]{36}$/);
  // The recipes wait in a closed row beside the list (spesa.md §3.6).
  await page.getByRole("button", { name: /^Ricette, negozio e dispensa/ }).click();
  await expect(page.getByText(/^Lunedì \d+, a cena, 2 \+ 2 per martedì$/)).toBeVisible();

  // Deleting asks first, because of them; they stay where they are, and say it.
  await page.goto(`/calendario?settimana=${monday}`);
  await origin.click();
  await panel.getByRole("button", { name: "Elimina il pasto" }).click();
  await expect(panel.getByText(/Gli avanzi di martedì restano senza pasto d'origine/)).toBeVisible();
  await panel.getByRole("button", { name: "Elimina comunque" }).click();
  await expect(origin).toHaveCount(0);
  await expect(left).toHaveAccessibleName(/senza pasto d'origine/);

  // Today's, from yesterday's dinner.
  const eve = await put({ kind: "recipe", date: plus(today, -1), slot: "dinner", recipeId: carbonara.id, servings: 2 });
  await put({ kind: "leftovers", date: today, slot: "lunch", leftoversOfMealId: eve.id, servings: 2 });
  await page.goto("/calendario");
  await left.click();
  panel = page.getByRole("dialog", { name: /^Pranzo,/ });
  await openRow(panel, "Mangiati");
  await panel.getByRole("button", { name: "Segna come mangiati" }).click();
  await expect(panel.getByText("Mangiati, 2 porzioni")).toBeVisible();
});
