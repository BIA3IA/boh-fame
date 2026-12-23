import type { Page } from "@playwright/test";

/**
 * A stand-in for the voice of the device: headless Chromium has none. It proves what the page asks
 * for and when, not that a person hears it. An utterance starts at once and ends after `ms`.
 */
export async function fakeVoice(page: Page, ms: number) {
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

export const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
