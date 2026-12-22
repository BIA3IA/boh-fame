import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { openRow } from "./meal.ts";

/**
 * The house calendar, step 2 of docs/algoritmi/calendario.md §14. Anna and Bruno share a
 * house. Anna puts next Monday's dinner in the house's week; Bruno, who has the house calendar open,
 * sees it arrive by itself, with who put it, and changes the portions; Anna sees the change
 * arrive the same way. In «Mie» the house dinner is there for both, but read-only, with a
 * link back to the house's week.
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

// The house calendar asks again every 15 s while it is open (CALENDAR_LIMITS.housePollSeconds).
const POLL = { timeout: 25_000 };

test("il calendario di casa: due persone, un pasto, i cambi arrivano da soli", async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const house = `Casa E2E ${Date.now()}`;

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
  // The page keeps the token for after the sign-in once it has read it from the address.
  await expect(bruno.getByRole("heading", { name: "Per entrare serve un account" })).toBeVisible();
  await signIn(bruno, "/casa/invito");
  await bruno.getByLabel("Il tuo nome in casa").fill("Bruno");
  await bruno.getByRole("button", { name: "Entra nella casa" }).click();
  await expect(bruno).toHaveURL(HOUSE_URL);

  // Bruno opens the house calendar, empty for now, and leaves it open.
  await bruno.goto("/calendario");
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house }).click();
  await expect(bruno.getByText(`Il calendario di ${house}`, { exact: false })).toBeVisible();
  // Next week: its Monday is never before today, the day Bruno joined, so «Mie» will show it too.
  await bruno.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(bruno).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  await expect(bruno.getByText("Nessun pasto in questa settimana")).toBeVisible();

  // Anna puts next Monday's dinner in the house's week: the people start from who is in the house.
  await anna.getByRole("link", { name: "Calendario di casa" }).click();
  await expect(anna).toHaveURL(/\/calendario\?casa=[0-9a-f-]{36}$/);
  await expect(anna.getByText(`Il calendario di ${house}`, { exact: false })).toBeVisible();
  await anna.getByRole("button", { name: "Settimana dopo" }).click();
  await expect(anna).toHaveURL(/settimana=\d{4}-\d{2}-\d{2}/);
  await mondayCell(anna, "Cena").getByRole("button", { name: /^Aggiungi cena/ }).click();
  let panel = anna.getByRole("complementary", { name: /^Aggiungi a cena/ });
  await panel.getByLabel("Cerca tra le ricette").fill("carbonara");
  await panel.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: "Spaghetti alla carbonara" }).click();
  await expect(panel.getByRole("textbox", { name: "Persone" })).toHaveValue("2");
  await panel.getByRole("button", { name: "Metti in calendario" }).click();
  await expect(panel).toHaveCount(0);
  await expect(mondayCell(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 2 porzioni" })).toBeVisible();

  // It reaches Bruno by itself, with who put it; he makes it for three.
  const brunoMeal = mondayCell(bruno, "Cena").getByRole("button", { name: /^Spaghetti alla carbonara/ });
  await expect(brunoMeal).toBeVisible(POLL);
  await brunoMeal.click();
  panel = bruno.getByRole("complementary", { name: /^Cena, lunedì/ });
  await expect(panel.getByText("Messo da Anna.")).toBeVisible();
  await openRow(panel, "A tavola");
  await panel.getByRole("button", { name: "Porzioni: più" }).click();
  await panel.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(panel.getByRole("status")).toHaveText("Salvato.");
  await bruno.keyboard.press("Escape");

  // Anna sees the change arrive the same way.
  await expect(mondayCell(anna, "Cena").getByRole("button", { name: "Spaghetti alla carbonara, 3 porzioni" })).toBeVisible(POLL);

  // In «Mie» the house dinner is there, read-only, with the way back to the house's week.
  await bruno.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: "Mie" }).click();
  const mine = mondayCell(bruno, "Cena").getByRole("button", { name: `Spaghetti alla carbonara, pasto di ${house}, 3 porzioni` });
  await expect(mine).toBeVisible();
  await mine.click();
  panel = bruno.getByRole("complementary", { name: /^Cena, lunedì/ });
  await expect(panel.getByRole("button", { name: /^Modifica/ })).toHaveCount(0);
  await panel.getByRole("link", { name: `Apri in ${house}` }).click();
  await expect(bruno).toHaveURL(/\/calendario\?casa=[0-9a-f-]{36}/);
  await expect(bruno.getByText(`Il calendario di ${house}`, { exact: false })).toBeVisible();

  await anna.context().close();
  await bruno.context().close();
});
