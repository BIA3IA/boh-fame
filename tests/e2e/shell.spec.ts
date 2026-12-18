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
      await expect(page.getByRole("heading", { level: 1, name: /Hai fame/ })).toBeVisible();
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

test.describe("AC-02 routing", () => {
  test("direct load of a nested route, 404, and back navigation", async ({ page }) => {
    await page.goto("/dispense");
    await expect(page.getByRole("heading", { name: "Le tue dispense" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Le tue dispense" })).toBeVisible();

    await page.goto("/non-esiste/davvero");
    await expect(page.getByRole("heading", { name: "Pagina non trovata" })).toBeVisible();

    await page.goto("/negozi");
    await page.getByLabel("Comune, CAP o nome del negozio").fill("Alfa");
    await expect(page).toHaveURL(/\?q=Alfa/);
    await expect(page.getByRole("list", { name: "Negozi" }).getByRole("listitem")).toHaveCount(1);
    await page.getByRole("link", { name: "Fonti", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Fonti e limiti dei prezzi" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/negozi\?q=Alfa/);
    await expect(page.getByLabel("Comune, CAP o nome del negozio")).toHaveValue("Alfa");
  });
});

test.describe("session and isolation (spec §23.1, AC-49)", () => {
  test("the session is an HttpOnly cookie; a guest or another account cannot open the pantry", async ({ page, browser }) => {
    await signIn(page, "/dispense");
    await page.getByLabel("Nome della dispensa").fill("Casa in montagna");
    await page.getByRole("button", { name: "Crea dispensa" }).click();
    const link = page.getByRole("link", { name: "Casa in montagna" });
    await expect(link).toBeVisible();

    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === "bohfame_session");
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe("Lax");
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(session!.value);

    await link.click();
    const url = page.url();
    await expect(page.getByRole("heading", { name: "Casa in montagna" })).toBeVisible();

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
