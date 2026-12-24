/**
 * The name and brand of a product as a price list sends them, made readable: HTML entities decoded
 * («Pelosi S. &amp; C.» is «Pelosi S. & C.»), and the brand written once («Pelosi Alloro Pelosi» is
 * «Pelosi Alloro»). Idempotent: a clean name stays as it is. The migration
 * `0050_product-names-entities` does the same in SQL to the products already saved.
 */

const NAMED: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", laquo: "«", raquo: "»", deg: "°", frac12: "½", frac14: "¼", frac34: "¾", times: "×", middot: "·",
  agrave: "à", aacute: "á", egrave: "è", eacute: "é", igrave: "ì", iacute: "í", ograve: "ò", oacute: "ó", ugrave: "ù", uacute: "ú",
  Agrave: "À", Egrave: "È", Eacute: "É", Igrave: "Ì", Ograve: "Ò", Ugrave: "Ù", ccedil: "ç", ntilde: "ñ", euro: "€", copy: "©", reg: "®", trade: "™",
};

/** HTML character references to characters, in one pass: «&amp;lt;» is «&lt;». An unknown name stays as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,8});/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
      return String.fromCodePoint(code);
    }
    return NAMED[body] ?? m;
  });
}

/** Decoded until nothing changes: a list that encoded twice («&amp;amp;») reads «&». Ends: each change shortens the text. */
function decodeAll(text: string): string {
  for (let next = decodeEntities(text); next !== text; next = decodeEntities(text)) text = next;
  return text;
}

const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The brand once in the name, as a whole word: every later copy goes, the first stays where it is. «Coop» never cuts «Cooperativa». */
function brandOnce(name: string, brand: string | null | undefined): string {
  const b = brand ? squeeze(brand) : "";
  if (b.length < 2) return name;
  const word = new RegExp(`(?<![\\p{L}\\p{N}])${escape(b)}(?![\\p{L}\\p{N}])`, "giu");
  let seen = false;
  const out = name.replace(word, (m) => (seen ? " " : ((seen = true), m)));
  return squeeze(out) || name;
}

export function cleanProductText<T extends { name: string; brand?: string | null | undefined }>(p: T): T {
  // A brand of only spaces is no brand; a name that would come out empty stays as it was.
  const brand = typeof p.brand === "string" ? squeeze(decodeAll(p.brand)) || null : p.brand;
  const name = brandOnce(squeeze(decodeAll(p.name)), brand) || p.name;
  return { ...p, name, brand };
}
