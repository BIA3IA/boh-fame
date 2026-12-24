import { expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

/**
 * «Riempi i giorni vuoti», step 8 of docs/algoritmi/calendario.md §14 (§4.3, §13.5): the
 * empty places of next week, one proposal changed, one left out, and one place filled from elsewhere before saving:
 * that one is skipped and named, never overwritten.
 */

const mondayCell = (page: Page, slot: "Pranzo" | "Cena"): Locator =>
  page
    .getByRole("table", { name: "Pasti della settimana" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: slot }) })
    .getByRole("cell")
    .first();

/** Quick mains of one's own: starters and sides are not a meal, and the test catalogue has few others. */
const addMains = (page: Page, count: number) =>
  page.evaluate(async (n) => {
    const headers = { "content-type": "application/json", accept: "application/json" };
    const made: number[] = [];
    for (let i = 1; i <= n; i++) {
      const body = {
        title: `Primo di prova ${i}`,
        yield: { raw: "2 persone", kind: "servings", value: "2" },
        times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
        categories: ["primi"],
        difficulty: "easy",
        description: null,
        occasions: [],
        attributes: [],
        ingredients: [{ rawText: "200 g di spaghetti", section: null, name: "spaghetti", ingredientId: null, quantityKind: "exact", quantityMin: "200", quantityMax: "200", unit: "g", unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear" }],
        steps: [{ text: "Cuocete e servite.", section: null, timerSeconds: null }],
      };
      made.push((await fetch("/api/v1/recipes", { method: "POST", headers: { ...headers, "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(body) })).status);
    }
    return made;
  }, count);

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

test("riempi la settimana: cambia una proposta, togline una, salta il posto preso nel frattempo", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/calendario");
  expect(await addMains(page, 8)).toEqual(Array(8).fill(201));
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  const monday = new URL(page.url()).searchParams.get("settimana")!;
  const tuesday = iso(new Date(Date.parse(monday) + DAY));

  const button = page.getByRole("button", { name: "Riempi i giorni vuoti" });
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Boh, riempi i giorni vuoti" });
  await expect(dialog.getByText(/^Nel tuo calendario:/)).toBeVisible();
  await dialog.getByRole("button", { name: "Proponi" }).click();
  // The whole week, lunch and dinner. The catalogue of the tests is small: some places may stay empty.
  await expect(dialog.getByText(/^\d+ proposte\. Niente è ancora nel calendario\.$/)).toBeFocused();
  await expect(dialog.getByRole("listitem")).toHaveCount(14);

  // Another recipe for Monday's dinner.
  const row = dialog.getByRole("region", { name: /^Lunedì/ }).getByRole("listitem").filter({ hasText: "Cena" });
  // The recipe itself, not the row: a note under it would change the row too.
  const title = row.locator("span").nth(1);
  const before = await title.innerText();
  await row.getByRole("button", { name: "Rigenera lunedì cena" }).click();
  await expect(row.getByRole("button", { name: "Rigenera lunedì cena" })).toHaveText("Rigenera");
  await expect(title).not.toHaveText(before);

  // Tuesday's lunch stays empty.
  await dialog.getByRole("button", { name: "Togli martedì pranzo" }).click();
  await expect(dialog.getByRole("button", { name: "Rimetti martedì pranzo" })).toBeFocused();

  // Meanwhile Monday's lunch is taken, from another tab.
  const status = await page.evaluate(async (date) => {
    const { items } = (await (await fetch("/api/v1/calendars")).json()) as { items: { id: string; owner: { kind: string } }[] };
    const id = items.find((c) => c.owner.kind === "me")!.id;
    const headers = { "content-type": "application/json", accept: "application/json", "idempotency-key": crypto.randomUUID() };
    return (await fetch(`/api/v1/calendars/${id}/meals`, { method: "POST", headers, body: JSON.stringify({ date, slot: "lunch", kind: "free", text: "avanzi" }) })).status;
  }, monday);
  expect(status).toBe(201);

  const put = dialog.getByRole("button", { name: /^Metti nel calendario \(\d+ pasti\)$/ });
  const chosen = Number(/\((\d+)/.exec((await put.textContent())!)![1]);
  await put.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`Fatto: ${chosen - 1} pasti nel calendario, 1 saltato. Lunedì pranzo era già occupato.`)).toBeVisible();
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: /^avanzi/ })).toBeVisible();

  // On the server too, after a reload: one meal in each place, none where it was left out.
  await page.reload();
  await expect(mondayCell(page, "Pranzo").getByRole("button", { name: /^avanzi/ })).toBeVisible();
  const saved = await page.evaluate(
    async ([from, to]) => {
      const { items } = (await (await fetch("/api/v1/calendars")).json()) as { items: { id: string; owner: { kind: string } }[] };
      const id = items.find((c) => c.owner.kind === "me")!.id;
      const { days } = (await (await fetch(`/api/v1/calendars/${id}/days?from=${from}&to=${to}`)).json()) as { days: { date: string; meals: { slot: string }[] }[] };
      return days.flatMap((d) => d.meals.map((m) => `${d.date} ${m.slot}`));
    },
    [monday, iso(new Date(Date.parse(monday) + 6 * DAY))] as const,
  );
  expect(saved).toHaveLength(chosen);
  expect(new Set(saved).size).toBe(chosen);
  expect(saved).toContain(`${monday} dinner`);
  expect(saved).not.toContain(`${tuesday} lunch`);
});

test("«Riempi i giorni vuoti» sul telefono: i due pulsanti in vista, il dialogo sta nello schermo", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/calendario");
  const button = page.getByRole("button", { name: "Riempi i giorni vuoti" });
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Crea la lista della spesa" })).toBeInViewport({ ratio: 1 });
  const width = await watchPageWidth(page);
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Boh, riempi i giorni vuoti" });
  const propose = dialog.getByRole("button", { name: "Proponi" });
  await expect(propose).toBeInViewport({ ratio: 1 });
  await propose.click();
  await expect(dialog.getByText(/Niente è ancora nel calendario\.$/)).toBeFocused();
  // The main action stays at hand however long the proposals are; the two of a row are as wide as each other.
  await expect(dialog.getByRole("button", { name: /^Metti nel calendario/ })).toBeInViewport({ ratio: 1 });
  const widths = await dialog.getByRole("listitem").first().getByRole("button").evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().width)));
  expect(new Set(widths).size).toBe(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  const { scrollWidth, screenWidth } = await width.widest();
  expect(scrollWidth).toBeLessThanOrEqual(screenWidth);
});
