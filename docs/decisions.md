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
## Scelte tecniche di M3

- **Motore dei costi** puro in `packages/domain/src/cost` (`computeQuote`), deterministico con
  `now` in ingresso; `ENGINE_VERSION = "1"` salvato in ogni preventivo. Ordine della spec §12.2.
  Fixture A–E e proprietà §26.3 in `engine.test.ts` e `properties.test.ts`.
- **R1, un formato per ingrediente**: tra i prodotti con prezzo si sceglie il formato che costa
  meno per coprire il fabbisogno con confezioni intere; nessuna combinazione di formati diversi.
  A parità di costo vince il prodotto con meno avanzo, poi il prezzo più recente, poi l'id. Un prodotto con costo
  determinato è preferito a uno indicativo (peso variabile o venduto a incremento).
- **Stesso prodotto per più righe** (tuorli e uovo → «Uova fresche»): i fabbisogni si sommano,
  le confezioni si arrotondano una volta e il costo si ripartisce per resto maggiore.
- **Arrotondamento**: centesimi interi half-up sul totale, righe distribuite col metodo del resto
  maggiore così che la somma delle righe sia il totale.
- **Freschezza per fornitore** (scostamento da un unico `PRICE_MAX_AGE_HOURS`):
  `price_providers.policy.freshnessMaxAgeHours`, demo 1 anno, manuale 7 giorni, altrimenti 24 ore
  o `PRICE_MAX_AGE_HOURS`.
- **Conferme di sufficienza** (q.b., quantità ignota in dispensa) restano nel browser e viaggiano
  nella richiesta di preventivo; sono salvate nello snapshot del preventivo invece che in una
  tabella `quote_assumptions`. Valgono solo se il fabbisogno non è cresciuto (quantità e scala):
  altrimenti tornano «da confermare» (AC-12). Per un q.b. si risponde con «basta» o «compro una
  confezione»; non c'è inserimento di una quantità libera.
- **Ingredienti generici**: il motore accetta più ingredienti per un fabbisogno
  (`acceptedIngredientIds`), ma il catalogo non ha ancora una gerarchia, quindi oggi ogni riga
  accetta solo il suo ingrediente. Uova intere coprono «tuorlo» e «albume» tramite le
  associazioni prodotto–ingrediente.
- **Conversioni culinarie** (`unit_conversions`): 24 conversioni editoriali specifiche per
  ingrediente con provenienza in `seed-data/unit-conversions.json` (es. cucchiaio d'olio 10 ml,
  spicchio d'aglio, patata media 200 g). Senza conversione la riga resta «unità non convertibile».
- **Acqua del rubinetto** ed energia escluse dal costo, con l'assunzione scritta nel preventivo.
- **Budget**: `strict` viene solo riportato; lo stato è «dentro» o «oltre» solo con un totale
  completo, fresco e non stimato, «oltre» anche quando il solo subtotale idoneo supera già il
  budget, altrimenti «non ancora determinabile» con il motivo. Budget a persona convertito una
  volta; budget zero ammesso.
- **Preventivi**: `POST /quotes` richiede una sessione (creata dal pulsante «Calcola il costo» se
  non c'è ancora), salva input e output immutabili e risponde 201 anche se parziale.
  `QUOTE_RECHECK_MINUTES` ora vale 15 (era 30) per proporre «Aggiorna stima» prima.
- **Eliminazione delle ricette proprie** resta definitiva: i preventivi conservano il loro
  snapshot e il collegamento alla versione diventa `null`. L'archiviazione arriverà con le liste
  della spesa (M4) se servirà.
- **Idempotenza**: gli eventi di inventario usano `operation_id` univoco per dispensa con lock
  sulla dispensa, quindi anche le richieste concorrenti identiche producono un solo effetto
  (AC-34). Le altre scritture usano ancora l'idempotenza generica di M0, che non copre la gara
  tra due richieste contemporanee con la stessa chiave.
- **Card del catalogo**: niente costo per ricetta nell'elenco (servirebbe un preventivo per ogni
  card); il costo è nel dettaglio. Il badge «Costo: non ancora calcolato» è stato tolto. Il costo
  nelle proposte arriva con M4 (vedi sotto: ora c'è, calcolato in blocco).
- **Preferenze del browser**: negozio, dispensa e carta fedeltà scelti sono ricordati in
  `localStorage` (solo id opachi; il server verifica sempre la proprietà).

## Scelte tecniche di M4

- **Un solo motore**: ricerca, stime delle card, liste e consumo usano lo stesso motore dei costi
  di M3 tramite `apps/api/src/pricing/quote-service.ts` (estratto da `routes/quotes.ts`, senza
  copie). La ricerca filtra prima in SQL (visibilità, categoria, occasione, difficoltà, tempo),
  poi carica in blocco righe, prezzi, conversioni e dispensa e valuta ogni candidato in memoria.
- **Stime delle card non salvate**: `/recipe-search` e `/recipe-estimates` non creano preventivi
  (sarebbero centinaia di righe per ogni ricerca). Il preventivo immutabile resta quello del
  dettaglio e della lista. Le card mostrano sempre la «spesa mancante», etichettata.
- **Persone nella ricerca**: le ricette con resa in persone sono valutate alle persone del
  contesto; quelle in pezzi o peso alla resa originale (mai pezzi→persone).
- **Rigorosi e indicativi**: rigorosa = limite di extra rispettato (`extraMax <= limite`) e budget
  «dentro» quando richiesto; indicativa = limite o budget incerti, con l'elenco di cosa non si
  può dimostrare; esclusa = superato. Il budget senza negozio non esclude nulla e la risposta
  dice `budgetUnavailable`.
- **Ordinamento**: lessicografico per modalità come in §13.4 («Dispensa» usa `extraMax`, poi le
  quantità da confermare, poi il costo solo tra totali completi, poi tempo e id); i valori ignoti
  vanno in fondo. «Evita quelle recenti» (cucinate negli ultimi 14 giorni) le sposta in fondo
  senza nasconderle.
- **Sorprendimi e «Altre idee»**: seed per scheda (`sessionStorage`) e cronologia degli ultimi 20
  id proposti tenuti nel browser e mandati come `shuffle.seed` / `exclude`. «Altre idee» segue
  l'ordinamento; «Sorprendimi» estrae a caso tra i compatibili variando la categoria. Quando il
  bacino è esaurito lo diciamo e si può ricominciare.
- **Contesto di «Scopri»**: persone, tempo, budget, limite di extra ed «evita recenti» stanno in
  `localStorage` (filtri generici ripristinabili, §4.2), mai nell'URL; nell'URL ci sono solo i
  preset di `/scegli` (`?preset=svuota-frigo,zero-sbatti`), che non sono dati personali.
  «Svuota frigo» vale «massimo 2 extra» finché non scegli un altro limite; «Zero sbatti» limita
  a 30 minuti senza alzare un limite più stretto già scelto.
- **Liste senza negozio** ammesse: le righe hanno quantità e il motivo «nessun negozio scelto»,
  il totale è assente (non zero).
- **Una riga per riga di acquisto**: le righe della lista nascono dalle righe d'acquisto del
  motore (dopo aggregazione e dispensa), con chiave stabile = id dei fabbisogni coperti; poi le
  righe da completare (q.b., unità non convertibili, prodotto mancante). I fabbisogni coperti
  dalla dispensa sono elencati a parte («Già in dispensa»).
- **Reparti** da una mappa editoriale delle chiavi ingrediente (`packages/domain/src/lists/departments.ts`),
  default «Altro», modificabili riga per riga.
- **Ricalcolo**: l'anteprima è salvata (`list_recalculations`) con versione della lista e della
  dispensa e scade dopo 15 minuti; l'applicazione accetta solo `recalculationId` +
  `expectedVersion`, ripianifica sulle righe attuali (le spunte date nel frattempo restano) e un
  nuovo invio restituisce il risultato già applicato. Dispensa cambiata dopo l'anteprima → 409 e
  nuova anteprima. Le righe spuntate conservano quantità e prezzo osservati: se il fabbisogno
  cresce mostrano «da integrare», se sparisce passano in «già acquistato, non più necessario».
  Spuntare non cambia la versione della lista, così non invalida un'anteprima aperta.
- **Righe eliminabili**: quelle a mano e quelle «non più necessarie». Le righe da ricetta cambiano
  solo cambiando ricette o dosi.
- **Acquisti → dispensa** rimandato: la spunta non aggiunge scorte alla dispensa (eviterebbe il
  doppio conteggio di §15.3 ma richiede un comando esplicito che non c'è ancora).
- **Spunte offline**: restano sulla pagina come «non ancora salvate» e partono al ritorno della
  connessione; niente bozza persistente dopo la chiusura (§15.5).
- **Timer** solo da durate scritte nel testo dei passaggi («per 25 minuti», «25-30 minuti» →
  limite inferiore, «un'ora e mezza») o inserite a mano. Salvati come istante di fine; il suono
  parte solo dopo un gesto (avvio del timer) ed è sempre accompagnato da un avviso visivo.
- **Avanzamento in cucina** per revisione: sul server con una sessione (`cooking_progress`),
  altrimenti nella scheda. Una nuova revisione riparte dal suo primo passo.
- **«Ho cucinato»**: `operationId` per scheda e ricetta (`sessionStorage`), lo stesso consumo
  passa da `applyInventoryEvent` con `cook:<operationId>`, quindi record e scarico avvengono una
  volta sola. Il consumo proposto è la quantità nota disponibile in dispensa; le scorte di
  quantità ignota non sono scalate se non lo chiedi. Togliere un piatto dallo storico non
  rimette gli ingredienti in dispensa.
- **Esportazione** (`/me/export`) include liste (righe e selezioni), storico e avanzamento; la
  cancellazione avviene a cascata con la sessione.

