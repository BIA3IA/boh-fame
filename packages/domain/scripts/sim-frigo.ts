/**
 * `pnpm --filter @boh/domain sim:frigo`: the table of docs/algoritmi/frigo.md §9.2, with the seeds
 * the tests use. Options, for trying: `--seeds 2001-2030` (never choose a value on 1–50 or on
 * 5001–5050: those only check), `--scenarios regular,fresh`, `--cover 42`, `--needless 0.35`
 * (docs/decisions.md, «Frigo, passo 5 bis»).
 */
import { parseArgs } from "node:util";
import { LEVEL, type LevelOptions } from "../src/pantry/level.ts";
import { CHECK_SEEDS, type Measures, missedTargets, SCENARIOS, type Scenario, simulateScenario, STRATEGIES } from "../src/pantry/simulate.ts";

const { values: args } = parseArgs({ options: { seeds: { type: "string" }, scenarios: { type: "string" }, cover: { type: "string" }, needless: { type: "string" } } });
const [from, to] = args.seeds?.split("-").map(Number) ?? [];
const seeds = from === undefined ? CHECK_SEEDS : Array.from({ length: (to ?? from) - from + 1 }, (_, i) => from + i);
const scenarios = (args.scenarios?.split(",") ?? Object.keys(SCENARIOS)) as Scenario[];
const level: LevelOptions = { ...LEVEL, ...(args.cover && { coverDays: Number(args.cover) }), ...(args.needless && { needlessRecipes: Number(args.needless) }) };

const n = (v: number | null, digits = 1) => (v === null ? "—" : v.toFixed(digits).replace(".", ","));
const pct = (v: number | null) => (v === null ? "—" : `${n(v * 100)}%`);

function row(name: string, m: Measures, unwarned: number): string {
  const cells = [name, n(m.stockouts), n(m.unwarned), pct(m.unwarned / unwarned), pct(m.falseAlarmsRecipes), pct(m.falseAlarmsOthers), n(m.stock, 2), pct(m.stockGrowth), pct(m.dateError), pct(m.honestHigh), pct(m.honestMedium), n(m.questionsPerWeek), pct(m.usefulQuestions), n(m.cyclesToMedium), String(m.neverStarted), pct(m.usedInTime)];
  return `| ${cells.join(" | ")} |`;
}

const started = performance.now();
let missed = 0;
console.log("| Scenario e modo | Finiti | Senza avviso | Su «solo Finito» | Falsi, ricette 90% | Falsi, altri | Scorta | Ultimo trimestre sul secondo | Errore data | Onesta, alta | Onesta, media | Domande | Utili | Cicli per partire | Mai partiti | Usati in tempo |");
console.log(`|---${"|---".repeat(15)}|`);
for (const scenario of scenarios) {
  const r = simulateScenario(scenario, seeds, { level, withoutQuestions: true });
  for (const s of ["finishedOnly", "intervals", "ours", "oursNoQuestions"] as const) console.log(row(`${SCENARIOS[scenario]}: ${STRATEGIES[s]}`, r[s]!, r.finishedOnly.unwarned));
  if (r.withoutUseSoon) console.log(row(`${SCENARIOS[scenario]}: Il nostro, senza «da usare presto»`, r.withoutUseSoon, r.finishedOnly.unwarned));
  if (r.useSoonGain) console.log(`  «da usare presto»: ${n(r.useSoonGain.mean * 100, 2)} punti in più, errore standard ${n(r.useSoonGain.error * 100, 2)}`);
  const misses = missedTargets(r);
  missed += misses.length;
  console.log(`  mancati: ${misses.join(", ") || "nessuno"}`);
}
console.log(`${missed} obiettivi mancati; ${seeds.length} semi per scenario, scorta per ${level.coverDays} giorni, ${((performance.now() - started) / 1000).toFixed(1)} s`);
