import { expect, test } from "@playwright/test";
import { AI_KEY, signIn } from "./account.ts";
import { rowWith } from "./recipe-form.ts";

// A TikTok share link, resolved and read through the public oEmbed answer
// served by tests/e2e/fixture-server.mjs (IMPORT_TEST_UPSTREAM). No video,
// image or page is downloaded; the draft keeps the link and the caption.
// A video of its own for each run: saved imports are public and one per video.
const RUN = String(Date.now() % 1e12);
const SHORT = `https://vm.tiktok.com/ZSE2E${RUN}/`;
const VIDEO = `https://www.tiktok.com/@cuoca.e2e/video/7300${RUN.padStart(15, "0")}`;

test("TikTok link → refused without an AI key → key saved in Settings → draft from the caption → public recipe crediting the video", async ({ page }) => {
  await signIn(page, "/importa");
  const tiktok = page.getByRole("region", { name: "Da dove si importa" }).getByRole("listitem").filter({ hasText: "TikTok" });
  await expect(tiktok.getByText(/Il link del video, anche quello corto di «Condividi»/)).toBeVisible();
  // Said before pasting, and by the server when a link is sent anyway.
  await expect(page.getByText("Per i video TikTok serve prima una tua chiave AI.")).toBeVisible();
  await page.getByLabel("Incolla il link").fill(SHORT);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Per importare da TikTok serve una tua chiave AI");

  // The key is saved in Settings: a wrong one is not, and neither is ever shown again.
  await page.getByRole("link", { name: "Vai alle impostazioni" }).click();
  const section = page.getByRole("region", { name: "Chiave AI" });
  const key = section.getByLabel("La tua chiave");
  await expect(key).toBeInViewport();
  await key.fill("sk-ant-e2e-sbagliata-0123456789");
  await section.getByRole("button", { name: "Salva la chiave" }).click();
  await expect(section.getByRole("alert")).toBeVisible();
  await key.fill(AI_KEY);
  await section.getByRole("button", { name: "Salva la chiave" }).click();
  await expect(section.getByText("Chiave salvata, finisce con …abcd")).toBeVisible();
  await expect(section.locator("input")).toHaveCount(0);

  // Back where it was, with the link still in the field.
  await section.getByRole("link", { name: "Torna all'importazione" }).click();
  await expect(page.getByLabel("Incolla il link")).toHaveValue(SHORT);
  await page.getByRole("button", { name: "Importa", exact: true }).click();

  const review = page.getByRole("link", { name: /Controlla e salva: Crema al caffè/ });
  await expect(review).toBeVisible({ timeout: 15_000 });
  await review.click();

  await expect(page.getByRole("heading", { level: 1, name: "Controlla e salva" })).toBeVisible();
  // The video and its caption, in one row that opens.
  await page.getByRole("heading", { name: /Da TikTok · Cuoca E2E/ }).click();
  await expect(page.getByRole("link", { name: "Guarda il video originale" })).toHaveAttribute("href", VIDEO);
  await expect(page.getByText(/Montate tutto con le fruste/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Copia negli ingredienti" })).toBeVisible();
  await expect(rowWith(page, "Ingredienti", "200 ml di panna fresca")).toBeVisible();
  await expect(page.locator("video, iframe")).toHaveCount(0);

  await page.getByRole("button", { name: "Salva nel catalogo" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Crema al caffè/ })).toBeVisible();
  // Source and author under the title; the video's link in «Fonte e crediti», at the end.
  await expect(page.getByText("Da TikTok · @cuoca.e2e · importata da te", { exact: true })).toBeVisible();
  await expect(page.getByText("Pubblica", { exact: true })).toBeVisible();
  const credits = page.getByRole("region", { name: "Fonte e crediti" });
  await expect(credits).toContainText("Letta dalla didascalia di un video di TikTok, di @cuoca.e2e.");
  await expect(credits.getByRole("link", { name: "Guarda il video originale", exact: true })).toHaveAttribute("href", VIDEO);
});
