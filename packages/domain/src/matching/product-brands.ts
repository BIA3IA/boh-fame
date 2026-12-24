/**
 * The brands a product may carry and still be linked by its name alone (docs/algoritmi/prodotti.md §2).
 *
 * An ALLOW list: «Mozzarella» of a brand of vegan cheese has the same name as mozzarella, «Limone»
 * of a tea brand the same as lemons, and listing the brands to refuse would never end. A brand that
 * is not here, or not here for that food, leaves the product in doubt: a person confirms it once.
 *
 * To add a brand: only if EVERYTHING it sells under the plain name of those foods is that food. Not
 * the brands of plant-based, «free from» or baby food, nor those with such a line under the same name.
 */

const RICE = ["riso", "riso-carnaroli", "riso-arborio", "riso-vialone-nano", "riso-originario", "riso-parboiled", "riso-basmati", "riso-integrale", "riso-venere"];
const CHEESE = [
  "mascarpone", "ricotta", "mozzarella", "parmigiano", "grana-padano", "pecorino-romano", "fontina", "gorgonzola", "formaggio-spalmabile", "robiola", "stracchino", "scamorza", "provola",
  "provolone", "asiago", "emmental", "groviera", "taleggio", "caciocavallo", "burrata", "mozzarella-bufala", "feta", "ricotta-salata", "caprino", "brie", "pecorino-sardo", "pecorino-toscano", "edamer", "comte",
  "cheddar", "gouda", "camembert", "maasdam", "fontal", "halloumi", "manchego", "roquefort", "raclette", "montasio", "quartirolo", "primo-sale", "fiocchi-latte",
];
const SPICES = [
  "pepe-nero", "pepe-bianco", "pepe-rosa", "peperoncino-secco", "noce-moscata", "zafferano", "zafferano-pistilli", "paprika-dolce", "paprika-affumicata", "cannella", "cannella-stecca", "cumino", "curry",
  "chiodi-garofano", "anice-stellato", "semi-finocchio", "cardamomo", "curcuma", "zenzero-polvere", "ginepro", "semi-senape", "erbe-provenza", "origano",
  "garam-masala", "paprika-piccante", "pepe-caienna", "semi-coriandolo", "aglio-polvere", "cipolla-polvere",
  // Their herbs are dried; bay leaf is one food for both forms.
  "alloro", "rosmarino-secco", "salvia-secca", "timo-secco", "basilico-secco", "prezzemolo-secco", "menta-secca", "maggiorana-secca",
];

/** Foods by the kind of producer that makes them. */
export const BRAND_KINDS = {
  pasta: ["pasta", "pasta-corta", "pasta-lunga", "spaghetti", "pastina", "pasta-integrale", "sfoglia-lasagne"],
  freshPasta: ["pasta-fresca-uovo", "tortellini", "ravioli", "gnocchi", "sfoglia-lasagne"],
  dough: ["pasta-sfoglia", "pasta-brisee", "pasta-frolla", "pasta-pizza"],
  rice: RICE,
  flour: ["farina", "farina-00", "farina-0", "farina-manitoba", "farina-integrale", "farina-farro", "farina-grano-saraceno", "farina-ceci", "farina-castagne", "semola", "semolino"],
  coconutFlour: ["farina-cocco"],
  chickpeaFlour: ["farina-ceci"],
  polenta: ["farina-mais-polenta", "polenta-istantanea"],
  grains: ["farro", "orzo", "quinoa", "bulgur", "miglio", "grano-saraceno", "ceci-secchi", "borlotti-secchi", "cannellini-secchi", "lenticchie-secche", "lenticchie-rosse"],
  couscous: ["cous-cous"],
  sugar: ["zucchero", "zucchero-velo", "zucchero-canna"],
  baking: ["lievito-dolci", "lievito-birra-secco", "vanillina", "fecola", "amido-mais", "zucchero-velo", "zucchero-vanigliato", "gelatina-fogli", "gocce-cioccolato", "bicarbonato"],
  dryYeast: ["lievito-birra-secco"],
  cornStarch: ["amido-mais"],
  bicarbonate: ["bicarbonato"],
  milk: ["latte", "latte-intero", "latte-parzialmente-scremato", "latte-scremato", "latte-senza-lattosio", "panna-fresca", "panna-cucina", "burro", "yogurt-bianco"],
  lactoseFreeMilk: ["latte-senza-lattosio"],
  cream: ["panna-cucina", "besciamella"],
  yogurt: ["yogurt-bianco"],
  butter: ["burro", "burro-salato"],
  cheese: CHEESE,
  creamCheese: ["formaggio-spalmabile"],
  slices: ["formaggio-fette"],
  eggs: ["uovo", "tuorlo", "albume"],
  poultry: ["petto-pollo", "cosce-pollo", "ali-pollo", "pollo-intero", "pollo-pezzi", "macinato-pollo", "petto-tacchino"],
  curedMeat: ["prosciutto-cotto", "prosciutto-crudo", "pancetta", "guanciale", "speck", "mortadella", "salame", "salame-piccante", "bresaola", "lardo", "strutto", "nduja", "wurstel", "cotechino"],
  smokedSalmon: ["salmone-affumicato"],
  tomato: ["passata-pomodoro", "pomodori-pelati", "polpa-pomodoro", "concentrato-pomodoro"],
  tinnedPulses: ["ceci-cotti", "borlotti-cotti", "cannellini-cotti", "lenticchie-cotte", "fagioli-rossi", "fagioli-neri", "mais"],
  tinnedFish: ["tonno-olio", "tonno-naturale", "sgombro-olio", "acciughe"],
  anchovies: ["acciughe", "sgombro-olio", "pasta-acciughe"],
  pickles: ["olive-nere", "olive-verdi", "capperi", "cetriolini", "carciofini", "giardiniera", "pomodori-secchi", "funghi-olio", "peperoni-olio"],
  pesto: ["pesto-genovese"],
  oliveOil: ["olio-evo", "olio-oliva"],
  seedOil: ["olio-semi", "olio-mais", "olio-arachidi"],
  vinegar: ["aceto-vino", "aceto-balsamico", "aceto-mele", "glassa-balsamico"],
  sauces: ["ketchup", "maionese", "senape"],
  mustard: ["senape"],
  soySauce: ["salsa-soia"],
  worcester: ["salsa-worcester"],
  hotSauce: ["salsa-piccante"],
  salt: ["sale-fino", "sale-grosso"],
  spices: SPICES,
  stock: ["brodo-vegetale", "brodo-carne", "brodo-pollo", "brodo-pesce", "dado"],
  frozen: [
    "bastoncini-pesce", "minestrone-surgelato", "piselli", "spinaci", "fagiolini", "broccolo", "cavolfiore", "cavolini-bruxelles", "asparagi", "carciofo", "cime-rapa", "edamame", "fave", "funghi-misti", "zucca",
    "basilico", "prezzemolo", "merluzzo", "platessa", "nasello", "gamberi",
  ],
  salad: ["insalata-lattuga", "rucola", "misticanza", "valeriana"],
  apples: ["mela"],
  potatoes: ["patata"],
  onions: ["cipolla", "cipolla-rossa"],
  freshVegetables: ["fagiolini", "spinaci"],
  bananas: ["banana", "ananas"],
  kiwis: ["kiwi"],
  honey: ["miele"],
  jam: ["marmellata"],
  chocolate: ["cioccolato-fondente", "cioccolato-latte", "cioccolato-bianco", "gocce-cioccolato", "cacao-amaro"],
  hazelnutCream: ["crema-nocciole"],
  groundCoffee: ["caffe-macinato"],
  instantCoffee: ["caffe-solubile"],
  tea: ["te"],
  crispbread: ["fette-biscottate", "pangrattato", "crackers", "grissini"],
  crackers: ["crackers"],
  biscuits: ["savoiardi", "amaretti"],
  digestive: ["biscotti-digestive"],
  gelatin: ["gelatina-fogli"],
  bread: ["pane-carre", "pane-hamburger", "pangrattato"],
  flatbread: ["piadina"],
  oats: ["fiocchi-avena"],
  cornFlakes: ["corn-flakes"],
  driedFruit: [
    "noci", "nocciole", "mandorle", "pistacchi", "anacardi", "arachidi", "pinoli", "noci-pecan", "noci-macadamia", "uvetta", "datteri", "prugne-secche", "albicocche-secche", "fichi-secchi",
    "semi-sesamo", "semi-papavero", "semi-girasole", "semi-zucca", "semi-lino",
  ],
  /** Their tofu is tofu, their oat drink an oat drink. Never their «burro». */
  plantDrinks: ["bevanda-soia", "bevanda-riso", "bevanda-avena", "bevanda-mandorla"],
  oatDrink: ["bevanda-avena"],
  tofu: ["tofu"],
  iceCream: ["gelato"],
  beer: ["birra"],
  wine: ["vino-bianco", "vino-rosso", "vino-rosato"],
  marsala: ["marsala"],
} as const satisfies Record<string, readonly string[]>;
type Kind = keyof typeof BRAND_KINDS;

/** Ordinary labels of the shops, good for any food. Their plant-based, «free from» and baby lines have other names and are not here. */
export const SHOP_LABELS: readonly string[] = [
  "Esselunga", "Esselunga Bio", "Esselunga Top", "Esselunga Smart", "Coop", "Fior Fiore", "Fior Fiore Coop", "Coop Fior Fiore", "Vivi Verde", "Vivi Verde Coop", "Coop Vivi Verde", "Conad", "Conad Bio",
  "Conad Percorso Qualità", "Sapori & Dintorni", "Sapori & Dintorni Conad", "Conad Sapori & Dintorni", "Carrefour", "Carrefour Bio", "Carrefour Classic", "Carrefour Extra", "Terre d'Italia", "Pam", "Pam Panorama", "Despar", "Crai", "Selex",
  "Sigma", "Bennet", "Iper", "Il Gigante", "Tigros", "Lidl", "Eurospin", "Aldi", "Penny", "Penny Market", "MD",
];

/**
 * Producers, each for the foods it is known for. The house brands of Lidl and Eurospin too (Milbona, Tre Mulini,
 * Delizie dal Sole…): unlike a shop's own name, each covers only some foods. Not «Amo Essere Veg», «Senza Lattosio»
 * and «Senza Glutine».
 */
const PRODUCERS: Partial<Record<Kind, readonly string[]>> = {
  pasta: ["Barilla", "De Cecco", "Voiello", "Rummo", "La Molisana", "Garofalo", "Divella", "Granoro", "Agnesi", "Libera Terra", "Combino", "Tre Mulini", "Amo Essere Bio", "Italiamo"],
  freshPasta: ["Rana", "Giovanni Rana", "Fini", "Buitoni", "Tre Mulini", "Italiamo"],
  dough: ["Buitoni", "Stuffer", "Tre Mulini"],
  rice: ["Scotti", "Riso Scotti", "Riso Gallo", "Gallo", "Curtiriso", "Riso Flora", "Delizie dal Sole", "Amo Essere Bio", "Carosio"],
  flour: ["Barilla", "Molino Spadoni", "Caputo", "Mulino Caputo", "Molino Chiavazza", "Molino Rossetto", "Casillo", "Selezione Casillo", "Divella", "De Cecco", "Tre Mulini", "Amo Essere Bio"],
  coconutFlour: ["Mister Sibamba"],
  chickpeaFlour: ["Mister Sibamba"],
  polenta: ["Valsugana", "Polenta Valsugana", "Molino Spadoni", "Tre Mulini"],
  grains: ["Pedon", "Colfiorito", "Molino Spadoni", "Delizie dal Sole", "Campo Largo"],
  couscous: ["Bia", "Martino", "Tipiak"],
  sugar: ["Eridania", "Italia Zuccheri", "Dolciando"],
  baking: ["Paneangeli", "Bertolini", "Cameo", "Tre Mulini"],
  dryYeast: ["Mastro Fornaio"],
  cornStarch: ["Maizena"],
  bicarbonate: ["Solvay"],
  milk: [
    "Granarolo", "Parmalat", "Centrale del Latte", "Centrale del Latte di Roma", "Centrale del Latte di Milano", "Centrale del Latte di Torino", "Centrale del Latte di Brescia", "Mukki", "Sterilgarda", "Arborea",
    "Latteria Soresina", "Soresina", "Latteria Vipiteno", "Mila", "Milbona", "Pascoli Italiani", "Land", "Amo Essere Bio", "Latteria",
  ],
  lactoseFreeMilk: ["Zymil", "Accadì"],
  cream: ["Chef", "Parmalat Chef"],
  yogurt: ["Yomo", "Vipiteno", "Merano", "Latteria Merano"],
  butter: ["Lurpak", "Président", "Prealpi", "Beppino Occelli", "Burro Occelli", "Inalpi", "Polenghi", "Parmareggio"],
  cheese: [
    "Galbani", "Santa Lucia", "Galbani Santa Lucia", "Vallelata", "Nonno Nanni", "Igor", "Auricchio", "Parmareggio", "Zanetti", "Biraghi", "Ambrosi", "Invernizzi", "Locatelli", "Osella", "Président", "Fattorie Garofalo",
    "Sabelli", "Mandara", "Latteria Soresina", "Soresina", "Granarolo", "Milbona", "Pascoli Italiani", "Land", "Latteria", "Italiamo",
  ],
  creamCheese: ["Philadelphia", "Exquisa"],
  slices: ["Sottilette", "Inalpi"],
  eggs: ["Aia", "Le Naturelle", "Fantolino", "Cascina Italia", "Eurovo", "Ovito", "Amo Essere Bio"],
  poultry: ["Aia", "Amadori", "Fileni"],
  curedMeat: [
    "Rovagnati", "Citterio", "Beretta", "Fratelli Beretta", "Parmacotto", "Negroni", "Levoni", "Fiorucci", "Casa Modena", "Vismara", "Ferrarini", "Principe", "Senfter", "Recla", "Veroni", "Rigamonti", "Villani", "Dulano", "Amo Essere Eccellente", "La Bottega del Gusto", "Fresche Fette", "Dal Salumiere", "Italiamo",
  ],
  smokedSalmon: ["Labeyrie", "Fjord", "Kv Nordic", "Nautica"],
  tomato: ["Mutti", "Cirio", "Valfrutta", "De Rica", "Pomì", "Petti", "Santa Rosa", "La Fiammante", "Pummarò", "Longobardi", "Annalisa", "Divella", "Delizie dal Sole", "Amo Essere Bio"],
  tinnedPulses: ["Valfrutta", "Cirio", "Bonduelle", "De Rica", "Annalisa", "La Fiammante", "Del Monte", "Delizie dal Sole", "Amo Essere Bio", "Campo Largo"],
  tinnedFish: ["Rio Mare", "Nostromo", "Mareblu", "Consorcio", "As do Mar", "Asdomar", "Callipo", "Palmera", "Maruzzella", "Angelo Parodi", "Ondina", "Athena"],
  anchovies: ["Rizzoli", "Delicius"],
  pickles: ["Saclà", "Ponti", "Berni", "Polli", "Delizie dal Sole", "Baresa"],
  pesto: ["Barilla", "Saclà", "Tigullio", "Rana", "Giovanni Rana", "Buitoni", "Delizie dal Sole"],
  oliveOil: ["Monini", "Carapelli", "Bertolli", "De Cecco", "Farchioni", "Sagra", "Olio Dante", "Dante", "Costa d'Oro", "Filippo Berio", "Zucchi", "Desantis", "Pietro Coricelli", "Coricelli", "Amo Essere Bio", "Podere del Conte", "Antica Badia", "Italiamo"],
  seedOil: ["Topazio", "Zucchi", "Sagra", "Olita"],
  vinegar: ["Ponti", "Varvello", "Monari Federzoni", "Mengazzoli", "De Nigris", "Antica Acetaia", "Amo Essere Bio", "Italiamo"],
  sauces: ["Heinz", "Calvé", "Kraft", "Develey", "Kania"],
  mustard: ["Maille"],
  soySauce: ["Kikkoman"],
  worcester: ["Lea & Perrins"],
  hotSauce: ["Tabasco"],
  salt: ["Italkali", "Gemma di Mare", "Sale di Cervia", "Don Jerez"],
  spices: ["Cannamela", "Drogheria & Alimentari", "Kotányi", "Montosco", "Don Jerez", "Amo Essere Eccellente"],
  stock: ["Star", "Knorr", "Bauer", "Maggi"],
  frozen: ["Findus", "Orogel", "Delizie dal Sole", "Ocean Sea"],
  salad: ["Bonduelle", "DimmidiSì", "Ortoromi", "Foglia Verde", "Amo Essere Bio", "Vallericca"],
  apples: ["Melinda", "Marlene", "Val Venosta", "Pink Lady"],
  potatoes: ["Selenella", "Foglia Verde"],
  onions: ["Foglia Verde"],
  freshVegetables: ["Foglia Verde"],
  bananas: ["Chiquita", "Dole"],
  kiwis: ["Zespri"],
  honey: ["Ambrosoli", "Mielizia", "Rigoni di Asiago", "Dolciando"],
  jam: ["Zuegg", "Santa Rosa", "Hero", "Menz & Gasser"],
  chocolate: ["Novi", "Lindt", "Perugina", "Venchi", "Caffarel", "Zaini", "Dolciando", "Amo Essere Eccellente", "Amo Essere Bio"],
  hazelnutCream: ["Novi", "Pan di Stelle"],
  groundCoffee: ["Lavazza", "Illy", "Kimbo", "Segafredo", "Vergnano", "Caffè Vergnano", "Caffè Borbone", "Splendid", "Pellini"],
  instantCoffee: ["Nescafé"],
  tea: ["Twinings", "Lipton"],
  crispbread: ["Mulino Bianco", "Buitoni", "Grissin Bon"],
  crackers: ["Gran Pavesi", "Pavesi", "Doria"],
  digestive: ["McVitie's"],
  gelatin: ["Giacomini", "Aquilotto"],
  biscuits: ["Vicenzovo", "Vicenzi", "Matilde Vicenzi", "Balocco", "Forno Bonomi", "Bonomi", "Lazzaroni"],
  bread: ["Mulino Bianco", "Morato", "Roberto"],
  flatbread: ["Loriana"],
  oats: ["Quaker", "Crownfield"],
  cornFlakes: ["Kellogg's"],
  driedFruit: ["Noberasco", "Ventura", "Mister Sibamba", "Amo Essere Eccellente", "Amo Essere Bio", "Alesto"],
  plantDrinks: ["Valsoia", "Alpro", "Provamel", "Isola Bio", "Amo Essere Bio"],
  oatDrink: ["Oatly"],
  tofu: ["Valsoia"],
  iceCream: ["Sammontana", "Algida", "Grom", "Antica Gelateria del Corso", "Carte d'Or"],
  beer: ["Moretti", "Birra Moretti", "Peroni", "Nastro Azzurro", "Ichnusa", "Menabrea", "Heineken", "Beck's", "Forst", "Poretti", "Angelo Poretti", "Dreher"],
  wine: ["Tavernello", "San Crispino"],
  marsala: ["Florio", "Pellegrino"],
};

/** Brand → foods, with the names as `key` writes them. `"any"` is a shop's own label. */
export function brandFoods(key: (name: string) => string): ReadonlyMap<string, ReadonlySet<string> | "any"> {
  const out = new Map<string, Set<string> | "any">();
  for (const [kind, brands] of Object.entries(PRODUCERS) as [Kind, readonly string[]][]) {
    for (const brand of brands) {
      const foods = out.get(key(brand));
      if (foods instanceof Set) for (const f of BRAND_KINDS[kind]) foods.add(f);
      else out.set(key(brand), new Set(BRAND_KINDS[kind]));
    }
  }
  for (const label of SHOP_LABELS) out.set(key(label), "any");
  return out;
}
