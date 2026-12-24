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
    const known = page.getByRole("region", { name: "Tutti i negozi" });
    if (width < 768) {
      const stores = await crookedBoxes(known.locator(".."));
      expect(stores.crooked).toEqual([]);
      expect(stores.boxes).toBeGreaterThanOrEqual(2);
    } else {
      // Cards beside each other: the last one of a full row, or the only one, ends where the page does.
      const list = (await known.getByRole("list", { name: "Negozi", exact: true }).boundingBox())!;
      const first = (await known.getByRole("listitem").first().boundingBox())!;
      const form = (await page.getByLabel("Nome del negozio").locator("xpath=ancestor::section[1]").boundingBox())!;
      expect(Math.abs(first.x - list.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(form.x - list.x)).toBeLessThanOrEqual(1);
    }
  }

  // The whole row leads inside, not only the name.
  await page.goto("/casa");
  const row = page.getByRole("list", { name: "Le tue case" }).getByRole("listitem");
  const box = (await row.boundingBox())!;
  await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2);
  await expect(page.getByRole("heading", { level: 1, name: "Casa dritta" })).toBeVisible();
});

/** The owner, 23/12/2026: Settings was narrow and long, unlike the other pages. */
test("settings are as wide as the other pages, in two columns, and one on a phone", async ({ page }) => {
  await signIn(page, "/impostazioni");
  const panel = (name: string) => page.getByRole("region", { name, exact: true });
  const box = async (name: string) => (await panel(name).boundingBox())!;
  await expect(page.getByRole("button", { name: "Aggiungi la chiave" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Glutine" })).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  const [account, food, data, remove] = [await box("Il tuo account"), await box("Allergie e cibi che non mangi"), await box("I tuoi dati"), await box("Cancella tutto")];
  const title = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
  expect(Math.abs(account.x - title.x)).toBeLessThanOrEqual(1);
  expect(food.x + food.width - account.x).toBeGreaterThan(1100);
  expect(Math.abs(food.y - account.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(remove.y - data.y)).toBeLessThanOrEqual(1);
  expect(remove.y).toBeGreaterThanOrEqual(food.y + food.height);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const column = await Promise.all(["Il tuo account", "Tema", "Chiave AI", "Allergie e cibi che non mangi", "I tuoi dati", "Cancella tutto"].map(box));
    for (const [i, b] of column.entries()) {
      expect(Math.abs(b.x - column[0]!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(b.width - column[0]!.width)).toBeLessThanOrEqual(1);
      if (i > 0) expect(b.y).toBeGreaterThanOrEqual(column[i - 1]!.y + column[i - 1]!.height);
    }
    const buttons = await Promise.all(["Esci", "Aggiungi la chiave", "Salva"].map(async (name) => (await page.getByRole("main").getByRole("button", { name, exact: true }).boundingBox())!));
    for (const b of buttons) expect(Math.abs(b.width - buttons[0]!.width)).toBeLessThanOrEqual(1);
  }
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
