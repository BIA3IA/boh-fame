/** Canonical ingredient names are lowercase ("spaghetti"): shown with a capital first letter. */
export const cap = (s: string) => (s ? s.charAt(0).toLocaleUpperCase("it-IT") + s.slice(1) : s);

/** For looking something up by its name: neither accents nor capitals count. */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** The dot stays with the piece before it: a wrapped line never starts with «·» (docs/design.md, «Uno stato non sembra un pulsante»). */
export const DOT = "\u00a0· ";
/** The same for a text that already has its dots. */
export const keepDots = (s: string) => s.replaceAll(" · ", DOT);
/** «500 g» never breaks between the number and its unit, for labels that come from the API. */
export const keepUnits = (s: string) => s.replace(/(\d) (?=\p{L})/gu, "$1\u00a0");
