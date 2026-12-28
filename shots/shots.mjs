// Needs the built app running with DEMO_MODE=true and a fake OIDC provider (tests/e2e/fake-oidc.mjs);
// ports in $TMPDIR/shots-run/ports as "<app port> <oidc port>". Synthetic data only.
// Screenshots of a shopping list with six recipes with long names (synthetic data, demo store).
// Run: env -u PLAYWRIGHT_BROWSERS_PATH TMPDIR=... node shots.mjs   (needs the app on E2E port, see lib.mjs)
import fs from "node:fs";
import { chromium, signIn, makeRecipes, makeList, BASE, TITLES } from "./shots-lib.mjs";
const OUT = process.env.TMPDIR + "/shots-run/out";
fs.mkdirSync(OUT, { recursive: true });
const report = [];
const log = (...a) => { const l = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "); console.log(l); report.push(l); };
const consoleErrors = [];

const browser = await chromium.launch();
// One account for all: sign in once, keep the session, make the recipes once.
const first = await browser.newContext({ viewport: { width: 390, height: 844 } });
const p0 = await first.newPage();
await signIn(p0);
const recipeIds = await makeRecipes(p0);
const state = await first.storageState();
await first.close();

async function measure(page) {
  return page.evaluate(() => {
    const r = (el) => (el ? el.getBoundingClientRect() : null);
    const input = document.querySelector('input[role="combobox"]') ?? [...document.querySelectorAll("label")].find((l) => l.textContent === "Aggiungi a mano")?.control;
    const form = input?.closest("form");
    const header = document.querySelector("header");
    const box = form?.querySelector('[role="listbox"]')?.parentElement;
    const btn = form?.querySelector('button[type="submit"]');
    const n = (v) => (v == null ? null : Math.round(v * 10) / 10);
    return {
      scrollY: n(scrollY), vw: innerWidth, vh: innerHeight, scrollWidth: document.documentElement.scrollWidth,
      headerPos: header ? getComputedStyle(header).position : null, headerBottom: n(r(header)?.bottom),
      formTop: n(r(form)?.top), inputTop: n(r(input)?.top), inputLeft: n(r(input)?.left), inputRight: n(r(input)?.right),
      btnLeft: n(r(btn)?.left), btnRight: n(r(btn)?.right), formRight: n(r(form)?.right),
      popupVisible: !!box && !box.hidden, popupTop: box && !box.hidden ? n(r(box).top) : null, popupBottom: box && !box.hidden ? n(r(box).bottom) : null,
      mainRight: n(r(document.querySelector("main"))?.right),
    };
  });
}

async function setup(scheme, vp, touch) {
  const ctx = await browser.newContext({ storageState: state, viewport: vp, colorScheme: scheme, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${scheme} ${vp.width}: ${m.text()}`));
  page.on("pageerror", (e) => consoleErrors.push(`${scheme} ${vp.width}: pageerror ${e.message}`));
  const list = await makeList(p0Request(ctx), recipeIds);
  await page.goto(`${BASE}/liste/${list.id}`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await openOptions(page, true);
  const row = page.locator("#list-more").getByRole("button", { name: /^Ricette, negozio e dispensa/ });
  if ((await row.getAttribute("aria-expanded")) === "false") await row.click();
  await page.locator("#list-more").getByRole("button", { name: /Nessuno: niente prezzi/ }).first().click();
  await page.getByRole("option", { name: /Bottega Demo Alfa/ }).click();
  await page.getByRole("button", { name: "Vedi cosa cambia" }).click();
  await page.getByRole("button", { name: "Aggiorna la lista" }).click();
  await page.getByText(/senza dispensa|Bottega Demo Alfa/).first().waitFor();
  await page.waitForFunction(() => !document.body.innerText.includes("nessun negozio"), null, { timeout: 15000 });
  await page.waitForTimeout(800);
  if ((await row.getAttribute("aria-expanded")) === "true") await row.click();
  await openOptions(page, false);
  await page.evaluate(() => scrollTo(0, 0));
  return { ctx, page, list };
}
// makeList wants something with .request
const p0Request = (ctx) => ({ request: ctx.request });
async function openOptions(page, want) {
  const b = page.getByRole("button", { name: "Opzioni", exact: true });
  const open = (await b.getAttribute("aria-expanded")) === "true";
  if (open !== want) await b.click();
  await page.waitForTimeout(300);
}

const schemes = ["dark", "light"];
const phones = [{ width: 360, height: 740 }, { width: 390, height: 844 }];
const shot = async (page, name, opts = {}) => {
  // No hover left over from a click; a full page is taken from the top (the header is sticky).
  await page.mouse.move(0, 0);
  if (opts.fullPage) await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(250);
  return page.screenshot({ path: `${OUT}/${name}.png`, ...opts });
};

const SEC = (process.env.SECTIONS ?? "123,2b,4,5").split(",");
// 1 + 2 + 3: phones
for (const scheme of schemes) for (const vp of SEC.includes("123") ? phones : []) {
  const tag = `${vp.width}-${scheme}`;
  const { ctx, page } = await setup(scheme, vp, true);
  const field = page.getByLabel("Aggiungi a mano", { exact: true });
  // 1. the field, button's right edge
  const m1 = await measure(page);
  log(`[1 ${tag}]`, m1);
  await shot(page, `1-field-${tag}`);
  // 2. type pa
  await field.tap();
  await field.pressSequentially("pa", { delay: 80 });
  await page.waitForSelector('[role="listbox"] li:nth-child(2)', { timeout: 10000 });
  await page.waitForFunction(() => !document.querySelector('[role="listbox"]')?.hasAttribute("aria-busy"));
  await page.waitForTimeout(1200);
  const m2 = await measure(page);
  log(`[2 ${tag} pa]`, m2, "options:", await page.locator('[role="listbox"] li').allInnerTexts());
  await shot(page, `2-pa-${tag}`);
  // more letters: must not jump
  const seq = [];
  for (const ch of ["s", "t", "a"]) {
    await field.pressSequentially(ch, { delay: 80 });
    await page.waitForTimeout(900);
    seq.push(await measure(page));
  }
  log(`[2 ${tag} pasta] scrollY/inputTop/popupBottom per letter:`, seq.map((s) => [s.scrollY, s.inputTop, s.popupBottom]));
  await shot(page, `2-pasta-${tag}`);
  // clear back to pa and tap a product
  await field.fill("pa");
  await page.waitForTimeout(1200);
  const opts = page.locator('[role="listbox"] li');
  const count = await opts.count();
  const target = opts.nth(Math.min(1, count - 1));
  const label = (await target.innerText()).replace(/\n/g, " | ");
  const rowsBefore = await page.getByRole("checkbox").count();
  await target.tap();
  await page.waitForTimeout(1200);
  const status = await page.getByRole("status").filter({ hasText: "in lista" }).allInnerTexts();
  const rowsAfter = await page.getByRole("checkbox").count();
  log(`[3 ${tag}] tapped "${label}" rows ${rowsBefore}->${rowsAfter} message ${JSON.stringify(status)}`, await measure(page));
  await shot(page, `3-added-${tag}`);
  await ctx.close();
}

// 2b: desktop 1440x900
for (const scheme of SEC.includes("2b") ? schemes : []) {
  const tag = `1440-${scheme}`;
  const { ctx, page } = await setup(scheme, { width: 1440, height: 900 }, false);
  const field = page.getByLabel("Aggiungi a mano", { exact: true });
  log(`[1 ${tag}]`, await measure(page));
  await shot(page, `1-field-${tag}`);
  await field.click();
  await field.pressSequentially("pa", { delay: 80 });
  await page.waitForSelector('[role="listbox"] li:nth-child(2)', { timeout: 10000 });
  await page.waitForTimeout(1200);
  const a = await measure(page);
  await field.pressSequentially("sta", { delay: 80 });
  await page.waitForTimeout(1200);
  const b = await measure(page);
  log(`[2 ${tag}] pa:`, a, "pasta:", b);
  await shot(page, `2-pa-${tag}`);
  await ctx.close();
}

// 4. Opzioni > Ricette, negozio e dispensa
async function names(page) {
  const out = {};
  for (const t of TITLES) {
    const info = await page.evaluate((title) => {
      const root = document.querySelector("#list-more");
      const els = [...root.querySelectorAll("*")].filter((e) => e.children.length === 0 && e.textContent.trim() === title);
      const vis = els.filter((e) => { const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return b.width > 4 && b.height > 4 && cs.visibility !== "hidden" && cs.display !== "none"; });
      const n = vis[0]?.getBoundingClientRect();
      return { visibleCount: vis.length, nameLeft: n && Math.round(n.left), nameBottom: n && Math.round(n.bottom), nameRight: n && Math.round(n.right) };
    }, t);
    const minus = page.getByRole("button", { name: `Persone per ${t}: meno`, exact: true });
    const group = page.getByLabel(`Persone per ${t}`, { exact: true });
    const mb = await minus.boundingBox();
    const gb = await group.first().boundingBox();
    out[t.slice(0, 18)] = { ...info, accessibleName: `Persone per ${t.slice(0, 12)}…`, labelledCount: await group.count(), role: await group.first().getAttribute("role"), stepperButtonTop: mb && Math.round(mb.y), gapNameToStepper: mb && info.nameBottom != null ? Math.round(mb.y - info.nameBottom) : null, stepperLeft: mb && Math.round(mb.x), groupBox: gb && [Math.round(gb.x), Math.round(gb.y), Math.round(gb.width), Math.round(gb.height)] };
  }
  return out;
}
for (const scheme of schemes) for (const vp of SEC.includes("4") ? [{ width: 390, height: 844 }, { width: 1440, height: 900 }] : []) {
  const tag = `${vp.width}-${scheme}`;
  const { ctx, page } = await setup(scheme, vp, vp.width < 500);
  await openOptions(page, true);
  const row = page.locator("#list-more").getByRole("button", { name: /^Ricette, negozio e dispensa/ });
  if ((await row.getAttribute("aria-expanded")) === "false") await row.click();
  await page.waitForTimeout(500);
  log(`[4 ${tag}]`, await names(page));
  log(`[4 ${tag}] accessible: `, await page.getByRole("group", { name: /^Persone per / }).count(), "groups;", await page.getByLabel(`Persone per ${TITLES[0]}`, { exact: true }).count(), "labelled for first");
  log(`[4 ${tag}] scrollWidth/vw`, await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]));
  await page.locator("#list-more").scrollIntoViewIfNeeded();
  await shot(page, `4-options-recipes-${tag}`, { fullPage: true });
  await ctx.close();
}

// 5. Per ricetta, scrolled to the first card (390)
for (const scheme of SEC.includes("5") ? schemes : []) {
  const tag = `390-${scheme}`;
  const { ctx, page } = await setup(scheme, { width: 390, height: 844 }, true);
  await page.getByRole("button", { name: "Per ricetta", exact: true }).click();
  await page.waitForTimeout(800);
  await page.getByRole("heading", { name: TITLES[0] }).first().waitFor();
  await page.evaluate((t) => {
    const hd = [...document.querySelectorAll("h2 span")].find((e) => e.children.length === 0 && e.textContent.trim() === t);
    const card = hd.closest('[class*="_disclosure_"]');
    const header = document.querySelector("header");
    const top = card.getBoundingClientRect().top + scrollY - (header ? header.getBoundingClientRect().height : 0) - 8;
    scrollTo(0, top);
  }, TITLES[0]);
  await page.waitForTimeout(500);
  log(`[5 ${tag}]`, await measure(page));
  await shot(page, `5-per-recipe-${tag}`);
  await ctx.close();
}

// 2c (extra): 390x667, a short phone: the popup does not fit under the field, so the page must scroll by itself.
for (const scheme of SEC.includes("2c") ? ["dark"] : []) {
  const tag = `390x667-${scheme}`;
  const { ctx, page } = await setup(scheme, { width: 390, height: 667 }, true);
  const field = page.getByLabel("Aggiungi a mano", { exact: true });
  log(`[2c ${tag} before]`, await measure(page));
  await field.tap();
  await field.pressSequentially("pa", { delay: 80 });
  await page.waitForSelector('[role="listbox"] li:nth-child(2)', { timeout: 10000 });
  await page.waitForTimeout(1500);
  log(`[2c ${tag} pa]`, await measure(page));
  await shot(page, `2-pa-${tag}`);
  const seq = [];
  for (const ch of ["s", "t", "a"]) { await field.pressSequentially(ch, { delay: 80 }); await page.waitForTimeout(900); seq.push(await measure(page)); }
  log(`[2c ${tag} pasta] scrollY/inputTop/popupBottom per letter:`, seq.map((x) => [x.scrollY, x.inputTop, x.popupBottom]));
  await ctx.close();
}
log("CONSOLE ERRORS:", consoleErrors);
fs.appendFileSync(`${OUT}/report-${process.env.SECTIONS ?? "all"}.txt`, report.join("\n") + "\n");
await browser.close();
