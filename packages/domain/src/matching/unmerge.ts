/**
 * Where a recipe line goes when the merge of two foods is undone (docs/algoritmi/alimenti.md §3.6;
 * docs/decisions.md, «Catalogo, passo 9b»). Only for the lines written or linked during the merge:
 * they are all on the food that stayed, whichever of the two was meant. Pure: the caller reads the
 * names and the past; this only decides. «ask_matcher»: neither says anything, so it is of the food the
 * matcher reads in the line now that the two are apart, and unclear if it reads neither.
 *
 * Never a false «compatible» for somebody allergic: a line stays on a food only when something says
 * it is that one. Otherwise it names none, which reads as «da verificare».
 */
export type UnmergedLine = "source" | "target" | "unclear" | "ask_matcher";

export interface UnmergeEvidence {
  /** The name of the line, as written, is one of the source's: its names, its synonyms. */
  sourceName: boolean;
  targetName: boolean;
  /** What the same line named in the last revision before the merge. */
  before: { source: boolean; target: boolean };
}

export function unmergedLine(e: UnmergeEvidence): UnmergedLine {
  if (e.sourceName && !e.targetName) return "source";
  if (e.before.source !== e.before.target) return e.before.source ? "source" : "target";
  if (e.targetName) return e.sourceName ? "unclear" : "target";
  return "ask_matcher";
}
