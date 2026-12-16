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

export const DEMO_STORES = [
  { id: DEMO_IDS.storeAlfa, name: "Bottega Demo Alfa", city: "Borgo Demo", postalCode: "00000", address: "Via dei Dati Finti 1" },
  { id: DEMO_IDS.storeBeta, name: "Mercato Demo Beta", city: "Borgo Demo", postalCode: "00000", address: "Piazza Sintetica 2" },
];
