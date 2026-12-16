# Decisioni e adattamenti

La specifica di riferimento è [`spec.md`](spec.md). Qui si annotano le scelte prese durante
l'implementazione e ogni scostamento, con il motivo.

## Decisioni della proprietaria (16/12/2026)

| Tema | Decisione |
| --- | --- |
| Approccio | Specifica completa, roadmap M0 → M6, una PR per milestone |
| Utenti | Uso privato: la proprietaria e qualche amico. Privacy e permessi restano quelli della specifica |
| Repository | GitHub privato `BIA3IA/boh-fame` |
| Ricette | Da GialloZafferano e altri siti pubblici: ~40 classici scelti dall'agente, importati come privati (vedi [`sources.md`](sources.md)) |
| Zone prezzi | Milano; poi San Giorgio Scarampi (AT), località Tassito, vicino a Roccaverano (montagna) |
| Hosting | VPS della proprietaria con Docker (preparato in M6) |

## Versioni bloccate (M0)

Runtime da `mise.toml`: Node 26.13.1, pnpm 12.29.0. Tutte le dipendenze sono a versione esatta
(`save-exact`) e nel lockfile. pnpm applica un'età minima di rilascio: `react-router` è fermo a
8.5.3 perché 8.5.5 era uscita il giorno stesso.

| Pacchetto | Versione | Note |
| --- | --- | --- |
| react / react-dom | 19.3.1 | |
| react-router | 8.5.3 | |
| @tanstack/react-query | 5.108.7 | |
| vite / @vitejs/plugin-react | 8.4.4 / 6.3.1 | |
| typescript | 7.0.2 | `erasableSyntaxOnly`: niente parameter properties né enum TS |
| hono / @hono/node-server | 5.0.3 / 2.1.13 | |
| zod | 4.6.7 | |
| drizzle-orm / drizzle-kit | 0.45.4 / 0.31.11 | Ultime stabili (la 1.0 è in beta) |
| postgres (postgres-js) | 3.4.11 | La 4.x è recente e drizzle 0.45 è provato con la 3 |
| decimal.js | 10.6.0 | |
| vitest | 5.1.2 | |
| @playwright/test | 1.66.0 | Stessa versione del Playwright della box: usa i suoi browser |
| PostgreSQL (dev) | 18 | `compose.dev.yml` |

## Scelte tecniche di M0

- **Pacchetti workspace senza build.** `@boh/contracts`, `@boh/domain` e `@boh/db` esportano
  sorgenti TypeScript. Vite li compila per il web; `apps/api/build.mjs` (esbuild) li impacchetta
  nel bundle dell'API. Le dipendenze npm dell'API restano esterne.
- **CSRF.** Ogni richiesta non GET verso `/api/v1` deve avere `Origin` uguale ad `APP_ORIGIN`
  (oppure `Sec-Fetch-Site: same-origin`). Il body deve essere JSON. `SameSite=Lax` è un secondo
  livello.
- **Cookie di sessione.** `bohfame_session` in http (sviluppo), `__Host-bohfame` in https. Token
  da 256 bit; nel database c'è solo lo SHA-256. L'attività si aggiorna al massimo una volta al
  giorno.
- **Idempotenza.** `Idempotency-Key` è facoltativo e oggi è usato per la creazione delle dispense.
  Due richieste concorrenti con la stessa chiave possono ancora eseguire entrambe: va chiuso con
  un lock transazionale quando arrivano le operazioni sulle scorte (M3/M4).
- **Ricerca dei negozi.** `ILIKE` su nome, comune, CAP e area. La ricerca full-text italiana
  arriva con il catalogo (M1).
- **Rate limit** (spec §23.6): non ancora implementato, previsto in M6 insieme al deploy.
- **CSP.** `script-src 'self'` senza inline: il tema salvato è applicato da `public/theme-init.js`.
  `img-src` ammette `https:` per mostrare le foto linkate alle fonti.
- **Test d'integrazione.** Ogni file di test crea un database usa e getta nel Postgres di compose
  e lo elimina alla fine: niente stato condiviso tra file o tra worktree.

## Scelte tecniche di M1

- **Catalogo iniziale**: 18 ricette originali scritte per il progetto (fonte `boh-fame` nel
  registro), importate dal formato JSON interno validato in `packages/db/seed-data/recipes`. Sono
  contenuti reali, non dati demo: restano anche con `DEMO_MODE=false`. Le ~40 ricette di
  GialloZafferano arrivano con l'importazione URL (M2) e restano private.
- **Ingredienti canonici**: 126 voci con sinonimi rivisti (`seed-data/ingredients.json`). Un
  sinonimo può puntare a più canonici (es. «farina», «panna», «riso»): la riga resta
  `unresolved` con i candidati, mai scelta in automatico. Un solo candidato produce `inferred`;
  la scelta dell'utente produce `confirmed`.
- **`POST /ingredients/resolve`** (in aggiunta a `GET /ingredients/suggest` della spec): risolve
  in un colpo i nomi di una ricetta per l'anteprima del modulo. Solo lettura, nessun effetto.
- **Tag per revisione** (`recipe_version_tags`): una revisione vecchia conserva la sua tassonomia.
- **`unit_conversions` rinviata a M3**: in M1 nessuna conversione tra unità culinarie
  («cucchiaio», «spicchio») e unità economiche; le quantità culinarie restano scritte così.
- **Decilitri** convertiti esattamente in millilitri (l'enum delle unità non ha `dl`).
- **Formato testo degli ingredienti** condiviso tra modulo e import JSON: sezioni con riga che
  finisce con «:», alternative con riga che inizia con «oppure», «(facoltativo)».
- **Cucina, stagioni, tecniche** (spec §7.2) non ancora modellate: nessun dato le richiede in R1.
- **Limite 100 ricette private** per principal (spec §13.6), con errore `LIMIT_REACHED`.
- **Eliminazione** delle ricette proprie definitiva finché nessun preventivo o lista le
  referenzia (arrivano in M3/M4: allora diventerà archiviazione).

## Scelte tecniche di M2

- **Un job per link** (`recipe_import.item`, dedupe `import-item:<id>`) invece di un job per
  lotto: un link lento o fallito non blocca gli altri, il nuovo tentativo è selettivo e lo stato
  del lotto si ricava dagli elementi (nessun contatore da tenere allineato).
- **Worker nel processo dell'API** (`apps/api/src/jobs/worker.ts`): presa con `FOR UPDATE SKIP
  LOCKED` e lease di 60 s, più lunga del timeout di rete (10 s), quindi niente rinnovo. Ogni
  scrittura finale è "recintata" sul numero di tentativi: un worker che si risveglia dopo che il
  lease è scaduto non sovrascrive niente. Backoff esponenziale con jitter (5 s → 15 min); il
  limite di ritmo della fonte rimanda il job senza consumare tentativi. Le bozze hanno
  `import_item_id` unico: un crash dopo la scrittura non produce doppioni (AC-50).
- **Selezione consigliata = un lotto** fino a 60 link (il limite per i link incollati resta 20).
  Con 6 richieste/minuto i 41 classici richiedono circa 7 minuti; il lotto si può fermare.
- **Più ricette nella stessa pagina**: se una sola corrisponde all'URL della pagina si usa
  quella, altrimenti `MULTIPLE_RECIPES` e nessuna bozza (niente scelte arbitrarie).
- **Blocchi (401/403)**: classificati `FETCH_BLOCKED`, mai ritentati in automatico. La fonte non
  viene degradata da sola: la decisione resta a chi gestisce il registro.
- **Il registro nel codice è la politica**: `pnpm db:seed` riallinea stato, permessi e
  riferimento delle fonti esistenti, non solo le nuove.
- **`http://` rifiutato**, non promosso a `https://`: il client accetta solo HTTPS (l'HTTP è
  iniettabile solo nei test).
- **`IMPORT_TEST_UPSTREAM`** (solo test e2e, vietato in produzione): gli URL già validati
  vengono serviti da un server locale di fixture sintetiche. La validazione degli host resta
  identica.
- **Percorso della revisione**: `/importazioni/:draftId` (una bozza per link).
- **Salvataggio bozza** (`PATCH /recipe-drafts/:id`) richiede una ricetta valida, come il
  salvataggio finale, con `expectedVersion`.
- **Tempi**: le durate ISO-8601 sono lette per fase; il totale viene solo dalla fonte, mai dalla
  somma delle fasi (che spesso si sovrappongono). Categoria assegnata solo se la corrispondenza
  è univoca, ed è marcata come dedotta.
- **`IMPORT_MAX_URLS`** e **`IMPORT_MAX_BYTES`** riducono i limiti predefiniti (20 link, 5 MB),
  mai li alzano.
- **Selezione dei classici non verificata in rete** (vedi `docs/sources.md#giallozafferano`): gli
  URL che non esistono più vengono segnalati al primo import come «Questa pagina non esiste».
