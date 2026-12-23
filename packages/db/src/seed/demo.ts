/**
 * Synthetic demo fixtures (spec §25.7). Fixed UUIDs keep the seed idempotent.
 * Names are obviously fictional so they cannot be mistaken for real shops.
 */
export const DEMO_IDS = {
  retailer: "00000000-0000-4000-8000-0000000000a1",
  storeAlfa: "00000000-0000-4000-8000-0000000000b1",
  storeBeta: "00000000-0000-4000-8000-0000000000b2",
  contextAlfa: "00000000-0000-4000-8000-0000000000c1",
  contextBeta: "00000000-0000-4000-8000-0000000000c2",
  principalA: "00000000-0000-4000-8000-0000000000d1",
  principalB: "00000000-0000-4000-8000-0000000000d2",
  pantryA: "00000000-0000-4000-8000-0000000000e1",
  pantryB: "00000000-0000-4000-8000-0000000000e2",
} as const;

/** Invented places, 600 m apart. */
export const DEMO_STORES = [
  { id: DEMO_IDS.storeAlfa, name: "Bottega Demo Alfa", city: "Borgo Demo", postalCode: "00000", address: "Via dei Dati Finti 1", latitude: 45, longitude: 9 },
  { id: DEMO_IDS.storeBeta, name: "Mercato Demo Beta", city: "Borgo Demo", postalCode: "00000", address: "Piazza Sintetica 2", latitude: 45.0054, longitude: 9 },
];

type U = "g" | "ml" | "piece";

export interface DemoProduct {
  key: string;
  name: string;
  brand: string;
  label: string;
  /** Canonical ingredients this product satisfies (reviewed mapping). */
  ingredients: string[];
  usable: { value: string; unit: U };
  net?: { value: string; unit: U };
  drained?: { value: string; unit: U };
  variableWeight?: boolean;
  /** Price in cents in Alfa and Beta. null = no price there; undefined = not sold there. */
  alfa?: number | null;
  beta?: number | null;
  betaUnavailable?: boolean;
  alfaPromo?: "expired";
  betaPromo?: "loyalty";
}

/**
 * Synthetic products and prices for the two demo stores (spec §25.7): different
 * formats, a sold-out product, a missing price, an expired offer and a
 * loyalty-card offer. Invented numbers, brand "Marca Demo": not real offers.
 */
export const DEMO_PRODUCTS: DemoProduct[] = [
  { key: "spaghetti-500", name: "Spaghetti n. 5", brand: "Marca Demo", label: "500 g", ingredients: ["spaghetti", "pasta-lunga"], usable: { value: "500", unit: "g" }, alfa: 119, beta: 109, betaPromo: "loyalty" },
  { key: "spaghetti-1000", name: "Spaghetti n. 5 formato famiglia", brand: "Marca Demo", label: "1 kg", ingredients: ["spaghetti", "pasta-lunga"], usable: { value: "1000", unit: "g" }, alfa: 205, beta: 199 },
  { key: "penne-500", name: "Penne rigate", brand: "Marca Demo", label: "500 g", ingredients: ["pasta-corta"], usable: { value: "500", unit: "g" }, alfa: 99, beta: 105 },
  { key: "guanciale-150", name: "Guanciale a cubetti", brand: "Marca Demo", label: "150 g", ingredients: ["guanciale"], usable: { value: "150", unit: "g" }, alfa: 329, beta: 349 },
  { key: "guanciale-300", name: "Guanciale stagionato, trancio", brand: "Marca Demo", label: "300 g", ingredients: ["guanciale"], usable: { value: "300", unit: "g" }, alfa: 590, beta: 499, betaUnavailable: true },
  { key: "uova-6", name: "Uova fresche medie", brand: "Marca Demo", label: "6 uova", ingredients: ["uovo", "tuorlo", "albume"], usable: { value: "6", unit: "piece" }, alfa: 259, beta: 245 },
  { key: "uova-10", name: "Uova fresche medie", brand: "Marca Demo", label: "10 uova", ingredients: ["uovo", "tuorlo", "albume"], usable: { value: "10", unit: "piece" }, alfa: 389, beta: 399 },
  { key: "pecorino-200", name: "Pecorino romano grattugiato", brand: "Marca Demo", label: "200 g", ingredients: ["pecorino-romano"], usable: { value: "200", unit: "g" }, alfa: 399, beta: 379 },
  { key: "parmigiano-100", name: "Parmigiano reggiano grattugiato", brand: "Marca Demo", label: "100 g", ingredients: ["parmigiano"], usable: { value: "100", unit: "g" }, alfa: 279, beta: 289 },
  { key: "parmigiano-trancio", name: "Parmigiano reggiano, trancio", brand: "Marca Demo", label: "circa 300 g", ingredients: ["parmigiano"], usable: { value: "300", unit: "g" }, variableWeight: true, alfa: 690 },
  { key: "olio-750", name: "Olio extravergine d'oliva", brand: "Marca Demo", label: "750 ml", ingredients: ["olio-evo"], usable: { value: "750", unit: "ml" }, alfa: 749, beta: 729 },
  { key: "olio-1000", name: "Olio extravergine d'oliva", brand: "Marca Demo", label: "1 l", ingredients: ["olio-evo"], usable: { value: "1000", unit: "ml" }, alfa: 949, beta: 969 },
  { key: "aglio-3", name: "Aglio bianco, retina", brand: "Marca Demo", label: "3 teste", ingredients: ["aglio"], usable: { value: "3", unit: "piece" }, alfa: 149, beta: 139 },
  { key: "passata-700", name: "Passata di pomodoro", brand: "Marca Demo", label: "700 g", ingredients: ["passata-pomodoro"], usable: { value: "700", unit: "g" }, alfa: 129, beta: 119, alfaPromo: "expired" },
  { key: "cipolle-1000", name: "Cipolle dorate, rete", brand: "Marca Demo", label: "1 kg", ingredients: ["cipolla"], usable: { value: "1000", unit: "g" }, alfa: 189, beta: 179 },
  { key: "basilico-20", name: "Basilico fresco", brand: "Marca Demo", label: "vaschetta 20 g", ingredients: ["basilico"], usable: { value: "20", unit: "g" }, alfa: 129, beta: 139 },
  { key: "sale-1000", name: "Sale fino marino", brand: "Marca Demo", label: "1 kg", ingredients: ["sale-fino"], usable: { value: "1000", unit: "g" }, alfa: 49, beta: 45 },
  { key: "pepe-50", name: "Pepe nero macinato", brand: "Marca Demo", label: "50 g", ingredients: ["pepe-nero"], usable: { value: "50", unit: "g" }, alfa: 189, beta: 199 },
  { key: "peperoncino-5", name: "Peperoncini piccanti freschi", brand: "Marca Demo", label: "5 pezzi", ingredients: ["peperoncino-fresco"], usable: { value: "5", unit: "piece" }, alfa: 119 },
  { key: "zucchine-600", name: "Zucchine", brand: "Marca Demo", label: "vaschetta circa 600 g", ingredients: ["zucchina"], usable: { value: "600", unit: "g" }, variableWeight: true, alfa: 239, beta: 219 },
  { key: "patate-1500", name: "Patate gialle, rete", brand: "Marca Demo", label: "1,5 kg", ingredients: ["patata"], usable: { value: "1500", unit: "g" }, alfa: 249, beta: 229 },
  { key: "rosmarino-20", name: "Rosmarino fresco", brand: "Marca Demo", label: "mazzetto 20 g", ingredients: ["rosmarino"], usable: { value: "20", unit: "g" }, alfa: 99, beta: 109 },
  { key: "latte-1000", name: "Latte intero fresco", brand: "Marca Demo", label: "1 l", ingredients: ["latte-intero"], usable: { value: "1000", unit: "ml" }, alfa: 165, beta: 159 },
  { key: "ceci-400", name: "Ceci lessati", brand: "Marca Demo", label: "400 g (240 g sgocciolati)", ingredients: ["ceci-cotti"], usable: { value: "240", unit: "g" }, net: { value: "400", unit: "g" }, drained: { value: "240", unit: "g" }, alfa: 89, beta: 95 },
  { key: "pomodorini-250", name: "Pomodorini datterini", brand: "Marca Demo", label: "250 g", ingredients: ["pomodorino"], usable: { value: "250", unit: "g" }, alfa: 199, beta: 189 },
  { key: "aceto-1000", name: "Aceto di vino bianco", brand: "Marca Demo", label: "1 l", ingredients: ["aceto-vino"], usable: { value: "1000", unit: "ml" }, alfa: 119, beta: 129 },
  { key: "riso-1000", name: "Riso Carnaroli", brand: "Marca Demo", label: "1 kg", ingredients: ["riso-carnaroli"], usable: { value: "1000", unit: "g" }, alfa: 329, beta: 309 },
  { key: "brodo-1000", name: "Brodo di carne pronto", brand: "Marca Demo", label: "1 l", ingredients: ["brodo-carne"], usable: { value: "1000", unit: "ml" }, alfa: 219, beta: 229 },
  { key: "zafferano-3", name: "Zafferano in polvere", brand: "Marca Demo", label: "3 bustine da 0,1 g", ingredients: ["zafferano"], usable: { value: "0.3", unit: "g" }, alfa: 299, beta: null },
  { key: "burro-250", name: "Burro", brand: "Marca Demo", label: "250 g", ingredients: ["burro"], usable: { value: "250", unit: "g" }, alfa: 279 },
  { key: "burro-125", name: "Burro", brand: "Marca Demo", label: "125 g", ingredients: ["burro"], usable: { value: "125", unit: "g" }, alfa: 165, beta: 159 },
  { key: "vino-bianco-750", name: "Vino bianco secco da cucina", brand: "Marca Demo", label: "750 ml", ingredients: ["vino-bianco"], usable: { value: "750", unit: "ml" }, alfa: 349, beta: 329 },
  { key: "zucchero-1000", name: "Zucchero semolato", brand: "Marca Demo", label: "1 kg", ingredients: ["zucchero"], usable: { value: "1000", unit: "g" }, alfa: 119, beta: 115 },
  { key: "mascarpone-250", name: "Mascarpone", brand: "Marca Demo", label: "250 g", ingredients: ["mascarpone"], usable: { value: "250", unit: "g" }, alfa: 249, beta: 259 },
  { key: "savoiardi-200", name: "Savoiardi", brand: "Marca Demo", label: "200 g", ingredients: ["savoiardi"], usable: { value: "200", unit: "g" }, alfa: 179, beta: 189 },
  { key: "cacao-75", name: "Cacao amaro in polvere", brand: "Marca Demo", label: "75 g", ingredients: ["cacao-amaro"], usable: { value: "75", unit: "g" }, alfa: 229, beta: 239 },
  { key: "farina00-1000", name: "Farina di grano tenero tipo 00", brand: "Marca Demo", label: "1 kg", ingredients: ["farina-00"], usable: { value: "1000", unit: "g" }, alfa: 89, beta: 85 },
  { key: "petto-pollo-500", name: "Petto di pollo a fette", brand: "Marca Demo", label: "circa 500 g", ingredients: ["petto-pollo"], usable: { value: "500", unit: "g" }, variableWeight: true, alfa: 549, beta: 529 },
  { key: "limoni-500", name: "Limoni, retina", brand: "Marca Demo", label: "500 g", ingredients: ["limone"], usable: { value: "500", unit: "g" }, alfa: 159, beta: 149 },
];

/** Deterministic UUID (v4 layout) from a key, so the demo seed is idempotent. */
export function demoUuid(key: string, hashHex: (s: string) => string): string {
  const h = hashHex(`boh-fame-demo:${key}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
