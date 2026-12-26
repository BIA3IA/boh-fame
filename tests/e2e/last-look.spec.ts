import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

/**
 * «Dai un'occhiata prima di uscire» (docs/decisions.md): on a new list, the things to keep always
 * that still result at home; a tap adds one, once, and nothing moves with the first tick.
 */
test("prima di uscire: si guarda quello che c'è, si aggiunge con un tocco, e dopo la prima spunta non torna", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page, "/liste");
  const headers = { origin: new URL(page.url()).origin };
  const call = async (method: "GET" | "POST" | "PUT", path: string, data?: unknown) => {
    const res = await page.request.fetch(`/api/v1${path}`, { method, headers, data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const pantry = await call("POST", "/pantries", { name: "Casa" });
  const food = async (name: string) => {
    const hits = (await call("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`)) as { items: Array<{ id: string; name: string }> };
    return hits.items.find((i) => i.name === name)!.id;
  };
  const [latte, burro, riso] = [await food("latte intero"), await food("burro"), await food("riso")];
  const litre = { value: "1", unit: "l" };
  await call("POST", `/pantries/${pantry.id}/inventory-events`, { operationId: crypto.randomUUID(), type: "purchase", adjustments: [{ ingredientId: latte, quantity: litre, packages: 1, packageQuantity: litre }] });
  await call("POST", `/pantries/${pantry.id}/lots`, { ingredientId: burro, quantityState: "present_unknown" });
  // Never been there: «Da ricomprare» already says so, not this.
  for (const id of [latte, burro, riso]) await call("PUT", `/pantries/${pantry.id}/staples/${id}`, {});
  const recipes = (await call("GET", "/recipes?q=carbonara")) as { items: Array<{ id: string }> };
  const recipe = await call("GET", `/recipes/${recipes.items[0]!.id}`);
  const list = await call("POST", "/shopping-lists", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], pantryId: pantry.id });

  await page.goto(`/liste/${list.id}`);
  const look = page.getByRole("button", { name: /^Dai un'occhiata prima di uscire/ });
  await expect(look).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Aggiungi latte intero alla lista" })).toBeHidden();
  const width = await watchPageWidth(page);
  await look.click();
  await expect(page.getByText("comprato oggi")).toBeVisible();
  await expect(page.getByText("messo in dispensa oggi")).toBeVisible();
  await expect(page.getByRole("button", { name: "Aggiungi riso alla lista" })).toHaveCount(0);

  const add = page.getByRole("button", { name: "Aggiungi latte intero alla lista" });
  await add.scrollIntoViewIfNeeded();
  const before = (await add.boundingBox())!;
  expect(before.height).toBeGreaterThanOrEqual(44);
  await add.click();
  await expect(page.getByRole("checkbox", { name: /^Latte intero/ })).toBeVisible();
  await expect(page.getByText("Latte intero: aggiunto alla lista.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Aggiungi burro alla lista" })).toBeFocused();
  // It took the place of the other: nothing above it moved.
  expect((await page.getByRole("button", { name: "Aggiungi burro alla lista" }).boundingBox())!.y).toBeCloseTo(before.y, 0);
  expect((await width.widest()).scrollWidth).toBeLessThanOrEqual(360);

  await page.getByRole("checkbox", { name: /^Latte intero/ }).check();
  await expect(look).toBeVisible();
  await expect(async () => {
    const now = (await call("GET", `/shopping-lists/${list.id}`)) as { checkedCount: number };
    expect(now.checkedCount).toBe(1);
  }).toPass();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Spaghetti/ })).toBeVisible();
  await expect(look).toHaveCount(0);
});
