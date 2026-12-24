import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

/**
 * Step 4 of docs/algoritmi/frigo.md §10: storage place, «L'ho aperto», proposed expiry dates
 * with «Va bene» confirmation, and «Da usare presto» / «Ancora buono» on an expired lot.
 */
test("storage place, proposed expiry with «Va bene», «L'ho aperto», and «Da usare presto»", async ({ page }) => {
  await signIn(page, "/dispense");
  await page.getByLabel("Nome della dispensa").fill("Casa E2E scadenze");
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Casa E2E scadenze" })).toBeVisible();

  const addForm = page.getByRole("form", { name: "Aggiungi un ingrediente" });
  await addForm.getByRole("combobox", { name: "Aggiungi un ingrediente" }).fill("latte intero");
  await page.getByRole("option", { name: /^latte intero/i }).first().click();

  // Storage pre-selected to Frigo and proposed date shown with «Va bene»
  await expect(addForm.getByRole("button", { name: "Frigo" })).toHaveAttribute("aria-pressed", "true");
  await expect(addForm.getByRole("button", { name: "Va bene" })).toBeVisible();
  await addForm.getByRole("button", { name: "Va bene" }).click();

  await addForm.getByLabel("Quantità").fill("1");
  await addForm.getByRole("button", { name: /^Aggiungi latte intero/i }).click();

  // The group is the place: the row doesn't say it again
  const fridge = page.getByRole("region", { name: "Frigo 1" });
  await expect(fridge.getByText("Latte intero", { exact: true })).toBeVisible();

  // «L'ho aperto» proposes the shorter open duration and saves on confirm
  await page.getByRole("button", { name: "Correggi latte intero" }).click();
  await page.getByRole("button", { name: "L'ho aperto" }).click();
  const openForm = page.getByRole("form", { name: "Segna aperto latte intero" });
  await expect(openForm.getByRole("button", { name: "Va bene" })).toBeVisible();
  await openForm.getByRole("button", { name: "Va bene" }).click();
  await openForm.getByRole("button", { name: "Segna aperto" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Hai segnato aperto: latte intero." })).toBeAttached();
  // Open milk expires in 3 days -> it moves up to «Da usare presto», and the focus goes with it
  const soon = page.getByRole("region", { name: "Da usare presto 1" });
  await expect(soon.getByText("Latte intero", { exact: true })).toBeVisible();
  await expect(soon.getByText("aperto oggi")).toBeVisible();
  await expect(soon.getByRole("button", { name: "Correggi latte intero" })).toBeFocused();

  // An expired lot has every choice: they wrap instead of widening the page on a phone
  await page.route("**/api/v1/pantries/*", async (route) => {
    const response = await route.fetch();
    const pantry = (await response.json()) as { lots: Array<Record<string, unknown>> };
    for (const lot of pantry.lots) Object.assign(lot, { openedOn: null, expiresOn: "2020-01-01", expired: true });
    await route.fulfill({ response, json: pantry });
  });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await page.getByRole("button", { name: "Correggi latte intero" }).click();
  await expect(page.getByRole("form", { name: "Ancora buono: latte intero" })).toBeVisible();
  for (const name of ["Ancora buono", "Correggi", "L'ho aperto", "Buttato"]) await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
