import { expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";
import { openRow } from "./meal.ts";

/**
 * «Crea la lista della spesa», step 6 of docs/algoritmi/calendario.md §14 (§8, §13.5). Next week has a dinner
 * from a recipe and a free entry: the list takes the first and names the second. Then the dinner
 * is for more people: the list says so, shows what changes, and changes only when told, keeping
 * the row already ticked. On a phone the button and its dialog fit the screen.
 */

/** The cell of the grid for a place (row) on the first day of the week. */
function mondayCell(page: Page, slot: "Pranzo" | "Cena"): Locator {
  return page
    .getByRole("table", { name: "Pasti della settimana" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: slot }) })
    .getByRole("cell")
    .first();
}

test("dal calendario alla lista: crea, spunta, cambia le persone, aggiorna", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/calendario");
  // Next week, whole and ahead whatever day the test runs on.
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  const week = page.url();

  await mondayCell(page, "Pranzo").getByRole("button", { name: /^Aggiungi pranzo/ }).click();
  let panel = page.getByRole("dialog", { name: /^Aggiungi a pranzo/ });
  await panel.getByLabel("Cosa mangiate").fill("pizza fuori");
  await panel.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await expect(panel).toHaveCount(0);

  await mondayCell(page, "Cena").getByRole("button", { name: /^Aggiungi cena/ }).click();
  panel = page.getByRole("dialog", { name: /^Aggiungi a cena/ });
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  const people = panel.getByRole("textbox", { name: "Persone" });
  const start = Number(await people.inputValue());
  for (let n = start; n < 2; n++) await panel.getByRole("button", { name: "Persone: più" }).click();
  for (let n = start; n > 2; n--) await panel.getByRole("button", { name: "Persone: meno" }).click();
  await expect(people).toHaveValue("2");
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(panel).toHaveCount(0);

  // The dialog starts from the week on screen and says what goes in before creating.
  await page.getByRole("button", { name: "Crea la lista della spesa" }).click();
  const dialog = page.getByRole("dialog", { name: "Lista della spesa dai pasti" });
  await expect(dialog.getByRole("status")).toHaveText("1 pasto, 1 voce non nella spesa");
  await expect(dialog.getByText("Non nella spesa: lunedì, pizza fuori.")).toBeVisible();
  await dialog.getByRole("button", { name: "Crea la lista" }).click();

  await expect(page).toHaveURL(/\/liste\/[0-9a-f-]{36}$/);
  const listUrl = page.url();
  const title = page.getByRole("heading", { level: 1, name: /^Spesa di / });
  await expect(title).toBeVisible();
  const name = (await title.textContent())!.trim();
  await expect(page.getByText("lunedì, pizza fuori")).toBeVisible();
  // The recipes wait in a closed row beside the list (spesa.md §3.6).
  await page.locator("summary", { hasText: "Ricette, negozio e dispensa" }).click();
  await expect(page.getByText(/^Lunedì \d+, a cena$/)).toBeVisible();
  const guanciale = page.getByRole("checkbox", { name: /^Guanciale/ });
  await guanciale.click();
  await expect(guanciale).toBeChecked();

  // The meal says which list has it, and shopping again would leave it out.
  await page.goto(week);
  const meal = mondayCell(page, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ });
  // An icon on the tile, with the list in its name and on hover.
  await expect(meal.getByTitle(/^In lista: /)).toBeVisible();
  await expect(meal).toHaveAccessibleName(/, in lista: /);
  await page.getByRole("button", { name: "Crea la lista della spesa" }).click();
  await expect(dialog.getByRole("status")).toHaveText("0 pasti, 1 voce non nella spesa, 1 pasto già in un'altra lista");
  await expect(dialog.getByRole("button", { name: "Crea la lista" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /Lunedì cena è già in/ }).check();
  await expect(dialog.getByRole("button", { name: "Crea la lista" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Annulla" }).click();
  await expect(dialog).toHaveCount(0);

  // Two more people.
  await expect(meal).toHaveAccessibleName(new RegExp(`in lista: ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  await meal.click();
  panel = page.getByRole("dialog", { name: /^Cena, lunedì/ });
  await openRow(panel, "Porzioni");
  await panel.getByRole("button", { name: "Porzioni: più" }).click();
  await panel.getByRole("button", { name: "Porzioni: più" }).click();
  await panel.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(panel.getByRole("status")).toHaveText("Salvato.");

  // The list tells, previews, and changes only on the second «Aggiorna la lista».
  await page.goto(listUrl);
  const changed = page.getByRole("region", { name: "Il calendario è cambiato" });
  await expect(changed.getByText("Lunedì cena, Spaghetti alla carbonara: da 2 a 4 persone")).toBeVisible();
  await changed.getByRole("button", { name: "Aggiorna la lista" }).click();
  await expect(changed.getByRole("heading", { name: "Ecco cosa cambia" })).toBeVisible();
  await expect(changed.getByText("Già presi, da integrare")).toBeVisible();
  await changed.getByRole("button", { name: "Aggiorna la lista" }).click();
  await expect(page.getByText("Fatto: la lista è aggiornata con il calendario.")).toBeVisible();
  await expect(page.getByText("Fatto: la lista è aggiornata con il calendario.")).toBeFocused();
  await expect(changed).toHaveCount(0);
  await expect(guanciale).toBeChecked();
  await expect(page.getByText(/^da integrare/).first()).toBeVisible();

  // The server kept all of it, and has nothing more to say.
  await page.reload();
  await expect(guanciale).toBeChecked();
  await expect(changed).toHaveCount(0);
});

test("«Crea la lista della spesa» sul telefono: a portata di pollice, senza allargare la pagina", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/calendario");
  const button = page.getByRole("button", { name: "Crea la lista della spesa" });
  await expect(button).toBeInViewport();
  const width = await watchPageWidth(page);
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Lista della spesa dai pasti" });
  await expect(dialog.getByText("Nessun pasto in questi giorni.")).toBeVisible();
  // All of it fits: the actions are there without scrolling.
  await expect(dialog.getByRole("button", { name: "Annulla" })).toBeInViewport({ ratio: 1 });
  // The list of choices opens above the dialog, not behind it.
  await dialog.getByRole("button", { name: /Lista/ }).click();
  const choices = page.getByRole("listbox");
  await expect(choices).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(choices).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /Lista/ }).click();
  await page.getByRole("option", { name: "Nuova lista" }).click();
  await expect(choices).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Crea la lista" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  const { scrollWidth, screenWidth } = await width.widest();
  expect(scrollWidth).toBeLessThanOrEqual(screenWidth);
});
