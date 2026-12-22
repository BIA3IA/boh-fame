import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

// Same Postgres client and same synthetic database as operator-catalog.spec.ts.
const require = createRequire(new URL("../../apps/api/package.json", import.meta.url));
const postgres = require("postgres");

// Letters only: a name the normalizer leaves as it is.
const tag = () => crypto.randomUUID().replace(/-/g, "").replace(/\d/g, (d) => "ghijklmnop"[Number(d)]!);

test("operator merges a proposal into a public food from the queue, and undoes it", async ({ page }) => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL: serve il database sintetico e2e");
  await signIn(page, "/impostazioni");
  const me = await (await page.request.get("/api/v1/me")).json();
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const name = `ortaggio doppio ${tag()}`;
  let ingredientId: string | undefined;
  try {
    const proposal = await page.request.post("/api/v1/ingredients/proposals", { headers: { origin: new URL(page.url()).origin }, data: { name, baseDimension: "mass" } });
    expect(proposal.status()).toBe(201);
    ingredientId = (await proposal.json()).id;
    const [target] = await sql`select id, canonical_name from ingredients where key = 'zucchina'`;
    await sql`update principals set kind = 'operator' where id = ${me.principalId}`;
    await page.goto("/operatore/catalogo");

    await page.getByRole("button", { name: `Unisci «${name}» a un altro alimento`, exact: true }).click();
    await page.getByRole("combobox", { name: `Alimento da tenere al posto di «${name}»` }).fill(target.canonical_name);
    await page.getByRole("option", { name: target.canonical_name, exact: true }).click();
    const panel = page.getByRole("group", { name: `Unisci «${name}» a «${target.canonical_name}»` });
    await expect(panel).toContainText("Le ricette e i preventivi già salvati non si riscrivono.");
    await panel.getByRole("button", { name: `Unisci a «${target.canonical_name}»`, exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "unito a" })).toContainText(`«${name}» unito a «${target.canonical_name}»`);
    const [merged] = await sql`select status, merged_into_id from ingredients where id = ${ingredientId}`;
    expect(merged).toMatchObject({ status: "merged", merged_into_id: target.id });

    await page.reload();
    await page.getByRole("button", { name: `Annulla l'unione di «${name}» a «${target.canonical_name}»…`, exact: true }).click();
    await page.getByRole("group", { name: `Annulla l'unione di «${name}»` }).getByRole("button", { name: "Annulla l'unione", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "di nuovo due alimenti" })).toContainText(`«${name}»`);
    const [restored] = await sql`select status, merged_into_id, owner_principal_id from ingredients where id = ${ingredientId}`;
    expect(restored).toMatchObject({ status: "pending", merged_into_id: null, owner_principal_id: me.principalId });
    const audits = await sql`select action from audit_events where resource_id = ${ingredientId} and action like 'catalog.ingredient.%merge' order by created_at`;
    expect(audits.map((a: { action: string }) => a.action)).toEqual(["catalog.ingredient.merge", "catalog.ingredient.unmerge"]);
  } finally {
    if (ingredientId) {
      await sql`delete from audit_events where resource_id = ${ingredientId}`;
      await sql`delete from ingredient_aliases where alias_normalized = ${name}`;
      await sql`delete from ingredients where id = ${ingredientId}`;
    }
    await sql`update principals set kind = 'account' where id = ${me.principalId}`;
    await sql.end();
  }
});

test("a suspicious pair is told apart and put back", async ({ page }) => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL: serve il database sintetico e2e");
  await signIn(page, "/impostazioni");
  const me = await (await page.request.get("/api/v1/me")).json();
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  // Not a seed food (key «priv-…», as the proposals): two seed foods are never a suspicious pair.
  // Sorted first among the pairs: a name in common comes before the close ones.
  const name = `aaa doppione ${tag()}`;
  let ingredientId: string | undefined;
  try {
    const [target] = await sql`select id, canonical_name from ingredients where key = 'zucchina'`;
    const [food] = await sql`insert into ingredients (key, canonical_name, base_dimension, status) values (${`priv-${name}`}, ${name}, 'mass', 'approved') returning id`;
    ingredientId = food.id;
    await sql`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, source) values (${name}, ${target.id}, 'public', 'operatore')`;
    await sql`update principals set kind = 'operator' where id = ${me.principalId}`;
    await page.goto("/operatore/catalogo");
    const names = `«${name}» e «${target.canonical_name}»`;
    await page.getByRole("button", { name: `${names} non sono doppioni`, exact: true }).click();
    await expect(page.getByRole("heading", { name: "Segnati come diversi" })).toBeVisible();
    await expect(page.getByRole("button", { name: `Unisci ${names}`, exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: new RegExp(`^Annulla: .*${name}`) }).click();
    await expect(page.getByRole("button", { name: `Unisci ${names}`, exact: true })).toBeVisible();
  } finally {
    await sql`delete from ingredient_aliases where alias_normalized = ${name}`;
    if (ingredientId) {
      await sql`delete from audit_events where resource_id = ${ingredientId}`;
      await sql`delete from ingredients where id = ${ingredientId}`;
    }
    // If the test stopped half way, the pair may still be told apart on the seeded food.
    await sql`update ingredients set attributes = attributes - 'distinctFrom' where key = 'zucchina'`;
    await sql`delete from audit_events where action like 'catalog.duplicate.%' and actor_principal_id = ${me.principalId}`;
    await sql`update principals set kind = 'account' where id = ${me.principalId}`;
    await sql.end();
  }
});
