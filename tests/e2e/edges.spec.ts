import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { crookedBoxes } from "./layout.ts";

/**
 * docs/design.md, «Riquadri impilati, stessi bordi» and «Una tendina sola»: what the owner found
 * crooked on «Boh, casa» on 22/12/2026 (a 605 px row above a 720 px box).
 */
test("stacked boxes share their edges, on a phone and on a desktop", async ({ page }) => {
  await signIn(page, "/casa");
  await page.getByLabel("Nome della casa").fill("Casa dritta");
  await page.getByLabel("Il tuo nome in casa").fill("Anna");
  await page.getByRole("button", { name: "Crea la casa" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Casa dritta" })).toBeVisible();

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });

    await page.goto("/casa");
    await expect(page.getByText("1 persona, la gestisci tu")).toBeVisible();
    await page.getByRole("button", { name: "Crea un'altra casa" }).click();
    await expect(page.getByLabel("Nome della casa")).toBeFocused();
    if (width < 768) {
      const houses = await crookedBoxes(page.getByRole("list", { name: "Le tue case" }).locator(".."));
      expect(houses.crooked).toEqual([]);
      expect(houses.boxes).toBeGreaterThanOrEqual(2);
    } else {
      // One house and the card to create one: half a row each, and as tall as each other when closed.
      const house = page.getByRole("list", { name: "Le tue case" }).getByRole("listitem");
      const form = (await page.getByRole("region", { name: "Crea un'altra casa" }).boundingBox())!;
      const open = (await house.boundingBox())!;
      expect(Math.abs(form.width - open.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(form.y - open.y)).toBeLessThanOrEqual(1);
      await page.getByRole("button", { name: "Annulla" }).click();
      const card = (await page.getByRole("button", { name: "Crea un'altra casa" }).boundingBox())!;
      expect(Math.abs(card.height - (await house.boundingBox())!.height)).toBeLessThanOrEqual(1);
    }

    await page.goto("/negozi");
    await expect(page.getByRole("list", { name: "Negozi", exact: true }).getByRole("listitem").first()).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Non c'è? Aggiungilo tu" }).click();
    // Two columns from 768px: the list and the open form share the second one.
    const stores = await crookedBoxes(page.getByRole("region", { name: "Tutti i negozi" }).locator(".."));
    expect(stores.crooked).toEqual([]);
    expect(stores.boxes).toBeGreaterThanOrEqual(2);
  }

  // The whole row leads inside, not only the name.
  await page.goto("/casa");
  const row = page.getByRole("list", { name: "Le tue case" }).getByRole("listitem");
  const box = (await row.boundingBox())!;
  await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2);
  await expect(page.getByRole("heading", { level: 1, name: "Casa dritta" })).toBeVisible();
});

test("a closed disclosure is all button, with the same space above and below", async ({ page }) => {
  await page.goto("/ricette");
  const closed = page.locator("aside details:not([open])");
  await expect(closed.first()).toBeVisible();
  for (const details of await closed.all()) {
    const m = await details.evaluate((el) => {
      const outer = el.getBoundingClientRect();
      const summary = el.querySelector("summary")!;
      const s = summary.getBoundingClientRect();
      const text = summary.querySelector("span")!.getBoundingClientRect();
      return { row: s.height, spare: outer.height - s.height, side: outer.width - s.width, tilt: Math.abs(text.top - outer.top - (outer.bottom - text.bottom)), marker: getComputedStyle(summary).listStyleType, chevrons: summary.querySelectorAll("svg").length };
    });
    expect(m.row).toBeGreaterThanOrEqual(44);
    expect(m.spare).toBeLessThanOrEqual(2);
    expect(m.side).toBeLessThanOrEqual(2);
    expect(m.tilt).toBeLessThanOrEqual(2);
    expect(m).toMatchObject({ marker: "none", chevrons: 1 });
  }
});
