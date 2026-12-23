/**
 * The main Italian supermarket chains, recognised from OpenStreetMap tags
 * (`brand`, `brand:wikidata`, `name`). The name also ties a shop to the price list
 * of its chain, when there is one (docs/decisions.md, «Un listino per catena»).
 */
interface Chain {
  name: string;
  /** Lowercase words, matched as whole words in the normalised brand or name. */
  aliases: readonly string[];
  /** The same, but only when it is the whole text: words too common to look for inside a name. */
  exact?: readonly string[];
}

export const ITALIAN_CHAINS: readonly Chain[] = [
  { name: "Esselunga", aliases: ["esselunga", "la esse", "laesse"] },
  { name: "Conad", aliases: ["conad", "spazio conad", "conad city", "conad superstore"] },
  { name: "Coop", aliases: ["coop", "ipercoop", "unicoop", "novacoop", "coop lombardia"] },
  { name: "Carrefour", aliases: ["carrefour", "carrefour express", "carrefour market"] },
  { name: "Lidl", aliases: ["lidl"] },
  { name: "Eurospin", aliases: ["eurospin"] },
  { name: "Penny", aliases: ["penny", "penny market"] },
  { name: "Aldi", aliases: ["aldi"] },
  { name: "Pam", aliases: ["pam", "pam local", "pam panorama", "panorama"] },
  { name: "Despar", aliases: ["despar", "eurospar", "interspar", "spar"] },
  { name: "Iper", aliases: ["iper", "iper la grande i"] },
  { name: "Tigros", aliases: ["tigros"] },
  { name: "Bennet", aliases: ["bennet"] },
  { name: "MD", aliases: ["md", "md discount"] },
  { name: "Crai", aliases: ["crai"] },
  { name: "Sigma", aliases: ["sigma"] },
  { name: "Famila", aliases: ["famila"] },
  // "iN's" reads as "in s", which is also in «Alimentari in S. Rocco».
  { name: "iN's", aliases: ["in s mercato", "ins mercato"], exact: ["in s", "ins"] },
  { name: "Italmark", aliases: ["italmark"] },
];

/**
 * Wikidata items of chains, only those seen on OpenStreetMap shops while building
 * this (18/12/2026). Any other item falls back to the words of `brand` and `name`.
 */
const WIKIDATA_CHAINS: Readonly<Record<string, string>> = {
  Q1059636: "Esselunga",
  Q2940190: "Carrefour", // Carrefour Express
};

/** Lowercase, no accents, punctuation as spaces: "Conad City - Via Roma" → "conad city via roma". */
export function normaliseShopText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function chainIn(text: string | null | undefined): string | null {
  if (!text) return null;
  const normal = normaliseShopText(text);
  const padded = ` ${normal} `;
  for (const chain of ITALIAN_CHAINS) {
    if (chain.aliases.some((a) => padded.includes(` ${a} `)) || chain.exact?.includes(normal)) return chain.name;
  }
  return null;
}

/** The chain of a shop: its Wikidata item, then its brand, then its name. */
export function recognizeChain(tags: { brand?: string | null; brandWikidata?: string | null; name?: string | null }): string | null {
  const byWikidata = tags.brandWikidata ? WIKIDATA_CHAINS[tags.brandWikidata.trim()] : undefined;
  return byWikidata ?? chainIn(tags.brand) ?? chainIn(tags.name);
}
