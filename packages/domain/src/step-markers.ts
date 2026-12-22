/**
 * Some recipe sites number the photos of the procedure and leave the number in the text of
 * the step, after what the photo shows: «tritate finemente la cipolla 1 . Trasferitela…»,
 * «un filo d'olio 2 e lasciatela appassire», «il prezzemolo 7 8 .», «di circa 1 cm (7-8).».
 * Imported as they are, those numbers read as quantities. This takes them out one by one: a
 * marker nobody can place does not keep the others in.
 *
 * - **Printed**: a number of one or two digits (or a run of them) on its own after a word,
 *   followed by a space and then punctuation («cipolla 1 .», «mantecato 13 ,»), the way these
 *   sites print them and not how people write («vel 1.», «Fase 2:», «in 3,» have no space
 *   there). It goes, unless the word before it sets something («minuti 20 .») and it is not
 *   near the numbering around it.
 * - **In the text**: any other lone number, only in a procedure that has printed ones, and never
 *   one that measures or counts what follows («per 7 minuti», «i 2 tuorli», «2 o 3 volte»).
 *   With the sentence going on after it («olio 2 e lasciatela», «frigo 7 per un'ora») it goes
 *   wherever it is; followed by something else («lievitazione 19 stendete», «riempite 4
 *   stampini»), or after a word that introduces quantities («le altre 17 e»), only when it
 *   continues the numbering.
 *
 * Without a printed marker in the procedure nothing changes. Cleaned text has none left, so a
 * second pass changes nothing.
 */

/** A lone number or range after a word; in brackets it is taken with them. */
const NUMBER = /(?<=[\p{L}\p{N})»"'’”°%.]) (?:\( ?([1-9]\d?)(?:[-–]([1-9]\d?))?(?: ?\)|(?=\. \p{Lu}))|([1-9]\d?)(?:[-–]([1-9]\d?))?(?![\p{L}\p{N}°%/\-–]|[.,]\d))/gu;
const PRINTED_AFTER = /^ +[.,;:!?)]/;

/** Words that make a printed number the author's, unless it continues the numbering. */
const SETS =
  /^(?:vel|velocità|fase|fasi|giorno|giorni|giro|giri|strato|strati|passaggio|passo|step|punto|parte|impasto|ore|ora|minuto|minuti|min|secondi|sec|livello|ripiano|tacca|potenza|numero|n|nr|tipo|persone|porzioni|dosi|in|per|da|di|a|circa)$/iu;
/** Words that introduce a quantity. */
const INTRODUCES =
  /^(?:vel|velocità|fase|fasi|giorno|giorni|giro|giri|strato|strati|passaggio|passo|step|punto|parte|impasto|livello|ripiano|tacca|potenza|numero|n|nr|tipo|persone|porzioni|dosi|spessor\p{L}*|diametr\p{L}*|altezz\p{L}*|larghezz\p{L}*|lunghezz\p{L}*|lato|temperatura|peso|gas|in|per|da|di|a|ad|al|circa|almeno|massimo|minimo|quasi|oltre|solo|soli|sole|altri|altre|ultimi|ultime|primi|prime|ogni|tutti|tutte|i|gli|le|dei|degli|delle|ai|agli|alle|nei|nelle|sui|sulle|con|e|ed|o|oppure|tra|fra|vostri|vostre)$/iu;
/** What a number before it counts or measures. */
const MEASURED =
  /^ ?(?:[x×]|(?:g|gr|kg|mg|ml|cl|dl|l|lt|cm|mm|m|h|min|sec|minut[oi]|or[ae]|second[oi]|giorn[oi]|settiman[ae]|mes[ei]|gradi|gramm[oi]|chil[oi]|litr[oi]|centimetr[oi]|millimetr[oi]|cucchiai\p{L}*|bicchier\p{L}*|pizzic\p{L}+|tazz\p{L}+|volt[ae]|part[ie]|person[ae]|porzion[ei]|pezz[oi]|spicchi\p{L}*|fogli[ae]|fett[ae]|uov[ao]|tuorl[oi]|album[ei])(?!\p{L})|[oe] (?:\d|mezz)|[-–] ?\d)/iu;
const VERB = /(?:(?:[aei]te|[ae]ndo|[aei]r)(?:l[oaie]|ne|vi|ci|gli)?|[aei]re|mente)$/iu;
/** What can follow a marker that comes right after a verb: the sentence goes on, nothing is counted. */
const GOES_ON =
  /^(?:$| ?[(.,;:!?]| (?:e|ed|o|oppure|in|nel\p{L}*|con|col|per|a|ad|al|all\p{L}*|di|da|dal\p{L}*|su|sul\p{L}*|tra|fra|fino|finché|sino|poi|quindi|così|dopodiché|perciò|mentre|senza|il|lo|la|i|gli|le|l|un|uno|una|ancora|\p{L}+(?:[aei]te(?:l[oaie]|ne|vi|ci|gli)?|[ae]ndo(?:l[oaie]|ne|vi|ci|gli)?))(?!\p{L}))/iu;

/** Printed markers from which the site surely numbers its photos. */
const SURE_FROM = 2;

type Kind = "marker" | "near" | "next" | "between" | "never";

interface Found {
  step: number;
  index: number;
  length: number;
  first: number;
  last: number;
  /**
   * `marker` goes; the others go when the numbering agrees: `near` a marker around it (at most
   * three away), the `next` of one of them, or exactly `between` the two.
   */
  kind: Kind;
}

function kindOf(text: string, m: RegExpExecArray, first: number, last: number, sure: boolean): Kind {
  if (last !== first && last !== first + 1) return "never";
  const after = text.slice(m.index + m[0].length);
  const before = /\p{L}+$/u.exec(text.slice(Math.max(0, m.index - 24), m.index))?.[0] ?? "";
  if (m[1] !== undefined) return "near";
  if (PRINTED_AFTER.test(after)) return SETS.test(before) ? "near" : "marker";
  if (MEASURED.test(after) || text[m.index - 1] === ".") return "never";
  const goesOn = GOES_ON.test(after);
  if (INTRODUCES.test(before)) return goesOn ? "between" : "never";
  if (goesOn) return sure ? "marker" : "next";
  return VERB.test(before) ? "never" : "next";
}

function numbersIn(text: string, step: number, sure: boolean): Found[] {
  const found = [...text.matchAll(NUMBER)].map((m): Found => {
    const first = Number(m[1] ?? m[3]);
    const last = Number(m[2] ?? m[4] ?? first);
    return { step, index: m.index, length: m[0].length, first, last, kind: kindOf(text, m, first, last, sure) };
  });
  // «prezzemolo 7 8 .»: the numbers right before a printed one are printed with it.
  for (let i = found.length - 2; i >= 0; i -= 1) {
    const [f, next] = [found[i]!, found[i + 1]!];
    if (f.index + f.length === next.index && f.last + 1 === next.first) f.kind = next.kind;
  }
  return found;
}

function agrees(f: Found, before: number, after: number): boolean {
  if (f.kind === "between") return f.first === before + 1 && f.last === after - 1;
  if (f.kind === "next") return f.first > before && f.last < after && (f.first === before + 1 || f.last === after - 1);
  return f.kind === "near" && (Math.abs(f.first - before) <= 3 || Math.abs(after - f.last) <= 3);
}

export function stripStepPhotoMarkers(steps: readonly string[]): string[] {
  const printed = steps.flatMap((text, step) => numbersIn(text, step, false)).filter((f) => f.kind === "marker").length;
  if (printed === 0) return [...steps];
  const found = steps.flatMap((text, step) => numbersIn(text, step, printed >= SURE_FROM));

  for (let again = true; again; ) {
    again = false;
    for (const [i, f] of found.entries()) {
      if (f.kind === "marker" || f.kind === "never") continue;
      const before = found.slice(0, i).findLast((x) => x.kind === "marker")?.last ?? 0;
      const after = found.slice(i + 1).find((x) => x.kind === "marker")?.first ?? Infinity;
      if (!agrees(f, before, after)) continue;
      f.kind = "marker";
      again = true;
    }
  }

  return steps.map((text, step) => {
    const here = found.filter((f) => f.kind === "marker" && f.step === step);
    if (here.length === 0) return text;
    let out = "";
    let from = 0;
    for (const f of here) {
      out += text.slice(from, f.index);
      from = f.index + f.length;
      // «cipolla 1 . Trasferitela» → «cipolla. Trasferitela»: no space left before the punctuation.
      from += /^ +(?=[.,;:!?)])/.exec(text.slice(from))?.[0].length ?? 0;
      // «(che copra il fondo). 2 . Lasciatela»: one full stop is enough.
      if (out.endsWith(".") && text[from] === ".") from += 1;
    }
    return (out + text.slice(from)).replace(/ {2,}/g, " ").trim();
  });
}
