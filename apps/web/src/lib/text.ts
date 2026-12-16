/** Canonical ingredient names are lowercase ("spaghetti"): shown with a capital first letter. */
export const cap = (s: string) => (s ? s.charAt(0).toLocaleUpperCase("it-IT") + s.slice(1) : s);
