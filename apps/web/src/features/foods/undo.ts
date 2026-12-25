import type { IngredientRef, OwnUnmergePreview, OwnUnmergeRequest, OwnUnmergeResponse } from "@boh/contracts";
import { api } from "../../lib/api.ts";
import { isCleanUndo } from "./copy.ts";

/** A merge just made, or of the list: `source` went into `target`. */
export interface Merge {
  id: string;
  source: IngredientRef;
  target: IngredientRef;
}

export const undoMerge = (id: string, fingerprint: string) =>
  api<OwnUnmergeResponse>(`/ingredients/own/merges/${id}/undo`, { method: "POST", body: { fingerprint } satisfies OwnUnmergeRequest });

/**
 * «Annulla» right after a merge: one press when everything goes back where it was. False when
 * something wouldn't, and then it is to be read first.
 */
export async function undoAtOnce(id: string): Promise<boolean> {
  const { outcome, fingerprint } = await api<OwnUnmergePreview>(`/ingredients/own/merges/${id}/undo`);
  if (!isCleanUndo(outcome)) return false;
  await undoMerge(id, fingerprint);
  return true;
}
