import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

/**
 * The wheel of a meal, step 4c of docs/algoritmi/calendario-proposte.md §6 and §12.6, with two people
 * in two browsers: Anna at a computer and Bruno on a phone, both on the same tied dinner. They spin
 * together and there is one draw, which whoever made it takes back; then Anna spins alone, and
 * Bruno's page turns by itself to the same dish. Next week's Monday, so no deadline passes meanwhile.
 */

const HOUSE_URL = /\/casa\/[0-9a-f-]{36}$/;
// The house calendar asks again every 15 s (CALENDAR_LIMITS.housePollSeconds), then the wheel turns for 5.
const POLL = { timeout: 25_000 };
const TURN = { timeout: 15_000 };

async function person(browser: Browser, baseURL: string | undefined, viewport: { width: number; height: number }): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport });
  return ctx.newPage();
}

async function openNextWeek(page: Page, house: string) {
  await page.goto("/calendario");
  const choice = page.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
}

/** What the wheel in there is announced to have decided. */
const resultIn = (where: Locator) => where.getByRole("status").filter({ hasText: /^Ha deciso la ruota: / });
const dishOf = async (where: Locator, wait: { timeout: number }) => {
  await expect(resultIn(where)).toHaveCount(1, wait);
  return (await resultIn(where).textContent())!.replace("Ha deciso la ruota: ", "").trim();
};

test("in casa: in due insieme la ruota gira una volta sola, si annulla, e gira uguale per chi guarda", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const house = `Casa E2E ruota ${Date.now()}`;

  const anna = await person(browser, baseURL, { width: 1440, height: 900 });
  await signIn(anna, "/casa");
  await anna.getByLabel("Nome della casa").fill(house);
  await anna.getByLabel("Il tuo nome in casa").fill("Anna");
  await anna.getByRole("button", { name: "Crea la casa" }).click();
  await expect(anna).toHaveURL(HOUSE_URL);
  await anna.getByRole("button", { name: "Crea il link" }).click();
  const link = (await anna.getByText(/\/casa\/invito#[A-Za-z0-9_-]{22,}$/).textContent())!.trim();
  const bruno = await person(browser, baseURL, { width: 390, height: 844 });
  await bruno.goto(link);
  await expect(bruno.getByRole("heading", { name: "Per entrare serve un account" })).toBeVisible();
  await signIn(bruno, "/casa/invito");
  await bruno.getByLabel("Il tuo nome in casa").fill("Bruno");
  await bruno.getByRole("button", { name: "Entra nella casa" }).click();
  await expect(bruno).toHaveURL(HOUSE_URL);

  // Two options of Anna's, one vote each: tied.
  await openNextWeek(anna, house);
  await anna.getByRole("button", { name: /^Aggiungi cena, lunedì/ }).click();
  await anna.getByRole("dialog", { name: /^Aggiungi a cena/ }).getByRole("button", { name: "Metti un pasto da decidere" }).click();
  const annaPanel = anna.getByRole("dialog", { name: /^Cena, lunedì/ });
  const picker = annaPanel.getByRole("region", { name: "Aggiungi un'opzione" });
  await expect(annaPanel.getByRole("button", { name: "Gira la ruota" })).toHaveCount(0);
  for (const text of ["Zuppa di ceci", "Pizza fuori"]) {
    await picker.getByLabel("Voce libera").fill(text);
    await picker.getByRole("button", { name: "Aggiungi come opzione", exact: true }).click();
    await expect(picker.getByText(`Aggiunta: ${text}.`)).toBeVisible();
  }
  await picker.getByRole("button", { name: "Fatto" }).click();

  // Bruno has the same meal open on his phone.
  await openNextWeek(bruno, house);
  await bruno.getByRole("button", { name: /Da decidere/ }).first().click();
  const brunoPanel = bruno.getByRole("dialog", { name: /^Cena, lunedì/ });
  await expect(brunoPanel.getByRole("list", { name: "Opzioni (2)" })).toBeVisible();
  const width = await watchPageWidth(bruno);

  // Both open the wheel, Anna in the drawer and Bruno in a sheet as tall as the phone.
  await annaPanel.getByRole("button", { name: "Gira la ruota" }).click();
  await expect(anna.getByRole("dialog")).toHaveCount(1);
  await brunoPanel.getByRole("button", { name: "Gira la ruota" }).click();
  const sheet = bruno.getByRole("dialog", { name: /^La ruota per lunedì/ });
  const brunoSpin = sheet.getByRole("button", { name: "Gira", exact: true });
  const box = (await brunoSpin.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.y + box.height).toBeLessThanOrEqual(844);

  // They spin together: one draw, the same dish for both, said only when the wheel stops.
  await Promise.all([annaPanel.getByRole("button", { name: "Gira", exact: true }).click(), brunoSpin.click()]);
  await expect(annaPanel.getByRole("button", { name: "La ruota gira…" })).toBeVisible();
  await expect(annaPanel.getByRole("heading", { name: "Da decidere" })).toBeVisible();
  const turning = (await sheet.getByRole("button", { name: "La ruota gira…" }).boundingBox())!;
  expect(Math.abs(turning.y - box.y), "the button doesn't move while the wheel turns").toBeLessThanOrEqual(1);
  const [annaDish, brunoDish] = await Promise.all([dishOf(annaPanel, TURN), dishOf(sheet, TURN)]);
  expect(brunoDish).toBe(annaDish);
  await expect(annaPanel.getByRole("heading", { name: annaDish })).toBeVisible();

  // Only who made that draw can take it back from here, and both are back to the options.
  const undos = [annaPanel, sheet].map((where) => where.getByRole("button", { name: "Annulla", exact: true }));
  const shown = await Promise.all(undos.map((b) => b.count()));
  expect(shown.toSorted()).toEqual([0, 1]);
  await undos[shown.indexOf(1)]!.click();
  for (const panel of [annaPanel, brunoPanel]) await expect(panel.getByRole("list", { name: "Opzioni (2)" })).toBeVisible(POLL);
  await expect(bruno.getByRole("dialog")).toHaveCount(1);

  // Anna alone: Bruno's page turns by itself, in the panel he has open, to the same dish.
  await annaPanel.getByRole("button", { name: "Gira la ruota" }).click();
  await annaPanel.getByRole("button", { name: "Gira", exact: true }).click();
  const dish = await dishOf(annaPanel, TURN);
  expect(await dishOf(brunoPanel, { timeout: POLL.timeout + TURN.timeout })).toBe(dish);
  await expect(bruno.getByRole("dialog")).toHaveCount(1);
  await expect(brunoPanel.getByText(/^Girata da Anna, tra /)).toBeVisible();
  // Reading the week again doesn't turn it again.
  await bruno.waitForResponse((r) => /\/calendars\/[^/]+\/days/.test(r.url()) && r.ok(), POLL);
  await expect(brunoPanel.getByText("La ruota gira…")).toHaveCount(0);
  await expect(resultIn(brunoPanel)).toHaveCount(1);

  // Closed, the meal is the dish; both spins stay among the discarded options, the undone one too.
  await brunoPanel.getByRole("region", { name: /^La ruota per / }).getByRole("button", { name: "Chiudi" }).click();
  await expect(brunoPanel.getByRole("heading", { name: dish })).toBeVisible();
  await brunoPanel.getByText("Opzioni scartate (1)").click();
  await expect(brunoPanel.getByText("I giri della ruota")).toBeVisible();
  await expect(brunoPanel.getByRole("listitem").filter({ hasText: /^Girata da .* \(annullato\)$/ })).toHaveCount(1);
  await expect(brunoPanel.getByRole("listitem").filter({ hasText: new RegExp(`^Girata da Anna, .*: ${dish}$`) })).toHaveCount(1);
  const { scrollWidth, screenWidth } = await width.widest();
  expect(scrollWidth).toBeLessThanOrEqual(screenWidth);

  await anna.context().close();
  await bruno.context().close();
});
