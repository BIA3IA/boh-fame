import { existsSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./account.ts";

/**
 * The barcode reader in a pantry (docs/algoritmi/codice-a-barre.md §1–§2, «Per chi scrive il
 * codice» B and G). Codes are synthetic: prefix 952, kept by GS1 for examples.
 *
 * The camera is Chromium's fake one playing a video of a synthetic EAN-13 drawn here. Headless
 * Chromium on Linux has no native `BarcodeDetector`, so the reading goes through the ponyfill
 * and its WebAssembly from /assets: the iPhone route, under the site's real CSP.
 */
/** GS1 check digit: weights 3 and 1 from the right (as `gs1CheckDigit` in packages/domain). */
function withCheck(body: string): string {
  const sum = [...body].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}
/** Typed by hand: a synthetic code, and the same with a wrong last digit. */
const TYPED = withCheck("952000000001");
const TYPED_WRONG = `${TYPED.slice(0, 12)}${(Number(TYPED.at(-1)) + 1) % 10}`;
/** In the fake camera's video. */
const FILMED = withCheck("952000000002");
/** As printed and as the page shows it: 9 520000 000011. */
const spaced = (c: string) => `${c.slice(0, 1)} ${c.slice(1, 7)} ${c.slice(7)}`;

/** EAN-13 bars, 95 modules: start, six left digits (L/G by the first digit), centre, six right, end. */
function ean13Modules(code: string): string {
  const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
  const R = L.map((p) => [...p].map((b) => (b === "1" ? "0" : "1")).join(""));
  const G = R.map((p) => [...p].reverse().join(""));
  const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
  const d = [...code].map(Number);
  const parity = PARITY[d[0]!]!;
  let bars = "101";
  for (let i = 1; i <= 6; i++) bars += (parity[i - 1] === "L" ? L : G)[d[i]!]!;
  bars += "01010";
  for (let i = 7; i <= 12; i++) bars += R[d[i]!]!;
  return `${bars}101`;
}

/** A still video (Y4M, 4:2:0) of the code, black bars on white, for --use-file-for-fake-video-capture. */
function barcodeVideo(code: string): string {
  const W = 640;
  const H = 480;
  const modules = ean13Modules(code);
  const px = 4;
  const left = Math.floor((W - modules.length * px) / 2);
  const y = Buffer.alloc(W * H, 235);
  for (let row = 140; row < 340; row++) {
    for (let m = 0; m < modules.length; m++) {
      if (modules[m] === "1") y.fill(16, row * W + left + m * px, row * W + left + (m + 1) * px);
    }
  }
  const chroma = Buffer.alloc((W / 2) * (H / 2), 128);
  const frame = Buffer.concat([Buffer.from("FRAME\n"), y, chroma, chroma]);
  const video = Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), frame, frame]);
  // One file per code, not per run: the runner and each worker load this module, and the same
  // bytes are written once, then reused (no pile of videos in the temp folder).
  const file = join(tmpdir(), `bohfame-e2e-barcode-${code}.y4m`);
  if (!existsSync(file) || statSync(file).size !== video.length) writeFileSync(file, video);
  return file;
}

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${barcodeVideo(FILMED)}`],
  },
  permissions: ["camera"],
});

async function newPantry(page: Page, name: string) {
  await signIn(page, "/dispense");
  await page.getByLabel("Nome della dispensa").fill(name);
  await page.getByRole("button", { name: "Crea la dispensa" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

/**
 * One test, one account: the suite is close to the guest-session limit per address
 * (LIMITS.guestSessions), and every sign-in costs one.
 */
test("a code by hand, then from the camera: checked, shown, and remembered once you said what it is", async ({ page }) => {
  const elsewhere: string[] = [];
  const blocked: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) elsewhere.push(r.url());
  });
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) blocked.push(m.text());
  });
  // Every stream the page opens, to check its tracks are stopped afterwards.
  await page.addInitScript(() => {
    const w = window as unknown as { __streams: MediaStream[] };
    w.__streams = [];
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await original(c);
      w.__streams.push(s);
      return s;
    };
  });
  await newPantry(page, "Casa E2E codice a barre");
  await page.getByRole("button", { name: "Aggiungi con il codice" }).click();
  const search = page.getByRole("combobox", { name: "Aggiungi un ingrediente" });

  // By hand: the check digit is checked before anything else.
  const field = page.getByLabel("Oppure scrivi il numero");
  await field.fill(spaced(TYPED_WRONG));
  await field.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("L'ultima cifra non torna: ricontrolla il numero.");
  await field.fill(spaced(TYPED));
  await field.press("Enter");
  // Nobody knows it, and nobody outside is asked: Open Food Facts is off.
  await expect(page.getByRole("region", { name: `Codice ${spaced(TYPED)}` })).toContainText("Non lo conosciamo ancora.");
  await expect(search).toBeFocused();

  // You say what it is, once.
  await search.fill("burro");
  await page.getByRole("option", { name: /^burro/i }).first().click();
  await page.getByLabel("Quantità").fill("250");
  await page.getByLabel("Nome sulla confezione").fill("Burro di prova");
  const remembered = page.waitForResponse((r) => r.url().endsWith("/barcode-foods") && r.request().method() === "PUT");
  await page.getByRole("form", { name: "Aggiungi un ingrediente" }).getByRole("button", { name: /^Aggiungi (?!con il codice)/ }).click();
  await expect(page.getByRole("region", { name: /In dispensa/ }).getByText("250 g")).toBeVisible();
  expect((await remembered).status()).toBe(200);
  // The reader is back with the focus, for the next thing in the bag.
  await expect(page.getByRole("group", { name: "Aggiungi con il codice" })).toBeFocused();

  // The second time the code knows its product, its food and its size: one button.
  await field.fill(spaced(TYPED));
  await field.press("Enter");
  const card = page.getByRole("region", { name: "Burro di prova" });
  await expect(card).toBeFocused();
  await expect(card).toContainText("Come l'hai scritto tu.");
  await expect(search).toHaveValue(/^burro/i);
  await expect(page.getByLabel("Quantità")).toHaveValue("250");
  await page.getByRole("button", { name: "Togli il codice" }).click();

  // From the camera. Only what the reader does counts here: the ingredient form above already
  // trips the CSP with an inline style (pre-existing, not the reader's).
  blocked.length = 0;
  const wasm = page.waitForResponse((r) => r.url().endsWith(".wasm"));
  await page.getByRole("button", { name: "Scansiona" }).click();
  const dialog = page.getByRole("dialog", { name: "Inquadra il codice a barre" });
  await expect(dialog).toBeVisible();
  const served = await wasm;
  expect(new URL(served.url()).pathname).toMatch(/^\/assets\/zxing_reader-[\w-]+\.wasm$/);
  expect(served.headers()["content-type"]).toBe("application/wasm");

  await expect(page.getByRole("region", { name: `Codice ${spaced(FILMED)}` })).toBeVisible({ timeout: 15_000 });
  await expect(dialog).toBeHidden();
  await expect(search).toBeFocused();
  // The camera is off: every track it opened has ended.
  const tracks = await page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.flatMap((s) => s.getTracks().map((t) => t.readyState)));
  expect(tracks.length).toBeGreaterThan(0);
  expect(tracks.every((t) => t === "ended")).toBe(true);
  // Nothing left our origin (no CDN), and the CSP let the WebAssembly compile.
  expect(elsewhere).toEqual([]);
  expect(blocked).toEqual([]);
});
