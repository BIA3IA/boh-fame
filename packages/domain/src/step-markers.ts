/**
 * Some recipe sites number the photos of the procedure and leave the number in the text of
 * the step, after the word the photo shows: «tritate finemente la cipolla 1 . Trasferitela…»,
 * «un filo d'olio 2 e lasciatela appassire». Imported as they are, those numbers read as
 * quantities. This finds them and takes them out, and leaves the procedure alone whenever it
 * isn't sure: a number lost from a real recipe («vel 1», «Fase 2:») is worse than a marker left.
 *
 * - A **fingerprint** is a number of one or two digits standing alone after a word (or a
 *   closing bracket or quote), followed by a space and then punctuation («cipolla 1 .»,
 *   «mantecato 13 ,»): the way these sites print them, and not how people write («vel 1.»,
 *   «Fase 2:», «giro 3,», «in 3,» have no space before the punctuation).
 * - A **candidate** is a fingerprint, or a number followed by «e»/«ed»/«o» («olio 2 e
 *   lasciatela») unless the word before it counts or measures («impasto 1 e», «per 1 o 2»).
 * - The candidates of the whole procedure, read in order, must count 1, 2, 3… (other numbers in
 *   between are skipped), at least three of them, at least half fingerprints, and every
 *   fingerprint in the procedure must be part of that run. Otherwise nothing changes.
 *
 * Once the markers are gone no fingerprint is left, so a second pass changes nothing.
 */

const CANDIDATE = /(?<=[\p{L})»"'’]) (\d{1,2})(?= [.,;:!?]| (?:e|ed|o)\b)/gu;
const FINGERPRINT = /^ \d{1,2} [.,;:!?]/;
/** Words after which a number is a quantity, a setting or a heading, never a photo. */
const COUNTING_WORD =
  /(?:^|[^\p{L}])(?:vel|velocità|fase|fasi|giorno|giorni|giro|giri|strato|strati|passaggio|passo|step|punto|parte|impasto|ore|ora|minuto|minuti|min|secondi|sec|livello|ripiano|tacca|potenza|numero|n|nr|in|per|da|di|a|circa|tipo)$/iu;
const MIN_MARKERS = 3;

interface Marker {
  step: number;
  index: number;
  length: number;
}

function wordBefore(text: string, index: number): string {
  return /[\p{L}]+$/u.exec(text.slice(Math.max(0, index - 24), index))?.[0] ?? "";
}

export function stripStepPhotoMarkers(steps: readonly string[]): string[] {
  const run: Marker[] = [];
  let fingerprints = 0;
  let fingerprintsInRun = 0;
  let expected = 1;
  steps.forEach((text, step) => {
    for (const m of text.matchAll(CANDIDATE)) {
      const printed = FINGERPRINT.test(text.slice(m.index));
      if (printed) fingerprints += 1;
      // A printed marker is the site's, whatever precedes it; «impasto 1 e» may be the author's.
      if (!printed && COUNTING_WORD.test(` ${wordBefore(text, m.index)}`)) continue;
      if (Number(m[1]) !== expected) continue;
      run.push({ step, index: m.index, length: m[0].length });
      if (printed) fingerprintsInRun += 1;
      expected += 1;
    }
  });
  const sure = run.length >= MIN_MARKERS && fingerprintsInRun * 2 >= run.length && fingerprintsInRun === fingerprints;
  if (!sure) return [...steps];

  return steps.map((text, step) => {
    const here = run.filter((m) => m.step === step);
    if (here.length === 0) return text;
    let out = "";
    let from = 0;
    for (const m of here) {
      out += text.slice(from, m.index);
      from = m.index + m.length;
      // «cipolla 1 . Trasferitela» → «cipolla. Trasferitela»: no space left before the punctuation.
      if (/^ [.,;:!?]/.test(text.slice(from))) from += 1;
    }
    return (out + text.slice(from)).replace(/ {2,}/g, " ").trim();
  });
}
