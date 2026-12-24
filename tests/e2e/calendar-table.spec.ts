import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { addTo, openRow, placeOf } from "./meal.ts";

/**
 * «A tavola», step 3 of docs/algoritmi/calendario.md §14. Anna and Bruno share a house. Anna
 * puts next Monday's dinner in the house's week: it follows who is at the table, 2 people.
 * Bruno turns his switch off: the dinner goes to 1 and leaves his «Il mio», and Anna sees «Bruno
 * non c'è» arrive by itself. Anna adds a guest, Luca, who doesn't eat gluten: 2 again, and
 * only Anna sees what Luca doesn't eat. Bruno turns it on again and the dinner is back in «Il mio».
 */

const HOUSE_URL = /\/casa\/[0-9a-f-]{36}$/;

async function person(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  return ctx.newPage();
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
  let panel = await addTo(anna, "Cena");
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  await expect(panel.getByText(/Seguono chi è a tavola/)).toBeVisible();
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(placeOf(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 2 porzioni" })).toBeVisible();

  // Bruno, in the house calendar, turns his switch off.
  await bruno.goto("/calendario");
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await bruno.getByRole("button", { name: "Settimana dopo" }).click();
  await placeOf(bruno, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
  panel = bruno.getByRole("dialog", { name: /^Cena, lunedì/ });
  // Closed, it says who is there; open, a switch per person.
  const people = panel.getByRole("list", { name: "Chi è a tavola" }).getByRole("listitem");
  await expect(people).toHaveCount(2);
  await expect(panel.getByRole("button", { name: "Modifica chi è a tavola" })).toHaveAttribute("aria-expanded", "false");
  await openRow(panel, "A tavola");
  const presence = panel.getByRole("switch", { name: "Tu a tavola" });
  await expect(presence).toBeChecked();
  await presence.click();
  await expect(presence).not.toBeChecked();
  await expect(panel.getByRole("textbox", { name: "Porzioni" })).toHaveValue("1");
  await panel.getByRole("button", { name: "Fatto, chi è a tavola" }).click();
  await expect(people).toHaveCount(1);
  await expect(people).toContainText("Anna");
  await bruno.keyboard.press("Escape");
  await expect(placeOf(bruno, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 1 porzione, non ci sei" })).toBeVisible();

  // It reaches Anna by itself.
  await expect(placeOf(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 1 porzione, Bruno non c'è" })).toBeVisible(POLL);

  // Not in Bruno's «Il mio» any more.
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: "Il mio" }).click();
  await expect(bruno.getByText("Nessun pasto in questa settimana")).toBeVisible();

  // Anna adds Luca, who doesn't eat gluten: 2 people again, and only she sees why.
  await placeOf(anna, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
  panel = anna.getByRole("dialog", { name: /^Cena, lunedì/ });
  await openRow(panel, "A tavola");
  const annaTable = panel.getByRole("region", { name: "A tavola", exact: true });
  await annaTable.getByRole("button", { name: "Aggiungi un ospite" }).click();
  await annaTable.getByLabel("Nome (se vuoi)").fill("Luca");
  await annaTable.getByRole("button", { name: "Glutine" }).click();
  await annaTable.getByRole("button", { name: "Aggiungi a tavola" }).click();
  await expect(annaTable.getByText("Non mangia: glutine")).toBeVisible();
  await expect(panel.getByText("Luca (ospite) non può mangiarla.")).toBeVisible();
  await anna.keyboard.press("Escape");
  await expect(placeOf(anna, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara, 2 porzioni/ })).toBeVisible();

  // Bruno turns his switch on from the house calendar: 3, and the dinner is back in «Il mio».
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await placeOf(bruno, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ }).click();
  panel = bruno.getByRole("dialog", { name: /^Cena, lunedì/ });
  await openRow(panel, "A tavola");
  await expect(panel.getByText("Luca (ospite)")).toBeVisible(POLL);
  await expect(panel.getByText("Non mangia: glutine")).toHaveCount(0);
  await panel.getByRole("switch", { name: "Tu a tavola" }).click();
  await expect(panel.getByRole("switch", { name: "Tu a tavola" })).toBeChecked();
  await panel.getByRole("button", { name: "Fatto, chi è a tavola" }).click();
  await expect(panel.getByRole("list", { name: "Chi è a tavola" }).getByRole("listitem")).toHaveCount(3);
  await bruno.keyboard.press("Escape");
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: "Il mio" }).click();
  await expect(placeOf(bruno, "Cena").getByRole("button", { name: `Spaghetti alla carbonara, pasto di ${house}, 3 porzioni` })).toBeVisible();

  await anna.context().close();
  await bruno.context().close();
});
