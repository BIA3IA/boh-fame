import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENGLISH, fakeSpeech, ITALIAN } from "./fake-speech.ts";
import { createDeviceReader, italianVoice } from "./reader.ts";

const voice = (over: Partial<SpeechSynthesisVoice>) => ({ ...ITALIAN, ...over }) as SpeechSynthesisVoice;

let leave = () => {};
function connected(voices: SpeechSynthesisVoice[]) {
  const speech = fakeSpeech(voices);
  const reader = createDeviceReader();
  leave = reader.subscribe(() => {});
  return { speech, reader };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  leave();
  leave = () => {};
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "userActivation");
});

describe("italianVoice", () => {
  it("wants Italian, on the device before the network, from Italy before elsewhere", () => {
    const remote = voice({ localService: false, default: true });
    const swiss = voice({ lang: "it-CH" });
    const android = voice({ lang: "it_IT" });
    expect(italianVoice([ENGLISH, remote, swiss, android])).toBe(android);
    expect(italianVoice([ENGLISH, remote])).toBe(remote);
    expect(italianVoice([ENGLISH])).toBeNull();
  });
});

describe("createDeviceReader", () => {
  it("speaks one sentence at a time, and is reading only once the sound starts", () => {
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Passo 1.", "Pelate le patate. Lessatele."]);
    expect(speech.texts()).toEqual(["Passo 1."]);
    expect(reader.snapshot().reading).toBe(false);
    speech.start();
    expect(reader.snapshot().reading).toBe(true);
    speech.finish();
    expect(speech.texts().join(" ")).toBe("Passo 1. Pelate le patate. Lessatele.");
    expect(reader.snapshot().reading).toBe(false);
  });

  it("gives up on voices that never arrive, and takes them if they come later", () => {
    const { speech, reader } = connected([]);
    expect(reader.snapshot().voice).toBe("waiting");
    vi.advanceTimersByTime(3_000);
    expect(reader.snapshot().voice).toBe("none");
    speech.voicesArrive([ITALIAN]);
    expect(reader.snapshot().voice).toBe("ready");
  });

  it("puts an announcement after the step, and keeps it when the step changes", () => {
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Primo."]);
    speech.start();
    reader.announce(["Timer finito."]);
    expect(speech.speaking()).toBe("Primo.");
    reader.read(["Secondo."]);
    speech.finish();
    expect(speech.texts()).toEqual(["Primo.", "Secondo.", "Timer finito."]);
    reader.read(["Terzo."]);
    reader.announce(["Timer finito."]);
    reader.stop();
    speech.finish();
    expect(speech.texts().at(-1)).toBe("Terzo.");
  });

  it("waits for a tap when the browser refuses", () => {
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Uno."]);
    speech.fail("not-allowed");
    expect(reader.snapshot()).toMatchObject({ reading: false, problem: "gesture" });
    window.dispatchEvent(new Event("click"));
    expect(reader.snapshot().problem).toBeNull();
  });

  it("does not even try before the first tap, where the browser tells", () => {
    Object.defineProperty(navigator, "userActivation", { configurable: true, value: { hasBeenActive: false } });
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Uno."]);
    expect(speech.spoken).toEqual([]);
    expect(reader.snapshot().problem).toBe("gesture");
  });

  it("says so when the sound never starts", () => {
    const { reader } = connected([ITALIAN]);
    reader.read(["Uno."]);
    vi.advanceTimersByTime(4_000);
    expect(reader.snapshot()).toMatchObject({ reading: false, problem: "failed" });
  });

  it("goes quiet with the page hidden and does not start again by itself", () => {
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Uno.", "Due."]);
    speech.start();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(speech.speaking()).toBeNull();
    reader.read(["Tre."]);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(speech.texts()).toEqual(["Uno."]);
  });

  it("is unsupported without the API", () => {
    expect(createDeviceReader().snapshot().voice).toBe("unsupported");
  });
});
