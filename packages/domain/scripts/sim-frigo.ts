/**
 * `pnpm --filter @boh/domain sim:frigo`: the table of docs/algoritmi/frigo.md §9.2, with the seeds
 * the tests use. With `--try` it also runs other values of the parameters, on other seeds.
 */
import { RHYTHM, type RhythmParameters } from "../src/pantry/estimate.ts";
import { CHECK_SEEDS, type Measures, missedTargets, SCENARIOS, type Scenario, simulateScenario, STRATEGIES } from "../src/pantry/simulate.ts";

const n = (v: number | null, digits = 1) => (v === null ? "—" : v.toFixed(digits).replace(".", ","));
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const scenarios = Object.keys(SCENARIOS) as Scenario[];

function row(name: string, m: Measures, unwarned: number): string {
  const cells = [name, n(m.stockouts), n(m.unwarned), pct(m.unwarned / unwarned), pct(m.falseAlarmsRecipes), pct(m.falseAlarmsOthers), n(m.stock, 2), pct(m.stockGrowth), pct(m.dateError), pct(m.honestHigh), pct(m.honestMedium), n(m.questionsPerWeek), pct(m.usefulQuestions), n(m.cyclesToMedium), String(m.neverStarted), pct(m.usedInTime)];
  return `| ${cells.join(" | ")} |`;
}

const started = performance.now();
console.log("| Scenario e modo | Finiti | Senza avviso | Su «solo Finito» | Falsi, ricette 90% | Falsi, altri | Scorta | Ultimo trimestre sul secondo | Errore data | Onesta, alta | Onesta, media | Domande | Utili | Cicli per partire | Mai partiti | Usati in tempo |");
console.log(`|---${"|---".repeat(15)}|`);
for (const scenario of scenarios) {
  const r = simulateScenario(scenario);
  for (const s of ["finishedOnly", "intervals", "ours", "oursNoQuestions"] as const) console.log(row(`${SCENARIOS[scenario]}: ${STRATEGIES[s]}`, r[s], r.finishedOnly.unwarned));
  if (r.withoutUseSoon) console.log(row(`${SCENARIOS[scenario]}: Il nostro, senza «da usare presto»`, r.withoutUseSoon, r.finishedOnly.unwarned));
  if (r.useSoonGain) console.log(`  «da usare presto»: ${n(r.useSoonGain.mean * 100, 2)} punti in più, errore standard ${n(r.useSoonGain.error * 100, 2)}`);
  console.log(`  mancati: ${missedTargets(r).join(", ") || "nessuno"}`);
}
console.log(`${CHECK_SEEDS.length} semi per scenario, ${((performance.now() - started) / 1000).toFixed(1)} s`);

if (process.argv.includes("--try")) {
  const seeds = Array.from({ length: 20 }, (_, i) => i + 1001);
  const tries: Array<Partial<RhythmParameters> & { askWithin?: number }> = [
    {},
    { alpha: 0.2 },
    { alpha: 0.4 },
    { restockAt: 0.25 },
    { restockAt: 0.45 },
    { restockAt: 0.55 },
    { dayNoise: 0.5 },
    { dayNoise: 0.9 },
    { lowLevel: 1 / 16 },
    { lowLevel: 1 / 5 },
    { askWithin: 2 },
    { askWithin: 0 },
    { askWithin: 2, restockAt: 0.25 },
    { askWithin: 2, restockAt: 0.45 },
  ];
  console.log("\nAltri valori, su altri 20 semi: obiettivi mancati per scenario");
  for (const t of tries) {
    const { askWithin, ...changed } = t;
    const results = scenarios.map((s) => simulateScenario(s, seeds, { parameters: { ...RHYTHM, ...changed }, askWithin }));
    const missed = results.flatMap((r) => missedTargets(r));
    const count = Object.entries(Object.groupBy(missed, (m) => m)).map(([k, v]) => `${k} ${v!.length}`);
    const mean = (f: (m: Measures) => number | null) => {
      const values = results.map((r) => f(r.ours)).filter((v) => v !== null);
      return values.reduce((a, b) => a + b, 0) / values.length;
    };
    const share = results.reduce((a, r) => a + r.ours.unwarned / r.finishedOnly.unwarned, 0) / results.length;
    console.log(`${JSON.stringify(t)}: ${missed.length} (${count.join(", ")}); senza avviso ${pct(share)}, falsi ${pct(mean((m) => m.falseAlarmsRecipes))}/${pct(mean((m) => m.falseAlarmsOthers))}, data ${pct(mean((m) => m.dateError))}, onesta ${pct(mean((m) => m.honestHigh))}/${pct(mean((m) => m.honestMedium))}, domande ${n(mean((m) => m.questionsPerWeek))} utili ${pct(mean((m) => m.usefulQuestions))}`);
  }
}
