import { sha256Hex } from "../hash.ts";
import { speakableText } from "./speech.ts";

/**
 * What is said for a step, and the key of its recording (docs/algoritmi/voce-cucina.md). The page
 * and the API both use this file: a text prepared in two ways would have two keys, and the page
 * would never find the audio.
 */

export interface SpokenStep {
  section: string | null;
  text: string;
}

const sentence = (text: string) => (/[.!?…:]$/.test(text) ? text : `${text}.`);

/** «Passo 3.», the section when it is not the last one heard, the text of the step. */
export function stepPieces(step: SpokenStep, number: number, sectionHeard: string | null): string[] {
  const section = step.section && step.section !== sectionHeard ? [sentence(speakableText(step.section))] : [];
  return [`Passo ${number}.`, ...section, speakableText(step.text)].filter((p) => p !== "");
}

/** The name of a finished timer. Timer labels are free text: always the device's voice. */
export const timerSentence = (label: string) => sentence(`Timer finito: ${speakableText(label.replaceAll(" · ", ", "))}`);

/** The same text in every version of the voice. */
export const voiceTextHash = (text: string) => sha256Hex(text);

/** The key of a recording: the prepared text and the version of the voice. */
export const voiceKey = (text: string, version: string) => sha256Hex(`${version}\n${text}`);

/** Reading pace the design counts with, characters a second. An estimate, never a measure. */
const CHARS_PER_SECOND = 14;

/** Whole seconds, at least one. */
export const voiceSeconds = (text: string) => Math.max(1, Math.ceil(text.length / CHARS_PER_SECOND));
