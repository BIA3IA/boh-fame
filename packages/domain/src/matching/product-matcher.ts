import type { Allergen, Unit } from "@boh/contracts";
import { allergensInName } from "../dietary/allergens.ts";
import {
  buildMatcherIndex,
  type CatalogIngredient,
  compactKey,
  comparableName,
  type MatcherCatalog,
  type MatcherIndex,
  matchKey,
  matchName,
} from "./matcher.ts";

/**
 * From the name of a shop product to its catalogue ingredient (docs/algoritmi/prodotti.md).
 *
 * Not the recipe matcher: «cocco» in a recipe is a coconut, on a shelf it can be a yogurt. A wrong
 * link gives wrong costs without anyone noticing, a missing one is only a price nobody uses yet. So
 * a product is linked only when its WHOLE name, minus the brand, the format and a closed list of
 * harmless words, is one name of one food, and that name means the same thing on a shelf. Every
 * other word left over («al limone», «per lavastoviglie», an unknown brand) makes it doubtful.
 *
 * Pure: the catalogue comes in as plain data (public foods and public aliases only).
 */

/** Bumped whenever the same product and catalogue can give a different result. */
export const PRODUCT_MATCHER_VERSION = 1;

/** What the product rules need to know of a food: the lists below name foods by key, which never changes. */
export interface ProductFood extends CatalogIngredient {
  key: string;
  dimension: "mass" | "volume" | "count" | null;
}
export interface ProductCatalog extends MatcherCatalog {
  ingredients: readonly ProductFood[];
}

export interface ProductInput {
  name: string;
  brand: string | null;
  /** Unit of the package as sold. */
  unit: Unit | null;
  variableWeight: boolean;
}

/** Why a food is only a candidate. */
export type ProductDoubt =
  /** The name starts with this food, but says something more. */
  | "extra_words"
  /** Recipes use this name for the food, a shop may use it for something else. */
  | "generic_name"
  /** The name belongs to several foods. */
  | "several_foods"
  /** Same name for forms that cost differently: fresh or dried, tinned, in the shell. */
  | "form_unknown"
  /** The package is measured in a way this food is not sold. */
  | "unit"
  /** The brand makes «free from» or plant-based versions. */
  | "special_brand"
  /** The words name an allergen the food does not have, or declare one absent. */
  | "allergens"
  /** Only a similar spelling. */
  | "similar_name";

export interface ProductCandidate {
  id: string;
  why: ProductDoubt;
}

export interface ProductMatch {
  /** Set only when the match is sure. */
  ingredientId: string | null;
  /** Empty when sure, or when nothing in the catalogue looks like it. */
  candidates: ProductCandidate[];
}

export const PRODUCT_CANDIDATES_MAX = 3;

// ---------------------------------------------------------------------------
// The reviewed lists

/**
 * Names that are sure on a shelf although they don't hold every word of the catalogue name
 * (`covers` below accepts those that do). Reviewed one by one; an alias made for recipes and
 * missing here («cocco grattugiato», «salsa di pomodoro», «panna da montare») only proposes.
 */
const PASTA_SHAPES: Readonly<Record<string, readonly string[]>> = {
  "pasta-corta": [
    "calamarata", "casarecce", "conchiglie", "ditali", "ditalini", "farfalle", "fusilli", "gramigna", "maccheroni", "mezze maniche", "mezzi rigatoni",
    "paccheri", "penne", "penne lisce", "penne rigate", "mezze penne", "mezze penne rigate", "pennette", "pennette rigate", "pipe rigate", "rigatoni", "sedani", "sedani rigati", "tortiglioni",
  ],
  "pasta-lunga": ["bavette", "bucatini", "capellini", "linguine", "spaghettoni", "trenette", "vermicelli"],
  spaghetti: ["spaghettini"],
  pastina: ["anellini", "risoni", "stelline"],
};
export const PRODUCT_NAMES: Readonly<Record<string, readonly string[]>> = {
  ...PASTA_SHAPES,
  "olio-evo": ["olio evo", "olio extravergine", "olio extra vergine"],
  "olio-semi": ["olio di girasole"],
  "farina-00": ["farina di grano tenero tipo 00", "farina di frumento tipo 00"],
  "farina-0": ["farina di grano tenero tipo 0", "farina di frumento tipo 0"],
  semola: ["semola di grano duro", "semola rimacinata", "semola di grano duro rimacinata"],
  "amido-mais": ["maizena"],
  zucchero: ["zucchero", "zucchero bianco", "zucchero bianco semolato"],
  "sale-grosso": ["sale marino grosso", "sale grosso marino"],
  "sale-fino": ["sale marino fino", "sale fino marino"],
  miele: ["miele di acacia", "miele di castagno", "miele di tiglio"],
  bicarbonato: ["bicarbonato"],
  "cacao-amaro": ["cacao amaro"],
  "pasta-integrale": ["spaghetti", ...PASTA_SHAPES["pasta-corta"]!, ...PASTA_SHAPES["pasta-lunga"]!].map((shape) => `${shape} integrali`),
  "riso-carnaroli": ["carnaroli"],
  "riso-arborio": ["arborio"],
  "riso-vialone-nano": ["vialone nano"],
  "riso-basmati": ["basmati"],
  "panna-fresca": ["panna fresca"],
  "yogurt-bianco": ["yogurt bianco intero", "yogurt intero bianco"],
  parmigiano: ["parmigiano grattugiato"],
  emmental: ["emmenthal", "emmentaler"],
  groviera: ["gruviera", "gruyère"],
  stracchino: ["crescenza"],
  ricotta: ["ricotta vaccina", "ricotta fresca", "ricotta fresca vaccina"],
  pancetta: ["pancetta affumicata a cubetti"],
  speck: ["speck alto adige"],
  "insalata-lattuga": ["insalata iceberg", "lattuga iceberg"],
  "prugne-secche": ["prugne secche denocciolate"],
  "caffe-macinato": ["caffè macinato per moka"],
  "passata-pomodoro": ["passata"],
  "pomodori-pelati": ["pelati"],
  "vino-bianco": ["vino bianco"],
  "vino-rosso": ["vino rosso"],
  "ceci-cotti": ["ceci in scatola", "ceci lessati", "ceci precotti"],
  "borlotti-cotti": ["borlotti in scatola", "borlotti cotti", "fagioli borlotti in scatola", "fagioli borlotti lessati"],
  "cannellini-cotti": ["cannellini in scatola", "cannellini cotti", "fagioli cannellini in scatola", "fagioli cannellini lessati"],
  "borlotti-secchi": ["borlotti secchi"],
  "cannellini-secchi": ["cannellini secchi"],
  "lenticchie-cotte": ["lenticchie in scatola", "lenticchie lessate", "lenticchie precotte"],
  "lenticchie-rosse": ["lenticchie rosse"],
  mais: ["mais in scatola"],
  "tonno-olio": ["tonno all'olio di oliva", "filetti di tonno all'olio di oliva", "tonno in olio di oliva", "tonno all'olio extravergine di oliva"],
  acciughe: ["alici sott'olio", "filetti di acciughe sott'olio", "filetti di alici sott'olio", "acciughe all'olio di oliva", "filetti di acciughe all'olio di oliva"],
  "macinato-manzo": ["macinato di manzo", "macinato di bovino", "manzo macinato"],
  "macinato-maiale": ["macinato di maiale"],
  "macinato-misto": ["macinato misto"],
  "macinato-vitello": ["macinato di vitello"],
  "macinato-pollo": ["macinato di pollo"],
  "cosce-pollo": ["fusi di pollo", "sovracosce di pollo"],
  "peperoncino-secco": ["peperoncino in polvere", "peperoncino frantumato"],
  uvetta: ["uva sultanina", "uva passa"],
  nocciole: ["nocciole sgusciate"],
  mandorle: ["mandorle sgusciate"],
  arachidi: ["arachidi sgusciate"],
  pinoli: ["pinoli sgusciati"],
  tahina: ["tahin"],
  "cous-cous": ["couscous"],
  "corn-flakes": ["corn flakes"],
  "pane-carre": ["pan carrè"],
  "bevanda-soia": ["latte di soia", "bevanda alla soia"],
  "bevanda-riso": ["latte di riso", "bevanda al riso"],
  "bevanda-avena": ["latte di avena", "bevanda all'avena"],
  "bevanda-mandorla": ["latte di mandorla", "bevanda alla mandorla"],
};

/**
 * Foods whose own name is not enough on a shelf, ever: «acqua» in a recipe is tap water, «caffè»
 * the drink, «funghi porcini» fresh or dried (ten times the price), «coppa» a salume or an ice
 * cream, «stracciatella» a cheese or a flavour, «cioccolato» and «amarene» the flavour of anything, «tortilla» a wrap, crisps or an omelette.
 */
const NEVER_SURE: ReadonlySet<string> = new Set(["acqua", "caffe", "funghi-porcini", "coppa", "stracciatella", "tortilla", "vaniglia", "cioccolato", "amarene"]);

/**
 * Vegetables hardly sold any other way under their bare name. All other fruit and vegetables need a
 * sign that they are fresh (or frozen, the same food here): «Melanzane 280 g» is a jar, «Pesche 820 g»
 * a tin, «Albicocche 200 g» dried.
 */
const ALWAYS_FRESH: ReadonlySet<string> = new Set([
  "carota", "patata", "patata-dolce", "cipolla", "cipolla-rossa", "insalata-lattuga", "rucola", "spinaci", "broccolo", "cavolfiore", "verza", "finocchio", "radicchio", "banana",
]);
/** Food whose bare name is also printed on a jar, a tin, a spice pot, tea bags or pet food, even by the kilo. */
const FRESH_OR_NOT: ReadonlySet<string> = new Set([
  "pomodoro", "pomodorino", "ananas", "cocco", "fico", "funghi-champignon", "funghi-misti", "asparagi", "carciofo", "cetriolo", "cipolline", "fagiolini", "fave", "frutti-bosco",
  "basilico", "prezzemolo", "rosmarino", "salvia", "timo", "alloro", "menta", "maggiorana", "aneto", "dragoncello", "coriandolo", "erba-cipollina", "finocchietto", "erbe-aromatiche",
  "salmone", "sgombro", "sardine", "vongole", "cozze", "merluzzo", "nasello", "platessa", "trota", "orata", "branzino", "sogliola", "gamberi", "calamari", "polpo", "agnello", "coniglio", "trippa", "piselli", "edamame",
]);
const FRESH_WORDS = /(?<!\p{L})(?:fresc(?:o|a|hi|he)|surgelat[oaie]|congelat[oaie]|sfus[oaie]|a grappolo|ramat[oaie]|mazzetto|rete|vaschetta)(?!\p{L})/u;

/** Tea, spices and supplements in doses: never the vegetable of the same name. */
const DOSES = /(?<!\p{L})(?:bustin[ae]|filtr[oi]|capsul[ae]|compress[ae]|cialde)(?!\p{L})/u;

/** Sold with or without the shell under the same name: the weight means two different things. */
const IN_SHELL_OR_NOT: ReadonlySet<string> = new Set(["noci", "nocciole", "mandorle", "pistacchi", "arachidi", "semi-zucca", "semi-girasole"]);
const SHELLED_WORDS = /(?<!\p{L})(?:sgusciat[oaie]|pelat[oaie]|gherigli|granella)(?!\p{L})/u;

/** Brands (or brand words) of plant-based and «free from» lines: their «burro» is not butter. */
const SPECIAL_BRAND =
  /(?<!\p{L})(?:veg(?:an\p{L}*|etal\p{L}*|etarian\p{L}*|gie|gy)?|plant|senza|free|zero|light|diet\p{L}*|soia|soy|soja|sojasun|valsoia|alpro|provamel|oatly|violife|sch[aä]e?r|nutrifree|biaglut|c[eé]r[eé]al|zymil|accad[iì]|isola bio|pet|cat|dog|bimbi|baby|infanzia)(?!\p{L})/u;

/** What those lines make anyway: their tofu is tofu. */
const PLANT_BASED: ReadonlySet<string> = new Set(["tofu", "seitan", "tempeh", "bevanda-soia", "bevanda-riso", "bevanda-avena", "bevanda-mandorla"]);

/** What is surely not for a recipe: no candidate either, so it does not fill the review. */
const NOT_FOOD =
  /(?<!\p{L})(?:shampoo|balsamo|bagnoschiuma|docciaschiuma|sapone|saponetta|detersivo|detergente|ammorbidente|dentifricio|collutorio|deodorante|candela|candele|profumatore|lavastoviglie|lavatrice|crema (?:mani|viso|corpo|solare)|burro (?:di cacao|corpo|labbra)|crocchette|cani|gatti|cane|gatto|cuccioli|lettiera|mangime|integratore|sgrassatore|lavapavimenti|salviette|pannolini)(?!\p{L})/u;

/** Words of a brand that say what a product is: taking them off could turn «Yogurt … fragola» into «fragola». */
const PRODUCT_WORDS = /^(?:yogurt|biscott[oi]|succo|succhi|tisan[ae]|infus[oi]|gelat[oi]|bevand[ae]|sugo|sughi|salsa|salse|zuppa|dolc[ei]|caramell[ae]|snack|merendin[ae]|tort[ae]|crem[ae]|pasta|riso|patatine|cereali)$/;

/**
 * Words that never change what is bought, taken off the name: certifications, origin, packaging.
 * Closed. Not here, on purpose: «barattolo», «lattina», «vetro» (they hint at cooked or preserved
 * food), «light», «grattugiato», «affumicato», «per …», any flavour, any ripeness or size.
 */
const HARMLESS = new RegExp(
  String.raw`(?<!\p{L})(?:` +
    [
      "bio", "biologic(?:o|a|i|he)", "da agricoltura biologica", "dop", "igp", "stg", "igt", "docg?",
      "(?:100 ?% )?italian[oaie]", "origine italia", "prodotto in italia", "(?:di )?alta qualità", "(?:prima|i|1) categoria", "(?:categoria|cat) (?:extra|a|i{1,2}|1)",
      "uht", "pastorizzat[oaie]", "a lunga conservazione", "omogeneizzato",
      "(?:in )?confezione", "conf", "(?:in )?vaschetta", "(?:in )?bottiglia", "(?:in )?brick", "(?:in )?rete", "pacco", "vassoio", "sottovuoto", "sfus[oaie]", "circa", "al (?:kg|pezzo)", "in mazzetto",
    ].join("|") +
    String.raw`)(?!\p{L})`,
  "gu",
);
/** Only for eggs: how the hens live, the size, «fresche». */
const EGG_WORDS = /(?<!\p{L})(?:fresche|extra fresche|medie|grandi|grandissime|da allevamento a terra|allevate a terra|allevamento a terra|da galline allevate a(?:ll'aperto| terra)|da allevamento all'aperto|all'aperto|di galline|di gallina)(?!\p{L})/gu;
/** Only for dry pasta: what every one is made of, the number of the shape. */
const PASTA_WORDS = /(?<!\p{L})(?:(?:pasta )?di semola(?: di grano duro)?|di grano duro|trafilat[aei] al bronzo|al bronzo|n ?\d{1,3})(?![\p{L}\d])/gu;
/** Only for a bar of dark chocolate: how much cocoa. */
const COCOA_WORDS = /(?<!\p{L})(?:al )?\d{2} ?%(?: (?:di )?cacao)?(?!\p{L})/gu;
/** Only for the two cheeses sold by age. */
const AGE_WORDS = /(?<!\p{L})(?:stagionat[oa] )?\d{2} mesi(?!\p{L})/gu;
const AGED: ReadonlySet<string> = new Set(["parmigiano", "grana-padano"]);
/** Only for vegetables, fruit, meat, fish and milk: elsewhere «fresco» is another product (pasta, lievito). */
const FRESHNESS_WORDS = /(?<!\p{L})(?:fresc(?:o|a|hi|he)|surgelat[oaie]|congelat[oaie])(?!\p{L})/gu;
/** «Patate surgelate» are chips more often than potatoes. */
const NOT_WHEN_FROZEN: ReadonlySet<string> = new Set(["patata", "patata-dolce", "zucchina", "melanzana", "peperone"]);

// ---------------------------------------------------------------------------
// Reading the name

const UNIT = String.raw`(?:kg|hg|gr?|grammi|mg|lt?|litr[oi]|ml|cl|dl)`;
const NUMBER = String.raw`\d+(?:[.,]\d+)?`;
const FORMATS = [
  // «6 x 1,5 l», «2x125 g»
  String.raw`\d+ ?[x×] ?${NUMBER} ?${UNIT}?`,
  // «500 g», «1,5 l»; never «00 kg 1», where the zeros are the flour
  String.raw`(?!0+ )${NUMBER} ?${UNIT}\.?`,
  // «g 500», «kg. 1»
  String.raw`${UNIT}\.? ?${NUMBER}`,
  String.raw`(?:conf(?:ezione)?\.? )?(?:da )?\d+ ?(?:pz|pezz[oi]|bustine|uova(?= ))\.?`,
  String.raw`conf(?:ezione)?\.? da \d+`,
  String.raw`[x×] ?\d+`,
].map((p) => new RegExp(String.raw`(?<![\p{L}\d.,'])${p}(?![\p{L}\d%])`, "gu"));

const tidy = (s: string) => s.replace(/\s+/g, " ").trim().replace(/^(?:di|d'|del|della|dei|delle) ?(?=\S)/u, "");
const without = (s: string, words: RegExp) => tidy(s.replace(words, " "));

function readName(name: string): string {
  let text = name.toLowerCase().normalize("NFC").replace(/[’`´]/g, "'").replace(/\s+/g, " ");
  for (const f of FORMATS) text = text.replace(f, (m) => (/uova/.test(m) ? " uova " : " "));
  // «E'», «CARRE'»: an apostrophe that ends a word was an accent.
  return tidy(text.replace(/'(?=\s|$)/g, " ").replace(/[^\p{L}\p{N}'% ]+/gu, " "));
}

/** No spaces, apostrophes or accents: «PANCARRE», «extra vergine» and «cous-cous» meet the catalogue. */
const nameKey = (name: string) =>
  compactKey(matchKey(name.replace(/[^\p{L}\p{N}'% ]+/gu, " ")))
    .normalize("NFD")
    .replace(/\p{M}/gu, "");

/** The words of a name without the last vowel, so «petti» meets «petto». Only to compare an alias with its own food. */
const stems = (name: string) => comparableName(name).tokens.map((t) => (t.length > 3 ? t.replace(/[aeiou]$/, "") : t));
/** The alias says everything the food's name says: narrower or reworded, never wider. */
const covers = (alias: string, food: ProductFood) => {
  const said = new Set(stems(alias));
  return [food.name, ...(food.plural ? [food.plural] : [])].some((n) => stems(n).every((t) => said.has(t)));
};

interface NameEntry {
  id: string;
  sure: boolean;
}
export interface ProductIndex {
  readonly matcher: MatcherIndex;
  readonly foods: ReadonlyMap<string, ProductFood>;
  readonly names: ReadonlyMap<string, readonly NameEntry[]>;
}

export function buildProductIndex(catalog: ProductCatalog): ProductIndex {
  const foods = new Map(catalog.ingredients.map((f) => [f.id, f]));
  const names = new Map<string, NameEntry[]>();
  const add = (name: string, id: string, sure: boolean) => {
    const key = nameKey(name);
    if (!key) return;
    const list = names.get(key) ?? [];
    const known = list.find((e) => e.id === id);
    if (known) known.sure ||= sure;
    else list.push({ id, sure });
    names.set(key, list);
  };
  for (const f of catalog.ingredients) {
    add(f.name, f.id, true);
    if (f.plural) add(f.plural, f.id, true);
    for (const n of PRODUCT_NAMES[f.key] ?? []) add(n, f.id, true);
  }
  for (const a of catalog.aliases) {
    const f = foods.get(a.ingredientId);
    if (f) add(a.alias, f.id, covers(a.alias, f));
  }
  return { matcher: buildMatcherIndex(catalog), foods, names };
}

const varietyKey = (v: string) => nameKey(matchKey(v).replace(/^(?:di|del|della|dello|dei|delle|d')\s*/, ""));

/** «mele golden», «prosciutto crudo di Parma»: a sure name plus a variety the catalogue declares (alimenti.md §6.3). */
function byVariety(index: ProductIndex, text: string): NameEntry[] {
  const words = text.split(" ");
  for (let cut = words.length - 1; cut >= 1; cut--) {
    const head = index.names.get(nameKey(words.slice(0, cut).join(" ")));
    if (head?.length !== 1 || !head[0]!.sure) continue;
    const wanted = varietyKey(words.slice(cut).join(" "));
    const owners = [head[0]!.id, ...(index.matcher.children.get(head[0]!.id) ?? [])].filter((id) =>
      (index.foods.get(id)!.varieties ?? []).some((v) => varietyKey(v) === wanted),
    );
    if (owners.length === 1) return [{ id: owners[0]!, sure: true }];
  }
  return [];
}

const find = (index: ProductIndex, text: string): readonly NameEntry[] => {
  if (!text) return [];
  const whole = index.names.get(nameKey(text));
  return whole ?? byVariety(index, text);
};

/** The brand goes only if it is a proper name: «Mulino Prova» yes, «Frutta Viva Yogurt» no. */
function withoutBrand(index: ProductIndex, text: string, brand: string | null): string {
  if (!brand) return text;
  const words = readName(brand);
  if (!words || words.split(" ").some((w) => PRODUCT_WORDS.test(w) || index.names.has(nameKey(w)))) return text;
  return tidy(` ${text} `.split(` ${words} `).join(" "));
}

const FRESH_DEPARTMENTS: ReadonlySet<string> = new Set(["ortofrutta", "carne_pesce"]);
const isMilk = (key: string) => key === "latte" || /^latte-(?:intero|parzialmente-scremato|scremato|senza-lattosio)$/.test(key);
const isPasta = (key: string) => key === "pasta" || key in PASTA_SHAPES;

/** The readings of the name, from the fullest: the first one the catalogue knows decides, never a shorter one. */
function* readings(index: ProductIndex, input: ProductInput): Generator<{ text: string; only?: (f: ProductFood) => boolean }> {
  const full = readName(input.name);
  yield { text: full };
  const named = withoutBrand(index, full, input.brand);
  yield { text: named };
  const plain = without(named, HARMLESS);
  yield { text: plain };
  yield { text: without(plain, EGG_WORDS), only: (f) => f.key === "uovo" };
  yield { text: without(plain, PASTA_WORDS), only: (f) => isPasta(f.key) };
  yield { text: without(plain, COCOA_WORDS), only: (f) => f.key === "cioccolato-fondente" };
  yield { text: without(plain, AGE_WORDS), only: (f) => AGED.has(f.key) };
  const frozen = /surgelat|congelat/.test(plain);
  yield {
    text: without(plain, FRESHNESS_WORDS),
    only: (f) => isMilk(f.key) || (FRESH_DEPARTMENTS.has(f.department ?? "") && !(frozen && NOT_WHEN_FROZEN.has(f.key))),
  };
}

const VOLUME: ReadonlySet<string> = new Set(["ml", "cl", "l"]);
const MASS: ReadonlySet<string> = new Set(["mg", "g", "kg"]);
/** Sauces, creams and ice cream are printed in ml although recipes weigh them. */
const ALSO_BY_VOLUME: ReadonlySet<string> = new Set(["spezie_condimenti", "surgelati", "latticini_uova"]);

/** «Banana 200 g» is a snack, «Banane 1 kg» are bananas: on a shelf fruit is plural and a flavour is singular. */
function notSurelyFresh(food: ProductFood, text: string, input: ProductInput): boolean {
  if (food.department !== "ortofrutta" || input.unit === "kg") return false;
  return !ALWAYS_FRESH.has(food.key) || (Boolean(food.plural) && nameKey(text) === nameKey(food.name));
}

/** What still speaks against a food whose name is the product's. */
function objection(food: ProductFood, text: string, input: ProductInput, words: { contains: Allergen[]; declaredFree: Allergen[] }): ProductDoubt | null {
  if (NEVER_SURE.has(food.key)) return "generic_name";
  if (input.brand && !PLANT_BASED.has(food.key) && SPECIAL_BRAND.test(input.brand.toLowerCase())) return "special_brand";
  const has = new Set([...(food.allergens ?? []), ...(food.mayContain ?? [])]);
  const ownFree = allergensInName(food.name).declaredFree;
  if (words.contains.some((a) => !has.has(a)) || words.declaredFree.some((a) => !ownFree.includes(a))) return "allergens";
  const unit = input.unit ?? "";
  if (VOLUME.has(unit) && food.dimension !== "volume" && !ALSO_BY_VOLUME.has(food.department ?? "")) return "unit";
  if (MASS.has(unit) && (food.key.startsWith("brodo-") || isMilk(food.key))) return "unit";
  const name = input.name.toLowerCase();
  const loose = input.variableWeight || (unit === "piece" && food.dimension === "count" && food.key !== "alloro");
  if (food.department === "ortofrutta" && DOSES.test(name)) return "form_unknown";
  if (!loose && !FRESH_WORDS.test(name) && (FRESH_OR_NOT.has(food.key) || notSurelyFresh(food, text, input))) return "form_unknown";
  if (IN_SHELL_OR_NOT.has(food.key) && !SHELLED_WORDS.test(name)) return "form_unknown";
  return null;
}

/** The longest start of the name the catalogue knows: «biscotti al burro» → biscotti, never burro. */
function startOf(index: ProductIndex, text: string): string[] {
  const words = text.split(" ");
  for (let cut = words.length - 1; cut >= 1; cut--) {
    const found = find(index, words.slice(0, cut).join(" "));
    if (found.length) return found.map((e) => e.id);
  }
  return [];
}

export function matchProduct(index: ProductIndex, input: ProductInput): ProductMatch {
  const none: ProductMatch = { ingredientId: null, candidates: [] };
  if (NOT_FOOD.test(input.name.toLowerCase())) return none;
  let last = "";
  for (const { text, only } of readings(index, input)) {
    if (!only) last = text;
    const found = find(index, text);
    if (!found.length || (only && !found.every((e) => only(index.foods.get(e.id)!)))) continue;
    if (found.length > 1) return { ingredientId: null, candidates: candidates(found.map((e) => e.id), "several_foods") };
    const { id, sure } = found[0]!;
    if (!sure) return { ingredientId: null, candidates: candidates([id], "generic_name") };
    const against = objection(index.foods.get(id)!, text, input, allergensInName(`${input.brand ?? ""} ${input.name}`));
    return against ? { ingredientId: null, candidates: candidates([id], against) } : { ingredientId: id, candidates: [] };
  }
  const start = startOf(index, last);
  if (start.length) return { ingredientId: null, candidates: candidates(start, "extra_words") };
  const similar = matchName(index.matcher, last);
  const ids = similar.ingredientId ? [similar.ingredientId] : similar.candidates.map((c) => c.id);
  return ids.length ? { ingredientId: null, candidates: candidates(ids, "similar_name") } : none;
}

const candidates = (ids: readonly string[], why: ProductDoubt): ProductCandidate[] => ids.slice(0, PRODUCT_CANDIDATES_MAX).map((id) => ({ id, why }));
