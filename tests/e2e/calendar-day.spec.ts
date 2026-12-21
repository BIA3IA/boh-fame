import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

for (const width of [390, 1440]) {
  test(`vista Giorno: navigazione e pasto modificabile a ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, "/calendario");
    // Phones have the strip of the days; on desktop the headers of the grid are the links.
    const days = width < 1024 ? page.getByRole("navigation", { name: "Giorni della settimana" }) : page.getByRole("table", { name: "Pasti della settimana" });
    const first = days.getByRole("link").first();
    await first.click();
    await expect(page).toHaveURL(/vista=giorno/);
    const address = page.url();
    const checkWidth = await watchPageWidth(page);
    await page.getByRole("button", { name: "Aggiungi pranzo", exact: true }).click();
    const panel = page.getByRole(width < 1024 ? "dialog" : "complementary");
    await panel.getByLabel("Cosa mangiate").fill("pizza fuori");
    await panel.getByRole("button", { name: "Aggiungi", exact: true }).click();
    const meal = page.getByRole("article", { name: "pizza fuori" });
    await expect(meal).toBeVisible();
    await expect(meal.locator("img")).toHaveCount(0);
    // The note keeps its three lines and its field is no taller than them (stylesheet order).
    const note = meal.getByLabel("Nota", { exact: true });
    const save = meal.getByRole("button", { name: "Salva", exact: true });
    const [noteBox, saveBox] = [(await note.boundingBox())!, (await save.boundingBox())!];
    expect(noteBox.height).toBeGreaterThanOrEqual(72);
    expect(saveBox.y - (noteBox.y + noteBox.height)).toBeLessThan(40);
    await meal.getByLabel("Nota", { exact: true }).fill("prenotare alle 20");
    await meal.getByRole("button", { name: "Salva", exact: true }).click();
    await expect(meal.getByRole("status")).toHaveText("Salvato.");
    await page.getByRole("button", { name: "Giorno dopo", exact: true }).click();
    await expect(meal).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(address);
    await expect(meal.getByLabel("Nota", { exact: true })).toHaveValue("prenotare alle 20");
    const measured = await checkWidth.widest();
    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.screenWidth);
    await page.reload();
    await expect(meal).toBeVisible();
    await page.getByRole("button", { name: "Settimana", exact: true }).click();
    await expect(page).not.toHaveURL(/vista=giorno/);
  });
}
