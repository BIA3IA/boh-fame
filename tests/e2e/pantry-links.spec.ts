import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

/** The public demo store (`DEMO_IDS.contextAlfa` in packages/db). */
const DEMO_STORE = "00000000-0000-4000-8000-0000000000c1";

const line = (rawText: string, name: string, quantity: string) => ({
  rawText, name, section: null, ingredientId: null, quantityKind: "exact", quantityMin: quantity, quantityMax: quantity, unit: "g",
  unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear",
});

/**
 * Step 7 of docs/algoritmi/frigo.md §10: the pantry has spaghetti and nobody knows how much. The
 * list asks (docs/algoritmi/spesa.md §4.3), one tap answers either way, and a reload keeps it.
 */
test("quanto ce n'è in dispensa non si sa: lo dice un tocco, «C'è» o «Da comprare»", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page, "/liste");
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api/v1${path}`, { headers, data });
    expect(res.status(), await res.text()).toBe(201);
    return res.json();
  };
  const foods = (await (await page.request.get("/api/v1/ingredients/suggest?q=spaghetti")).json()) as { items: Array<{ id: string; name: string }> };
  const pantry = await post("/pantries", { name: "Dispensa di prova" });
  await post(`/pantries/${pantry.id}/lots`, { ingredientId: foods.items.find((i) => i.name === "spaghetti")!.id, quantityState: "present_unknown", quantity: null });
  const recipe = await post("/recipes", {
    title: "Spaghetti di prova",
    description: null,
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: [line("200 g di spaghetti", "spaghetti", "200"), line("100 g di guanciale", "guanciale", "100")],
    steps: [{ section: null, text: "Cuocete e servite.", timerSeconds: null }],
    visibility: "private",
  });
  const list = await post("/shopping-lists", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: DEMO_STORE, pantryId: pantry.id });

  await page.goto(`/liste/${list.id}`);
  const question = page.getByRole("group", { name: "Da controllare: spaghetti" });
  await expect(question).toContainText("In dispensa c'è, ma non sappiamo se basta.");
  await expect(page.getByText("1 prodotto da cercare in dispensa")).toBeVisible();
  const [have, buy] = [question.getByRole("button", { name: "C'è: spaghetti" }), question.getByRole("button", { name: "Da comprare: spaghetti" })];
  const [a, b] = [await have.boundingBox(), await buy.boundingBox()];
  for (const box of [a!, b!]) expect(box.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(a!.width - b!.width)).toBeLessThanOrEqual(1);

  await have.click();
  const home = page.getByRole("region", { name: "Ci sono già" });
  await expect(home.getByText("Spaghetti")).toBeVisible();
  await expect(question).toHaveCount(0);
  await expect(page.getByText("1 prodotto da cercare in dispensa")).toHaveCount(0);
  await page.reload();
  await home.getByRole("button", { name: "Da comprare: spaghetti" }).click();

  await expect(home).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /^Spaghetti/ })).toBeFocused();
  await expect(question).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  // The pantry stays as it was: nobody said how much there is.
  const after = await (await page.request.get(`/api/v1/pantries/${pantry.id}`)).json();
  expect(after.lots).toHaveLength(1);
  expect(after.lots[0]).toMatchObject({ quantityState: "present_unknown" });
});
