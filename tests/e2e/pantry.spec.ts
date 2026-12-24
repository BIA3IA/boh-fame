import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

/**
 * «Finito» on a lot (docs/algoritmi/frigo.md §4.3): one tap, the lot leaves
 * its place («Frigo») for «Finiti» with when it happened, and it stays so after a
 * reload. «Annulla» in its place, or a correction later, brings it back.
 */
test("a lot marked «Finito» can be taken back, moves to «Finiti», survives a reload, and comes back with a correction", async ({ page }) => {
  await signIn(page, "/dispense");
  await page.getByLabel("Nome della dispensa").fill("Casa E2E frigo");
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Casa E2E frigo" })).toBeVisible();

  // A window opened from the menu gives the focus back to it.
  const menu = page.getByRole("button", { name: "Altre azioni sulla dispensa" });
  for (const item of ["Rinomina", "Nuova dispensa", "Elimina dispensa"]) {
    await menu.click();
    await page.getByRole("menuitem", { name: item }).click();
    await page.getByRole("dialog", { name: item }).getByRole("button", { name: "Annulla" }).click();
    await expect(menu).toBeFocused();
  }

  await page.getByRole("combobox", { name: "Aggiungi un ingrediente" }).fill("burro");
  await page.getByRole("option", { name: /^burro/i }).first().click();
  await page.getByLabel("Quantità").fill("250");
  await page.getByRole("form", { name: "Aggiungi un ingrediente" }).getByRole("button", { name: /^Aggiungi (?!con il codice)/ }).click();
  const inPantry = page.getByRole("region", { name: /^Frigo/ });
  await expect(inPantry.getByText("250 g")).toBeVisible();

  await page.getByRole("button", { name: "Finito: burro" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Finito: burro. Puoi annullare." })).toBeAttached();
  await expect(page.getByRole("button", { name: "Finito: burro" })).toHaveCount(0);
  await expect(page.getByText("Finiti 1")).toBeVisible();

  // A slip of the finger: no dialog before, «Annulla» after, and the lot is as it was.
  const undo = page.getByRole("button", { name: "Annulla «Finito»: burro" });
  await expect(undo).toBeFocused();
  await undo.click();
  await expect(inPantry.getByText("250 g")).toBeVisible();
  await expect(page.getByRole("button", { name: "Finito: burro" })).toBeFocused();
  await expect(page.getByText(/^Finiti/)).toHaveCount(0);

  await page.getByRole("button", { name: "Finito: burro" }).click();
  await expect(undo).toBeVisible();
  await page.reload();
  await expect(page.getByText("È tutto finito")).toBeVisible();
  await expect(undo).toHaveCount(0);
  await page.getByText("Finiti 1").click();
  await expect(page.getByText("Finito oggi")).toBeVisible();

  // A mistake is a correction, recorded too: the lot is back with its quantity.
  await page.getByRole("button", { name: "Correggi burro" }).click();
  const form = page.getByRole("form", { name: "Correggi burro" });
  await form.getByLabel("Quantità").fill("100");
  await form.getByRole("button", { name: "Salva" }).click();
  await expect(inPantry.getByText("100 g")).toBeVisible();
  await expect(page.getByText(/^Finiti/)).toHaveCount(0);
});
