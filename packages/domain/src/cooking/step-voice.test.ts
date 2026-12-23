import { describe, expect, it } from "vitest";
import { stepPieces, timerSentence, voiceKey, voiceSeconds, voiceTextHash } from "./step-voice.ts";

describe("stepPieces", () => {
  it("says the number, the section only when it is new, and the prepared text", () => {
    const step = { section: "Per il sugo", text: "Unite 200 g di farina." };
    expect(stepPieces(step, 3, null)).toEqual(["Passo 3.", "Per il sugo.", "Unite 200 grammi di farina."]);
    expect(stepPieces(step, 3, "Per il sugo")).toEqual(["Passo 3.", "Unite 200 grammi di farina."]);
    expect(stepPieces({ section: null, text: "" }, 1, null)).toEqual(["Passo 1."]);
  });
});

describe("timerSentence", () => {
  it("names the timer in words", () => {
    expect(timerSentence("Passo 2 · 5 min")).toBe("Timer finito: Passo 2, 5 minuti.");
  });
});

describe("voiceKey", () => {
  it("changes with the text and with the version, and with nothing else", () => {
    const key = voiceKey("Passo 1.", "v1");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(voiceKey("Passo 1.", "v1")).toBe(key);
    expect(voiceKey("Passo 2.", "v1")).not.toBe(key);
    expect(voiceKey("Passo 1.", "v2")).not.toBe(key);
    expect(voiceTextHash("Passo 1.")).not.toBe(key);
  });
});

describe("voiceSeconds", () => {
  it("rounds up and is never zero", () => {
    expect(voiceSeconds("Sì.")).toBe(1);
    expect(voiceSeconds("a".repeat(140))).toBe(10);
    expect(voiceSeconds("a".repeat(141))).toBe(11);
  });
});
