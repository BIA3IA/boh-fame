import type { Department } from "@boh/contracts";

/**
 * Indicative department of each canonical ingredient (spec §15.2). Editorial
 * and editable per row: it is not a map of any real store.
 */
const GROUPS: Record<Exclude<Department, "altro">, readonly string[]> = {
  ortofrutta: [
    "pomodoro", "pomodorino", "cipolla", "cipolla-rossa", "scalogno", "aglio", "carota", "sedano", "patata", "zucchina",
    "melanzana", "peperone", "zucca", "fagiolini", "spinaci", "funghi-champignon", "porro", "insalata-lattuga", "rucola",
    "limone", "arancia", "mela", "pera", "banana", "basilico", "prezzemolo", "rosmarino", "salvia", "alloro", "timo",
    "peperoncino-fresco", "zenzero-fresco", "coriandolo", "cetriolo", "funghi-porcini",
  ],
  carne_pesce: [
    "petto-pollo", "cosce-pollo", "macinato-manzo", "macinato-maiale", "salsiccia", "guanciale", "pancetta",
    "prosciutto-cotto", "prosciutto-crudo", "salmone", "gamberi", "cozze", "vongole", "calamari", "merluzzo",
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

export function departmentOf(ingredientKey: string | null | undefined): Department {
  return (ingredientKey && BY_KEY.get(ingredientKey)) || "altro";
}
