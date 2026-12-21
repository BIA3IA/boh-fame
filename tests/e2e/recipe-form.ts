import type { Page } from "@playwright/test";

/** The recipe form writes ingredients and steps as rows: one field per line. */
type Group = "Ingredienti" | "Procedimento";

export const rowFields = (page: Page, group: Group) => page.getByRole("group", { name: group, exact: true }).getByRole("textbox");

/** The row that contains `text`. */
export const rowWith = (page: Page, group: Group, text: string) =>
  page.getByRole("group", { name: group, exact: true }).locator(`[data-value*="${text}"]`).first();

/** Several lines at once in the last row, as when they are pasted: one row each. */
export const writeRows = (page: Page, group: Group, lines: string) => rowFields(page, group).last().fill(lines);
