import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";

/**
 * «Mi va» and the deadline, step 4b of docs/algoritmi/calendario-proposte.md §5 and §12, with two
 * people in two browsers: Anna at a computer puts a dinner to be decided with two options, Bruno on a
 * phone sees it waits for him, votes and sees who else did; Anna sees his votes arrive, changes the
 * deadline, and the one ahead is decided. Next week's Monday, so no deadline passes meanwhile.
 */

const HOUSE_URL = /\/casa\/[0-9a-f-]{36}$/;
// The house calendar asks again every 15 s (CALENDAR_LIMITS.housePollSeconds).
const POLL = { timeout: 25_000 };

async function person(browser: Browser, baseURL: string | undefined, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport });
  return ctx.newPage();
}

async function openCalendar(page: Page, house: string) {
  await page.goto("/calendario");
  await page.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await expect(page.getByText(`Il calendario di ${house}`, { exact: false })).toBeVisible();
}

async function openNextWeek(page: Page, house: string) {
  await openCalendar(page, house);
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
}

const voteOn = (panel: Locator, title: string) => panel.getByRole("button", { name: new RegExp(`^Mi va: ${title}`) });
const rowOf = (panel: Locator, title: string) => panel.getByRole("list", { name: /^Opzioni \(/ }).getByRole("listitem").filter({ hasText: title });

test("in casa: due persone votano, la scadenza si cambia, vince la più votata", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const house = `Casa E2E voti ${Date.now()}`;

  const anna = await person(browser, baseURL);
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

  // Anna: a dinner to be decided, with two options; proposing one is already a «Mi va».
  await openNextWeek(anna, house);
  await anna.getByRole("button", { name: /^Aggiungi cena, lunedì/ }).click();
  await anna.getByRole("complementary", { name: /^Aggiungi a cena/ }).getByRole("button", { name: "Metti un pasto da decidere" }).click();
  const annaPanel = anna.getByRole("complementary", { name: /^Cena, lunedì/ });
  const picker = annaPanel.getByRole("region", { name: "Aggiungi un'opzione" });
  for (const text of ["Zuppa di ceci", "Pizza fuori"]) {
    await picker.getByLabel("Voce libera").fill(text);
    await picker.getByRole("button", { name: "Aggiungi come opzione", exact: true }).click();
    await expect(picker.getByText(`Aggiunta: ${text}.`)).toBeVisible();
  }
  await picker.getByRole("button", { name: "Fatto" }).click();
  await expect(voteOn(annaPanel, "Pizza fuori")).toHaveAttribute("aria-pressed", "true");
  await expect(rowOf(annaPanel, "Pizza fuori")).toContainText("Pari");
  await expect(annaPanel.getByText(/^Si decide da solo (domenica|lunedì) \d+ alle (20|10):00\.$/)).toBeVisible();

  // Bruno, on the phone: it waits for his vote. He votes one, and sees who else did.
  // It is in next week's Monday: this week already says so, and «Vedi» goes there.
  await openCalendar(bruno, house);
  const width = await watchPageWidth(bruno);
  await expect(bruno.getByText("1 pasto da decidere in un'altra settimana, 1 aspetta il tuo voto")).toBeVisible();
  await bruno.getByRole("button", { name: "Vedi il pasto da decidere" }).click();
  const brunoPanel = bruno.getByRole("dialog", { name: /^Cena, lunedì/ });
  const chip = voteOn(brunoPanel, "Pizza fuori");
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  const box = (await chip.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(rowOf(brunoPanel, "Pizza fuori")).toContainText("Mi va: Anna, Tu");
  await expect(rowOf(brunoPanel, "Pizza fuori")).toContainText("In testa");
  await expect(brunoPanel.getByRole("button", { name: "Scegli Pizza fuori", exact: true })).toBeVisible();
  // A second tap takes it back, a third gives it again.
  await chip.click();
  await expect(rowOf(brunoPanel, "Pizza fuori")).toContainText("Pari");
  await chip.click();
  await expect(rowOf(brunoPanel, "Pizza fuori")).toContainText("In testa");
  const { scrollWidth, screenWidth } = await width.widest();
  expect(scrollWidth).toBeLessThanOrEqual(screenWidth);

  // It reaches Anna by itself, under the same row; she takes the deadline away.
  await expect(rowOf(annaPanel, "Pizza fuori")).toContainText("Bruno", POLL);
  await expect(voteOn(annaPanel, "Pizza fuori")).toHaveAccessibleName("Mi va: Pizza fuori, 2 voti");
  await annaPanel.getByRole("button", { name: "Cambia la scadenza" }).click();
  await annaPanel.getByRole("button", { name: /Quando si decide/ }).click();
  await anna.getByRole("option", { name: "Decidiamo a mano" }).click();
  await expect(annaPanel.getByText("Lo decidete voi: nessuna scadenza.").first()).toBeVisible();
  await expect(brunoPanel.getByText("Lo decidete voi: nessuna scadenza.")).toBeVisible(POLL);

  // Withdrawing what somebody else voted for asks first, and stays among the discarded.
  await annaPanel.getByRole("button", { name: "Ritira: Pizza fuori" }).click();
  await expect(annaPanel.getByText("Bruno l'aveva votata. Ritirarla? Resta tra le scartate.")).toBeVisible();
  await annaPanel.getByRole("button", { name: "Lascia stare" }).click();

  // The page Casa leads to that meal too, open.
  await bruno.goto("/casa");
  await bruno.getByRole("listitem").filter({ hasText: house }).getByRole("link", { name: "Pasti da decidere nel calendario" }).click();
  await expect(voteOn(brunoPanel, "Pizza fuori")).toHaveAttribute("aria-pressed", "true");

  // The one ahead, with one tap; it is said on both sides.
  await annaPanel.getByRole("button", { name: "Scegli Pizza fuori", exact: true }).click();
  await expect(annaPanel.getByText("Deciso col voto: 2 voti su 2.")).toBeVisible();
  await expect(brunoPanel.getByText("Deciso col voto: 2 voti su 2.")).toBeVisible(POLL);
  await brunoPanel.getByText("Opzioni scartate (1)").click();
  await expect(brunoPanel.getByText("Zuppa di ceci").first()).toBeVisible();

  await anna.context().close();
  await bruno.context().close();
});
