import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENGLISH, fakeSpeech, ITALIAN } from "./fake-speech.ts";
import { createDeviceReader, italianVoice } from "./reader.ts";

const voice = (over: Partial<SpeechSynthesisVoice>) => ({ ...ITALIAN, ...over }) as SpeechSynthesisVoice;

let leave = () => {};
function connected(voices: SpeechSynthesisVoice[], options?: { oldSafari: boolean }) {
  const speech = fakeSpeech(voices, options);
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
    reader.announce(["Timer finito."], "t1");
    expect(speech.speaking()).toBe("Primo.");
    reader.read(["Secondo."]);
    speech.finish();
    expect(speech.texts()).toEqual(["Primo.", "Secondo.", "Timer finito."]);
    reader.read(["Terzo."]);
    reader.announce(["Timer finito."], "t1");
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
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Uno."]);
    vi.advanceTimersByTime(4_000);
    // One more try, then the truth.
    expect(speech.texts()).toEqual(["Uno.", "Uno."]);
    expect(reader.snapshot().problem).toBeNull();
    vi.advanceTimersByTime(4_000);
    expect(speech.texts()).toHaveLength(2);
    expect(reader.snapshot()).toMatchObject({ reading: false, problem: "failed" });
  });

  it("works where the voices are not an event target (Safari up to 15)", () => {
    const { speech, reader } = connected([], { oldSafari: true });
    speech.voicesArrive([ITALIAN]);
    expect(reader.snapshot().voice).toBe("ready");
    leave();
    leave = () => {};
    speech.voicesArrive([]);
    expect(reader.snapshot().voice).toBe("ready");
  });

  it("says again, once, a sentence that the engine lost", () => {
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Uno."]);
    speech.lose();
    vi.advanceTimersByTime(1_000);
    expect(speech.texts()).toEqual(["Uno.", "Uno."]);
    speech.start();
    expect(reader.snapshot()).toMatchObject({ reading: true, problem: null });
    speech.finish();
    reader.read(["Due."]);
    speech.fail("interrupted");
    expect(speech.speaking()).toBe("Due.");
    speech.fail("interrupted");
    expect(speech.speaking()).toBeNull();
    expect(speech.texts()).toEqual(["Uno.", "Uno.", "Due.", "Due."]);
  });

  it("goes on when the engine never says that it has finished", () => {
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Uno.", "Due."]);
    speech.start();
    vi.advanceTimersByTime(4_000);
    expect(speech.speaking()).toBe("Uno.");
    vi.advanceTimersByTime(2_000);
    expect(speech.speaking()).toBe("Due.");
    speech.start();
    vi.advanceTimersByTime(6_000);
    expect(reader.snapshot()).toMatchObject({ reading: false, problem: null });
  });

  it("tells which pieces were heard to the end", () => {
    const { speech, reader } = connected([ITALIAN]);
    const heard: number[] = [];
    reader.read(["Uno.", "Due. Ancora due.", "Tre."], (i) => heard.push(i));
    speech.start();
    speech.end();
    speech.start();
    speech.end();
    expect(heard).toEqual([0]);
    speech.start();
    speech.end();
    reader.stop();
    expect(heard).toEqual([0, 1]);
  });

  it("forgets an announcement, also when a change of step would repeat it", () => {
    const { speech, reader } = connected([ITALIAN]);
    reader.read(["Uno."]);
    reader.announce(["Timer A."], "a");
    reader.announce(["Timer B."], "b");
    reader.forget("a");
    speech.start();
    speech.end();
    expect(speech.speaking()).toBe("Timer B.");
    reader.forget("b");
    reader.read(["Due."]);
    speech.finish();
    expect(speech.texts()).toEqual(["Uno.", "Timer B.", "Due."]);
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
