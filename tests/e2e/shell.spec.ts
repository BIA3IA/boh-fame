import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];

test.describe("AC-01 responsive home without login", () => {
  for (const vp of VIEWPORTS) {
    test(`usable at ${vp.width}px`, async ({ page }) => {
      await page.setViewportSize(vp);
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1, name: /Cosa mangiamo/ })).toBeVisible();
      const cta = page.getByRole("link", { name: "Troviamo qualcosa" });
      await expect(cta).toBeVisible();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "no horizontal scrolling").toBeLessThanOrEqual(0);

      await expect(page.getByRole("note")).toContainText("Modalità demo");
    });
  }
});

// docs/decisions.md, «La barra in alto divisa per quello che vuoi fare».
test.describe("header sections", () => {
  // The bar changes at 900 px (it appears) and 1024 px (the icons join it).
  for (const width of [900, 1023, 1024, 1280]) {
    test(`the five sections and their panels fit at ${width}px, a wider font too`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const nav = page.getByRole("navigation", { name: "Principale", exact: true });
      const account = page.getByRole("button", { name: "Account" });
      for (const wide of [false, true]) {
        // About what a wide fallback (Verdana, DejaVu Sans) adds to these labels.
        // Set from script: the site's CSP refuses an added <style>.
        if (wide) await nav.evaluate((el) => [el, ...el.querySelectorAll<HTMLElement>("a, button")].forEach((e) => ((e as HTMLElement).style.letterSpacing = "0.08em")));
        const sections = nav.locator(":scope > a, :scope > div > button");
        await expect(sections).toHaveText(["Decidi", "Ricette", "Calendario", "Spesa", "Casa"]);
        const boxes = await sections.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
        expect(new Set(boxes.map((b) => Math.round(b.y))).size).toBe(1);
        for (const b of boxes) expect(b.height).toBeLessThan(50);
        expect(boxes.at(-1)!.right).toBeLessThanOrEqual((await account.boundingBox())!.x);
        for (const name of ["Decidi", "Ricette", "Calendario", "Spesa"]) {
          const button = nav.getByRole("button", { name });
          await button.click();
          const panel = (await nav.getByRole("list").boundingBox())!;
          expect(panel.x + panel.width).toBeLessThanOrEqual(width);
          expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
          await page.keyboard.press("Escape");
          await expect(button).toBeFocused();
          await expect(nav.getByRole("list")).toHaveCount(0);
        }
      }
    });
  }

  for (const width of [320, 390, 768, 899]) {
    test(`at ${width}px the same sections are in the Menu, down to the last one`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.goto("/");
      await expect(page.getByRole("navigation", { name: "Principale", exact: true })).toBeHidden();
      const menu = page.getByRole("navigation", { name: "Sezioni", exact: true });
      await menu.getByRole("button", { name: "Menu" }).click();
      for (const name of ["Decidi", "Ricette", "Calendario", "Spesa", "Casa"]) await expect(menu.getByRole("list", { name })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await menu.getByRole("link", { name: /Boh, casa/ }).click();
      await expect(page).toHaveURL(/\/casa$/);
      await expect(menu.getByRole("list")).toHaveCount(0);
    });
  }
});

// docs/decisions.md, «Via la barra in basso dal telefono».
test.describe("the phone's menu, the only navigation there", () => {
  for (const width of [360, 390]) {
    test(`shows the whole site at once at ${width}px, one line and a full target each`, async ({ page }) => {
      // Android Chrome with its own bar on a common phone; the demo banner takes a part of it.
      await page.setViewportSize({ width, height: 730 });
      await page.goto("/dispense");
      await page.evaluate(() => document.fonts.ready);
      const menu = page.getByRole("navigation", { name: "Sezioni", exact: true });
      await menu.getByRole("button", { name: "Menu" }).click();
      const links = menu.getByRole("link");
      await expect(links).toHaveCount(12);
      for (const box of await links.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))) {
        expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
        // Two lines would be taller.
        expect(box.height).toBeLessThan(50);
        expect(box.bottom).toBeLessThanOrEqual(730);
      }
      const panel = links.first().locator("xpath=ancestor::div[2]");
      expect(await panel.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
      await expect(menu.getByRole("link", { name: /Boh, dispensa/ })).toHaveAttribute("aria-current", "page");
    });
  }
});

test.describe("AC-02 routing", () => {
  test("direct load of a nested route, 404, and back navigation", async ({ page }) => {
    await page.goto("/dispense");
    await expect(page.getByRole("heading", { name: "Boh, dispensa" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Boh, dispensa" })).toBeVisible();

    await page.goto("/non-esiste/davvero");
    await expect(page.getByRole("heading", { name: "Pagina non trovata" })).toBeVisible();

    await page.goto("/negozi");
    await page.getByRole("link", { name: "Privacy", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Boh, privacy" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/negozi$/);
    await expect(page.getByRole("heading", { name: "Dove fai la spesa?" })).toBeVisible();
  });
});

test.describe("session and isolation (spec §23.1, AC-49)", () => {
  test("the session is an HttpOnly cookie; a guest or another account cannot open the pantry", async ({ page, browser }) => {
    await signIn(page, "/dispense");
    await page.getByLabel("Nome della dispensa").fill("Casa in montagna");
    await page.getByRole("button", { name: "Crea la dispensa" }).click();
    await expect(page.getByRole("heading", { name: "Casa in montagna" })).toBeVisible();

    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === "bohfame_session");
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe("Lax");
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(session!.value);

    const url = page.url();
    expect(url).toMatch(/\/dispense\/[0-9a-f-]+$/);

    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await otherPage.goto(url);
    await expect(otherPage.getByRole("heading", { name: "Le dispense sono per chi ha un account" })).toBeVisible();
    await expect(otherPage.getByText("Casa in montagna")).toHaveCount(0);
    await signIn(otherPage, new URL(url).pathname);
    await expect(otherPage.getByRole("heading", { name: "Dispensa non trovata" })).toBeVisible();
    await expect(otherPage.getByText("Casa in montagna")).toHaveCount(0);
    await other.close();
  });

  test("keyboard users can skip to content and reach the menu", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Vai al contenuto" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#contenuto$/);
  });
});

// docs/decisions.md, «Il logo è una padella e si muove»: checked on the production build,
// whose CSS minifier once turned the animation shorthand into `animation: none`.
test.describe("moving logo and recipe drawings", () => {
  const animationsOf = (page: import("@playwright/test").Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length);

  test("they move", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/ricette");
    await expect(page.locator("[data-tone] svg").first()).toBeVisible();
    expect(await animationsOf(page, 'a[aria-label="Boh, fame. — home"] svg')).toBeGreaterThan(0);
    expect(await animationsOf(page, "[data-tone] svg")).toBeGreaterThan(0);
  });

  test("they stay still with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/ricette");
    await expect(page.locator("[data-tone] svg").first()).toBeVisible();
    expect(await animationsOf(page, 'a[aria-label="Boh, fame. — home"] svg')).toBe(0);
    expect(await animationsOf(page, "[data-tone] svg")).toBe(0);
  });
});
