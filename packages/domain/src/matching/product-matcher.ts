import type { Allergen, ProductDoubt, Unit } from "@boh/contracts";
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
import { brandFoods } from "./product-brands.ts";
import { CHANGING_STEMS, LINK_WORDS, NEUTRAL_PHRASES, NEUTRAL_STEMS, type Shelf, STAND_IN_BRANDS, shelfOf, wordStem } from "./product-shelves.ts";

/**
 * From the name of a shop product to its catalogue ingredient (docs/algoritmi/prodotti.md).
 *
 * Not the recipe matcher: «cocco» in a recipe is a coconut, on a shelf it can be a yogurt. A wrong
 * link gives wrong costs without anyone noticing, a missing one is only a price nobody uses yet. So
 * a product is linked only when its WHOLE name, minus the brand, the format and a closed list of
 * harmless words, is one name of one food, that name means the same thing on a shelf, the package is
 * one that food is sold in, and the brand, if any, is known for it (`product-brands.ts`). Every
 * other word left over («al limone», «per lavastoviglie») makes it doubtful.
 *
 * Pure: the catalogue comes in as plain data (public foods and public aliases only).
 */

/** Bumped whenever the same product and catalogue can give a different result. */
export const PRODUCT_MATCHER_VERSION = 9;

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
  /** Null: the shop shows none. Undefined: nobody said, and then nothing is sure. */
  brand: string | null | undefined;
  /** The package as sold, all of it. Null when unknown: the rules on the size are not satisfied then. */
  amount: number | null;
  unit: Unit | null;
  /** How many pieces the package holds, when it is a multipack. */
  multipack: number | null;
  variableWeight: boolean;
  /** Where the shop keeps it, in its own words («Dispensa > Legumi in scatola»). Null when it doesn't say. */
  category?: string | null;
}

export interface ProductCandidate {
  id: string;
  /**
   * `extra_words`: the name starts with this food, but says something more. `generic_name`: recipes
   * use this name, a shop may use it for something else. `several_foods`: the name belongs to more
   * than one. `form_unknown`: the same name for forms that cost differently (fresh or dried, tinned,
   * in the shell). `unit`: the package is measured in a way this food is not sold. `pack_size`: too
   * small or too big for this food. `brand_unknown`: everything fits but the brand, which we don't
   * know for this food. `brand_missing`: everything fits, but nobody said the brand. `allergens`: the
   * words name an allergen the food does not have, or declare one absent. `similar_name`: only a
   * similar spelling.
   */
  why: Exclude<ProductDoubt, "same_name">;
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
  "farina-00": ["farina di grano tenero tipo 00", "farina di frumento tipo 00", "farina 00 di grano tenero", "farina tipo 00 di grano tenero"],
  "farina-0": ["farina di grano tenero tipo 0", "farina di frumento tipo 0", "farina 0 di grano tenero", "farina tipo 0 di grano tenero"],
  semola: ["semola di grano duro", "semola rimacinata", "semola di grano duro rimacinata", "farina di semola rimacinata", "farina di semola di grano duro rimacinata", "semola rimacinata di grano duro"],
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
  ricotta: ["ricotta vaccina", "ricotta fresca", "ricotta fresca vaccina", "ricotta classica"],
  pancetta: ["pancetta affumicata a cubetti"],
  speck: ["speck alto adige"],
  "insalata-lattuga": ["insalata iceberg", "lattuga iceberg"],
  "prugne-secche": ["prugne secche denocciolate"],
  "caffe-macinato": ["caffè macinato per moka"],
  "passata-pomodoro": ["passata", "passata densa di pomodoro", "passata di pomodoro rustica"],
  "pomodori-pelati": ["pelati"],
  "vino-bianco": ["vino bianco"],
  "vino-rosso": ["vino rosso"],
  "ceci-cotti": ["ceci in scatola", "ceci lessati", "ceci precotti", "ceci lessati al naturale"],
  "borlotti-cotti": ["borlotti in scatola", "borlotti cotti", "fagioli borlotti in scatola", "fagioli borlotti lessati"],
  "cannellini-cotti": ["cannellini in scatola", "cannellini cotti", "fagioli cannellini in scatola", "fagioli cannellini lessati"],
  "borlotti-secchi": ["borlotti secchi"],
  "cannellini-secchi": ["cannellini secchi"],
  "lenticchie-cotte": ["lenticchie in scatola", "lenticchie lessate", "lenticchie precotte"],
  "lenticchie-rosse": ["lenticchie rosse"],
  mais: ["mais in scatola"],
  "tonno-olio": ["tonno all'olio di oliva", "filetti di tonno all'olio di oliva", "tonno in olio di oliva", "tonno all'olio extravergine di oliva", "tonno all'olio vegetale"],
  acciughe: ["alici sott'olio", "filetti di acciughe sott'olio", "filetti di alici sott'olio", "acciughe all'olio di oliva", "filetti di acciughe all'olio di oliva", "filetti di acciughe in olio di oliva"],
  "macinato-manzo": ["macinato di manzo", "macinato di bovino", "manzo macinato", "macinato di bovino adulto", "macinato sceltissimo di bovino adulto"],
  "macinato-maiale": ["macinato di maiale", "macinato di suino"],
  "macinato-misto": ["macinato misto", "macinato misto bovino adulto e suino"],
  "macinato-vitello": ["macinato di vitello"],
  "macinato-pollo": ["macinato di pollo"],
  "cosce-pollo": ["fusi di pollo", "sovracosce di pollo"],
  "peperoncino-secco": ["peperoncino in polvere", "peperoncino frantumato", "peperoncino macinato", "peperoncino in fiocchi", "peperoncino in scaglie"],
  // Pistils say so («zafferano in pistilli»); the bare name is the powder in sachets.
  zafferano: ["zafferano"],
  alloro: ["alloro in foglie", "alloro foglie", "foglie alloro"],
  ...Object.fromEntries(
    [["rosmarino-secco", "rosmarino", "o"], ["salvia-secca", "salvia", "a"], ["timo-secco", "timo", "o"], ["basilico-secco", "basilico", "o"], ["prezzemolo-secco", "prezzemolo", "o"], ["menta-secca", "menta", "a"], ["maggiorana-secca", "maggiorana", "a"]].map(
      ([key, herb, end]) => [key, [`${herb} essiccat${end}`, `${herb} disidratat${end}`, `${herb} liofilizzat${end}`]],
    ),
  ),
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
  "farina-manitoba": ["farina manitoba di grano tenero"],
  "farina-mais-polenta": ["farina di mais per polenta bramata gialla"],
  "latte-intero": ["latte intero microfiltrato"],
  "latte-parzialmente-scremato": ["latte parzialmente scremato microfiltrato"],
  mascarpone: ["mascarpone cremoso"],
  "polpa-pomodoro": ["polpa fine di pomodoro"],
  "petto-pollo": ["petto di pollo intero"],
  "lonza-maiale": ["lonza di suino a fette", "lonza di suino a tranci", "lonza a fette di suino"],
  "costine-maiale": ["costine di suino"],
  salsiccia: ["salsiccia di suino", "salsiccia suino"],
  guanciale: ["guanciale di suino"],
  "salmone-affumicato": ["salmone norvegese affumicato", "salmone scozzese affumicato"],
  origano: ["origano in foglie"],
  "pepe-nero": ["pepe nero in polvere"],
  "pepe-bianco": ["pepe bianco in polvere"],
  spumante: ["vino spumante brut"],
  "pasta-sfoglia": ["pasta sfoglia fresca rettangolare", "pasta sfoglia fresca rotonda", "pasta sfoglia tonda fresca"],
  "pasta-brisee": ["pasta brisée fresca rettangolare", "pasta brisée fresca rotonda"],
  gnocchi: ["gnocchi di patate freschi"],
  broccolo: ["broccoli a rosette"],
  cavolfiore: ["cavolfiore a rosette"],
  spinaci: ["spinaci a cubetti", "spinaci in busta"],
  fagiolini: ["fagiolini finissimi"],
  "funghi-champignon": ["funghi champignon a fette"],
};

/**
 * Foods whose own name is not enough on a shelf, ever: «acqua» in a recipe is tap water, «caffè»
 * the drink, «funghi porcini» fresh or dried (ten times the price), «coppa» a salume or an ice
 * cream, «stracciatella» a cheese or a flavour, «cioccolato» and «amarene» the flavour of anything, «tortilla» a wrap, crisps or an omelette,
 * «latte in polvere» also what babies drink.
 */
const NEVER_SURE: ReadonlySet<string> = new Set(["acqua", "caffe", "funghi-porcini", "coppa", "stracciatella", "tortilla", "vaniglia", "cioccolato", "amarene", "latte-polvere"]);

/**
 * Salads and greens hardly sold any other way under their bare name. All other fruit and vegetables
 * need a sign that they are fresh (or frozen, the same food here): «Melanzane 280 g» is a jar,
 * «Pesche 820 g» and «Carote 400 g» a tin, «Albicocche 200 g» dried, «Rucola 5 g» seeds.
 */
const ALWAYS_FRESH: ReadonlySet<string> = new Set(["insalata-lattuga", "rucola", "broccolo", "verza"]);
const FRESH_MIN_G = 50;
/** From here up a pack of fruit or vegetables is no jar, tin or snack. */
const FRESH_BIG_G = 1000;
/** Fruit and vegetables counted one by one: more than this in a pack are tea bags, capsules or wipes. */
const FRESH_MAX_PIECES = 12;
/** Food whose bare name is also printed on a jar, a tin, a spice pot, tea bags or pet food, even by the kilo. */
const FRESH_OR_NOT: ReadonlySet<string> = new Set([
  "pomodoro", "pomodorino", "ananas", "cocco", "fico", "funghi-champignon", "funghi-misti", "asparagi", "carciofo", "cetriolo", "cipolline", "fagiolini", "fave", "frutti-bosco",
  "basilico", "prezzemolo", "rosmarino", "salvia", "timo", "alloro", "menta", "maggiorana", "aneto", "dragoncello", "coriandolo", "erba-cipollina", "finocchietto", "erbe-aromatiche",
  "salmone", "sgombro", "sardine", "vongole", "cozze", "merluzzo", "nasello", "platessa", "trota", "orata", "branzino", "sogliola", "gamberi", "calamari", "polpo", "frutti-mare", "agnello", "coniglio", "trippa", "piselli", "edamame",
]);
/** Not «vaschetta»: ice cream comes in one too, «Vaschetta limone 500 g». */
const FRESH_WORDS = /(?<!\p{L})(?:fresc(?:o|a|hi|he)|surgelat[oaie]|congelat[oaie]|sfus[oaie]|a grappolo|ramat[oaie]|mazzetto|rete)(?!\p{L})/u;

/** One food of the catalogue, dry or cooked in a tin: a third of the price per gram. */
const DRY_OR_TINNED: ReadonlySet<string> = new Set(["fagioli-neri", "fagioli-rossi"]);
const COOKED_WORDS = /(?<!\p{L})(?:cotti|lessati|in scatola)(?!\p{L})/u;

/** Tea, spices and supplements in doses: never the vegetable of the same name. */
const DOSES = /(?<!\p{L})(?:bustin[ae]|filtr[oi]|capsul[ae]|compress[ae]|cialde)(?!\p{L})/u;

/** Sold with or without the shell under the same name: the weight means two different things. */
const IN_SHELL_OR_NOT: ReadonlySet<string> = new Set(["noci", "nocciole", "mandorle", "pistacchi", "arachidi", "semi-zucca", "semi-girasole"]);
const SHELLED_WORDS = /(?<!\p{L})(?:sgusciat[oaie]|pelat[oaie]|gherigli|granella)(?!\p{L})/u;

const SPICES: readonly string[] = [
  "pepe-nero", "pepe-bianco", "pepe-rosa", "peperoncino-secco", "noce-moscata", "paprika-dolce", "paprika-affumicata", "cannella", "cannella-stecca", "cumino", "curry", "chiodi-garofano", "anice-stellato", "semi-finocchio",
  "cardamomo", "curcuma", "zenzero-polvere", "ginepro", "semi-senape", "erbe-provenza", "origano", "zafferano", "zafferano-pistilli",
  "garam-masala", "paprika-piccante", "pepe-caienna", "semi-coriandolo", "aglio-polvere", "cipolla-polvere",
  "rosmarino-secco", "salvia-secca", "timo-secco", "basilico-secco", "prezzemolo-secco", "menta-secca", "maggiorana-secca",
];
/**
 * Herbs sold fresh or dried under the same name, and their dried food. The name says dried, or the
 * maker sells only spices: «Rosmarino 20 g» of Cannamela is the dried one.
 */
const DRIED: ReadonlyMap<string, string> = new Map([
  ["rosmarino", "rosmarino-secco"], ["salvia", "salvia-secca"], ["timo", "timo-secco"], ["basilico", "basilico-secco"], ["prezzemolo", "prezzemolo-secco"], ["menta", "menta-secca"], ["maggiorana", "maggiorana-secca"],
]);
const DRIED_WORDS = /(?<!\p{L})(?:essiccat[oaie]|secc(?:o|a|hi|he)|disidratat[oaie]|liofilizzat[oaie])(?!\p{L})/u;
/** One food in the catalogue for fresh and dried: a recipe's bay leaf is either, and shops sell it dried. */
const ONE_FORM: ReadonlySet<string> = new Set(["alloro"]);
/**
 * Leafy herbs whose dried pots weigh a few grams: from this weight up, without a spice maker, they are fresh
 * («Basilico 40 g»). Not rosemary, sage or thyme, whose dried pots weigh as much as a fresh tray.
 */
const LEAFY: ReadonlySet<string> = new Set(["basilico", "prezzemolo", "menta", "coriandolo", "aneto", "erba-cipollina"]);
const LEAFY_FRESH_MIN_G = 25;
const RAW_MEAT: readonly string[] = [
  "petto-pollo", "cosce-pollo", "ali-pollo", "pollo-pezzi", "pollo-intero", "macinato-pollo", "petto-tacchino", "macinato-manzo", "macinato-maiale", "macinato-misto", "macinato-vitello", "fettine-manzo", "spezzatino-manzo",
  "manzo-brasato", "bistecca-manzo", "filetto-manzo", "roastbeef", "hamburger", "fettine-vitello", "lonza-maiale", "filetto-maiale", "costine-maiale", "braciole-maiale", "spezzatino-maiale", "agnello", "costolette-agnello",
  "coniglio", "anatra", "fegato", "fegatini", "trippa", "salsiccia", "salsiccia-pollo", "tonno-fresco", "pesce-spada",
];
const RAW_MEAT_MIN_G = 200;
const SPIRITS: readonly string[] = ["marsala", "vermut", "vino-liquoroso", "brandy", "rum", "grappa", "limoncello", "liquore-arancia", "alchermes"];
/**
 * The packages a food is sold in, per piece of a multipack (grams, millilitres or pieces). Outside
 * them the same name is something else: «Curry 150 g» crisps, «Petto di tacchino 120 g» a cold cut,
 * «Uova 3 pz» chocolate, «Miele 40 g» sweets, «Rum 10 ml» a flavouring, «Riso basmati 250 g» cooked in a pouch.
 */
const PACKS: readonly { foods: ReadonlySet<string>; in: "g" | "ml" | "piece"; min?: number; max?: number }[] = [
  { foods: new Set(SPICES), in: "g", max: 80 },
  { foods: new Set(["zafferano", "zafferano-pistilli"]), in: "g", max: 5 },
  { foods: new Set(RAW_MEAT), in: "g", min: RAW_MEAT_MIN_G },
  { foods: new Set(["basilico", "prezzemolo", "rosmarino", "salvia", "timo", "alloro", "menta", "maggiorana", "aneto", "dragoncello", "coriandolo", "erba-cipollina", "finocchietto"]), in: "g", max: 100 },
  { foods: new Set(["uovo"]), in: "piece", min: 4, max: 30 },
  { foods: new Set(["uova-quaglia"]), in: "piece", min: 6, max: 30 },
  { foods: new Set(["te"]), in: "piece", min: 10 },
  { foods: new Set(["miele"]), in: "g", min: 125 },
  { foods: new Set(["ketchup"]), in: "g", min: 200 },
  { foods: new Set(["cioccolato-fondente", "cioccolato-latte", "cioccolato-bianco"]), in: "g", min: 50, max: 400 },
  { foods: new Set(["olio-cocco"]), in: "g", min: 150 },
  { foods: new Set(["olio-cocco"]), in: "ml", min: 150 },
  { foods: new Set(["sale-fino", "sale-grosso"]), in: "g", max: 2000 },
  { foods: new Set(["birra"]), in: "ml", min: 200 },
  { foods: new Set(SPIRITS), in: "ml", min: 200 },
  {
    foods: new Set([
      "riso", "riso-carnaroli", "riso-arborio", "riso-vialone-nano", "riso-originario", "riso-parboiled", "riso-basmati", "riso-integrale", "riso-venere", "quinoa", "farro", "orzo", "bulgur", "miglio", "grano-saraceno",
    ]),
    in: "g",
    min: 300,
  },
  { foods: new Set(["pasta", "pasta-corta", "pasta-lunga", "spaghetti", "pasta-integrale"]), in: "g", min: 250 },
];

/**
 * Sold by weight there is no package to judge, but raw meat and fish have the names of the deli counter: «Petto
 * di tacchino 0,1 kg» is sliced, «Salmone 0,1 kg» smoked. The two sold there most, 200-300 g at a time, need more.
 */
const LOOSE_MIN_G: ReadonlyMap<string, number> = new Map([...RAW_MEAT.map((key) => [key, RAW_MEAT_MIN_G] as const), ["salmone", 200], ["trota", 200], ["roastbeef", 400], ["petto-tacchino", 400]]);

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
      "bio", "biologic(?:o|a|i|he)", "da agricoltura biologica", "dop", "d o p", "igp", "i g p", "stg", "igt", "docg?",
      "(?:100 ?% )?italian[oaie]", "origine italia", "prodotto in italia", "(?:di )?alta qualità", "(?:prima|i|1) categoria", "(?:categoria|cat) (?:extra|a|i{1,2}|1)",
      "uht", "pastorizzat[oaie]", "a lunga conservazione",
      "confezione famiglia", "(?:in )?confezione", "conf", "(?:in )?bottiglia", "(?:in )?brick", "(?:in )?rete", "pacco", "vassoio", "sottovuoto", "sfus[oaie]", "circa", "al (?:kg|pezzo)", "in mazzetto", "xxl", "al cucchiaio",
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
/** Only for milk: elsewhere it is baby food. */
const HOMOGENISED = /(?<!\p{L})omogeneizzat[oaie](?!\p{L})/gu;
/** Only for cheese, meat and fish, and never as the first word: «Vaschetta limone» is ice cream. */
const TRAY = /(?<=\S )(?:in )?vaschetta(?!\p{L})/gu;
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
  String.raw`(?:conf(?:ezione)?\.? )?(?:da )?\d+ ?(?:pz|pezz[oi]|bustine|cubetti|dadi|uova(?= ))\.?`,
  String.raw`conf(?:ezione)?\.? da \d+`,
  String.raw`[x×] ?\d+`,
].map((p) => new RegExp(String.raw`(?<![\p{L}\d.,'])${p}(?![\p{L}\d%])`, "gu"));

const tidy = (s: string) => s.replace(/\s+/g, " ").trim().replace(/^(?:(?:di|del|della|dei|delle) |d' ?)(?=\S)/u, "");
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

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}%]+/u).filter((w) => w && !LINK_WORDS.has(w));
const stemsOf = (text: string): ReadonlySet<string> => new Set(wordsOf(text).map(wordStem));

interface NameEntry {
  id: string;
  sure: boolean;
}
export interface ProductIndex {
  readonly matcher: MatcherIndex;
  readonly foods: ReadonlyMap<string, ProductFood>;
  readonly names: ReadonlyMap<string, readonly NameEntry[]>;
  /** The foods each known brand is known for, by its `nameKey`; `"any"` for a shop's own label. */
  readonly brands: ReadonlyMap<string, ReadonlySet<string> | "any">;
  /** The sure names of each food, as sets of stems: on a shelf the order of the words doesn't matter. */
  readonly stems: ReadonlyMap<string, readonly ReadonlySet<string>[]>;
  readonly byKey: ReadonlyMap<string, ProductFood>;
  /** Every word that is a food by itself: left over next to another food, it is a flavour. */
  readonly foodWords: ReadonlySet<string>;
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
  const stems = new Map(catalog.ingredients.map((f) => [f.key, [f.name, ...(f.plural ? [f.plural] : []), ...(PRODUCT_NAMES[f.key] ?? [])].map(stemsOf)]));
  const foodWords = new Set([...stems.values()].flatMap((list) => list.filter((s) => s.size === 1).flatMap((s) => [...s])));
  return { matcher: buildMatcherIndex(catalog), foods, names, brands: brandFoods(nameKey), stems, byKey: new Map(catalog.ingredients.map((f) => [f.key, f])), foodWords };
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

/** The brand goes only if we know it or it is a proper name: «Riso Gallo» and «Mulino Prova» yes, «Frutta Viva Yogurt» no. */
function withoutBrand(index: ProductIndex, text: string, brand: string | null): string {
  const words = brand ? readName(brand) : "";
  if (!words || (!index.brands.has(nameKey(words)) && words.split(" ").some((w) => PRODUCT_WORDS.test(w) || index.names.has(nameKey(w))))) return text;
  return tidy(` ${text} `.split(` ${words} `).join(" "));
}

/** A brand we know, written at the start or at the end of the name: «Barilla spaghetti n. 5». */
function brandInName(index: ProductIndex, text: string): { text: string; brand: string } | null {
  const words = text.split(" ");
  for (let n = Math.min(5, words.length - 1); n >= 1; n--) {
    const [first, last] = [words.slice(0, n).join(" "), words.slice(-n).join(" ")];
    if (index.brands.has(nameKey(first))) return { text: tidy(words.slice(n).join(" ")), brand: first };
    if (index.brands.has(nameKey(last))) return { text: tidy(words.slice(0, -n).join(" ")), brand: last };
  }
  return null;
}

const madeBy = (index: ProductIndex, brand: string, food: ProductFood): boolean => {
  const foods = index.brands.get(nameKey(brand));
  return foods === "any" || Boolean(foods?.has(food.key));
};

const FRESH_DEPARTMENTS: ReadonlySet<string> = new Set(["ortofrutta", "carne_pesce"]);
const isMilk = (key: string) => key === "latte" || /^latte-(?:intero|parzialmente-scremato|scremato|senza-lattosio)$/.test(key);
const isPasta = (key: string) => key === "pasta" || key in PASTA_SHAPES;

interface Reading {
  text: string;
  /** Only when it is one of these foods. */
  only?: (f: ProductFood) => boolean;
}
/** The readings of the name without its brands, from the fullest: the first one the catalogue knows decides, never a shorter one. */
function* readings(named: string): Generator<Reading> {
  yield { text: named };
  const plain = without(named, HARMLESS);
  yield { text: plain };
  yield { text: without(plain, EGG_WORDS), only: (f) => f.key === "uovo" };
  yield { text: without(plain, PASTA_WORDS), only: (f) => isPasta(f.key) };
  yield { text: without(plain, COCOA_WORDS), only: (f) => f.key === "cioccolato-fondente" };
  yield { text: without(plain, AGE_WORDS), only: (f) => AGED.has(f.key) };
  yield { text: without(without(plain, HOMOGENISED), FRESHNESS_WORDS), only: (f) => isMilk(f.key) };
  yield { text: without(plain, TRAY), only: (f) => f.department === "latticini_uova" };
  const frozen = /surgelat|congelat/.test(plain);
  yield { text: without(plain, FRESHNESS_WORDS), only: (f) => FRESH_DEPARTMENTS.has(f.department ?? "") && !(frozen && NOT_WHEN_FROZEN.has(f.key)) };
  yield { text: without(without(plain, TRAY), FRESHNESS_WORDS), only: (f) => f.department === "carne_pesce" };
}

// ---------------------------------------------------------------------------
// The package

const BASE: Readonly<Record<Unit, readonly ["g" | "ml" | "piece", number]>> = { mg: ["g", 0.001], g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], cl: ["ml", 10], l: ["ml", 1000], piece: ["piece", 1] };
interface Pack {
  in: "g" | "ml" | "piece" | null;
  /** NaN when unknown: every comparison fails. */
  total: number;
  each: number;
  multi: boolean;
}
function packOf(input: ProductInput): Pack {
  const [base, factor] = input.unit ? BASE[input.unit] : [null, NaN];
  const total = input.amount === null ? NaN : input.amount * factor;
  const multi = (input.multipack ?? 1) > 1 || /\d ?[x×] ?\d/.test(input.name);
  return { in: base, total, each: total / (input.multipack ?? 1), multi };
}

/** Weighed foods printed in ml as well. Not the others: «Burro 200 ml» is for the skin, «Curry 250 ml» a sauce. */
const ALSO_BY_VOLUME: ReadonlySet<string> = new Set(["yogurt-bianco", "panna-acida", "creme-fraiche", "gelato", "ketchup", "maionese", "senape", "olio-cocco", "glassa-balsamico"]);
/** Drinks and stock by weight are something else: milk and stock in powder, an ice cream or a chocolate with rum. */
const neverByWeight = (food: ProductFood) => food.department === "bevande" || /^(?:brodo|bevanda)-/.test(food.key) || isMilk(food.key);

/** «Limone» against «Limoni»: on a shelf fruit is plural, and a flavour or a scent is singular. */
const isSingular = (food: ProductFood, text: string) => Boolean(food.plural) && nameKey(text).startsWith(nameKey(food.name)) && !nameKey(text).startsWith(nameKey(food.plural!));

/** Fruit and vegetables that could be nothing else: loose, said to be fresh, by the kilo or a few pieces. */
function surelyFresh(food: ProductFood, text: string, name: string, pack: Pack): boolean {
  if (FRESH_WORDS.test(name)) return true;
  if (pack.multi) return false;
  if (pack.in === "piece") return food.dimension === "count" && (pack.total === 1 || (pack.total <= FRESH_MAX_PIECES && !isSingular(food, text)));
  if (pack.in !== "g") return false;
  if (ALWAYS_FRESH.has(food.key)) return pack.total >= FRESH_MIN_G;
  // Only the bare name: «Prezzemolo tritato 50 g» is frozen or dried.
  if (LEAFY.has(food.key)) return nameKey(text) === nameKey(food.name) && pack.total >= LEAFY_FRESH_MIN_G;
  return pack.total >= FRESH_BIG_G && !FRESH_OR_NOT.has(food.key) && !isSingular(food, text);
}

/** The words name an allergen the food does not have, or declare one absent. */
function strangeAllergens(food: ProductFood, words: string): boolean {
  // Without the brands: «Rigoni di Asiago» is not a cheese.
  const said = allergensInName(words);
  const has = new Set([...(food.allergens ?? []), ...(food.mayContain ?? [])]);
  const ownFree = allergensInName(food.name).declaredFree;
  return said.contains.some((a) => !has.has(a)) || said.declaredFree.some((a) => !ownFree.includes(a));
}

/** Measured in a way this food is not sold. */
function strangeUnit(food: ProductFood, name: string, pack: Pack): boolean {
  if (pack.in === "ml") return food.dimension !== "volume" && !ALSO_BY_VOLUME.has(food.key);
  if (pack.in === "g") return neverByWeight(food) || (food.key === "uovo" && name.search(EGG_WORDS) < 0);
  return pack.in === "piece" && food.dimension !== "count" && food.department !== "ortofrutta";
}

/** Counted by the whole package: burgers weigh 100 g each, however many. */
const BY_THE_BOX: ReadonlySet<string> = new Set(["hamburger"]);

const packFits = (food: ProductFood, pack: Pack, anyCount = false) =>
  PACKS.every((p) => !p.foods.has(food.key) || (pack.in !== null && p.in !== pack.in) || ((BY_THE_BOX.has(food.key) ? pack.total : pack.each) >= (anyCount && p.in === "piece" ? 1 : (p.min ?? 0)) && pack.each <= (p.max ?? Infinity)));

/** What still speaks against a food whose name is the product's. */
function objection(index: ProductIndex, food: ProductFood, text: string, whole: string, input: ProductInput, brands: readonly string[]): ProductCandidate["why"] | null {
  if (NEVER_SURE.has(food.key)) return "generic_name";
  if (strangeAllergens(food, whole)) return "allergens";

  const name = input.name.toLowerCase();
  const pack = packOf(input);
  const produce = food.department === "ortofrutta";
  if (strangeUnit(food, name, pack)) return "unit";
  if (produce && DOSES.test(name)) return "form_unknown";
  if (!input.variableWeight) {
    if (produce ? !ONE_FORM.has(food.key) && !surelyFresh(food, text, name, pack) : FRESH_OR_NOT.has(food.key) && !FRESH_WORDS.test(name)) return "form_unknown";
    // One chocolate egg, or a box of them, is «uovo»; hens' eggs are «uova».
    if (!packFits(food, pack) || (food.key === "uovo" && pack.in === "piece" && isSingular(food, text))) return "pack_size";
  } else if (pack.in !== "piece") {
    // An unknown weight is no proof for meat; a pinch of a vegetable is its seeds, or dried.
    const min = LOOSE_MIN_G.get(food.key);
    if ((min !== undefined && !(pack.each >= min)) || (produce && pack.total < FRESH_MIN_G)) return "pack_size";
  }
  if (IN_SHELL_OR_NOT.has(food.key) && !SHELLED_WORDS.test(name)) return "form_unknown";
  if (DRY_OR_TINNED.has(food.key) && !COOKED_WORDS.test(name)) return "form_unknown";
  // Last: when it is the only thing left, the brand is all a person has to judge.
  if (!brands.every((b) => madeBy(index, b, food))) return "brand_unknown";
  return input.brand || input.brand === null ? null : "brand_missing";
}

// ---------------------------------------------------------------------------
// The shelf

/** The generic food of a shelf gives way to the one the name says too: «Pasta spaghetti» is spaghetti. */
const GENERIC: ReadonlySet<string> = new Set(["pasta", "riso", "farina", "latte"]);
/** For these a word that is harmless elsewhere is another food: «Farina tipo 1», «Farina di riso». */
const STRICT = /^(?:farina|latte|riso)/;

/** Meats and stand-ins that are no beef: «suino» goes without saying only for the cuts. */
const NOT_BEEF_STEMS = stemsOf("pollo tacchino suino suina maiale vitello agnello cavallo equino salmone tonno merluzzo soia ceci");

/**
 * What a beef burger may be called besides. Anything else is a doubt, on an open shelf too: they are made
 * of everything («di lenticchie», «di bufalo», «manzo e bacon»), and no list of the others would be whole.
 */
const BEEF_BURGER_STEMS = stemsOf(
  "bovino bovina bovini manzo scottona vitellone adulto adulta angus black aberdeen chianina marchigiana romagnola maremmana podolica fassona fassone piemontese limousine charolaise wagyu razza carne puro pura " +
    "nazionale italiano italiana igp classico classici maxi mini gran grande sottile sottili magro magri scelto scelti fresco freschi pezzi",
);

/** Pork by definition, in the recipes too: «Bacon di tacchino» or «Speck d'anatra» is another product. */
const PORK_CURED: ReadonlySet<string> = new Set(["prosciutto-cotto", "prosciutto-crudo", "pancetta", "guanciale", "speck", "mortadella", "salame", "salame-piccante", "coppa", "lardo", "strutto", "nduja", "cotechino"]);
const NOT_PORK_STEMS = stemsOf("pollo tacchino manzo bovino bovina vitello agnello pecora cavallo equino cervo cinghiale anatra oca salmone tonno");

/**
 * Names short enough to head a ready dish or a stand-in too: «Bacon di funghi», «Turkey bacon», «Filetti di pollo
 * teriyaki», «Wrap salmone affumicato». With a word we don't know beside them they are a doubt, on an open shelf too.
 */
const CLOSED_NAMES: ReadonlyArray<{ food: string; name: ReadonlySet<string>; also: ReadonlySet<string> }> = [
  { food: "pancetta", name: stemsOf("bacon"), also: stemsOf("affumicato affumicata dolce pancetta") },
  { food: "petto-pollo", name: stemsOf("filetto pollo"), also: stemsOf("petto") },
  { food: "cosce-pollo", name: stemsOf("cosce pollo anca"), also: new Set() },
  { food: "salmone-affumicato", name: stemsOf("salmone affumicato"), also: stemsOf("selvaggio selvatico reale rosso sockeye keta argentato irlandese canadese islandese danese alaska allevato") },
];

/** The food another one is made into: «Farina di castagne», «Pasta di acciughe», «Insalata di mare». */
const KIND_STEMS = stemsOf("farina pasta insalata olio latte riso macinato burger hamburger");

/** What the shelf says of a product: one of its foods, none of them, or a doubt only the name can settle. */
function onShelf(index: ProductIndex, shelf: Shelf, input: ProductInput): ProductMatch {
  const none: ProductMatch = { ingredientId: null, candidates: [] };
  const full = readName(input.name);
  const brand = input.brand ? readName(input.brand) : "";
  const inside = brandInName(index, full);
  const bare = [brand, inside?.brand ?? ""].filter(Boolean).reduce((text, b) => tidy(` ${text} `.replace(` ${b} `, " ")) || text, full);
  const said = stemsOf(bare);
  if (!shelf.plant && (STAND_IN_BRANDS.test(brand.trim()) || stemsOf(brand).has("veg") || (/(?<!\p{L})senza(?!\p{L})/u.test(brand) && !/lattosio/.test(brand)))) return none;

  const found = shelf.foods.flatMap((key) => {
    const food = index.byKey.get(key);
    if (!food) return [];
    const names = [...(index.stems.get(key) ?? []), ...(shelf.names?.[key] ?? []).map(stemsOf), ...(food.varieties ?? []).map((v) => stemsOf(`${food.name} ${v}`))];
    const best = names.filter((n) => n.size > 0 && [...n].every((w) => said.has(w))).sort((a, b) => b.size - a.size)[0];
    return best ? [{ food, best }] : [];
  });
  const specific = found.some((f) => !GENERIC.has(f.food.key)) ? found.filter((f) => !GENERIC.has(f.food.key) || f.best.size > 1) : found;
  const longest = Math.max(...specific.map((f) => f.best.size));
  const winners = specific.filter((f) => f.best.size === longest);
  // Its name says no food, but nothing else is sold here: «Chianti Classico» among the red wines.
  // A code, or «Articolo generico», is no name at all.
  const rest = winners.length || !shelf.rest || !/\p{L}/u.test(full) || full.includes("articolo generico") ? undefined : index.byKey.get(shelf.rest);
  if (rest) winners.push({ food: rest, best: new Set() });
  if (!winners.length) return none;
  const doubt = (why: ProductCandidate["why"]): ProductMatch => ({ ingredientId: null, candidates: candidates(winners.map((w) => w.food.id), why) });
  if (winners.length > 1) return doubt("several_foods");

  const { food, best } = winners[0]!;
  const strict = STRICT.test(food.key);
  const plain = stemsOf(shelf.plain ?? "");
  const not = stemsOf(shelf.not ?? "");
  const varieties = new Set((food.varieties ?? []).flatMap((v) => [...stemsOf(v)]));
  const left = [...stemsOf(bare.replace(NEUTRAL_PHRASES, " "))].filter((w) => !best.has(w) && (not.has(w) || (!varieties.has(w) && !plain.has(w) && !NEUTRAL_STEMS.has(w))) && !(/^\d+%?$|^%$/.test(w) && !(strict && /^\d{1,2}$/.test(w))));
  // A word that makes it something else, or another food beside this one: «Yogurt fragola».
  if (left.some((w) => CHANGING_STEMS.has(w) || not.has(w) || KIND_STEMS.has(w) || index.foodWords.has(w))) return none;
  // «Hamburger di pollo», «di suino» or «bovino e suino» is no beef burger, and no food of ours.
  if (food.key === "hamburger" && [...said].some((w) => NOT_BEEF_STEMS.has(w))) return none;
  if (food.key === "hamburger" && left.some((w) => !BEEF_BURGER_STEMS.has(w))) return doubt("extra_words");
  if (PORK_CURED.has(food.key) && [...said].some((w) => NOT_PORK_STEMS.has(w))) return none;
  if (left.length && !shelf.open) return doubt("extra_words");
  if (CLOSED_NAMES.some((c) => c.food === food.key && [...c.name].every((w) => said.has(w)) && left.some((w) => !c.also.has(w)))) return doubt("extra_words");
  // Where nothing else is sold, «Cannonau di Sardegna» is no fish and «avena senza lattosio» no milk.
  // Nor is «Pastagialla», among the eggs, pasta: the words that go without saying here name no allergen.
  if (!shelf.rest && !shelf.plant && strangeAllergens(food, bare.split(" ").filter((w) => !plain.has(wordStem(w))).join(" "))) return doubt("allergens");
  const pack = packOf(input);
  if (strangeUnit(food, input.name.toLowerCase(), pack)) return doubt("unit");
  if (!input.variableWeight && !packFits(food, pack, shelf.anyCount)) return doubt("pack_size");
  if (IN_SHELL_OR_NOT.has(food.key) && !SHELLED_WORDS.test(input.name.toLowerCase())) return doubt("form_unknown");
  return { ingredientId: food.id, candidates: [] };
}

/** The dried food of a herb, when the name says dried or its makers sell only dried ones. */
function driedOf(index: ProductIndex, id: string, input: ProductInput, brands: readonly string[]): string | null {
  const food = index.foods.get(id);
  const dried = food && DRIED.get(food.key);
  const driedFood = dried && index.byKey.get(dried);
  if (!driedFood || FRESH_WORDS.test(input.name.toLowerCase())) return null;
  const spiceMaker = brands.length > 0 && brands.every((b) => index.brands.get(nameKey(b)) !== "any" && madeBy(index, b, driedFood) && !madeBy(index, b, food));
  return DRIED_WORDS.test(input.name.toLowerCase()) || spiceMaker ? driedFood.id : null;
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
  const shelf = shelfOf(input.category);
  if (shelf) return onShelf(index, shelf, input);
  // «Senza marca», «N/D» or «-» is a brand like any other we don't know: no way to tell what it hides.
  const brand = input.brand || null;
  const full = readName(input.name);
  const named = withoutBrand(index, full, brand);
  const inside = brandInName(index, named);
  const own = brand ? [brand] : [];
  // The name as it is, then without the brand sent apart, then without the one we recognize in it.
  const names = [{ text: full, brands: own }, { text: named, brands: own }, ...(inside ? [{ text: inside.text, brands: [...own, inside.brand] }] : [])];
  let last = "";
  for (const { text: whole, brands } of names) {
    for (const { text, only } of readings(whole)) {
      if (!only && text) last = text;
      const found = find(index, text);
      if (!found.length || (only && !found.every((e) => only(index.foods.get(e.id)!)))) continue;
      if (found.length > 1) return { ingredientId: null, candidates: candidates(found.map((e) => e.id), "several_foods") };
      const { id: named, sure } = found[0]!;
      if (!sure) return { ingredientId: null, candidates: candidates([named], "generic_name") };
      const id = driedOf(index, named, input, brands) ?? named;
      const against = objection(index, index.foods.get(id)!, text, whole, input, brands);
      return against ? { ingredientId: null, candidates: candidates([id], against) } : { ingredientId: id, candidates: [] };
    }
  }
  const start = startOf(index, last);
  if (start.length) return { ingredientId: null, candidates: candidates(start, "extra_words") };
  const similar = matchName(index.matcher, last);
  const ids = similar.ingredientId ? [similar.ingredientId] : similar.candidates.map((c) => c.id);
  return ids.length ? { ingredientId: null, candidates: candidates(ids, "similar_name") } : none;
}

const candidates = (ids: readonly string[], why: ProductCandidate["why"]): ProductCandidate[] => ids.slice(0, PRODUCT_CANDIDATES_MAX).map((id) => ({ id, why }));
