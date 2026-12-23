import type { Department } from "@boh/contracts";

/**
 * The department map as it was in the code before the seed wrote one on every ingredient
 * (docs/algoritmi/alimenti.md §10 step 3). Departments now change in
 * `packages/db/seed-data/ingredients.json`, never here: for the shopping list this map is only
 * the fallback for an ingredient whose column is still empty, for one release.
 *
 * The diet check of the rooms reads it too (`violatesDiet`), and meat has no allergen to catch it
 * otherwise: until the reviewed vegetarian and vegan fields replace it (§7.6), a new meat or fish
 * ingredient of the seed must also be added to `carne_pesce` here, or a vegetarian room lets it
 * through. The map goes only after that (docs/decisions.md, «Catalogo, passo 3»).
 */
const GROUPS: Record<"ortofrutta" | "carne_pesce" | "latticini_uova" | "surgelati" | "dispensa", readonly string[]> = {
  ortofrutta: [
    "pomodoro", "pomodorino", "cipolla", "cipolla-rossa", "scalogno", "aglio", "carota", "sedano", "patata", "zucchina",
    "melanzana", "peperone", "zucca", "fagiolini", "spinaci", "funghi-champignon", "porro", "insalata-lattuga", "rucola",
    "limone", "arancia", "mela", "pera", "banana", "basilico", "prezzemolo", "rosmarino", "salvia", "alloro", "timo",
    "peperoncino-fresco", "zenzero-fresco", "coriandolo", "cetriolo", "funghi-porcini",
  ],
  carne_pesce: [
    "petto-pollo", "cosce-pollo", "macinato-manzo", "macinato-maiale", "salsiccia", "guanciale", "pancetta",
    "prosciutto-cotto", "prosciutto-crudo", "salmone", "gamberi", "cozze", "vongole", "calamari", "merluzzo",
    // Step 7 (docs/decisions.md, «Catalogo, passo 7»): only for the diet of the rooms, see above.
    "pollo-intero", "ali-pollo", "pollo-pezzi", "macinato-pollo", "petto-tacchino", "macinato-misto", "macinato-vitello",
    "fettine-manzo", "spezzatino-manzo", "manzo-brasato", "bistecca-manzo", "filetto-manzo", "roastbeef",
    "carpaccio-manzo", "hamburger", "fettine-vitello", "ossobuco", "lonza-maiale", "filetto-maiale", "costine-maiale",
    "braciole-maiale", "spezzatino-maiale", "cotechino", "agnello", "costolette-agnello", "coniglio", "anatra", "fegato",
    "fegatini", "trippa", "speck", "mortadella", "salame", "salame-piccante", "bresaola", "coppa", "lardo", "strutto",
    "wurstel", "nduja", "salsiccia-pollo", "tonno-fresco", "salmone-affumicato", "pesce-spada", "orata", "branzino",
    "sogliola", "platessa", "nasello", "sgombro", "sardine", "alici-fresche", "trota", "rana-pescatrice",
    "baccala-dissalato", "stoccafisso", "bottarga", "polpo", "seppia", "totani", "capesante", "scampi", "frutti-mare",
    "faraona", "stinco-maiale", "midollo",
  ],
  latticini_uova: [
    "burro", "uovo", "tuorlo", "albume", "latte-intero", "latte-parzialmente-scremato", "panna-fresca", "panna-cucina",
    "mascarpone", "ricotta", "mozzarella", "parmigiano", "crosta-parmigiano", "grana-padano", "pecorino-romano", "fontina",
    "gorgonzola", "yogurt-bianco", "lievito-birra-fresco",
  ],
  surgelati: ["piselli"],
  dispensa: [
    "sale-fino", "sale-grosso", "pepe-nero", "olio-evo", "olio-semi", "aceto-vino", "aceto-balsamico", "bevanda-soia",
    "farina-00", "farina-0", "farina-mais-polenta", "semola", "fecola", "amido-mais", "zucchero", "zucchero-velo",
    "zucchero-canna", "miele", "lievito-birra-secco", "lievito-dolci", "bicarbonato", "cacao-amaro", "cioccolato-fondente",
    "vaniglia", "savoiardi", "caffe", "spaghetti", "pasta-corta", "pasta-lunga", "sfoglia-lasagne", "riso-carnaroli",
    "riso-arborio", "pane-casereccio", "pangrattato", "passata-pomodoro", "pomodori-pelati", "concentrato-pomodoro",
    "ceci-cotti", "ceci-secchi", "borlotti-cotti", "cannellini-cotti", "lenticchie-secche", "tahina", "origano",
    "peperoncino-secco", "noce-moscata", "zafferano", "paprika-dolce", "cannella", "brodo-vegetale", "brodo-carne",
    "brodo-pollo", "dado", "vino-bianco", "vino-rosso", "tonno-olio", "acciughe", "capperi", "olive-nere", "olive-verdi",
    "pinoli", "noci", "mandorle", "cumino", "curry", "arachidi", "burro-arachidi", "nocciole", "pistacchi", "anacardi",
    "semi-sesamo", "senape", "salsa-soia",
  ],
};

const BY_KEY = new Map<string, Department>();
for (const [dep, keys] of Object.entries(GROUPS) as Array<[Department, readonly string[]]>) for (const k of keys) BY_KEY.set(k, dep);

/** Department of an ingredient key in the frozen map above; «altro» when it is not there. */
export function mapDepartmentOf(ingredientKey: string | null | undefined): Department {
  return (ingredientKey && BY_KEY.get(ingredientKey)) || "altro";
}

/** What `departmentOf` needs of a catalogue ingredient: its key and its `department` column. */
export interface DepartmentSource {
  key: string;
  /** null = the seed has not written one yet. */
  department: Department | null;
}

/**
 * Where a shopping row is grouped (spec §15.2, alimenti.md §7.3): the ingredient's department
 * from the database; without one, the frozen map; without an ingredient, «altro».
 */
export function departmentOf(ingredient: DepartmentSource | null | undefined): Department {
  if (!ingredient) return "altro";
  return ingredient.department ?? mapDepartmentOf(ingredient.key);
}
