import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, type Page, test } from "@playwright/test";

/**
 * «La pagina di un negozio» (docs/decisions.md, 23/12/2026) with a store as big as an uploaded one:
 * 225 synthetic foods and 60 products that are not food. Needs DATABASE_URL, like the server.
 */
const postgres = createRequire(new URL("../../packages/db/package.json", import.meta.url))("postgres");
const STORE = randomUUID();
const EMPTY = randomUUID();
const tag = STORE.slice(0, 8);

test.skip(!process.env.DATABASE_URL, "no database to fill");
test.describe.configure({ mode: "serial" });

async function withDb(run: (sql: any) => Promise<unknown>) {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    await run(sql);
  } finally {
    await sql.end();
  }
}

test.beforeAll(async () => {
  await withDb(async (sql) => {
    const [provider] = await sql`select id from price_providers where key = 'ingest'`;
    const foods = await sql`select key, id from ingredients where key in ('spaghetti', 'zucchina')`;
    const foodId = (key: string) => foods.find((f: { key: string }) => f.key === key).id;
    const products: Array<{ name: string; food: string | null; store: string }> = [
      ...Array.from({ length: 180 }, (_, i) => ({ name: `Formato ${String(i + 1).padStart(3, "0")} ${tag}`, food: foodId("spaghetti"), store: STORE })),
      ...Array.from({ length: 45 }, (_, i) => ({ name: `Ortaggio ${String(i + 1).padStart(3, "0")} ${tag}`, food: foodId("zucchina"), store: STORE })),
      ...Array.from({ length: 59 }, (_, i) => ({ name: `Accendi luce LED ${i + 1} ${tag}`, food: null, store: STORE })),
      { name: `Adesivo in pasta per protesi ${tag}`, food: null, store: STORE },
      { name: `Tappetino per animali ${tag}`, food: null, store: EMPTY },
    ];
    for (const [id, name] of [[STORE, `Grande Emporio ${tag}`], [EMPTY, `Emporio senza cibi ${tag}`]]) {
      await sql`insert into sales_contexts (id, provider_id, area, channel, fulfillment, scope, data_mode)
        values (${id!}, ${provider.id}, ${name!}, 'physical', 'in_store', 'public', 'provider')`;
    }
    for (const p of products) {
      const id = randomUUID();
      await sql`insert into products (id, name, package_label, usable_quantity, usable_unit, provider_id, scope)
        values (${id}, ${p.name}, '500 g', 500, 'g', ${provider.id}, 'public')`;
      if (p.food) await sql`insert into product_matches (product_id, ingredient_id, status, scope) values (${id}, ${p.food}, 'approved', 'public')`;
      await sql`insert into price_observations (product_id, context_id, price_cents, usable_quantity, usable_unit, observed_at, observed_at_precision, source_type, provider_id)
        values (${id}, ${p.store}, 129, 500, 'g', now() - interval '1 day', 'date', 'provider', ${provider.id})`;
    }
  });
});

test.afterAll(async () => {
  await withDb(async (sql) => {
    const like = `%${tag}`;
    await sql`delete from price_observations where context_id in (${STORE}, ${EMPTY})`;
    await sql`delete from product_matches where product_id in (select id from products where name like ${like})`;
    await sql`delete from products where name like ${like}`;
    await sql`delete from sales_contexts where id in (${STORE}, ${EMPTY})`;
  });
});

const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("a big store: closed departments, twenty foods at a time, a search, never what is not food", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/negozi/${STORE}`);
  await expect(page.getByText("225 cibi con prezzo")).toBeVisible();
  const departments = page.locator("main details summary");
  await expect(departments).toHaveText([/^Ortofrutta 45$/, /^Dispensa 180$/]);
  await expect(page.getByText(/Ortaggio|Formato/)).toHaveCount(0);
  await noSideScroll(page);

  // With the keyboard only: open, more, and the focus is on the first new row.
  await departments.first().focus();
  await page.keyboard.press("Enter");
  const list = page.getByRole("list", { name: "Ortofrutta" });
  await expect(list.getByRole("listitem")).toHaveCount(20);
  await noSideScroll(page);
  const more = page.getByRole("button", { name: "Mostra altri cibi" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(list.getByRole("listitem")).toHaveCount(40);
  await expect(list.getByRole("listitem").nth(20)).toBeFocused();
  await more.click();
  await expect(list.getByRole("listitem")).toHaveCount(45);
  await expect(more).toHaveCount(0);

  // «pasta» finds the foods of that family, and says how many there are in all.
  const search = page.getByRole("searchbox", { name: "Cerca un cibo" });
  await search.fill("pasta");
  await expect(page.getByText("180 cibi trovati")).toBeVisible();
  await expect(page.getByRole("list", { name: "Cibi trovati" }).getByRole("listitem")).toHaveCount(20);
  await expect(page.getByText(/Adesivo/)).toHaveCount(0);
  for (const word of ["adesivo", "luce LED"]) {
    await search.fill(word);
    await expect(page.getByText("Prova con un altro nome.")).toBeVisible();
  }
  await noSideScroll(page);
});

test("a store without foods yet: one sentence, no search", async ({ page }) => {
  await page.goto(`/negozi/${EMPTY}`);
  await expect(page.getByText("Ancora nessun cibo con un prezzo in questo negozio.")).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await expect(page.getByText(/Tappetino/)).toHaveCount(0);
});
