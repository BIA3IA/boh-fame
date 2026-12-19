/**
 * Some recipe sites number the photos of the procedure and leave the number in the text of
 * the step, after the word the photo shows: «tritate finemente la cipolla 1 . Trasferitela…»,
 * «un filo d'olio 2 e lasciatela appassire». Imported as they are, those numbers read as
 * quantities. This finds them and takes them out.
 *
 * A number counts as a photo marker only when all of these hold:
 * - it stands alone after a word, and is followed by punctuation, the end of the step, or
 *   «e»/«ed»/«o» (a quantity is followed by what it counts: «circa 5 minuti», «2 uova»);
 * - the markers of the whole procedure, read in order, count 1, 2, 3… (other numbers in
 *   between are skipped: «per circa 5 minuti» sits between marker 2 and marker 3);
 * - there are at least three of them.
 * A procedure without such a run comes back unchanged, so running it twice changes nothing.
 */

const CANDIDATE = /(?<=[\p{L}'’]) (\d{1,2})(?= ?[.,;:!?)]| (?:e|ed|o)\b|$)/gu;
const MIN_MARKERS = 3;

interface Marker {
  step: number;
  index: number;
  length: number;
}

export function stripStepPhotoMarkers(steps: readonly string[]): string[] {
  const found: Marker[] = [];
  let expected = 1;
  steps.forEach((text, step) => {
    for (const m of text.matchAll(CANDIDATE)) {
      if (Number(m[1]) !== expected) continue;
      found.push({ step, index: m.index, length: m[0].length });
      expected += 1;
    }
  });
  if (found.length < MIN_MARKERS) return [...steps];

  return steps.map((text, step) => {
    const here = found.filter((m) => m.step === step);
    if (here.length === 0) return text;
    let out = "";
    let from = 0;
    for (const m of here) {
      out += text.slice(from, m.index);
      from = m.index + m.length;
      // «cipolla 1 . Trasferitela» → «cipolla. Trasferitela»: no space left before the punctuation.
      if (/^ [.,;:!?)]/.test(text.slice(from))) from += 1;
    }
    return (out + text.slice(from)).replace(/ {2,}/g, " ").trim();
  });
}
