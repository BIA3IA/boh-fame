import type { RecipeDetail } from "@boh/contracts";
import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fakeSpeech, ITALIAN } from "./fake-speech.ts";
import { useStepVoice } from "./voice.ts";

type Step = NonNullable<RecipeDetail["steps"]>[number];
const step = (id: string, section: string | null) => ({ id, section, text: `Testo ${id}.`, timerSeconds: null }) as unknown as Step;

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("says the section until it has been heard, then only when it changes", () => {
  localStorage.setItem("bohfame.cookVoice", "1");
  const speech = fakeSpeech([ITALIAN]);
  const { rerender } = renderHook(({ s, n }) => useStepVoice(s, n, []), { initialProps: { s: step("a", "Impasto"), n: 1 } });
  // Changed step before the section was said: it comes with the next one.
  speech.start();
  rerender({ s: step("b", "Impasto"), n: 2 });
  speech.finish();
  rerender({ s: step("c", "Impasto"), n: 3 });
  speech.finish();
  rerender({ s: step("d", "Ripieno"), n: 4 });
  speech.finish();
  expect(speech.texts()).toEqual(["Passo 1.", "Passo 2.", "Impasto.", "Testo b.", "Passo 3.", "Testo c.", "Passo 4.", "Ripieno.", "Testo d."]);
});
