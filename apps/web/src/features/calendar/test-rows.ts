import { weekdayIndex } from "@boh/domain";
import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

type Row = "Ho cucinato" | "Cucinato" | "Mangiati" | "Cucina anche per un altro pasto" | "Avanzi per un altro pasto" | "A tavola" | "Porzioni" | "Commenti" | "Modifica";

/** What the rows of a card of the day are called in the panel of the week. */
const IN_PANEL: Partial<Record<Row, RegExp>> = {
  "Cucina anche per un altro pasto": /^Avanzi(,|$)/,
  "Avanzi per un altro pasto": /^Avanzi(,|$)/,
  "A tavola": / chi è a tavola$/,
  Modifica: /^(Testo e nota|Nota)(,|$)/,
};

/**
 * Opens a part of a meal («A tavola», «Commenti», «Modifica») if it is closed, and gives what is in it.
 *
 * In the panel the comments and the portions are always in sight, and so are the actions on the meal:
 * there «Modifica» opens the note and gives the whole panel.
 */
export async function openRow(user: UserEvent, meal: HTMLElement, title: Row) {
  if (title === "Commenti") {
    const content = within(meal).queryByRole("region", { name: /^Commenti/ });
    if (content) return { toggle: within(content).getByRole("heading", { name: /^Commenti/ }), content };
  }
  const panel = meal.getAttribute("role") === "dialog";
  const toggle = within(meal).getByRole("button", { name: (panel && IN_PANEL[title]) || new RegExp(`^${title}( \\(\\d+\\))?(,|$)`) });
  if (toggle.getAttribute("aria-expanded") === "false") await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  return { toggle, content: panel && title === "Modifica" ? meal : document.getElementById(toggle.getAttribute("aria-controls")!)! };
}

/** An action of the panel that is in its menu «Altro». */
export async function fromMore(user: UserEvent, panel: HTMLElement, action: string | RegExp) {
  await user.click(within(panel).getByRole("button", { name: "Altro" }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

/** «Aggiungi» of a day, then the place in its form; gives the form. */
export async function addTo(user: UserEvent, day: HTMLElement, place: "Colazione" | "Pranzo" | "Merenda" | "Cena" | "Dolce") {
  await user.click(within(day).getByRole("button", { name: /^Aggiungi a / }));
  const form = await screen.findByRole("dialog", { name: /^Aggiungi a / });
  await user.click(within(form).getByRole("radio", { name: place }));
  return form;
}

/** The day of the week one can always add to: a past one has no «Aggiungi». */
export const regionOf = async (date: string) => (await screen.findAllByRole("region", undefined, { timeout: 8000 }))[weekdayIndex(date)]!;
