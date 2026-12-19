import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

/**
 * «Finito» on a lot (docs/algoritmi/frigo.md §4.3): one tap, the lot leaves
 * «In dispensa» for «Finiti» with when it happened, and it stays so after a
 * reload. A correction brings it back.
 */
test("a lot marked «Finito» moves to «Finiti», survives a reload, and comes back with a correction", async ({ page }) => {
  await signIn(page, "/dispense");
  await page.getByLabel("Nome della dispensa").fill("Casa E2E frigo");
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Casa E2E frigo" })).toBeVisible();

  await page.getByRole("combobox", { name: "Cerca un ingrediente" }).fill("burro");
  await page.getByRole("option", { name: /^burro/i }).first().click();
  await page.getByLabel("Quantità").fill("250");
  await page.getByRole("form", { name: "Aggiungi un ingrediente" }).getByRole("button", { name: /^Aggiungi / }).click();
  const inPantry = page.getByRole("region", { name: /In dispensa/ });
  await expect(inPantry.getByText("250 g")).toBeVisible();

  await page.getByRole("button", { name: "Finito: burro" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Hai segnato finito: burro." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Finito: burro" })).toHaveCount(0);
  await expect(page.getByText("È tutto finito")).toBeVisible();

  await page.reload();
  await page.getByText("Finiti (1)").click();
  await expect(page.getByText("Finito oggi")).toBeVisible();

  // A mistake is a correction, recorded too: the lot is back with its quantity.
  await page.getByRole("button", { name: "Correggi burro" }).click();
  const form = page.getByRole("form", { name: "Correggi burro" });
  await form.getByLabel("Quantità").fill("100");
  await form.getByRole("button", { name: "Salva" }).click();
  await expect(inPantry.getByText("100 g")).toBeVisible();
  await expect(page.getByText(/^Finiti/)).toHaveCount(0);
});
