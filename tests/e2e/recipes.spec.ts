import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { rowFields, rowMenu, writeRows } from "./recipe-form.ts";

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
  await expect(page.getByText("Questa ricetta si conta in pezzi, non in persone.")).toBeVisible();
  // 1 uovo × 1,5 = 1,5: the user chooses, nothing is rounded silently.
  await expect(page.getByRole("button", { name: "usa 2" }).first()).toBeVisible();
});

test("own recipe: private by default; create, find, open, scale; invisible to another browser (AC-04)", async ({ page, browser }) => {
  await signIn(page, "/ricette/nuova");
  await page.getByLabel("Titolo").fill("Pasta e patate della E2E");
  await page.getByLabel("Quante persone").fill("2");
  // «farina» is a family now and goes to its parent; «panna» still asks (docs/decisions.md).
  await writeRows(page, "Ingredienti", "160 g di pasta corta\n2 patate\nsale q.b.\npanna q.b.");
  await expect(page.getByRole("button", { name: "Quale panna?" })).toBeVisible();
  await writeRows(page, "Procedimento", "Cuocete le patate.\nAggiungete la pasta.");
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

test("new recipe on a phone: rows by keyboard, pasted, moved, removed; times from the steps (issue #32)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/ricette/nuova");
  await page.getByLabel("Titolo").fill("Polenta a righe della E2E");
  const ingredients = rowFields(page, "Ingredienti");
  const steps = rowFields(page, "Procedimento");

  // Enter opens the next row and never sends the form.
  await ingredients.first().click();
  await page.keyboard.type("300 g di farina di mais");
  await page.keyboard.press("Enter");
  await expect(ingredients.nth(1)).toBeFocused();
  await page.keyboard.type("sale q.b.");
  await page.keyboard.press("Enter");
  await writeRows(page, "Ingredienti", "- 1 l di acqua\n- 50 g di burro");
  await expect(ingredients).toHaveCount(5);
  await expect(ingredients.nth(3)).toHaveValue("50 g di burro");

  // Moved from its menu: the focus stays on the button of the same row.
  await rowMenu(page, "Ingredienti", 3, "Sposta su");
  await expect(ingredients.nth(1)).toHaveValue("1 l di acqua");
  await expect(page.getByRole("button", { name: "Altro, riga 2 degli ingredienti" })).toBeFocused();
  // Removed, then put back.
  await rowMenu(page, "Ingredienti", 4, "Togli");
  await expect(ingredients).toHaveCount(4);
  await page.getByRole("button", { name: "Rimettila" }).click();
  await expect(ingredients.nth(3)).toHaveValue("50 g di burro");
  await expect(ingredients.nth(3)).toBeFocused();
  // A part has a name, and no «:» to know about.
  await page.getByRole("button", { name: "Dividi in parti" }).click();
  await page.keyboard.type("Per servire");
  await page.keyboard.press("Enter");
  await page.keyboard.type("salvia q.b.");

  await writeRows(page, "Procedimento", "1. Cuocete la polenta per 40 minuti.\n2. Lasciate riposare 10 minuti.");
  await expect(steps).toHaveCount(3);
  await expect(page.getByRole("textbox", { name: "Passaggio 2", exact: true })).toHaveValue("Lasciate riposare 10 minuti.");

  // A long line grows its row instead of hiding, and the page never gets wider than the phone.
  await steps.nth(1).fill("Lasciate riposare 10 minuti, coperta con un canovaccio pulito, prima di rovesciarla sul tagliere e servirla.");
  expect((await steps.nth(1).boundingBox())!.height).toBeGreaterThan(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole("button", { name: "Sì, 40 min per la cottura" }).click();
  await page.getByRole("button", { name: "Sì, 10 min per il riposo" }).click();
  // Without the preparation no total is proposed; then it enters only with «Sì».
  await expect(page.getByRole("button", { name: "Sì, 50 min" })).toHaveCount(0);
  await page.getByLabel("Preparazione").fill("5");
  await expect(page.getByLabel("In tutto")).toHaveValue("");
  await page.getByRole("button", { name: "Sì, 55 min" }).click();
  await expect(page.getByLabel("In tutto")).toHaveValue("55");

  // The actions stay on screen, and a field reached from the keyboard is never behind them.
  await ingredients.first().focus();
  const save = (await page.getByRole("button", { name: "Salva ricetta" }).boundingBox())!;
  // On the edge of the screen: only the bar's own margin (12 px) under them.
  expect(844 - (save.y + save.height)).toBeGreaterThanOrEqual(8);
  expect(844 - (save.y + save.height)).toBeLessThanOrEqual(16);
  await steps.nth(2).focus();
  const last = (await steps.nth(2).boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual((await page.getByRole("button", { name: "Salva ricetta" }).boundingBox())!.y);
  // The narrowest phone: nothing pushes the page sideways.
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 390, height: 844 });

  await page.getByRole("button", { name: "Salva ricetta" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Polenta a righe della E2E" })).toBeVisible();
  await expect(page.getByText("55 min (stimato)").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Per servire" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Procedimento" }).getByRole("listitem")).toHaveCount(2);
});

test("recipes on a phone: low cards, a title as wide as the page, one action that stays (28/12)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signIn(page, "/ricette?q=spaghetti");
  const title = "Spaghetti aglio, olio e peperoncino";
  const card = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: title }) });
  await expect(card).toBeVisible();
  expect((await card.boundingBox())!.height).toBeLessThan(200);
  await expect(card.getByText("Ricetta per")).toBeHidden();

  await page.getByRole("link", { name: title }).click();
  const heading = page.getByRole("heading", { level: 1, name: title });
  const h = (await heading.boundingBox())!;
  const heart = (await page.getByRole("button", { name: /preferit/i }).first().boundingBox())!;
  // The heart is over the picture, not beside the title.
  expect(heart.y + heart.height).toBeLessThanOrEqual(h.y);
  expect(h.height).toBeLessThan(110);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await page.goto("/ricette/nuova");
  const save = page.getByRole("button", { name: /^Salva/ }).first();
  await expect(save).toBeInViewport({ ratio: 1 });
  const s = (await save.boundingBox())!;
  expect(740 - (s.y + s.height)).toBeLessThan(40);
});
