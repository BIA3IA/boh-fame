import { expect, type Page, test } from "@playwright/test";

/**
 * A stand-in for the voice of the device: headless Chromium has none. It proves what the page asks
 * for and when, not that a person hears it. An utterance starts at once and ends after `ms`.
 */
async function fakeVoice(page: Page, ms: number) {
  await page.addInitScript((length) => {
    const spoken: string[] = [];
    let current: { onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null } | null = null;
    let timer = 0;
    class Utterance {
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    }
    const synth = Object.assign(new EventTarget(), {
      getVoices: () => [{ lang: "it-IT", name: "Voce di prova", localService: true, default: true, voiceURI: "prova" }],
      speak: (u: Utterance) => {
        spoken.push(u.text);
        current = u;
        window.setTimeout(() => current === u && u.onstart?.(), 0);
        timer = window.setTimeout(() => {
          current = null;
          u.onend?.();
        }, length);
      },
      cancel: () => {
        window.clearTimeout(timer);
        const u = current;
        current = null;
        u?.onerror?.({ error: "interrupted" });
      },
    });
    Object.defineProperty(window, "speechSynthesis", { value: synth });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance });
    Object.assign(window, { __spoken: spoken });
    // Playwright's own calls count as a tap for the browser: here only a real event does.
    const activation = { hasBeenActive: false };
    for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, () => (activation.hasBeenActive = true), true);
    Object.defineProperty(navigator, "userActivation", { value: activation });
  }, ms);
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);

test("«Leggi i passi» reads each step, stops, and after a reload waits for a tap", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeVoice(page, 60_000);
  await page.goto("/ricette?q=carbonara");
  await page.getByRole("link", { name: "Spaghetti alla carbonara" }).click();
  await page.getByRole("link", { name: "Cucina passo passo" }).click();
  await expect(page.getByRole("heading", { name: /^Passo 1 di \d+/ })).toBeVisible();
  const toggle = page.getByRole("checkbox", { name: "Leggi i passi" });
  await expect(toggle).not.toBeChecked();
  expect(await spoken(page)).toEqual([]);

  await toggle.check();
  await expect(page.getByRole("button", { name: "Ferma" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { name: /^Passo 2 di/ })).toBeVisible();
  await expect.poll(() => spoken(page)).toEqual(["Passo 1.", "Passo 2."]);
  await page.getByRole("button", { name: "Ferma" }).click();
  await expect(page.getByRole("button", { name: "Rileggi" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  // Remembered, but a fresh page may not speak before a tap: it says so and does not pretend.
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(page.getByText("Tocca un punto qualsiasi della pagina")).toBeVisible();
  expect(await spoken(page)).toEqual([]);
  await expect(page.getByRole("button", { name: "Ferma" })).toHaveCount(0);
  await page.getByRole("heading", { name: /^Passo 2 di/ }).click();
  await expect.poll(() => spoken(page)).toEqual(["Passo 2."]);
  await expect(page.getByRole("button", { name: "Ferma" })).toBeVisible();
});
