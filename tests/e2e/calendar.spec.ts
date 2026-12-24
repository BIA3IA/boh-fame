import { expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";
import { openRow } from "./meal.ts";

/**
 * The personal calendar, step 1 of docs/algoritmi/calendario.md §14: «una settimana a mano».
 * A new account fills its week by hand on the desktop grid: a free entry and a recipe in
 * Monday's lunch, moves the recipe to dinner, deletes the free entry and takes it back with
 * «Annulla», then reloads and finds the week as it left it. On a phone the same week is a
 * list of days that never gets wider than the screen.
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

test("una settimana a mano: aggiungi, sposta, elimina e annulla, ricarica", async ({ page }) => {
  test.setTimeout(90_000);
  // Nothing in the calendar asks for what the CSP refuses (react-aria's own <style>, index.html).
  const blocked: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) blocked.push(m.text());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/calendario");
  await expect(page.getByRole("heading", { level: 1, name: "Boh, calendario" })).toBeVisible();
  await expect(page.getByText("Nessun pasto in questa settimana")).toBeVisible();
  // Next week: its Monday is ahead whatever day the test runs on, and a day gone by has no «+».
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  await expect(page.getByRole("button", { name: "Questa settimana" })).toBeVisible();

  // A free entry in Monday's lunch.
  await mondayCell(page, "Pranzo").getByRole("button", { name: /^Aggiungi pranzo/ }).click();
  let panel = page.getByRole("dialog", { name: /^Aggiungi a pranzo/ });
  await panel.getByLabel("Cosa mangiate").fill("pizza fuori");
  await panel.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: "pizza fuori, non nella spesa" })).toBeVisible();
  await expect(page.getByText("Nessun pasto in questa settimana")).toHaveCount(0);

  // A recipe from the catalog in the same place, for three: from the panel of the meal already there.
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: /^Aggiungi/ })).toHaveCount(0);
  await mondayCell(page, "Pranzo").getByRole("button", { name: /^pizza fuori/ }).click();
  await page.getByRole("dialog", { name: /^Pranzo, lunedì/ }).getByRole("button", { name: "Aggiungi un altro pasto a pranzo" }).click();
  panel = page.getByRole("dialog", { name: /^Aggiungi a pranzo/ });
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  const people = panel.getByRole("textbox", { name: "Persone" });
  const start = Number(await people.inputValue());
  for (let n = start; n < 3; n++) await panel.getByRole("button", { name: "Persone: più" }).click();
  for (let n = start; n > 3; n--) await panel.getByRole("button", { name: "Persone: meno" }).click();
  await expect(people).toHaveValue("3");
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(panel).toHaveCount(0);
  const carbonara = mondayCell(page, "Pranzo").getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" });
  await expect(carbonara).toBeVisible();

  // Move it to Monday's dinner from the panel (the keyboard way, §13.3).
  await carbonara.click();
  panel = page.getByRole("dialog", { name: /^Pranzo, lunedì/ });
  await expect(panel.getByRole("link", { name: "Spaghetti alla carbonara" })).toBeVisible();
  await openRow(panel, "Modifica");
  await panel.getByRole("button", { name: "Sposta in un altro giorno" }).click();
  // Fields in a column are as tall as what they hold, whichever stylesheet loads first: the label
  // «Pasto» and its button, not 220px.
  const [day, slot, confirm] = [panel.getByRole("group", { name: "Giorno" }), panel.getByRole("button", { name: /Pasto/ }), panel.getByRole("button", { name: "Sposta qui" })];
  const [dayBox, slotBox, confirmBox] = [(await day.boundingBox())!, (await slot.boundingBox())!, (await confirm.boundingBox())!];
  expect(slotBox.y - (dayBox.y + dayBox.height)).toBeLessThan(80);
  expect(confirmBox.y - (slotBox.y + slotBox.height)).toBeLessThan(80);
  await panel.getByRole("button", { name: /Pasto/ }).click();
  await page.getByRole("option", { name: "Cena" }).click();
  expect(blocked).toEqual([]);
  await panel.getByRole("button", { name: "Sposta qui" }).click();
  // The panel stays open on the moved meal, so its title becomes «Cena, …».
  panel = page.getByRole("dialog", { name: /^Cena, lunedì/ });
  await expect(panel.getByRole("status")).toHaveText(/^Spostato a cena di lunedì/);
  await expect(mondayCell(page, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" })).toBeVisible();
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: /carbonara/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Delete the free entry, then take it back.
  await mondayCell(page, "Pranzo").getByRole("button", { name: /^pizza fuori/ }).click();
  panel = page.getByRole("dialog", { name: /^Pranzo, lunedì/ });
  // «Elimina il pasto» is at the bottom of the panel, without opening «Modifica».
  await panel.getByRole("button", { name: "Elimina il pasto" }).click();
  await expect(page.getByText("Hai eliminato «pizza fuori».")).toBeVisible();
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: /^pizza fuori/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Annulla" }).click();
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: /^pizza fuori/ })).toBeVisible();

  // The server kept all of it.
  await page.reload();
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: "pizza fuori, non nella spesa" })).toBeVisible();
  await expect(mondayCell(page, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" })).toBeVisible();

  // On a phone the week is a list of days, no wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("table", { name: "Pasti della settimana" })).toHaveCount(0);
  const monday = page.getByRole("region", { name: /^Lunedì/ });
  await expect(monday.getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" })).toBeVisible();
  // Watched once the list has replaced the grid: for a frame after the resize the grid is still there.
  const width = await watchPageWidth(page);
  await monday.getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" }).click();
  panel = page.getByRole("dialog", { name: /^Cena, lunedì/ });
  await expect(panel).toBeVisible();
  // Tab into «Nota» shows all of it with its focus ring, however short the sheet is.
  await openRow(panel, "Modifica");
  for (const height of [476, 488, 500, 512]) {
    await page.setViewportSize({ width: 390, height });
    await panel.evaluate((sheet) => sheet.scrollTo(0, 0));
    await panel.getByRole("button", { name: /^Modifica/ }).focus();
    await page.keyboard.press("Tab");
    const note = panel.getByRole("textbox", { name: "Nota" });
    await expect(note).toBeFocused();
    const [field, sheet] = [(await note.boundingBox())!, (await panel.boundingBox())!];
    expect(sheet.y + sheet.height - (field.y + field.height), `«Nota» a ${height}px`).toBeGreaterThanOrEqual(4);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Escape");
  const { scrollWidth, screenWidth } = await width.widest();
  expect(scrollWidth).toBeLessThanOrEqual(screenWidth);
});
