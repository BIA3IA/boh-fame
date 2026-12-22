import type { PantryDetail } from "@boh/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../lib/queries.ts";

/**
 * The pantry as the server's answer has it. A refresh still on its way was asked before, and must
 * not bring the old one back; only the pantry's own, not its outlook (`exact`).
 */
export async function showPantry(qc: QueryClient, pantryId: string, next: PantryDetail | ((cur: PantryDetail) => PantryDetail)) {
  await qc.cancelQueries({ queryKey: queryKeys.pantry(pantryId), exact: true });
  qc.setQueryData<PantryDetail>(queryKeys.pantry(pantryId), (cur) => (typeof next === "function" ? cur && next(cur) : next));
  void qc.invalidateQueries({ queryKey: queryKeys.quotes });
}
