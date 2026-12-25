import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";
import { addTo, dayRow, openRow, placeOf } from "./meal.ts";

/**
 * The personal calendar, step 1 of docs/algoritmi/calendario.md §14: «una settimana a mano».
 * A new account fills its week by hand: a free entry and a recipe in Monday's lunch, moves the
 * recipe to dinner, deletes the free entry and takes it back with «Annulla», then reloads and
 * finds the week as it left it. On a phone the same days never get wider than the screen.
 */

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
  let panel = await addTo(page, "Pranzo");
  await panel.getByLabel("Cosa mangiate").fill("pizza fuori");
  await panel.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(placeOf(page, "Pranzo").getByRole("button", { name: "pizza fuori, non nella spesa" })).toBeVisible();
  await expect(page.getByText("Nessun pasto in questa settimana")).toHaveCount(0);

  // A recipe from the catalog in the same place, for three.
  panel = await addTo(page, "Pranzo");
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  const people = panel.getByRole("textbox", { name: "Persone" });
  const start = Number(await people.inputValue());
  for (let n = start; n < 3; n++) await panel.getByRole("button", { name: "Persone: più" }).click();
  for (let n = start; n > 3; n--) await panel.getByRole("button", { name: "Persone: meno" }).click();
  await expect(people).toHaveValue("3");
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(panel).toHaveCount(0);
  const carbonara = placeOf(page, "Pranzo").getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" });
  await expect(carbonara).toBeVisible();

  // Move it to Monday's dinner from the panel (the keyboard way, §13.3).
  await carbonara.click();
  panel = page.getByRole("dialog", { name: /^Pranzo, lunedì/ });
  await expect(panel.getByRole("link", { name: "Apri la ricetta" })).toBeVisible();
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
  await expect(placeOf(page, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" })).toBeVisible();
  await expect(placeOf(page, "Pranzo").getByRole("button", { name: /carbonara/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Delete the free entry, then take it back.
  await placeOf(page, "Pranzo").getByRole("button", { name: /^pizza fuori/ }).click();
  panel = page.getByRole("dialog", { name: /^Pranzo, lunedì/ });
  // «Elimina il pasto» is in sight, with the other actions.
  await panel.getByRole("button", { name: "Elimina il pasto" }).click();
  await expect(page.getByText("Hai eliminato «pizza fuori».")).toBeVisible();
  await expect(placeOf(page, "Pranzo").getByRole("button", { name: /^pizza fuori/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Annulla" }).click();
  await expect(placeOf(page, "Pranzo").getByRole("button", { name: /^pizza fuori/ })).toBeVisible();

  // The server kept all of it.
  await page.reload();
  await expect(placeOf(page, "Pranzo").getByRole("button", { name: "pizza fuori, non nella spesa" })).toBeVisible();
  await expect(placeOf(page, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" })).toBeVisible();

  // On a phone the days are the same, no wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  const monday = dayRow(page);
  await expect(monday).toHaveAccessibleName(/^Lunedì/);
  await expect(monday.getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" })).toBeVisible();
  // Watched once the week is laid out for the phone, a frame after the resize.
  const width = await watchPageWidth(page);
  await monday.getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" }).click();
  panel = page.getByRole("dialog", { name: /^Cena, lunedì/ });
  await expect(panel).toBeVisible();
  // Tab into «Nota» shows all of it with its focus ring, however short the sheet is.
  await openRow(panel, "Modifica");
  for (const height of [476, 488, 500, 512]) {
    await page.setViewportSize({ width: 390, height });
    await panel.evaluate((sheet) => sheet.scrollTo(0, 0));
    await panel.getByRole("button", { name: /^Testo e nota|^Nota/ }).focus();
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

/**
 * The panel of a meal with its photo: «Chiudi» has its own place in the header that stays on top, and
 * never lies over a control, however far the panel is scrolled.
 */
for (const [width, height] of [
  [320, 568],
  [390, 500],
  [1440, 420],
] as const) {
  test(`«Chiudi» del pannello non copre mai un comando (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signIn(page, "/calendario");
    await page.getByRole("button", { name: "Settimana dopo" }).click();
    await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
    const monday = new URL(page.url()).searchParams.get("settimana")!;
    const status = await page.evaluate(async (date) => {
      const { items } = (await (await fetch("/api/v1/calendars")).json()) as { items: { id: string }[] };
      const recipes = (await (await fetch("/api/v1/recipes?q=carbonara")).json()) as { items: { id: string; title: string }[] };
      return (await fetch(`/api/v1/calendars/${items[0]!.id}/meals`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ date, slot: "dinner", kind: "recipe", recipeId: recipes.items.find((r) => r.title === "Spaghetti alla carbonara")!.id, servings: 2 }) })).status;
    }, monday);
    expect(status).toBe(201);
    await page.reload();
    await placeOf(page, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
    const panel = page.getByRole("dialog", { name: /^Cena, lunedì/ });
    const close = panel.getByRole("button", { name: "Chiudi", exact: true });
    const plus = panel.getByRole("button", { name: "Porzioni: più" });
    await expect(plus).toBeVisible();

    /** What of the panel, below its header, is under «Chiudi», and whether «Chiudi» is what one touches there. */
    const covered = () =>
      close.evaluate((x) => {
        const panel = x.closest('[role="dialog"]')!;
        const box = x.getBoundingClientRect();
        const under = x.closest("header")?.getBoundingClientRect().bottom ?? panel.getBoundingClientRect().top;
        const controls = [...panel.querySelectorAll("a[href], button, input, textarea, select")]
          .filter((el) => el !== x && el.checkVisibility())
          .filter((el) => {
            const b = el.getBoundingClientRect();
            return b.left < box.right && box.left < b.right && Math.max(b.top, under) < box.bottom && box.top < b.bottom;
          })
          .map((el) => el.getAttribute("aria-label") ?? el.textContent);
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return { controls, onTop: x.contains(hit) };
      });
    const max = await panel.evaluate((p) => p.scrollHeight - p.clientHeight);
    expect(max).toBeGreaterThan(0);
    for (let top = 0; top < max + 24; top += 24) {
      await panel.evaluate((p, y) => p.scrollTo(0, y), top);
      expect(await covered(), `scroll ${top}`).toEqual({ controls: [], onTop: true });
    }

    // The «+» of the portions, just under the header, takes the click.
    await panel.evaluate((p) => p.scrollTo(0, 0));
    await panel.evaluate((p) => {
      const plus = p.querySelector('[aria-label="Porzioni: più"]')!;
      const under = p.querySelector("header")?.getBoundingClientRect().bottom ?? p.getBoundingClientRect().top;
      p.scrollTop += plus.getBoundingClientRect().top - under - 4;
    });
    const at = (await plus.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await expect(panel.getByRole("textbox", { name: "Porzioni" })).toHaveValue("3");
  });
}
