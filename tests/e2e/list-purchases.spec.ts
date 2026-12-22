import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

/** The public demo store (`DEMO_IDS.contextAlfa` in packages/db): there eggs and yolks are one box of eggs. */
const DEMO_STORE = "00000000-0000-4000-8000-0000000000c1";

const line = (rawText: string, name: string, quantity: string) => ({
  rawText, name, section: null, ingredientId: null, quantityKind: "exact", quantityMin: quantity, quantityMax: quantity, unit: "piece",
  unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear",
});

/**
 * «Aggiungi gli acquisti alla dispensa» for a row bought for two ingredients (docs/algoritmi/spesa.md
 * §5.5): it is in the panel, eggs already chosen, and what is chosen is what goes in. On a phone the
 * fields under each other have the same width, and the segments are big enough to press.
 */
test("una confezione per due ingredienti: si sceglie come va in dispensa", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page, "/liste");
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api/v1${path}`, { headers, data });
    expect(res.status(), await res.text()).toBe(201);
    return res.json();
  };
  const pantry = await post("/pantries", { name: "Dispensa di prova" });
  const recipe = await post("/recipes", {
    title: "Crema di prova",
    description: null,
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: [line("2 uova", "uova", "2"), line("4 tuorli", "tuorli", "4")],
    steps: [{ section: null, text: "Cuocete e servite.", timerSeconds: null }],
    visibility: "private",
  });
  const list = await post("/shopping-lists", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: DEMO_STORE });

  const foods = list.items.flatMap((i: { pantryFoods?: Array<{ ingredientId: string; name: string }> }) => i.pantryFoods ?? []);
  const egg = foods.find((x: { name: string }) => /^uov/i.test(x.name));
  const staple = await page.request.put(`/api/v1/pantries/${pantry.id}/staples/${egg.ingredientId}`, { headers, data: {} });
  expect(staple.ok(), await staple.text()).toBe(true);

  await page.goto(`/liste/${list.id}`);
  await page.getByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }).click();
  const width = await watchPageWidth(page);
  const panel = page.getByRole("region", { name: "Cosa hai comprato" });
  await panel.getByRole("checkbox", { name: /tuorlo/i }).check();
  const choice = panel.getByRole("radiogroup", { name: "In dispensa va come" });
  await expect(choice.getByRole("radio", { name: "Uovo" })).toBeChecked();
  // Eggs are always to be kept, yolks are not: only for eggs «Prima ne avevi?» (frigo.md §4.1).
  const before = panel.getByRole("radiogroup", { name: "Prima ne avevi?" });
  await expect(before.getByRole("radio", { name: "Non so" })).toBeChecked();
  await before.getByRole("radio", { name: "Ancora un po'" }).check();

  const asked = await before.boundingBox();
  const [picked, date] = [await choice.boundingBox(), await panel.getByRole("group", { name: /Scade il/ }).boundingBox()];
  expect(picked!.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(picked!.width - date!.width)).toBeLessThanOrEqual(1);
  expect(asked!.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(asked!.width - date!.width)).toBeLessThanOrEqual(1);
  expect((await width.widest()).scrollWidth).toBeLessThanOrEqual(360);

  await choice.getByRole("radio", { name: "Tuorlo" }).check();
  await expect(choice.getByRole("radio", { name: "Tuorlo" })).toBeChecked();
  await expect(before).toHaveCount(0);
  await panel.getByRole("button", { name: "Aggiungi 1 acquisto" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Tuorlo è nella dispensa «Dispensa di prova»." })).toBeVisible();

  await page.goto(`/dispense/${pantry.id}`);
  await expect(page.getByRole("listitem").filter({ hasText: /tuorlo/i }).first()).toBeVisible();
});
