import { schema as s, type Database } from "@boh/db";
import { parseBarcode } from "@boh/domain";
import { eq } from "drizzle-orm";
import { OFF_PER_MINUTE, OFF_PROVIDER_KEY, type OpenFoodFacts } from "../providers/open-food-facts.ts";
import { foodFromOff } from "./service.ts";

/**
 * A trial by hand of Open Food Facts, while the site doesn't ask them (docs/sources.md, «open-food-facts»):
 * the codes of products she has in front of her, one at a time and slowly. Nothing is kept, the
 * codes appear only on her screen.
 */

export const OFF_TRIAL_MAX = 30;
/** A little over what the limit asks. */
const PACE_MS = Math.ceil(60_000 / OFF_PER_MINUTE) + 500;

/**
 * Why the trial can't start, or null. It runs in its own process and doesn't know what the site is asking:
 * together they would go over their limit. And after a refusal nobody asks again before a person looks.
 */
export async function trialRefusal(db: Database, lookupsOn: boolean): Promise<string | null> {
  const [row] = await db.select({ status: s.priceProviders.status }).from(s.priceProviders).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
  if (row?.status === "degraded") return "Open Food Facts ci ha rifiutato (stato «degraded»): prima va capito perché.";
  if (row?.status === "enabled" && lookupsOn) return `Il sito sta già usando Open Food Facts e insieme supereremmo il loro limite: prima «provider-status ${OFF_PROVIDER_KEY} disabled», e dopo la prova «enabled».`;
  return null;
}

/** Codes separated by spaces, commas or new lines, each one once. */
export const readTrialCodes = (args: string[]): string[] => [...new Set(args.flatMap((a) => a.split(/[\s,;]+/)).filter(Boolean))];

const REASON = { category: "dalla categoria", name: "dal nome", reviewed: "già rivisto da noi", your_choice: "scelta tua" } as const;

export interface TrialTotals {
  asked: number;
  found: number;
  withQuantity: number;
  withFood: number;
  unanswered: number;
}

export async function offTrial(
  deps: { db: Database; off: Pick<OpenFoodFacts, "trial">; print: (line: string) => void; sleep?: (ms: number) => Promise<void> },
  codes: string[],
): Promise<TrialTotals> {
  const { print } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const totals: TrialTotals = { asked: 0, found: 0, withQuantity: 0, withFood: 0, unanswered: 0 };
  let failures = 0;
  const seen = new Set<string>();
  for (const raw of codes) {
    const code = parseBarcode(raw);
    // Like the site: a wrong number or a shop's own code never leaves.
    if (!code.ok || code.kind !== "gtin") {
      print(`${raw}: ${code.ok ? "non è il codice di un prodotto confezionato" : "numero sbagliato, ricontrollalo"}. Non chiesto.`);
      continue;
    }
    // The same product, with or without the zeros in front.
    const same = code.gtin.replace(/^0+/, "");
    if (seen.has(same)) continue;
    seen.add(same);
    if (totals.asked > 0) await sleep(PACE_MS);
    totals.asked++;
    const answer = await deps.off.trial(code.gtin);
    if ("failure" in answer) {
      totals.unanswered++;
      print(`${raw}: nessuna risposta (${answer.failure}).`);
      if (answer.stop) print("Ci hanno detto di fermarci: mi fermo. Se è 401 o 403 non riprovare; altrimenti riprova tra almeno un'ora.");
      else if (++failures >= 2) print("Due volte di fila senza risposta: mi fermo. Riprova tra almeno un'ora.");
      else continue;
      break;
    }
    failures = 0;
    const { row } = answer;
    if (row.outcome !== "found") {
      print(`${raw}: non ce l'hanno.`);
      continue;
    }
    totals.found++;
    if (row.netQuantity !== null) totals.withQuantity++;
    const food = await foodFromOff(deps.db, code, row);
    if (food.proposal) totals.withFood++;
    print(`${raw}: ${[row.name, row.brand].filter(Boolean).join(", ")}`);
    print(`    quantità: ${row.netQuantity !== null ? `${Number(row.netQuantity)} ${row.netUnit}` : `non si legge${row.quantityLabel ? ` («${row.quantityLabel}»)` : ""}`}`);
    if (food.proposal) print(`    alimento: ${food.proposal.name} (${REASON[food.proposal.reason]})`);
    else print(`    alimento: nessuna proposta${food.candidates.length ? `, da scegliere tra: ${food.candidates.map((c) => c.name).join(", ")}` : ""}`);
    if (food.allergenWarning?.allergens.length) print(`    allergeni in etichetta che l'alimento${food.allergenWarning.ingredientName ? ` «${food.allergenWarning.ingredientName}»` : ""} non ha: ${food.allergenWarning.allergens.join(", ")}`);
  }
  print("");
  print(`Chiesti: ${totals.asked}. Trovati: ${totals.found}. Con la quantità: ${totals.withQuantity}. Con un alimento proposto: ${totals.withFood}. Senza risposta: ${totals.unanswered}.`);
  print("Conta tu quante proposte sono giuste: è il numero che dice se la fonte è utile.");
  if (totals.found) print("Dati di Open Food Facts (openfoodfacts.org), licenza ODbL.");
  return totals;
}
