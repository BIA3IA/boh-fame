import { speechSentences } from "@boh/domain";
import type { Absence } from "./recordings.ts";

/**
 * Whatever can say the steps aloud: the device's own voice (`createDeviceReader`), or recorded files
 * with the device behind them (`createPersonalReader`, docs/algoritmi/voce-cucina.md).
 *
 * Texts come as pieces already in words (`speakableText`): «Passo 3.», the section, the step. The
 * step is a piece of its own so that a recording can be looked up by its text alone.
 */
export interface Reader {
  /**
   * Stops what is being read and reads this. Announcements not finished yet come after it.
   * `onHeard` gets the index of each piece once it has been said to its end.
   */
  read(pieces: string[], onHeard?: (piece: number) => void): void;
  /** Says this once what is being read is over, without cutting it. `id` is for `forget`, `onHeard` as in `read`. */
  announce(pieces: string[], id: string, onHeard?: (piece: number) => void): void;
  /** Drops the announcement with this id, unless it is already being said. */
  forget(id: string): void;
  /** Silence, and nothing left to say. */
  stop(): void;
  /** The reader works from the first subscriber to the last: then it stops and lets go. */
  subscribe(onChange: () => void): () => void;
  /** The same object until something changes. */
  snapshot(): ReaderState;
}

export interface ReaderState {
  /** `waiting`: the voices of the device are not known yet. `none`: there is no Italian one. */
  voice: "unsupported" | "waiting" | "none" | "ready";
  /** True only once the sound has really started. */
  reading: boolean;
  /**
   * `gesture`: the browser wants a tap first. `failed`: it was asked to speak and did not. The others
   * only when the device cannot read instead: `late`, still waiting for a recording, or why there is none.
   */
  problem: "gesture" | "failed" | "late" | Absence | null;
}

/** With no list of voices after this long, there are none (some browsers never say so). */
const VOICES_WAIT_MS = 3_000;
/** Asked to speak and still silent after this long: something is wrong, and the page must say so. */
const START_WAIT_MS = 4_000;
/** Some engines lose an utterance that comes right after a `cancel()`: by now it would be in their queue. */
const LOST_AFTER_MS = 1_000;
/** Some engines never say that they have finished. Far more than the slowest voice needs. */
const endWaitMs = (text: string) => 5_000 + text.length * 200;

/** An Italian voice, never another language: first the ones on the device, then Italy's, then the default. */
export function italianVoice(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const score = (v: SpeechSynthesisVoice) => (v.localService ? 4 : 0) + (/^it[-_]IT/i.test(v.lang) ? 2 : 0) + (v.default ? 1 : 0);
  return voices.filter((v) => /^it(?:[-_]|$)/i.test(v.lang)).sort((a, b) => score(b) - score(a))[0] ?? null;
}

interface Sentence {
  text: string;
  /** The id of an announcement, which outlives a change of step; null in a step. */
  announcement: string | null;
  /** Said to its end. */
  heard?: () => void;
}

/** False only when the browser says that nobody has touched the page yet. */
export const touched = () => navigator.userActivation?.hasBeenActive ?? true;

export function createDeviceReader(): Reader {
  const synth = typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window ? window.speechSynthesis : null;
  let state: ReaderState = { voice: synth ? "waiting" : "unsupported", reading: false, problem: null };
  const listeners = new Set<() => void>();
  let voice: SpeechSynthesisVoice | null = null;
  let queue: Sentence[] = [];
  /** Kept until it ends: Chrome drops the events of an utterance nobody holds. */
  let current: { sentence: Sentence; utterance: SpeechSynthesisUtterance } | null = null;
  let voicesTimer: number | undefined;
  /** Waits for the start of `current`, then for its end. */
  let watchdog: number | undefined;

  const set = (next: Partial<ReaderState>) => {
    if ((Object.keys(next) as Array<keyof ReaderState>).every((k) => state[k] === next[k])) return;
    state = { ...state, ...next };
    for (const l of listeners) l();
  };

  const findVoice = (givenUp = false) => {
    const voices = synth!.getVoices();
    voice = italianVoice(voices);
    if (voice) set({ voice: "ready" });
    else {
      set({ voice: voices.length > 0 || givenUp || state.voice !== "waiting" ? "none" : "waiting" });
      silence();
    }
  };
  const onVoices = () => findVoice();

  /** Stops the sound; `queue` is the caller's business. */
  const hush = () => {
    window.clearTimeout(watchdog);
    if (!current) return;
    // First forget it, so that the events of its end are nobody's.
    current = null;
    synth!.cancel();
  };
  const silence = () => {
    queue = [];
    hush();
    set({ reading: false });
  };

  const next = () => {
    window.clearTimeout(watchdog);
    current = null;
    const sentence = queue.shift();
    if (sentence) say(sentence, true);
    else set({ reading: false });
  };

  const say = (sentence: Sentence, firstTry: boolean) => {
    const utterance = new SpeechSynthesisUtterance(sentence.text);
    utterance.voice = voice;
    utterance.lang = voice!.lang.replace("_", "-");
    let started = false;
    const mine = () => current?.utterance === utterance;
    const over = () => {
      sentence.heard?.();
      next();
    };
    utterance.onstart = () => {
      if (!mine()) return;
      started = true;
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(() => {
        if (!mine()) return;
        hush();
        over();
      }, endWaitMs(sentence.text));
      set({ reading: true, problem: null });
    };
    utterance.onend = () => mine() && over();
    utterance.onerror = (e) => {
      if (!mine()) return;
      const stopped = e.error === "interrupted" || e.error === "canceled";
      // Stopped before a sound: the echo of our own `cancel()`, on some engines.
      if (stopped && !started && firstTry) return say(sentence, false);
      current = null;
      silence();
      // Stopped from outside (another tab of the site): nothing to explain.
      if (!stopped) set({ problem: e.error === "not-allowed" ? "gesture" : "failed" });
    };
    const neverStarted = () => {
      if (!mine()) return;
      if (firstTry && touched()) {
        hush();
        say(sentence, false);
        return;
      }
      silence();
      set({ problem: touched() ? "failed" : "gesture" });
    };
    current = { sentence, utterance };
    window.clearTimeout(watchdog);
    watchdog = window.setTimeout(() => {
      if (!mine()) return;
      if (firstTry && !synth!.speaking && !synth!.pending) say(sentence, false);
      else watchdog = window.setTimeout(neverStarted, START_WAIT_MS - LOST_AFTER_MS);
    }, LOST_AFTER_MS);
    synth!.speak(utterance);
  };

  const sentences = (pieces: string[], announcement: string | null, onHeard?: (piece: number) => void) =>
    pieces.flatMap((piece, i) =>
      speechSentences(piece).map((text, j, all): Sentence => ({ text, announcement, heard: j === all.length - 1 ? () => onHeard?.(i) : undefined })),
    );
  const canSpeak = () => listeners.size > 0 && voice !== null && document.visibilityState !== "hidden";

  // A hidden page goes quiet and stays quiet: coming back, «Rileggi» is there.
  const onHidden = () => document.visibilityState === "hidden" && silence();
  // The tap that was missing, whatever it was for: the page reads its step when `problem` goes.
  const onGesture = () => state.problem === "gesture" && touched() && set({ problem: null });

  const connect = () => {
    if (!synth) return;
    // Up to Safari 15 `speechSynthesis` is not an event target.
    if (synth.addEventListener) synth.addEventListener("voiceschanged", onVoices);
    else synth.onvoiceschanged = onVoices;
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", silence);
    window.addEventListener("click", onGesture);
    window.addEventListener("keydown", onGesture);
    findVoice();
    if (state.voice === "waiting") voicesTimer = window.setTimeout(() => findVoice(true), VOICES_WAIT_MS);
  };
  const disconnect = () => {
    if (!synth) return;
    silence();
    window.clearTimeout(voicesTimer);
    if (synth.removeEventListener) synth.removeEventListener("voiceschanged", onVoices);
    else synth.onvoiceschanged = null;
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", silence);
    window.removeEventListener("click", onGesture);
    window.removeEventListener("keydown", onGesture);
  };

  return {
    read(pieces, onHeard) {
      if (!canSpeak()) return;
      const pending = [...(current ? [current.sentence] : []), ...queue].filter((s) => s.announcement !== null);
      hush();
      queue = [...sentences(pieces, null, onHeard), ...pending];
      if (!touched()) {
        silence();
        set({ problem: "gesture" });
        return;
      }
      set({ problem: null });
      next();
    },
    announce(pieces, id, onHeard) {
      if (!canSpeak() || !touched()) return;
      queue.push(...sentences(pieces, id, onHeard));
      if (!current) next();
    },
    forget(id) {
      queue = queue.filter((s) => s.announcement !== id);
      // Already being said: it may finish, but a change of step does not say it again.
      if (current?.sentence.announcement === id) current.sentence.announcement = null;
    },
    stop: silence,
    subscribe(onChange) {
      listeners.add(onChange);
      if (listeners.size === 1) connect();
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) disconnect();
      };
    },
    snapshot: () => state,
  };
}
