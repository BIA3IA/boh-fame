/**
 * The shelves of the shops: what a product can be, given where its shop keeps it (docs/algoritmi/prodotti.md §2.3).
 *
 * The name alone leaves most products in doubt: «Fagioli borlotti» are dry or tinned, «Pera» is a fruit
 * or a juice, an unknown brand of mozzarella may be vegan. The shop answers all of it with its own category.
 * On a shelf we know, a product is one of ITS foods or nothing: the brand, the form and the order of the words
 * don't matter any more, while the words that change the product (flavours, «con», «senza») still do.
 *
 * To add a shelf: only if whatever it holds under those names is that food. No shelf, no help: the name decides alone.
 */

export interface Shelf {
  /** Read on one step of the category, lower case and without accents, from the most precise up. */
  is: RegExp;
  /** Read on the whole category, when the same step exists in two departments. */
  within?: RegExp;
  /** The catalogue keys it sells. Empty: nothing on it is an ingredient. */
  foods: readonly string[];
  /** Names that are sure on this shelf only: «lenticchie» among the tins. */
  names?: Readonly<Record<string, readonly string[]>>;
  /** Kinds of food that go without saying here and nowhere else: «pasta» among the pasta, never «Pasta di acciughe». */
  plain?: string;
  /** Words that make another product on this shelf only: «di capra» among the cheeses. */
  not?: string;
  /** A word we don't know is a place, a cut or the maker's line, so the product is that food all the same. */
  open?: true;
  /** What everything here is even when its name doesn't say it: «Barbera d'Asti» among the red wines. */
  rest?: string;
  /** However few: «2 uova» are eggs here, while by the name alone so few are chocolate ones. */
  anyCount?: true;
  /** The brands that stand in for a food sell the real one here: Alpro among the plant drinks. */
  plant?: true;
}

/** A category that holds no ingredients, whatever its last step says: «Babyfood > Creme e pastine». */
const NO_FOOD_WITHIN =
  /(?<!\p{L})(?:bimbi|babyfood|infanzia|neonat[oi]|omogeneizzat[oi]|animali|cani|gatti|pet ?food|igiene|detersivi|detergenza|pulizia|cura (?:della )?(?:casa|persona)|bellezza|farmacia|parafarmacia|integratori|cartoleria|piatti vegetali|mondo vegano|gelati|festivita|ricorrenze)(?!\p{L})/u;
/** «Surgelati e gelati» is a whole department: only a step of its own is ice cream. */
const BOTH_COLD = /surgelati e gelati|gelati e surgelati/g;

const CITRUS_AND_FRUIT = [
  "limone", "arancia", "mela", "pera", "banana", "pesca", "nettarina", "albicocca", "ciliegia", "fragola", "lampone", "mirtillo", "more", "frutti-bosco", "uva", "anguria", "melone", "fico", "kiwi", "ananas", "mango", "avocado", "lime",
  "pompelmo", "mandarino", "clementina", "cachi", "melagrana", "castagne", "susina", "cocco", "ribes",
];
const HERBS = ["basilico", "prezzemolo", "rosmarino", "salvia", "alloro", "origano-fresco", "timo", "coriandolo", "menta", "erba-cipollina", "aneto", "maggiorana", "dragoncello", "finocchietto", "erbe-aromatiche"];
const VEGETABLES = [
  "pomodoro", "pomodorino", "cipolla", "cipolla-rossa", "scalogno", "aglio", "carota", "sedano", "patata", "zucchina", "melanzana", "peperone", "zucca", "fagiolini", "spinaci", "funghi-champignon", "porro", "insalata-lattuga", "rucola",
  "peperoncino-fresco", "zenzero-fresco", "cetriolo", "broccolo", "cavolfiore", "cavolo-nero", "cavolo-cappuccio", "verza", "cavolini-bruxelles", "cime-rapa", "carciofo", "finocchio", "asparagi", "barbabietola", "ravanello",
  "radicchio", "scarola", "cicoria", "valeriana", "misticanza", "bietola", "sedano-rapa", "pastinaca", "fiori-zucca", "patata-dolce", "cipollotto", "cipolline", "fave", "finferli", "piselli",
];
const PRODUCE = [...CITRUS_AND_FRUIT, ...VEGETABLES, ...HERBS];
const PRODUCE_NAMES = {
  "insalata-lattuga": ["lattuga", "lattuga romana", "lattuga cappuccio", "lattuga gentile", "insalata gentile", "insalata romana", "insalata iceberg", "iceberg", "cuori di lattuga"],
  "cipolla-rossa": ["cipolla rossa", "cipolla rossa di tropea", "cipolla tropea"],
  cipolla: ["cipolla dorata", "cipolla bianca", "cipolla ramata", "cipolla"],
  "patata-dolce": ["patata dolce", "patata americana", "batata"],
  zucca: ["zucca delica", "zucca violina", "zucca mantovana", "zucca butternut", "zucca"],
  verza: ["cavolo verza", "verza"],
  "cavolo-cappuccio": ["cavolo cappuccio", "cavolo cappuccio bianco", "cavolo cappuccio rosso"],
  "zenzero-fresco": ["zenzero"],
  "peperoncino-fresco": ["peperoncino", "peperoncino piccante"],
  "origano-fresco": ["origano"],
  "funghi-champignon": ["funghi champignon", "champignon", "funghi prataioli"],
  "sedano-rapa": ["sedano rapa"],
  bietola: ["bieta", "bietola", "coste", "erbette"],
  // «Per forno», «per purè» on a bag of potatoes is advice, not a dish.
  patata: ["patata", "patata forno", "patata forno frittura", "patata forno fritte", "patata frittura", "patata friggere", "patata pure"],
  peperone: ["peperone", "peperone misti", "peperone mix"],
  "pomodorino": ["pomodorino", "pomodoro ciliegino", "ciliegino", "pomodoro datterino", "datterino", "pomodoro pachino", "pomodoro piccadilly", "pomodorino datterino", "pomodorino ciliegino", "piccadilly"],
  pomodoro: ["pomodoro", "pomodoro ramato", "pomodoro cuore di bue", "pomodoro grappolo", "pomodoro insalataro", "pomodoro costoluto", "pomodoro oblungo"],
} as const;
const PULSES_COOKED = {
  "borlotti-cotti": ["borlotti", "fagioli borlotti"],
  "cannellini-cotti": ["cannellini", "fagioli cannellini"],
  "ceci-cotti": ["ceci"],
  "lenticchie-cotte": ["lenticchie"],
  "fagioli-rossi": ["fagioli rossi", "red kidney"],
  "fagioli-neri": ["fagioli neri"],
  piselli: ["piselli"],
  mais: ["mais"],
} as const;
const PULSES_DRY = {
  "borlotti-secchi": ["borlotti", "fagioli borlotti"],
  "cannellini-secchi": ["cannellini", "fagioli cannellini"],
  "ceci-secchi": ["ceci"],
  "lenticchie-secche": ["lenticchie", "lenticchie verdi"],
  "lenticchie-rosse": ["lenticchie rosse"],
} as const;
const GRAINS = ["farro", "orzo", "quinoa", "bulgur", "miglio", "grano-saraceno", "cous-cous"];
const DRY_NAMES = { ...PULSES_DRY, "cous-cous": ["cous cous", "couscous"], orzo: ["orzo", "orzo perlato", "orzo precotto"], farro: ["farro", "farro perlato", "farro dicocco"], quinoa: ["quinoa", "quinoa bianca"], bulgur: ["bulgur", "bulghur"] } as const;
const DRY_PASTA = ["pasta", "pasta-corta", "pasta-lunga", "spaghetti", "pastina"];
const PASTA_NAMES = {
  "pasta-corta": ["orecchiette", "trofie", "strozzapreti", "eliche", "caserecce", "mezze maniche rigate", "tortiglione", "fusilloni", "penne ziti", "pennoni", "ziti", "cavatappi", "cellentani", "lumaconi", "lumache", "pipette", "celentani", "gnocchetti sardi", "malloreddus", "ditalini", "sedanini"],
  "pasta-lunga": ["bucatini", "spaghetti alla chitarra", "spaghettoni", "fettucce", "mafalde", "reginette", "linguine", "bavette"],
  spaghetti: ["spaghetto", "spaghetti"],
  pastina: ["stelline", "filini", "tempestina", "farfalline", "puntine", "quadrucci", "semi di melone", "ditalini piccoli", "midolline", "tubettini", "alfabeto", "corallini", "grattoni"],
} as const;
const RICE = ["riso", "riso-carnaroli", "riso-arborio", "riso-vialone-nano", "riso-originario", "riso-parboiled", "riso-basmati", "riso-integrale", "riso-venere"];
const RICE_NAMES = { "riso-vialone-nano": ["riso nano vialone", "vialone nano"], riso: ["riso baldo", "riso roma", "riso ribe", "riso sant'andrea", "riso rosa marchetti", "riso"] } as const;
const FLOUR = ["farina", "farina-00", "farina-0", "farina-manitoba", "farina-integrale", "farina-farro", "farina-riso", "farina-ceci", "farina-cocco", "farina-mandorle", "farina-grano-saraceno", "farina-castagne", "farina-mais-polenta", "semola", "semolino"];
const FLOUR_NAMES = {
  "farina-00": ["farina 00", "farina oo", "farina tipo 00", "farina grano tenero 00", "farina grano tenero tipo 00", "farina manitoba 00 per dolci"],
  "farina-0": ["farina 0", "farina tipo 0", "farina grano tenero 0", "farina grano tenero tipo 0"],
  "farina-manitoba": ["farina manitoba", "farina manitoba 0", "farina manitoba tipo 0", "farina manitoba 00", "farina manitoba grano tenero tipo 0"],
  "farina-integrale": ["farina integrale", "farina integrale grano tenero", "farina grano tenero integrale"],
  "farina-mais-polenta": ["farina mais polenta", "farina polenta", "farina mais", "farina bramata", "farina mais fioretto", "farina gialla", "farina polenta bramata"],
  "farina-farro": ["farina farro"],
  semola: ["semola rimacinata grano duro", "semola", "semola grano duro", "farina semola rimacinata", "farina grano duro"],
} as const;
const CHEESE = [
  "mascarpone", "ricotta", "mozzarella", "parmigiano", "grana-padano", "pecorino-romano", "fontina", "gorgonzola", "formaggio-spalmabile", "robiola", "stracchino", "scamorza", "provola", "provolone", "asiago", "emmental", "edamer", "groviera",
  "comte", "taleggio", "caciocavallo", "burrata", "mozzarella-bufala", "feta", "ricotta-salata", "caprino", "brie", "pecorino-sardo", "pecorino-toscano",
  "cheddar", "gouda", "camembert", "maasdam", "fontal", "halloumi", "manchego", "roquefort", "raclette", "montasio", "quartirolo", "primo-sale", "fiocchi-latte",
];
const CHEESE_NAMES = {
  mozzarella: ["mozzarella", "mozzarelline", "mozzarella fior di latte", "fiordilatte", "mozzarella ciliegine", "mozzarella bocconcini", "mozzarella treccia", "mozzarella julienne", "mozzarella per pizza", "ciliegine di mozzarella", "treccia"],
  "mozzarella-bufala": ["mozzarella di bufala", "mozzarella di bufala campana", "bufala campana", "mozzarella di latte di bufala"],
  parmigiano: ["parmigiano reggiano", "parmigiano"],
  "grana-padano": ["grana padano"],
  "pecorino-romano": ["pecorino romano"],
  stracchino: ["stracchino", "crescenza"],
  scamorza: ["scamorza", "scamorza bianca", "scamorza affumicata"],
  "formaggio-spalmabile": ["formaggio fresco spalmabile", "formaggio spalmabile"],
  gorgonzola: ["gorgonzola", "gorgonzola dolce", "gorgonzola piccante"],
  provolone: ["provolone", "provolone dolce", "provolone piccante", "provolone valpadana"],
  feta: ["feta", "feta greca"],
  caprino: ["caprino", "caprini"],
  ricotta: ["ricotta", "ricotta vaccina", "ricotta di pecora", "ricotta di bufala"],
} as const;
const POULTRY = ["petto-pollo", "cosce-pollo", "ali-pollo", "pollo-pezzi", "pollo-intero", "macinato-pollo", "petto-tacchino", "salsiccia-pollo", "faraona"];
const RED_MEAT = [
  "macinato-manzo", "macinato-maiale", "macinato-misto", "macinato-vitello", "fettine-manzo", "spezzatino-manzo", "manzo-brasato", "bistecca-manzo", "filetto-manzo", "roastbeef", "carpaccio-manzo", "hamburger", "fettine-vitello", "ossobuco",
  "lonza-maiale", "filetto-maiale", "costine-maiale", "stinco-maiale", "braciole-maiale", "spezzatino-maiale", "salsiccia", "agnello", "costolette-agnello", "coniglio", "anatra", "fegato", "fegatini", "trippa",
];
const MEAT = [...POULTRY, ...RED_MEAT];
const MEAT_NAMES = {
  "petto-pollo": ["petto pollo", "petto pollo fette", "fettine petto pollo", "fettine pollo", "filetto petto pollo", "petto pollo intero", "filetto intero pollo", "filetto pollo"],
  "cosce-pollo": ["cosce pollo", "sovracosce pollo", "fusi pollo", "coscette pollo", "cosciotti pollo", "fuselli pollo", "cosce sovracosce pollo", "cosce pollo con anca", "cosce pollo anca"],
  "ali-pollo": ["ali pollo", "alette pollo"],
  "pollo-intero": ["pollo intero", "pollo busto", "pollo eviscerato", "galletto"],
  "petto-tacchino": ["petto tacchino", "fesa tacchino", "fesa tacchino fette", "fettine tacchino", "fesa tacchino tranci"],
  "macinato-pollo": ["macinato pollo", "trita pollo"],
  "macinato-manzo": ["macinato bovino", "macinato bovino adulto", "macinato manzo", "trita bovino adulto", "trita bovino", "trita scelta bovino adulto", "carne trita bovino adulto", "macinato scelto bovino adulto"],
  "macinato-misto": ["macinato misto", "trita mista", "macinato bovino suino", "macinato bovino adulto suino", "trita bovino adulto suino"],
  "macinato-maiale": ["macinato suino", "trita suino"],
  "macinato-vitello": ["macinato vitello", "trita vitello"],
  "bistecca-manzo": ["bistecca bovino adulto", "bistecca bovino", "bistecca manzo", "costata bovino adulto", "entrecote bovino adulto", "tagliata bovino adulto", "bistecca scottona", "fiorentina bovino adulto"],
  "fettine-manzo": ["fettine bovino adulto", "fettine scelte bovino adulto", "scaloppine bovino adulto", "fettine manzo", "fette bovino adulto", "fettine bovino"],
  "spezzatino-manzo": ["spezzatino bovino adulto", "spezzatino bovino", "bocconcini bovino adulto", "spezzatino manzo"],
  "filetto-manzo": ["filetto bovino adulto", "filetto manzo", "filetto bovino"],
  "manzo-brasato": ["brasato bovino adulto", "arrosto brasato bovino adulto", "cappello prete bovino adulto", "reale bovino adulto"],
  "carpaccio-manzo": ["carpaccio bovino adulto", "carpaccio bovino", "carpaccio manzo"],
  hamburger: ["hamburger bovino adulto", "hamburger bovino", "hamburger", "hamburger scottona", "hamburger manzo"],
  "fettine-vitello": ["fettine vitello", "scaloppine vitello", "fesa vitello fette"],
  ossobuco: ["ossobuco", "ossibuchi vitello", "ossobuchi vitello", "ossibuchi", "ossobuco bovino adulto", "ossibuchi bovino adulto", "ossobuco vitello"],
  "lonza-maiale": ["lonza suino", "arista suino", "lonza suino fette", "lombo suino", "fettine lonza suino", "arista"],
  "filetto-maiale": ["filetto suino", "filetti suino"],
  "costine-maiale": ["costine suino", "puntine suino", "spare ribs suino"],
  "stinco-maiale": ["stinco suino"],
  "braciole-maiale": ["braciole suino", "braciole lombo suino", "braciole coppa suino", "costolette suino", "capocollo suino fette", "coppa suino fette", "bistecca suino"],
  "spezzatino-maiale": ["spezzatino suino", "bocconcini suino"],
  salsiccia: ["salsiccia", "salsiccia suino", "luganega", "salamella", "salsiccia luganega", "salamella suino", "salsiccia norcina"],
  "costolette-agnello": ["costolette agnello", "costine agnello"],
  agnello: ["agnello", "cosciotto agnello", "coscia agnello", "spalla agnello"],
  coniglio: ["coniglio", "coniglio intero", "coniglio pezzi", "coniglio parti", "cosce coniglio"],
  anatra: ["anatra", "petto anatra", "anatra intera"],
} as const;
const FISH = [
  "salmone", "gamberi", "cozze", "vongole", "calamari", "merluzzo", "tonno-fresco", "pesce-spada", "orata", "branzino", "sogliola", "platessa", "nasello", "sgombro", "sardine", "alici-fresche", "trota", "rana-pescatrice", "baccala-dissalato",
  "stoccafisso", "polpo", "seppia", "totani", "capesante", "scampi", "frutti-mare",
];
const FISH_NAMES = {
  "tonno-fresco": ["tonno", "tonno pinne gialle", "filetto tonno", "trancio tonno", "tranci tonno pinne gialle"],
  salmone: ["salmone", "filetto salmone", "trancio salmone", "filetto salmone norvegese", "cuori salmone"],
  merluzzo: ["merluzzo", "filetto merluzzo", "cuori merluzzo", "merluzzo nordico", "filetto merluzzo nordico"],
  nasello: ["nasello", "filetto nasello", "cuori nasello"],
  platessa: ["platessa", "filetto platessa"],
  sogliola: ["sogliola", "filetto sogliola"],
  orata: ["orata", "filetto orata"],
  branzino: ["branzino", "filetto branzino", "spigola"],
  trota: ["trota", "filetto trota", "trota salmonata", "filetto trota salmonata"],
  "pesce-spada": ["pesce spada", "trancio pesce spada", "spada"],
  gamberi: ["gambero", "code gambero", "mazzancolle", "gamberetti", "gambero argentino", "code mazzancolle", "gambero rosa", "gambero rosso"],
  calamari: ["calamari", "anelli calamaro", "calamaro"],
  "alici-fresche": ["alici", "acciughe"],
  "baccala-dissalato": ["baccala", "filetto baccala", "baccala dissalato", "baccala ammollato"],
  "rana-pescatrice": ["rana pescatrice", "coda rospo"],
  polpo: ["polpo", "polpi"],
} as const;
const SMOKED_SALMON_NAMES = { "salmone-affumicato": ["salmone affumicato", "salmone norvegese affumicato", "salmone affumicato norvegese", "salmone scozzese affumicato"] } as const;
const FROZEN_FRUIT = ["frutti-bosco", "lampone", "mirtillo", "more", "ribes", "fragola", "mango", "ananas"];
const FROZEN_FRUIT_NAMES = { "frutti-bosco": ["frutti bosco", "misto bosco", "misto frutti bosco", "mix frutti bosco", "frutti bosco misti"], ribes: ["ribes", "ribes rosso"] } as const;
/** Plain chips only: «speziate», «con cheddar», wedges and croquettes are other things. */
const CHIPS_NAMES = {
  "patatine-surgelate": ["patatine", "patatine fritte", "patatine stick", "patate stick", "patatine fritte stick", "patatine forno", "patatine forno stick", "patatine fritte forno", "patate fritte", "patate prefritte", "patate prefritte stick", "patatine prefritte", "patatine prefritte stick"],
} as const;
const FROZEN_VEGETABLES = ["minestrone-surgelato", "piselli", "spinaci", "fagiolini", "broccolo", "cavolfiore", "cavolini-bruxelles", "asparagi", "carciofo", "cime-rapa", "edamame", "fave", "funghi-misti", "funghi-champignon", "zucca", "basilico", "prezzemolo", "bietola", "cicoria", "porro", "carota", "cipolla", "frutti-bosco"];
const FROZEN_NAMES = { "minestrone-surgelato": ["minestrone", "minestrone leggero", "minestrone leggerezza", "minestrone legumi", "minestrone tradizione", "minestrone classico", "minestrone tradizionale", "minestrone verdure"], "funghi-champignon": ["funghi champignon", "champignon"], "funghi-misti": ["funghi misti", "misto funghi"], carciofo: ["cuori carciofo", "carciofi spicchi", "carciofi"], broccolo: ["broccoli", "broccoli rosette", "cime broccoli"], cavolfiore: ["cavolfiore", "cavolfiori rosette"], piselli: ["piselli", "pisellini", "piselli finissimi", "piselli novelli", "piselli primavera"], spinaci: ["spinaci", "spinaci foglia", "spinaci cubetti", "spinaci millefoglie"], fagiolini: ["fagiolini", "fagiolini finissimi", "fagiolini extra fini"], edamame: ["edamame", "soia edamame"], cipolla: ["cipolla", "cipolla cubetti", "cipolla tritata"], prezzemolo: ["prezzemolo", "prezzemolo tritato"], basilico: ["basilico", "basilico tritato"] } as const;
const CURED = ["prosciutto-cotto", "prosciutto-crudo", "pancetta", "guanciale", "speck", "mortadella", "salame", "salame-piccante", "bresaola", "coppa", "lardo", "strutto", "nduja", "wurstel", "cotechino"];
const CURED_NAMES = {
  pancetta: ["pancetta", "pancetta dolce", "pancetta affumicata", "pancetta tesa", "pancetta arrotolata", "cubetti pancetta", "cubetti pancetta dolce", "cubetti pancetta affumicata", "bacon", "bacon affumicato"],
  guanciale: ["guanciale", "guanciale stagionato", "guanciale pepe", "guanciale suino pepe", "guanciale stagionato pepe"],
  cotechino: ["cotechino", "cotechino precotto", "cotechino cotto"],
  "prosciutto-crudo": ["prosciutto crudo", "prosciutto parma", "prosciutto san daniele", "prosciutto crudo san daniele", "prosciutto crudo parma"],
  "prosciutto-cotto": ["prosciutto cotto", "prosciutto cotto scelto", "prosciutto cotto alta qualita"],
  mortadella: ["mortadella", "mortadella bologna"],
  bresaola: ["bresaola", "bresaola punta anca", "bresaola valtellina", "bresaola della valtellina punta anca"],
  speck: ["speck", "speck alto adige"],
  coppa: ["coppa", "coppa stagionata", "coppa parma", "coppa piacentina", "capocollo"],
  salame: ["salame", "salame milano", "salame ungherese", "salame napoli", "salame felino", "salame cacciatore", "salame cacciatorino", "salamino cacciatore", "salame varzi", "salame nostrano"],
  "salame-piccante": ["salame piccante", "spianata piccante", "spianata calabra", "ventricina"],
  wurstel: ["wurstel", "wurstel suino", "wurstel pollo tacchino", "wurstel puro suino"],
} as const;
const SPICES = [
  "pepe-nero", "pepe-bianco", "pepe-rosa", "peperoncino-secco", "noce-moscata", "zafferano", "zafferano-pistilli", "paprika-dolce", "paprika-affumicata", "paprika-piccante", "cannella", "cannella-stecca", "cumino", "curry", "garam-masala",
  "chiodi-garofano", "anice-stellato", "semi-finocchio", "semi-coriandolo", "cardamomo", "curcuma", "zenzero-polvere", "ginepro", "semi-senape", "erbe-provenza", "origano", "pepe-caienna", "aglio-polvere", "cipolla-polvere", "sale-fino", "sale-grosso", "sale-fiocchi",
  // Dried herbs: on this shelf «Rosmarino 20 g» is never the fresh one. Bay leaf has one food for both forms.
  "semi-sesamo", "semi-papavero", "vaniglia",
  "alloro", "rosmarino-secco", "salvia-secca", "timo-secco", "basilico-secco", "prezzemolo-secco", "menta-secca", "maggiorana-secca",
];
const VANILLA_PODS = ["bacca vaniglia", "bacche vaniglia", "vaniglia bacche", "vaniglia bacca", "baccello vaniglia", "baccelli vaniglia"] as const;
const SPICE_NAMES = {
  alloro: ["alloro", "alloro foglie", "foglie alloro"],
  "rosmarino-secco": ["rosmarino", "rosmarino aghi"],
  "salvia-secca": ["salvia", "salvia foglie"],
  "timo-secco": ["timo"],
  "basilico-secco": ["basilico", "basilico foglie"],
  "prezzemolo-secco": ["prezzemolo"],
  "menta-secca": ["menta", "menta foglie"],
  "maggiorana-secca": ["maggiorana"],
  "zenzero-polvere": ["zenzero", "zenzero macinato", "zenzero polvere"],
  cannella: ["cannella", "cannella macinata", "cannella polvere"],
  "cannella-stecca": ["cannella stecche", "cannella stecca", "stecche cannella"],
  "peperoncino-secco": ["peperoncino", "peperoncino macinato", "peperoncino frantumato", "peperoncini", "peperoncino polvere"],
  "pepe-nero": ["pepe nero", "pepe nero grani", "pepe nero macinato", "pepe nero polvere"],
  "pepe-bianco": ["pepe bianco", "pepe bianco grani", "pepe bianco macinato"],
  "noce-moscata": ["noce moscata", "noce moscata macinata", "noci moscate"],
  zafferano: ["zafferano", "zafferano polvere"],
  "zafferano-pistilli": ["zafferano pistilli", "zafferano stimmi", "pistilli zafferano"],
  // Without another word paprika is the sweet one, as in the recipes: the hot and the smoked one say so.
  "paprika-dolce": ["paprika dolce", "paprica dolce", "paprika", "paprica"],
  "paprika-affumicata": ["paprika affumicata", "paprika dolce affumicata"],
  "paprika-piccante": ["paprika piccante", "paprika forte"],
  "chiodi-garofano": ["chiodi garofano", "chiodi garofano interi"],
  cumino: ["cumino", "cumino macinato", "cumino semi", "semi cumino"],
  "semi-coriandolo": ["coriandolo", "semi coriandolo", "coriandolo macinato"],
  "semi-finocchio": ["semi finocchio", "finocchio semi"],
  "semi-sesamo": ["semi sesamo", "sesamo"],
  "semi-papavero": ["semi papavero", "papavero"],
  vaniglia: VANILLA_PODS,
  ginepro: ["ginepro", "bacche ginepro"],
  curcuma: ["curcuma", "curcuma macinata", "curcuma polvere"],
  origano: ["origano", "origano foglie", "origano siciliano"],
  "sale-fino": ["sale fino", "sale marino fino", "sale iodato fino", "sale marino iodato fino"],
  "sale-grosso": ["sale grosso", "sale marino grosso", "sale iodato grosso", "sale marino iodato grosso"],
  "erbe-provenza": ["erbe provenza"],
  "aglio-polvere": ["aglio polvere", "aglio granulare", "aglio granulato", "aglio macinato", "aglio disidratato"],
  "cipolla-polvere": ["cipolla polvere", "cipolla granulare", "cipolla granulata", "cipolla macinata"],
} as const;
const OIL = ["olio-evo", "olio-oliva", "olio-semi", "olio-mais", "olio-arachidi", "olio-cocco", "olio-sesamo"];
const OIL_NAMES = {
  "olio-evo": ["olio extra vergine oliva", "olio extravergine oliva", "olio evo", "olio extra vergine", "extra vergine oliva", "extravergine oliva"],
  "olio-oliva": ["olio oliva"],
  "olio-semi": ["olio semi girasole", "olio girasole", "olio semi vari", "olio semi", "olio semi girasole alto oleico"],
  "olio-mais": ["olio semi mais", "olio mais"],
  "olio-arachidi": ["olio semi arachide", "olio arachide", "olio semi arachidi"],
} as const;
const VINEGAR = ["aceto-vino", "aceto-balsamico", "aceto-mele", "glassa-balsamico"];
const VINEGAR_NAMES = {
  "aceto-vino": ["aceto vino", "aceto vino bianco", "aceto vino rosso", "aceto bianco", "aceto rosso"],
  "aceto-balsamico": ["aceto balsamico", "aceto balsamico modena"],
  "aceto-mele": ["aceto mele", "aceto mela"],
  "glassa-balsamico": ["glassa aceto balsamico", "glassa aceto balsamico modena", "crema aceto balsamico", "crema aceto balsamico modena"],
} as const;
const TOMATO = ["passata-pomodoro", "pomodori-pelati", "polpa-pomodoro", "concentrato-pomodoro"];
const TOMATO_NAMES = {
  "passata-pomodoro": ["passata", "passata pomodoro", "passata rustica", "passata vellutata", "passata verace", "passata pomodoro datterino", "passata pomodorini", "passata ciliegino", "passata datterini"],
  "pomodori-pelati": ["pelati", "pomodori pelati", "pelati san marzano", "pomodoro san marzano pelati"],
  "polpa-pomodoro": ["polpa", "polpa pomodoro", "polpa fine", "polpa pezzi", "pomodori pezzi", "polpa pomodoro pezzi", "polpa pomodoro finissima", "cubetti pomodoro", "polpa cubetti"],
  "concentrato-pomodoro": ["concentrato pomodoro", "doppio concentrato pomodoro", "doppio concentrato", "triplo concentrato pomodoro"],
} as const;
const TINNED_FISH = ["tonno-olio", "tonno-naturale", "sgombro-olio", "acciughe", "pasta-acciughe", "sardine"];
const TINNED_FISH_NAMES = {
  "tonno-olio": ["tonno olio oliva", "tonno olio extravergine oliva", "tonno olio extra vergine oliva", "filetti tonno olio oliva", "tranci tonno olio oliva", "tonno olio girasole", "tonno olio semi girasole", "trancio intero tonno olio oliva", "filetti tonno olio extravergine oliva"],
  "tonno-naturale": ["tonno naturale", "filetti tonno naturale", "tranci tonno naturale"],
  "sgombro-olio": ["sgombro olio oliva", "filetti sgombro olio oliva", "filetti sgombro olio girasole", "filetti sgombro olio extravergine oliva", "filetti sgombro olio semi girasole"],
  acciughe: ["acciughe", "filetti acciughe", "filetti alici", "alici olio oliva", "filetti alici olio oliva", "filetti acciughe olio oliva", "filetti acciughe olio girasole", "filetti alici olio girasole", "filetti acciughe olio extravergine oliva", "filetti acciughe distese olio oliva"],
  "pasta-acciughe": ["pasta acciughe"],
} as const;
const PICKLES = ["olive-nere", "olive-verdi", "capperi", "cetriolini", "carciofini", "giardiniera", "pomodori-secchi", "funghi-olio", "peperoni-olio", "lupini"];
const PICKLE_NAMES = {
  "olive-nere": ["olive nere", "olive taggiasche", "olive leccino", "olive gaeta", "olive kalamata", "olive nere taggiasche", "olive riviera", "olive nere infornate", "olive nere forno"],
  "olive-verdi": ["olive verdi", "olive bella cerignola", "olive cerignola", "olive nocellara", "olive verdi nocellara", "olive nocellara belice", "olive castelvetrano", "olive halkidiki", "olive verdi halkidiki", "olive verdi bella cerignola"],
  capperi: ["capperi", "capperi sale", "capperi aceto", "capperi pantelleria", "capperi lacrimella"],
  cetriolini: ["cetriolini", "cetriolini aceto", "cetrioli", "cetriolini agrodolce"],
  carciofini: ["carciofini", "carciofini olio", "carciofini sottolio", "carciofi olio", "carciofini olio girasole", "carciofini olio oliva"],
  "pomodori-secchi": ["pomodori secchi", "pomodori secchi olio", "pomodori secchi sottolio", "pomodori secchi olio girasole", "pomodorini secchi"],
  "funghi-olio": ["funghi olio", "funghi sottolio", "champignon olio", "funghi champignon sottolio", "funghi champignon olio", "funghi champignon trifolati olio"],
  "peperoni-olio": ["peperoni olio", "peperoni sottolio"],
} as const;
const DRIED = [
  "noci", "nocciole", "mandorle", "pistacchi", "anacardi", "arachidi", "pinoli", "noci-pecan", "noci-macadamia", "uvetta", "datteri", "prugne-secche", "albicocche-secche", "fichi-secchi", "semi-sesamo", "semi-papavero", "semi-girasole",
  "semi-zucca", "semi-lino", "mandorle-lamelle", "mandorle-tritate", "castagne",
];
const DRIED_NAMES = {
  noci: ["gherigli noci", "noci sgusciate"],
  nocciole: ["nocciole sgusciate", "nocciole tostate", "nocciole pelate", "nocciole intere", "granella nocciole"],
  mandorle: ["mandorle sgusciate", "mandorle pelate", "mandorle dolci pelate", "mandorle dolci sgusciate"],
  pistacchi: ["pistacchi sgusciati"],
  arachidi: ["arachidi sgusciate", "arachidi pelate"],
  anacardi: ["anacardi", "anacardi naturali"],
  pinoli: ["pinoli", "pinoli sgusciati"],
  uvetta: ["uvetta", "uva sultanina", "uva passa", "uvetta sultanina"],
  "prugne-secche": ["prugne", "prugne secche", "prugne denocciolate", "prugne secche denocciolate", "prugne california"],
  "albicocche-secche": ["albicocche", "albicocche secche", "albicocche denocciolate", "albicocche secche denocciolate"],
  "fichi-secchi": ["fichi", "fichi secchi"],
  datteri: ["datteri", "datteri medjoul", "datteri medjool", "datteri deglet nour", "datteri denocciolati"],
  "semi-girasole": ["semi girasole decorticati", "semi girasole sgusciati"],
  "semi-zucca": ["semi zucca decorticati", "semi zucca sgusciati"],
  "mandorle-lamelle": ["mandorle lamelle", "mandorle filetti", "mandorle scaglie"],
  "mandorle-tritate": ["granella mandorle", "mandorle tritate"],
} as const;
const BAKING = [
  "lievito-dolci", "lievito-birra-secco", "lievito-birra-fresco", "lievito-madre", "bicarbonato", "ammoniaca-dolci", "vanillina", "vaniglia", "estratto-vaniglia", "fecola", "amido-mais", "amido-riso", "zucchero-velo", "zucchero-vanigliato",
  "gelatina-fogli", "agar-agar", "gocce-cioccolato", "cacao-amaro", "granella-zucchero", "zuccherini-colorati", "pasta-mandorle", "canditi", "farina-cocco", "farina-mandorle", "latte-condensato", "mandorle-lamelle", "mandorle-tritate", "nocciole", "pistacchi", "savoiardi", "pan-di-spagna",
];
const BAKING_NAMES = {
  "lievito-dolci": ["lievito dolci", "lievito vanigliato", "lievito vanigliato dolci", "lievito pane degli angeli", "lievito polvere dolci"],
  "lievito-birra-secco": ["lievito birra secco", "lievito birra", "lievito secco", "lievito birra disidratato"],
  "lievito-birra-fresco": ["lievito birra fresco", "lievito fresco"],
  "gocce-cioccolato": ["gocce cioccolato", "gocce cioccolato fondente", "gocce fondente"],
  "amido-mais": ["amido mais", "maizena"],
  fecola: ["fecola", "fecola patate"],
  "cacao-amaro": ["cacao amaro", "cacao amaro polvere", "cacao zuccherato non", "cacao amaro magro", "cacao amaro magro polvere"],
  "zucchero-velo": ["zucchero velo", "zucchero velo vanigliato"],
  "gelatina-fogli": ["gelatina fogli", "gelatina alimentare fogli", "colla pesce"],
  vaniglia: VANILLA_PODS,
  nocciole: ["granella nocciole"],
  pistacchi: ["granella pistacchi"],
  "zuccherini-colorati": ["codette colorate", "codette zucchero", "codette colorate zucchero", "zuccherini colorati"],
  "latte-condensato": ["latte condensato", "latte condensato zuccherato"],
} as const;
const MILK = ["latte", "latte-intero", "latte-parzialmente-scremato", "latte-scremato", "latte-senza-lattosio"];
const MILK_NAMES = { "latte-scremato": ["latte scremato", "latte magro"], "latte-parzialmente-scremato": ["latte ps", "latte p s", "latte parzialmente scremato"], "latte-intero": ["latte intero"] } as const;
const CREAM = ["panna-fresca", "panna-cucina", "besciamella", "panna-acida", "creme-fraiche", "mascarpone"];
const CREAM_NAMES = { "panna-fresca": ["panna fresca", "panna montare", "panna fresca montare", "panna fresca liquida"], "panna-cucina": ["panna cucina", "panna cucinare"], besciamella: ["besciamella"] } as const;
const YOGURT = ["yogurt-bianco"];
const YOGURT_NAMES = {
  "yogurt-bianco": ["yogurt bianco", "yogurt bianco naturale", "yogurt naturale", "yogurt magro bianco", "yogurt magro naturale", "yogurt greco", "yogurt greco bianco", "yogurt greco naturale", "yogurt intero bianco", "yogurt intero naturale", "yogurt magro"],
} as const;
const FRESH_PASTA = ["pasta-fresca-uovo", "tortellini", "ravioli", "gnocchi", "sfoglia-lasagne", "pasta-sfoglia", "pasta-brisee", "pasta-frolla", "pasta-fillo", "pasta-pizza"];
const FRESH_PASTA_NAMES = {
  gnocchi: ["gnocchi", "gnocchi patate", "chicche patate", "gnocchetti patate"],
  "sfoglia-lasagne": ["lasagne", "sfoglia lasagne", "lasagne uovo", "sfoglia uovo lasagne", "sfoglie lasagne"],
  "pasta-fresca-uovo": ["tagliatelle", "tagliatelle uovo", "fettuccine uovo", "fettuccine", "tagliolini uovo", "pappardelle uovo", "pappardelle", "tagliolini", "maltagliati uovo"],
  "pasta-sfoglia": ["pasta sfoglia", "pasta sfoglia rotonda", "pasta sfoglia rettangolare", "sfoglia rotonda", "sfoglia rettangolare"],
  "pasta-brisee": ["pasta brisee", "brisee", "pasta brise"],
  "pasta-frolla": ["pasta frolla", "frolla"],
  "pasta-fillo": ["pasta fillo", "pasta phyllo"],
  "pasta-pizza": ["pasta pizza", "impasto pizza", "base pizza"],
  tortellini: ["tortellini", "tortellini carne", "tortellini prosciutto crudo", "cappelletti carne"],
  ravioli: ["ravioli ricotta spinaci", "ravioli", "tortelloni ricotta spinaci"],
} as const;

const SPARKLING_WINE = ["spumante"];
const WINES = ["vino-bianco", "vino-rosso", "vino-rosato"];
const WINE_NAMES = { "vino-bianco": ["vino bianco", "bianco"], "vino-rosso": ["vino rosso", "rosso"], "vino-rosato": ["vino rosato", "rosato", "vino rose", "rose"] } as const;
/** A wine that is sweet, sparkling or flavoured is not the one a recipe calls for by its colour. */
const OTHER_WINES = "dolce amabile frizzante frizzantino vivace mosso spumante prosecco champagne brut lambrusco moscato passito recioto santo novello brachetto sangue giuda bonarda fragolino sangria brule vermouth aromatizzato aromatizzata analcolico dealcolato dealcolizzato dealcolizzata friz alcohol alcol zero aceto birra liquore grappa marsala porto sherry";
/** Grapes of the other colour, for a wine on the wrong shelf. Pinot nero and sauvignon are left out: they can be both. */
const WHITE_GRAPES = "vermentino chardonnay grigio trebbiano blanc thurgau traminer gewurztraminer riesling pecorino falanghina fiano greco grillo inzolia insolia catarratto verdicchio garganega soave gavi arneis ribolla friulano verduzzo passerina moscato zibibbo malvasia";
const RED_GRAPES = "merlot cabernet sangiovese montepulciano barbera dolcetto nebbiolo primitivo negroamaro aglianico syrah shiraz teroldego lagrein cannonau chianti barolo valpolicella";
const BEER_ONLY = "bicchiere bicchieri sottobicchieri melograno pesca ciliegia lampone rosee desperados tequita analcolica analcolico alcohol alcol free radler limone lemon shandy zero ginger zenzero tequila aromatizzata agrumi mojito succo vino acqua gin panache kombucha sidro cider";
const LIQUORS = ["grappa", "limoncello", "rum", "brandy", "marsala", "vermut", "alchermes", "liquore-arancia"];
const LIQUOR_NAMES = {
  rum: ["rum", "rhum", "ron"], vermut: ["vermut", "vermouth"], limoncello: ["limoncello", "liquore limoncello", "liquore limoni", "limoncello sorrento", "liquore limone sorrento"],
  "liquore-arancia": ["liquore arancia", "triple sec", "grand marnier", "cointreau"],
} as const;
/** The seeds on top are among what the buns may contain (`mayContain`), so here they change nothing. */
const BUN_NAMES = ["pane hamburger", "panini hamburger", "pane burger", "burger buns", "pane maxi hamburger", "panini hamburger con sesamo", "panini hamburger con semi sesamo", "pane hamburger con sesamo", "pane hamburger con semi sesamo", "pane hamburger sesamo", "panini hamburger semi sesamo", "burger buns con sesamo", "burger buns sesamo"] as const;
const BREAD = ["pane-carre", "pane-integrale", "pane-casereccio", "pane-hamburger", "pane-arabo", "baguette", "piadina", "tortilla", "panini", "pangrattato"];
const BREAD_NAMES = {
  "pane-carre": ["pancarre", "pan carre", "pan bauletto", "pan bauletto bianco", "pan bauletto grano duro", "pane carre", "american sandwich", "pane american sandwich", "pane tramezzini", "pane sandwich", "pane cassetta"],
  "pane-integrale": ["pane integrale", "pane integrale fette", "pan bauletto integrale", "pane cassetta integrale", "pane bauletto integrale"],
  "pane-casereccio": ["pane casereccio", "pane pugliese", "pane toscano", "pane altamura"],
  "pane-hamburger": BUN_NAMES,
  pangrattato: ["pangrattato", "pane grattugiato"],
  "pane-arabo": ["pane arabo", "pita", "pane pita"],
  piadina: ["piadina", "piadine"],
  tortilla: ["tortilla", "tortillas"],
} as const;
const FRUIT_IN_JAM =
  "fragola fragole fragoline albicocca albicocche ciliegia ciliegie amarena amarene visciole pesca pesche mirtillo mirtilli lampone lamponi more mora arancia arance rosse limone limoni prugna prugne susina susine fico fichi frutti bosco rossi mandarino mandarini clementine pera pere mela mele ribes sambuco cotogne melograno bergamotto uva ananas mango kiwi castagne marroni nera nere amare bianca confettura";

/** From the most precise. The first one that reads a step of the category, starting from the last, is the shelf. */
export const SHELVES: readonly Shelf[] = [
  // Nothing for the kitchen
  { is: /caramell|chewing|^gomme|snack (?:dolci|cioccolato|salati$)|merend|barrett|croissant|pasticceria|^torte|^dessert|budini|biscotti (?!e dolci)|^pandoro|^panettone|^uova di pasqua/, foods: [] },
  { is: /patatine e pop|salatini|^patatine e snack salati$|pop ?corn/, foods: [] },
  { is: /te'? freddo|sciroppi$|succhi|spremute|nettari|pouch|bibite|bevande gassate|reintegratori|energy|aperitivi|analcolic|bevande a base latte|^da bere$/, foods: [] },
  { is: /infusi e tisane|^tisane|capsule|cialde|compatibili|solubile$|caffe in grani|decaffeinato|altri sistemi/, foods: [] },
  { is: /piatti pronti|primi piatti|secondi|pronti (?:da|al)|pronto da|^pizze|^gastronomia$|specialita di gastronomia|^antipasti|sandwich|zuppe|vellutate|^sughi$|^sughi (?:dispensa|freschi|pronti)|^sushi|tagliata$|sciroppat|mousse|riso express|minestre|ai gusti$|^mix$|hummus|pate/, foods: [] },
  { is: /formaggi e affettati vegetali|specialita vegetali|senza lattosio$|senza glutine|^vegetale$|benessere$/, foods: [] },
  // The same shelves in other shops' words: Italmark and the shops on Glovo
  { is: /^(?:vaschette|stecchi|coni|coppe)(?: gelato)?$|sorbetti|ghiaccioli/, foods: [] },
  { is: /bevande energetiche|sport drink|red bull|altre bevande non gassate|^preparati per bevande|^solubili|sciroppi|orzo e sostitutivi|preparati istantanei|acque aromatizzate|^infusi|^camomilla$/, foods: [] },
  // Closed: «bicolore», «fondente», «al pistacchio» are other spreads.
  { is: /^creme spalmabili(?: dolci)?$/, not: "latte bianca bianco bicolore fondente pistacchio mandorle arachidi cocco caffe biscotto proteica", foods: ["crema-nocciole", "nutella"], names: { "crema-nocciole": ["crema nocciole", "crema spalmabile nocciole", "crema nocciole cacao", "crema spalmabile nocciole cacao", "crema spalmabile con nocciole cacao"] } },
  { is: /cioccolatini|praline|cioccolati e|torron|calendari|creme spalmabili|^composte$|^muesli|^mostarda$|altri biscotti|natalizi|delle feste$/, foods: [] },
  { is: /^focacce, pinse|^basi e preparati per pizze/, plain: "fresca rettangolare rotonda rotolo rustica semola grano duro", not: "senza glutine integrale", open: true, foods: FRESH_PASTA.filter((f) => /^pasta-(?:pizza|sfoglia|brisee|frolla|fillo)$/.test(f)), names: FRESH_PASTA_NAMES },
  { is: /^pizza|pizzette|^focacce|impanati e ripieni|snack surgelati|contorni surgelati|^spuntini|^(?:pasta e riso|sughi e salse) surgelati$|^primi pronti$|^gallette$/, foods: [] },
  { is: /^patat(?:in)?e(?: surgelate| fritte)?$/, within: /surgelat/, plain: "surgelato", not: "dolci speziate cheddar formaggio bacon paprika cipolla crocchette spicchi", foods: ["patatine-surgelate"], names: CHIPS_NAMES },
  { is: /dietetici?|proteici$|sostitutivi pasto|alternative vegetali|^carne in scatola$|prodotti vegetali|^alimenti vegetali$|^alimentazione bambini$|carne pronta/, foods: [] },
  { is: /^conserve salmone$|^salmone$/, within: /prodotti alimentari|conserve/, foods: [] },
  { is: /^biscotti$/, foods: ["savoiardi", "amaretti", "biscotti-secchi", "biscotti-digestive"], names: { "biscotti-secchi": ["biscotti secchi"], "biscotti-digestive": ["digestive", "biscotti digestive", "biscotti digestive integrali", "digestive integrali"] } },
  { is: /^tavolette/, plain: "tavoletta cacao extra", not: "ripieno farcito caramello cookie oreo tuc biscotto cereali peperoncino sale dubai crunch cremoso mousse assortito assortite kinder modica granella nut nuts hazelnuts wafer gianduia bueno digestive petit stevia raffaello noir blocchi uovo nocciolato nocciole mandorle lindor coffee semi", open: true, foods: ["cioccolato-fondente", "cioccolato-latte", "cioccolato-bianco"], names: { "cioccolato-fondente": ["cioccolato fondente", "fondente", "extra fondente"], "cioccolato-latte": ["cioccolato latte"], "cioccolato-bianco": ["cioccolato bianco"] } },
  { is: /^(?:confetture(?: e marmellate)?|marmellate(?: e confetture)?)$/, plain: FRUIT_IN_JAM, not: "mostarda gelatina peperoncino peperoni bacon", open: true, foods: ["marmellata"], names: { marmellata: ["marmellata", "confettura", "confettura extra"] } },
  // Plant drinks
  { is: /^(?:bevande vegetali|avena|soia|mandorla|bevande riso|altre bevande)$/, within: /bevande vegetali/, plant: true, plain: "bevanda drink latte vegetale senza lattosio glutine gluten free zero gusto con vitamine calcio grassi classico barista", not: "matcha cocco cacao vaniglia cioccolato nocciola caffe panna yogurt", open: true, foods: ["bevanda-avena", "bevanda-soia", "bevanda-mandorla", "bevanda-riso"], names: { "bevanda-avena": ["avena"], "bevanda-soia": ["soia"], "bevanda-mandorla": ["mandorla", "mandorle"], "bevanda-riso": ["riso"] } },
  // Beer, wine, spirits, water
  { is: /^birr[ae]/, plain: "senza glutine", not: BEER_ONLY, open: true, foods: ["birra"], names: { birra: ["birra", "beer", "bier"] }, rest: "birra" },
  { is: /^vin[io] ross[io]|^rossi /, within: /vin[io]/, not: `${OTHER_WINES} rosato rosati rose chiaretto chiar ${WHITE_GRAPES}`, open: true, foods: ["vino-rosso"], names: WINE_NAMES, rest: "vino-rosso" },
  { is: /^vin[io] bianc(?:o|hi)|^bianchi /, within: /vin[io]/, not: `${OTHER_WINES} rosato rosati rose chiaretto nero ${RED_GRAPES}`, open: true, foods: ["vino-bianco"], names: WINE_NAMES, rest: "vino-bianco" },
  { is: /^vin[io] ros(?:e|ati)$|^rosati /, within: /vin[io]/, not: OTHER_WINES, open: true, foods: ["vino-rosato"], names: WINE_NAMES, rest: "vino-rosato" },
  { is: /^altri vini$|^vino da tavola|^vini rosati e frizzanti$|^vini$/, plain: "vino tavola", not: OTHER_WINES, open: true, foods: WINES, names: WINE_NAMES },
  { is: /prosecco|bollicine|^champagne|metodo classico/, not: "dolce moscato brachetto analcolico rose rosato champagne alcohol alcol zero aperitivo cocktail", open: true, foods: SPARKLING_WINE, names: { spumante: ["spumante", "prosecco", "vino spumante"] } },
  { is: /^grapp[ae]$/, not: "liquore pino mugo ginepro pera erbe miele camomilla liquirizia mirtillo ruta crema cocktail sambuca amaro", open: true, foods: ["grappa"], rest: "grappa" },
  { is: /liquori|distillati|brandy|^rh?um$|^limoncello$/, plain: "liquore", not: "crema miele cocktail cooler cola spiced aperitivo cioccolato babbe baba", open: true, foods: LIQUORS, names: LIQUOR_NAMES },
  { is: /^acqua (?:gassata|frizzante|effervescente)/, plain: "acqua minerale", not: "aromatizzata tonica gusto limone", open: true, foods: ["acqua-frizzante"], rest: "acqua-frizzante" },
  { is: /^acqua naturale$/, foods: [] },
  // Coffee and tea
  { is: /^caffe macinato$/, not: "orzo ginseng decaffeinato deca dek decaf decaffe capsule cialde solubile grani", plain: "macinato espresso moka miscela aroma gusto crema cremoso", open: true, foods: ["caffe-macinato"], names: { "caffe-macinato": ["caffe"] }, rest: "caffe-macinato" },
  { is: /^caffe$/, not: "orzo ginseng decaffeinato deca dek capsule capsula cialde cialda solubile grani bevanda freddo cappuccino", plain: "espresso moka miscela aroma gusto", foods: ["caffe-macinato"], names: { "caffe-macinato": ["caffe macinato", "caffe moka"] } },
  { is: /^te$|^te, tisane e infusi$/, plain: "filtri filtro bustine classico nero", not: "verde bianco deteinato matcha earl grey limone pesca bergamotto preparato istantaneo solubile zuccherato rooibos chai polvere infuso freddo", open: true, foods: ["te"], names: { te: ["te", "te nero", "english breakfast"] } },
  // Bread. On the burger shelf a plain «4 panini» is for burgers
  { is: /^(?:panini|pane) (?:per|da) hamburger/, plain: "pane panini pezzi ideale per morbido morbidi maxi", not: "cereali multicereali segale semi soia latte brioche burro olio glutine proteico hot dog", open: true, foods: ["pane-hamburger"], names: { "pane-hamburger": ["panini", "buns", ...BUN_NAMES] } },
  { is: /^pane$|^pane (?:confezionato|a fette|e panini)|^panini per hamburger|^altro pane|^piadine/, plain: "pane fette panini piadine pezzi ideale per morbido morbidi maxi", not: "olive azzimo tipi cereali multicereali segale semi soia latte brioche burro olio glutine proteico pinsa hot dog carasau guttiau grissini bruschette bruschelle friselle tostato pizza sfogliata tigelle focaccia curcuma avena farro kamut paprika", open: true, foods: BREAD, names: BREAD_NAMES },
  { is: /^crostini e taralli$/, foods: ["taralli", "friselle"], names: { taralli: ["taralli", "tarallini", "taralli classici", "taralli olio oliva", "taralli olio extravergine oliva", "tarallucci"], friselle: ["friselle", "friselle integrali", "frisella"] } },
  // Pulses and grains
  { is: /^legumi e verdure in scatola$|^cereali in scatola$/, plain: "lessati lessate lessato cotti vapore cotto dolce", not: "pronti zuppa insalata misti", open: true, foods: ["borlotti-cotti", "cannellini-cotti", "ceci-cotti", "lenticchie-cotte", "fagioli-rossi", "fagioli-neri", "mais", "piselli", "lupini"], names: PULSES_COOKED },
  { is: /^legumi e verdure secchi$|^cereali secchi$/, plain: "legumi cereali secchi secco semi precotto precotti", not: "mais pronti soffiato soffiati zuppa minuti salvaminuti minestrone rapida spices tricolore", open: true, foods: ["borlotti-secchi", "cannellini-secchi", "ceci-secchi", "lenticchie-secche", "lenticchie-rosse", ...GRAINS], names: DRY_NAMES },
  { is: /^cereali$/, within: /cereali e legumi/, not: "soffiato soffiati zuppa vapore", plain: "decorticato perlato", foods: [...GRAINS, "mais"], names: { ...DRY_NAMES, mais: ["mais dolce"] } },
  { is: /^cereali(?: prima colazione)?$/, within: /biscottate|colazione/, plain: "cereali", not: "cioccolato miele cacao soffiato integrali frutta zucchero glassati", open: true, foods: ["corn-flakes", "fiocchi-avena"], names: { "corn-flakes": ["corn flakes", "cornflakes", "fiocchi mais"], "fiocchi-avena": ["fiocchi avena"] } },
  // Tomato, sauces, stock
  { is: /^(?:passata|polpa)$|^polpa di pomodoro$|^conserve di pomodoro$/, not: "ketchup sugo", open: true, foods: TOMATO, names: TOMATO_NAMES },
  { is: /^altri sughi pronti$/, plain: "olio extravergine extra vergine oliva senza aglio dop basilico gran cremoso", not: "rosso pistacchio pistacchi tonno rucola ricotta zucchine siciliana calabrese", foods: ["pesto-genovese"], names: { "pesto-genovese": ["pesto genovese", "pesto basilico genovese", "pesto basilico"] } },
  { is: /^salse(?: e condimenti)?$/, plain: "squeeze tubo vaso vasetto uova", not: "piccante hot curry tartufo aglio cipolla light senza vegetale dolce", foods: ["ketchup", "maionese", "senape", "salsa-soia", "salsa-worcester", "salsa-piccante"], names: { ketchup: ["ketchup", "tomato ketchup"], maionese: ["maionese", "mayo", "mayonnaise", "maionese classica"], senape: ["senape", "senape digione", "senape delicata", "senape dolce", "senape forte"], "salsa-soia": ["salsa soia"], "salsa-worcester": ["worcester", "worcestershire sauce", "salsa worcester"], "salsa-piccante": ["tabasco", "salsa piccante"] } },
  { is: /^dad[oi](?: e brod[oi])?$|^brod[oi] e dad[oi]$/, plain: "sale glutammato", not: "gelatina insaporitore insaporire granulare risotto fungo funghi pesce cuore estratto senza", open: true, foods: ["dado", "brodo-vegetale", "brodo-pollo", "brodo-carne", "brodo-pesce"], names: { dado: ["dado", "dadi", "dado vegetale", "dado classico", "dado carne", "dado manzo", "dado pollo", "dado brodo", "dado brodo vegetale", "dado brodo carne", "dado brodo manzo", "dado brodo pollo", "dado brodo classico", "dadi vegetale", "dadi carne", "dadi classico"], "brodo-vegetale": ["brodo vegetale", "brodo verdure"], "brodo-pollo": ["brodo pollo"], "brodo-carne": ["brodo carne", "brodo manzo", "brodo carne manzo"] } },
  // Flour and baking
  { is: /^farina di grano|^altra farina$|^farine e altre miscele$/, plain: "farina pizzeria pasticceria", not: "lievita lievitante miscela mix preparato avena segale cereali macinata pietra taragna", open: true, foods: FLOUR, names: FLOUR_NAMES },
  { is: /^polenta$|^pure e polenta$|^pure, polenta/, plain: "farina polenta mais gialla", not: "taragna funghi formaggi fumetto legumi saraceno pure condita", open: true, foods: ["farina-mais-polenta", "polenta-istantanea"], names: { "farina-mais-polenta": ["farina mais polenta", "farina polenta", "farina mais", "farina bramata", "polenta bramata", "fioretto polenta", "farina gialla"], "polenta-istantanea": ["polenta istantanea", "farina mais polenta istantanea", "polenta lampo", "polenta valsugana", "polenta rapida"] } },
  { is: /^lieviti$|^basi, preparati e ingredienti$/, plain: "vaniglinato vanigliato", not: "istantaneo salate preparato", foods: BAKING, names: BAKING_NAMES },
  { is: /^bicarbonato/, foods: ["bicarbonato"] },
  { is: /^strutto e margarina$/, foods: ["strutto", "margarina"] },
  // Frozen vegetables, tins of fish
  { is: /^frutta surgelata$|^frutti di bosco surgelati$/, plain: "surgelato intero", not: "zucchero sciroppo smoothie frullato gelato yogurt cioccolato purea polpa rosso", foods: FROZEN_FRUIT, names: FROZEN_FRUIT_NAMES },
  { is: /^(?:vegetali|legumi) surgelati$|^spinaci ed erbette$|^piselli$/, within: /surgelat/, plain: "surgelato fini finissimi novelli foglia", not: "soffritto padella filanti", open: true, foods: [...FROZEN_VEGETABLES, "funghi-porcini"], names: FROZEN_NAMES },
  { is: /conserve? di pesce$|^conserve (?:alici|sgombro|tonno)/, plain: "olio filetti", not: "insalata insalatissime piccante piccanti pate capperi grigliato grigliata grigliate peperoncino pomodoro", open: true, foods: TINNED_FISH.filter((f) => f !== "sardine"), names: TINNED_FISH_NAMES },
  { is: /^funghi conservati$/, foods: ["funghi-olio"], names: PICKLE_NAMES },
  // Fruit and vegetables
  { is: /secca e disidratata|frutta secca|frutta disidratata|prugne, uvetta|^semi$/, not: "tostato tostate salato salate salati pralinate brasile brasiliane amazzonia aroma piccante pecan macadamia wasabi miele caramellate affumicate cocktail tavoletta yogurt barretta liquirizia", open: true, foods: DRIED, names: DRIED_NAMES },
  // «Aromi», «Erbe aromatiche», «Aromi freschi»: among fruit and vegetables they are fresh.
  { is: /^(?:aromi|erbe)(?: aromatiche)?(?: fresche| freschi)?$|^aromatiche$/, within: /verdur|ortofrutta/, foods: HERBS },
  { is: /surgelat|^verdure?$|^fagiolini$|^piselli$|^spinaci$|^minestroni/, within: /surgelat.*(?:verdur|minestron|funghi)|verdur\p{L}* surgelat/u, foods: FROZEN_VEGETABLES, names: FROZEN_NAMES },
  {
    is: /^(?:frutta|verdura|frutta e verdura(?: bio)?|ortofrutta|(?:frutta|verdura) fresca|agrumi|altra frutta|frutta esotica|frutti di bosco|mele e pere|aglio, cipolle.*|altre verdure|carote, .*|cavoli.*|insalate.*|melanzane, .*|pomodori e pomodorini|patate e funghi)$/,
    plain: "insalata", not: "semi cicorino sommita frullato frullata essiccato essiccata macedonia estratto purea spremuta vapore julienne grigliata mondate cotte zuppa minestrone dessert capricciosa confettura polpa tartufo antipasto", open: true, foods: PRODUCE,
    names: PRODUCE_NAMES,
  },
  // Pulses, grains, pasta, rice, flour
  { is: /legumi in scatola|mais e altre verdure|^legumi lessati/, not: "pronti zuppa insalata", open: true, foods: ["borlotti-cotti", "cannellini-cotti", "ceci-cotti", "lenticchie-cotte", "fagioli-rossi", "fagioli-neri", "mais", "piselli", "lupini"], names: PULSES_COOKED },
  { is: /legumi e cereali secchi|legumi secchi/, not: "mais pronti soffiato soffiati zuppa", open: true, foods: ["borlotti-secchi", "cannellini-secchi", "ceci-secchi", "lenticchie-secche", "lenticchie-rosse", ...GRAINS], names: DRY_NAMES },
  { is: /pasta integrale/, plain: "pasta semola", not: "saraceno farro kamut avena legumi proteine fibre soia barbabietola tricolore tricolori colorata tartufo cereali multicereali glutine khorasan canapa ceci lenticchie riso mais", open: true, foods: ["pasta-integrale"] },
  { is: /pasta all'?uovo/, plain: "pasta semola sfoglia", not: "farro kamut avena legumi proteine fibre soia barbabietola tricolore tricolori colorata tartufo cereali multicereali glutine khorasan canapa ceci lenticchie riso mais paglia fieno", open: true, foods: ["pasta-fresca-uovo", "sfoglia-lasagne"], names: FRESH_PASTA_NAMES },
  { is: /pasta di semola|pasta secca|^pastina|formati speciali/, plain: "pasta semola", not: "saraceno farro kamut avena legumi proteine fibre soia barbabietola tricolore tricolori colorata tartufo cereali multicereali glutine khorasan canapa ceci lenticchie riso mais integrale integrali uovo", open: true, foods: DRY_PASTA, names: PASTA_NAMES },
  { is: /pasta fresca|^gnocchi$|ravioli e tortellini|pasta ripiena|sfoglie e semilavorati|basi (?:fresche|pronte)/, plain: "pasta sfoglia patate rotonda rettangolare rotolo sfogliagrezza sfogliavelo", not: "romana riso saraceno saraceni ragu salsiccia tartufo farro gancetti panna tricolori natale", open: true, foods: FRESH_PASTA, names: FRESH_PASTA_NAMES },
  { is: /^riso(?: bianco| speciale| integrale)?$/, plain: "riso", not: "soffiato curry sushi integrale venere express vapore minuti nero rosso cereali insalate", open: true, foods: RICE, names: RICE_NAMES },
  { is: /^farin(?:a|e)(?: integrale.*| speciale)?$/, plain: "farina", not: "avena segale miscela fritture lievito lievitante lievita mix preparato cereali multicereali kamut taragna canapa soia piselli lenticchie orzo teff sorgo amaranto pane piadina 1 2 pastella", open: true, foods: FLOUR, names: FLOUR_NAMES },
  { is: /lievito|fecola e amidi|aromi e coloranti|farciture|zucchero a velo|preparati per dolci|latte condensato|^cacao/, foods: BAKING, names: BAKING_NAMES },
  { is: /^zucchero/, not: "stevia eritritolo fruttosio liquido caramellato uva aromatizzato cannella dolcificante limone sciroppo cocco barbabietola", open: true, foods: ["zucchero", "zucchero-canna", "zucchero-velo", "zucchero-muscovado"], names: { zucchero: ["zucchero", "zucchero bianco", "zucchero semolato", "zucchero bianco semolato", "zucchero classico", "zucchero extrafine"], "zucchero-canna": ["zucchero canna", "zucchero grezzo canna", "zucchero canna grezzo", "zucchero canna demerara"] } },
  { is: /^miele$/, not: "zenzero limone propoli pappa eucaliptolo caramelle nocciole noci pistacchio mandorle tartufo cannella curcuma ginseng polline peperoncino cacao melata bevanda", open: true, foods: ["miele"], names: { miele: ["miele", "miele millefiori", "miele acacia", "miele castagno", "miele arancio", "miele agrumi", "miele tiglio", "miele fiori", "miele sulla", "miele eucalipto", "miele bosco", "miele montagna"] } },
  // Oil, vinegar, spices, preserves
  // One shelf for both, in many discounts. Their names have no word in common but «olio», which goes without saying.
  { is: /^olio(?:,| e) aceto|^aceto e olio/, plain: "olio", not: "condimento condimenti composto sansa glassa alcool alcol spray staccante pulizia pulizie vinaigrette capsule compresse", open: true, foods: [...OIL, ...VINEGAR], names: { ...OIL_NAMES, ...VINEGAR_NAMES } },
  { is: /^olio/, plain: "olio", not: "condimento condimenti composto sansa", open: true, foods: OIL, names: OIL_NAMES },
  { is: /^aceto/, not: "condimento glassa alcool alcol spray pulizia pulizie vinaigrette capsule compresse", open: true, foods: VINEGAR, names: VINEGAR_NAMES },
  { is: /spezie|zafferano|^sale$|^sale e/, plain: "macinato macinata tritato tritata essiccato essiccata secco secca disidratato disidratata", not: "affumicato affumicata kit insaporitore misto sale barrette snack cracker wasabi", open: true, foods: SPICES, names: SPICE_NAMES },
  { is: /passate|pelati|polpe(?!tt)|concentrati|^pomodoro$/, not: "ketchup", open: true, foods: TOMATO, names: TOMATO_NAMES },
  { is: /tonno|acciughe|sgombri|pesce in scatola|altri ittici/, plain: "olio", not: "insalata pasta piccante piccanti patè pate capperi", open: true, foods: TINNED_FISH, names: TINNED_FISH_NAMES },
  { is: /sott'?oli|sott'?aceti|^olive|capperi|carciofini|cetriolini|melanzane e pomodori|peperoni e peperoncini|^funghi$/, plain: "olio", not: "ripiene farcite piccanti piccante condite insalata pate grigliate forno essiccate", open: true, foods: PICKLES, names: PICKLE_NAMES },
  { is: /^maionese/, foods: ["maionese"], names: { maionese: ["maionese", "maionese classica"] } },
  { is: /^ketchup/, foods: ["ketchup"], names: { ketchup: ["ketchup", "tomato ketchup", "ketchup classico"] } },
  { is: /^senape/, foods: ["senape"], names: { senape: ["senape", "senape digione", "senape dolce", "senape delicata", "senape classica", "senape antica", "senape forte"] } },
  { is: /^pest[oi]/, plain: "basilico dop gustato cremoso ricette casa gran fresco", foods: ["pesto-genovese"], names: { "pesto-genovese": ["pesto genovese", "pesto basilico genovese", "pesto basilico"] } },
  // Milk, eggs, cheese
  { is: /^latte(?: uht| fresco| microfiltrato| alta pastorizzazione)?$/, plain: "latte grassi fieno piu giorni", not: "capra asina pecora condensato kefir cappuccino barista cocco noce mandorla crescita cioccolato cacao frutta recappuccio polvere zuccherato soia caffe calcio omega vitamina", open: true, foods: MILK, names: MILK_NAMES },
  { is: /^panna|besciamella/, plain: "latte", not: "spray leggera soia montata zuccherata cocco avena riso funghi salmone", open: true, foods: CREAM, names: CREAM_NAMES },
  { is: /^burro$/, plain: "latte", not: "ridotto", open: true, foods: ["burro", "burro-salato", "burro-chiarificato"], names: { burro: ["burro", "burro panna fresca", "burro centrifuga", "burro tradizionale"], "burro-salato": ["burro salato"], "burro-chiarificato": ["burro chiarificato"] } },
  { is: /^uova$/, plain: "pasta pastagialla sfoglia gialla", anyCount: true, not: "sode sgusciate strapazzate", open: true, foods: ["uovo", "uova-quaglia", "albume"], names: { uovo: ["uova", "uova fresche"], "uova-quaglia": ["uova quaglia"], albume: ["albume", "albume uovo"] } },
  { is: /yogurt|greco bianco|intero bianco|magro bianco/, plain: "latte grassi fieno colato cremoso intero magro", not: "capra pecora dolce pesca", foods: YOGURT, names: YOGURT_NAMES },
  { is: /formagg|mozzarell|burrat|robiole|crescenze|gorgonzola|grattugiati|primosale|ricott|scamorze|stagionati/, plain: "latte", not: "erbe bufala capra capre caprino pecora ovina fuso fusa fusione formaggini cremosini sottilette snack stick sticks affumicato affumicata piccante tartufo ridotto", open: true, foods: CHEESE, names: CHEESE_NAMES },
  // Meat and fish
  { is: /pesce surgelato|^crostacei$|^molluschi|^filetti|pesci interi|filetti e tranci|^pesce(?: fresco| confezionato)?$/, not: "erbe aneto pepe cappasanta capesante affumicato affumicati salamoia insalata pasta bastoncini fiori burger hamburger carpaccio pastella salamoia bottarga cornflakes gratinati gratinato", open: true, foods: [...FISH, "bastoncini-pesce", "salmone-affumicato"], names: { ...FISH_NAMES, ...SMOKED_SALMON_NAMES } },
  { is: /salmone affumicato/, not: "pepe erbe aneto", open: true, foods: ["salmone-affumicato"], names: SMOKED_SALMON_NAMES },
  { is: /salumi|bologna|bresaola|speck|^cubetti|^pancetta|prosciutto|^salame|wurstel/, not: "fegato ridotto snack merenda pepe carpaccio burger spianata lenticchie polenta pure", open: true, foods: CURED, names: CURED_NAMES },
  { is: /pollo e tacchino/, plain: "lenta crescita famiglia risparmio separate singole meta busto coscia fuso sottilissime straccetti classe antibiotic free", not: "piccanti piccante durango salad spicy limone paprika curry rosmarino erbe parmigiana milanese ginepro filanti teriyaki buffalo tikka masala tandoori bbq barbecue tempura cereali corn flakes kentucky tenders", open: true, foods: POULTRY, names: MEAT_NAMES },
  { is: /^carne|carne suina|manzo e vitello|altra carne|altre carni|anatra|coniglio|ovino|bovino|suino|trita e macinata|hamburger e polpette|^hamburger(?! veg)/, plain: "lenta crescita famiglia risparmio separate singole meta straccetti puro nazionale bovina bovino suina", not: "affettato piccanti piccante durango salad limone paprika curry rosmarino erbe parmigiana milanese equino cavallo tacchino spagnola bellavista toscana impasto pesto scatola gelatina inglese tradizionale", open: true, foods: MEAT, names: MEAT_NAMES },
  // Bread, drinks
  { is: /pane grattugiato|^pangrattato/, foods: ["pangrattato"], names: { pangrattato: ["pangrattato", "pane grattugiato"] } },
  { is: /^grissini|^cracker/, not: "cereali integrale integrali olive sesamo mais riso segale semi farro avena soia rosmarino pomodoro crusca frutti gusto kamut parmigiana iposodico iposodici brezel grano triangolosi petali cipolla pizza formaggio cioccolato rubata", open: true, foods: ["grissini", "crackers"], names: { crackers: ["crackers", "cracker", "crackers salati", "crackers non salati", "crackers salati superficie"], grissini: ["grissini", "grissini torinesi", "grissini stirati"] } },
  { is: /^fette biscottate$/, not: "cereali integrale integrali malto farro riso segale semi avena kamut miele uvetta cacao cioccolato mais crusca zucchero", open: true, foods: ["fette-biscottate"], names: { "fette-biscottate": ["fette biscottate", "fette biscottate classiche", "fette biscottate dorate"] } },
  { is: /metodo charmat|^spumanti$/, not: "dolce moscato analcolico rose rosato champagne", open: true, foods: SPARKLING_WINE },
];

/** The words that make another product of any food of a shelf. «senza» stays: «senza nocciolo» is taken off before. */
const CHANGES_FOOD =
  "con senza gusto gusti aromatizzato aromatizzata ripieni ripiene ripieno ripiena farcito farcita impanato impanata panato panata marinato marinata condito condite veg vegan vegano vegana vegetale vegetariano light kit mix misto mista preparato salsa crema " +
  "sugo snack chips tortino polpette cordon spiedini arrosto arrostito grigliato grigliate cotto cotta cotti cotte precotto precotta fritto fritte dessert bevanda bar mousse budino tartare croccante proteico protein zero saltimbocca involtini rollè nuggets cotolette crocchette pronti sode ridotto salamoia lessato lessate forno gratinato gratinati trifolati mantecato tarantina zuppa fishburger fonduta ricettati carotine";

/** Words that say how, whence or how fine, never what. Read only on a known shelf: elsewhere they leave the product in doubt. */
const NEUTRAL = (
  "di d del dell della dei degli delle da dal dall dalla in a ad al all alla alle ai e ed il lo la l le i gli un per su nel " +
  "formaggio pesce carne spezie frutta linea selezione qualita scelta scelto scelti scelte prima primo sceltissimo sceltissima extra premium oro gold gran grande grandi medio medi medie piccolo piccoli mini maxi super fine fini " +
  "classico classica classici classiche tradizionale tradizionali originale originali autentico autentica antico antica nostrano rustico rustica artigianale artigianali speciale speciali naturale naturali puro pura vero vera buono buona ricetta gourmet delicato delicata " +
  "italia italiano italiana italiani italiane siciliano siciliana sicilia toscano toscana pugliese pugliesi puglia sardo sardegna ligure liguria campano campania calabrese calabria romano veneto veronese umbro umbria piemonte piemontese lombardia lombardo trentino garda valtellina gragnano modena parma europa spagna grecia francia norvegese scozzese atlantico pacifico mediterraneo argentino " +
  "fresco fresca freschi fresche surgelato surgelata surgelati surgelate congelato decongelato biologico biologica biologici biologiche bio dop igp stg docg doc igt certificato certificata sostenibile filiera controllata grani grano aureo duro semola trafilata trafilate trafilati bronzo lenta essiccazione edizione limitata " +
  "intero intera interi intere tagliato tagliata tagliati affettato affettata affettati fetta fette fettine fettina trancio tranci tranche pezzo pezzi pezzetti spicchi cubetti cubetto rondelle foglia foglie rosette cuori cuore cime filetto filetti denocciolate denocciolato denocciolati snocciolate polvere grattugiato grattugiata lavato lavata lavati lavate pulito pulita puliti pulite busta sfuso sfusa sfusi mazzo mazzetto grappolo rete vaschetta vassoio cestino confezione confezionato confezionata bottiglia vetro lattina barattolo brick tubetto vasetto dosatore spray squeeze pacco conf sacchetto sacco flowpack " +
  "giganti gigante grosso grossa grosse finissimi finissime finissimo novelli tenero tenera teneri primavera calibro categoria cat tipo circa peso variabile kg g litro litri lt pz pezzo ca varieta colore gialla giallo gialle gialli verde verdi rossa rosso rosse rossi bianco bianca bianche nero nera viola dorata dorate " +
  "terra allevamento allevate allevati allevato galline aperto antibiotici ogm uso medie razza padana " +
  "uht lunga conservazione conservare frigorifero pastorizzato pastorizzata microfiltrato microfiltrata omogeneizzato alta pastorizzazione digeribilita montagna alpi alto adige parzialmente grassi grasso percentuale panetto " +
  "stagionato stagionata stagionati mesi oltre riserva spicchio crosta stagionatura punta porzionato porzioni porzione monoporzione porzionata " +
  "pescato pescati canna pinne gialle banchi liberi mano lavorati lavorate acqua dolcificata mare msc asc eviscerato eviscerati eviscerata sgusciato sgusciate sgusciati squamato bovino adulto adulti suino suini cotenna osso disossato disossata " +
  "spremitura freddo estratto filtrato fruttato intenso leggero equilibrato monovarietale monocultivar blend superiore produzione raccolta prodotto prodotti"
).split(" ");

/** A word without accents and without its ending, so «fresche» meets «fresco» and «petti» «petto». */
export const wordStem = (word: string): string => {
  const plain = word.normalize("NFD").replace(/\p{M}/gu, "");
  return plain.length > 3 ? plain.replace(/[aeiou]+$/, "").replace(/(?<=[cg])h$/, "") : plain;
};
export const NEUTRAL_STEMS: ReadonlySet<string> = new Set(NEUTRAL.map(wordStem));
export const CHANGING_STEMS: ReadonlySet<string> = new Set(CHANGES_FOOD.split(" ").map(wordStem));

/** The small words between the others: never part of what a name must say. */
export const LINK_WORDS: ReadonlySet<string> = new Set("di d del dell della dei degli delle da dal in a al all alla alle ai e ed il lo la l le i gli per su".split(" "));

/** Brands whose whole range stands in for the food it is named after: vegan, or gluten-free. Desperados is beer with tequila flavour. */
export const STAND_IN_BRANDS = /^(?:desperados|valsoia|schar|schär|orasi|orasì|bjorg|provamel|alpro|nutrifree|violife|heura)(?!\p{L})/u;

/** Phrases with a word that would change the product and here does not. */
export const NEUTRAL_PHRASES =
  /(?<!\p{L})(?:senza (?:nocciolo|osso|pelle|testa|lische|spine|semi|buccia|gambo|torsolo|aglio|conservanti|coloranti|(?:uso (?:di )?)?antibiotici|sale(?: aggiunto)?|zuccheri(?: aggiunti)?|ogm|glutammato|additivi|(?:olio di )?palma)|con (?:pelle|osso|testa|picciolo|gambo|foglia|tappo|dosatore|nocciolo|macinino|grattugia)|in vaso|da (?:conservare|consumarsi) .*|(?:in|al) (?:salamoia|naturale)|non filtrato|a basso contenuto .*|ideale per .*|per (?:dolci|pizza|pane|tutti gli usi|insalate?|brodo|risotti?))(?!\p{L})/gu;

const steps = (category: string) =>
  category
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’`´]/g, "'")
    .split(/\s*[>/|]\s*/)
    .filter(Boolean);

/** The shelf of a shop's category, or null when we don't know it. */
export function shelfOf(category: string | null | undefined): Shelf | null {
  if (!category) return null;
  const path = steps(category);
  const whole = path.join(" > ");
  if (NO_FOOD_WITHIN.test(whole.replace(BOTH_COLD, "surgelati"))) return { is: NO_FOOD_WITHIN, foods: [] };
  for (const step of path.toReversed()) {
    const shelf = SHELVES.find((s) => s.is.test(step) && (!s.within || s.within.test(whole)));
    if (shelf) return shelf;
  }
  return null;
}
