/**
 * The language of a video caption or transcript, and the English and Romanian
 * kitchen units read into the ones of `units.ts` (docs/decisions.md, «Didascalie
 * TikTok», 20/12/2026).
 *
 * Pure and small on purpose: a few frequent words per language, no model. It only
 * has to tell Italian from English and Romanian well enough to say «translate the
 * ingredient names» on the review screen and to ask the AI step (when it is on)
 * for an Italian draft. Anything else, or too little text, is unknown (null).
 */

export type CaptionLanguage = "it" | "en" | "ro";

/** Italian names for the review notes («La didascalia è in inglese»). */
export const LANGUAGE_NAMES_IT: Readonly<Record<string, string>> = {
  it: "italiano",
  en: "inglese",
  ro: "rumeno",
  es: "spagnolo",
  fr: "francese",
  de: "tedesco",
  pt: "portoghese",
};

// Words that are frequent in recipes of one language and rare in the other two.
// Shared or ambiguous words («a», «la», «in», «e», «de», «si», «se», «minute») are left out.
const WORDS: Record<CaptionLanguage, ReadonlySet<string>> = {
  it: new Set(
    "il lo gli di del della dello dei delle con per che una uno sono poi fino quando ancora tutto sale olio uova uovo farina zucchero burro latte acqua aglio cipolla pepe pomodoro pomodori formaggio minuti ingredienti procedimento preparazione cottura forno padella pentola tagliate aggiungete mescolate cuocete unite versate fate lasciate ricetta persone cucchiai cucchiaio cucchiaino grammi"
      .split(" "),
  ),
  en: new Set(
    "the and with of to for you your this then until into from salt oil eggs egg flour sugar butter milk water garlic onion pepper tomato tomatoes cheese minutes ingredients method directions instructions oven pan pot cup cups tbsp tsp add mix stir bake cook pour let recipe servings tablespoon teaspoon is it"
      .split(" "),
  ),
  ro: new Set(
    "și cu pentru din pe sau apoi până pana când cand sare ulei ouă oua făină faina zahăr zahar unt lapte apă apa usturoi ceapă ceapa piper roșii rosii brânză branza ingrediente ingredientele preparare cuptor tigaie oală oala adăugați adaugati amestecați amestecati coaceți coaceti puneți puneti rețeta reteta persoane lingură linguri linguriță lingurițe este"
      .split(" "),
  ),
};

/** Section headings: a heading says more about the caption than a stray English phrase («the best food ever»). */
const HEADINGS: Record<CaptionLanguage, ReadonlySet<string>> = {
  it: new Set(["ingredienti", "procedimento", "preparazione"]),
  en: new Set(["ingredients", "directions", "instructions", "method"]),
  ro: new Set(["ingredientele", "preparare"]),
};

/** Letters only Romanian uses among the three (ș ț ă â î, also with the old cedilla). */
const RO_LETTER = /[șşțţăâî]/iu;

/**
 * The language of a caption or a transcript: it, en, ro, or null when the text is
 * too short, mixed, or in another language. Hashtags and mentions do not count:
 * «#food #fyp» are English on Italian videos too.
 */
export function detectLanguage(text: string | null | undefined): CaptionLanguage | null {
  if (!text) return null;
  const body = text
    .normalize("NFC")
    .replace(/[#@][\p{L}\p{N}_.]+/gu, " ")
    .toLowerCase();
  const words = body.match(/\p{L}+/gu) ?? [];
  if (words.length < 3) return null;
  const score: Record<CaptionLanguage, number> = { it: 0, en: 0, ro: 0 };
  for (const w of words) for (const lang of ["it", "en", "ro"] as const) if (WORDS[lang].has(w)) score[lang] += HEADINGS[lang].has(w) ? 3 : 1;
  // A Romanian letter is strong evidence; counted once per word that has it, at most 5.
  score.ro += Math.min(5, words.filter((w) => RO_LETTER.test(w)).length);
  const ranked = (Object.entries(score) as [CaptionLanguage, number][]).sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  // At least two signals, and clearly ahead of the runner-up.
  if (best![1] < 2 || best![1] < second![1] * 1.5 + 1) return null;
  return best![0];
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

const QTY = String.raw`(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?|[½¼¾⅓⅔])`;

interface UnitWord {
  /** Written forms, longest first where one is a prefix of another. */
  re: string;
  singular: string;
  plural: string;
}

/** Kitchen units: translated word for word, never turned into grams or millilitres. */
const KITCHEN: Record<"en" | "ro", UnitWord[]> = {
  en: [
    { re: String.raw`tablespoons?|tbsps?|tbs|tbl`, singular: "cucchiaio", plural: "cucchiai" },
    { re: String.raw`teaspoons?|tsps?`, singular: "cucchiaino", plural: "cucchiaini" },
    { re: String.raw`cups?`, singular: "tazza", plural: "tazze" },
    { re: String.raw`pinch(?:es)?`, singular: "pizzico", plural: "pizzichi" },
    { re: String.raw`cloves?`, singular: "spicchio", plural: "spicchi" },
    { re: String.raw`slices?`, singular: "fetta", plural: "fette" },
    { re: String.raw`handfuls?`, singular: "manciata", plural: "manciate" },
    { re: String.raw`cans?|tins?`, singular: "lattina", plural: "lattine" },
    { re: String.raw`jars?`, singular: "barattolo", plural: "barattoli" },
  ],
  ro: [
    { re: String.raw`linguri(?:ț|ţ|t)(?:ă|a|e)`, singular: "cucchiaino", plural: "cucchiaini" },
    { re: String.raw`lingur(?:ă|a|i)`, singular: "cucchiaio", plural: "cucchiai" },
    { re: String.raw`c(?:ă|a)n(?:ă|a|i)`, singular: "tazza", plural: "tazze" },
    { re: String.raw`v(?:â|a)rf(?:uri)?\s+de\s+cu(?:ț|ţ|t)it`, singular: "pizzico", plural: "pizzichi" },
    { re: String.raw`praf(?:uri)?`, singular: "pizzico", plural: "pizzichi" },
    { re: String.raw`c(?:ă|a)(?:ț|ţ|t)ei|c(?:ă|a)(?:ț|ţ|t)el`, singular: "spicchio", plural: "spicchi" },
    { re: String.raw`felii|felie`, singular: "fetta", plural: "fette" },
    { re: String.raw`pumni|pumn`, singular: "manciata", plural: "manciate" },
    { re: String.raw`conserv(?:ă|a|e)|cutii|cutie`, singular: "lattina", plural: "lattine" },
    { re: String.raw`borcane|borcan`, singular: "barattolo", plural: "barattoli" },
  ],
};

/** Ounces and pounds: exact factors towards grams (international avoirdupois definitions). */
const WEIGHTS: { re: string; grams: number; written: string }[] = [
  { re: String.raw`fl\.?\s*oz`, grams: Number.NaN, written: "fl oz" },
  { re: String.raw`oz|ounces?`, grams: 28.349523125, written: "oz" },
  { re: String.raw`lbs?|pounds?`, grams: 453.59237, written: "lb" },
];
const FL_OZ_ML = 29.5735295625;

const ARTICLE: Record<"en" | "ro", RegExp> = {
  en: /^(?:a|an|one)\s+/iu,
  ro: /^(?:o|un|una|unu)\s+/iu,
};

const OF: Record<"en" | "ro", RegExp> = {
  en: /^(?:of\s+)?/iu,
  ro: /^(?:de\s+)?/iu,
};

const TO_TASTE: Record<"en" | "ro", RegExp> = {
  en: /[\s,(-]*\b(?:to\s+taste|as\s+needed|for\s+seasoning)\b\)?\.?/iu,
  ro: /[\s,(-]*(?<![\p{L}])(?:dup(?:ă|a)\s+gust|c(?:â|a)t\s+cuprinde)(?![\p{L}])\)?\.?/iu,
};

/** «Bucăți»: a count with no unit («2 buc ouă» is two eggs). */
const PIECES_RO = /^(?:buc(?:ăți|ati|ată|ata)?\.?)\s+/iu;

/** Whole grams (or ml): the rounding is under half a unit, and the original stays in brackets. null under half a gram. */
function formatGrams(n: number): string | null {
  const r = Math.round(n);
  return r >= 1 ? String(r) : null;
}

function amount(q: string): number | null {
  const t = q.replace(",", ".").trim();
  const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : null;
  const mixed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (mixed) return Number(mixed[3]) ? Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]) : null;
  const uni: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3 };
  if (t in uni) return uni[t]!;
  return /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : null;
}

/**
 * An English or Romanian ingredient line with its unit read into the app's own
 * words, so the Italian line reader understands it: «2 tbsp olive oil» →
 * «2 cucchiai di olive oil», «o lingură de zahăr» → «1 cucchiaio di zahăr»,
 * «salt to taste» → «salt q.b.». Ounces and pounds become grams with the exact
 * factor, rounded to the gram, the written amount kept in brackets: «8 oz cream
 * cheese» → «227 g cream cheese (8 oz)». Cups and spoons are never turned into
 * weights. The ingredient name is not translated, and a line the rules do not
 * recognise comes back unchanged.
 */
export function localizeIngredientLine(line: string, language: CaptionLanguage | null): string {
  if (language !== "en" && language !== "ro") return line;
  let s = line.trim();
  const taste = TO_TASTE[language].exec(s);
  if (taste) s = `${(s.slice(0, taste.index) + s.slice(taste.index + taste[0].length)).trim().replace(/[,\s]+$/u, "")} q.b.`;

  // «a pinch of salt», «o lingură de zahăr»: the article is the quantity 1.
  const art = ARTICLE[language].exec(s);
  const head = art ? `1 ${s.slice(art[0].length)}` : s;
  const qm = new RegExp(String.raw`^${QTY}\s*`, "u").exec(head);
  if (!qm) return s;
  const qty = qm[1]!;
  let rest = head.slice(qm[0].length);

  if (language === "ro") {
    const pcs = PIECES_RO.exec(rest);
    if (pcs) return `${qty} ${rest.slice(pcs[0].length)}`;
  }
  for (const w of WEIGHTS) {
    const m = new RegExp(String.raw`^(?:${w.re})\.?(?![\p{L}])\s*`, "iu").exec(rest);
    if (!m) continue;
    const n = amount(qty.replace(/\s*[-–]\s*.*/, ""));
    const n2 = /[-–]/.test(qty) ? amount(qty.replace(/.*[-–]\s*/, "")) : null;
    if (n === null) return s;
    rest = rest.slice(m[0].length).replace(OF[language], "");
    const written = `${qty.replace(/\s+/g, " ")} ${w.written}`;
    const factor = Number.isNaN(w.grams) ? FL_OZ_ML : w.grams;
    // «1 lb 4 oz ground beef»: one amount, both parts converted.
    let extra = 0;
    let extraWritten = "";
    if (w.written === "lb" && n2 === null) {
      const oz = /^(\d+(?:[.,]\d+)?)\s*(?:oz|ounces?)\.?(?![\p{L}])\s*/iu.exec(rest);
      if (oz) {
        extra = Number(oz[1]!.replace(",", ".")) * 28.349523125;
        extraWritten = ` ${oz[1]} oz`;
        rest = rest.slice(oz[0].length).replace(OF[language], "");
      }
    }
    const a = formatGrams(n * factor + extra);
    const b = n2 !== null ? formatGrams(n2 * factor) : null;
    // Under half a gram there is nothing honest to write: the line stays as it was.
    if (a === null || (n2 !== null && b === null) || !rest) return s;
    return `${a}${b !== null ? `-${b}` : ""} ${Number.isNaN(w.grams) ? "ml" : "g"} ${rest} (${written}${extraWritten})`.replace(/\s+/g, " ").trim();
  }
  for (const u of KITCHEN[language]) {
    const m = new RegExp(String.raw`^(?:${u.re})\.?(?![\p{L}])\s*`, "iu").exec(rest);
    if (!m) continue;
    rest = rest.slice(m[0].length).replace(OF[language], "");
    if (!rest) return s;
    const n = /[-–]/.test(qty) ? null : amount(qty);
    return `${qty} ${n !== null && n <= 1 ? u.singular : u.plural} di ${rest}`.replace(/\s+/g, " ").trim();
  }
  // «an onion» stays as written: only an article before a unit is read as 1.
  return s;
}
