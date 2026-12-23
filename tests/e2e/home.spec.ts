import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

// docs/decisions.md «La ricetta di oggi»: the picks come from the server and stay put all day;
// a half-done shopping list shows the recipes it is for.
test.describe("home: picks of the day and shopping to finish", () => {
  test("the recipe of the day and the other ideas stay the same on reload", async ({ page }) => {
    await page.goto("/");
    const spotlight = page.locator("article").filter({ hasText: "La ricetta di oggi" });
    const title = spotlight.getByRole("heading", { level: 2 });
    await expect(title).toBeVisible();
    const carousel = page.getByRole("region", { name: "Altre idee per oggi" });
    await expect(carousel.getByRole("listitem").first()).toBeVisible();
    const links = async () => [
      await spotlight.getByRole("link").getAttribute("href"),
      ...(await carousel.getByRole("listitem").getByRole("link").evaluateAll((as) => as.map((a) => a.getAttribute("href")))),
    ];
    const before = await links();
    // Nine different recipes: the recipe of the day is not repeated in the carousel.
    expect(new Set(before).size).toBe(before.length);

    await page.reload();
    await expect(title).toBeVisible();
    await expect(carousel.getByRole("listitem").first()).toBeVisible();
    expect(await links()).toEqual(before);
  });

  test("a half-done list shows its recipe beside it, as a link to the recipe", async ({ page }) => {
    await signIn(page, "/ricette?q=carbonara");
    await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
    await page.getByRole("button", { name: "In lista" }).click();
    await page.getByRole("button", { name: "Crea la lista", exact: true }).click();
    // The recipe page has the same title: without the address, leaving could cancel the creation.
    await expect(page).toHaveURL(/\/liste\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name: "Spaghetti alla carbonara" })).toBeVisible();

    await page.goto("/");
    const resume = page.getByRole("region", { name: "Spesa da finire" });
    await expect(resume.getByRole("link", { name: /^Spaghetti alla carbonara\s· \d+ cose da prendere$/ })).toBeVisible();
    const recipes = resume.getByRole("list", { name: "Ricette di Spaghetti alla carbonara" });
    await expect(recipes.getByRole("listitem")).toHaveCount(1);
    await recipes.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
    await expect(page).toHaveURL(/\/ricette\/[0-9a-f-]+\/spaghetti-alla-carbonara$/);
    await expect(page.getByRole("heading", { level: 1, name: "Spaghetti alla carbonara" })).toBeVisible();
  });
});
