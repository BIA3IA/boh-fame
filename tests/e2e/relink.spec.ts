import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { writeRows } from "./recipe-form.ts";

/**
 * «Da rivedere» on the recipe page (docs/algoritmi/alimenti.md §6.8, §10 step 8). The browser
 * cannot change the catalogue, and the job runs on the server: so the recipe is real, and the
 * mark the job would have written is added to the page's own answer. The choice goes out as the
 * page sends it, and the answer (here the recipe without the mark, not the real endpoint) takes the
 * box away. The job and the endpoint are covered against Postgres in apps/api/test/relink.test.ts.
 */

const CANDIDATE = { id: "00000000-0000-4000-8000-00000000c0de", name: "olio di arachidi" };

test("una riga da rivedere: si vede solo il riquadro, si sceglie, sparisce", async ({ page }) => {
  await signIn(page, "/ricette/nuova");
  await page.getByLabel("Titolo").fill("Frittelle della E2E da rivedere");
  await page.getByLabel("Dosi per").fill("2 persone");
  await writeRows(page, "Ingredienti", "200 g di farina 00\n2 cucchiai di olio di semi");
  await writeRows(page, "Procedimento", "Impastate.\nFriggete.");
  await page.getByRole("button", { name: "Salva ricetta" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Frittelle della E2E da rivedere" })).toBeVisible();
  const recipeId = new URL(page.url()).pathname.split("/")[2]!;

  // The recipe as GET /recipes/:id returns it to the owner, read once: a handler that asks the server
  // itself fails when the reload drops the request it was answering.
  const read = await page.request.get(`/api/v1/recipes/${recipeId}`);
  expect(read.ok()).toBe(true);
  const settledRecipe = await read.json();
  // The job's mark on the oil line.
  const marked = {
    ...settledRecipe,
    ingredients: settledRecipe.ingredients.map((l: { name: string; ingredient: unknown }) =>
      l.name === "olio di semi" ? { ...l, review: { current: l.ingredient, candidates: [CANDIDATE], markedAt: new Date().toISOString() } } : l,
    ),
  };
  let sent: unknown = null;
  await page.route(`**/api/v1/recipes/${recipeId}`, (route) => route.fulfill({ json: sent ? settledRecipe : marked }));
  await page.route(`**/api/v1/recipes/${recipeId}/lines/*/review`, (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: settledRecipe });
  });
  await page.reload();

  const box = page.getByRole("region", { name: "Una riga da rivedere" });
  await expect(box).toBeVisible();
  await expect(box.getByText("2 cucchiai di olio di semi")).toBeVisible();
  await expect(box.getByText(`Con l'elenco nuovo sarebbe «${CANDIDATE.name}».`, { exact: false })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "olio di semi" }).getByText(/da rivedere/)).toBeVisible();

  await box.getByRole("button", { name: `Usa ${CANDIDATE.name}` }).click();
  await expect(box).toBeHidden();
  expect(sent).toEqual({ ingredientId: CANDIDATE.id });
});
