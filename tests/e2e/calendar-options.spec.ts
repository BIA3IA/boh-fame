import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { watchPageWidth } from "./layout.ts";
import { openRow } from "./meal.ts";

/**
 * The meal to be decided, step 4a of docs/algoritmi/calendario-proposte.md §14 (the votes and the
 * deadline are in calendar-votes.spec.ts).
 * In a house: Anna puts a dinner, Bruno proposes an alternative, Anna sees it arrive and adds an
 * option, Bruno chooses against the vote, takes it back and chooses the one ahead; Anna finds the discarded ones and
 * proposes one again. On a phone, in one's own calendar: a meal to be decided, options one after
 * the other, «Ritira» with «Annulla», the choice.
 */

const HOUSE_URL = /\/casa\/[0-9a-f-]{36}$/;
// The house calendar asks again every 15 s (CALENDAR_LIMITS.housePollSeconds).
const POLL = { timeout: 25_000 };

async function person(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  return ctx.newPage();
}

/** The dinner of the first day of the week, in the grid. */
const mondayDinner = (page: Page): Locator =>
  page
    .getByRole("table", { name: "Pasti della settimana" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: "Cena" }) })
    .getByRole("cell")
    .first();
const dinnerPanel = (page: Page) => page.getByRole("dialog", { name: /^Cena, lunedì/ });

async function openNextWeek(page: Page, house: string) {
  await page.goto("/calendario");
  await page.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await expect(page.getByText(`Il calendario di ${house}`, { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
}

test("in casa: un'alternativa, le opzioni di due persone, la scelta e il suo «Annulla»", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const house = `Casa E2E opzioni ${Date.now()}`;

  const anna = await person(browser, baseURL);
  await signIn(anna, "/casa");
  await anna.getByLabel("Nome della casa").fill(house);
  await anna.getByLabel("Il tuo nome in casa").fill("Anna");
  await anna.getByRole("button", { name: "Crea la casa" }).click();
  await expect(anna).toHaveURL(HOUSE_URL);
  await anna.getByRole("button", { name: "Crea il link" }).click();
  const link = (await anna.getByText(/\/casa\/invito#[A-Za-z0-9_-]{22,}$/).textContent())!.trim();
  const bruno = await person(browser, baseURL);
  await bruno.goto(link);
  await expect(bruno.getByRole("heading", { name: "Per entrare serve un account" })).toBeVisible();
  await signIn(bruno, "/casa/invito");
  await bruno.getByLabel("Il tuo nome in casa").fill("Bruno");
  await bruno.getByRole("button", { name: "Entra nella casa" }).click();
  await expect(bruno).toHaveURL(HOUSE_URL);

  // Anna puts Monday's dinner.
  await openNextWeek(anna, house);
  await mondayDinner(anna).getByRole("button", { name: /^Aggiungi cena/ }).click();
  let panel = anna.getByRole("dialog", { name: /^Aggiungi a cena/ });
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(panel).toHaveCount(0);

  // Bruno proposes something else: the dinner goes back to be decided, with both.
  await openNextWeek(bruno, house);
  await mondayDinner(bruno).getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
  panel = dinnerPanel(bruno);
  await openRow(panel, "Modifica");
  await panel.getByRole("button", { name: "Proponi un'alternativa" }).click();
  const sheet = panel.getByRole("region", { name: "Proponi un'alternativa" });
  await sheet.getByLabel("Voce libera").fill("Pizza fuori");
  await sheet.getByRole("button", { name: "Proponi", exact: true }).click();
  await expect(panel.getByText("Hai proposto Pizza fuori: ora il pasto è da decidere.")).toBeVisible();
  const brunoOptions = panel.getByRole("list", { name: /^Opzioni \(/ });
  await expect(brunoOptions.getByRole("listitem")).toHaveCount(2);
  await expect(brunoOptions.getByRole("listitem").first()).toContainText("C'era già");

  // It reaches Anna by itself; she adds one, and what is there already is not added twice.
  const undecided = mondayDinner(anna).getByRole("button", { name: /^Da decidere, 2 opzioni: Spaghetti alla carbonara · Pizza fuori/ });
  await expect(undecided).toBeVisible(POLL);
  await undecided.click();
  const annaPanel = dinnerPanel(anna);
  await annaPanel.getByRole("button", { name: "Aggiungi un'opzione" }).click();
  const picker = annaPanel.getByRole("region", { name: "Aggiungi un'opzione" });
  await picker.getByLabel("Voce libera").fill("pizza fuori!");
  await picker.getByRole("button", { name: "Aggiungi come opzione", exact: true }).click();
  await expect(picker.getByText("C'era già: pizza fuori!. L'hai votata.")).toBeVisible();
  await picker.getByLabel("Voce libera").fill("Sushi");
  await picker.getByRole("button", { name: "Aggiungi come opzione", exact: true }).click();
  await expect(picker.getByText("Aggiunta: Sushi.")).toBeVisible();
  // Focus stays in the sheet, not on a field: on a phone it would open the keyboard.
  await expect(picker.getByRole("heading", { name: "Aggiungi un'opzione" })).toBeFocused();
  await picker.getByRole("button", { name: "Fatto" }).click();
  await expect(annaPanel.getByRole("list", { name: "Opzioni (3)" })).toBeVisible();

  // Bruno chooses against the vote (it asks), takes it back, chooses the one ahead.
  await expect(brunoOptions.getByRole("listitem")).toHaveCount(3, POLL);
  await panel.getByRole("button", { name: "Scegli questa: Sushi" }).click();
  await expect(panel.getByText("Pizza fuori ha 2 voti, Sushi 1. Scegliere Sushi lo stesso?")).toBeVisible();
  await panel.getByRole("button", { name: "Scegli lo stesso" }).click();
  await expect(panel.getByText("Scelto da Bruno.")).toBeVisible();
  await panel.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(panel.getByText("Scelta annullata: si torna a votare.")).toBeVisible();
  await expect(brunoOptions.getByRole("listitem")).toHaveCount(3);
  await panel.getByRole("button", { name: "Scegli Pizza fuori", exact: true }).click();
  await expect(panel.getByText("Deciso col voto: 2 voti su 2.")).toBeVisible();

  // The same panel on Anna's side turns into a decided meal, with the others among the discarded.
  await expect(annaPanel.getByText("Deciso col voto: 2 voti su 2.")).toBeVisible(POLL);
  await annaPanel.getByText("Opzioni scartate (2)").click();
  await annaPanel.getByRole("button", { name: "Riproponi: Sushi" }).click();
  await expect(annaPanel.getByRole("list", { name: "Opzioni (2)" })).toContainText("Sushi");
  await openRow(annaPanel, "Commenti");
  await expect(annaPanel.getByRole("list", { name: "Commenti" })).toContainText("Bruno ha scelto: Pizza fuori.");

  await anna.context().close();
  await bruno.context().close();
});

test.describe("telefono", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("nel proprio calendario: più opzioni di fila, ritirarne una e scegliere", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "/calendario");
    await page.getByRole("button", { name: "Settimana dopo" }).click();
    await expect(page).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
    const width = await watchPageWidth(page);
    await page.getByRole("button", { name: /^Aggiungi a lunedì/ }).click();
    const form = page.getByRole("dialog", { name: /^Aggiungi a lunedì/ });
    await expect(form.getByRole("radio", { name: "Pranzo" })).toBeChecked();
    await form.getByRole("radio", { name: "Cena" }).check();
    await form.getByRole("button", { name: "Metti un pasto da decidere" }).click();
    const panel = page.getByRole("dialog", { name: /^Cena, lunedì/ });
    const picker = panel.getByRole("region", { name: "Aggiungi un'opzione" });
    for (const text of ["Zuppa di ceci", "Un'insalata con dentro tutto quello che resta nel frigo di domenica"]) {
      await picker.getByLabel("Voce libera").fill(text);
      await picker.getByRole("button", { name: "Aggiungi come opzione", exact: true }).click();
      await expect(picker.getByText(`Aggiunta: ${text}.`)).toBeVisible();
    }
    await picker.getByLabel("Cerca tra le ricette").fill("carbonara");
    // The engine's three are on top: the same recipe can be in both lists.
    await expect(picker.getByRole("list", { name: "Proposte per questo posto" })).toBeVisible();
    const found = picker.getByRole("list", { name: "Ricette da proporre" });
    await found.getByRole("button", { name: "Aggiungi come opzione: Spaghetti alla carbonara" }).click();
    await expect(found.getByText("Aggiunta", { exact: true })).toBeVisible();
    await picker.getByRole("button", { name: "Fatto" }).click();
    await expect(panel.getByRole("list", { name: "Opzioni (3)" })).toBeVisible();

    await panel.getByRole("button", { name: "Ritira: Zuppa di ceci" }).click();
    await expect(panel.getByRole("list", { name: "Opzioni (2)" })).toBeVisible();
    await panel.getByRole("button", { name: "Annulla", exact: true }).click();
    await expect(panel.getByRole("list", { name: "Opzioni (3)" })).toBeVisible();

    await panel.getByRole("button", { name: "Scegli questa: Spaghetti alla carbonara" }).click();
    await expect(panel.getByText("Scelto tra le tue opzioni.")).toBeVisible();
    await openRow(panel, "Modifica");
    await expect(panel.getByRole("button", { name: "Aggiungi un'alternativa" })).toBeVisible();
    const { scrollWidth, screenWidth } = await width.widest();
    expect(scrollWidth).toBeLessThanOrEqual(screenWidth);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^Spaghetti alla carbonara/ })).toBeVisible();
  });
});
