import { expect, type Page } from "@playwright/test";

/**
 * Pantries, lists, own recipes, private prices, favorites and history need an
 * account (docs/decisions.md, «Cosa serve l'account»). This signs the page in
 * through the fake provider (tests/e2e/fake-oidc.mjs): each call is a new
 * person, so parallel tests never share data. Ends on `returnTo`.
 *
 * Like most real visitors it starts as a guest: the sign-in rate limit then
 * counts per session, not per address, so the whole suite fits in it.
 */
export async function signIn(page: Page, returnTo = "/impostazioni") {
  await page.goto("/fonti");
  const guest = await page.evaluate(async () => (await fetch("/api/v1/sessions/guest", { method: "POST", headers: { accept: "application/json" } })).status);
  expect(guest).toBeLessThan(300);
  await page.goto(`/api/v1/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`);
  await expect(page).toHaveURL(new RegExp(`${returnTo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  // A successful sign-in shows no banner: the account menu says who is in.
  await page.getByRole("button", { name: "Account" }).click();
  await expect(page.getByText("Accesso come")).toBeVisible();
  await page.keyboard.press("Escape");
}
