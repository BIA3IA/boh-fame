import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Department, type RecipeDetail, type RecipeList, type ShoppingList } from "@boh/contracts";
import { DEMO_IDS, SEED_DATA_DIR, schema as s, seedIngredients } from "@boh/db";
import { mapDepartmentOf } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";

/**
 * Step 3 of docs/algoritmi/alimenti.md §10: departments move from the code to the seed, the shopping
 * list reads them from the database, the frozen code map is the fallback for an empty column.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

/** The only ingredients whose group changes with step 3 (docs/decisions.md, «Catalogo, passo 3»). */
const MOVED: Record<string, Department> = {
  "pane-casereccio": "pane_forno",
  pangrattato: "pane_forno",
  "vino-bianco": "bevande",
  "vino-rosso": "bevande",
  "sale-fino": "spezie_condimenti",
  "sale-grosso": "spezie_condimenti",
  "pepe-nero": "spezie_condimenti",
  origano: "spezie_condimenti",
  "peperoncino-secco": "spezie_condimenti",
  "noce-moscata": "spezie_condimenti",
  zafferano: "spezie_condimenti",
  "zafferano-pistilli": "spezie_condimenti",
  "paprika-dolce": "spezie_condimenti",
  cannella: "spezie_condimenti",
  cumino: "spezie_condimenti",
  curry: "spezie_condimenti",
  "olio-evo": "spezie_condimenti",
  "olio-semi": "spezie_condimenti",
  "aceto-vino": "spezie_condimenti",
  "aceto-balsamico": "spezie_condimenti",
  senape: "spezie_condimenti",
  "salsa-soia": "spezie_condimenti",
};

const rows = <T>(r: unknown) => r as T[];

async function departments(): Promise<Map<string, string | null>> {
  const r = rows<{ key: string; department: string | null }>(await ctx.db.execute(sql`select key, department from ${s.ingredients}`));
  return new Map(r.map((x) => [x.key, x.department]));
}

async function setDepartment(key: string, department: Department | null) {
  await ctx.db.execute(sql`update ${s.ingredients} set department = ${department} where key = ${key}`);
}

async function recipe(c: Client, q: string): Promise<RecipeDetail> {
  const list = (await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json as RecipeList;
  return (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
}

/** A list from the sample carbonara and aglio, olio e peperoncino; department of each row by ingredient name. */
async function listDepartments(c: Client): Promise<{ list: ShoppingList; byName: Map<string, Department> }> {
  const carbonara = await recipe(c, "carbonara");
  const aglio = await recipe(c, "aglio, olio");
  const res = await c.req("POST", "/shopping-lists", {
    recipes: [{ recipeVersionId: carbonara.shownVersion.id }, { recipeVersionId: aglio.shownVersion.id }],
    salesContextId: DEMO_IDS.contextAlfa,
  });
  expect(res.status).toBe(201);
  const list = res.json as ShoppingList;
  return { list, byName: new Map(list.items.filter((i) => i.content).map((i) => [i.content!.name, i.department])) };
}

describe("departments in the seed (alimenti.md §7.3, §10 step 3)", () => {
  it("the contracts and the database enum have the same nine departments", () => {
    expect([...s.department.enumValues].sort()).toEqual([...Department.options].sort());
    expect(Department.options).toHaveLength(9);
  });

  it("the seed writes a department on every ingredient of the file", async () => {
    const file = JSON.parse(readFileSync(join(SEED_DATA_DIR, "ingredients.json"), "utf8")) as Array<{ key: string; department: string }>;
    const db = await departments();
    for (const i of file) expect(db.get(i.key), i.key).toBe(i.department);
    expect([...db.values()].filter((d) => d === null)).toEqual([]);
  });

  it("grouping changes only for the listed ingredients: every other one keeps its group of the code map", async () => {
    // The ingredients of step 3: those in the frozen map and the three that fell to «altro».
    // Step 7 added 63 meats and fishes to the map, for the diet of the rooms only, each with the
    // department of the file (carne_pesce); the other ingredients of step 7 are not in the map.
    // Guinea fowl, pork shank and marrow joined them on 23/12/2026, for the same reason.
    const outsideMap = new Set(["acqua", "tofu", "zafferano-pistilli"]);
    const changed = new Map<string, string>();
    let compared = 0;
    for (const [key, department] of await departments()) {
      if (mapDepartmentOf(key) === "altro" && !outsideMap.has(key)) continue;
      compared++;
      if (department !== mapDepartmentOf(key)) changed.set(key, department!);
    }
    expect(compared).toBe(146 + 63 + 3);
    expect(Object.fromEntries(changed)).toEqual(MOVED);
  });

  it("a second run changes nothing; a department changed by hand or emptied goes back to the file's", async () => {
    const snapshot = async () =>
      JSON.stringify({
        ingredients: await ctx.db.execute(sql`select * from ${s.ingredients} order by key`).then((r) => rows<Record<string, unknown>>(r).map(({ updated_at: _, ...rest }) => rest)),
        aliases: await ctx.db.execute(sql`select * from ${s.ingredientAliases} order by alias_normalized, ingredient_id`),
        conversions: await ctx.db.execute(sql`select * from ${s.unitConversions} order by id`),
      });
    const before = await snapshot();
    await seedIngredients(ctx.db);
    expect(await snapshot()).toBe(before);

    await setDepartment("olio-evo", "altro");
    await setDepartment("spaghetti", null);
    await seedIngredients(ctx.db);
    expect(await snapshot()).toBe(before);
  });
});

describe("shopping lists group by the database department", () => {
  it("a list from two recipes is named «… e un'altra», not «e altre 1»", async () => {
    const { list } = await listDepartments(await ctx.account());
    expect(list.name).toMatch(/ e un'altra$/);
  });

  it("rows follow the ingredient's column, also for the new departments", async () => {
    const c = await ctx.account();
    const { byName } = await listDepartments(c);
    expect(byName.get("spaghetti")).toBe("dispensa");
    expect(byName.get("guanciale")).toBe("carne_pesce");
    expect(byName.get("pecorino romano")).toBe("latticini_uova");
    expect(byName.get("olio extravergine d'oliva")).toBe("spezie_condimenti");
    expect(byName.get("pepe nero")).toBe("spezie_condimenti");
    expect(byName.get("sale fino")).toBe("spezie_condimenti");

    // The column decides, not the code: moved by hand, the row moves too.
    await setDepartment("spaghetti", "pane_forno");
    try {
      expect((await listDepartments(c)).byName.get("spaghetti")).toBe("pane_forno");
    } finally {
      await setDepartment("spaghetti", "dispensa");
    }
  });

  it("an empty column falls back to the code map", async () => {
    const c = await ctx.account();
    await setDepartment("olio-evo", null);
    await setDepartment("guanciale", null);
    try {
      const { byName } = await listDepartments(c);
      // olio-evo was «dispensa» in the map; the seed says «spezie_condimenti».
      expect(byName.get("olio extravergine d'oliva")).toBe("dispensa");
      expect(byName.get("guanciale")).toBe("carne_pesce");
      expect(byName.get("pepe nero")).toBe("spezie_condimenti");
    } finally {
      await seedIngredients(ctx.db);
    }
    expect((await departments()).get("olio-evo")).toBe("spezie_condimenti");
  });

  it("the new departments go through the API on manual rows, and an unknown one is refused", async () => {
    const c = await ctx.account();
    const { list } = await listDepartments(c);
    for (const department of ["pane_forno", "bevande", "spezie_condimenti"] as const) {
      const res = await c.req("POST", `/shopping-lists/${list.id}/items`, { name: `Riga ${department}`, department });
      expect(res.status, department).toBe(201);
    }
    let after = (await c.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    const manual = after.items.filter((i) => i.origin === "manual");
    expect(manual.map((i) => [i.name, i.department]).sort()).toEqual([
      ["Riga bevande", "bevande"],
      ["Riga pane_forno", "pane_forno"],
      ["Riga spezie_condimenti", "spezie_condimenti"],
    ]);
    const drink = manual.find((i) => i.department === "bevande")!;
    const patched = await c.req("PATCH", `/shopping-lists/${list.id}/items/${drink.id}`, { expectedVersion: drink.version, department: "spezie_condimenti" });
    expect(patched.status).toBe(200);
    expect(patched.json.department).toBe("spezie_condimenti");
    expect((await c.req("POST", `/shopping-lists/${list.id}/items`, { name: "Pane", department: "pane" })).status).toBe(422);
    after = (await c.req("GET", `/shopping-lists/${list.id}`)).json as ShoppingList;
    expect(after.items.find((i) => i.id === drink.id)!.department).toBe("spezie_condimenti");
  });
});
