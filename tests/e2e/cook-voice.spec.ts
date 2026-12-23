import { expect, test } from "@playwright/test";
import { fakeVoice, spoken } from "./fake-voice.ts";

test("«Leggi i passi» reads each step, stops, and after a reload waits for a tap", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeVoice(page, 60_000);
  await page.goto("/ricette?q=carbonara");
  await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await page.getByRole("link", { name: "Cucina passo passo" }).click();
  await expect(page.getByRole("heading", { name: /^Passo 1 di \d+/ })).toBeVisible();
  const toggle = page.getByRole("checkbox", { name: "Leggi i passi" });
  await expect(toggle).not.toBeChecked();
  expect(await spoken(page)).toEqual([]);

  await toggle.check();
  await expect(page.getByRole("button", { name: "Ferma" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { name: /^Passo 2 di/ })).toBeVisible();
  await expect.poll(() => spoken(page)).toEqual(["Passo 1.", "Passo 2."]);
  await page.getByRole("button", { name: "Ferma" }).click();
  await expect(page.getByRole("button", { name: "Rileggi" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  // Remembered, but a fresh page may not speak before a tap: it says so and does not pretend.
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(page.getByText("Tocca un punto qualsiasi della pagina")).toBeVisible();
  expect(await spoken(page)).toEqual([]);
  await expect(page.getByRole("button", { name: "Ferma" })).toHaveCount(0);
  await page.getByRole("heading", { name: /^Passo 2 di/ }).click();
  await expect.poll(() => spoken(page)).toEqual(["Passo 2."]);
  await expect(page.getByRole("button", { name: "Ferma" })).toBeVisible();
});
