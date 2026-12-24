import { expect, type Page } from "@playwright/test";

/** «Opzioni» of a list, and one of its closed rows: what is not the shopping itself waits there (spesa.md §3.6). */
export async function openOptions(page: Page, row?: string): Promise<void> {
  const options = page.getByRole("button", { name: "Opzioni", exact: true });
  if ((await options.getAttribute("aria-expanded")) === "false") await options.click();
  await expect(options).toHaveAttribute("aria-expanded", "true");
  if (!row) return;
  const toggle = page.locator("#list-more").getByRole("button", { name: new RegExp(`^${row}`) });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

/** «Aggiungi a mano»: the form behind its button. */
export async function addByHand(page: Page, what: string, howMuch?: string): Promise<void> {
  const open = page.getByRole("button", { name: "Aggiungi a mano" });
  if ((await open.getAttribute("aria-expanded")) === "false") await open.click();
  await page.getByLabel("Cosa", { exact: true }).fill(what);
  if (howMuch) await page.getByLabel("Quanto", { exact: true }).fill(howMuch);
  await page.getByRole("button", { name: "Aggiungi", exact: true }).click();
}

/** A row is ticked. Its aisle closes by itself once it is all in the cart, so it may have to be opened again. */
export async function expectTaken(page: Page, name: RegExp, timeout = 15_000): Promise<void> {
  await expect(async () => {
    const closed = page.locator('[data-aisle] h2 button[aria-expanded="false"]');
    while ((await closed.count()) > 0) await closed.first().click({ timeout: 1_000 });
    await expect(page.getByRole("checkbox", { name })).toBeChecked({ timeout: 500 });
  }).toPass({ timeout });
}
