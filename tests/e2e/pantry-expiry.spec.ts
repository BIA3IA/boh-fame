import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

/**
 * Step 4 of docs/algoritmi/frigo.md §10: storage place, «L'ho aperto», proposed expiry dates
 * with «Va bene» confirmation, and «In scadenza» / «Ancora buono» on an expired lot.
 */
test("storage place, proposed expiry with «Va bene», «L'ho aperto», and «In scadenza»", async ({ page }) => {
  await signIn(page, "/dispense");
  await page.getByLabel("Nome della dispensa").fill("Casa E2E scadenze");
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Casa E2E scadenze" })).toBeVisible();

  const addForm = page.getByRole("form", { name: "Aggiungi un ingrediente" });
  await addForm.getByRole("combobox", { name: "Cerca un ingrediente" }).fill("latte intero");
  await page.getByRole("option", { name: /^latte intero/i }).first().click();

  // Storage pre-selected to Frigo and proposed date shown with «Va bene»
  await expect(addForm.getByRole("button", { name: "Frigo" })).toHaveAttribute("aria-pressed", "true");
  await expect(addForm.getByRole("button", { name: "Va bene" })).toBeVisible();
  await addForm.getByRole("button", { name: "Va bene" }).click();

  await addForm.getByLabel("Quantità").fill("1");
  await addForm.getByRole("button", { name: /^Aggiungi latte intero/i }).click();

  const inPantry = page.getByRole("region", { name: /In dispensa/ });
  await expect(inPantry.getByText("Frigo")).toBeVisible();

  // «L'ho aperto» proposes the shorter open duration and saves on confirm
  await page.getByRole("button", { name: "L'ho aperto: latte intero" }).click();
  const openForm = page.getByRole("form", { name: "Segna aperto latte intero" });
  await expect(openForm.getByRole("button", { name: "Va bene" })).toBeVisible();
  await openForm.getByRole("button", { name: "Va bene" }).click();
  await openForm.getByRole("button", { name: "Segna aperto" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Hai segnato aperto: latte intero." })).toBeVisible();
  await expect(inPantry.getByText("Aperto oggi")).toBeVisible();
  // Open milk expires in 3 days -> shows up in «In scadenza»
  const expiring = page.getByRole("region", { name: /In scadenza/ });
  await expect(expiring.getByText("Latte intero")).toBeVisible();

  // With every action of an expired lot, the row wraps instead of widening the page on a phone
  await page.route("**/api/v1/pantries/*", async (route) => {
    const response = await route.fetch();
    const pantry = (await response.json()) as { lots: Array<Record<string, unknown>> };
    for (const lot of pantry.lots) Object.assign(lot, { openedOn: null, expiresOn: "2020-01-01", expired: true });
    await route.fulfill({ response, json: pantry });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole("button", { name: "Ancora buono: latte intero" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
