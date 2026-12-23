import type { CookingTimer, RecipeDetail } from "@boh/contracts";
import { voiceKey } from "@boh/domain";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeAudio } from "./fake-audio.ts";
import { ENGLISH, fakeSpeech, ITALIAN } from "./fake-speech.ts";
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

describe("with an account, where the device cannot read Italian", () => {
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  /** The site has a recording of these texts; `null`: it answers 404. */
  const site = (texts: string[] | null) => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (!texts) return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "" } }), { status: 404 });
      if (url.endsWith("/voice")) return new Response(JSON.stringify({ voices: [{ version: "v1", keys: texts.map((t) => voiceKey(t, "v1")) }] }));
      const name = texts.find((t) => url.endsWith(voiceKey(t, "v1")))!;
      return { ok: true, blob: async () => new File([name], name) };
    });
    return calls;
  };
  const cook = (personal: string | null = "r") =>
    renderHook(({ s, n }) => useStepVoice(s, n, [], personal), { initialProps: { s: step("a", null), n: 1 } });

  it.each([
    ["no Italian voice", () => void fakeSpeech([ENGLISH])],
    ["voices not known yet", () => void fakeSpeech([])],
    ["no speech at all", () => {}],
  ])("%s: the recordings are heard", async (_, device) => {
    device();
    localStorage.setItem("bohfame.cookVoice", "1");
    const sound = fakeAudio();
    site(["Passo 1.", "Testo a."]);
    const { result } = cook();
    await settle();
    expect(sound.playing()).toBe("Passo 1.");
    sound.start();
    expect(result.current).toMatchObject({ supported: true, wanted: true, on: true, reading: true, notice: null });
  });

  it("asks the site even when nothing is ready, says so, and goes on with the steps that are", async () => {
    fakeSpeech([ENGLISH]);
    localStorage.setItem("bohfame.cookVoice", "1");
    const sound = fakeAudio();
    const calls = site(["Passo 2.", "Testo b."]);
    const { result, rerender } = cook();
    await settle();
    expect(calls).toEqual(["/api/v1/recipes/r/voice"]);
    expect(result.current.notice).toMatch(/non è ancora pronto/);
    expect(result.current.on).toBe(false);
    rerender({ s: step("b", null), n: 2 });
    await settle();
    sound.start();
    expect(result.current).toMatchObject({ on: true, reading: true, notice: null });
  });

  it("a recipe without recordings is not promised any", async () => {
    fakeSpeech([ENGLISH]);
    localStorage.setItem("bohfame.cookVoice", "1");
    site(null);
    const { result } = cook();
    await settle();
    expect(result.current.notice).toMatch(/Questa ricetta non ha l'audio/);
  });

  it("the tap the browser wanted starts the reading", async () => {
    fakeSpeech([ENGLISH]);
    localStorage.setItem("bohfame.cookVoice", "1");
    const sound = fakeAudio();
    sound.refuse();
    site(["Passo 1.", "Testo a."]);
    const { result } = cook();
    await settle();
    expect(result.current.notice).toMatch(/Tocca un punto/);
    sound.refuse(false);
    act(() => void window.dispatchEvent(new Event("click")));
    await settle();
    sound.start();
    expect(result.current).toMatchObject({ reading: true, notice: null });
  });

  it("a timer that finished while the voices were loading is named after the recording", async () => {
    const speech = fakeSpeech([]);
    localStorage.setItem("bohfame.cookVoice", "1");
    const sound = fakeAudio();
    site(["Passo 1.", "Testo a."]);
    const { result } = cook();
    await settle();
    sound.start();
    act(() => result.current.announceTimer({ id: "t", label: "Pasta" } as CookingTimer, false));
    await settle();
    speech.voicesArrive([ITALIAN]);
    expect(speech.texts()).toEqual([]);
    sound.end();
    sound.start();
    sound.end();
    speech.finish();
    expect(speech.texts()).toEqual(["Timer finito: Pasta."]);
  });

  it("without an account nothing is asked, and the page explains as before", async () => {
    fakeSpeech([ENGLISH]);
    localStorage.setItem("bohfame.cookVoice", "1");
    const calls = site([]);
    const { result } = cook(null);
    await settle();
    expect(calls).toEqual([]);
    expect(result.current).toMatchObject({ on: false, notice: expect.stringMatching(/impostazioni del dispositivo/) });
  });
});
