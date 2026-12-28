import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { addByHand, expectTaken } from "./list.ts";

/**
 * Shared houses (docs/algoritmi/condivisione.md): two accounts share a house.
 * Anna creates it and an invite; Bruno opens the link as a visitor, signs in,
 * finds the invite again and joins. A list «Per Casa» is seen by both, a tick
 * says who made it and reaches the other within the 4 s poll, and a tick made
 * offline that somebody changed meanwhile is reported, not lost in silence.
 * A third account gets the same 404 as for a list that does not exist.
 */

const HOUSE_URL = /\/casa\/[0-9a-f-]{36}$/;
const LIST_URL = /\/liste\/[0-9a-f-]{36}$/;

async function person(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  return ctx.newPage();
}

test("two accounts share a house: invite, join, one list, ticks with names", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const house = `Casa E2E ${Date.now()}`;

  // Anna creates the house and a one-use link.
  const anna = await person(browser, baseURL);
  await signIn(anna, "/casa");
  await expect(anna.getByRole("heading", { level: 2, name: "Crea la tua prima casa" })).toBeVisible();
  await anna.getByLabel("Nome della casa").fill(house);
  await anna.getByLabel("Il tuo nome in casa").fill("Anna");
  await anna.getByRole("button", { name: "Crea la casa" }).click();
  await expect(anna).toHaveURL(HOUSE_URL);
  await expect(anna.getByRole("heading", { level: 1, name: house })).toBeVisible();
  await anna.getByRole("button", { name: "Crea il link" }).click();
  const link = (await anna.getByText(/\/casa\/invito#[A-Za-z0-9_-]{22,}$/).textContent())!.trim();
  await expect(anna.getByRole("heading", { name: "Link ancora validi" })).toBeVisible();
  await expect(anna.getByText("1 uso rimasto")).toBeVisible();

  // Bruno opens it without an account: the token leaves the address bar, the page asks to sign in.
  const bruno = await person(browser, baseURL);
  await bruno.goto(link);
  await expect(bruno).toHaveURL(/\/casa\/invito$/);
  await expect(bruno.getByRole("heading", { level: 1, name: `Entra in «${house}»` })).toBeVisible();
  await expect(bruno.getByText("Anna ti invita a condividere la casa.")).toBeVisible();
  await expect(bruno.getByRole("heading", { name: "Per entrare serve un account" })).toBeVisible();
  // After signing in, in the same tab, the invite is found again.
  await signIn(bruno, "/casa/invito");
  await bruno.getByLabel("Il tuo nome in casa").fill("Bruno");
  await bruno.getByRole("button", { name: "Entra nella casa" }).click();
  await expect(bruno).toHaveURL(HOUSE_URL);
  const members = bruno.getByRole("region", { name: "Chi c'è" });
  await expect(members.getByText("Bruno (tu)")).toBeVisible();
  await expect(members.getByText(/con il link di Anna/)).toBeVisible();
  // A member sees an explanation, not the admin controls.
  await expect(bruno.getByRole("button", { name: /^Altro, / })).toHaveCount(0);
  await expect(bruno.getByRole("button", { name: "Elimina la casa" })).toHaveCount(0);
  await expect(bruno.getByText(/I link d'invito li crea chi amministra la casa/)).toBeVisible();

  // The house has no pantry yet: its page makes it, and «Boh, dispensa» then opens there.
  const houseUrl = bruno.url();
  await bruno.getByRole("link", { name: "Dispensa di casa" }).click();
  await expect(bruno.getByText(`${house} non ha ancora una dispensa`)).toBeVisible();
  await bruno.getByLabel("Nome della dispensa").fill("Cucina");
  await bruno.getByRole("button", { name: "Crea la dispensa" }).click();
  await expect(bruno).toHaveURL(/\/dispense\/[0-9a-f-]{36}$/);
  await expect(bruno.getByRole("heading", { level: 1, name: /^Boh, dispensa ?: Cucina$/ })).toBeFocused();
  // One of his own too: the choice says which is which, and the house's page leads to the house's.
  const menu = bruno.getByRole("button", { name: "Altre azioni sulla dispensa" });
  await menu.click();
  await bruno.getByRole("menuitem", { name: "Nuova dispensa" }).click();
  await bruno.getByLabel("Nome della dispensa").fill("Casa");
  await expect(bruno.getByRole("radiogroup", { name: "Di chi è" }).getByRole("radio", { name: "Mia" })).toBeChecked();
  await bruno.getByRole("button", { name: "Crea la dispensa" }).click();
  const pantries = bruno.getByRole("navigation", { name: "Dispense" });
  await expect(pantries.getByRole("link", { name: "La mia" })).toHaveAttribute("aria-current", "page");
  // Always one row: on a phone the choice and its menu share the edges of the block under them, with room the menu follows the choice.
  const edges = async (l: Locator) => {
    const b = (await l.boundingBox())!;
    return [Math.round(b.x), Math.round(b.x + b.width)];
  };
  const before = bruno.viewportSize()!;
  for (const width of [320, 390]) {
    await bruno.setViewportSize({ width, height: 800 });
    const [left, right] = await edges(bruno.locator(".brand-surface", { has: bruno.getByRole("form", { name: "Aggiungi un ingrediente" }) }));
    expect((await edges(pantries))[0]).toBe(left);
    expect((await edges(menu))[1]).toBe(right);
  }
  for (const width of [700, 1440]) {
    await bruno.setViewportSize({ width, height: 800 });
    const [choice, button] = [(await pantries.boundingBox())!, (await menu.boundingBox())!];
    expect(button.x).toBeGreaterThan(choice.x + choice.width);
    expect(button.y).toBeLessThan(choice.y + choice.height);
  }
  await bruno.setViewportSize(before);
  await bruno.goto(houseUrl);
  // On a phone the house's three places are on one row, all the same size, with their whole word (28/12).
  await bruno.setViewportSize({ width: 360, height: 800 });
  const places = [];
  for (const name of ["Liste di casa", "Dispensa di casa", "Calendario di casa"]) {
    const link = bruno.getByRole("link", { name, exact: true });
    expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const box = (await link.boundingBox())!;
    places.push([Math.round(box.y), Math.round(box.width), Math.round(box.height)]);
  }
  expect(new Set(places.map(String)).size).toBe(1);
  await bruno.setViewportSize(before);
  await bruno.getByRole("link", { name: "Dispensa di casa" }).click();
  await expect(pantries.getByRole("link", { name: house })).toHaveAttribute("aria-current", "page");
  // «Indietro» goes back to the house, not into the page that only opens a pantry.
  await bruno.goBack();
  await expect(bruno).toHaveURL(houseUrl);

  // The used link is gone from Anna's list.
  await anna.reload();
  await expect(anna.getByRole("heading", { name: "Link ancora validi" })).toHaveCount(0);

  // Anna makes a list for the house from a recipe, and adds a row by hand.
  await anna.goto("/ricette?q=carbonara");
  await anna.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await anna.getByRole("button", { name: "In lista" }).click();
  await anna.getByRole("radiogroup", { name: "Per chi" }).getByRole("radio", { name: house }).check();
  await anna.getByRole("button", { name: "Crea la lista", exact: true }).click();
  await expect(anna).toHaveURL(LIST_URL);
  const listUrl = anna.url();
  await expect(anna.getByText(`Lista di ${house}`, { exact: false })).toBeVisible();
  await addByHand(anna, "Tovaglioli");
  await expect(anna.getByRole("checkbox", { name: /^Tovaglioli/ })).toBeVisible();

  // Bruno finds it under «Casa …» in his lists, with who added the row.
  await bruno.goto("/liste");
  await bruno.getByRole("group", { name: "Di chi sono le liste" }).getByRole("button", { name: house }).click();
  await bruno.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await expect(bruno).toHaveURL(listUrl);
  await bruno.getByRole("button", { name: "Dettagli di Tovaglioli" }).click();
  await expect(bruno.getByText("aggiunta a mano da Anna")).toBeVisible();
  await bruno.getByRole("button", { name: "Dettagli di Tovaglioli" }).click();

  // Bruno ticks it; Anna sees the tick and its author without reloading (4 s poll).
  await bruno.getByRole("checkbox", { name: /^Tovaglioli/ }).check();
  await expect(bruno.getByText(/^spuntata da Bruno alle \d\d:\d\d$/)).toBeVisible();
  await expectTaken(anna, /^Tovaglioli/);
  await expect(anna.getByText(/^spuntata da Bruno alle \d\d:\d\d$/)).toBeVisible();

  // Offline, Bruno ticks the spaghetti; meanwhile Anna ticks and unticks them. Back online,
  // Bruno's queued tick is not applied, and his page says what happened.
  await bruno.context().setOffline(true);
  await bruno.getByRole("checkbox", { name: /^Spaghetti/ }).check();
  await expect(bruno.getByText("non ancora salvata")).toBeVisible();
  const annaSpaghetti = anna.getByRole("checkbox", { name: /^Spaghetti/ });
  await annaSpaghetti.check();
  await expect(anna.getByText(/^spuntata da Anna alle/)).toBeVisible();
  await annaSpaghetti.uncheck();
  await expect(anna.getByText("spunta tolta da Anna")).toBeVisible();
  await bruno.context().setOffline(false);
  const conflict = bruno.getByRole("alert").filter({ hasText: "Mentre eri senza rete" });
  await expect(conflict).toContainText("Anna ha tolto la spunta a «Spaghetti");
  await expect(bruno.getByRole("checkbox", { name: /^Spaghetti/ })).not.toBeChecked();
  // He can still put his tick back: online, the last tick wins.
  await conflict.getByRole("button", { name: "Spunta di nuovo" }).click();
  await expectTaken(bruno, /^Spaghetti/);
  await expectTaken(anna, /^Spaghetti/);

  // Someone outside the house gets the same answer as for a list that does not exist.
  const carla = await person(browser, baseURL);
  await signIn(carla, "/liste");
  await carla.goto(new URL(listUrl).pathname);
  await expect(carla.getByRole("heading", { level: 1, name: "Pagina non trovata" })).toBeVisible();

  for (const p of [anna, bruno, carla]) await p.context().close();
});
