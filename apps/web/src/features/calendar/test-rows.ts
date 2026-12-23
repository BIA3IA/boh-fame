import { weekdayIndex } from "@boh/domain";
import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

/**
 * The comments are a row only in the cards of the day; in the panel they are always in sight, and
 * `toggle` is their heading.
 *
 * Opens a row of a meal («A tavola», «Commenti», «Modifica») if it is closed, and gives what is in it.
 */
export async function openRow(user: UserEvent, meal: HTMLElement, title: "Ho cucinato" | "Cucinato" | "Mangiati" | "Cucina anche per un altro pasto" | "Avanzi per un altro pasto" | "A tavola" | "Porzioni" | "Commenti" | "Modifica") {
  if (title === "Commenti") {
    const content = within(meal).queryByRole("region", { name: /^Commenti/ });
    if (content) return { toggle: within(content).getByRole("heading", { name: /^Commenti/ }), content };
  }
  const toggle = within(meal).getByRole("button", { name: new RegExp(`^${title}( \\(\\d+\\))?(,|$)`) });
  if (toggle.getAttribute("aria-expanded") === "false") await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  return { toggle, content: document.getElementById(toggle.getAttribute("aria-controls")!)! };
}

/** On a phone, «Aggiungi» of a day, then the place in its form; gives the form. */
export async function addTo(user: UserEvent, day: HTMLElement, place: "Colazione" | "Pranzo" | "Merenda" | "Cena" | "Dolce") {
  await user.click(within(day).getByRole("button", { name: /^Aggiungi a / }));
  const form = await screen.findByRole("dialog", { name: /^Aggiungi a / });
  await user.click(within(form).getByRole("radio", { name: place }));
  return form;
}

/** On a phone, the day of the week one can always add to: a past one has no «Aggiungi». */
export const regionOf = async (date: string) => (await screen.findAllByRole("region", undefined, { timeout: 8000 }))[weekdayIndex(date)]!;
