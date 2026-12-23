import type { CookingTimer, RecipeDetail } from "@boh/contracts";
import { stepPieces, timerSentence } from "@boh/domain";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePreference } from "../../lib/preferences.ts";
import { createPersonalReader } from "./personal-reader.ts";
import { createDeviceReader } from "./reader.ts";
import { createRecordings } from "./recordings.ts";

type Step = NonNullable<RecipeDetail["steps"]>[number];

/** The three beeps of a finished timer, before the voice says which one it was. */
const RING_MS = 1_100;

/** «Passo 2 · 5 min» → «Timer finito: Passo 2, 5 minuti.» */
const timerPieces = (t: CookingTimer) => [timerSentence(t.label)];

/**
 * «Leggi i passi»: reads the step on screen, and again whenever it changes. `step` is null when
 * there is nothing to read (loading, or the cooking is over): then finished timers are not named either.
 *
 * `personal` is the recipe whose recordings may be looked for, null when only the device reads
 * (no account, or the site has no personal voice). `next` is the step after, to have it ready.
 */
export function useStepVoice(step: Step | null, number: number, timers: CookingTimer[] | undefined, personal: string | null = null, next: Step | null = null) {
  const recordings = useMemo(() => (personal ? createRecordings(personal) : null), [personal]);
  // Read at each step, so that the reader (and what it is saying) outlives the answer about the account.
  const source = useRef(recordings);
  source.current = recordings;
  // The one place that chooses who reads (docs/algoritmi/voce-cucina.md).
  const [reader] = useState(() => createPersonalReader(createDeviceReader(), () => source.current));
  const { voice, reading, problem } = useSyncExternalStore(reader.subscribe, reader.snapshot);
  const [stored, setStored] = usePreference("cookVoice");
  const supported = voice !== "unsupported";
  const wanted = supported && stored === "1";
  const on = wanted && voice === "ready";

  const last = useRef<{ step: Step; pieces: string[] } | null>(null);
  const sectionHeard = useRef<string | null>(null);
  const waitsForTap = problem === "gesture";
  const readLast = useCallback(() => {
    if (!last.current) return;
    const { step: said, pieces } = last.current;
    // The piece after «Passo 3.» is the section, or the text of a step that did not need it.
    reader.read(pieces, (piece) => {
      if (piece === 1) sectionHeard.current = said.section;
    });
  }, [reader]);
  useEffect(() => {
    if (!on || !step || waitsForTap) {
      reader.stop();
      return;
    }
    // The same step again («Rileggi», the switch off and on) is said the same way, section included.
    if (last.current?.step.id !== step.id) last.current = { step, pieces: stepPieces(step, number, sectionHeard.current) };
    readLast();
  }, [reader, on, step, number, waitsForTap, readLast]);

  // Only the next step, and after this one has its files: the page never downloads a recipe ahead.
  const nextPieces = on && step && next && !waitsForTap ? JSON.stringify(stepPieces(next, number + 1, step.section)) : null;
  useEffect(() => {
    if (!nextPieces || !recordings || !last.current) return;
    let left = false;
    void Promise.resolve(recordings.clips(last.current.pieces)).then(() => {
      if (!left) void recordings.clips(JSON.parse(nextPieces) as string[]);
    });
    return () => {
      left = true;
    };
  }, [recordings, nextPieces]);

  /** Finished timers still to be named: while the beeps last, or (`wait` null) until the voices are known. */
  const due = useRef(new Map<string, { timer: CookingTimer; wait: number | null }>());
  const forgetAll = useCallback(() => {
    for (const { wait } of due.current.values()) if (wait !== null) window.clearTimeout(wait);
    due.current.clear();
  }, []);
  const names = wanted && step !== null && (voice === "ready" || voice === "waiting");
  useEffect(() => (names ? forgetAll : undefined), [names, forgetAll]);
  const announceTimer = useCallback(
    (timer: CookingTimer, rang: boolean) => {
      if (!names) return;
      const wait = window.setTimeout(
        () => {
          if (reader.snapshot().voice === "ready") {
            due.current.delete(timer.id);
            reader.announce(timerPieces(timer), timer.id);
          } else due.current.set(timer.id, { timer, wait: null });
        },
        rang ? RING_MS : 0,
      );
      due.current.set(timer.id, { timer, wait });
    },
    [names, reader],
  );
  // After the effect that reads the step: the names come after it.
  useEffect(() => {
    if (!on) return;
    for (const [id, { timer, wait }] of due.current) {
      if (wait !== null) continue;
      due.current.delete(id);
      reader.announce(timerPieces(timer), id);
    }
  }, [on, reader]);
  // «Azzera»: that timer has nothing more to say.
  const known = useRef<string[]>([]);
  useEffect(() => {
    const ids = (timers ?? []).map((t) => t.id);
    for (const id of known.current) {
      if (ids.includes(id)) continue;
      const wait = due.current.get(id)?.wait;
      if (wait != null) window.clearTimeout(wait);
      due.current.delete(id);
      reader.forget(id);
    }
    known.current = ids;
  }, [timers, reader]);

  return {
    supported,
    wanted,
    setWanted: (v: boolean) => setStored(v ? "1" : null),
    /** There is a voice and it is on: «Rileggi» makes sense. */
    on,
    reading,
    /** One line for whoever turned it on and hears nothing. */
    notice: !wanted
      ? null
      : voice === "none"
        ? "Qui non c'è una voce italiana, quindi non leggo. Puoi aggiungerne una dalle impostazioni del dispositivo."
        : problem === "gesture"
          ? "Tocca un punto qualsiasi della pagina e comincio a leggere."
          : problem === "failed"
            ? "La voce non è partita. Riprova con «Rileggi»."
            : null,
    announceTimer,
    /** «Ferma»: silence, also for the timers that were about to be named. */
    stop: () => {
      forgetAll();
      reader.stop();
    },
    again: () => {
      // While it waits for a tap, this very tap makes the effect above read.
      if (!waitsForTap) readLast();
    },
  };
}
