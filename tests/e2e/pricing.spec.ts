import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";

const CARBONARA = "/ricette?q=carbonara";

async function createPantry(page: Page, name: string) {
  await signIn(page, "/dispense");
  await page.getByLabel("Nome della dispensa").fill(name);
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  // The first pantry opens straight away and is the one the shopping uses.
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Aggiungi un ingrediente" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Conta per la spesa" })).toBeChecked();
}

async function addLot(page: Page, ingredient: string, amount: string | null) {
  await page.getByRole("combobox", { name: "Aggiungi un ingrediente" }).fill(ingredient);
  await page.getByRole("option", { name: new RegExp(`^${ingredient}`, "i") }).first().click();
  if (amount === null) await page.getByRole("radio", { name: "Ce l'ho ma non so quanto" }).check();
  else await page.getByLabel("Quantità").fill(amount);
  await page.getByRole("form", { name: "Aggiungi un ingrediente" }).getByRole("button", { name: /^Aggiungi (?!con il codice)/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: new RegExp(ingredient, "i") }).first()).toBeVisible();
}

async function openCarbonara(page: Page) {
  await page.goto(CARBONARA);
  await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Spaghetti alla carbonara" })).toBeVisible();
}

/** The cost is one closed row: what it says, then everything inside. */
async function openCost(page: Page, says: RegExp) {
  const cost = page.getByRole("region", { name: "Costo" });
  const row = cost.locator("summary").first();
  await expect(row).toContainText(says);
  await expect(cost.getByRole("button")).toHaveCount(0);
  await row.click();
  return cost;
}

/** What the amount depends on sits behind «Cambia», in a window. */
async function settings(page: Page, cost: ReturnType<Page["getByRole"]>) {
  await cost.getByRole("button", { name: "Cambia" }).click();
  return page.getByRole("dialog", { name: "Negozio, dispensa e budget" });
}

test("pantry → demo store → recipe: one amount, what it leaves out, update on servings and store", async ({ page }) => {
  await createPantry(page, "Casa E2E");
  await addLot(page, "spaghetti", "300");
  await expect(page.getByText("300 g")).toBeVisible();

  await page.goto("/negozi");
  await page.getByRole("button", { name: "Usa Bottega Demo Alfa per le stime" }).click();
  await expect(page.getByRole("region", { name: "Il tuo negozio" })).toBeVisible();

  await openCarbonara(page);
  // Pepper and salt are q.b.: the amount says it leaves them out, never «+ ?» (spec §5.6).
  const cost = await openCost(page, /Circa .+ · senza .+ · Bottega Demo Alfa/);
  await expect(cost).not.toContainText("+ ?");
  await expect(cost.getByText(/dispensa «Casa E2E»/)).toBeVisible();
  await expect(cost.getByText(/Prezzi demo/)).toBeVisible();
  const choices = cost.getByRole("group", { name: /ce l'hai o lo compri\?$/ });
  await expect(choices).toHaveCount(2);

  // 300 g in the pantry against 360 g: spaghetti are only partly covered.
  await expect(cost.getByRole("listitem").filter({ hasText: /spaghetti/i }).first()).toContainText("una parte ce l'hai in dispensa");

  const big = cost.locator("p", { hasText: /^Circa .+\s€$/ }).first();
  const before = await big.textContent();
  await page.getByLabel("Più persone").click();
  await page.getByLabel("Più persone").click();
  await expect(big).not.toHaveText(before!);

  // Both q.b. at home: nothing is left out any more.
  for (const group of await choices.all()) await group.getByRole("button", { name: "Ce l'ho" }).click();
  await expect(cost.locator("summary").first()).toContainText(/Circa .+ · Bottega Demo Alfa$/);
  await expect(cost.locator("summary").first()).not.toContainText("senza");

  const window = await settings(page, cost);
  await window.getByRole("button", { name: /Negozio$/ }).click();
  await page.getByRole("option", { name: "Mercato Demo Beta · Borgo Demo (demo)" }).click();
  await window.getByRole("button", { name: "Fatto" }).click();
  await expect(cost.locator("summary").first()).toContainText("Mercato Demo Beta");
  await expect(cost.getByText(/Mercato Demo Beta, Borgo Demo/)).toBeVisible();
});

test("AC-12: 'ce l'ho ma non so quanto' asks, the answer is bound to the quantity it confirmed", async ({ page }) => {
  await createPantry(page, "Montagna E2E");
  await addLot(page, "guanciale", null);
  await expect(page.getByText("c'è", { exact: true })).toBeVisible();
  await page.goto("/negozi");
  await page.getByRole("button", { name: "Usa Bottega Demo Alfa per le stime" }).click();

  await openCarbonara(page);
  const cost = await openCost(page, /Circa .+ · senza .+ · Bottega Demo Alfa/);
  const guanciale = cost.getByRole("listitem").filter({ has: page.getByText(/^guanciale$/i) });
  await expect(guanciale).toContainText("in dispensa c'è, ma non sappiamo se basta");
  await guanciale.getByRole("button", { name: "Ce l'ho", exact: true }).click();
  await expect(guanciale).toContainText("ce l'hai");
  await expect(guanciale.getByRole("button", { name: "Ce l'ho", exact: true })).toHaveAttribute("aria-pressed", "true");

  // More people: the confirmation was for 150 g, it no longer covers the requirement.
  await page.getByLabel("Più persone").click();
  await expect(guanciale).toContainText("le dosi sono cambiate: scegli di nuovo");
});

test("AC-27: a private store with a manually entered price is used only there", async ({ page }) => {
  await signIn(page, "/negozi");
  await page.getByText("Non c'è? Aggiungilo tu").click();
  await page.getByRole("textbox", { name: "Nome del negozio" }).fill("Alimentari E2E");
  await page.getByRole("button", { name: "Aggiungi negozio" }).click();
  await expect(page.getByRole("region", { name: "Il tuo negozio" })).toBeVisible();
  // It has no prices: the next step is to write one, and the form is already open.
  await page.getByRole("link", { name: "Inserisci un prezzo" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Alimentari E2E" })).toBeVisible();
  await expect(page.getByText("Nessun prezzo disponibile")).toBeVisible();

  await expect(page.getByRole("combobox", { name: "Che ingrediente è?" })).toBeFocused();
  await page.getByRole("combobox", { name: "Che ingrediente è?" }).fill("pecorino");
  await page.getByRole("option", { name: /^pecorino/i }).first().click();
  await page.getByLabel("Nome sulla confezione").fill("Pecorino della E2E");
  await page.getByLabel("Contenuto della confezione").fill("250");
  await page.getByLabel("Prezzo della confezione (€)").fill("4,20");
  await page.getByRole("button", { name: "Salva prezzo" }).click();
  await expect(page.getByText("Prezzo di «Pecorino della E2E» salvato.")).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: "Pecorino della E2E" });
  await expect(row).toContainText("4,20");
  await expect(row).toContainText("Inserito da te");

  await openCarbonara(page);
  const cost = await openCost(page, /Circa 4,20.€ · senza .+ · Alimentari E2E/);
  await expect(cost.getByText(/^Alimentari E2E/)).toBeVisible();
  await expect(cost.getByRole("listitem").filter({ hasText: "Pecorino della E2E" })).toContainText("4,20");
});

test("a guest prices a recipe at a public store, without pantry, own stores or prices", async ({ page }) => {
  await page.goto("/negozi");
  await expect(page.getByText("Non c'è? Aggiungilo tu")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Negozi e prezzi tuoi sono per chi ha un account" })).toBeVisible();
  await page.getByRole("button", { name: "Usa Bottega Demo Alfa per le stime" }).click();
  await expect(page.getByRole("region", { name: "Il tuo negozio" })).toBeVisible();

  await openCarbonara(page);
  const cost = await openCost(page, /Da calcolare · Bottega Demo Alfa/);
  // Without a session yet the estimate waits for a click (it starts a guest session).
  await cost.getByRole("button", { name: "Calcola il costo" }).click();
  await expect(cost.locator("summary").first()).toContainText(/Circa .+ · Bottega Demo Alfa/);
  await expect(cost.getByText("senza dispensa")).toBeVisible();
  const window = await settings(page, cost);
  await expect(window.getByRole("button", { name: /Dispensa$/ })).toHaveCount(0);
  await expect(window.getByText(/serve un account/)).toBeVisible();
});
