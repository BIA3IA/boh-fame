import { expect, test } from "@playwright/test";

// "Accedi con PocketID" against tests/e2e/fake-oidc.mjs (OIDC_ISSUER points at it):
// discovery and the full redirect round trip run for real, no real provider is contacted.
const EMAIL = "persona.e2e@example.com";

test("guest → sign-in panel → Accedi con PocketID → pantry → Esci", async ({ page }) => {
  await page.goto("/dispense");
  await expect(page.getByRole("heading", { level: 2, name: "Le dispense sono per chi ha un account" })).toBeVisible();
  await expect(page.getByLabel("Nome della dispensa")).toHaveCount(0);

  await page.goto("/impostazioni");
  await expect(page.getByText(/per usare dispense, liste della spesa, preferiti, storico e le tue ricette/)).toBeVisible();
  await page.goto("/dispense");
  await page.getByRole("link", { name: "Accedi con PocketID" }).first().click();

  await expect(page).toHaveURL(/\/dispense$/);
  // No banner on success: the pantry form is the proof.
  await expect(page.getByLabel("Nome della dispensa")).toBeVisible();
  const pantry = `Dispensa E2E ${Date.now()}`;
  await page.getByLabel("Nome della dispensa").fill(pantry);
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  await expect(page.getByRole("heading", { level: 1, name: pantry })).toBeVisible();

  await page.goto("/impostazioni");
  await expect(page.getByText("Accesso come")).toBeVisible();
  await expect(page.getByText(EMAIL)).toBeVisible();

  // The browser never holds a token: only the HttpOnly session cookie.
  const cookies = await page.context().cookies();
  expect(cookies.map((c) => c.name).sort()).toEqual(["bohfame_session"]);
  expect(cookies[0]?.httpOnly).toBe(true);

  await page.goto("/dispense");
  await expect(page).toHaveURL(/\/dispense\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { level: 1, name: pantry })).toBeVisible();

  await page.getByRole("button", { name: "Account" }).click();
  await expect(page.getByText(EMAIL)).toBeVisible();
  await page.getByRole("button", { name: "Esci" }).click();
  // The menu stays open and turns back into the sign-in offer.
  await expect(page.getByRole("link", { name: "Accedi con PocketID" }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { level: 2, name: "Le dispense sono per chi ha un account" })).toBeVisible();
  await expect(page.getByText(pantry)).toHaveCount(0);
});

test("a tampered sign-in return is refused in plain Italian", async ({ page }) => {
  await page.goto("/api/v1/auth/oidc/callback?code=x&state=y");
  await expect(page).toHaveURL(/\/impostazioni$/);
  await expect(page.getByRole("alert")).toContainText("Riprova da qui");
  await expect(page.getByRole("link", { name: "Accedi con PocketID" })).toBeVisible();
});
