import type { Category, Difficulty } from "@boh/contracts";

/**
 * Tags an import can be given when the source leaves them out (docs/decisions.md,
 * «Tag delle ricette importate», 18/12/2026). Every value found here is a guess that
 * the review screen shows as such: nothing is saved without the importer seeing it.
 */

export const normalizeLabel = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Only unambiguous labels map to the internal taxonomy (spec §7.3). */
export const CATEGORY_MAP: Record<string, Category> = {
  antipasto: "antipasti",
  antipasti: "antipasti",
  appetizer: "antipasti",
  primo: "primi",
  primi: "primi",
  "primo piatto": "primi",
  "primi piatti": "primi",
  secondo: "secondi",
  secondi: "secondi",
  "secondo piatto": "secondi",
  "secondi piatti": "secondi",
  contorno: "contorni",
  contorni: "contorni",
  "piatto unico": "piatti_unici",
  "piatti unici": "piatti_unici",
  dolce: "dolci",
  dolci: "dolci",
  dessert: "dolci",
  desserts: "dolci",
  "dolci e dessert": "dolci",
  "dolci e desserts": "dolci",
  colazione: "colazioni_merende",
  colazioni: "colazioni_merende",
  merenda: "colazioni_merende",
  merende: "colazioni_merende",
  aperitivo: "aperitivi_snack",
  aperitivi: "aperitivi_snack",
  snack: "aperitivi_snack",
  "finger food": "aperitivi_snack",
};

/** The one category every mapped label agrees on, or null (no label, unknown labels, or a conflict). */
function uniqueMapped(labels: string[], requireAll: boolean): Category | null {
  const mapped = labels.map((c) => CATEGORY_MAP[normalizeLabel(c.replace(/^#/, ""))]);
  const found = [...new Set(mapped.filter((c): c is Category => !!c))];
  if (found.length !== 1) return null;
  if (requireAll && mapped.some((c) => !c)) return null;
  return found[0]!;
}

/**
 * Words of a dish's name that say what course it is. Matched on word starts of the
 * normalized title (words of up to 4 letters only as whole words: «baba» is not «babaganoush»);
 * the word that comes first wins («Spaghetti al tonno» is a first course, «Pollo con patate»
 * a main), and at the same place the longer phrase wins («insalata di riso» before
 * «insalata»). A null category is a base preparation, not a dish («pasta sfoglia», «pasta
 * madre»): it says nothing, and only the words after it count.
 */
const TITLE_WORDS: Array<[string, Category | null]> = [
  // Base preparations and ingredients: not a course.
  ...["pasta sfoglia", "pasta brisee", "pasta madre", "pasta di zucchero", "pasta di mandorle", "pasta matta", "pasta choux", "pasta fillo", "pasta kataifi", "pasta di sale"].map(
    (w): [string, Category | null] => [w, null],
  ),
  // Primi
  ...[
    "spaghett", "pasta", "penne", "rigatoni", "fusilli", "linguine", "tagliatell", "fettuccin", "pappardell", "lasagn", "risott", "gnocchi",
    "raviol", "tortellin", "tortelli", "agnolott", "orecchiette", "bucatini", "paccheri", "farfalle", "trofie", "cannelloni", "maccheroni",
    "mezze maniche", "conchiglie", "tagliolini", "vermicelli", "minestr", "vellutata", "passatelli", "pizzoccheri", "insalata di riso",
    "insalata di pasta", "pasta e fagioli", "pasta e ceci", "carbonara", "amatriciana", "gricia", "cacio e pepe",
  ].map((w): [string, Category] => [w, "primi"]),
  // Secondi
  ...[
    "pollo", "arrost", "polpett", "polpettone", "scaloppin", "bistecc", "cotolett", "salmone", "merluzzo", "orata", "branzino", "spigola",
    "filetto", "spezzatino", "brasato", "involtin", "frittata", "ossobuc", "saltimbocca", "hamburger", "salsicc", "gamberi", "calamari",
    "polpo", "baccala", "coniglio", "agnello", "maiale", "tacchino", "roast beef", "vitello", "stinco", "tagliata", "seppie", "trota",
    "pesce spada", "petto di", "cosce di", "uova", "uovo",
  ].map((w): [string, Category] => [w, "secondi"]),
  // Contorni
  ...[
    "patate", "insalata", "verdure", "caponata", "peperonata", "zucchine", "spinaci", "carciofi", "funghi trifolati", "pure", "fagiolini",
    "cavolfiore", "broccoli", "cime di rapa", "piselli", "melanzane a funghetto", "cipolle", "finocchi", "carote",
  ].map((w): [string, Category] => [w, "contorni"]),
  // Antipasti
  ...["bruschett", "crostini", "tartine", "vol au vent", "carpaccio", "insalata russa", "antipast", "tartare", "vitello tonnato", "capres"].map(
    (w): [string, Category] => [w, "antipasti"],
  ),
  // Aperitivi e snack
  ...[
    "chips", "pop corn", "popcorn", "grissini", "pizzette", "olive ascolane", "arancin", "suppli", "salatini", "taralli", "nachos", "hummus",
    "guacamole", "baba ganoush", "baba ghanoush", "baba ghannouj",
  ].map((w): [string, Category] => [w, "aperitivi_snack"]),
  // Colazioni e merende
  ...["pancake", "cornett", "brioche", "croissant", "porridge", "overnight", "waffle", "granola", "pan di spagna"].map((w): [string, Category] => [w, "colazioni_merende"]),
  // Dolci
  ...[
    "torta", "tiramisu", "biscott", "crostata", "muffin", "budino", "panna cotta", "cheesecake", "gelato", "semifreddo", "ciambell", "plumcake",
    "brownie", "cookie", "mousse", "dolce", "cantucci", "panettone", "pandoro", "struffoli", "zeppole", "profiterol", "baba", "cannoli",
    "meringh", "sbriciolata", "strudel", "crema pasticcera", "crema catalana", "zabaione", "salame di cioccolato", "castagnaccio", "frittelle",
    "chiacchiere", "pastiera", "pasta frolla", "pasta sfoglia dolce", "colomba", "sorbetto", "macedonia", "tartufi", "cupcake", "donut", "ciambellone",
  ].map((w): [string, Category] => [w, "dolci"]),
  // Piatti unici (lasagne, also vegetable ones, are a first course above)
  ...["pizza", "quiche", "torta salata", "torta rustica", "poke", "burrito", "cous cous", "couscous", "paella", "piadina", "parmigiana", "chili", "bowl"].map(
    (w): [string, Category] => [w, "piatti_unici"],
  ),
];

/**
 * Dish words that are sweet or savoury depending on the rest of the name: a «torta» is a
 * cake unless the name says potatoes or ham, an «uovo» a main unless it is chocolate. The
 * value is the course when the other kind of signal is in the title.
 */
const SAVOURY_FORM: Record<string, Category> = {
  torta: "piatti_unici",
  crostata: "piatti_unici",
  plumcake: "piatti_unici",
  ciambell: "piatti_unici",
  muffin: "aperitivi_snack",
  frittelle: "aperitivi_snack",
  biscott: "aperitivi_snack",
};
const SWEET_FORM: Record<string, Category> = { uovo: "dolci", uova: "dolci" };

/** «salata», «salati»…: never a dessert. */
const SALTY = /(^| )salat/;
const SAVOURY_SIGNAL =
  /(^| )(patat|zucchin|prosciutt|formagg|spinac|verdur|pancett|speck|salsicc|salmone|tonno|pomodor|funghi|carciof|cipoll|porri|asparag|melanzan|peperon|olive|acciug|pecorino|parmigian|mozzarell|wurstel|bietol|erbette|pasqualina|rustic|pesto|gorgonzola|broccol|cavol|pollo|tacchin|carne( |$)|baccal|alic|gamber|cozze|vongol)/;
const SWEET_SIGNAL = /(^| )(cioccolat|nutella|zuccher|cacao|marmellat|confettur|fragol|vaniglia|miele|dolc|pasqua( |$))/;

/** Where `word` first starts a word of `t` (a leading space included), whole words only when short. */
function wordAt(t: string, word: string): number {
  let at = t.indexOf(` ${word}`);
  while (at >= 0) {
    const after = t[at + 1 + word.length];
    if (word.length > 4 || after === undefined || after === " ") return at;
    at = t.indexOf(` ${word}`, at + 1);
  }
  return -1;
}

/** Category from the name of the dish, when one word of it says so (see TITLE_WORDS). */
export function categoryFromTitle(title: string | null): Category | null {
  if (!title) return null;
  const t = ` ${normalizeLabel(title)}`;
  const salty = SALTY.test(t);
  const savoury = salty || SAVOURY_SIGNAL.test(t);
  const sweet = !salty && SWEET_SIGNAL.test(t);
  const matches = TITLE_WORDS.map(([word, category]) => ({ word, category, at: wordAt(t, word) }))
    .filter((m) => m.at >= 0)
    .sort((a, b) => a.at - b.at || b.word.length - a.word.length);
  let skipUntil = -1;
  for (const m of matches) {
    if (m.at < skipUntil) continue;
    if (m.category === null) {
      // A base preparation: its words say nothing about the course.
      skipUntil = m.at + 1 + m.word.length;
      continue;
    }
    if (m.category === "dolci") {
      const alt = SAVOURY_FORM[m.word];
      // A savoury signal wins over a dish word that can be either; «salat…» rules out a dessert.
      if (alt && (salty || (savoury && !sweet))) return alt;
      if (salty) continue;
      return m.category;
    }
    const sweetAlt = SWEET_FORM[m.word];
    if (sweetAlt && sweet && !savoury) return sweetAlt;
    return m.category;
  }
  return null;
}

export interface CategoryGuess {
  category: Category;
  from: "recipeCategory" | "keywords" | "title";
}

/**
 * The source's own classification first (every label must agree), then its keywords or
 * hashtags (those that map must agree; the others are ignored, keywords are noisy), then
 * the dish's name.
 */
export function inferCategory(x: { categories: string[]; keywords: string[]; title: string | null }): CategoryGuess | null {
  const declared = uniqueMapped(x.categories, true);
  if (declared) return { category: declared, from: "recipeCategory" };
  // A source that classifies the recipe in a way we don't map: the importer chooses.
  if (x.categories.length) return null;
  const keyword = uniqueMapped(x.keywords, false);
  if (keyword) return { category: keyword, from: "keywords" };
  const fromTitle = categoryFromTitle(x.title);
  return fromTitle ? { category: fromTitle, from: "title" } : null;
}

const LEVELS: Difficulty[] = ["very_easy", "easy", "medium", "hard"];

/** 0–3 from the minutes: up to 20, 45, 90, more. */
const timeLevel = (m: number) => (m <= 20 ? 0 : m <= 45 ? 1 : m <= 90 ? 2 : 3);
/** 0–3 from the number of steps: up to 3, 6, 10, more. */
const stepLevel = (n: number) => (n <= 3 ? 0 : n <= 6 ? 1 : n <= 10 ? 2 : 3);

/** A total over this, with no phase to go by, is mostly waiting (rising, resting, a night in the fridge). */
const WAITING_TOTAL = 180;

/**
 * The minutes of work a difficulty can go by: the declared active time, else the longer of
 * the preparation and cooking phases (phases are never summed, spec §7.5), else the total.
 * Resting is not work: a total over three hours with no phase to go by says nothing about
 * the effort, so it counts as no time at all.
 */
export function workMinutes(t: { totalMinutes: number | null; prepMinutes: number | null; cookMinutes: number | null; activeMinutes?: number | null }): number | null {
  if (t.activeMinutes != null && t.activeMinutes > 0) return t.activeMinutes;
  const phases = [t.prepMinutes, t.cookMinutes].filter((m): m is number => m !== null && m > 0);
  if (phases.length) return Math.max(...phases);
  if (t.totalMinutes !== null && t.totalMinutes > 0 && t.totalMinutes <= WAITING_TOTAL) return t.totalMinutes;
  return null;
}

/**
 * A rough difficulty from how long the work takes and how many steps the recipe has, asked
 * by the owner for imports that carry none (a deliberate deviation from spec §7.3, recorded
 * in docs/decisions.md). The time is `workMinutes`, not the total, so waiting does not make
 * a recipe harder. With both, their average, rounded up; with only one, that one; with
 * neither, unknown.
 */
export function inferDifficulty(input: {
  totalMinutes: number | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  activeMinutes?: number | null;
  stepCount: number;
}): Difficulty {
  const minutes = workMinutes(input);
  const levels = [minutes === null ? null : timeLevel(minutes), input.stepCount > 0 ? stepLevel(input.stepCount) : null].filter((l): l is number => l !== null);
  if (levels.length === 0) return "unknown";
  return LEVELS[Math.ceil(levels.reduce((a, b) => a + b, 0) / levels.length)]!;
}
