import { expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { dayRow, placeOf } from "./meal.ts";

/**
 * Dragging a meal in the week with the real mouse and the browser's own drag and drop
 * (docs/decisions.md, «Calendario: trascinare i pasti»): to another day and place, onto a filled
 * place, in order, onto a closed place, and back with «Annulla». The server keeps each of them.
 */

/** The titles of the meals of a place, in order. */
const titles = (where: Locator) => where.getByRole("listitem").evaluateAll((all) => all.map((li) => li.querySelector("button")!.getAttribute("aria-label")!.split(",")[0]));

/** Where a day takes a meal in a place it has nothing in: there only while one is dragged. */
const zoneOf = (page: Page, slot: "lunch" | "dinner", day: number) => dayRow(page, day).locator(`[data-zone="${slot}"]`);

/** From the middle of a meal to a point of a place (from its left, a part of its width), without letting go. */
async function carry(page: Page, meal: Locator, to: Locator, width = 0.5) {
  const from = (await meal.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 6, { steps: 3 });
  // Only now: the empty places show up with the drag.
  await expect(to).toBeVisible();
  const there = (await to.boundingBox())!;
  const [x, y] = [there.x + there.width * width, there.y + there.height / 2];
  await page.mouse.move(x, y, { steps: 8 });
  // «dragover» once more, where it is let go.
  await page.mouse.move(x + 1, y);
}

test("trascina un pasto a un altro giorno, su un posto pieno, in ordine, su un pasto chiuso, e annulla", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/calendario");
  // Next week: none of its days is gone by, whatever day the test runs on.
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  const monday = new URL(page.url()).searchParams.get("settimana")!;
  const statuses = await page.evaluate(async (date) => {
    const { items } = (await (await fetch("/api/v1/calendars")).json()) as { items: { id: string }[] };
    const after = (days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const put = async (day: string, slot: string, text: string) =>
      (await fetch(`/api/v1/calendars/${items[0]!.id}/meals`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ date: day, slot, kind: "free", text }) })).status;
    return [await put(date, "lunch", "pizza"), await put(after(1), "dinner", "zuppa"), await put(after(3), "lunch", "toast")];
  }, monday);
  expect(statuses).toEqual([201, 201, 201]);
  await page.reload();
  const pizza = page.getByRole("button", { name: /^pizza/ });
  await expect(pizza).toBeVisible();

  // Monday's lunch to Wednesday's dinner.
  await carry(page, pizza, zoneOf(page, "dinner", 2));
  await expect(zoneOf(page, "dinner", 2)).toHaveAttribute("data-drop", "true");
  await page.mouse.up();
  await expect(page.getByText(/^Spostato a cena di mercoledì/)).toBeVisible();
  expect(await titles(placeOf(page, "Cena", 2))).toEqual(["pizza"]);
  // Letting go is not a click: no panel.
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // «Annulla» is for real.
  await page.getByRole("button", { name: "Annulla" }).click();
  await expect(page.getByText(/^Annullato: il pasto è di nuovo a pranzo di lunedì/)).toBeVisible();
  await page.reload();
  await expect(pizza).toBeVisible();
  expect(await titles(placeOf(page, "Pranzo", 0))).toEqual(["pizza"]);

  // On Tuesday's dinner, which has one: added after it.
  await carry(page, pizza, placeOf(page, "Cena", 1), 0.95);
  await page.mouse.up();
  await expect(page.getByText(/^Spostato a cena di martedì/)).toBeVisible();
  expect(await titles(placeOf(page, "Cena", 1))).toEqual(["zuppa", "pizza"]);

  // Before it, in the same place.
  await carry(page, pizza, placeOf(page, "Cena", 1), 0.03);
  await page.mouse.up();
  await expect(page.getByText("Spostato prima.")).toBeVisible();
  await page.reload();
  await expect(pizza).toBeVisible();
  expect(await titles(placeOf(page, "Cena", 1))).toEqual(["pizza", "zuppa"]);

  // Onto a closed place: it takes it, after its own, and it shows as a small picture.
  const lunch = placeOf(page, "Pranzo", 3);
  await lunch.getByRole("button", { name: "Pranzo", exact: true }).click();
  await expect(lunch.getByRole("button", { name: "Pranzo", exact: true })).toHaveAttribute("aria-expanded", "false");
  await carry(page, pizza, lunch);
  await expect(lunch).toHaveAttribute("data-drop", "true");
  await page.mouse.up();
  await expect(page.getByText(/^Spostato a pranzo di giovedì/)).toBeVisible();
  await page.reload();
  // Still closed after reloading: the device remembers it.
  await expect(lunch.getByRole("button", { name: "Pranzo", exact: true })).toHaveAttribute("aria-expanded", "false");
  expect(await titles(placeOf(page, "Pranzo", 3))).toEqual(["toast", "pizza"]);

  // A click still opens it.
  await pizza.click();
  await expect(page.getByRole("dialog", { name: /^Pranzo, giovedì/ })).toBeVisible();
});
