import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

/**
 * «Regole dei pasti», step 10 of docs/algoritmi/calendario.md §14: a rule is written on the calendar
 * and read as a sentence; too strict, «Riempi i giorni vuoti» leaves the place empty and says so; the
 * rule is changed from there and the place gets its recipe, without closing anything.
 */

test("una regola: si scrive, svuota un posto, si cambia da lì e il posto si riempie", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/calendario");
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  const width = await watchPageWidth(page);

  // None of the sample recipes is a fish dish.
  await page.getByText("Regole dei pasti", { exact: true }).click();
  await page.getByRole("button", { name: "Aggiungi una regola" }).click();
  await page.getByRole("radiogroup", { name: "Pasto" }).getByRole("radio", { name: "Colazione" }).check();
  await page.getByRole("checkbox", { name: "Pesce" }).check();
  await page.getByRole("button", { name: "Salva la regola" }).click();
  const list = page.getByRole("list", { name: "Regole dei pasti" });
  await expect(list.getByText("Ogni giorno a colazione: pesce")).toBeVisible();

  await page.getByRole("button", { name: "Riempi i giorni vuoti" }).click();
  const dialog = page.getByRole("dialog", { name: "Boh, riempi i giorni vuoti" });
  for (const slot of ["Pranzo", "Cena"]) await dialog.getByRole("checkbox", { name: slot }).uncheck();
  await dialog.getByRole("checkbox", { name: "Colazione" }).check();
  await dialog.getByRole("button", { name: "Proponi" }).click();
  const monday = dialog.getByRole("region", { name: /^Lunedì/ });
  await expect(monday.getByText("Nessuna ricetta per lunedì a colazione con queste regole.")).toBeVisible();

  await monday.getByRole("button", { name: "Cambia la regola per lunedì colazione" }).click();
  const form = monday.getByRole("group", { name: "Ogni giorno a colazione" });
  await form.getByRole("checkbox", { name: "Primi" }).check();
  await form.getByRole("button", { name: "Salva la regola" }).click();
  await expect(monday.getByRole("button", { name: "Rigenera lunedì colazione" })).toBeVisible();
  await dialog.getByRole("button", { name: /^Metti nel calendario/ }).click();
  await expect(dialog).toHaveCount(0);

  // It is the same rule, changed; and it can be taken away.
  await expect(list.getByText("Ogni giorno a colazione: primi o pesce")).toBeVisible();
  await list.getByRole("button", { name: "Cambia la regola: ogni giorno a colazione" }).click();
  const edit = list.getByRole("group", { name: "Ogni giorno a colazione" });
  const widths = await edit.getByRole("button").evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().width)));
  expect(new Set(widths).size).toBe(1);
  await edit.getByRole("button", { name: "Togli la regola" }).click();
  await expect(list).toHaveCount(0);
  const { scrollWidth, screenWidth } = await width.widest();
  expect(scrollWidth).toBeLessThanOrEqual(screenWidth);
});
