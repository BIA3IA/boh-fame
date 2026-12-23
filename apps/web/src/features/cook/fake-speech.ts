import { act } from "@testing-library/react";
import { vi } from "vitest";

export const ITALIAN = { lang: "it-IT", name: "Voce di prova", localService: true, default: false, voiceURI: "it" } as SpeechSynthesisVoice;
export const ENGLISH = { lang: "en-US", name: "Test voice", localService: true, default: true, voiceURI: "en" } as SpeechSynthesisVoice;

class FakeUtterance {
  voice: SpeechSynthesisVoice | null = null;
  lang = "";
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  text: string;
  constructor(text: string) {
    this.text = text;
  }
}

/** A `speechSynthesis` for the tests: one utterance at a time, and the test says when it starts and ends. */
export function fakeSpeech(voices: SpeechSynthesisVoice[]) {
  let available = voices;
  let current: FakeUtterance | null = null;
  let onVoices: Array<() => void> = [];
  const spoken: Array<{ text: string; voice: string | undefined }> = [];
  const cancel = vi.fn(() => {
    const u = current;
    current = null;
    u?.onerror?.({ error: "interrupted" });
  });
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => available,
    speak: (u: FakeUtterance) => {
      if (current) throw new Error("two readings at once");
      current = u;
      spoken.push({ text: u.text, voice: u.voice?.lang });
    },
    cancel,
    addEventListener: (_: string, l: () => void) => onVoices.push(l),
    removeEventListener: (_: string, l: () => void) => (onVoices = onVoices.filter((x) => x !== l)),
  });
  const end = () =>
    act(() => {
      const u = current;
      current = null;
      u?.onend?.();
    });
  return {
    spoken,
    cancel,
    texts: () => spoken.map((s) => s.text),
    speaking: () => current?.text ?? null,
    start: () => act(() => current?.onstart?.()),
    end,
    /** Lets everything in the queue be read. */
    finish: () => {
      while (current) {
        act(() => current?.onstart?.());
        end();
      }
    },
    fail: (error: string) =>
      act(() => {
        const u = current;
        current = null;
        u?.onerror?.({ error });
      }),
    voicesArrive: (next: SpeechSynthesisVoice[]) =>
      act(() => {
        available = next;
        for (const l of onVoices) l();
      }),
  };
}
