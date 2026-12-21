import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

/**
 * Operator catalogue queue (docs/algoritmi/alimenti.md §3.4, §6.8, §10 step 9a).
 * Regular accounts are blocked without calling the operator API; an operator sees
 * the link in Settings, opens `/operatore/catalogo`, and acts on the 5 queue sections.
 * Real Postgres security and audit assertions live in `apps/api/test/operator-catalog.test.ts`.
 */

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("un account normale non vede il link operatrice e viene bloccato su /operatore/catalogo", async ({ page }) => {
  await signIn(page, "/impostazioni");
  await expect(page.getByRole("link", { name: "Coda del catalogo" })).toHaveCount(0);

  let queueRequested = false;
  await page.route("**/api/v1/operator/catalog/queue*", async (route) => {
    queueRequested = true;
    await route.continue();
  });
  await page.goto("/operatore/catalogo");
  await expect(page.getByRole("heading", { level: 1, name: "Area riservata" })).toBeVisible();
  expect(queueRequested).toBe(false);
});

test("l'operatrice apre la coda da Impostazioni, approva un sinonimo e gestisce una riga curata", async ({ page }) => {
  await signIn(page, "/impostazioni");

  // Promote the browser's `/me` response to operator so the UI opens the operator flow.
  await page.route("**/api/v1/me", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    body.kind = "operator";
    await route.fulfill({ response: res, json: body });
  });

  let aliasApproved = false;
  let curatedSettled = false;
  await page.route("**/api/v1/operator/catalog/queue*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      json: {
        counts: {
          unrecognized: 1,
          aliasProposals: aliasApproved ? 0 : 1,
          pendingIngredients: 1,
          corrections: 1,
          curatedReviews: curatedSettled ? 0 : 1,
        },
        unrecognized: {
          total: 1,
          items: [
            {
              normalizedName: "zuchine novelle",
              occurrences: 2,
              publicRecipeCount: 1,
              examples: [{ recipeId: ID(10), recipeTitle: "Pasta estiva", rawText: "200 g di zuchine novelle" }],
            },
          ],
        },
        aliasProposals: {
          total: aliasApproved ? 0 : 1,
          items: aliasApproved
            ? []
            : [
                {
                  aliasNormalized: "parmiggiano",
                  ingredient: { id: ID(20), name: "parmigiano reggiano" },
                  userCount: 2,
                  latestAt: "2026-12-21T08:00:00.000Z",
                },
              ],
        },
        pendingIngredients: {
          total: 1,
          items: [
            {
              id: ID(30),
              name: "fregola sarda",
              pluralName: null,
              baseDimension: "mass",
              department: "dispensa",
              createdAt: "2026-12-21T09:00:00.000Z",
            },
          ],
        },
        corrections: {
          total: 1,
          items: [
            {
              id: ID(40),
              recipeId: ID(11),
              recipeTitle: "Frittelle",
              lineId: ID(41),
              rawText: "2 cucchiai di olio di arachidi",
              lineName: "olio di arachidi",
              currentIngredient: { id: ID(21), name: "olio di semi" },
              proposedIngredient: { id: ID(22), name: "olio di arachidi" },
              createdAt: "2026-12-21T10:00:00.000Z",
            },
          ],
        },
        curatedReviews: {
          total: curatedSettled ? 0 : 1,
          items: curatedSettled
            ? []
            : [
                {
                  lineId: ID(50),
                  recipeId: ID(12),
                  recipeTitle: "Carbonara",
                  rawText: "100 g di guanciale",
                  lineName: "guanciale",
                  current: { id: ID(23), name: "pancetta" },
                  candidates: [{ id: ID(24), name: "guanciale" }],
                  markedAt: "2026-12-21T04:30:00.000Z",
                },
              ],
        },
      },
    });
  });

  await page.route("**/api/v1/operator/catalog/aliases", async (route) => {
    aliasApproved = true;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      json: {
        id: ID(90),
        aliasNormalized: "parmiggiano",
        ingredient: { id: ID(20), name: "parmigiano reggiano" },
        kind: "sinonimo",
        source: "operatore",
      },
    });
  });

  await page.route(`**/api/v1/operator/catalog/curated-lines/${ID(50)}/review`, async (route) => {
    curatedSettled = true;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      json: {
        lineId: ID(50),
        recipeId: ID(12),
        ingredient: { id: ID(24), name: "guanciale" },
        resolutionStatus: "confirmed",
      },
    });
  });

  await page.reload();
  const link = page.getByRole("link", { name: "Coda del catalogo" });
  await expect(link).toBeVisible();
  await link.click();

  await expect(page.getByRole("heading", { level: 1, name: "Coda del catalogo" })).toBeVisible();
  await expect(page.getByText("zuchine novelle")).toBeVisible();
  await expect(page.getByText("fregola sarda")).toBeVisible();

  await page.getByRole("button", { name: "Approva sinonimo" }).click();
  await expect(page.getByRole("status")).toContainText("Sinonimo «parmiggiano» promosso");

  await page.getByRole("button", { name: "Usa guanciale" }).click();
  await expect(page.getByRole("status")).toContainText("Riga «100 g di guanciale» confermata su «guanciale»");
});
