import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { openRow } from "./meal.ts";

/**
 * «A tavola», step 3 of docs/algoritmi/calendario.md §14. Anna and Bruno share a house. Anna
 * puts next Monday's dinner in the house's week: it follows who is at the table, 2 people.
 * Bruno turns his switch off: the dinner goes to 1 and leaves his «Mie», and Anna sees «Bruno
 * non c'è» arrive by itself. Anna adds a guest, Luca, who doesn't eat gluten: 2 again, and
 * only Anna sees what Luca doesn't eat. Bruno turns it on again and the dinner is back in «Mie».
 */

const HOUSE_URL = /\/casa\/[0-9a-f-]{36}$/;

async function person(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  return ctx.newPage();
}

function mondayCell(page: Page, slot: "Pranzo" | "Cena"): Locator {
  return page
    .getByRole("table", { name: "Pasti della settimana" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: slot }) })
    .getByRole("cell")
    .first();
}

const POLL = { timeout: 25_000 };

test("a tavola: presenze, un ospite, le persone che seguono la tavola", async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const house = `Casa Tavola ${Date.now()}`;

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

  // Anna puts next Monday's dinner in, without touching the people: they follow the table.
  await anna.getByRole("link", { name: "Calendario di casa" }).click();
  await anna.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(anna).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  await mondayCell(anna, "Cena").getByRole("button", { name: /^Aggiungi cena/ }).click();
  let panel = anna.getByRole("complementary", { name: /^Aggiungi a cena/ });
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  await expect(panel.getByText(/Seguono chi è a tavola/)).toBeVisible();
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(mondayCell(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 2 porzioni" })).toBeVisible();

  // Bruno, in the house calendar, turns his switch off.
  await bruno.goto("/calendario");
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await bruno.getByRole("button", { name: "Settimana dopo" }).click();
  await mondayCell(bruno, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
  panel = bruno.getByRole("complementary", { name: /^Cena, lunedì/ });
  // The closed row says who is there; inside, a switch per person.
  await expect(panel.getByRole("button", { name: "A tavola, tu e Anna" })).toHaveAttribute("aria-expanded", "false");
  await openRow(panel, "A tavola");
  const presence = panel.getByRole("switch", { name: "Tu a tavola" });
  await expect(presence).toBeChecked();
  await presence.click();
  await expect(presence).not.toBeChecked();
  await expect(panel.getByRole("button", { name: "A tavola, Anna" })).toBeVisible();
  await expect(panel.getByText("1 a tavola, 1 porzione")).toBeVisible();
  await bruno.keyboard.press("Escape");
  await expect(mondayCell(bruno, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 1 porzione, non ci sei" })).toBeVisible();

  // It reaches Anna by itself.
  await expect(mondayCell(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 1 porzione, Bruno non c'è" })).toBeVisible(POLL);

  // Not in Bruno's «Mie» any more.
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: "Mie" }).click();
  await expect(bruno.getByText("Nessun pasto in questa settimana")).toBeVisible();

  // Anna adds Luca, who doesn't eat gluten: 2 people again, and only she sees why.
  await mondayCell(anna, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
  panel = anna.getByRole("complementary", { name: /^Cena, lunedì/ });
  await openRow(panel, "A tavola");
  const annaTable = panel.getByRole("group", { name: "A tavola", exact: true });
  await annaTable.getByRole("button", { name: "Aggiungi un ospite" }).click();
  await annaTable.getByLabel("Nome (se vuoi)").fill("Luca");
  await annaTable.getByRole("button", { name: "Glutine" }).click();
  await annaTable.getByRole("button", { name: "Aggiungi a tavola" }).click();
  await expect(annaTable.getByText("Non mangia: glutine")).toBeVisible();
  await expect(panel.getByText("Luca (ospite) non può mangiarla.")).toBeVisible();
  await anna.keyboard.press("Escape");
  await expect(mondayCell(anna, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara, 2 porzioni/ })).toBeVisible();

  // Bruno turns his switch on from the house calendar: 3, and the dinner is back in «Mie».
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await mondayCell(bruno, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
  panel = bruno.getByRole("complementary", { name: /^Cena, lunedì/ });
  await openRow(panel, "A tavola");
  await expect(panel.getByText("Luca (ospite)")).toBeVisible(POLL);
  await expect(panel.getByText("Non mangia: glutine")).toHaveCount(0);
  await panel.getByRole("switch", { name: "Tu a tavola" }).click();
  await expect(panel.getByRole("button", { name: "A tavola, tu, Anna e 1 ospite" })).toBeVisible();
  await bruno.keyboard.press("Escape");
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: "Mie" }).click();
  await expect(mondayCell(bruno, "Cena").getByRole("button", { name: `Spaghetti alla carbonara, pasto di ${house}, 3 porzioni` })).toBeVisible();

  await anna.context().close();
  await bruno.context().close();
});
