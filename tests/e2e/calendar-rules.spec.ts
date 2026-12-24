import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

/**
 * «Regole dei pasti», step 10 of docs/algoritmi/calendario.md §14: a rule is written behind the gear of
 * the calendar and read as a sentence; too strict, «Riempi i giorni vuoti» leaves the place empty and says so; the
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
  const gear = page.getByRole("button", { name: /^Impostazioni del calendario/ });
  await expect(gear).toHaveAccessibleName("Impostazioni del calendario");
  const box = (await gear.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await gear.click();
  const settings = page.getByRole("dialog", { name: "Impostazioni del calendario" });
  await settings.getByRole("button", { name: "Aggiungi una regola" }).click();
  await settings.getByRole("radiogroup", { name: "Pasto" }).getByRole("radio", { name: "Colazione" }).check();
  await settings.getByRole("checkbox", { name: "Pesce" }).check();
  await settings.getByRole("button", { name: "Salva la regola" }).click();
  const list = settings.getByRole("list", { name: "Regole dei pasti" });
  await expect(list.getByText("Ogni giorno a colazione: pesce")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(gear).toBeFocused();
  await expect(gear).toHaveAccessibleName("Impostazioni del calendario, 1 regola attiva");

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
  await gear.click();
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
