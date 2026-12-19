import { devices, expect, test } from "@playwright/test";
import { watchPageWidth } from "./layout.ts";

/**
 * The personal wheel on a phone: the spinning disc must never make the page wider
 * than the screen, during the spin or wherever it lands. A wider page zooms out on
 * a phone and every tap after it lands somewhere else.
 */

const { defaultBrowserType: _, ...pixel7 } = devices["Pixel 7"];
test.use({ ...pixel7, colorScheme: "light" });

test("the spinning wheel never widens the page on a phone", async ({ page }) => {
  await page.goto("/ruota");
  await expect(page.getByRole("heading", { level: 1, name: "Boh, sceglie la ruota" })).toBeVisible();
  for (const idea of ["Kebab", "Avanzi di ieri", "Pizza da asporto", "Sushi", "Risotto"]) {
    await page.getByLabel("Un'idea").fill(idea);
    await page.getByRole("button", { name: "Aggiungi" }).click();
  }

  const atRest = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(atRest, "the page is wider than the screen before any spin").toBeLessThanOrEqual(page.viewportSize()!.width);

  // Three spins land in three different places; each one turns through every angle.
  for (let i = 0; i < 3; i++) {
    const width = await watchPageWidth(page);
    await page.getByRole("button", { name: i === 0 ? "Gira la ruota" : "Rigira" }).click();
    await expect(page.getByText("Ha deciso la ruota", { exact: true })).toBeVisible({ timeout: 15_000 });
    const { scrollWidth, screenWidth } = await width.widest();
    expect(scrollWidth, `spin ${i + 1}: the page got wider than the screen`).toBeLessThanOrEqual(screenWidth);
  }
});
