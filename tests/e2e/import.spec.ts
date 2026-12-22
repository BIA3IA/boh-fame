import { expect, type Page, test } from "@playwright/test";
import { saveAiKey, signIn } from "./account.ts";
import { rowWith, writeRows } from "./recipe-form.ts";

// The API runs with IMPORT_TEST_UPSTREAM: the https address below is validated
// against the registry, then served by tests/e2e/fixture-server.mjs (synthetic).
// Saved imports are public, one per page: each run imports a page of its own (the fixture
// server answers any /E2E-Pasta-al-pomodoro*.html with the same synthetic recipe).
const RECIPE = `https://ricette.giallozafferano.it/E2E-Pasta-al-pomodoro-${Date.now()}.html`;

const FIELD = "Il link della ricetta";
/** What waits for an answer, from every import (docs/algoritmi/import.md §4.2). */
const toCheck = (page: Page) => page.getByRole("region", { name: /^Da controllare/ });
/** The links that could not be read: a group of their own, under the drafts. */
const failures = (page: Page) => page.getByRole("region", { name: /^Non riuscite/ });

test("import → review → commit: an imported recipe is public, credits its source, and is not imported twice", async ({ page, browser }) => {
  await signIn(page, "/importa");
  // The curated selection is no longer offered on the page (issue #31).
  await expect(page.getByRole("button", { name: /selezione consigliata/ })).toHaveCount(0);
  // The first time there is nothing under the field: no list, no empty box.
  await expect(page.getByRole("region", { name: "Da dove si importa" })).toBeVisible();
  await expect(toCheck(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Le ultime che hai importato" })).toHaveCount(0);
  const field = page.getByLabel(FIELD);
  await field.fill("https://www.instagram.com/ricetta");
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  await expect(page).toHaveURL(/lotto=/);
  await expect(failures(page).getByText("Questo sito non è ancora importabile", { exact: false })).toBeVisible();
  const firstBatch = page.url();

  await field.fill(RECIPE);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  await expect(page).not.toHaveURL(firstBatch);
  const review = toCheck(page).getByRole("link", { name: "Controlla e salva: Pasta al pomodoro E2E" });
  await expect(review).toBeVisible({ timeout: 15_000 });
  const batchUrl = page.url();
  // Without ?lotto= too: the list has every import's, what is ready apart from what did not work.
  await page.goto("/importa");
  const rows = toCheck(page).getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Pasta al pomodoro E2E");
  const failed = failures(page).getByRole("listitem");
  await expect(failed).toHaveCount(1);
  await expect(failed).toContainText("Questo sito non è ancora importabile");
  // «Toglila» is for good: not back after a reload.
  await failed.getByRole("button", { name: /^Toglila/ }).click();
  await expect(failures(page)).toHaveCount(0);
  await page.reload();
  await expect(review).toBeVisible();
  await expect(failures(page)).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await review.click();

  await expect(page.getByRole("heading", { level: 1, name: "Controlla e salva" })).toBeVisible();
  await page.getByRole("heading", { name: "Da GialloZafferano · Autrice E2E" }).click();
  await expect(page.getByRole("link", { name: "Apri la ricetta originale" })).toHaveAttribute("href", RECIPE);
  await page.getByText("Come l'abbiamo letta").click();
  await expect(page.getByText(/la somma la proponiamo soltanto/)).toBeVisible();
  await expect(page.getByLabel("Titolo")).toHaveValue("Pasta al pomodoro E2E");
  await expect(rowWith(page, "Ingredienti", "320 g di spaghetti")).toBeVisible();
  await page.getByLabel("Titolo").fill("Pasta al pomodoro della E2E");
  await page.getByRole("button", { name: "Salva per dopo" }).click();
  await expect(page.getByText("Bozza salvata.", { exact: false })).toBeVisible();
  await expect(page.getByText("Nel catalogo la leggono tutti", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Salva nel catalogo" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Pasta al pomodoro della E2E" })).toBeVisible();
  // Source and author under the title; the original link in «Fonte e crediti», at the end.
  await expect(page.getByText("Da GialloZafferano · Autrice E2E · importata da te", { exact: true })).toBeVisible();
  await expect(page.getByText("Pubblica", { exact: true })).toBeVisible();
  const credits = page.getByRole("region", { name: "Fonte e crediti" });
  await expect(credits).toContainText("Importata da GialloZafferano, di Autrice E2E.");
  await expect(credits.getByRole("link", { name: "Apri la ricetta originale", exact: true })).toHaveAttribute("href", RECIPE);
  await expect(page.getByRole("heading", { level: 3, name: "Il sugo" })).toBeVisible();
  const recipeUrl = page.url();

  await page.goto(batchUrl);
  await expect(page.getByRole("link", { name: "Apri la ricetta: Pasta al pomodoro della E2E" })).toBeVisible();
  // The saved recipe heads «Le ultime che hai importato», as a catalog card.
  const recent = page.getByRole("region", { name: "Le ultime che hai importato" });
  await expect(recent.getByRole("listitem").first().getByRole("link", { name: "Pasta al pomodoro della E2E" })).toHaveAttribute(
    "href",
    new URL(recipeUrl).pathname,
  );

  // Everyone reads it, without an account: source and link always visible, no edit.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto(recipeUrl);
  await expect(otherPage.getByRole("heading", { level: 1, name: "Pasta al pomodoro della E2E" })).toBeVisible();
  await expect(otherPage.getByText("Da GialloZafferano · Autrice E2E", { exact: true })).toBeVisible();
  const otherCredits = otherPage.getByRole("region", { name: "Fonte e crediti" });
  await expect(otherCredits).toContainText("Importata da GialloZafferano, di Autrice E2E.");
  await expect(otherCredits.getByRole("link", { name: "Apri la ricetta originale", exact: true })).toHaveAttribute("href", RECIPE);
  await expect(otherPage.getByRole("heading", { level: 3, name: "Il sugo" })).toBeVisible();
  await expect(otherPage.getByText("Pubblica", { exact: true })).toHaveCount(0);

  // Someone else pasting the same page is sent to it.
  await signIn(otherPage, "/importa");
  await otherPage.getByLabel(FIELD).fill(RECIPE);
  await otherPage.getByRole("button", { name: "Importa", exact: true }).click();
  const notice = otherPage.getByRole("alert").filter({ hasText: "C'è già" });
  await expect(notice).toBeVisible();
  await notice.getByRole("link", { name: "apri la ricetta" }).click();
  // The notice links the recipe by its id (the 409 carries no slug): the same recipe, with or without it.
  const recipeId = new URL(recipeUrl).pathname.split("/")[2]!;
  await expect(otherPage).toHaveURL(new RegExp(`/ricette/${recipeId}(/[^/]+)?$`));
  await expect(otherPage.getByRole("heading", { level: 1, name: "Pasta al pomodoro della E2E" })).toBeVisible();
  await other.close();
});

test("many links in the same field: each line has its row, repeats and non-links included", async ({ page }) => {
  const page1 = `https://ricette.giallozafferano.it/E2E-Pasta-al-pomodoro-lotto-${Date.now()}.html`;
  await signIn(page, "/importa");
  await page.getByLabel(FIELD).fill([page1, "", "non è un link", page1, "https://www.instagram.com/ricetta"].join("\n"));
  await page.getByRole("button", { name: "Importa tutte (4)" }).click();
  await expect(page).toHaveURL(/lotto=/);
  const report = page.getByRole("region", { name: "La tua importazione" });
  // The draft first, then what could not be read in the order pasted; what is settled, under the count.
  const rows = toCheck(page).getByRole("listitem");
  await expect(rows).toHaveCount(1, { timeout: 15_000 });
  await expect(rows.getByRole("link", { name: "Controlla e salva: Pasta al pomodoro E2E" })).toBeVisible({ timeout: 15_000 });
  const failed = failures(page).getByRole("listitem");
  await expect(failed).toHaveCount(2);
  await expect(failed.nth(0)).toContainText("Questa riga non è un link");
  await expect(failed.nth(1)).toContainText("Questo sito non è ancora importabile");
  await expect(report.getByRole("listitem")).toHaveCount(1);
  await expect(report.getByRole("listitem")).toContainText("Questo link c'è già più su", { ignoreCase: true });
  await expect(report).toContainText("4 link: 1 pronta, 1 ripetuta, 1 non è un link, 1 non importabile");
});

test("microdata: a page with the recipe only in itemprop reads like a JSON-LD one", async ({ page }) => {
  const url = `https://ricette.giallozafferano.it/E2E-Frittata-microdata-${Date.now()}.html`;
  await signIn(page, "/importa");
  await page.getByLabel(FIELD).fill(url);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  await page.getByRole("link", { name: "Controlla e salva: Frittata E2E" }).click({ timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Controlla e salva" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Autore Microdata E2E/ })).toBeVisible();
  await expect(page.getByLabel("Titolo")).toHaveValue("Frittata E2E");
  await expect(rowWith(page, "Ingredienti", "40 g di parmigiano grattugiato")).toBeVisible();
});

// The fixture's og:image host is a real domain (example.it is not reserved): the browser must
// never reach it. A 1×1 PNG stands in for the source's photo.
const IMAGE_HOST = "https://img.example.it/**";
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

test("only title and image: saved as a bookmark, completed with «Scrivila tu», citing the link", async ({ page }) => {
  const url = `https://ricette.giallozafferano.it/E2E-Solo-titolo-${Date.now()}.html`;
  await page.route(IMAGE_HOST, (r) => r.fulfill({ contentType: "image/png", body: PIXEL }));
  await signIn(page, "/importa");
  await page.getByLabel(FIELD).fill(url);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  const row = failures(page).getByRole("listitem").first();
  await expect(row).toContainText("Abbiamo trovato solo titolo e foto", { timeout: 15_000 });
  await row.getByRole("button", { name: "Salva il link tra i segnalibri: Gnocchi di zucca E2E" }).click();
  await expect(row.getByLabel("Titolo del segnalibro")).toHaveValue("Gnocchi di zucca E2E");
  await row.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(row.getByText("Tra i segnalibri")).toBeVisible();

  // Among one's recipes, «Da completare»: the source's image linked, never copied.
  await page.goto("/ricette?mie=1");
  const todo = page.getByRole("region", { name: "Da completare" });
  const saved = todo.getByRole("listitem").filter({ hasText: "Gnocchi di zucca E2E" });
  await expect(saved.locator("img")).toHaveAttribute("src", "https://img.example.it/gnocchi-e2e.jpg");
  await expect(saved.getByRole("link", { name: "GialloZafferano" })).toHaveAttribute("href", url);
  // When the source stops serving it: the flat tile, never a broken image.
  await page.unroute(IMAGE_HOST);
  await page.route(IMAGE_HOST, (r) => r.abort());
  await page.reload();
  await expect(saved.getByRole("link", { name: "GialloZafferano" })).toBeVisible();
  await expect(saved.locator("img")).toHaveCount(0);
  await saved.getByRole("link", { name: "Scrivila tu: Gnocchi di zucca E2E" }).click();

  await expect(page.getByLabel("Titolo")).toHaveValue("Gnocchi di zucca E2E");
  await expect(page.getByText(/Dal segnalibro/)).toBeVisible();
  await writeRows(page, "Ingredienti", "500 g di zucca\n200 g di farina\nsalvia q.b.");
  await writeRows(page, "Procedimento", "Cuocete la zucca.\nImpastate e formate gli gnocchi.");
  await page.getByRole("button", { name: "Salva ricetta" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Gnocchi di zucca E2E" })).toBeVisible();
  // Under the title only who wrote it; the link in «Fonte e crediti», as for imports.
  await expect(page.getByText("La tua ricetta", { exact: true })).toBeVisible();
  const credits = page.getByRole("region", { name: "Fonte e crediti" });
  await expect(credits).toContainText("Scritta da te, partendo da un link che avevi salvato");
  await expect(credits.getByRole("link", { name: "Apri la pagina di partenza" })).toHaveAttribute("href", url);

  // Completed: it leaves «Da completare».
  await page.goto("/ricette?mie=1");
  await expect(page.getByRole("heading", { level: 1, name: "Boh, tutte le ricette" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Da completare" }).getByText("Gnocchi di zucca E2E")).toHaveCount(0);
});

test("a page with the recipe only in its text: read by the AI with one's own key, and the review says so", async ({ page }) => {
  const url = `https://cucina-e2e.example.com/E2E-Crostata-nel-testo-${Date.now()}.html`;
  await signIn(page, "/importa");
  await saveAiKey(page);
  await page.getByLabel(FIELD).fill(url);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  await page.getByRole("link", { name: /Controlla e salva: Crostata di mele E2E/ }).click({ timeout: 15_000 });
  const band = page.getByRole("note").filter({ hasText: "Letta dall'AI: controlla dosi e tempi con la pagina originale" });
  await expect(band).toBeVisible();
  await expect(band.getByRole("link", { name: "Apri la ricetta originale" })).toHaveAttribute("href", url);
  await expect(rowWith(page, "Ingredienti", "300 g di farina")).toBeVisible();
});

test("a site we do not read: bookmarked with a title written by hand, never opened", async ({ page }) => {
  await signIn(page, "/importa");
  await page.getByLabel(FIELD).fill(`https://www.instagram.com/ricetta-${Date.now()}`);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  const row = failures(page).getByRole("listitem").first();
  await expect(row).toContainText("Questo sito non è ancora importabile");
  await row.getByRole("button", { name: /^Salva il link/ }).click();
  await row.getByLabel("Titolo del segnalibro").fill("Torta della vicina E2E");
  await row.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(row.getByText("Tra i segnalibri")).toBeVisible();
  // The row takes the title written, and no longer offers what is done.
  await expect(row).toContainText("Torta della vicina E2E");
  await expect(row).not.toContainText("Puoi salvare il link");
  await expect(row.getByRole("button", { name: /^Salva il link/ })).toHaveCount(0);
  await page.goto("/ricette?mie=1");
  await expect(page.getByRole("region", { name: "Da completare" }).getByText("Torta della vicina E2E")).toBeVisible();
});

test("«Non la voglio»: from the review to the next one, from the list, all together, and always back", async ({ page }) => {
  const links = ["a", "b", "c"].map((x) => `https://ricette.giallozafferano.it/E2E-Pasta-al-pomodoro-scarto-${x}-${Date.now()}.html`);
  await signIn(page, "/importa");
  await page.getByLabel(FIELD).fill(links.join("\n"));
  await page.getByRole("button", { name: "Importa tutte (3)" }).click();
  const report = page.getByRole("region", { name: "La tua importazione" });
  await expect(report).toContainText("3 link: 3 pronte", { timeout: 20_000 });
  const batchUrl = page.url();
  const rows = toCheck(page).getByRole("listitem");
  const settled = report.getByRole("listitem");
  await expect(rows).toHaveCount(3);

  // With a change not saved: no question, the next draft opens, and «Annulla» gives the change back.
  await rows.nth(0).getByRole("link", { name: /^Controlla e salva/ }).click();
  await page.getByLabel("Titolo").fill("Pasta che non voglio");
  await page.getByRole("button", { name: "Non la voglio" }).click();
  const outcome = page.getByRole("status").filter({ hasText: "Scartata: «Pasta che non voglio»." });
  await expect(outcome).toBeFocused();
  await expect(page.getByLabel("Titolo")).toHaveValue("Pasta al pomodoro E2E");
  await expect(page.getByRole("heading", { name: "Ne resta un'altra da controllare" })).toBeVisible();
  await outcome.getByRole("button", { name: /^Annulla/ }).click();
  await expect(page.getByRole("heading", { name: "Ne restano altre 2 da controllare" })).toBeVisible();
  await page.getByRole("link", { name: "Aprila: Pasta che non voglio" }).click();
  await expect(page.getByLabel("Titolo")).toHaveValue("Pasta che non voglio");
  await page.getByRole("button", { name: "Non la voglio" }).click();
  await expect(outcome).toBeFocused();

  // Back on the page: put away under the count, and from there in the list again.
  await page.goto(batchUrl);
  await expect(rows).toHaveCount(2);
  await expect(settled).toContainText("Scartata · puoi rimetterla fino al");
  await settled.getByRole("button", { name: "Rimettila: Pasta che non voglio" }).click();
  await expect(rows).toHaveCount(3);
  await expect(settled).toHaveCount(0);
  // From the list, in place.
  await rows.nth(0).getByRole("button", { name: "Non la voglio: Pasta che non voglio" }).click();
  await expect(rows.nth(0)).toContainText("Scartata · puoi rimetterla fino al");
  await expect(rows.nth(0).getByRole("button", { name: "Rimettila: Pasta che non voglio" })).toBeVisible();
  await expect(report).toContainText("3 link: 2 pronte, 1 scartata");

  // The two left, after a question; «Annulla» brings back those two only.
  page.on("dialog", (d) => void d.accept());
  await report.getByRole("button", { name: "Scarta le 2 da controllare" }).click();
  await expect(report.getByText("Scartate 2 ricette.")).toBeVisible();
  await expect(report).toContainText("3 link: 3 scartate");
  await report.getByRole("button", { name: /^Annulla/ }).click();
  await expect(report).toContainText("3 link: 2 pronte, 1 scartata");
  await report.getByRole("button", { name: "Scarta le 2 da controllare" }).click();
  await expect(report).toContainText("3 link: 3 scartate");

  // On a small phone, after the last one, «Annulla» is there without scrolling.
  await page.setViewportSize({ width: 375, height: 667 });
  await settled.last().getByRole("button", { name: /^Rimettila/ }).click();
  await toCheck(page).getByRole("link", { name: /^Controlla e salva/ }).click();
  await page.getByRole("button", { name: "Non la voglio" }).click();
  await expect(page).toHaveURL(batchUrl);
  const undo = page.getByRole("button", { name: /^Annulla: rimetti / });
  await expect(undo).toBeVisible();
  // Not only inside the window: nothing, like the bar at the bottom, is over it.
  await expect.poll(() => undo.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);

  // Nothing on hold any more, and the same link can be read again.
  await page.goto("/importa");
  await expect(page.getByRole("region", { name: "Da dove si importa" })).toBeVisible();
  await expect(toCheck(page)).toHaveCount(0);
  await page.getByLabel(FIELD).fill(links[0]!);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  await expect(page.getByRole("link", { name: "Controlla e salva: Pasta al pomodoro E2E" })).toBeVisible({ timeout: 15_000 });
});
