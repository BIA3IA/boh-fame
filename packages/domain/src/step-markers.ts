/**
 * Some recipe sites number the photos of the procedure and leave the number in the text of
 * the step, after what the photo shows: «tritate finemente la cipolla 1 . Trasferitela…»,
 * «un filo d'olio 2 e lasciatela appassire», «il prezzemolo 7 8 .», «di circa 1 cm (7-8).».
 * Imported as they are, those numbers read as quantities. This takes them out one by one: a
 * marker nobody can place does not keep the others in. A real quantity must never go: when the
 * words leave a doubt the number stays.
 *
 * - **Printed**: a number of one or two digits (or a run of them) on its own after a word,
 *   followed by a space and then punctuation («cipolla 1 .», «mantecato 13 ,»), the way these
 *   sites print them and not how people write («vel 1.», «Fase 2:», «in 3,» have no space
 *   there). It goes, unless the word before it sets something («minuti 20 .») and it is not
 *   near the numbering around it.
 * - **In the text**: any other lone number, only in a procedure that has printed ones. It never
 *   goes when it measures or counts what follows («per 7 minuti», «3 alla volta», «2 o 3
 *   volte») or comes after a word that asks for a quantity («i 2 tuorli», «in 2 e», «Ricavatene
 *   12 e»). Otherwise it goes when the numbering of the procedure agrees: near it if the
 *   sentence goes on after a noun («olio 2 e lasciatela»), right next to it after a verb or
 *   before a noun («Mescolate 8 e unite», «lievitazione 19 stendete»), and only in a gap of
 *   exactly one where the words could mean either («le altre 17 e», «i restanti 3 e», «(3)»).
 *
 * Without a printed marker in the procedure nothing changes. Cleaned text has none left, so a
 * second pass changes nothing. The time is linear in the length of the text.
 */

/** A lone number or range after a word; in brackets it is taken with them. */
const NUMBER = /(?<=[\p{L}\p{N})»"'’”°%.]) +(?:\( ?([1-9]\d?)(?:[-–]([1-9]\d?))?(?: ?\)|(?=\. \p{Lu}))|([1-9]\d?)(?:[-–]([1-9]\d?))?(?![\p{L}\p{N}°%/\-–]|[.,]\d))/gu;
const PRINTED_AFTER = /^ +[.,;:!?)…]/;

/** Words that make a printed number the author's, unless it continues the numbering. */
const SETS =
  /^(?:vel|velocità|fase|fasi|giorno|giorni|giro|giri|strato|strati|passaggio|passo|step|punto|parte|impasto|ore|ora|minuto|minuti|min|secondi|sec|livello|ripiano|tacca|potenza|numero|n|nr|tipo|persone|porzioni|dosi|in|per|da|di|a|circa)$/iu;
/** Words that ask for a quantity: no photo number comes right after one. */
const INTRODUCES =
  /^(?:vel|velocità|fase|fasi|giorno|giorni|giro|giri|strato|strati|passaggio|passo|step|punto|livello|ripiano|tacca|potenza|numero|n|nr|tipo|persone|porzioni|dosi|diametr\p{L}*|larg[oahi]\p{L}?|lung[oahi]\p{L}?|alt[oaie]|lato|temperatura|peso|gas|in|per|da|dal|dalle|di|a|ad|al|circa|almeno|massimo|minimo|quasi|oltre|meglio|solo|soli|sole|poi|altri|altre|ultimi|ultime|primi|prime|ogni|tutti|tutte|i|gli|le|dei|degli|delle|ai|agli|alle|nei|nelle|sui|sulle|con|e|ed|o|oppure|tra|fra|vostri|vostre|verranno|vengono|saranno|sono|servono|occorrono|così|quindi|infine|dopodiché|su|x)$/iu;
/** «minuti 20 e», «cm 24 e»: the unit comes first. Not in «per 10 minuti 7 e», where it has its number. */
const UNIT = /^(?:ore|minuti|min|secondi|sec|gradi|grammi|gr?|kg|ml|cl|dl|cm|mm)$/iu;
const HAS_ITS_NUMBER = /(?:\d|(?<!\p{L})(?:poch[ie]|alcun[ie]|qualche|divers[ie]|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|un paio di)) ?$/iu;
/** «Ricavatene 12», «Ne otterrete 20 in tutto». */
const COUNTS_THEM = /(?:(?:[aei]te|[ae]ndo|[aei]r)ne|(?<!\p{L})(?:ne \p{L}+|in tutto|in totale))$/iu;
/** Nouns and adjectives that only look like a verb with «ne». */
const NOT_A_VERB = /^(?:carne|esterne|interne|lanterne|cisterne|moderne)$/iu;
/** «Fate così per le altre 17 e friggete»: a quantity or a photo, the words can't say which. */
const EITHER = /^(?:altr[ie]|ancora|restanti|rimanenti|parte|impasto|bocchetta|spessor\p{L}*|altezz\p{L}*|larghezz\p{L}*|lunghezz\p{L}*)$/iu;
const SOME_PART = /(?:altra|piccola|buona|da) parte$/iu;
/** What a number before it counts or measures. */
const MEASURED =
  /^ *(?:[x×]|(?:g|gr|kg|mg|ml|cl|dl|l(?!['’])|lt|cm|mm|m|h|min|sec|minut[oi]|or[ae]|second[oi]|giorn[oi]|settiman[ae]|mes[ei]|gradi|gramm[oi]|chil[oi]|litr[oi]|centimetr[oi]|millimetr[oi]|cucchiai\p{L}*|bicchier\p{L}*|pizzic\p{L}+|tazz\p{L}+|volt[ae]|part[ie]|person[ae]|porzion[ei]|pezz[oi]|spicchi\p{L}*|fogli[ae]|fett[ae]|uov[ao]|tuorl[oi]|album[ei]|(?:per|alla) volta|a testa|dopo l['’]altr[oa]|da un lato|per (?:lato|parte|teglia|piatto|strato|spiedino|bicchiere|porzione|commensale)|per \d+(?:[.,]\d+)? ?cm|in (?:tutto|totale)|al massimo|circa|da parte)(?!\p{L})|[oe] (?:\d|mezz|più|meno|meglio)|o (?:anche|ancora)(?!\p{L})|[-–] ?\d)/iu;
const VERB = /(?:(?:[aei]te|[ae]ndo|[aei]r)(?:l[oaie]|ne|vi|ci|gli)?|[aei]re|mente)$/iu;
/** After these not even a verb leaves a count behind: «impastando 5 fino ad ottenere». */
const UNTIL = /^ +(?:fino|finché|affinché)(?!\p{L})/iu;
/** What can follow a marker: the sentence goes on, nothing is counted. */
const GOES_ON =
  /^(?:$| *[(.,;:!?…]| +(?:e|ed|o|oppure|in|nel\p{L}*|con|col|per|a|ad|al|all\p{L}*|di|da|dal\p{L}*|su|sul\p{L}*|tra|fra|fino|finché|sino|poi|quindi|così|dopodiché|perciò|mentre|senza|che|ma|se|dopo|prima|bene|anche|il|lo|la|i|gli|le|l|un|uno|una|ancora|abbastanza|mettete|unite|aggiungete|versate|mescolate|lasciate|stendete|cuocete|coprite|potete|procedete|proseguite|togliete|trasferite|eliminate|\p{L}{2,20}[aei]rete|\p{L}{2,20}[aei]te(?:l[oaie]|ne|vi|ci|gli)|\p{L}{2,20}[ae]ndo(?:l[oaie]|ne|vi|ci|gli)?)(?!\p{L}))/iu;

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
  kind: "marker" | "near" | "next" | "between" | "never";
}

function kindOf(text: string, m: RegExpExecArray, first: number, last: number): Found["kind"] {
  if (last !== first && last !== first + 1) return "never";
  const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
  const head = text.slice(Math.max(0, m.index - 40), m.index);
  const before = /\p{L}+$/u.exec(head)?.[0] ?? "";
  const bracket = m[1] !== undefined;
  if (!bracket && PRINTED_AFTER.test(after)) return SETS.test(before) ? "near" : "marker";
  // «A 2 a 2».
  if (new RegExp(`^ +a ${first}(?!\\d)`, "u").test(after)) return "never";
  if (MEASURED.test(after) || (COUNTS_THEM.test(head) && !NOT_A_VERB.test(before)) || head.endsWith(".")) return "never";
  if (UNIT.test(before) && !HAS_ITS_NUMBER.test(head.slice(0, -before.length))) return "never";
  const goesOn = GOES_ON.test(after);
  if (EITHER.test(before) && !SOME_PART.test(head)) return goesOn ? "between" : "never";
  if (INTRODUCES.test(before)) return "never";
  // «uova (3) e»: people write quantities in brackets too, but not with a space inside: «( 3)».
  if (bracket) return m[0].includes("( ") ? "near" : last === first ? "between" : "next";
  if (VERB.test(before) && !NOT_A_VERB.test(before)) return UNTIL.test(after) ? "near" : goesOn ? "next" : "never";
  return goesOn ? "near" : "between";
}

function numbersIn(text: string, step: number): Found[] {
  const found = [...text.matchAll(NUMBER)].map((m): Found => {
    const first = Number(m[1] ?? m[3]);
    const last = Number(m[2] ?? m[4] ?? first);
    return { step, index: m.index, length: m[0].length, first, last, kind: kindOf(text, m, first, last) };
  });
  // «prezzemolo 7 8 .», «olio 2 e 3 .»: the numbers right before a printed one are printed with it.
  for (let i = found.length - 2; i >= 0; i -= 1) {
    const [f, next] = [found[i]!, found[i + 1]!];
    if (f.last + 1 !== next.first) continue;
    const end = f.index + f.length;
    if (end === next.index) f.kind = next.kind;
    else if (next.kind === "marker" && next.index - end < 4 && /^ *e$/.test(text.slice(end, next.index))) {
      const before = /\p{L}+$/u.exec(text.slice(Math.max(0, f.index - 40), f.index))?.[0] ?? "";
      if (INTRODUCES.test(before) || VERB.test(before) || UNIT.test(before)) continue;
      f.kind = "marker";
      f.length = next.index - f.index;
    }
  }
  return found;
}

function agrees(f: Found, before: number, after: number): boolean {
  if (f.kind === "between") return f.first === before + 1 && f.last === after - 1;
  if (f.kind === "next") return f.first >= before && f.last <= after && (f.first <= before + 1 || f.last >= after - 1);
  return f.kind === "near" && (Math.abs(f.first - before) <= 3 || Math.abs(after - f.last) <= 3);
}

/** One pass each way: a marker found can place the one after it, then the one before. */
function placeOnce(found: Found[], withGaps: boolean): void {
  const following = new Array<number>(found.length);
  for (let i = found.length - 1, next = Infinity; i >= 0; i -= 1) {
    following[i] = next;
    if (found[i]!.kind === "marker") next = found[i]!.first;
  }
  const preceding = new Array<number>(found.length);
  let last = 0;
  for (const [i, f] of found.entries()) {
    preceding[i] = last;
    if (f.kind !== "marker" && (withGaps || f.kind !== "between") && agrees(f, last, following[i]!)) f.kind = "marker";
    if (f.kind === "marker") last = f.last;
  }
  for (let i = found.length - 1, next = Infinity; i >= 0; i -= 1) {
    const f = found[i]!;
    if (f.kind !== "marker" && (withGaps || f.kind !== "between") && agrees(f, preceding[i]!, next)) f.kind = "marker";
    if (f.kind === "marker") next = f.first;
  }
}

/**
 * The gaps last: before «l'olio 2 e» is placed, a gap of one seems open for the «2 giri» in front of
 * it. Each twice, for two in a row that place each other; a fixed number of passes keeps the time linear.
 */
function place(found: Found[]): void {
  for (const withGaps of [false, false, true, true]) placeOnce(found, withGaps);
}

export function stripStepPhotoMarkers(steps: readonly string[]): string[] {
  const found = steps.map((text, step) => numbersIn(text, step));
  if (!found.some((list) => list.some((f) => f.kind === "marker"))) return [...steps];
  place(found.flat());

  return steps.map((text, step) => {
    const here = found[step]!.filter((f) => f.kind === "marker");
    if (here.length === 0) return text;
    const parts: string[] = [];
    let from = 0;
    for (const f of here) {
      parts.push(text.slice(from, f.index));
      const stopBefore = text[f.index - 1] === ".";
      from = f.index + f.length;
      // «cipolla 1 . Trasferitela» → «cipolla. Trasferitela»: no space left before the punctuation.
      while (text[from] === " " && /[ .,;:!?)…]/.test(text[from + 1] ?? "")) from += 1;
      // «(che copra il fondo). 2 . Lasciatela»: one full stop is enough.
      if (stopBefore && text[from] === ".") from += 1;
    }
    parts.push(text.slice(from));
    return parts.join("").replace(/ {2,}/g, " ").trim();
  });
}
