# Boh, fame.

> Hai fame. Non hai idee.

Sito web responsive per scegliere cosa cucinare da soli, in coppia o con amici, in base a
persone, tempo, voglia di cucinare, ingredienti in casa e spesa nel negozio scelto. React +
TypeScript, API Hono, PostgreSQL. Nessuna installazione e nessun account obbligatorio.

La specifica completa è in [`docs/spec.md`](docs/spec.md); decisioni e scostamenti in
[`docs/decisions.md`](docs/decisions.md); fonti di ricette e prezzi in
[`docs/sources.md`](docs/sources.md).

## Stato

| Milestone | Contenuto | Stato |
| --- | --- | --- |
| M0 | Fondamenta: monorepo, API, database, sessioni ospite, shell, temi, dati demo | **Fatto** |
| M1 | Catalogo, ricette proprie, ingredienti, ridimensionamento | **Fatto** |
| M2 | Importazione da URL (JSON-LD) e revisione | **Fatto** |
| M3 | Dispense, prezzi manuali, motore dei costi | **Fatto** |
| M4 | Tre proposte, lista della spesa, modalità cucina | Da fare |
| M5 | Stanze di gruppo e voti | Da fare |
| M6 | Prima fonte prezzi reale, deploy su VPS, backup | In corso: deploy e backup pronti |

Cosa funziona oggi (M0–M3):

- Home con le scorciatoie, navigazione mobile (barra in basso) e desktop, tema scuro/chiaro.
- Sessione ospite creata al primo salvataggio, cookie `HttpOnly`, scadenza dopo 90 giorni di
  inattività; esportazione e cancellazione dei dati personali.
- **Dispense**: crea, rinomina, elimina; ingredienti con quantità oppure «ce l'ho ma non so
  quanto», scadenza, modifica e rimozione con controllo di versione, «Le basi» in un tocco.
  Eventi di inventario idempotenti (acquisto/consumo) via API.
- **Negozi**: ricerca, negozio in uso ricordato nel browser, negozi tuoi privati, prezzi inseriti
  a mano (prodotto, confezione, prezzo, data, disponibilità) validi solo per quel negozio.
- **Costo delle ricette** nel dettaglio: tre metriche separate («Da spendere», «Spesa partendo
  da zero», «Valore degli ingredienti usati»), ognuna con la sua copertura («mancano N prezzi»),
  data della stima, negozio e canale, dispensa scelta, carta fedeltà, budget totale o a persona
  (dentro/oltre/non ancora determinabile), conferme per q.b. e per gli ingredienti di quantità
  ignota, dettaglio per ingrediente con prodotto, confezioni, prezzo e data del prezzo,
  «Aggiorna stima». Il costo segue dosi, alternative, facoltativi e arrotondamenti scelti.
  Motore deterministico in `packages/domain` con le fixture A–E della spec.
- Pagina **Fonti**: stato e permessi di ogni fonte. GialloZafferano è attiva solo per
  l'importazione privata; Open Prices è "in verifica" e non viene usata.
- **Ricette**: catalogo con 18 ricette originali scritte per il progetto, ricerca, filtri per
  categoria, difficoltà, occasione, tempo e caratteristiche, preset «Zero sbatti» e «Oggi facciamo
  gli chef», paginazione «Carica altre». I filtri stanno nell'URL.
- **Dettaglio**: tempi distinti, dosi ridimensionabili (persone, pezzi o peso; mai pezzi→persone),
  arrotondamenti espliciti per uova e simili, alternative e facoltativi, testo originale.
- **Ricette tue**: inserimento con ingredienti scritti a mano («200 g di farina», «sale q.b.»,
  «oppure …», sezioni), anteprima di come vengono letti, versioni immutabili, eliminazione.
- **Preferiti** per questo browser.
- **Importazione da link** (`/importa`): fino a 20 link per volta, o la selezione consigliata di
  41 classici di GialloZafferano. Le pagine si leggono in background (dati strutturati JSON-LD),
  con avanzamento, stati in italiano semplice, nuovo tentativo e stop. Ogni ricetta arriva come
  bozza da controllare (`/importazioni/:id`), con note su cosa non è stato letto con certezza;
  salvata, resta privata e mostra sempre fonte, autore e link all'originale. Le foto restano
  sul sito d'origine. Link già importati non creano doppioni; se la fonte è cambiata, nasce una
  nuova versione.
- Le pagine delle milestone successive dicono esplicitamente che non sono ancora disponibili.

Fonti prezzi: **nessuna fonte automatica reale attiva**. Ci sono i prezzi che inserisci tu
(privati) e i prezzi demo (dati inventati, etichettati, solo con `DEMO_MODE=true`). Il recupero
automatico dei prezzi arriva con M6.

## Avvio in locale

Servono [mise](https://mise.jdx.dev) e Docker.

```sh
mise install                                   # Node 26.13.1 e pnpm 12.29.0
pnpm install
docker compose -f compose.dev.yml up -d --wait # PostgreSQL su una porta casuale
eval "$(scripts/dev-env.sh)"                   # DATABASE_URL, TEST_DATABASE_URL, DEMO_MODE=true
pnpm db:migrate
pnpm db:seed                                   # registro fonti + dati demo (sintetici)
pnpm dev                                       # API su :3000, sito su http://localhost:5173
```

Vite inoltra `/api` all'API, quindi il browser vede un'unica origine come in produzione.
Per usare altre porte: `PORT=3100 APP_ORIGIN=http://localhost:5200` per l'API,
`WEB_PORT=5200 API_PROXY_TARGET=http://127.0.0.1:3100` per il sito.

Spegnere tutto: `docker compose -f compose.dev.yml down -v`.

## Configurazione

Tutte le variabili, con default e significato, sono in [`.env.example`](.env.example) e
validate in `apps/api/src/config.ts`. In produzione `APP_ORIGIN` deve essere `https://` e
`DEMO_MODE` è spento salvo richiesta esplicita: il provider demo non può fare da ripiego.

## Test

```sh
eval "$(scripts/dev-env.sh)"
pnpm typecheck
pnpm test          # unit (domain, web) + integrazione API su PostgreSQL vero
pnpm build
pnpm test:e2e      # Playwright contro la build di produzione
```

I test d'integrazione creano un database temporaneo per file e lo eliminano alla fine.
Per gli E2E: `E2E_PORT` sceglie la porta del server di prova (default 4173). Sulla box Drago
Bianco aggiungere `PLAYWRIGHT_BROWSERS_PATH=/opt/dragobianco/playwright/browsers`; altrove
`pnpm exec playwright install chromium`.

## Produzione

Il deploy su un VPS usa Docker Compose (`compose.prod.yml`) con quattro servizi:

- l'immagine dell'app (`Dockerfile`);
- PostgreSQL;
- Caddy, che si occupa dell'HTTPS automatico;
- i backup notturni del database.

```sh
cp deploy/env.prod.example .env   # dominio e password del database
docker compose -f compose.prod.yml up -d --build
```

Guida completa, con aggiornamenti, backup e ripristino: [`docs/deploy.md`](docs/deploy.md).

## Struttura

| Percorso | Contenuto |
| --- | --- |
| `apps/web` | Sito React (Vite, React Router, TanStack Query, CSS Modules) |
| `apps/api` | API Hono: rotte, sessioni, sicurezza, adapter dei provider |
| `packages/contracts` | Schemi Zod condivisi tra sito e API |
| `packages/domain` | Logica pura: quantità, unità, denaro (niente React, DB o HTTP) |
| `packages/db` | Schema Drizzle, migrazioni SQL, seed |
| `tests/e2e` | Percorsi nel browser |
| `docs` | Specifica, decisioni, fonti |
