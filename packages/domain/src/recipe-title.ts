/**
 * Key for the public duplicate check of own recipes (docs/decisions.md, 18/12/2026):
 * trimmed, case and accents ignored, inner spaces collapsed. «Pasta  alla Norma » and
 * «pasta alla norma» are the same recipe; so are «Caffè» and «caffe».
 */
export function recipeTitleKey(title: string): string {
  return title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("it")
    .replace(/\s+/g, " ")
    .trim();
}
