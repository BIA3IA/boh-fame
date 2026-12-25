import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

// Same Postgres client and same synthetic database as operator-merge.spec.ts.
const require = createRequire(new URL("../../apps/api/package.json", import.meta.url));
const postgres = require("postgres");

const SIZES = [
  { name: "phone", viewport: { width: 390, height: 844 } },
  { name: "desktop", viewport: { width: 1440, height: 900 } },
];

for (const { name, viewport } of SIZES) {
  test(`one's own foods that are twice become one, and two again (${name})`, async ({ page }) => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL: serve il database sintetico e2e");
    await page.setViewportSize(viewport);
    await signIn(page, "/impostazioni");
    const { principalId } = await (await page.request.get("/api/v1/me")).json();
    const sql = postgres(process.env.DATABASE_URL, { max: 1 });
    const headers = { origin: new URL(page.url()).origin };
    const foods = () => sql`select canonical_name as name, status from ingredients where owner_principal_id = ${principalId} order by name`;
    try {
      for (const food of ["miglio soffiato", "miglio soffiati"]) {
        const made = await page.request.post("/api/v1/ingredients/proposals", { headers, data: { name: food, baseDimension: "mass" } });
        expect(made.status()).toBe(201);
      }
      // The settings show the way only to whoever has some.
      await page.reload();
      await page.getByRole("link", { name: "Apri i tuoi alimenti" }).click();
      await expect(page).toHaveURL(/\/alimenti$/);
      const row = page.getByRole("listitem").filter({ hasText: "Miglio soffiati" });
      await row.getByRole("button", { name: /^Unisci «Miglio/ }).click();

      const merge = page.getByRole("dialog", { name: "Unisci due alimenti" });
      await merge.getByRole("radio", { name: /^Miglio soffiato/ }).check();
      await expect(merge.getByText("Da nessuna parte: «Miglio soffiati» sparisce e basta.")).toBeVisible();
      await merge.getByRole("button", { name: "Unisci", exact: true }).click();
      await expect(merge).toHaveCount(0);

      // The notice takes the row's place, and the focus with it.
      const notice = page.getByRole("status").filter({ hasText: "«Miglio soffiati» ora è «Miglio soffiato»." });
      await expect(notice).toBeVisible();
      await expect(notice).toBeFocused();
      expect(await foods()).toMatchObject([{ status: "merged" }, { status: "pending" }]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await page.getByRole("button", { name: "Annulla", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "sono di nuovo due alimenti" })).toBeVisible();
      expect(await foods()).toMatchObject([{ status: "pending" }, { status: "pending" }]);

      // Merged again, it stays among those made: undone from there after a reload.
      await row.getByRole("button", { name: /^Unisci «Miglio/ }).click();
      await merge.getByRole("radio", { name: /^Miglio soffiato/ }).check();
      await merge.getByRole("button", { name: "Unisci", exact: true }).click();
      await expect(notice).toBeVisible();
      await page.reload();
      await expect(page.getByText("Nessun doppione")).toBeVisible();
      await page.getByText("Unioni fatte").click();
      await page.getByRole("button", { name: "Annulla l'unione di «Miglio soffiati» e «Miglio soffiato»" }).click();
      const undo = page.getByRole("dialog", { name: "Annulla l'unione" });
      await undo.getByRole("button", { name: "Annulla l'unione", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "sono di nuovo due alimenti" })).toBeVisible();
      expect(await foods()).toMatchObject([{ status: "pending" }, { status: "pending" }]);
    } finally {
      await sql`delete from audit_events where resource_id in (select id::text from ingredients where owner_principal_id = ${principalId})`;
      await sql`delete from ingredient_aliases where ingredient_id in (select id from ingredients where owner_principal_id = ${principalId})`;
      await sql`delete from ingredients where owner_principal_id = ${principalId}`;
      await sql.end();
    }
  });
}
