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

/** A `speechSynthesis` for the tests: one utterance at a time, and the test says when it starts and ends.
 * `oldSafari`: no `addEventListener`, only `onvoiceschanged`. */
export function fakeSpeech(voices: SpeechSynthesisVoice[], { oldSafari = false } = {}) {
  let available = voices;
  let current: FakeUtterance | null = null;
  let started = false;
  let onVoices: Array<() => void> = [];
  const spoken: Array<{ text: string; voice: string | undefined }> = [];
  const cancel = vi.fn(() => {
    const u = current;
    current = null;
    u?.onerror?.({ error: "interrupted" });
  });
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  const synth = {
    onvoiceschanged: null as (() => void) | null,
    get speaking() {
      return current !== null && started;
    },
    get pending() {
      return current !== null && !started;
    },
    getVoices: () => available,
    speak: (u: FakeUtterance) => {
      if (current) throw new Error("two readings at once");
      current = u;
      started = false;
      spoken.push({ text: u.text, voice: u.voice?.lang });
    },
    cancel,
    ...(oldSafari
      ? {}
      : {
          addEventListener: (_: string, l: () => void) => onVoices.push(l),
          removeEventListener: (_: string, l: () => void) => (onVoices = onVoices.filter((x) => x !== l)),
        }),
  };
  vi.stubGlobal("speechSynthesis", synth);
  const start = () =>
    act(() => {
      started = true;
      current?.onstart?.();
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
    start,
    /** The engine loses the utterance and says nothing. */
    lose: () => (current = null),
    end,
    /** Lets everything in the queue be read. */
    finish: () => {
      while (current) {
        start();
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
        synth.onvoiceschanged?.();
        for (const l of onVoices) l();
      }),
  };
}
