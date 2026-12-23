import { expect, type Page, type Response } from "@playwright/test";

/**
 * Pantries, lists, own recipes, private prices, favorites and history need an
 * account (docs/decisions.md, «Cosa serve l'account»). This signs the page in
 * through the fake provider (tests/e2e/fake-oidc.mjs): each call is a new
 * person, so parallel tests never share data. Ends on `returnTo`.
 *
 * Like most real visitors it starts as a guest: the sign-in rate limit then
 * counts per session, not per address, so the whole suite fits in it.
 *
 * The app may still be applying the cleaned address when this returns, and that closes any
 * open header panel (Shell.tsx): check who is in on the page or in auth.spec.ts, not by
 * opening a header menu straight after.
 */
export async function signIn(page: Page, returnTo = "/impostazioni") {
  await page.goto("/privacy");
  const guest = await page.evaluate(async () => (await fetch("/api/v1/sessions/guest", { method: "POST", headers: { accept: "application/json" } })).status);
  expect(guest).toBeLessThan(300);
  // The page we land on asks the API who is in: its answer is the proof, not the account
  // menu. Opening the menu right after landing raced the app removing `?accesso=ok` from
  // the address: that navigation commits late on a busy machine and closes any open menu.
  const signedIn = page.waitForResponse(isAccountMe);
  // Awaited below; if a step before it fails, its "page closed" rejection is not a second error.
  signedIn.catch(() => {});
  const landing = await page.goto(`/api/v1/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`);
  expect(new URL(landing!.url()).searchParams.get("accesso"), "outcome of the provider round trip").toBe("ok");
  await signedIn;
  // The outcome has been read and removed from the address.
  await expect(page).toHaveURL(new RegExp(`${returnTo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
}

/** GET /api/v1/me answering with an account (not a guest, not a visitor without a session). */
async function isAccountMe(response: Response): Promise<boolean> {
  if (new URL(response.url()).pathname !== "/api/v1/me" || response.request().method() !== "GET" || response.status() !== 200) return false;
  try {
    const me = (await response.json()) as { kind?: string };
    return me.kind === "account";
  } catch {
    // The page moved on before the body arrived: a later answer counts.
    return false;
  }
}

/** The key the fake AI provider accepts (tests/e2e/fixture-server.mjs). Not a real one. */
export const AI_KEY = "sk-ant-e2e-finta-0123456789-abcd";

/** TikTok imports need the person's own key (docs/algoritmi/chiavi-ai.md). The form is tried in tiktok.spec.ts. */
export async function saveAiKey(page: Page) {
  const status = await page.evaluate(
    async (key) =>
      (await fetch("/api/v1/me/ai-key", { method: "PUT", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ provider: "anthropic", key }) })).status,
    AI_KEY,
  );
  expect(status).toBe(200);
}
