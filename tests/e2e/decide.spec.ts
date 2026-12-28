import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";
import { addByHand, expectTaken, openOptions } from "./list.ts";

/** M4: pantry → proposals → recipe → list → cook → "Ho cucinato" (spec §4.3, §27 M4). */

async function setup(page: Page, lots: Array<[string, string | null]>) {
  await signIn(page, "/dispense");
  await page.getByLabel("Nome della dispensa").fill("Casa M4");
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  // The first pantry opens straight away and is the one the shopping uses.
  await expect(page.getByRole("heading", { level: 1, name: "Casa M4" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Aggiungi un ingrediente" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Conta per la spesa" })).toBeChecked();
  for (const [ingredient, amount] of lots) {
    await page.getByRole("combobox", { name: "Aggiungi un ingrediente" }).fill(ingredient);
    await page.getByRole("option", { name: new RegExp(`^${ingredient}`, "i") }).first().click();
    if (amount === null) await page.getByRole("radio", { name: "Ce l'ho ma non so quanto" }).check();
    else await page.getByLabel("Quantità").fill(amount);
    await page.getByRole("form", { name: "Aggiungi un ingrediente" }).getByRole("button", { name: /^Aggiungi (?!con il codice)/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: new RegExp(ingredient, "i") }).first()).toBeVisible();
  }
  await page.goto("/negozi");
  await page.getByRole("button", { name: "Usa Bottega Demo Alfa per le stime" }).click();
  await expect(page.getByRole("region", { name: "Il tuo negozio" })).toBeVisible();
}

const proposals = (page: Page) => page.getByRole("list").filter({ has: page.getByRole("link", { name: /^Cucina: / }) }).first().locator(":scope > li");

/**
 * The proposals as recipe ids, once the list is not the previous answer kept on screen
 * (`data-stale`) while the next one loads. Ids, not titles: imports from other tests and
 * earlier runs on the same database share titles («Crema al caffè in 5 minuti», …).
 */
async function proposalIds(page: Page): Promise<string[]> {
  await expect(proposals(page).first()).toBeVisible();
  await expect(page.locator("[data-stale]")).toHaveCount(0);
  return proposals(page)
    .getByRole("link", { name: /^Cucina: / })
    .evaluateAll((links) => links.map((a) => a.getAttribute("href")!.split("?")[0]!));
}

test("full journey: proposals, list with recalculation, cook mode and 'Ho cucinato' once", async ({ page }) => {
  await setup(page, [["spaghetti", "300"], ["pecorino", "100"]]);

  // Three proposals with data-driven reasons and the labelled missing cost.
  await page.goto("/scegli");
  await expect(page.getByRole("heading", { level: 1, name: "Boh, scegli tu" })).toBeVisible();
  const first = await proposalIds(page);
  expect(first.length).toBeGreaterThan(0);
  expect(first.length).toBeLessThanOrEqual(3);
  await expect(proposals(page).first().getByLabel("Perché te la proponiamo")).toBeVisible();
  await expect(proposals(page).first()).toContainText("Da spendere");

  // "Altre idee" keeps the constraints and does not repeat what was shown.
  await page.getByRole("button", { name: "Altre idee" }).click();
  await expect.poll(async () => (await proposalIds(page)).join("|")).not.toBe(first.join("|"));
  const second = await proposalIds(page);
  expect(second.filter((id) => first.includes(id))).toEqual([]);

  // Back from a recipe, the same proposals are still there (context restored).
  const opened = (await proposals(page).first().getByRole("heading", { level: 3 }).textContent())!;
  await proposals(page).first().getByRole("link", { name: /^Cucina: / }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(opened);
  await page.goBack();
  expect(await proposalIds(page)).toEqual(second);

  // Recipe → list.
  await page.goto("/ricette?q=carbonara");
  await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await page.getByRole("button", { name: "In lista" }).click();
  await page.getByRole("button", { name: "Crea la lista", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Spaghetti alla carbonara" })).toBeVisible();
  // The food is the page: its aisles are open, and what is not the shopping itself waits in «Opzioni» (spesa.md §3.6).
  await expect(page.getByRole("button", { name: /^Ricette, negozio e dispensa/ })).toBeHidden();
  await expect(page.locator('[data-aisle] h2 button[aria-expanded="true"]').first()).toBeVisible();
  await expect(page.locator('[data-aisle] h2 button[aria-expanded="false"]')).toHaveCount(0);
  const spaghetti = page.getByRole("checkbox", { name: /^Spaghetti/ });
  await expect(spaghetti).toBeVisible();
  await spaghetti.check();
  await addByHand(page, "Tovaglioli");
  await expect(page.getByRole("checkbox", { name: /^Tovaglioli/ })).toBeVisible();
  // The same field looks among what the store sells.
  await page.getByRole("combobox", { name: "Aggiungi a mano" }).fill("penne");
  await page.getByRole("listbox", { name: /^Cose di Bottega Demo Alfa/ }).getByRole("option", { name: /^Penne rigate/ }).click();
  await expect(page.getByRole("checkbox", { name: /^Penne rigate Marca Demo/ })).toBeVisible();
  await page.reload();
  await expectTaken(page, /^Spaghetti/);

  // Fewer people: preview first, then apply; the manual row and the tick stay.
  await openOptions(page, "Ricette, negozio e dispensa");
  await page.getByRole("button", { name: "Persone per Spaghetti alla carbonara: meno" }).click();
  await page.getByRole("button", { name: "Persone per Spaghetti alla carbonara: meno" }).click();
  await page.getByRole("button", { name: "Vedi cosa cambia" }).click();
  await expect(page.getByRole("heading", { name: "Ecco cosa cambia" })).toBeVisible();
  await page.getByRole("button", { name: "Aggiorna la lista" }).click();
  await expect(page.getByRole("heading", { name: "Ecco cosa cambia" })).toBeHidden();
  await expect(page.getByLabel("Persone per Spaghetti alla carbonara", { exact: true })).toHaveValue("2");
  await expect(page.getByRole("checkbox", { name: /^Tovaglioli/ })).toBeVisible();

  // Cook mode: one step at a time, keyboard, then the explicit "Ho cucinato".
  await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await page.getByRole("link", { name: "Cucina passo passo" }).click();
  await expect(page.getByRole("heading", { name: /^Passo 1 di \d+/ })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { name: /^Passo 2 di/ })).toBeVisible();
  const steps = page.getByRole("navigation", { name: "Passaggi" }).getByRole("button");
  await steps.last().click();
  await page.getByRole("button", { name: "Ho finito" }).click();
  await expect(page.getByRole("heading", { name: "Com'è andata?" })).toBeVisible();
  // The card takes the place of the steps.
  await expect(page.getByRole("navigation", { name: "Passaggi" })).toHaveCount(0);

  // AC-46: finishing the steps did not touch the pantry.
  const pantryUrl = await page.evaluate(async () => {
    const r = await fetch("/api/v1/pantries");
    const { items } = (await r.json()) as { items: Array<{ id: string }> };
    return `/api/v1/pantries/${items[0]!.id}`;
  });
  const before = await page.evaluate(async (u) => (await (await fetch(u)).json()).lots, pantryUrl);

  await page.getByRole("button", { name: "Rifarei", exact: true }).click();
  await page.getByLabel(/Togli gli ingredienti usati/).check();
  const amount = page.getByLabel(/Quanto togli di spaghetti/);
  await expect(amount).toHaveValue(/\d/);
  await page.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Buon appetito!" })).toBeVisible();

  const after = await page.evaluate(async (u) => (await (await fetch(u)).json()).lots, pantryUrl);
  expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));

  await page.goto("/storico");
  const record = page.getByRole("listitem").filter({ hasText: "Spaghetti alla carbonara" });
  await expect(record).toHaveCount(1);
  await expect(record.getByRole("button", { name: "Rifarei", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(record).toContainText("Tolto dalla dispensa");
  // The mouse stays on the answer just given: its words are as readable as without it.
  const chosen = record.getByRole("button", { name: "Rifarei", exact: true });
  const colours = () =>
    chosen.evaluate(async (el) => {
      await new Promise(requestAnimationFrame);
      await Promise.all(el.getAnimations().map((a) => a.finished));
      const { color, backgroundColor } = getComputedStyle(el);
      return { color, backgroundColor };
    });
  const away = await colours();
  await chosen.hover();
  expect(await colours()).toEqual(away);

  // One title for the day, whatever was cooked in it; the rest is behind the «⋯».
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Oggi"]);
  const more = record.getByRole("button", { name: "Altro, Spaghetti alla carbonara" });
  await more.click();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await more.click();
  await page.getByRole("menuitem", { name: "Aggiungi una nota" }).click();
  const note = record.getByLabel("Nota privata");
  await expect(note).toBeFocused();
  await note.fill("Più pepe");
  await record.getByRole("button", { name: "Salva" }).click();
  await expect(record.getByText("«Più pepe»")).toBeVisible();
  await expect(more).toBeFocused();

  // «Togli» asks first; the last one leaves the empty page.
  await more.click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("menuitem", { name: "Togli" }).click();
  await expect(page.getByText("Ancora niente qui")).toBeVisible();
});

test("history: what follows a recipe's name is as far from it on one line as on two", async ({ page }) => {
  await signIn(page);
  await page.evaluate(async () => {
    const get = async (path: string) => (await fetch(`/api/v1${path}`)).json();
    const { items } = (await get("/recipes?limit=40")) as { items: Array<{ id: string; title: string }> };
    const { shownVersion } = (await get(`/recipes/${items.find((r) => r.title === "Spaghetti alla carbonara")!.id}`)) as { shownVersion: { id: string } };
    const body = { operationId: crypto.randomUUID(), recipeVersionId: shownVersion.id, servings: 2, feedback: null, note: null };
    const res = await fetch("/api/v1/cooking-records", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(await res.text());
  });
  await page.goto("/storico");
  const record = page.getByRole("listitem").filter({ hasText: "Spaghetti alla carbonara" });
  await expect(record).toBeVisible();
  // The words themselves, not the box around them: a box taller than its words is the gap to catch.
  const at = async (width: number) => {
    await page.setViewportSize({ width, height: 800 });
    return record.evaluate((row) => {
      const words = document.createRange();
      words.selectNodeContents(row.querySelector("h3 a")!);
      const servings = [...row.querySelectorAll("p")].find((p) => p.textContent === "Per 2")!;
      const lines = new Set([...words.getClientRects()].map((r) => Math.round(r.top))).size;
      return { lines, gap: Math.round(servings.getBoundingClientRect().top - words.getBoundingClientRect().bottom) };
    });
  };
  const wide = await at(1280);
  const narrow = await at(320);
  expect([wide.lines, narrow.lines]).toEqual([1, 2]);
  expect(narrow.gap).toBe(wide.gap);
});

test("a guest finds proposals, cooks and finishes without saving anything", async ({ page }) => {
  await page.goto("/scegli");
  await proposalIds(page);
  // No pantry for guests: the filter says why, with the sign-in next to it.
  await page.getByRole("button", { name: "Dispensa: con un account" }).click();
  await expect(page.getByText(/serve un account/).first()).toBeVisible();

  await page.goto("/ricette?q=carbonara");
  await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await expect(page.getByRole("button", { name: "In lista" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Lista della spesa e preferiti" })).toBeVisible();
  await page.getByRole("link", { name: "Cucina passo passo" }).click();
  const steps = page.getByRole("navigation", { name: "Passaggi" }).getByRole("button");
  await steps.last().click();
  await page.getByRole("button", { name: "Ho finito" }).click();
  await expect(page.getByRole("heading", { name: "Buon appetito!" })).toBeVisible();
  await expect(page.getByText("Ricetta finita: da ospite non salviamo niente.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Salva", exact: true })).toHaveCount(0);
});

test("AC-29: with zero extras, strict proposals need nothing to buy or confirm", async ({ page }) => {
  await setup(page, [["spaghetti", "500"], ["guanciale", null]]);
  await page.goto("/scegli");
  await page.getByRole("button", { name: /^Da comprare: / }).click();
  await page.getByRole("button", { name: "Nessuno", exact: true }).click();
  await expect(page.getByRole("button", { name: "Nessuno", exact: true })).toHaveAttribute("aria-pressed", "true");
  // Either nothing passes, or what passes has nothing to buy or to confirm.
  await expect(page.getByText(/Nessuna ricetta rispetta|Hai tutto in dispensa|Forse vanno bene/).first()).toBeVisible();
  const strict = proposals(page);
  const count = await page.getByRole("link", { name: /^Cucina: / }).count();
  if (count > 0 && (await page.getByRole("heading", { name: "Forse vanno bene" }).count()) === 0) {
    for (const card of await strict.all()) await expect(card).not.toContainText(/da comprare|da confermare/);
  }
  const indicative = page.getByRole("region", { name: "Forse vanno bene" });
  if (await indicative.count()) await expect(indicative.getByLabel("Cosa non possiamo verificare").first()).toBeVisible();
});

test("AC-31: Sorprendimi keeps the filters, does not repeat within a round and never runs out", async ({ page }) => {
  await page.goto("/scegli?preset=zero-sbatti");
  const restarted = page.getByText("Le hai viste tutte: ricominciamo il giro.");
  const onlyOnes = page.getByText("Sono le uniche compatibili con questi filtri.");
  let seen = new Set<string>();
  let previous: string[] = [];
  let rounds = 0;
  for (let i = 0; i < 14; i++) {
    // Never a dead end: there are always cards, and no «Ricomincia».
    await expect(page.getByRole("link", { name: /^Cucina: / }).first()).toBeVisible();
    await expect(page.locator("[data-stale]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Ricomincia" })).toHaveCount(0);
    // One atomic read of the cards: link (the recipe id), and "category · time · difficulty".
    const cards = await proposals(page).evaluateAll((lis) => lis.map((li) => [li.querySelector("a")?.getAttribute("href") ?? "", li.querySelector("p")?.textContent ?? ""]));
    const ids = cards.map(([href]) => href!.split("?")[0]!);
    const only = await onlyOnes.isVisible();
    const restartedNow = await restarted.isVisible();
    if (restartedNow) {
      // A new round: what was left of the old one, then the start of the new one.
      rounds++;
      seen = new Set(ids);
    } else {
      for (const id of ids) expect(seen.has(id), `${id} proposed twice in a round`).toBe(false);
      for (const id of ids) seen.add(id);
    }
    // Every page differs from the one before, unless there are no others. Inside a round no
    // card comes back; a page that starts a new round may keep some when the pool is small.
    if (!only) {
      expect([...ids].sort().join()).not.toBe([...previous].sort().join());
      if (!restartedNow) for (const id of ids) expect(previous).not.toContain(id);
    }
    previous = ids;
    for (const [, meta] of cards) {
      // Zero sbatti: every card is easy and within 30 minutes.
      expect(meta).not.toMatch(/\d+ h/);
      expect(Number(/(\d+) min/.exec(meta!)?.[1] ?? "999")).toBeLessThanOrEqual(30);
      expect(meta).toMatch(/Facilissima|Facile/);
    }
    if (only) break;
    await Promise.all([page.waitForResponse((r) => r.url().endsWith("/recipe-search")), page.getByRole("button", { name: "Non lo so, sorprendimi" }).click()]);
    await expect(page.getByRole("heading", { name: /Sorpresa!/ })).toBeVisible();
  }
  expect(rounds + Number(await onlyOnes.isVisible())).toBeGreaterThan(0);
});

test("AC-45: a timer is an end instant and survives a hidden tab and a reload", async ({ page }) => {
  await page.clock.install();
  await page.goto("/ricette?q=carbonara");
  await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await page.getByRole("link", { name: "Cucina passo passo" }).click();
  // The first step has nothing to wait for: no clock until it is asked for.
  await expect(page.getByRole("heading", { name: /Passo 1 di/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Timer del passo" })).toHaveCount(0);
  await page.getByRole("button", { name: "Aggiungi un timer" }).click();
  // The step's own clock: minutes, «Avvia», then the numbers (over a bar on this screen, in a round face on a phone).
  await page.getByLabel(/inuti per il timer del passo/).fill("1");
  await page.getByRole("button", { name: "Avvia" }).click();
  const clock = page.getByRole("region", { name: "Timer del passo" });
  await expect(clock).toContainText(/1:00|0:5\d/);
  await expect(clock.getByRole("button", { name: "Pausa" })).toBeVisible();

  // The page does not tick while hidden: the remaining time is rebuilt from the clock.
  await page.clock.fastForward("00:40");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(clock).toContainText(/0:2\d/);

  await page.reload();
  await expect(page.getByRole("region", { name: "Timer del passo" })).toContainText(/0:[12]\d/);
  await page.clock.fastForward("00:30");
  await expect(page.getByRole("alert").filter({ hasText: "finito" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Timer del passo" })).toContainText("Finito!");

  // «Azzera» takes the clock back to the start; on another step the running timer stays listed.
  await page.getByRole("region", { name: "Timer del passo" }).getByRole("button", { name: "Azzera" }).click();
  await expect(page.getByRole("button", { name: "Avvia" })).toBeVisible();
  await page.getByLabel(/inuti per il timer del passo/).fill("2");
  await page.getByRole("button", { name: "Avvia" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("region", { name: "Altri timer" })).toContainText("Passo 1");
});

test.describe("mobile viewport", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("proposals → recipe → list → tick, without horizontal scrolling", async ({ page }) => {
    await setup(page, [["spaghetti", "200"]]);
    await page.goto("/scegli");
    await proposalIds(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.goto("/ricette?q=carbonara");
    await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
    await page.getByRole("button", { name: "In lista" }).click();
    await page.getByRole("button", { name: "Crea la lista", exact: true }).click();
    const row = page.getByRole("checkbox", { name: /^Spaghetti/ });
    await row.check();
    await expect(row).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.goto("/liste");
    await expect(page.getByText(/^1 di \d+ presi$/)).toBeVisible();
  });
});

test("on a phone the first proposal shows without scrolling (28/12)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/scegli");
  const first = page.getByRole("link", { name: /^Cucina: / }).first();
  await expect(first).toBeVisible();
  const title = (await page.getByRole("heading", { level: 3 }).first().boundingBox())!;
  expect(title.y + title.height).toBeLessThan(740);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
