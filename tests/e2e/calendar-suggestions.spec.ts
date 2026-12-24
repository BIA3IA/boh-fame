import { expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";

/**
 * Step 5 of docs/algoritmi/calendario.md §14: «Metti in calendario» from a recipe page and
 * «Proposte per questo posto» (with «Altre tre» and «Cambia») in the calendar.
 */

function mondayCell(page: Page, slot: "Pranzo" | "Cena"): Locator {
  return page
    .getByRole("table", { name: "Pasti della settimana" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: slot }) })
    .getByRole("cell")
    .first();
}

test("metti in calendario dalla pagina ricetta, poi proposte per questo posto e altre tre", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Sign in and open a recipe from the catalog.
  await signIn(page, "/ricette");
  await page.getByRole("link", { name: /Spaghetti alla carbonara/i }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Spaghetti alla carbonara" })).toBeVisible();

  // Put the recipe into the personal calendar via «Metti in calendario».
  const heading = page.getByRole("heading", { level: 1, name: "Spaghetti alla carbonara", includeHidden: true });
  const before = await heading.boundingBox();
  await page.getByRole("button", { name: "In calendario" }).click();
  const putPanel = page.getByRole("dialog", { name: "Metti in calendario" });
  await expect(putPanel).toBeVisible();
  // The window is over the page, which doesn't move.
  expect(await heading.boundingBox()).toEqual(before);
  // On a phone every question is as wide as the button that ends them.
  await page.setViewportSize({ width: 390, height: 844 });
  const width = async (name: RegExp) => Math.round((await putPanel.getByRole("button", { name }).boundingBox())!.width);
  const day = (await putPanel.getByRole("group", { name: "Giorno" }).boundingBox())!.width;
  expect([Math.round(day), await width(/Pasto/)]).toEqual([await width(/^Metti in calendario$/), await width(/^Metti in calendario$/)]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await putPanel.getByRole("button", { name: /Pasto/ }).click();
  await page.getByRole("option", { name: "Cena" }).click();
  await putPanel.getByRole("button", { name: "Metti in calendario" }).click();

  // The confirmation, in the same window, links straight to the calendar week.
  const openCal = page.getByRole("link", { name: "Apri il calendario" });
  await expect(openCal).toBeVisible();
  await openCal.click();
  await expect(page.getByRole("heading", { level: 1, name: "Boh, calendario" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Spaghetti alla carbonara/ })).toBeVisible();

  // Open the lunch of a Monday ahead and use «Proposte per questo posto» + «Altre tre».
  const week = page.url();
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).not.toHaveURL(week);
  await mondayCell(page, "Pranzo").getByRole("button", { name: /^Aggiungi pranzo/ }).click();
  const addPanel = page.getByRole("dialog", { name: /^Aggiungi a pranzo/ });
  const suggestBtn = addPanel.getByRole("button", { name: "Proposte per questo posto" });
  await expect(suggestBtn).toBeVisible();
  await suggestBtn.click();

  const list = addPanel.getByRole("list", { name: "Proposte per questo posto" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  const firstTitles = await list.getByRole("listitem").allTextContents();

  // «Altre tre» loads three new proposals.
  await addPanel.getByRole("button", { name: "Altre tre" }).click();
  await expect(async () => {
    const nextTitles = await list.getByRole("listitem").allTextContents();
    expect(nextTitles).not.toEqual(firstTitles);
  }).toPass({ timeout: 5000 });

  // Pick the first proposal of the second draw: it lands in Monday lunch.
  const pickBtn = list.getByRole("button", { name: /^Scegli / }).first();
  const pickedTitle = ((await pickBtn.getAttribute("aria-label")) ?? "").replace(/^Scegli /, "");
  await pickBtn.click();
  await expect(addPanel).toHaveCount(0);
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: new RegExp(`^${pickedTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) })).toBeVisible();
});
