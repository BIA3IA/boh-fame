import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { signIn } from "./account.ts";

// Resolve the project's existing Postgres client. DATABASE_URL must point to the
// synthetic e2e database, exactly as for Playwright's local API server.
const require = createRequire(new URL("../../apps/api/package.json", import.meta.url));
const postgres = require("postgres");

test("account: UI denies access and real operator API returns 403", async ({ page }) => {
  await signIn(page, "/impostazioni");
  await expect(page.getByRole("link", { name: "Coda del catalogo" })).toHaveCount(0);
  const denied = await page.request.get("/api/v1/operator/catalog/queue");
  expect(denied.status()).toBe(403);
  expect((await denied.json()).error.code).toBe("FORBIDDEN");
  await page.goto("/operatore/catalogo");
  await expect(page.getByRole("heading", { level: 1, name: "Area riservata" })).toBeVisible();
});

test("operator approves a real proposal through the UI and writes an audit row", async ({ page }) => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL: serve il database sintetico e2e");
  await signIn(page, "/impostazioni");
  const me = await (await page.request.get("/api/v1/me")).json();
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  let ingredientId: string | undefined;
  try {
    const name = `ortaggio e2e ${crypto.randomUUID()}`;
    const proposal = await page.request.post("/api/v1/ingredients/proposals", { headers: { origin: new URL(page.url()).origin }, data: { name, baseDimension: "mass" } });
    expect(proposal.status()).toBe(201);
    ingredientId = (await proposal.json()).id;
    // Test fixture setup only: the API still authenticates the real cookie and
    // loads operator status from Postgres. No /me or catalogue responses mocked.
    await sql`update principals set kind = 'operator' where id = ${me.principalId}`;
    await page.reload();
    await page.getByRole("link", { name: "Coda del catalogo" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Coda del catalogo" })).toBeVisible();
    const row = page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    await row.getByRole("button", { name: "Approva…", exact: true }).click();
    const approved = page.waitForResponse((res) => res.url().endsWith(`/ingredients/${ingredientId}/approve`) && res.request().method() === "POST");
    await row.getByRole("button", { name: "Pubblica nel catalogo", exact: true }).click();
    expect((await approved).status()).toBe(200);
    await expect(page.getByRole("status")).toContainText(`Alimento «${name}» approvato`);
    const [ingredient] = await sql`select status, owner_principal_id from ingredients where id = ${ingredientId}`;
    expect(ingredient).toMatchObject({ status: "approved", owner_principal_id: null });
    const audits = await sql`select actor_principal_id, diff from audit_events where action = 'catalog.ingredient.approve' and resource_id = ${ingredientId}`;
    expect(audits).toHaveLength(1);
    expect(audits[0].actor_principal_id).toBe(me.principalId);
    expect(audits[0].diff.after).toMatchObject({ status: "approved", canonicalName: name });
  } finally {
    if (ingredientId) {
      await sql`delete from audit_events where resource_id = ${ingredientId}`;
      await sql`delete from ingredients where id = ${ingredientId}`;
    }
    await sql`update principals set kind = 'account' where id = ${me.principalId}`;
    await sql.end();
  }
});

test("operator reaches a synonym past the cut, dismisses it and undoes it", async ({ page }) => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL: serve il database sintetico e2e");
  await signIn(page, "/impostazioni");
  const me = await (await page.request.get("/api/v1/me")).json();
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const tag = `sinonimo e2e ${crypto.randomUUID()}`;
  const names = Array.from({ length: 26 }, (_, i) => `${tag} ${String(i).padStart(2, "0")}`);
  const last = names[25]!;
  const owners: string[] = [];
  try {
    const [ingredient] = await sql`select id from ingredients where key = 'zucchina'`;
    for (let i = 0; i < 2; i++) {
      const [owner] = await sql`insert into principals (kind, expires_at) values ('account', now() + interval '1 day') returning id`;
      owners.push(owner.id);
      for (const name of names) {
        await sql`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id, source)
          values (${name}, ${ingredient.id}, 'private', ${owner.id}, 'utente')`;
      }
    }
    await sql`update principals set kind = 'operator' where id = ${me.principalId}`;
    await page.goto("/operatore/catalogo");
    const more = page.getByRole("button", { name: "Mostra altri sinonimi proposti", exact: true });
    const dismiss = page.getByRole("button", { name: `Scarta «${last}»`, exact: true });
    await expect(more).toBeVisible();
    await expect(dismiss).toHaveCount(0);
    await more.click();
    await dismiss.click();
    await expect(page.getByRole("status")).toContainText(`Sinonimo «${last}» scartato`);
    await expect(dismiss).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sinonimi scartati" })).toBeVisible();
    await page.getByRole("button", { name: `Annulla lo scarto di «${last}»`, exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Scarto annullato");
    await more.click();
    await expect(dismiss).toBeVisible();
    const decisions = await sql`select decision from alias_dismissals where alias_normalized = ${last} order by id`;
    expect(decisions.map((d: { decision: string }) => d.decision)).toEqual(["dismissed", "restored"]);
    const [kept] = await sql`select count(*)::int as n from ingredient_aliases where alias_normalized = ${last} and status = 'approved'`;
    expect(kept.n).toBe(2);
  } finally {
    await sql`delete from audit_events where resource_type = 'alias_dismissals' and actor_principal_id = ${me.principalId}`;
    await sql`delete from alias_dismissals where alias_normalized = any(${names})`;
    for (const id of owners) await sql`delete from principals where id = ${id}`;
    await sql`update principals set kind = 'account' where id = ${me.principalId}`;
    await sql.end();
  }
});
