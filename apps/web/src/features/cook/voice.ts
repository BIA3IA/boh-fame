import type { CookingTimer, RecipeDetail } from "@boh/contracts";
import { speakableText } from "@boh/domain";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePreference } from "../../lib/preferences.ts";
import { createDeviceReader } from "./reader.ts";

type Step = NonNullable<RecipeDetail["steps"]>[number];

/** The three beeps of a finished timer, before the voice says which one it was. */
const RING_MS = 1_100;

const sentence = (text: string) => (/[.!?…:]$/.test(text) ? text : `${text}.`);

/** «Passo 3.», the section when it is not the one read before, the text of the step. */
export function stepPieces(step: Step, number: number, sectionBefore: string | null): string[] {
  const section = step.section && step.section !== sectionBefore ? [sentence(speakableText(step.section))] : [];
  return [`Passo ${number}.`, ...section, speakableText(step.text)].filter((p) => p !== "");
}

/** «Passo 2 · 5 min» → «Timer finito: Passo 2, 5 minuti.» */
export const timerPieces = (t: CookingTimer) => [sentence(`Timer finito: ${speakableText(t.label.replaceAll(" · ", ", "))}`)];

/**
 * «Leggi i passi»: reads the step on screen, and again whenever it changes. `step` is null when
 * there is nothing to read (loading, or the cooking is over).
 */
export function useStepVoice(step: Step | null, number: number) {
  // The one place that chooses who reads (docs/algoritmi/voce-cucina.md).
  const [reader] = useState(createDeviceReader);
  const { voice, reading, problem } = useSyncExternalStore(reader.subscribe, reader.snapshot);
  const [stored, setStored] = usePreference("cookVoice");
  const supported = voice !== "unsupported";
  const wanted = supported && stored === "1";
  const on = wanted && voice === "ready";

  const last = useRef<{ step: Step; pieces: string[] } | null>(null);
  const waitsForTap = problem === "gesture";
  useEffect(() => {
    if (!on || !step || waitsForTap) {
      reader.stop();
      return;
    }
    // The same step again («Rileggi», the switch off and on) is said the same way, section included.
    if (last.current?.step.id !== step.id) last.current = { step, pieces: stepPieces(step, number, last.current?.step.section ?? null) };
    reader.read(last.current.pieces);
  }, [reader, on, step, number, waitsForTap]);

  const rings = useRef(new Set<number>());
  useEffect(() => {
    const pending = rings.current;
    return () => {
      for (const id of pending) window.clearTimeout(id);
      pending.clear();
    };
  }, [on]);
  const announceTimer = useCallback(
    (timer: CookingTimer, rang: boolean) => {
      if (!on) return;
      const id = window.setTimeout(
        () => {
          rings.current.delete(id);
          reader.announce(timerPieces(timer));
        },
        rang ? RING_MS : 0,
      );
      rings.current.add(id);
    },
    [on, reader],
  );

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
    stop: reader.stop,
    again: () => {
      // While it waits for a tap, this very tap makes the effect above read.
      if (last.current && !waitsForTap) reader.read(last.current.pieces);
    },
  };
}
