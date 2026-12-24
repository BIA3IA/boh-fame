import { expect, type Locator, type Page } from "@playwright/test";

type Row = "Ho cucinato" | "Cucinato" | "Mangiati" | "Cucina anche per un altro pasto" | "A tavola" | "Commenti" | "Modifica";
type Slot = "Colazione" | "Pranzo" | "Merenda" | "Cena" | "Dolce";

/** What the rows of a card of the day are called in the panel of the week. */
const IN_PANEL: Partial<Record<Row, RegExp>> = {
  "Cucina anche per un altro pasto": /^Avanzi(,|$)/,
  "A tavola": / chi è a tavola$/,
  Modifica: /^(Testo e nota|Nota)(,|$)/,
};

/**
 * Opens a row of a meal, in its panel or in its card, if it is closed; all of them are at first.
 * The comments are a row only in the cards of the day: in the panel they are always in sight, and
 * so are the portions and the actions.
 */
export async function openRow(meal: Locator, title: Row): Promise<void> {
  if (title === "Commenti" && (await meal.getByRole("region", { name: /^Commenti/ }).count()) > 0) return;
  const inPanel = (await meal.getAttribute("role")) === "dialog" ? IN_PANEL[title] : undefined;
  const toggle = meal.getByRole("button", { name: inPanel ?? new RegExp(`^${title}( \\(\\d+\\))?(,|$)`) });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

/** An action of the panel that waits in its menu «Altro». */
export async function fromMore(page: Page, panel: Locator, action: string): Promise<void> {
  await panel.getByRole("button", { name: "Altro", exact: true }).click();
  await page.getByRole("menuitem", { name: action }).click();
}

/** The days of the week view, one row each. */
export const week = (page: Page): Locator => page.getByRole("group", { name: "Pasti della settimana" });

/** The row of a day, Monday unless said. */
export const dayRow = (page: Page, day = 0): Locator => week(page).getByRole("region").nth(day);

/** A place of a day, there only while it has something. */
export const placeOf = (page: Page, slot: Slot, day = 0): Locator => dayRow(page, day).getByRole("group", { name: slot, exact: true });

/** «Aggiungi» of a day and the place in its form; gives the form. */
export async function addTo(page: Page, slot: Slot, day = 0): Promise<Locator> {
  await dayRow(page, day).getByRole("button", { name: /^Aggiungi a / }).click();
  const form = page.getByRole("dialog", { name: /^Aggiungi a / });
  await form.getByRole("radio", { name: slot }).check();
  return form;
}

/** The week on screen is the one of a house. */
export const expectHouse = (page: Page, house: string): Promise<void> =>
  expect(page.getByRole("group", { name: "Di chi è il calendario" }).getByRole("button", { name: house })).toHaveAttribute("aria-pressed", "true");
