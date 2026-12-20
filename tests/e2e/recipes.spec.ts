import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

test("AC-03: presets and filters combine and survive refresh and back", async ({ page }) => {
  await page.goto("/ricette?preset=zero-sbatti");
  await expect(page).toHaveURL(/difficolta=very_easy%2Ceasy|difficolta=very_easy,easy/);
  await expect(page).toHaveURL(/tempo=30/);
  await expect(page.getByRole("button", { name: /^Zero sbatti/ })).toHaveAttribute("aria-pressed", "true");
  // The filters open and close; one with something chosen starts open.
  await page.locator("summary", { hasText: "Categoria" }).click();
  await page.getByRole("checkbox", { name: "Primi" }).click();
  await expect(page.getByRole("checkbox", { name: "Primi" })).toBeChecked();
  await expect(page.getByRole("link", { name: "Spaghetti aglio, olio e peperoncino" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Lasagne alla bolognese" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Primi" })).toBeChecked();
  await page.getByRole("link", { name: "Spaghetti aglio, olio e peperoncino" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Spaghetti aglio, olio e peperoncino" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("checkbox", { name: "Primi" })).toBeChecked();
});

test("AC-06: pieces yield scales in pieces with explicit rounding", async ({ page }) => {
  await page.goto("/ricette?q=biscotti");
  await page.getByRole("link", { name: "Biscotti di frolla al limone" }).click();
  await expect(page.getByLabel(/Quanti biscotti/)).toHaveValue("30");
  // The number applies on Enter or when leaving the field, not at every keystroke.
  await page.getByLabel(/Quanti biscotti/).fill("45");
  await page.getByLabel(/Quanti biscotti/).press("Enter");
  await expect(page.getByText("La resa è in pezzi: non la convertiamo in persone.")).toBeVisible();
  // 1 uovo × 1,5 = 1,5: the user chooses, nothing is rounded silently.
  await expect(page.getByRole("button", { name: "usa 2" }).first()).toBeVisible();
});

test("own recipe: private by default; create, find, open, scale; invisible to another browser (AC-04)", async ({ page, browser }) => {
  await signIn(page, "/ricette/nuova");
  await page.getByLabel("Titolo").fill("Pasta e patate della E2E");
  await page.getByLabel("Dosi per").fill("2 persone");
  // «farina» is a family now and goes to its parent; «panna» still asks (docs/decisions.md).
  await page.getByLabel("Ingredienti, uno per riga").fill("160 g di pasta corta\n2 patate\nsale q.b.\npanna q.b.");
  await expect(page.getByRole("button", { name: /Quale panna intendi\?$/ })).toBeVisible();
  await page.getByLabel("Procedimento, un passaggio per riga").fill("Cuocete le patate.\nAggiungete la pasta.");
  await expect(page.getByRole("switch", { name: "Privata" })).toBeChecked();
  await page.getByRole("button", { name: "Salva ricetta" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Pasta e patate della E2E" })).toBeVisible();
  await expect(page.getByText("La tua ricetta", { exact: true })).toBeVisible();
  await expect(page.getByText("Solo per te", { exact: true })).toBeVisible();
  const url = page.url();

  await page.getByLabel("Più persone").click();
  await page.getByLabel("Più persone").click();
  await expect(page.getByText("320 g")).toBeVisible();

  await page.goto("/ricette?mie=1");
  await expect(page.getByRole("link", { name: "Pasta e patate della E2E" })).toBeVisible();

  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto(url);
  await expect(otherPage.getByRole("heading", { name: "Pagina non trovata" })).toBeVisible();
  await other.close();
});

test("changing the servings keeps the page where it is", async ({ page }) => {
  // A phone, so the stepper sits below the fold and the page has room to jump.
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/ricette?q=spaghetti");
  await page.getByRole("link", { name: "Spaghetti aglio, olio e peperoncino" }).click();
  const more = page.getByLabel("Più persone");
  await more.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 120));
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(200);
  await more.click();
  await expect(page).toHaveURL(/dosi=/);
  await expect(page.getByText(/^Dosi adattate da/)).toBeVisible();
  // React Router scrolls to the top on every URL change unless told not to.
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(40);
  await page.getByLabel("Meno persone").click();
  await expect(page).not.toHaveURL(/dosi=/);
  // The URL changes before React commits: wait for what the page renders.
  await expect(page.getByText(/^Dosi adattate da/)).toBeHidden();
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(40);
});
