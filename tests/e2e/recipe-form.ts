import type { Page } from "@playwright/test";

/** The recipe form writes ingredients and steps as rows: one field per line, the last one always empty. */
type Group = "Ingredienti" | "Procedimento";

export const rowFields = (page: Page, group: Group) => page.getByRole("group", { name: group, exact: true }).getByRole("textbox");

/** The row that contains `text`. */
export const rowWith = (page: Page, group: Group, text: string) =>
  page.getByRole("group", { name: group, exact: true }).locator(`[data-value*="${text}"]`).first();

/** Several lines at once in the last row, as when they are pasted: one row each. */
export const writeRows = (page: Page, group: Group, lines: string) => rowFields(page, group).last().fill(lines);

/** Something from the «⋯» of row `n` (from 1): «Sposta su», «Togli»… */
export async function rowMenu(page: Page, group: Group, n: number, action: string) {
  const row = page.getByRole("group", { name: group, exact: true }).getByRole("listitem").nth(n - 1);
  await row.getByRole("button", { name: /^Altro, / }).click();
  await page.getByRole("menuitem", { name: action }).click();
}
