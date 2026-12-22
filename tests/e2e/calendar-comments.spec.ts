import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { openRow } from "./meal.ts";

/**
 * Comments on the meals of the house calendar, step 4 of docs/algoritmi/calendario.md §14.
 * Anna and Bruno share a house. Anna puts next Monday's dinner in the house's week and writes
 * «Compro io il pesce». Bruno, who has the house calendar open, sees «1 nuovo» arrive by itself,
 * opens the meal from «Vedi» and answers; Anna sees his answer arrive the same way, deletes her own
 * comment and brings it back with «Annulla».
 */

const HOUSE_URL = /\/casa\/[0-9a-f-]{36}$/;

async function person(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  return ctx.newPage();
}

/** The cell of the grid for a place (row) on the first day of the week. */
function mondayCell(page: Page, slot: "Pranzo" | "Cena"): Locator {
  return page
    .getByRole("table", { name: "Pasti della settimana" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: slot }) })
    .getByRole("cell")
    .first();
}

// The house calendar and an open meal's comments ask again every 15 s (CALENDAR_LIMITS.housePollSeconds).
const POLL = { timeout: 25_000 };

test("i commenti sui pasti di casa: due persone, «nuovi» e risposta arrivano da soli", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const house = `Casa E2E commenti ${Date.now()}`;

  // Anna creates the house and a link; Bruno joins with it.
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

  // Bruno opens next week of the house calendar and leaves it open.
  await bruno.goto("/calendario");
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await expect(bruno.getByText(`Il calendario di ${house}`, { exact: false })).toBeVisible();
  await bruno.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(bruno).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  await expect(bruno.getByText("Nessun pasto in questa settimana")).toBeVisible();

  // Anna puts next Monday's dinner in the house's week and writes the first comment.
  await anna.getByRole("link", { name: "Calendario di casa" }).click();
  await expect(anna.getByText(`Il calendario di ${house}`, { exact: false })).toBeVisible();
  await anna.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(anna).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  await mondayCell(anna, "Cena").getByRole("button", { name: /^Aggiungi cena/ }).click();
  let panel = anna.getByRole("dialog", { name: /^Aggiungi a cena/ });
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(panel).toHaveCount(0);
  await mondayCell(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 2 porzioni" }).click();
  panel = anna.getByRole("dialog", { name: /^Cena, lunedì/ });
  await openRow(panel, "Commenti");
  await panel.getByLabel("Scrivi un commento").fill("Compro io il pesce");
  await panel.getByRole("button", { name: "Invia" }).click();
  await expect(panel.getByRole("list", { name: "Commenti" }).getByText("Compro io il pesce")).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Commenti (1)" })).toBeVisible();
  await expect(panel.getByLabel("Scrivi un commento")).toHaveValue("");
  await anna.keyboard.press("Escape");

  // It reaches Bruno by itself: on the meal, and in the line at the top.
  await expect(mondayCell(bruno, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 2 porzioni, 1 commento, 1 nuovo" })).toBeVisible(POLL);
  const news = bruno.getByRole("status").filter({ hasText: "1 commento nuovo questa settimana" });
  await expect(news).toBeVisible();
  await news.getByRole("button", { name: "Vedi" }).click();
  panel = bruno.getByRole("dialog", { name: /^Cena, lunedì/ });
  const brunoList = panel.getByRole("list", { name: "Commenti" });
  await expect(brunoList.getByText("Compro io il pesce")).toBeVisible();
  await expect(brunoList.getByText("Anna", { exact: true })).toBeVisible();
  // Not his: no «Modifica» or «Elimina»; Anna made the house, so neither «Togli» for him.
  // The «…» of a comment is not even there when none of its actions is his.
  await expect(brunoList.getByRole("button", { name: /^Azioni sul/ })).toHaveCount(0);
  await expect(brunoList.getByRole("button", { name: "Modifica" })).toHaveCount(0);
  await expect(brunoList.getByRole("button", { name: "Togli" })).toHaveCount(0);
  await panel.getByLabel("Scrivi un commento").fill("Allora io porto il vino");
  await panel.getByRole("button", { name: "Invia" }).click();
  await expect(brunoList.getByText("Allora io porto il vino")).toBeVisible();
  await bruno.keyboard.press("Escape");
  // Read: the line stays, so the days below do not jump, and says so.
  await expect(bruno.getByText("Hai letto tutte le novità.")).toBeVisible();
  await expect(mondayCell(bruno, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 2 porzioni, 2 commenti" })).toBeVisible();

  // Anna sees the answer arrive the same way.
  const annaMeal = mondayCell(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 2 porzioni, 2 commenti, 1 nuovo" });
  await expect(annaMeal).toBeVisible(POLL);
  await annaMeal.click();
  panel = anna.getByRole("dialog", { name: /^Cena, lunedì/ });
  await openRow(panel, "Commenti");
  const annaList = panel.getByRole("list", { name: "Commenti" });
  await expect(annaList.getByText("Allora io porto il vino")).toBeVisible();

  // She deletes her own comment and takes it back with «Annulla».
  const own = annaList.getByRole("listitem").filter({ hasText: "Compro io il pesce" });
  await own.getByRole("button", { name: /^Azioni sul/ }).click();
  await own.getByRole("button", { name: "Elimina", exact: true }).click();
  await expect(panel.getByText("Hai eliminato il tuo commento.")).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Commenti (1)" })).toBeVisible();
  await panel.getByRole("button", { name: "Annulla" }).click();
  await expect(annaList.getByText("Compro io il pesce")).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Commenti (2)" })).toBeVisible();

  await anna.context().close();
  await bruno.context().close();
});
