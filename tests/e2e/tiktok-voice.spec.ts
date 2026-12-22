import { expect, test } from "@playwright/test";
import { syntheticVideo } from "../../apps/api/test/fake-media.ts";
import { saveAiKey, signIn } from "./account.ts";
import { rowFields, rowWith } from "./recipe-form.ts";

// «La ricetta è detta nel video?» (docs/algoritmi/import.md §7): a TikTok link
// whose caption has no recipe, then the video "saved from the phone". The file
// is a tiny synthetic one (apps/api/test/fake-media.ts): the real transcriber
// service hears it through stand-in tools (tests/e2e/fake-transcriber.mjs).
// Nothing is downloaded from TikTok.
const RUN = String(Date.now() % 1e12);
const SHORT = `https://vm.tiktok.com/ZSE2EV${RUN}/`;
const VIDEO = `https://www.tiktok.com/@cuoca.e2e/video/7301${RUN.padStart(15, "0")}`;
const SPOKEN =
  "Ciao a tutti! Oggi pasta al limone per 2 persone. Vi servono 160 g di spaghetti, 1 limone, 30 g di burro e sale e pepe quanto basta. " +
  "Cuocete gli spaghetti in acqua salata. Intanto sciogliete il burro con la scorza del limone. Scolate e mantecate con il succo. Pronta in 20 minuti.";

test("TikTok link → the saved video is heard → its words fill the empty fields → saved after «Ho controllato»", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "/importa");
  await saveAiKey(page);
  await page.getByLabel("Il link della ricetta").fill(SHORT);
  await page.getByRole("button", { name: "Importa", exact: true }).click();
  const review = page.getByRole("link", { name: /Controlla e salva: Ricetta di @cuoca\.e2e/ });
  await expect(review).toBeVisible({ timeout: 15_000 });
  await review.click();
  await page.getByRole("heading", { name: /Da TikTok/ }).click();
  await expect(page.getByRole("link", { name: "Guarda il video originale" })).toHaveAttribute("href", VIDEO);
  await expect(rowFields(page, "Ingredienti")).toHaveValue("");
  // The rules found nothing, so the AI was asked: the fake provider says the credit is over.
  await expect(page.getByText(/credito/).first()).toBeVisible();

  await expect(page.getByRole("heading", { name: "La ricetta è detta nel video?" })).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Aggiungi il video" }).click();
  await (await chooser).setFiles({ name: "pasta-al-limone.mp4", mimeType: "video/mp4", buffer: syntheticVideo({ seconds: 42, say: SPOKEN }) });

  // Heard on the server, then «È questo video?» with the first words.
  await expect(page.getByRole("heading", { name: "È questo video?" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Oggi pasta al limone per 2 persone/)).toBeVisible();
  await page.getByRole("button", { name: "Sì, usa le parole del video" }).click();

  await expect(page.getByRole("heading", { name: "Parole del video usate" })).toBeVisible();
  await expect(rowWith(page, "Ingredienti", "160 g di spaghetti")).toBeVisible();
  await expect(rowWith(page, "Ingredienti", "30 g di burro")).toBeVisible();
  await expect(rowWith(page, "Procedimento", "Cuocete gli spaghetti in acqua salata")).toBeVisible();

  // The caption gave no title: a name of its own, so runs never share one (decide.spec.ts compares titles).
  await page.getByLabel("Titolo").fill(`Pasta al limone E2E ${RUN}`);

  // Numbers heard are never confirmed by themselves.
  await page.getByRole("button", { name: "Salva nel catalogo" }).click();
  await expect(page.getByRole("alert")).toContainText("spunta «Ho controllato»");
  await page.getByRole("checkbox", { name: "Ho controllato dosi e tempi sentiti nel video" }).check();
  await page.getByRole("button", { name: "Salva nel catalogo" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Pasta al limone E2E ${RUN}` })).toBeVisible();
  const saved = page.getByRole("region", { name: "Ingredienti" });
  await expect(saved.getByRole("listitem").filter({ hasText: /160\s*g\s*spaghetti/ })).toBeVisible();
  await expect(saved.getByRole("textbox", { name: "Per quante persone?" })).toHaveValue("2");
  await expect(page.getByRole("region", { name: "Procedimento" })).toContainText("Scolate e mantecate con il succo.");
  await expect(page.getByRole("link", { name: "video originale" })).toHaveAttribute("href", VIDEO);
});
