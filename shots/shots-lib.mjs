// REPO_ROOT: a checkout of boh-fame with pnpm install done (for @playwright/test).
const { chromium } = await import(`${process.env.REPO_ROOT}/node_modules/@playwright/test/index.mjs`);
export { chromium };
export const [PORT, OIDC] = (await import("node:fs")).readFileSync(process.env.TMPDIR + "/shots-run/ports", "utf8").trim().split(" ");
export const BASE = `http://127.0.0.1:${PORT}`;

export const TITLES = [
  "Spaghetti alla carbonara con guanciale croccante e pecorino romano stagionato",
  "Risotto ai funghi porcini e salsiccia con mantecatura al burro e parmigiano",
  "Pasta e fagioli cremosa alla napoletana con cozze e pomodorini del piennolo",
  "Pollo al forno con patate rosolate, rosmarino, aglio e limone di Sorrento",
  "Frittata di zucchine, menta e ricotta salata con insalata di pomodori maturi",
  "Lasagne alla bolognese con ragù cotto lentamente e besciamella leggera di casa",
];

export async function signIn(page, returnTo = "/liste") {
  await page.goto(BASE + "/privacy");
  await page.evaluate(() => fetch("/api/v1/sessions/guest", { method: "POST", headers: { accept: "application/json" } }));
  await page.goto(`${BASE}/api/v1/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`);
  await page.waitForURL(`**${returnTo}`);
  await page.waitForTimeout(500);
}

export function api(page) {
  const headers = { origin: BASE };
  return async (method, path, data) => {
    const res = await page.request.fetch(`${BASE}/api/v1${path}`, { method, headers, data });
    if (!res.ok()) throw new Error(`${method} ${path}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
}

export async function makeRecipes(page) {
  const call = api(page);
  const ids = [];
  for (const [i, title] of TITLES.entries()) {
    const r = await call("POST", "/recipes", {
      title, description: null, yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 5, cookMinutes: 5, restMinutes: null, activeMinutes: null, totalMinutes: 10, totalIsDerived: false },
      difficulty: "easy", categories: [], occasions: [], attributes: [],
      ingredients: [
        { rawText: "200 g di spaghetti", name: "spaghetti", section: null, ingredientId: null, quantityKind: "exact", quantityMin: "200", quantityMax: "200", unit: "g", unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear" },
        { rawText: "50 g di burro", name: "burro", section: null, ingredientId: null, quantityKind: "exact", quantityMin: "50", quantityMax: "50", unit: "g", unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear" },
      ],
      steps: [{ section: null, text: "Cuocete e servite.", timerSeconds: null }], visibility: "private",
    });
    ids.push(r.shownVersion.id);
  }
  return ids;
}
export const makeList = (page, ids) => api(page)("POST", "/shopping-lists", { recipes: ids.map((id) => ({ recipeVersionId: id })) });

export async function useDemoStore(page) {
  await page.goto(BASE + "/negozi");
  await page.getByRole("button", { name: "Usa Bottega Demo Alfa per le stime" }).click();
  await page.getByRole("region", { name: "Il tuo negozio" }).waitFor();
}
