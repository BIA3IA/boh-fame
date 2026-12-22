import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";
import { openRow } from "./meal.ts";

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
    await openRow(meal, "Modifica");
    await expect(save).toHaveCount(0);
    await note.fill("prenotare alle 20");
    const [noteBox, saveBox] = [(await note.boundingBox())!, (await save.boundingBox())!];
    expect(noteBox.height).toBeGreaterThanOrEqual(72);
    expect(saveBox.y - (noteBox.y + noteBox.height)).toBeLessThan(40);
    await save.click();
    await expect(meal.getByRole("status")).toHaveText("Salvato.");
    await expect(save).toHaveCount(0);
    // Lunch and dinner are side by side where there is room, one under the other on a phone.
    const [lunch, dinner] = [(await page.getByRole("region", { name: "Pranzo" }).boundingBox())!, (await page.getByRole("region", { name: "Cena" }).boundingBox())!];
    if (width >= 900) expect(Math.abs(lunch.y - dinner.y)).toBeLessThan(2);
    else expect(dinner.y).toBeGreaterThanOrEqual(lunch.y + lunch.height);
    await page.getByRole("button", { name: "Giorno dopo", exact: true }).click();
    await expect(meal).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(address);
    // In the head of the card; the field in «Modifica», closed again on the way back, has it too.
    await expect(meal.getByRole("paragraph").filter({ hasText: "prenotare alle 20" })).toBeVisible();
    await expect(meal.getByRole("button", { name: /^Modifica/ })).toHaveAttribute("aria-expanded", "false");
    await expect(note).toBeHidden();
    const measured = await checkWidth.widest();
    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.screenWidth);
    await page.reload();
    await expect(meal).toBeVisible();
    await page.getByRole("button", { name: "Settimana", exact: true }).click();
    await expect(page).not.toHaveURL(/vista=giorno/);
  });
}
