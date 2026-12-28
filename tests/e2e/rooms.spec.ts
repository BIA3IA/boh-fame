import { type Browser, devices, expect, type Page, test } from "@playwright/test";
import { watchPageWidth } from "./layout.ts";

/**
 * M5: group rooms (spec §14, §27 M5). Three separate browsers (three guest
 * sessions, no accounts) reach a decision by voting, and play the wheel where
 * every browser lands on the same server-drawn winner. One of them is a phone.
 */

const ROOM_URL = /\/gruppi\/[0-9a-f-]{36}$/;

async function person(browser: Browser, baseURL: string | undefined, mobile = false): Promise<Page> {
  const ctx = await browser.newContext(mobile ? { ...devices["Pixel 7"], baseURL, colorScheme: "light" } : { baseURL, viewport: { width: 1280, height: 900 } });
  return ctx.newPage();
}

async function createRoom(page: Page, name: string, mode: "vote" | "wheel"): Promise<string> {
  await page.goto(mode === "wheel" ? "/gruppi?modo=ruota" : "/gruppi");
  await page.getByLabel("Il tuo nome").fill(name);
  await page.getByRole("button", { name: mode === "wheel" ? "Crea la ruota" : "Crea la stanza" }).click();
  await expect(page).toHaveURL(ROOM_URL);
  const link = await page.getByLabel("Link d'invito").inputValue();
  expect(link).toMatch(/\/invito#[A-Za-z0-9_-]{32}$/);
  return link;
}

async function join(page: Page, link: string, name: string) {
  await page.goto(link);
  // The token leaves the address bar at once.
  await expect(page).toHaveURL(/\/invito$/);
  await page.getByLabel("Il tuo nome").fill(name);
  await page.getByRole("button", { name: "Entra nella stanza" }).click();
  await expect(page).toHaveURL(ROOM_URL);
}

async function vote(page: Page, values: Array<"Sì" | "Forse" | "No">) {
  const ballots = page.getByRole("group", { name: /^Il tuo voto per/ });
  await expect(ballots).toHaveCount(values.length);
  for (const [i, value] of values.entries()) {
    await ballots.nth(i).getByRole("radio", { name: value, exact: true }).check();
    await expect(page.getByText("Voto salvato")).toHaveCount(i + 1);
  }
}

test("three people vote, agree and share one list", async ({ browser, baseURL }) => {
  const anna = await person(browser, baseURL);
  const bruno = await person(browser, baseURL, true);
  const carla = await person(browser, baseURL);

  const link = await createRoom(anna, "Anna", "vote");
  await join(bruno, link, "Bruno");
  await join(carla, link, "Carla");
  await expect(bruno.getByRole("heading", { name: "Si sta preparando il voto" })).toBeVisible();

  // Guests are never hosts: no invite panel, no settings.
  await expect(bruno.getByRole("heading", { name: "Invita gli altri" })).toHaveCount(0);

  // The host picks three dishes and starts the vote; everyone sees it by polling.
  const options = anna.getByRole("list", { name: "Ricette proposte" }).getByRole("button");
  for (const i of [0, 1, 2]) await options.nth(i).click();
  await expect(anna.getByText("3 ricette scelte")).toBeVisible();
  await anna.getByRole("button", { name: "Avvia il voto" }).click();
  for (const p of [anna, bruno, carla]) await expect(p.getByRole("heading", { name: "Vota ogni piatto" })).toBeVisible({ timeout: 15_000 });

  // Independent votes: the first dish is a yes for all, the others split.
  await vote(anna, ["Sì", "Forse", "No"]);
  await vote(bruno, ["Sì", "Sì", "Forse"]);
  await expect(anna.getByText("I risultati arrivano quando hanno votato tutti.")).toBeVisible();
  await vote(carla, ["Sì", "No", "Sì"]);

  for (const p of [anna, bruno, carla]) await expect(p.getByRole("heading", { name: "Ecco com'è andata" })).toBeVisible({ timeout: 15_000 });
  // How it went comes before the ballots (28/12).
  const results = (await anna.getByRole("heading", { name: "Ecco com'è andata" }).boundingBox())!;
  const ballots = (await anna.getByRole("heading", { name: "Vota ogni piatto" }).boundingBox())!;
  expect(results.y).toBeLessThan(ballots.y);
  await expect(anna.getByText("Accordo unanime", { exact: true })).toHaveCount(1);
  await expect(anna.getByText("Non condivisa da tutti", { exact: true })).toHaveCount(2);
  // Only the host chooses, and only a dish with no "No".
  await expect(bruno.getByRole("button", { name: "Scegli questa" })).toHaveCount(0);
  await expect(anna.getByRole("button", { name: "Scegli questa" })).toHaveCount(1);

  await anna.getByRole("button", { name: "Scegli questa" }).click();
  await expect(anna.getByText("Si mangia")).toBeVisible();
  const winner = (await anna.locator("#chosen-title").textContent())!.trim();
  for (const p of [bruno, carla]) await expect(p.locator("#chosen-title")).toHaveText(winner, { timeout: 15_000 });

  // The shared list: a guest ticks a row, the host sees it.
  await bruno.getByRole("link", { name: "Apri la lista" }).first().click();
  await expect(bruno.getByRole("heading", { level: 1, name: "La spesa di tutti" })).toBeVisible();
  await bruno.getByRole("checkbox").first().check();
  await expect(bruno.getByRole("checkbox").first()).toBeChecked();
  await anna.getByRole("link", { name: "Apri la lista" }).first().click();
  await expect(anna.getByRole("checkbox").first()).toBeChecked({ timeout: 15_000 });
});

test("three people play the wheel and all land on the same dish", async ({ browser, baseURL }) => {
  // Two real spins (5.2 s of animation each, then the other browsers' polling) and four
  // browsers: 23–27 s on an idle machine, so the default 30 s left no room for a busy one.
  test.setTimeout(60_000);
  const host = await person(browser, baseURL, true);
  const dario = await person(browser, baseURL);
  const elena = await person(browser, baseURL);

  const link = await createRoom(host, "Carla", "wheel");
  await join(dario, link, "Dario");
  await join(elena, link, "Elena");

  // One dish each: a catalog recipe or a few words.
  await host.getByLabel("Cerca tra le ricette").fill("carbonara");
  await host.getByRole("list", { name: "Ricette trovate" }).getByRole("button", { name: /carbonara/i }).first().click();
  await expect(host.getByText("Il tuo piatto")).toBeVisible();
  await dario.getByRole("radio", { name: "Lo scrivo io" }).check();
  await dario.getByLabel("Il piatto").fill("Sushi da asporto");
  await dario.getByRole("button", { name: "Metti sulla ruota" }).click();
  await elena.getByRole("radio", { name: "Lo scrivo io" }).check();
  await elena.getByLabel("Il piatto").fill("Pizza margherita");
  await elena.getByRole("button", { name: "Metti sulla ruota" }).click();
  await expect(host.getByRole("list", { name: "Piatti sulla ruota" }).getByText("Pizza margherita")).toBeVisible({ timeout: 15_000 });

  // Only the host spins.
  await expect(dario.getByRole("button", { name: "Gira la ruota" })).toHaveCount(0);
  const hostWidth = await watchPageWidth(host);
  await host.getByRole("button", { name: "Gira la ruota" }).click();

  const winners: string[] = [];
  for (const p of [host, dario, elena]) {
    await expect(p.getByText("Ha deciso la ruota", { exact: true })).toBeVisible({ timeout: 20_000 });
    winners.push((await p.locator("#winner-title").textContent())!.trim());
  }
  expect(new Set(winners).size).toBe(1);
  // The host is on a phone: had the disc widened the page, it would zoom out and the taps below would miss.
  const { scrollWidth, screenWidth } = await hostWidth.widest();
  expect(scrollWidth, "the wheel widened the host's page").toBeLessThanOrEqual(screenWidth);
  expect(["Spaghetti alla carbonara", "Sushi da asporto", "Pizza margherita"]).toContain(winners[0]);

  // A late arrival sees the result without the show, and the re-spin is the host's alone.
  const late = await person(browser, baseURL);
  await join(late, link, "Franco");
  await expect(late.locator("#winner-title")).toHaveText(winners[0]!, { timeout: 5_000 });
  await expect(late.getByRole("button", { name: "Rigira" })).toHaveCount(0);

  await expect(host.getByRole("complementary", { name: "La stanza" }).getByText("Franco")).toBeVisible({ timeout: 15_000 });
  await host.getByRole("button", { name: "Rigira" }).click();
  await host.getByRole("button", { name: "Sì, gira" }).click(); // Franco has no dish yet
  for (const p of [host, dario]) await expect(p.getByRole("heading", { name: "I giri" })).toBeVisible({ timeout: 20_000 });
  await expect(dario.getByRole("heading", { name: "I giri" }).locator("..").getByRole("listitem")).toHaveCount(2, { timeout: 20_000 });
});
