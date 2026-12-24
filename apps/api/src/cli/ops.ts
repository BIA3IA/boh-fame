/**
 * Operator commands (spec §22.6), run on the server, never exposed over HTTP.
 *
 *   pnpm ops providers                         status, last success and last error of each provider
 *   pnpm ops provider-status <key> <status>    kill switch: disabled | enabled | degraded | evaluating
 *   pnpm ops refresh <key>                     queue a refresh of every area now (gate permitting)
 *   pnpm ops coverage [key]                    places, priced products and newest price (public data only)
 *   pnpm ops coverage --unpriced               why the public recipes have rows without a price, chain by chain:
 *                                              counts by cause and the catalogue's foods (public data only)
 *   pnpm ops failed-jobs [type]                the last 20 failed jobs with their classified error
 *   pnpm ops retry-job <id>                    put one failed job back in the queue
 *   pnpm ops retention                         run the retention cleanup once and print the counts
 *   pnpm ops relink [--apply]                  re-read saved recipe lines (alimenti.md §6.8): counts only,
 *                                              or writes with --apply; prints the counts either way
 *   pnpm ops off-trial <code>...               what Open Food Facts says of real codes, and the food we would
 *                                              propose: asks them even while switched off, keeps nothing
 *   pnpm ops voice-status                      recorded steps: versions, files, weight, today's quota
 *   pnpm ops voice-delete-all --yes            delete every recorded step (docs/algoritmi/voce-cucina.md)
 *
 * In the production image: `docker compose exec app node dist/ops.js <command>`.
 */
import { VOICE_LIMITS } from "@boh/contracts";
import { createDb, relinkProducts, relinkRecipeLines, schema as s } from "@boh/db";
import { zonedDate } from "@boh/domain";
import { and, desc, eq, sql } from "drizzle-orm";
import { loadConfig } from "../config.ts";
import { SafeFetcher } from "../import/safe-fetch.ts";
import { runRetention } from "../jobs/retention.ts";
import { OFF_USER_AGENT, OpenFoodFacts } from "../providers/open-food-facts.ts";
import { OFF_TRIAL_MAX, offTrial, readTrialCodes, trialRefusal } from "../barcodes/trial.ts";
import { unpricedByChain } from "../pricing/unpriced.ts";
import { PRICE_REFRESH_AREA_JOB, refreshGate } from "../providers/refresh.ts";
import { deleteAllVoice, voiceStatus } from "../voice/store.ts";

const STATUSES = ["disabled", "enabled", "degraded", "evaluating"] as const;
type Status = (typeof STATUSES)[number];
/** How many foods `coverage --unpriced` names for each cause. */
const UNPRICED_FOODS = 60;

const [command, ...args] = process.argv.slice(2);
const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL, { max: 1 });

const fail = (msg: string): never => {
  console.error(msg);
  process.exitCode = 1;
  throw new Error("__exit__");
};

async function provider(key: string | undefined) {
  if (!key) fail("Manca la chiave del provider (es. open-prices).");
  const [row] = await db.select().from(s.priceProviders).where(eq(s.priceProviders.key, key!));
  return row ?? fail(`Provider sconosciuto: ${key}`);
}

try {
  switch (command) {
    case "providers": {
      const rows = await db.select().from(s.priceProviders).orderBy(s.priceProviders.key);
      console.table(
        rows.map((p) => {
          const gate = refreshGate(config, p);
          return {
            key: p.key,
            status: p.status,
            refresh: gate.open ? "attivo" : `fermo (${gate.reason})`,
            lastSuccessAt: p.lastSuccessAt?.toISOString() ?? null,
            lastFailureAt: p.lastFailureAt?.toISOString() ?? null,
            lastError: p.lastError,
          };
        }),
      );
      break;
    }
    case "provider-status": {
      const row = await provider(args[0]);
      const status = args[1] as Status;
      if (!STATUSES.includes(status)) fail(`Stato non valido: ${args[1]} (${STATUSES.join(", ")})`);
      await db.update(s.priceProviders).set({ status, updatedAt: new Date() }).where(eq(s.priceProviders.id, row.id));
      const gate = refreshGate(config, { ...row, status });
      console.log(`${row.key}: ${row.status} → ${status}. Aggiornamento automatico: ${gate.open ? "attivo" : `fermo (${gate.reason})`}.`);
      break;
    }
    case "refresh": {
      const row = await provider(args[0]);
      const gate = refreshGate(config, row);
      if (!gate.open) fail(`Aggiornamento non permesso: ${gate.reason}. Vedi docs/sources.md e docs/deploy.md.`);
      if (!gate.open) break;
      const stamp = new Date().toISOString().slice(0, 16);
      for (const area of gate.policy.areas) {
        await db
          .insert(s.jobs)
          .values({ type: PRICE_REFRESH_AREA_JOB, payload: { provider: row.key, area: area.key }, dedupeKey: `price-refresh-area:${row.key}:${area.key}:manual-${stamp}` })
          .onConflictDoNothing();
        console.log(`In coda: ${row.key} / ${area.label}`);
      }
      break;
    }
    case "coverage": {
      if (args[0] === "--unpriced") {
        const chains = await unpricedByChain(db, config, new Date());
        if (chains.length === 0) console.log("Nessun listino di catena.");
        for (const c of chains) {
          console.log(`${c.chain}: ${c.unpriced} righe senza prezzo su ${c.rows}, in ${c.recipes} ricette pubbliche`);
          for (const { cause, rows, foods } of c.causes) {
            const named = foods.slice(0, UNPRICED_FOODS).map((f) => (f.rows > 1 ? `${f.name} (${f.rows})` : f.name)).join(", ");
            const more = foods.length - UNPRICED_FOODS;
            console.log(`  ${cause}: ${rows}${named ? `. ${named}` : ""}${more > 0 ? ` e altri ${more}` : ""}`);
          }
        }
        break;
      }
      const filter = args[0] ? (await provider(args[0])).id : null;
      const rows = await db.execute<{ provider: string; area: string | null; store: string; city: string | null; products: number; prices: number; newest: string | null }>(sql`
        select pp.key as provider, sc.area, st.name as store, st.city,
          count(distinct po.product_id)::int as products, count(po.id)::int as prices, max(po.observed_at)::date::text as newest
        from sales_contexts sc
        join price_providers pp on pp.id = sc.provider_id
        left join stores st on st.id = sc.store_id
        left join price_observations po on po.context_id = sc.id and po.owner_principal_id is null
        where sc.scope = 'public' and sc.data_mode = 'provider' ${filter ? sql`and pp.id = ${filter}` : sql``}
        group by pp.key, sc.area, st.name, st.city
        order by pp.key, sc.area, prices desc`);
      console.table([...rows]);
      console.log(`Oggi: ${zonedDate(new Date())}`);
      break;
    }
    case "failed-jobs": {
      const rows = await db
        .select({ id: s.jobs.id, type: s.jobs.type, attempts: s.jobs.attempts, lastError: s.jobs.lastError, updatedAt: s.jobs.updatedAt })
        .from(s.jobs)
        .where(args[0] ? and(eq(s.jobs.status, "failed"), eq(s.jobs.type, args[0])) : eq(s.jobs.status, "failed"))
        .orderBy(desc(s.jobs.updatedAt))
        .limit(20);
      console.table(rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() })));
      break;
    }
    case "retry-job": {
      if (!args[0] || !/^[0-9a-f-]{36}$/.test(args[0])) fail("Serve l'id del job.");
      const rows = await db
        .update(s.jobs)
        .set({ status: "queued", attempts: 0, runAt: new Date(), lastError: null, updatedAt: new Date() })
        .where(and(eq(s.jobs.id, args[0]!), eq(s.jobs.status, "failed")))
        .returning({ id: s.jobs.id, type: s.jobs.type });
      console.log(rows.length ? `Di nuovo in coda: ${rows[0]!.type}` : "Nessun job fallito con questo id.");
      break;
    }
    case "retention": {
      console.table(await runRetention(db, config, new Date(), { log: { error: (message, fields) => console.error(message, fields) } }));
      break;
    }
    case "relink": {
      if (args.some((a) => a !== "--apply")) fail("Uso: relink [--apply]");
      const apply = args.includes("--apply");
      console.log("Righe delle ricette");
      console.table(await relinkRecipeLines(db, { apply }));
      console.log("Prodotti caricati");
      console.table(await relinkProducts(db, { apply }));
      console.log(apply ? "Righe e prodotti aggiornati." : "Giro di prova: non è cambiato niente. Con --apply si scrive.");
      break;
    }
    case "off-trial": {
      const codes = readTrialCodes(args);
      if (!codes.length) fail(`Scrivi i codici a barre dei prodotti, separati da uno spazio (al massimo ${OFF_TRIAL_MAX}).`);
      if (codes.length > OFF_TRIAL_MAX) fail(`Troppi codici: ${codes.length}, al massimo ${OFF_TRIAL_MAX} per volta.`);
      const refusal = await trialRefusal(db, config.OFF_LOOKUP_ENABLED);
      if (refusal) fail(refusal);
      const off = new OpenFoodFacts({ db, fetcher: new SafeFetcher({ userAgent: OFF_USER_AGENT }), enabled: false, baseUrl: config.OFF_BASE_URL });
      await offTrial({ db, off, print: (line) => console.log(line) }, codes);
      break;
    }
    case "voice-status": {
      const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
      const status = await voiceStatus(db, new Date());
      console.table(
        status.versions.map((v, i) => ({
          versione: v.version,
          attuale: i === 0,
          ultimaRichiesta: v.last_asked_at,
          audio: v.audio,
          peso: mb(Number(v.bytes)),
          minuti: Math.round(v.seconds / 6) / 10,
          prenotati: v.reserved,
          fermati: v.stopped,
          orfani: v.orphans,
        })),
      );
      console.log(`Voce personale: ${config.VOICE_TOKEN ? "accesa" : "spenta (manca VOICE_TOKEN)"}.`);
      console.log(`Spazio: ${mb(status.bytes)} su ${mb(VOICE_LIMITS.totalBytes)}. Consegnati oggi: ${status.secondsToday} secondi su ${VOICE_LIMITS.secondsPerDay}. Ricette chieste: ${status.requests}.`);
      break;
    }
    case "voice-delete-all": {
      if (args[0] !== "--yes" || args.length > 1) fail("Cancella tutto l'audio dei passi e non si torna indietro. Per farlo: voice-delete-all --yes");
      console.log(`Audio cancellati: ${await deleteAllVoice(db)}.`);
      if (config.VOICE_TOKEN) console.log("VOICE_TOKEN c'è ancora: chi genera può ricominciare. Per spegnere tutto toglila dal file .env e riavvia l'app.");
      break;
    }
    default:
      console.log("Comandi: providers | provider-status <key> <stato> | refresh <key> | coverage [key] | coverage --unpriced | failed-jobs [tipo] | retry-job <id> | retention | relink [--apply] | off-trial <codici> | voice-status | voice-delete-all --yes");
      if (command) process.exitCode = 1;
  }
} catch (err) {
  if (!(err instanceof Error && err.message === "__exit__")) throw err;
} finally {
  await close();
}
