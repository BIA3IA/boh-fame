import { ALLERGEN_KEYS, type Allergen } from "@boh/contracts";

/**
 * Allergen words (spec §9.7) for ingredient lines with no catalogue ingredient.
 * The allergens themselves are in @boh/contracts (Reg. UE 1169/2011): «latte» is
 * milk and every dairy product, lactose-free ones included (the proteins stay).
 */
const ALLERGENS = ALLERGEN_KEYS;

/** «Pasta» that is not pasta: a potato, a dough, a paste, the cooking water. */
const NOT_PASTA = [
  "pasta gialla", "pasta bianca", "pasta soda", "pasta filata", "pasta di mandorle", "pasta di pistacchio", "pasta di nocciole", "pasta di zucchero",
  "pasta di acciughe", "pasta d'acciughe", "pasta d'acciuga", "pasta di sesamo", "pasta di miso", "pasta di riso", "pasta di mais", "pasta di legumi", "pasta di lenticchie", "pasta di ceci",
  // The cooking water carries some gluten, but it is not pasta: a trace (MAY_WORDS).
  "acqua della pasta", "acqua di cottura della pasta",
];

/** Doughs called «pasta» that are not made on the lines of dry pasta: no egg trace from the word. */
const NOT_DRY_PASTA = [
  ...NOT_PASTA, "pasta sfoglia", "pasta brisée", "pasta brisee", "pasta fillo", "pasta filo", "pasta kataifi", "pasta madre", "pasta per pizza",
  "pasta da pizza", "pasta della pizza", "pasta di pane", "pasta lievitata", "pasta frolla",
];

/** Dry pasta shapes: the catalogue says they may contain eggs (made on the same lines as egg pasta). */
const PASTA_SHAPES = [
  "spaghett", "pennette", "penne", "fusill", "rigatoni", "paccheri", "linguine", "bucatini", "mezze maniche", "ditalini", "conchiglie", "farfalle",
  "vermicelli", "capellini", "orecchiette", "trofie", "maccheroni", "tagliatell", "fettuccin", "pappardell", "lasagn", "ravioli", "tortellin", "tortelli",
  "cannelloni", "sedanini", "sedani rigati", "conchiglioni", "ditaloni", "garganelli",
];

/** A word start, or a word start with exceptions that follow it («latte» but not «latte di cocco»). */
type Word = string | { word: string; not: readonly string[] };

/**
 * Words that betray an allergen in an ingredient line nobody recognised yet
 * (an unresolved import). Lower case, accents kept; matched on word starts.
 * Exceptions follow the word in `not` (latte di cocco is not milk, noce moscata
 * is not a nut).
 */
const WORDS: Record<Allergen, readonly Word[]> = {
  glutine: [
    { word: "farina", not: ["farina di mais", "farina di riso", "farina di ceci", "farina di mandorle", "farina di cocco", "farina di castagne", "farina di grano saraceno", "farina di lenticchie", "farina di piselli", "farina di tapioca", "farina di patate", "farina di granoturco", "farina di miglio", "farina di quinoa", "farina di sorgo", "farina di teff", "farina di amaranto", "farina di canapa", "farina di nocciole", "farina di noci", "farina di pistacchi", "farina di anacardi", "farina di arachidi", "farina di soia", "farina di lupini", "farina di sesamo", "farina di senape", "farina di carrube", "farina di semi di lino"] },
    // «Pane» as a whole word: «panetto» (of butter, of yeast) is not bread, «panelle» are chickpeas.
    "farine", "pane ", "pani ", "panin", "panetton", "pan brioche", "panbrioche", "pan bauletto", "pancake", "panatur", "impanatur", "pan grattato", "pangrattato", "grissin", "cracker", "fette biscottate", "biscott", "savoiard",
    { word: "pasta", not: NOT_PASTA }, ...PASTA_SHAPES, "gnocchi", { word: "semola", not: ["semolato", "semolata"] }, "semolino",
    { word: "grano", not: ["grano saraceno", "granoturco"] }, "frumento", "orzo", "avena", "farro", "segale", "kamut", "couscous", "cous cous", "bulgur", "seitan",
    { word: "birra", not: ["lievito di birra", "lievito birra"] }, { word: "pizza", not: ["mozzarella per pizza", "mozzarella per la pizza"] }, "piadin", "sfoglia",
    "pasta brisée", "crostin", "pan di spagna", "pan carré", "panko", "wafer", "amaretti", "malto",
    "besciamella", "focacc", "tarall", "frisell", "mollica",
  ],
  crostacei: ["gamber", "scamp", "astice", "aragost", "granchi", "granceol", "mazzancoll", "canocch", "crostace", "frutti di mare"],
  uova: [
    "uovo", "uova", "tuorl", "album", "maionese", "insalata russa", "panetton", "frittata", "savoiard", "pan di spagna", "meringh", "pasta all'uovo", "tagliatelle all'uovo",
    // Frolla is made with eggs; grana padano has egg lysozyme (as in the catalogue).
    "pasta frolla", "frolla", "grana ", "grana padano",
  ],
  pesce: [
    "pesce", "tonno", "salmone", "acciug", "alici", "alice", "merluzz", "baccalà", "stoccafisso", "branzin", "spigol", "orata", "sgombr", "sardin",
    "sarde", "trota", "pesce spada", "colatura", "bottarga", "nasello", "platessa", "sogliola", "rombo", "dentice", "cernia", "salsa worcester",
  ],
  arachidi: ["arachid", "nocciolin", "burro di arachidi"],
  soia: ["soia", "tofu", "edamame", "tempeh", "miso", "lecitina di soia", "nutella"],
  latte: [
    // «Senza lattosio» and «delattosato» are still milk: only lactose is gone, not the proteins.
    { word: "latte", not: ["latte di cocco", "latte di soia", "latte di mandorla", "latte di mandorle", "latte di riso", "latte di avena", "latte vegetale"] },
    "lattosio", "delattosat",
    { word: "burro", not: ["burro di arachidi", "burro di cacao", "burro di cocco", "burro vegetale"] },
    "panna", "formagg", "parmigian", "grana", "pecorin", "mozzarell", "ricott", "mascarpone", "gorgonzola", "fontina", "provola", "scamorza", "stracchino",
    "crescenza", "taleggio", "asiago", "emmental", "groviera", "gruyère", "caciocavallo", "burrata", "stracciatella", "feta", "philadelphia", "yogurt",
    "besciamella", "fior di latte", "caprino", "robiola", "provolone", "montasio", "castelmagno", "brie", "camembert", "cheddar", "quartirolo", "squacquerone",
    "caciott", "primo sale", "nutella", "panetton", "comté", "comtè", "edamer", "latticin", "siero di latte", "kefir", "ghee",
    // Made with butter or cheese.
    "pasta sfoglia", "pasta brisée", "pasta brisee", "pasta frolla", "frolla", "pesto",
  ],
  frutta_a_guscio: [
    // «Noci di burro» are knobs of butter, «pesche noci» are nectarines.
    { word: "noci", not: ["noci di cocco", "noci di burro", "pesche noci", "pesca noci"] },
    { word: "noce", not: ["noce di vitello", "noce di manzo", "noce di maiale", "noce moscata", "noce di burro", "noce di cocco", "pesca noce", "pesche noce"] },
    { word: "nocciol", not: ["noccioline", "nocciolina"] }, "mandorl", "pistacch", "anacard", "pecan", "macadamia", "noce del brasile", "noci del brasile", "gianduia", "nutella", "marzapane",
    "pralin", "amaretti", "pasta di mandorle", "crema di nocciole",
    // Pesto: pine nuts, and often other nuts.
    "pesto",
  ],
  sedano: ["sedano", "sedanino", "sedano rapa"],
  senape: ["senape", "mostarda"],
  sesamo: ["sesamo", "tahin", "gomasio"],
  solfiti: ["vino", { word: "aceto", not: ["acetosella"] }, "marsala", { word: "porto", not: ["portobello"] }, "sherry", "spumante", "prosecco", "uvetta", "uva passa", "uva sultanina", "albicocche secche", "solfit"],
  lupini: ["lupin"],
  molluschi: [
    // The salt for purging clams is salt: the clams have their own line.
    { word: "cozz", not: ["sale grosso per le cozze"] }, { word: "vongol", not: ["sale grosso per le vongole"] }, { word: "calamar", not: ["calamarata", "calamarate"] }, "seppi", "polpo", "polpi", "polipo", "totan", "ostric", "capesant", "capasant", "cannolicchi",
    { word: "lumach", not: ["lumachine", "lumaconi"] }, "moscardin", "frutti di mare",
  ],
};

/**
 * Words for what an ingredient may contain (traces, «può contenere»): the same
 * knowledge as the catalogue's `mayContain` in the seed, or a recipe that often
 * has it (gnocchi with eggs, mayonnaise with mustard). An unrecognised line with
 * the word carries it too, as a trace: for an allergy it excludes like a
 * certain allergen, but the warning says «può contenere» (§7.1).
 */
/** A stock cube, not the cut «a dadi» («2 carote a dadi»). */
const STOCK_CUBE: readonly Word[] = [{ word: "dado ", not: ["a dado "] }, { word: "dadi ", not: ["a dadi ", "in dadi "] }];

/** Ground with the other spices: the same traces as paprika. */
const ALLIUM_POWDERS: readonly Word[] = ["aglio", "cipolla"].flatMap((w) => ["in polvere", "granula", "disidratat", "macinat"].map((how) => `${w} ${how}`).concat(`polvere di ${w}`, `polvere d'${w}`));

const MAY_WORDS: Record<Allergen, readonly Word[]> = {
  glutine: [
    "zucchero a velo", "lievito per dolci", "lievito chimico", "lievito istantaneo", "lievito per preparazioni salate", "lievito per torte salate", "lievito vanigliato", "lievito in polvere", "farina di mais",
    "farina per polenta", "vino di riso", "patate fritte", "patatine", "acqua della pasta", "acqua di cottura della pasta", ...STOCK_CUBE,
  ],
  // Dry pasta is made on the same lines as egg pasta.
  uova: [{ word: "pasta", not: NOT_DRY_PASTA }, ...PASTA_SHAPES, "gnocchi"],
  latte: ["cioccolat", "prosciutto cotto", "salsicc", "luganega", "cacao"],
  frutta_a_guscio: ["cioccolat", "cacao", "pinol", "savoiard", "panetton"],
  arachidi: ["olio di semi"],
  soia: ["cioccolat", "olio di semi", "panetton", ...STOCK_CUBE],
  pesce: [],
  crostacei: [],
  molluschi: [],
  sedano: ["brodo", ...STOCK_CUBE, "paprika", "curry", "garam masala", ...ALLIUM_POWDERS, "senape in polvere", "senape gialla in polvere", "farina di senape"],
  senape: ["maionese", "insalata russa", "paprika", "curry", "garam masala", ...ALLIUM_POWDERS],
  sesamo: [],
  solfiti: ["capper", "cucunc", "olive ", "panetton"],
  lupini: [],
};

/**
 * «Senza glutine» in the line itself: declared absent, never trusted. The words
 * only add (docs/algoritmi/alimenti.md §7.1): «pasta senza glutine» still
 * carries gluten until the cook decides otherwise, so a declaration never
 * removes what the other words say.
 */
const FREE: Record<Allergen, readonly string[]> = {
  glutine: ["senza glutine", "gluten free", "gluten-free"],
  // Never «senza lattosio»: lactose-free dairy still contains milk.
  latte: ["senza latte", "senza latticini", "dairy free"],
  uova: ["senza uova"],
  crostacei: [],
  pesce: [],
  arachidi: [],
  soia: [],
  frutta_a_guscio: [],
  sedano: [],
  senape: [],
  sesamo: [],
  solfiti: ["senza solfiti"],
  lupini: [],
  molluschi: [],
};

/** Lower case, no punctuation but the apostrophe, spaces collapsed. Accents stay: "baccalà". */
export function normalizeFoodText(text: string): string {
  return ` ${text.toLowerCase().replace(/[’`]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim()} `;
}

/** After an elision a word starts too: «l'acqua», «d'uovo» (the text is normalized the same way). */
const spacedElisions = (s: string) => s.replace(/'\s*/g, "' ");

/** A word start: the phrase begins at the start of a word ("uova" in " 2 uova ", not in "nuova"). */
const hasWordStart = (text: string, phrase: string) => text.includes(` ${spacedElisions(phrase)}`);

/** At most one typo between two words: one letter added, dropped, changed, or two swapped. */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // one changed
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // two swapped
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** Only long words get typo tolerance: short ones would find allergens everywhere. */
const TYPO_MIN_LENGTH = 9;

/**
 * Foods one letter away from an allergen word: never read as a typo of it
 * («cannellini» are beans, not «cannelloni»). The seed test checks that no
 * catalogue name gets an allergen its ingredient does not have.
 */
const NOT_TYPOS = ["cannellini", "insalata rossa"];

/**
 * «parmiggiano», «mozzarela»: a long allergen word with one typo still counts.
 * A safety net for lines nobody recognised (§7.1): missing an allergen is the
 * blocking error, an extra one only makes the line ask.
 */
function hasTypoWordStart(text: string, phrase: string): boolean {
  if (phrase.length < TYPO_MIN_LENGTH) return false;
  phrase = spacedElisions(phrase);
  // Typos rarely touch the first two letters: only word starts that share them are compared.
  const head = ` ${phrase.slice(0, 2)}`;
  for (let i = text.indexOf(head); i >= 0; i = text.indexOf(head, i + 1)) {
    for (const len of [phrase.length - 1, phrase.length, phrase.length + 1]) {
      const piece = text.slice(i + 1, i + 1 + len);
      if (piece.length === len && withinOneEdit(piece, phrase) && !NOT_TYPOS.some((w) => piece.startsWith(w))) return true;
    }
  }
  return false;
}

/** Does the text name this word, exceptions aside (one typo allowed in long words)? */
function named(text: string, w: Word): boolean {
  if (typeof w === "string") return hasWordStart(text, w) || hasTypoWordStart(text, w);
  if (!hasWordStart(text, w.word)) return false;
  // Every occurrence must be an exception for the word not to count.
  let rest = text;
  for (const n of w.not) rest = rest.split(` ${spacedElisions(n)}`).join(" ");
  return hasWordStart(rest, w.word);
}

export interface NameAllergens {
  /** Allergens the words of the line point to. */
  contains: Allergen[];
  /** Traces the words point to («olio di semi»: arachidi), never already in `contains`. */
  mayContain: Allergen[];
  /** Allergens the line says it is free of ("pasta senza glutine"): never trusted as safe. */
  declaredFree: Allergen[];
}

/**
 * «Burro 1 noce»: the unit after a fat, not a nut. Only right after the fat and its number, and only
 * that word: «burro, 2 noci», «burro 1 noce, noci tritate» still name nuts.
 */
const KNOB_AFTER_FAT_RE =
  /((?:^|[^\p{L}])(?:burro|margarina|strutto)(?:\s+(?:non\s+salato|salato|chiarificato|morbido|freddo|fuso|vegetale))?\s+(?:\d+|[½¼¾]|\d+\s*(?:\/|-)\s*\d+|una|mezza|due|tre))\s+noc[ei](?=\s*(?:$|[,(.;])|\s+(?:abbondant[ei]|scars[ae]|circa|grand[ei]|piccol[ae])(?!\p{L}))/iu;

/** Allergens suggested by the words of one ingredient line (for lines with no catalogue ingredient). */
export function allergensInName(name: string): NameAllergens {
  const text = spacedElisions(normalizeFoodText(name.replace(KNOB_AFTER_FAT_RE, "$1")));
  const contains: Allergen[] = [];
  const mayContain: Allergen[] = [];
  const declaredFree: Allergen[] = [];
  for (const allergen of ALLERGENS) {
    // Declared, never trusted: the other words of the line still count (§7.1).
    if (FREE[allergen].some((p) => text.includes(p))) declaredFree.push(allergen);
    if (WORDS[allergen].some((w) => named(text, w))) contains.push(allergen);
    else if (MAY_WORDS[allergen].some((w) => named(text, w))) mayContain.push(allergen);
  }
  return { contains, mayContain, declaredFree };
}

/** Does the line name this ingredient? Whole words of its name, so "coriandolo fresco" counts. */
export function nameMentions(lineName: string, ingredientName: string): boolean {
  const line = normalizeFoodText(lineName);
  const name = normalizeFoodText(ingredientName).trim();
  return name.length > 0 && line.includes(` ${name} `);
}
