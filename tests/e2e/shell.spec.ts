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

      // The main action must not sit under the mobile bottom bar.
      const ctaBox = (await cta.boundingBox())!;
      const bar = page.getByRole("navigation", { name: "Principale (mobile)" });
      if (await bar.isVisible()) {
        const barBox = (await bar.boundingBox())!;
        expect(ctaBox.y + ctaBox.height).toBeLessThanOrEqual(barBox.y);
      }
      await expect(page.getByRole("note")).toContainText("Modalità demo");
    });
  }
});

test.describe("phone bottom bar with «Boh,» (issue #35)", () => {
  for (const width of [320, 360, 390]) {
    test(`fits at ${width}px without clipping or small targets`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dispense");
      const bar = page.getByRole("navigation", { name: "Principale (mobile)" });
      await expect(bar.getByRole("link", { name: "Boh, dispensa" })).toHaveAttribute("aria-current", "page");
      await page.evaluate(() => document.fonts.ready);
      const boxes = await bar.getByRole("link").evaluateAll((links) =>
        links.map((a) => {
          const r = a.getBoundingClientRect();
          const label = a.lastElementChild as HTMLElement;
          const l = label.getBoundingClientRect();
          const icon = (a.firstElementChild as HTMLElement).getBoundingClientRect();
          // The label box grows with its text: overflowing means leaving its own quarter.
          const clipped = l.left < r.left - 0.5 || l.right > r.right + 0.5;
          const lines = Math.round(label.scrollHeight / parseFloat(getComputedStyle(label).lineHeight));
          return { w: r.width, h: r.height, clipped, lines, iconTop: icon.top };
        }),
      );
      expect(boxes).toHaveLength(4);
      for (const b of boxes) {
        expect(b.w).toBeGreaterThanOrEqual(44);
        expect(b.h).toBeGreaterThanOrEqual(44);
        expect(b.clipped).toBe(false);
        // From 360 px up every label is one line; narrower, «Boh,» may wrap above the word.
        if (width >= 360) expect(b.lines).toBe(1);
      }
      // The icons stay on one line even where a label wraps.
      expect(new Set(boxes.map((b) => Math.round(b.iconTop))).size).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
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
        if (wide) await page.addStyleTag({ content: "header nav, header nav button { letter-spacing: 0.08em !important; }" });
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
      const menu = page.getByRole("navigation", { name: "Sezioni" });
      await menu.getByRole("button", { name: "Menu" }).click();
      for (const name of ["Decidi", "Ricette", "Calendario", "Spesa", "Casa"]) await expect(menu.getByRole("list", { name })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await menu.getByRole("link", { name: /Boh, casa/ }).click();
      await expect(page).toHaveURL(/\/casa$/);
      await expect(menu.getByRole("list")).toHaveCount(0);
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
    await page.getByLabel("Filtra per nome, comune o CAP").fill("Alfa");
    await expect(page).toHaveURL(/\?q=Alfa/);
    await expect(page.getByRole("list", { name: "Negozi" }).getByRole("listitem")).toHaveCount(1);
    await page.getByRole("link", { name: "Fonti", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Boh, fonti e limiti dei prezzi" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/negozi\?q=Alfa/);
    await expect(page.getByLabel("Filtra per nome, comune o CAP")).toHaveValue("Alfa");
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
