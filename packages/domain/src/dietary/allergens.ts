import { ALLERGEN_KEYS, type Allergen } from "@boh/contracts";

/**
 * Allergen words (spec §9.7) for ingredient lines with no catalogue ingredient.
 * The allergens themselves are in @boh/contracts (Reg. UE 1169/2011): «latte» is
 * milk and every dairy product, lactose-free ones included (the proteins stay).
 */
const ALLERGENS = ALLERGEN_KEYS;

/**
 * Words that betray an allergen in an ingredient line nobody recognised yet
 * (an unresolved import). Lower case, accents kept; matched on word starts.
 * Exceptions follow the word in `not` (latte di cocco is not milk, noce moscata
 * is not a nut).
 */
const WORDS: Record<Allergen, ReadonlyArray<string | { word: string; not: readonly string[] }>> = {
  glutine: [
    { word: "farina", not: ["farina di mais", "farina di riso", "farina di ceci", "farina di mandorle", "farina di cocco", "farina di castagne", "farina di grano saraceno", "farina di lenticchie", "farina di piselli", "farina di tapioca", "farina di patate", "farina di granoturco", "farina di miglio", "farina di quinoa", "farina di sorgo", "farina di teff", "farina di amaranto", "farina di canapa"] },
    "farine", { word: "pane", not: ["panelle"] }, "pan grattato", "pangrattato", "grissin", "cracker", "fette biscottate", "biscott", "savoiard",
    { word: "pasta", not: ["pasta gialla", "pasta bianca", "pasta soda", "pasta filata", "pasta di mandorle", "pasta di pistacchio", "pasta di nocciole", "pasta di zucchero", "pasta di acciughe", "pasta di sesamo", "pasta di miso", "pasta di riso", "pasta di mais", "pasta di legumi", "pasta di lenticchie", "pasta di ceci"] },
    "spaghett", "pennette", "penne",
    "fusill", "rigatoni", "paccheri", "tagliatell", "fettuccin", "pappardell", "linguine", "bucatini", "lasagn", "ravioli", "tortellin", "tortelli", "cannelloni",
    "gnocchi", "orecchiette", "trofie", "maccheroni", "mezze maniche", "ditalini", "conchiglie", "farfalle", "vermicelli", "capellini", { word: "semola", not: ["semolato", "semolata"] }, "semolino",
    { word: "grano", not: ["grano saraceno", "granoturco"] }, "frumento", "orzo", "farro", "segale", "kamut", "couscous", "cous cous", "bulgur", "seitan",
    { word: "birra", not: ["lievito di birra", "lievito birra"] }, "pizza", "piadin", "sfoglia",
    "pasta brisée", "crostin", "pan di spagna", "pan carré", "panko", "wafer", "amaretti", "malto",
  ],
  crostacei: ["gamber", "scamp", "astice", "aragost", "granchi", "granceol", "mazzancoll", "canocch", "crostace", "frutti di mare"],
  uova: ["uovo", "uova", "tuorl", "album", "maionese", "frittata", "savoiard", "pan di spagna", "meringh", "pasta all'uovo", "tagliatelle all'uovo"],
  pesce: [
    "pesce", "tonno", "salmone", "acciug", "alici", "alice", "merluzz", "baccalà", "stoccafisso", "branzin", "spigol", "orata", "sgombr", "sardin",
    "sarde", "trota", "pesce spada", "colatura", "bottarga", "nasello", "platessa", "sogliola", "rombo", "dentice", "cernia", "salsa worcester",
  ],
  arachidi: ["arachid", "nocciolin", "burro di arachidi"],
  soia: ["soia", "tofu", "edamame", "tempeh", "miso", "lecitina di soia"],
  latte: [
    // «Senza lattosio» and «delattosato» are still milk: only lactose is gone, not the proteins.
    { word: "latte", not: ["latte di cocco", "latte di soia", "latte di mandorla", "latte di mandorle", "latte di riso", "latte di avena", "latte vegetale"] },
    "lattosio", "delattosat",
    { word: "burro", not: ["burro di arachidi", "burro di cacao", "burro di cocco", "burro vegetale"] },
    "panna", "formagg", "parmigian", "grana", "pecorin", "mozzarell", "ricott", "mascarpone", "gorgonzola", "fontina", "provola", "scamorza", "stracchino",
    "crescenza", "taleggio", "asiago", "emmental", "groviera", "gruyère", "caciocavallo", "burrata", "stracciatella", "feta", "philadelphia", "yogurt",
    "besciamella", "fior di latte", "caprino", "robiola", "provolone", "montasio", "castelmagno", "brie", "camembert", "cheddar", "quartirolo", "squacquerone",
    "caciotta", "primo sale", "latticin", "siero di latte", "kefir", "ghee",
  ],
  frutta_a_guscio: [
    { word: "noci", not: ["noci di cocco"] },
    { word: "noce", not: ["noce moscata", "noce di burro", "noce di cocco"] },
    "nocciol", "mandorl", "pistacch", "anacard", "pecan", "macadamia", "noce del brasile", "noci del brasile", "gianduia", "nutella", "marzapane",
    "pralin", "amaretti", "pasta di mandorle", "crema di nocciole",
  ],
  sedano: ["sedano", "sedanino", "sedano rapa"],
  senape: ["senape", "mostarda"],
  sesamo: ["sesamo", "tahin", "gomasio"],
  solfiti: ["vino", { word: "aceto", not: ["acetosella"] }, "marsala", { word: "porto", not: ["portobello"] }, "sherry", "spumante", "prosecco", "uvetta", "uva passa", "uva sultanina", "albicocche secche", "solfit"],
  lupini: ["lupin"],
  molluschi: [
    "cozz", "vongol", { word: "calamar", not: ["calamarata", "calamarate"] }, "seppi", "polpo", "polpi", "polipo", "totan", "ostric", "capesant", "cannolicchi",
    { word: "lumach", not: ["lumachine", "lumaconi"] }, "moscardin", "frutti di mare",
  ],
};

/** "senza glutine" in the line itself: the allergen is declared absent, but only the cook can be sure. */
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

/** A word start: the phrase begins at the start of a word ("uova" in " 2 uova ", not in "nuova"). */
const hasWordStart = (text: string, phrase: string) => text.includes(` ${phrase}`);

export interface NameAllergens {
  /** Allergens the words of the line point to. */
  contains: Allergen[];
  /** Allergens the line says it is free of ("pasta senza glutine"): never trusted as safe. */
  declaredFree: Allergen[];
}

/** Allergens suggested by the words of one ingredient line (for lines with no catalogue ingredient). */
export function allergensInName(name: string): NameAllergens {
  const text = normalizeFoodText(name);
  const contains: Allergen[] = [];
  const declaredFree: Allergen[] = [];
  for (const allergen of ALLERGENS) {
    if (FREE[allergen].some((p) => text.includes(p))) {
      declaredFree.push(allergen);
      continue;
    }
    const hit = WORDS[allergen].some((w) => {
      if (typeof w === "string") return hasWordStart(text, w);
      if (!hasWordStart(text, w.word)) return false;
      // Every occurrence must be an exception for the word not to count.
      let rest = text;
      for (const n of w.not) rest = rest.split(` ${n}`).join(" ");
      return hasWordStart(rest, w.word);
    });
    if (hit) contains.push(allergen);
  }
  return { contains, declaredFree };
}

/** Does the line name this ingredient? Whole words of its name, so "coriandolo fresco" counts. */
export function nameMentions(lineName: string, ingredientName: string): boolean {
  const line = normalizeFoodText(lineName);
  const name = normalizeFoodText(ingredientName).trim();
  return name.length > 0 && line.includes(` ${name} `);
}
