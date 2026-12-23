import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

// «Negozi vicini» (docs/decisions.md, 18/12/2026). The API runs with PLACES_TEST_UPSTREAM:
// Overpass and Nominatim answer from tests/e2e/fixture-server.mjs with synthetic shops and
// places (apps/api/test/fixtures/osm/), never from the internet.

// In the synthetic village «Borgo Finto», 80 m from its Esselunga. Three decimals, as the
// page rounds the position before sending it.
test.use({ geolocation: { latitude: 45.472, longitude: 9.187 }, permissions: ["geolocation"] });

test("find the shops near me, choose one, use it in /scegli and open its page", async ({ page }) => {
  await signIn(page, "/negozi");
  await expect(page.getByRole("heading", { level: 2, name: "Dove fai la spesa?" })).toBeVisible();

  await page.getByRole("button", { name: "Usa la mia posizione" }).click();
  const list = page.getByRole("list", { name: "Negozi vicini" });
  await expect(page.getByRole("heading", { name: "Vicino a te" })).toBeVisible();
  // Within 2 km, nearest first; the shop 3 km away and the one 8 km away are not listed.
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await expect(list.getByRole("listitem").first()).toContainText("Esselunga");
  await expect(list.getByRole("listitem").first()).toContainText("80 m");
  await expect(list).not.toContainText("Lidl");
  await expect(page.getByRole("link", { name: "© OpenStreetMap contributors" })).toBeVisible();

  // A wider radius shows the farther shop.
  await page.getByRole("button", { name: "5 km" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(5);
  await expect(list).toContainText("Lidl");

  // Only the chain whose price list we have can be used; the others just exist.
  await expect(list.getByRole("button")).toHaveCount(1);
  await expect(list.getByText("Nessun prezzo")).toHaveCount(4);
  await page.getByRole("button", { name: "Usa Esselunga, Via Finta 1 per le stime" }).click();
  const current = page.getByRole("region", { name: "Il tuo negozio" });
  await expect(current).toContainText("Esselunga");
  await expect(current).toContainText("Via Finta 1");
  await expect(current).toBeFocused();
  await expect(list).toHaveCount(0);
  // On a computer the other stores stay beside it; on a phone they wait for «Cambia negozio».
  await expect(page.getByRole("heading", { name: "Scegli un altro negozio" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cambia negozio" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: "Scegli un altro negozio" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cambia negozio" }).click();
  await expect(page.getByRole("heading", { name: "Scegli un altro negozio" })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });

  // It is now a store like the others: in /scegli «Negozio», already chosen.
  await page.goto("/scegli");
  await expect(page.getByRole("button", { name: "Negozio: Esselunga" })).toBeVisible();

  // Its page takes the prices you see, and credits OpenStreetMap for the name and address.
  await page.goto("/negozi");
  await page.getByRole("region", { name: "Il tuo negozio" }).getByRole("link", { name: "Vedi i prezzi" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Esselunga" })).toBeVisible();
  await expect(page.getByText("Scelto vicino a te")).toBeVisible();
  // The prices are the chain's, offers included.
  await expect(page.getByText("Spaghetti 500 g")).toBeVisible();
  await expect(page.getByText(/In offerta a 1,99\s€/)).toBeVisible();
  await expect(page.getByRole("link", { name: "© OpenStreetMap contributors" })).toBeVisible();
});

test("search a typed place, then one of the other places it could be", async ({ page }) => {
  await signIn(page, "/negozi");
  const place = page.getByLabel("Comune, indirizzo o CAP");
  await place.fill("Nessunposto");
  await page.getByRole("button", { name: "Cerca" }).click();
  await expect(page.getByText("Non troviamo questo posto. Prova con il nome del comune o con il CAP.")).toBeVisible();

  await place.fill("Borgo Finto");
  await place.press("Enter");
  await expect(page.getByRole("heading", { name: "Vicino a Borgo Finto, Milano" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Negozi vicini" }).getByRole("listitem").first()).toContainText("Esselunga");

  // The synthetic Overpass answer is the same everywhere: far from Asti, nothing is within 2 km.
  await page.getByRole("button", { name: "Borgo Finto, Asti" }).click();
  await expect(page.getByRole("heading", { name: "Vicino a Borgo Finto, Asti" })).toBeVisible();
  await expect(page.getByText("Nessun negozio entro 2 km")).toBeVisible();
});

test("a visitor is asked to sign in, and the page does not ask for the position", async ({ page }) => {
  await page.goto("/negozi");
  await expect(page.getByText("Negozi e prezzi tuoi sono per chi ha un account")).toBeVisible();
  await expect(page.getByRole("button", { name: "Usa la mia posizione" })).toHaveCount(0);
});
