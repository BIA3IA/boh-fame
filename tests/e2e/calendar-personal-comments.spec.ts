import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { openRow } from "./meal.ts";

// Run on Drago Bianco against synthetic data, after the production build.
test("appunti personali: Tu, modifica, elimina, Annulla e persistenza", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/calendario");
  // A Monday ahead: a day gone by has no «+» in the week.
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  const cell = page.getByRole("table", { name: "Pasti della settimana" }).getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Pranzo" }) }).getByRole("cell").first();
  await cell.getByRole("button", { name: /^Aggiungi pranzo/ }).click();
  let panel = page.getByRole("dialog");
  await panel.getByLabel("Cosa mangiate").fill("Appunto personale");
  await panel.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await cell.getByRole("button", { name: /^Appunto personale/ }).click();
  panel = page.getByRole("dialog");
  await openRow(panel, "Commenti");
  await expect(panel.getByText(/lo leggi solo tu/)).toBeVisible();
  await panel.getByLabel("Scrivi un commento").fill("La prossima volta meno pepe");
  await panel.getByRole("button", { name: "Invia", exact: true }).click();
  const list = panel.getByRole("list", { name: "Commenti" });
  await expect(list.getByText("Tu", { exact: true })).toBeVisible();
  await expect(panel.getByText("Nuovi da qui")).toHaveCount(0);
  // The actions of a comment are behind its «…»; on one's own note there is no «Togli».
  await list.getByRole("button", { name: /^Azioni sul tuo commento/ }).click();
  await expect(list.getByRole("button", { name: "Togli", exact: true })).toHaveCount(0);
  await list.getByRole("button", { name: "Modifica", exact: true }).click();
  await list.getByRole("textbox").fill("Meno sale");
  await list.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(list.getByText("Meno sale", { exact: true })).toBeVisible();
  await list.getByRole("button", { name: /^Azioni sul tuo commento/ }).click();
  await list.getByRole("button", { name: "Elimina", exact: true }).click();
  await panel.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(list.getByText("Meno sale", { exact: true })).toBeVisible();
  await page.reload();
  await cell.getByRole("button", { name: /^Appunto personale/ }).click();
  // The last one is on the closed row too.
  await expect(panel.getByRole("button", { name: "Commenti (1), Tu: Meno sale" })).toBeVisible();
  await openRow(panel, "Commenti");
  await expect(page.getByRole("list", { name: "Commenti" }).getByText("Meno sale", { exact: true })).toBeVisible();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const path = testInfo.outputPath(`commenti-personali-${width}-${colorScheme}.png`);
      await page.screenshot({ path, fullPage: true });
      await testInfo.attach(`commenti-personali-${width}-${colorScheme}`, { path, contentType: "image/png" });
    }
  }
});
