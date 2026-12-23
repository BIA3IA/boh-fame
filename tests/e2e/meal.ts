import { expect, type Locator } from "@playwright/test";

type Row = "Ho cucinato" | "Cucinato" | "Mangiati" | "Cucina anche per un altro pasto" | "A tavola" | "Porzioni" | "Commenti" | "Modifica";

/**
 * Opens a row of a meal, in its panel or in its card, if it is closed; all of them are at first.
 * The comments are a row only in the cards of the day: in the panel they are always in sight.
 */
export async function openRow(meal: Locator, title: Row): Promise<void> {
  if (title === "Commenti" && (await meal.getByRole("region", { name: /^Commenti/ }).count()) > 0) return;
  const toggle = meal.getByRole("button", { name: new RegExp(`^${title}( \\(\\d+\\))?(,|$)`) });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}
