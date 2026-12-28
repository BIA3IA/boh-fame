# Decisioni e adattamenti

La specifica di riferimento è [`spec.md`](spec.md). Qui si annotano le scelte prese durante
l'implementazione e ogni scostamento, con il motivo.

## Decisioni della proprietaria (16/12/2026)

| Tema | Decisione |
| --- | --- |
| Approccio | Specifica completa, roadmap M0 → M6, una PR per milestone |
| Utenti | Uso privato: la proprietaria e qualche amico. Privacy e permessi restano quelli della specifica |
| Repository | GitHub privato `BIA3IA/boh-fame` |
| Ricette | Da GialloZafferano e altri siti pubblici: ~40 classici scelti dall'agente, importati come privati (vedi [`sources.md`](sources.md)). Dal 18/12/2026 gli import salvati sono pubblici, uno per pagina (vedi «Ricette pubbliche», in fondo) |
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
| barcode-detector / zxing-wasm | 3.2.6 / 3.1.9 | Il lettore dei codici a barre (MIT tutte e due). `zxing-wasm` alla versione che `barcode-detector` porta dentro: lo controlla un test |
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
  GialloZafferano arrivano con l'importazione URL (M2) e restano private. *Dal 18/12/2026 le 18
  ricette esistono solo in sviluppo e nei test, e gli import salvati sono pubblici (vedi «Ricette
  pubbliche», in fondo).*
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
  associazioni prodotto–ingrediente. (Superato il 24/12/2026: «Prodotti trovati da soli, anche al posto di quello che manca».)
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

## Deploy (anticipo di M6) e ruota della fortuna

- **Deploy**: stack Docker Compose unico (`compose.prod.yml`) con Postgres, app, Caddy e backup,
  come in §24.4.
  - L'immagine contiene solo i bundle esbuild (`server.js`, `migrate.js`, `seed.js`), il sito
    compilato e le dipendenze di produzione dell'API (`pnpm deploy --prod`, circa 28 MB di
    `node_modules`). Niente tsx né sorgenti TypeScript.
  - A ogni avvio il container applica le migrazioni e riallinea il seed del catalogo, che è
    idempotente (`SEED_ON_START=true`). I dati demo entrano solo con `DEMO_MODE=true`.
  - Il seed e le migrazioni bundlati leggono i file da `BOHFAME_SEED_DATA_DIR` e
    `BOHFAME_MIGRATIONS_DIR`. In sviluppo valgono i percorsi del pacchetto `db`.
- **Backup**: un servizio `backup` esegue un `pg_dump` (formato custom) ogni notte in `./backups`,
  con una conservazione di `BACKUP_KEEP_DAYS` giorni. La copia fuori dal VPS resta a carico della
  proprietaria (§24.6) ed è documentata in `docs/deploy.md`, insieme a ripristino e prova di
  ripristino.
- **Ruota della fortuna** (richiesta della proprietaria, oltre la specifica):
  - Ogni partecipante sceglie un piatto e la ruota decide.
  - L'estrazione avviene una sola volta sul server, con `pickWheelIndex` e una sorgente casuale
    iniettata. Ogni browser anima la stessa ruota verso lo stesso spicchio
    (`wheelTargetRotation`), con un punto d'arrivo deterministico per estrazione.
  - Con movimento ridotto la ruota si ferma subito.
  - Il vincitore viene annunciato in una regione `aria-live`, e l'elenco completo dei piatti è
    sempre leggibile anche senza guardare la ruota.


## Accesso con Google e import da TikTok (17/12/2026)

Richiesta R2 FR-24 (accesso facoltativo) e import dei video TikTok, sul ramo `feat/auth-tiktok`.

### Accesso con Google

- **OIDC lato server** (codice + PKCE S256 + `state` + `nonce`), `jose` per verificare l'ID token
  contro il JWKS di Google: firma RS256, `iss`, `aud`, scadenza (tolleranza 60 s), `azp` se ci
  sono più audience, `nonce`, `email_verified`. Dalla risposta del token endpoint si legge solo
  `id_token`; access e refresh token non vengono né letti né salvati. Ambiti: `openid email`.
- **Tentativo legato al browser**: `/auth/google/start` crea un tentativo (stato, nonce,
  verificatore PKCE, pagina di ritorno) valido 10 minuti e monouso, la cui chiave è l'hash di un
  cookie `HttpOnly` (`bohfame_login`, `__Host-bohfame-login` su https). Il callback lo consuma
  subito: una risposta di Google aperta in un altro browser (login CSRF) o ripetuta non vale.
  `returnTo` accetta solo percorsi locali.
- **Esiti senza pagine API**: il callback reindirizza sempre al sito con `?accesso=<esito>`
  (`ok`, `annullato`, `scaduto`, `non-verificato`, `non-ammesso`, `non-configurato`, `errore`);
  il sito lo traduce in italiano e lo toglie dall'indirizzo. I log riportano solo l'esito, mai
  email, `sub`, codici o token.
- **Ospite → account**: se l'identità è nuova, il principal ospite diventa `account` e tiene
  tutti i dati. Se l'identità appartiene già a un altro account, si entra in quello e i dati
  dell'ospite vi confluiscono **in una transazione**, poi l'ospite viene cancellato. La fusione
  scopre le chiavi esterne verso `principals` e `recipes` dal catalogo di PostgreSQL, così le
  tabelle delle milestone successive seguono da sole. Conflitti sui vincoli unici: preferiti e
  alias doppi si uniscono; la stessa ricetta importata due volte (stesso URL canonico o stessa
  coppia fonte/id esterno) diventa una sola con tutte le versioni; vincono le preferenze
  dell'account. Un conflitto non previsto annulla la transazione invece di perdere dati.
- **Rotazione della sessione**: a ogni accesso la sessione corrente viene revocata e ne nasce
  una nuova; vale anche entrando in un account già esistente.
- **Politica di conservazione**: un account non scade dopo 90 giorni come l'ospite. Resta finché
  viene usato: `principals.expires_at` = ultimo uso + `ACCOUNT_IDLE_DAYS` (default 730); ogni
  browser resta collegato per `SESSION_IDLE_DAYS` (90) dall'ultima visita. La pulizia
  periodica dei principal scaduti è arrivata con M6 (vedi «M6», conservazione).
- **Elenco ammessi** (`AUTH_ALLOWED_EMAILS`) controllato a ogni accesso, non solo al primo.
  Un indirizzo tolto non chiude le sessioni già aperte (si chiudono con «Esci» o con la
  scadenza); se servirà, la revoca immediata è una piccola aggiunta.
- **Logout**: `POST /auth/logout`, con il controllo di origine come ogni scrittura; chiude solo
  la sessione di questo browser. `DELETE /me/data` cancella account e identità (cascata).
- **Senza configurazione** (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` assenti; vanno impostate
  insieme) `/meta` dice `auth.google: false`, il sito lo spiega e `/start` risponde
  `non-configurato`.
- **Provider finto solo per i test**: `GOOGLE_OIDC_TEST_ISSUER` punta a
  `tests/e2e/fake-oidc.mjs`; in produzione la configurazione la rifiuta.
- **Limite di frequenza su `/auth/google/start`**: ogni chiamata scrive una riga che scade in 10
  minuti (le scadute si cancellano alla chiamata successiva e nella pulizia giornaliera). Dal M6
  `/start` e il callback hanno il loro limite (vedi «M6», limiti).

### Import da TikTok

- **Solo oEmbed pubblico**, nessuna pagina, video o immagine scaricati (evidenza in
  `docs/sources.md#tiktok`). La miniatura si mostra solo nella revisione, dal CDN di TikTok, e
  non si salva: è un link firmato che scade.
- **Lettore euristico della didascalia** in `packages/domain/src/caption.ts`: funzione pura,
  emoji come elenchi, numeri a tasto (1️⃣), intestazioni «Ingredienti»/«Procedimento» anche in
  linea, dosi, tempi, sottosezioni, «Farina: 250 g» riordinato in «250 g farina». Non inventa:
  quello che non trova resta vuoto con una nota.
- **Bozza M2 normale** (`DraftOrigin` permette messaggi diversi da quelli JSON-LD); attribuzione
  `{ sourceKey: "tiktok", author: "@utente", url }` e provenienza `tiktok-oembed`. Lo stesso
  video non crea doppioni (URL canonico `https://www.tiktok.com/@utente/video/<id>`).
- **AI facoltativa e spenta** (*superata il 22/12/2026: ognuno usa la sua chiave, vedi «Chiavi AI
  personali per TikTok»*): serve `ANTHROPIC_API_KEY` **e** `sendToAIAllowed` sulla fonte.
  Si usa solo se la lettura euristica trova meno di 2 ingredienti in una didascalia di almeno 40
  caratteri utili. Modello `claude-opus-5-5` con output strutturato (schema Zod), effort `low`,
  fallback lato server in caso di rifiuto, 1 nuovo tentativo, 45 s. Al modello va solo la
  didascalia (max 4000 caratteri) dentro un tag, con l'istruzione di trattarla come dato e di
  non inventare. La risposta passa dal contratto `CaptionRecipeExtraction`; rifiuto, troncamento,
  errore o risposta non valida → si torna alla lettura euristica. Nei test il modello è finto.

### Versioni aggiunte

| Pacchetto | Versione | Note |
| --- | --- | --- |
| jose | 6.2.19 | Verifica JWT/JWKS; fuori dalla finestra di età minima di pnpm |
| @anthropic-ai/sdk | 1.20.0 | Dal 22/12/2026 con la chiave AI di chi importa da TikTok; importato comunque dal runtime |
| @opentelemetry/api | 1.10.0 | Dipendenza di `packages/db`: l'SDK Anthropic la porta come peer di drizzle-orm, che altrimenti si risolveva in due varianti con tipi `SQL` incompatibili |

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
  bacino è esaurito lo diciamo e si può ricominciare. *Superato il 18/12/2026: vedi «Sorprendimi
  personale e senza fine».*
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

## M6: prezzi automatici, limiti, conservazione, operatività (17/12/2026)

Sul ramo `feat/m6-ops`, migrazione `0005_m6_ops`. Esito: **variante «prezzi manuali»**.
L'adapter Open Prices c'è ed è provato, ma la fonte non supera il gate §11.8 nelle zone pilota
(numeri in `docs/sources.md` (sezione «open-prices»)): resta `evaluating` con l'aggiornamento spento.

### Open Prices e aggiornamento dei prezzi

- **Contratto §20.8 rivisto**: `PriceProvider` ha `listContexts(area)` e
  `observations(locationExternalId, productCodes, sinceDate)`; i risultati possono portare un
  `failure` classificato (`temporary`, `rate_limited` con `retryAfterSeconds`, `blocked`,
  `incompatible`). L'adapter demo risponde `unsupported` a entrambi.
- **Tre interruttori, tutti necessari**: `PROVIDER_REFRESH_ENABLED=true` (ambiente),
  `policy.refresh.enabled = true` nel registro in codice (il seed lo riapplica, quindi serve un
  commit con le evidenze) e stato `enabled` nel database. Il seed non tocca mai lo stato dei
  provider di prezzi: è l'interruttore d'emergenza dell'operatore (`ops.js provider-status`),
  ricontrollato all'inizio di ogni job, così anche i job già in coda si fermano. Un `401`/`403`
  o una risposta incomprensibile mette la fonte in `degraded` da sola.
- **Job**: lo scheduler (all'avvio e ogni 10 minuti) accoda per ogni zona un job
  `price_refresh.area` al giorno (dalle 05:00 di Roma più uno sfasamento fino a 1 h, chiave
  `price-refresh-area:<fonte>:<zona>:<giorno>`); questo crea o aggiorna i negozi e accoda un
  `price_refresh.place` per negozio (chiave con giorno e versione degli abbinamenti approvati).
  Lo scheduler non riaccoda se esiste un job con la stessa chiave in **qualunque** stato: l'indice
  unico della coda vale solo per i job in attesa o in corso.
- **Gentilezza**: limitatore per fonte (10 richieste al minuto; oltre, il job è rimandato
  senza consumare tentativi), `Retry-After` rispettato (minimo 30 s), backoff con jitter dei
  job, User-Agent generico senza dati personali, timeout 15 s anche di inattività del socket
  (il client sicuro aveva 5 s fissi: la prima richiesta non in cache di Open Prices ne impiega 7).
- **Dati**: contesti e osservazioni hanno `external_id` con indice unico per provider (doppioni
  impossibili anche rieseguendo); le osservazioni hanno `provenance` (jsonb) e `source_url`. La
  data di Open Prices è senza ora: precisione «giorno», vale dall'inizio del giorno a Roma.
  Finestra di 30 giorni. Si scartano i prezzi ambigui (al chilo, senza prezzo pieno,
  «in scadenza», usato, altre valute…); uno sconto diventa un'offerta `modeled: false` sopra il
  prezzo pieno.
- **Prodotto ↔ ingrediente solo da revisione**: nuova tabella `provider_product_mappings`
  (fonte, GTIN, ingrediente, stato `candidate`/`approved`/`rejected`, confezione, nota). Il file
  `packages/db/seed-data/provider-mappings/open-prices.json` è la revisione; il seed lo applica e
  porta a `rejected` i codici tolti. Solo gli `approved` diventano corrispondenze pubbliche usate
  dal motore; una revisione che toglie un codice rimuove anche la sua corrispondenza.
- **Attribuzione**: `PriceObservation.attribution` e `PurchaseLine.attribution` (contratti) con
  nome, licenza e link; il sito la mostra accanto alla data nel costo e nel negozio.
  `toObservation(o, providerKeys)` ora
  riceve le chiavi dei provider per decidere l'attribuzione.
- **Colonne nuove su `price_providers`**: `last_failure_at` e `last_error` (solo il codice
  classificato, mai URL o risposte).

### Limiti contro gli abusi (§23.6)

Contatori in memoria a finestra fissa, uno per processo (un solo processo `app` in produzione;
con più repliche servirebbe un archivio condiviso). Chiave: il principal della sessione; senza
sessione l'indirizzo del client. `X-Forwarded-For` (ultimo valore, quello scritto da Caddy) si
usa solo con `TRUST_PROXY=true`. Superato il limite: `429` `RATE_LIMITED`, `retryable: true`,
`Retry-After` in secondi e messaggio in italiano. `RATE_LIMIT_ENABLED=false` li spegne.
Il limite delle sessioni ospite si legge da `GUEST_SESSIONS_PER_HOUR` (30 di default, come nella
tabella): solo la suite e2e lo alza, perché ogni test parte come un ospite nuovo da 127.0.0.1
(20/12/2026).

| Azione | Limite | Nota |
| --- | --- | --- |
| Ogni scrittura API (POST/PUT/PATCH/DELETE) | 120/minuto | per principal, o per indirizzo |
| Nuove sessioni ospite | 30/ora per indirizzo | solo richieste senza sessione |
| `/auth/oidc/start` e callback (erano `/auth/google/…`) | 20 ogni 10 minuti | |
| Link da importare | **100/ora** per principal | spec: 40/ora |
| Preventivi | 60/minuto per principal | come la spec |
| Unire i propri alimenti: anteprime, unioni, annullamenti | 120 ogni 10 minuti per persona | un'anteprima fa tutto il lavoro dell'unione (25/12/2026) |

- **Scostamento import**: la selezione consigliata di GialloZafferano è di 41 link e un
  utente deve poterla importare tutta in una volta; 100/ora ne lascia spazio per un secondo
  tentativo. Resta il limite di 20 link per richiesta (M2). Ogni link conta una volta; la
  ripetizione idempotente di una richiesta non conta di nuovo.
- **Non limitati a parte**: le letture (ricerca compresa, spec 60/minuto). Per un sito privato
  con pochi utenti le letture costano poco; si aggiunge se i log lo richiedono. Stanze e voti
  non esistono ancora (M5).
- I test d'integrazione mandano un `X-Forwarded-For` diverso per ogni client finto (il test
  harness imposta `TRUST_PROXY=true`), così i limiti per indirizzo non si sommano tra test.

### Conservazione (§23.7)

Job `maintenance.retention` ogni giorno dalle 03:30 di Roma (chiave `retention:<giorno>`),
cancellazioni a lotti (`ctid`, 500 righe; 100 per gli account), idempotente, log con soli
conteggi (`"msg":"retention"`). `RETENTION_ENABLED=false` lo spegne; `ops.js retention` lo
esegue subito.

- **Ospiti**: cancellati se `expires_at` è passato **e** l'ultima attività è più vecchia di
  `SESSION_IDLE_DAYS`. **Account**: lo stesso con `ACCOUNT_IDLE_DAYS` (730). Non si cancella mai
  prima della scadenza promessa; gli operatori non si cancellano mai. Tutti i dati collegati
  vanno via con la cascata.
- Sessioni scadute o revocate da più di un giorno, tentativi di accesso e record di
  idempotenza scaduti.
- Job finiti, falliti o annullati da più di 7 giorni.
- **Bozze d'importazione**: quelle salvate o scartate dopo 7 giorni (contengono il payload
  grezzo: limite della spec); quelle **mai riviste dopo 30 giorni** (scostamento: un ospite non
  deve perdere in una settimana una bozza che non ha ancora guardato). Lotti d'importazione dopo
  30 giorni, se non hanno elementi in coda o in corso.
- **Preventivi non collegati** dopo 30 giorni. «Non collegato» si scopre dal catalogo di
  PostgreSQL: un preventivo a cui punta una qualunque chiave esterna (tranne i propri
  `quote_links`) resta, così le liste della spesa di M4 lo conservano senza toccare questo job.
- **Log tecnici**: `compose.prod.yml` limita i log di ogni servizio a 5 file da 10 MB (driver
  `local`): un limite di spazio, non di giorni; con il traffico previsto copre ben più di 14
  giorni, che è un'approssimazione accettata della spec.
- **Backup**: conservano i dati cancellati fino a `BACKUP_KEEP_DAYS` (14). Dopo un ripristino
  si esegue subito `ops.js retention` (scritto in `docs/deploy.md`); non teniamo un registro
  delle cancellazioni da riapplicare.

### Operatività

- `/health` invariato (solo processo). Nuovo `/health/ready` (alias `/ready`): interroga il
  database entro 2 s, `503` `not_ready` se non risponde; mai fonti esterne.
- Ogni job scrive una riga strutturata `"msg":"job"` (id, tipo, tentativo, esito, durata,
  codice d'errore), `warn` per fallimenti e ultimi tentativi; refresh e pulizia aggiungono le
  loro righe con soli conteggi.
- **Comandi operatore** (§22.6) in `apps/api/src/cli/ops.ts`, bundlati come `dist/ops.js`:
  `providers`, `provider-status`, `refresh`, `coverage`, `failed-jobs`, `retry-job`,
  `retention`. Non c'è un pannello web per l'operatore: per pochi utenti basta la riga di
  comando nel container.
- Un unico worker (`createJobRuntime`) esegue importazioni, aggiornamento prezzi e pulizia.

### Pacchetto del sito

Le 14 pagine non di primo piano sono caricate con `React.lazy` (helper in `router.tsx`, con
`<Loading />` come attesa); shell, home, «in arrivo» e 404 restano nel pacchetto principale,
che passa da circa 625 kB a **381 kB** (120 kB gzip). `AccountUI` importa i tipi dei contratti
solo come tipi e controlla gli esiti di accesso con `Object.hasOwn`, così Zod non finisce nella
shell. Nuove pagine (M4, M5) vanno aggiunte nello stesso modo.

## Revisione finale di sicurezza e correttezza (17/12/2026)

- **Password del database in produzione**: non sta più dentro `DATABASE_URL`, passa come
  `PGPASSWORD`. Una password generata con `/`, `+` o `=` rendeva l'URL non valido e l'app non
  partiva. La guida suggerisce `openssl rand -hex 32`.
- **Log**: degli errori del database si registrano solo nome, codice, vincolo e tabella, mai il
  messaggio con i parametri, che può contenere email, nomi o note.
  - Caddy non scrive nel log di accesso i parametri `code` e `state` del ritorno da Google, né le
    ricerche `q`.
- **Esportazione dei dati**: include il contenuto di ogni dispensa, non solo il nome.
- **Deploy senza pagine rotte**:
  - un file `/assets/*` mancante risponde 404 invece della pagina HTML;
  - l'HTML non va in cache;
  - se dopo un aggiornamento una parte del sito non si carica, la pagina si ricarica da sola, al
    massimo una volta al minuto.
- **Licenza ODbL**: le righe delle liste della spesa e il testo copiato della lista citano fonte e
  licenza dei prezzi di Open Prices, come i preventivi.
- **Punti aperti** (decisioni della proprietaria, non difetti):
  - i backup in `./backups` sono leggibili da tutti gli utenti del VPS: restringerli richiede di
    scegliere chi li copia fuori;
  - due host GialloZafferano con lo stesso id esterno fanno fallire il salvataggio dell'import:
    è un caso raro;
  - il totale della lista conta anche le righe già spuntate;
  - le anteprime di ricalcolo delle liste si cancellano solo con l'account.


## Scelte tecniche di M5 (stanze di gruppo e ruota della fortuna)

Migrazione unica `0006_rooms`: `rooms`, `room_invites`, `room_members`, `room_shared_items`,
`room_recipe_shares`, `rounds`, `round_members`, `round_candidates`, `votes`, `wheel_picks`,
`wheel_draws` e `shopping_lists.room_id`. Logica pura in `packages/domain/src/rooms/`
(risultati, quorum congelato, spareggio, vincoli; fixture F), API in `apps/api/src/routes/rooms.ts`
con servizio e vista in `apps/api/src/rooms/`, pagine in `apps/web/src/features/rooms/`.

- **Inviti**: 24 byte casuali in base64url (192 bit); il server salva solo lo SHA-256. Il link è
  `/invito#<token>`: il token sta nel frammento, quindi non arriva mai al server nelle richieste di
  pagina né nei log, e la pagina lo toglie subito dalla barra degli indirizzi (resta nella scheda
  in `sessionStorage` finché non si entra). Le rotte sono `POST /rooms/invite-preview` e
  `POST /rooms/join` (il token da solo identifica la stanza) invece di `/rooms/:id/join` della
  spec; `/invito/:roomId` resta come alias. Il «codice» dell'invito è lo stesso token, incollabile
  in `/gruppi`; niente QR in R1 (nessuna libreria).
- **Il link esiste solo nel browser dell'host** (`localStorage`), perché il server non conosce il
  token in chiaro. Da un altro dispositivo l'host ne crea uno nuovo, che sostituisce il vecchio.
  Ripetere la creazione con la stessa Idempotency-Key restituisce la stessa stanza con un token
  nuovo (il vecchio è revocato).
- **Ruoli**: chi crea è host; chi entra con l'invito è sempre `member`, mai promosso. Togliere
  qualcuno lo segna `removed` e non può rientrare con lo stesso invito; chi esce (`left`) può
  rientrare. L'host che esce chiude la stanza (§14.2): non c'è passaggio di ruolo in R1.
- **Vincoli della stanza**: in R1 sono tutti rigidi e scritti esplicitamente all'ingresso o in
  «Per te» (dieta vegetariana/vegana, ingredienti esclusi), perché non esistono ancora preferenze
  personali da copiare. Il controllo della dieta è editoriale per reparto (carne e pesce non sono
  vegetariani; latticini, uova e miele non sono vegani, lievito escluso). Ingredienti non
  riconosciuti o facoltativi che violano un vincolo rendono la ricetta «da verificare», non
  compatibile. Gli altri vedono solo l'unione dei vincoli (all'host), mai chi ha messo cosa.
- **Disponibilità condivisa**: copia esplicita di righe scelte della propria dispensa
  (`room_shared_items`) invece di `room_pantry_snapshots`; nessuna dispensa viene letta senza
  quella scelta. Gli altri vedono ingredienti aggregati senza nomi. Le copie entrano nel round
  successivo: il round congela le sue.
- **Round**: congela membri attivi, vincoli aggregati, impostazioni, disponibilità condivisa,
  candidati (1–12; sotto 3 l'interfaccia lo sconsiglia) e un preventivo per candidato calcolato
  come host con la disponibilità condivisa. Chi entra durante il voto aspetta il round dopo.
  Invalidano il round: cambio di impostazioni o di modo, vincoli di un membro incluso diversi da
  quelli congelati, uscita di un votante (il quorum non si completerebbe più).
- **Voti**: un record per membro e candidato con la sua versione (`expectedVoteVersion`, 0 per il
  primo); lo stesso valore ripetuto restituisce il voto esistente, una versione vecchia dà 409. I
  voti non cambiano la versione della stanza. Gli esiti si calcolano sul server
  (`RESULT_RULES_VERSION = 1`); l'interfaccia mostra la classifica solo quando hanno votato tutti
  (prima nessun piatto è sceglibile e una classifica parziale influenzerebbe gli altri).
- **Scelta finale**: solo l'host, solo esiti «unanime» o «compromesso», con il `quoteId` del
  candidato. Il server ricalcola nel contesto congelato: se cambia il rispetto del budget → 409
  `QUOTE_CHANGED` con `requiresNewRound`; se cambia solo il totale → nuovo preventivo salvato e
  409 `QUOTE_CHANGED` con i dettagli, e la scelta si conferma con il nuovo `quoteId`.
- **Versione della stanza e azioni dell'host**: la versione sale anche quando qualcuno entra,
  sceglie un piatto o condivide, il che non dice niente su cosa ha deciso l'host. Per avviare un
  round, scegliere o salvare le impostazioni il sito riprova una volta con la versione indicata
  dal 409; gli altri conflitti (stanza chiusa, round sparito, voto vecchio) restano errori.
- **Lista condivisa**: una per stanza, di proprietà dell'host, nascosta da `/liste`. Nasce con la
  scelta (o con «Aggiungi alla lista» del vincitore della ruota) e si ripianifica in modo
  additivo, senza anteprima. Tutti spuntano, aggiungono righe e scrivono note o prezzo pagato;
  reparti e righe da togliere restano all'host (403 per gli altri). Ogni riga ha la sua versione
  (409 «Qualcuno ha appena cambiato questa riga…»). Chiunque può copiarla tra le proprie liste
  (la spec dice l'host); le ricette non visibili a chi copia perdono il collegamento. Il
  ricalcolo delle dosi della lista di stanza è rimandato.
- **Sincronizzazione** a polling (TanStack Query): stanza ogni 3 s e lista ogni 4 s, solo con la
  scheda visibile, con ritardo crescente fino a 30 s dopo errori e stop su stanza chiusa o
  scaduta. `GET /rooms/:id` ha un ETag sul corpo: una stanza ferma risponde 304. Niente websocket.
- **Scadenza** derivata da `expires_at` (`ROOM_TTL_HOURS`, default 72): la stanza scaduta o
  chiusa resta leggibile, ogni scrittura risponde 410. La cancellazione delle stanze scadute
  spetta al job di pulizia di M6.
- **Ruota della fortuna** come modo della stanza: ogni membro mette un solo piatto (ricetta
  visibile o condivisa, oppure testo fino a 80 caratteri; una ricetta privata scelta viene
  condivisa nella stanza). Gira solo l'host, con almeno due piatti e la conferma se manca
  qualcuno. Il server estrae una volta (`pickWheelIndex` con `crypto.randomInt`), salva voci e
  indice, e `expectedDraws` rende innocui doppio tocco e ripetizioni. «Rigira» è una nuova
  estrazione, visibile nello storico «I giri» (ultime 20, dalla più recente). Chi apre la pagina
  dopo un'estrazione vede il risultato senza animazione. I nomi accanto ai piatti sono visibili a
  tutti (è il gioco). Un vincitore scritto a mano non va in lista.
- **Ordine dei membri** stabile ovunque (elenco, avanzamento, spicchi): host, poi ordine di
  ingresso.
- **Esportazione**: `/me/export` include le proprie partecipazioni (nome, vincoli, ingredienti
  condivisi, voti, piatto della ruota), mai nomi o voti degli altri. Cancellare i dati cancella le
  partecipazioni e le stanze create (a cascata).
- **Unione ospite → account**: se ospite e account sono nella stessa stanza resta una sola
  partecipazione (quella dell'host se uno dei due lo è), poi le altre passano all'account.
- **Rimandati**: «sorteggia tra i pari merito» (§14.5), QR dell'invito, passaggio del ruolo di
  host, anteprima e ricalcolo delle dosi della lista di stanza, limiti di frequenza su
  `invite-preview` e `join` (li aggiunge M6 con gli altri rate limit).

## Rifinitura grafica (17/12/2026)

Viola come colore del marchio, arancione per l'azione principale di ogni schermata.

- **Font**: sempre e solo font di sistema (§6.1), ma con i nomi espliciti prima di `system-ui`
  (`-apple-system`, `Segoe UI`, `Roboto`, `Noto Sans`…). Su alcuni Linux `system-ui` sceglieva un
  font cinese senza grassetto e i titoli uscivano sottili.
- **Arancione pieno**: nuovo token `--accent-fill` / `--on-accent-fill` per i pulsanti arancioni
  (testo scuro su arancione chiaro in entrambi i temi), verificato in `contrast.test.ts`. `--accent`
  resta il colore del testo in evidenza; nel tema chiaro passa da `#a8461a` a `#b4481a`, sempre AA.
- **Immagini delle ricette**: senza foto utilizzabile mostriamo un segnaposto per categoria (emoji
  su sfondo viola/arancione), mai un'immagine generata del piatto.
- **Icona e manifest**: logo (una ciotola con un punto di domanda al posto del vapore) in SVG,
  PNG 192/512 e `apple-touch-icon` generati dallo stesso SVG; `manifest.webmanifest` con
  `display: standalone` e `theme-color` per tema.
- **Lista della spesa**: «Rinomina», «Archivia» ed «Elimina» stanno sotto «Gestisci lista»; «Copia
  testo» e «Stampa» restano visibili.

## Seconda rifinitura: «melanzana e zucca», niente estetica generica (17/12/2026)

La proprietaria ha chiesto un'interfaccia più bella che non sembri fatta con l'AI. Regole e fonti
sono in `docs/design.md`. Cosa cambia rispetto alla specifica e alla rifinitura precedente:

- **Palette (§6.1, valori iniziali)**: `--primary` passa da `#B99AF5` (lavanda che tende al blu, il
  colore tipico delle interfacce generate) a un viola melanzana che tende al rosso: `#DCAAEA` nel
  tema scuro, `#6E2A82` nel chiaro. Fondi e superfici prendono una punta di melanzana; nuovi token
  `--brand`, `--on-brand` e `--on-brand-muted` per i blocchi melanzana, più la classe
  `.brand-surface`, che rimappa i token dentro quei blocchi. Tutte le coppie sono in
  `contrast.test.ts`.
- **Font (§6.1: «stack di sistema, senza dipendenza obbligatoria da un servizio esterno»)**: per i
  titoli usiamo Bricolage Grotesque (OFL), incluso nel bundle con `@fontsource-variable`. Nessun
  servizio esterno, quindi lo spirito della regola resta. Il testo corrente resta sullo stack di
  sistema.
- **Raggi (§6.1: 12–20 px)**: i controlli passano a 10 px (`--radius-control`), così pulsanti e
  schede hanno raggi diversi. Schede 16 px, dialoghi 20 px.
- **Niente sfumature e niente aloni**: tolti dai pulsanti, dalle schede, dal titolo della home e
  dal logo. Tolto anche il vetro smerigliato da intestazione e barra in basso, ora opache.
- **Icone**: Lucide (`lucide-react`, MIT) al posto delle icone disegnate a mano e delle emoji. Il
  segnaposto delle ricette senza foto diventa una piastrella piatta con l'icona della categoria.
  Gli antipasti usano una spiga e i secondi le posate: un prosciutto o una coscia di pollo
  avrebbero suggerito carne anche per piatti vegetariani.
- **Home**: un solo pulsante arancione. Le scorciatoie sono righe di una lista, non sette schede
  uguali. Il gioco di gruppo (voto e ruota) ha un blocco melanzana a parte: su desktop sta a
  destra del titolo, con le scorciatoie sotto. Tolta la ciotola illuminata dell'hero.
- **Pagina corrente**: segnata da una lineetta arancione (sotto il link su desktop, sopra l'icona
  su telefono) invece che da una pillola colorata.
- **Ruota**: spicchi in quattro colori piatti della palette (melanzana chiaro, zucca, zucca
  chiaro, melanzana tenue). Il vincitore compare in un blocco melanzana.
- **Proposte**: i tre «Questa» sono pulsanti a contorno arancione, perché tre pulsanti arancioni
  pieni nella stessa vista si contendono l'attenzione. Senza foto, la fascia del segnaposto è più
  bassa (4:1).

## Produzione su Drago Nero (18/12/2026)

- **Dove**: il sito gira su Drago Nero, la macchina Oracle (arm64) di Bianca, su `bohfame.bia3ia.com`,
  invece che su un VPS a parte. Lo stack è quello di `compose.prod.yml` senza Caddy (l'HTTPS lo fa
  nginx della macchina) e senza il servizio `backup` (il `pg_dump` notturno lo fa la macchina, che
  poi lo copia fuori sede con restic). `compose.prod.yml` resta per chi vuole un VPS.
- **Deploy**: GitHub Actions costruisce l'immagine e la manda via SSH; la macchina non costruisce
  niente, perché ha poca memoria ed è condivisa con gli agenti. Lo stage di build del `Dockerfile`
  gira sulla piattaforma del runner (`--platform=$BUILDPLATFORM`): produce solo JavaScript e
  dipendenze senza codice nativo, quindi l'immagine arm64 si fa su un runner amd64 senza
  emulazione. Se in futuro l'API prende una dipendenza nativa, questo va rivisto.
- **Ritorno indietro**: se la nuova versione non diventa sana entro 5 minuti, la macchina rimette
  la precedente. Non annulla le migrazioni già applicate.

## Home più calma e controlli nostri (18/12/2026)

- **Home**: tolti il blocco «Per stasera» e il secondo pulsante «Mostra le tre proposte». Il
  contesto si imposta in «Boh, scegli tu» (`/scegli`, «Cambia filtri»), dove serve: la spec chiede
  di non obbligare a compilare campi prima delle idee (§4.2) e la home ora non chiede niente.
  Restano il titolo con l'unico pulsante arancione, le scorciatoie come chip sotto il pulsante,
  «Riprendi» in una riga quando c'è qualcosa e la fascia melanzana per il gioco di gruppo.
  «Boh, scegli tu» non compare come chip: è il pulsante principale stesso, che apre la pagina con
  quel nome.
- **Le ricette di oggi**: accanto al titolo la ricetta del giorno, sotto un carousel con altre otto.
  Le sceglie il browser dal catalogo pubblico (solo ricette pubbliche e pronte) con un mescolamento
  che dipende dalla data di Roma: cambiano ogni giorno e sono le stesse per tutti, senza dati
  personali e senza lavoro sul server. Oggi nessuna ricetta del catalogo ha una foto, quindi si
  vedono le piastrelle per categoria; quando arriveranno foto con i diritti giusti (§6.1) le schede
  le mostrano senza altre modifiche.
- **Niente controlli di sistema**: select, date, checkbox e radio del browser cambiano aspetto da
  un sistema all'altro e non seguono i nostri token. Select e date usano `components/ui/Select.tsx`
  e `components/ui/DateField.tsx`, costruiti su React Aria Components (Adobe, Apache-2.0), che dà
  tastiera, ricerca per lettere, lettori di schermo e date in italiano senza scriverle a mano.
  Checkbox e radio sono disegnati in `styles/base.css` (con `:where()`, così un modulo può ancora
  ridimensionarli o nasconderli dietro un'etichetta). Costo: circa 100 kB gzip di JavaScript in
  più, in pezzi separati che la home non carica; li caricano le pagine con un modulo, compresi
  «Boh, scegli tu» (il modulo dei filtri) e il dettaglio di ogni ricetta (il pannello dei costi).
- **Raggi per ruolo**: tolto `--radius-s` (12 px) e i valori sparsi (6, 8, 9, 14 px). Restano
  `--radius-inner` (6 px, dentro un controllo), `--radius-control` (10 px), `--radius-m` (16 px),
  `--radius-l` (20 px) e `--radius-pill`. I campi di testo erano a 12 px e i pulsanti a 10: ora sono
  uguali. I badge di stato diventano a pillola, come già diceva `docs/design.md`. Il focus non
  cambia più il raggio dell'elemento.
- **Logo**: un fumetto color crema con dentro una pentola melanzana e un punto di domanda zucca,
  la domanda a cui risponde il sito. Sostituisce la ciotola con il vapore a punto di domanda, che
  non piaceva alla proprietaria. Scelto tra quattro varianti (cucchiaio, pentola, carota, fumetto
  arancione): la pentola si legge come «cucina» anche a 16 px. Stesso disegno in
  `components/ui/Logo.tsx`, `public/favicon.svg`, `public/icon.svg` e nelle icone PNG.

## Accesso con PocketID (18/12/2026)

La spec (§17.1) lascia scegliere il provider al momento dell'implementazione: era Google (vedi
«Accesso con Google e import da TikTok»). Ora l'unico provider è **PocketID**, e Google è tolto del
tutto.

- **Perché**: la proprietaria vuole un solo accesso, suo e self-hosted, con le passkey e senza
  password, e account solo per le persone che invita lei. Con Google chiunque avesse un account
  Google arrivava alla schermata di consenso, la lista degli ammessi andava tenuta in due posti
  (utenti di prova e `AUTH_ALLOWED_EMAILS`) e ogni accesso passava da un servizio esterno. PocketID
  crea gli utenti solo su invito e limita ogni client a dei gruppi. L'istanza è
  `https://auth.tommasomorganti.com` (18/12/2026), già ospitata fuori da Drago Nero: sulla
  macchina non gira niente di PocketID, e qui viene tutto dalla configurazione. Essendo
  un'istanza condivisa, chi entra lo decide il gruppo scelto nella scheda Access del client,
  mai «All Users».
- **Configurazione**: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (tutte o nessuna;
  nessuna = solo ospiti, come prima) e `OIDC_NAME` facoltativa (default «PocketID», il nome sul
  pulsante). Via `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` e `GOOGLE_OIDC_TEST_ISSUER`: i test
  puntano `OIDC_ISSUER` al provider finto. `http://` è accettato solo fuori produzione.
- **Discovery**: gli indirizzi (autorizzazione, token, JWKS) vengono da
  `<issuer>/.well-known/openid-configuration`, letto al primo accesso con un timeout di 10 s e
  tenuto in memoria. Un errore non resta in memoria (il successivo riprova, l'avvio non dipende da
  PocketID). Il campo `issuer` del documento deve essere identico a `OIDC_ISSUER`, e in produzione
  gli indirizzi devono essere `https://`. Il client resta generico: niente di specifico di PocketID.
- **Firma dell'ID token**: solo algoritmi asimmetrici. PocketID firma con RS256 di default e può
  usare, per client o dopo una rotazione della chiave, PS256, ES256, ES384, ML-DSA-65 e ML-DSA-87
  (il suo documento di discovery li elenca tutti); accettiamo questi più il resto delle stesse
  famiglie (RS384, RS512, PS384, PS512, ES512, EdDSA anche come `Ed25519`, ML-DSA-44), che jose
  6 e Node 26 verificano. Mai `none` né HS*, che si firmerebbero con il segreto del client. Restano i controlli di prima: `iss`,
  `aud`, scadenza, `azp`, `nonce`.
- **Email**: PocketID mette `email` ed `email_verified` solo se l'utente ha un indirizzo, ed
  `email_verified` è `false` finché l'amministratore non lo verifica (o non accende «Emails
  verified by default»). Quindi l'email si conserva solo se verificata, altrimenti `null`, e serve
  solo quando c'è `AUTH_ALLOWED_EMAILS`: con l'elenco, senza email verificata l'esito è
  `non-verificato`; senza elenco si entra lo stesso, perché chi entra lo decide già PocketID.
  `sub` resta obbligatorio. L'elenco non basta da solo: in PocketID ognuno può di solito
  cambiare la propria email, e con «Emails verified by default» il nuovo indirizzo risulta
  verificato. Il controllo vero sono i gruppi del client; l'elenco serve solo con la modifica
  del proprio account spenta o con la verifica dell'email via link.
- **Identità legate all'istanza**: `auth_identities` tiene `provider = 'pocketid'` e il `sub`,
  non l'issuer, e il `sub` è unico solo dentro un'istanza (PocketID usa UUID, quindi una
  collisione tra istanze è improbabile, ma con altri provider no). Cambiare `OIDC_ISSUER` verso
  un'altra istanza o un altro provider richiede quindi di cancellare prima le righe `pocketid`
  di `auth_identities`: gli account restano senza un modo di entrare finché la pulizia per
  inattività non li toglie. Non lo facciamo in automatico perché oggi non succede.
- **Niente `prompt=select_account`**: serviva a scegliere tra più account Google; PocketID chiede
  la passkey da sé. Ambiti sempre e solo `openid email`.
- **Nomi**: le rotte diventano `/auth/oidc/start` e `/auth/oidc/callback` (neutre rispetto al
  prodotto), quindi la Callback URL da registrare è `https://<sito>/api/v1/auth/oidc/callback`.
  In `auth_identities.provider` si scrive `pocketid` (colonna `text`, nessuna migrazione);
  `/meta` dice `auth: { enabled, name }` invece di `auth: { google }`.
- **Account Google esistenti**: in produzione l'accesso con Google non è mai stato attivo
  (`/meta` diceva `google: false`), quindi non ci sono identità da migrare. Un'eventuale riga
  `google` in un database di sviluppo resta lì ma non serve più ad accedere, e `/me` non la mostra.
- **Interfaccia**: «Accedi con PocketID» (il nome configurato) dove c'era «Accedi con Google», in
  Impostazioni e nel menu «Altro». Il pulsante perde i colori di Google: superficie neutra,
  icona Lucide di una chiave (la passkey) in melanzana, raggio da controllo.

## Cosa serve l'account (18/12/2026)

Fino a qui tutto funzionava da ospite e l'account serviva solo a ritrovare i dati su più
dispositivi (spec §3: in R1 si parte da ospite, l'account arriva dopo). Da oggi una parte del sito
richiede un account. È una scelta della proprietaria e si discosta da §2 («funzioni principali
senza account») e da §3.

- **Perché**: il sito è una vetrina pubblica (ricette, proposte, costi con i negozi pubblici) e un
  gioco di gruppo aperto a chiunque riceva il link. I dati privati (cosa c'è in casa, liste, prezzi
  propri, ricette proprie, storico) restano solo a chi ha un account PocketID, e gli account li crea
  solo la proprietaria. Così un ospite sconosciuto non accumula dati personali sul servizio.
- **Aperto a tutti, anche senza sessione** (la sessione ospite nasce solo dove serve uno stato):
  - home, catalogo, ricette pubbliche e loro versioni, ricerca ingredienti, Fonti, Privacy, `/meta`;
  - `/scegli` e le stime sulle card (`POST /recipe-search`, `POST /recipe-estimates`) con persone,
    tempo, budget e negozi pubblici, **senza dispensa**;
  - negozi pubblici e loro prodotti (`GET /sales-contexts`, `/sales-contexts/:id`, `/products`);
  - il costo nel dettaglio (`POST /quotes`, `GET /quotes/:id`) con un negozio pubblico e senza
    dispensa: crea una sessione ospite;
  - la modalità cucina di una ricetta pubblica e il suo avanzamento (`/cooking-progress`); alla fine
    l'ospite vede «Buon appetito!» e non si salva niente;
  - i gruppi: creare, entrare, vincoli, piatti, voti, ruota, lista condivisa (`/rooms/...`), tranne
    tre azioni sotto;
  - `GET /recipe-imports/selections` (la selezione consigliata si vede, importarla no);
  - esportazione e cancellazione dei dati personali, per qualunque sessione.
- **Solo con account** (`requireAccount`: `403 ACCOUNT_REQUIRED` all'ospite, `401` senza sessione,
  con un messaggio in italiano che invita ad accedere):
  - dispense: tutte le rotte `/pantries/...`, e `pantryId` in ricerca, stime, costo e gruppi;
  - liste della spesa personali: tutte le rotte `/shopping-lists/...` (crea, aggiungi, spunte,
    ricalcolo, «Aggiungi gli acquisti alla dispensa»);
  - negozi e prezzi propri: `POST /sales-contexts/manual`, `POST /price-observations/manual`;
  - ricette proprie: `POST /recipes`, `POST /recipes/:id/versions`, `PUT /recipes/:id/visibility`, `DELETE /recipes/:id`,
    `GET /recipes?mine=true` e tutte le importazioni `/recipe-imports/...`;
  - preferiti (`/favorites`) e storico (`/cooking-records/...`, compreso il «Salva» della card
    «Com'è andata?» a fine cottura);
  - nei gruppi: condividere la propria dispensa (`PUT /rooms/:id/me/shared-items` con
    `pantryId`; togliere la condivisione resta aperto), proporre una propria ricetta
    (`POST /rooms/:id/recipes`) e copiare la lista del gruppo nelle proprie
    (`POST /rooms/:id/list/copy`).
  - La regola «id altrui o malformato → 404» resta per gli account.
- **Dati già salvati da ospite**: non si cancella niente. Le dispense, liste, ricette e negozi
  creati da ospiti prima di oggi restano nel database ma non si vedono più da ospite: una ricetta o
  un negozio propri rispondono `ACCOUNT_REQUIRED` (non 404, così la pagina può dire di accedere),
  la ricerca e il costo li ignorano. All'accesso con PocketID la fusione già esistente
  (`mergePrincipalInto`) li porta nell'account. L'interfaccia lo dice: «Accedi: ritrovi anche quello
  che avevi salvato su questo browser». Esportazione e cancellazione li includono sempre. La
  pulizia degli ospiti inattivi (90 giorni) resta quella di prima.
- **Interfaccia**: un solo pannello riutilizzabile (titolo, una frase, «Accedi con <nome>»; se
  l'accesso non è configurato dice che non è ancora attivo), senza arancione: la pagina tiene la
  sua azione principale. Pagine intere (Dispense, Liste, Preferiti, Storico, Importa, bozze, nuova
  e modifica ricetta) mostrano titolo e pannello e non caricano niente. Dentro le pagine aperte:
  - dettaglio ricetta: «Lista della spesa e preferiti» diventa un pannello compatto, il cuore
    dei preferiti sparisce;
  - costo e filtri di `/scegli`: niente scelta della dispensa, una riga dice che serve un account;
    sparisce anche il link «Imposta la dispensa»;
  - negozi: «Aggiungi un tuo negozio» e «Inserisci un prezzo» diventano pannelli compatti,
    «Aggiorna» su un prezzo sparisce;
  - catalogo: spariscono «Aggiungi una tua ricetta» e «Solo le mie ricette»;
  - fine della cucina: «Buon appetito!», una riga e il link per accedere, al posto di «Hai
    cucinato?»;
  - gruppi: condividere dispensa e ricette proprie diventa una riga con l'accesso, «Copia nelle
    mie liste» sparisce.
  La navigazione tiene «Dispensa» e «Lista»: portano al pannello.
- **Test**: `apps/api/test/access.test.ts` prova ogni famiglia di rotte (401 senza sessione, 403
  da ospite, funziona da account, 404 sugli id altrui) e che le rotte aperte restino aperte. Gli
  e2e entrano con il provider finto tramite `tests/e2e/account.ts`; il provider finto ora dà un
  `sub` nuovo a ogni accesso (stessa email sintetica), così i test in parallelo non vedono i dati
  l'uno dell'altro. L'helper parte da una sessione ospite, come un visitatore vero: il limite
  sugli accessi (20 ogni 10 minuti) conta per sessione e non per indirizzo, e la suite ci sta.

## Il logo è una padella e si muove (18/12/2026)

- **Disegno**: nel fumetto color crema la pentola diventa una padella melanzana con tre pezzi
  sopra (una rondella zucca, un pezzo di pasta melanzana, una foglia zucca), più il punto di
  domanda zucca. La proprietaria l'ha scelta tra tre animazioni (pentola che bolle, padella,
  pentola da cui saltano fuori i pezzi): «la 2 è bellissima». A 16 px (la favicon) i pezzi
  spariscono, ma il fumetto, la padella e il «?» si leggono ancora. Stesso disegno in
  `components/ui/Logo.tsx`, `public/favicon.svg`, `public/icon.svg` e nelle icone PNG.
- **Solo il fumetto, sul sito**: la padella stava quasi fuori dal fumetto, quindi è stata
  rimpicciolita e spostata a destra. Poi la proprietaria ha chiesto il logo «non come blocco» e
  con il fumetto più grande: sul sito non c'è più il quadrato melanzana dietro, il fumetto è
  crema sul tema scuro e melanzana sul chiaro, con la padella dell'altro colore
  (`--logo-bubble`, `--logo-ink`), e nella barra misura 44 px invece di 36. Il quadrato resta
  nella favicon e nelle icone dell'app, che hanno bisogno di uno sfondo pieno.
  `public/brand/logo-chiaro` e `logo-scuro` (SVG e PNG) sono lo stesso fumetto senza sfondo,
  per le pagine di accesso di PocketID.
- **Movimento**: la padella fa un colpo, i pezzi saltano e girano uno dopo l'altro, il «?»
  saltella. Dura poco più di un secondo. All'inizio si ripeteva ogni 8 s («a ripetizione, ogni
  tot») e ogni 1,8 s solo mentre qualcosa caricava; poi la proprietaria l'ha voluto «di
  continuo», quindi ora salta sempre ogni 1,8 s (`motion="loop"`, il predefinito). In `Loading`
  prende il posto dei tre puntini. Si muove solo `transform`. Con «riduci movimento» il disegno sta
  fermo.
- **Dove**: barra in alto, stati vuoti (al posto del piatto con il «?»), pannello di accesso e
  pagina 404 (al posto del piatto vuoto); nel piè di pagina c'è ma sta fermo, perché con la barra
  in alto e uno stato di caricamento sarebbero tre loghi in movimento sulla stessa schermata. È un'eccezione voluta alla regola 18 di
  `docs/design.md` (niente loop decorativi), scritta lì.
- **Come**: le keyframe nascono da un'unica sequenza in secondi, poi riportata in percentuali
  per il periodo di 1,8 s. Un'animazione CSS non può fare pause tra un giro e l'altro,
  quindi la pausa è parte della keyframe. Niente JavaScript e niente timer. I pezzi atterrano su
  un giro intero e restano lì fino alla fine del ciclo: tornare a `none` li farebbe girare
  all'indietro. Durata, ritardo e ripetizioni sono scritti con le proprietà singole, perché il
  minificatore CSS della build trasforma una scorciatoia `animation:` senza nome in
  `animation: none`, e in produzione il logo restava fermo. Un test e2e sulla build di produzione
  controlla che si muova, e che stia fermo con «riduci movimento».


## Le ricette senza foto si muovono (18/12/2026)

- **Cosa**: le tavole al posto della foto (schede del catalogo, carosello e ricetta del giorno
  in home, proposte di «Boh, scegli tu», testa della pagina ricetta) non usano più un'icona di
  libreria ma un disegno nostro per categoria, a tratto, nello stile del logo. Una cosa si muove:
  la pentola fuma (primi), la bistecca si gira (secondi), l'insalata salta (contorni), la
  ciotola fuma (piatti unici), la candelina tremola (dolci), il caffè fuma (colazioni), salgono
  le bollicine (aperitivi), le olive saltellano sul tagliere (antipasti), le posate oscillano
  (senza categoria). La proprietaria: «quando non ci sono immagini le facciamo animate»; le ha
  viste tutte prima e le ha approvate.
- **Ritmo**: un colpo di poco più di un secondo, di continuo, ogni 2 s (all'inizio era ogni
  7 s; la proprietaria: «le farei andare di continuo, non ogni 7 s»). Il momento dipende dalla ricetta (un
  hash dell'id fa da ritardo negativo), così in una griglia di schede non si muovono tutte
  insieme. Si muovono solo `transform` e `opacity`; con «riduci movimento» il disegno sta fermo,
  e il vapore e le bollicine restano visibili. Come per il logo, è un'eccezione voluta alla
  regola 18 di `docs/design.md`.
- **Colori**: il tratto prende il tono della tavola (melanzana o zucca, come prima); le parti che
  si muovono prendono l'altro colore del marchio.

## Impaginazione per schermi larghi (18/12/2026)

La proprietaria: «dobbiamo centrare bene le cose e disporle meglio» sugli schermi larghi. Le regole
sono in `docs/design.md`, sezione «Impaginazione». Cosa cambia:

- **Contenitore**: da 1120 a 1200 px (`--content-max` diventa `--page-wide`), con margini laterali
  che crescono con lo schermo (`--page-gutter`: 16, 24, 32 px). A 1280 px i quattro preset di
  «Boh, scegli tu» ci stanno in una riga sola, con poco margine: sono pillole che vanno a capo, non
  una griglia, quindi con un testo più grande il quarto torna sotto.
- **Colonna di lettura**: Privacy, Fonti, Negozio e prezzi, Impostazioni, 404 ed errori, e le
  pagine per chi ha un account viste da un ospite stanno in una colonna centrata di 720 px, con i
  paragrafi fermi a 68 caratteri (720 px ne terrebbero circa 100). Prima
  il testo correva per 1100 px (Privacy, Fonti) o restava stretto a sinistra dentro una scheda larga
  tutta la pagina (pannelli di accesso).
- **Piè di pagina**: il filetto sporgeva di 16 px oltre il contenuto da entrambi i lati; ora è largo
  quanto il contenuto.
- **Pagina ricetta**: i tempi si dividono tutta la riga invece di restare a sinistra. Costo e lista
  della spesa passano dalla colonna degli ingredienti a una riga intera sotto ingredienti e
  procedimento: la colonna di sinistra non scende più da sola per mezza pagina e il costo ha lo
  spazio per le tre cifre affiancate. Nella pagina costo e lista vengono dopo il procedimento, così
  l'ordine di lettura e del tasto Tab è quello che si vede; anche su telefono quindi l'ordine
  diventa ingredienti, procedimento, costo, lista (prima il costo stava tra ingredienti e
  procedimento). La copia della ricetta dentro una stanza non ha la riga del costo e non ne lascia
  lo spazio vuoto.
- **Errori**: un errore in una pagina resta dentro la barra in alto, i margini e il piè di pagina;
  uno che rompe tutta la struttura del sito ha i suoi margini (prima stava attaccato al bordo
  dello schermo, sul telefono).
- **Negozio**: i prodotti vanno in due colonne sopra i 900 px, con il prezzo sempre accanto al nome.
- **Home**: le schede del carosello si allineano ai bordi del contenuto (prima rientravano di 9 px).

## Le icone dei gruppi si muovono (18/12/2026)

- **Cosa**: nella fascia viola della home, «Ruota della fortuna» e «Decidiamo insieme» hanno
  icone che si muovono di continuo. La ruota gira (un giro ogni 6 s); l'urna apre e chiude il
  coperchio e poi si disegna il segno di spunta, che svanisce prima del voto dopo (2,4 s). La
  proprietaria: «la ruota gira, il tick compare… si apre si chiude».
- **Come**: `components/ui/MovingIcons.tsx` ridisegna le due icone Lucide (`Vote`,
  `FerrisWheel`) con le parti che si muovono separate. La ruota diventa un cerchio intero con
  sei raggi, perché un arco aperto che gira si vede rompersi. Stessa griglia di 24 px, tratto di
  1,75 px e `currentColor`. Solo `transform`, `opacity` e il tratteggio del segno di spunta; con
  «riduci movimento» stanno ferme e mostrano il disegno intero.

## Barra in alto a sezioni, l'omino a destra (18/12/2026)

*Le sezioni sono cambiate il 23/12/2026: «La barra in alto divisa per quello che vuoi fare».*

- **Prima**: quattro link in alto (Scopri, Dispensa, Lista, Gruppi) e tutto il resto in «Altro».
  La proprietaria non capiva perché alcune pagine stessero in alto e altre in «Altro».
- **Ora**: tre sezioni con una tendina ciascuna (Cucina, Spesa, Gruppi), dove ogni pagina ha una
  riga che dice a cosa serve. A destra solo l'omino, con l'accesso (o chi sei e «Esci»),
  Impostazioni, Fonti e Privacy. La home è il logo. Sul telefono le sezioni stanno in un pannello
  «Menu»; la barra in basso di §4.4 resta com'è.
- **«Riprendi: Le tue proposte» tolto dalla home**: non si capiva cosa fosse. Riportava a
  `/scegli` con le stesse proposte, cosa che fa già «Troviamo qualcosa». La riga resta per le
  liste della spesa a metà, con l'etichetta «Spesa da finire».

## «boh» del wordmark in melanzana (18/12/2026)

- Nella barra in alto «boh» era dello stesso colore di «fame». La proprietaria lo vuole viola: ora
  usa `--primary` (lilla sul tema scuro, viola sul chiaro), con la virgola e il punto arancioni.
- Poi: «boh in giro per il sito lo farei sempre viola, con la virgola arancione». Ogni titolo o
  voce di menu che comincia con «Boh,» («Boh, scegli tu») colora così «Boh» e la virgola
  (`BrandText` in `Logo.tsx`); il titolo della scheda del browser resta testo semplice.

## Nessun messaggio dopo un accesso riuscito (18/12/2026)

- Dopo il ritorno da PocketID compariva il riquadro «Fatto, sei dentro…». La proprietaria: «lo
  dobbiamo decisamente togliere». Ora un accesso riuscito non mostra niente: l'indirizzo viene
  ripulito da `?accesso=ok` e chi sei lo dice il menu dell'omino. Restano i messaggi quando
  l'accesso è annullato, scaduto o rifiutato, perché lì serve sapere cosa fare.

## In home i cinque modi di partire sono pulsanti uguali (18/12/2026)

- **Prima**: «Troviamo qualcosa» era il grande pulsante arancione; sotto c'erano quattro
  scorciatoie piccole a contorno («Ho solo questo», «Ho un budget», «Zero sbatti», «Ho voglia
  di…»).
- **Ora**: la proprietaria le vuole «tutte uguali come pulsanti, non di minore importanza quelli
  sotto». Sono cinque pulsanti arancioni della stessa misura, uno sotto l'altro, ciascuno con la
  sua icona e la freccia. È un'eccezione voluta alla regola «un solo pulsante arancione per vista»
  di `docs/design.md`: la scelta di come partire conta come un'azione sola.


## La dispensa: prima cosa hai, poi la lista; disegni negli stati vuoti (18/12/2026)

- **Prima**: in `/dispense` c'era un modulo in un riquadro tratteggiato; nella pagina di una
  dispensa il riquadro «Aggiungi» stava in una colonna stretta, «Le basi» in un'altra scheda
  sotto, e la lista di quello che c'è a destra. Per diventare la dispensa delle stime serviva
  ancora «Usa per le stime». La proprietaria: «confusissima… non è che sono invertiti?».
- **Ora**: una dispensa nuova si apre subito e, se è la prima, è già quella della spesa
  («In uso per la spesa»). In alto c'è un solo riquadro «Cosa hai in casa?»: la ricerca a
  sinistra (quantità, unità e scadenza compaiono solo dopo aver scelto un ingrediente) e le basi
  da toccare a destra; su telefono una sotto l'altra. Sotto c'è la lista «In dispensa». Una
  seconda dispensa si crea da «Cucini anche altrove?», non da un modulo sempre aperto.
- **Stati vuoti**: invece del logo, un piccolo disegno animato per ogni pagina (`EmptyArt`) e
  niente cornice tratteggiata. La proprietaria li aveva chiesti come «png animati»: sono SVG
  animati con il CSS, perché restano nitidi a ogni misura, pesano pochi byte e seguono il tema
  chiaro o scuro.

## Boh, scegli tu: un riquadro per i vincoli, le azioni accanto alle proposte (18/12/2026)

- **Prima**: riepilogo dei vincoli, scorciatoie e modifica stavano in tre blocchi diversi;
  «Altre idee», «Sorprendimi» e «Ricomincia» erano in fondo alla pagina, e i link sottolineati
  («Scegli un negozio» enorme accanto a testo minuscolo) sembravano messi a caso.
- **Ora**: un solo riquadro «I tuoi vincoli» con il riepilogo, «Cambia filtri» e le scorciatoie.
  Quello che manca (negozio, dispensa) è una pastiglia «+ Scegli un negozio» dentro il
  riepilogo. «Altre idee», «Sorprendimi» e «Ricomincia» stanno accanto al titolo «Le proposte».

## Ricette pubbliche: gli import per tutti, via le 18 di prova (18/12/2026)

Decisioni della proprietaria del 18/12/2026. Cambiano la riga «Ricette» della prima tabella
(«importati come privati») e si scostano dalla spec (§4.3 «salvataggio privato», §7.1 «Un'importazione
di un ospite è privata per default», «visibilità privata per import utente» di M1): la spec resta
com'era, lo scostamento è annotato qui.

### Le 18 ricette di Boh, fame. non esistono in produzione

- **Prima**: le 18 ricette sintetiche della fonte `boh-fame` (`packages/db/seed-data/recipes`)
  erano il catalogo pubblico (`public_curated`) anche in produzione, riallineate a ogni avvio.
- **Ora**: la proprietaria: «Le nostre le devi proprio eliminare dal db, non servono e non hanno
  senso». In produzione si **cancellano** (non si archiviano). Il seed senza opzioni è quello di
  produzione (`node dist/seed.js` all'avvio, `deploy/entrypoint.sh`): registro, tag,
  ingredienti, abbinamenti dei prezzi e `removeSampleCatalog`, che elimina ogni ricetta della
  fonte `boh-fame` con versioni, ingredienti, passaggi e tag e non la ricrea più. Non dipende
  da `DEMO_MODE` e non serve nessuna variabile nuova in produzione.
- Sviluppo e test le tengono come dati sintetici: `pnpm db:seed` passa `--sample-recipes`, e
  `createTestContext({ catalog: true })` continua a crearle.
- Cosa succede alle righe che le citano (chiavi esterne già esistenti, nessuna colonna da
  cambiare): preferiti, avanzamento di cottura e condivisioni nelle stanze spariscono con la
  ricetta; storico, righe delle liste, candidati delle votazioni, link dei preventivi, elementi
  e bozze di import restano, con il riferimento a `null` e il titolo salvato. Le scelte della
  ruota che puntavano a una di queste ricette diventano voci di solo testo (stesso titolo) e la
  stanza cambia versione, così i telefoni aperti si aggiornano.
- L'interfaccia non si rompe: nello storico «Ricetta non più disponibile», nelle liste «non più
  disponibile» accanto al titolo, nelle stanze il titolo senza link.
- Test: `apps/api/test/public-recipes.test.ts` («production cleanup…») controlla che spariscano
  con quello che dipende da loro, che le altre ricette restino e che una seconda esecuzione non
  faccia nulla.

### Le ricette importate sono pubbliche, una per pagina

- **Prima**: un import salvato (GialloZafferano JSON-LD, TikTok) era privato di chi l'aveva
  importato; ognuno poteva avere la sua copia della stessa pagina.
- **Ora**: un import salvato è **pubblico**, anche per chi non ha un account: titolo,
  ingredienti e passaggi per tutti, con fonte, autore e link all'originale sempre visibili. La
  foto è solo l'`imageUrl` della fonte, mostrato come link: mai scaricata né ricopiata. Chi l'ha
  importata resta la proprietaria e solo lei può modificarla o eliminarla; non può renderla
  privata (422).
- Nuovo valore `public` di `recipe_visibility` (accanto a `public_curated`, che resta per le
  ricette senza proprietario del seed di sviluppo). Un indice unico parziale
  (`recipes_public_url_uq`) tiene **una sola ricetta pubblica per URL canonico**.
- Doppioni: incollare il link di una pagina già nel catalogo risponde `409 DUPLICATE_RECIPE` con
  l'id della ricetta esistente, e la pagina dice «C'è già: apri la ricetta». In un lotto con più
  link, o nella selezione consigliata, l'elemento finisce «Già nel catalogo» con il pulsante
  «Apri la ricetta», senza riscaricare la pagina; lo stesso se lo si scopre durante la lettura
  (una pagina diversa con lo stesso URL canonico) o al salvataggio (due persone insieme). Chi
  aveva già la sua copia la aggiorna come prima (nuova versione).
- Migrazione `0008_public-recipes`: gli import privati esistenti diventano pubblici, **uno per
  URL** (il più vecchio); le copie in più restano private di chi le ha.
- **Scostamento tecnico**: drizzle-kit aveva generato `ALTER TYPE … ADD VALUE 'public'` seguito
  da un indice che usa quel valore. Il migratore applica tutte le migrazioni in sospeso in una
  sola transazione, e Postgres non permette di usare un valore di enum aggiunto nella stessa
  transazione («unsafe use of new value»). Il file SQL è stato riscritto **prima di essere mai
  applicato**: ricrea il tipo (`recipe_visibility_old` → nuovo tipo con quattro valori) e poi
  aggiorna le righe e crea l'indice. Snapshot e journal sono quelli generati.
  `apps/api/test/migration-public.test.ts` la prova su un database fermo alla 0007.

### Le ricette proprie: interruttore «Privata»

- Una ricetta scritta a mano (fonte `own`) nasce **privata**. Nel modulo c'è un interruttore
  «Privata», acceso di default; spegnendolo la ricetta va nel catalogo per tutti, e si può
  cambiare a ogni modifica (`visibility` in `POST /recipes` e `POST /recipes/:id/versions`).
- Renderla pubblica con lo stesso titolo di una ricetta pubblica esistente (senza badare a
  maiuscole, accenti e spazi in più, `recipeTitleKey` in `packages/domain`) risponde
  `409 DUPLICATE_RECIPE` con il link a quella esistente. Le copie private con lo stesso titolo
  sono ammesse.
- Nella pagina della ricetta chi la possiede vede «Pubblica» o «Solo per te»; gli altri leggono
  «Scritta da una persona che usa Boh, fame.», senza nome.

### Permessi delle fonti

- `giallozafferano` e `tiktok` (`packages/db/src/seed/registry.ts`): `publishMetadataAllowed`,
  `publishInstructionsAllowed` e `publishImagesAllowed` passano a `true`; per una fonte esterna
  «immagini» vuol dire solo il link all'immagine della fonte. `sendToAIAllowed` resta `false`.
  Evidenze e motivo in [`sources.md`](sources.md).

## In home i modi di partire stanno due per riga (18/12/2026)

- Cinque pulsanti arancioni uno sotto l'altro erano «un po' too much». Ora «Troviamo qualcosa»
  occupa tutta la riga e le quattro scorciatoie stanno sotto, due per riga. Sono ancora pulsanti
  uguali (stessa altezza e testo); su telefono le quattro perdono la freccia per starci.
- Poi la proprietaria li ha voluti «uno arancio uno viola, un po' alternati»: zucca e melanzana
  a scacchiera (il primo arancione, poi viola–arancione, arancione–viola).

## La home: fumetto accanto al titolo, icone che si muovono, un gradiente (18/12/2026)

- Accanto al titolo c'è il fumetto del logo, grande, che si muove come in barra (poi diventato
  il punto di domanda di «Cosa mangiamo», vedi sotto).
- Le icone dei cinque pulsanti per partire si muovono anche loro, come quelle dei gruppi.
  La proprietaria: «tutte le icone devono essere animate». Per ora vale per la home: la barra in
  alto, quella in basso e i moduli restano fermi, perché lì il movimento distrarrebbe da quello
  che si sta facendo.
- «Troviamo qualcosa» va dall'arancione al lilla: è l'unico pulsante in gradiente del sito
  (eccezione alla regola 1 di `docs/design.md`).
- Su desktop la ricetta di oggi è alta quanto titolo e pulsanti: finisce alla stessa riga di
  «Zero sbatti» e «Ho voglia di…».

## Il titolo della home è «Cosa mangiamo» con il fumetto (18/12/2026)

- «Hai fame. Non hai idee.» (spec §4.1) è stato tolto su richiesta della proprietaria. Il titolo
  ora è «Cosa mangiamo» seguito dal fumetto del logo: la padella e il «?» che saltano fanno da
  punto di domanda. Per i lettori di schermo il titolo è «Cosa mangiamo?». Resta la frase «Il
  difficile non è cucinare. È decidere cosa.».

## Nelle stanze le persone a tavola seguono chi entra (18/12/2026)

- **Prima** (spec §14.2): chi creava una stanza diceva subito «Quante persone mangiano?» (4 di
  partenza). La proprietaria si chiedeva a cosa servisse, visto che le porzioni si cambiano poi
  nella ricetta.
- **A cosa serve**: durante il voto ogni piatto mostra costo e spesa per quel numero di persone, e
  il budget della stanza si controlla su quel numero. Serve un numero unico per tutti.
- **Ora**: il modulo non lo chiede più. Il numero segue da solo quante persone sono nella stanza
  (`settings.people = null`). Chi ha creato la stanza può fissarlo dalle impostazioni, togliendo la
  spunta da «Come chi è nella stanza»: da lì resta quel numero. Serve anche quando a tavola c'è chi
  non entra nella stanza: gli «altri a tavola che non votano» portano solo vincoli, non un numero. Un round in corso tiene il numero di quando
  è partito: chi entra durante il voto conta dal round dopo. Nella ruota non
  c'è un round: la lista usa il numero del momento in cui si aggiunge il piatto. Le stanze create prima hanno già un
  numero e restano fisse.

## Boh, scegli tu: filtri a tessere, «Come la vuoi?» a card (18/12/2026)

- **Prima**: c'erano tre cose diverse.
  - Il riepilogo erano pastiglie che non si potevano toccare.
  - «Cambia filtri» apriva un modulo lungo.
  - Le «Scorciatoie» erano pillole con la spiegazione attaccata.

  La proprietaria: «i filtri in alto sono molto molto strani. Scorciatoie per dire?».
- **Ora i filtri**: sei tessere: Persone, Tempo, Dispensa, Negozio, Budget, Da comprare.
  - Ognuna dice cosa è e il valore che le proposte usano adesso. Toccandola si apre il suo
    controllo sotto le tessere, uno alla volta.
  - Quello che manca (negozio, dispensa) ha il valore in arancione.
  - Sostituiscono il riepilogo e «Cambia filtri» della spec (§5.2).
- **«Come la vuoi?»** prende il posto delle scorciatoie: quattro card con l'icona che si muove.
  - Le card sono Svuota frigo, Zero sbatti, Veloce e Qualcosa di nuovo («evita quelle cucinate
    di recente», prima una casella nel modulo).
  - Sono lilla; quelle scelte diventano arancioni, come voleva la proprietaria.
  - «Ho un budget» non è più tra queste: il budget è un filtro. Con un importo le proposte
    vengono dalla più economica, a meno che non sia scelto «Veloce».
  - Il pulsante della home «Ho un budget» apre `/scegli?filtro=budget`, cioè il filtro Budget già
    aperto (anche i vecchi link `?preset=budget`). `filtro` poi sparisce dall'indirizzo.
- Tolto «Ricomincia» accanto alle proposte, che lì non aveva senso. Al suo posto:
  - cambiando un filtro o una card si riparte da capo, con le proposte già viste e «Sorpresa!»;
  - «Altre idee» esce da «Sorpresa!»;
  - «Ricomincia» resta solo quando hai visto tutte le proposte compatibili. *Tolto anche lì il 18/12/2026
    («Sorprendimi personale e senza fine»).*
- Il pulsante di ogni proposta dice «Cucina» invece di «Questa», senza freccia.
- **Menu a tendina**: la pagina in cui sei ha il nome in arancione, senza la barretta arancione a
  sinistra.
- **Home**: la frase «Il difficile non è cucinare…» sta subito sotto «Cosa mangiamo».
- **«Boh,» ovunque**: la proprietaria lo vuole «prima di ogni voce del menu, e come titolo in
  ogni pagina». Le voci dei menu in alto e i titoli delle pagine che ci portano diventano «Boh,
  tutte le ricette», «Boh, dispensa», «Boh, decidiamo insieme»… Restano senza le pagine di una
  cosa sola, come una ricetta, una dispensa o una stanza: il titolo è il suo nome. Resta senza
  anche la barra in basso del telefono, dove non c'è spazio.
- **Sviluppo**: il proxy di Vite passa ad `APP_ORIGIN` le richieste che il browser dichiara
  same-origin (`Sec-Fetch-Site`). Prima il server locale aperto da un altro indirizzo (un
  proxy di anteprima, `localhost`) rifiutava ogni POST con «Richiesta non consentita da questa
  origine». In produzione non c'è il proxy di Vite: non cambia niente.

## Ricette, preferiti e storico: le stesse card ovunque (18/12/2026)

- **Tutte le ricette**:
  - In alto ci sono le card «Come la vuoi?», le stesse di «Boh, scegli tu» (`PresetCards`):
    Zero sbatti, Veloce (entro 15 minuti) e Oggi facciamo gli chef, che piace alla
    proprietaria.
  - Svuota frigo resta solo in «Boh, scegli tu», perché serve la dispensa. Ogni card scrive
    filtri normali, visibili nel pannello; toccandola di nuovo li toglie.
  - Zero sbatti e Veloce si sommano come in «Boh, scegli tu»: facili ed entro 15 minuti.
  - Su telefono stanno due per riga e la terza prende tutta la riga, per non lasciare un buco
    (la proprietaria); da 641 px stanno tutte e tre in fila.
  - Prima erano due pulsanti «a caso» dentro il pannello.
- **Filtri del catalogo** (categoria, difficoltà, tempo, occasione, caratteristiche): si aprono e
  si chiudono. Da chiusi mostrano quanti ne hai scelti. Partono aperti se hanno già una scelta.
- **Preferiti**: una barra di ricerca per nome, solo tra i tuoi preferiti. Gli accenti non contano.
  La ricerca resta nell'indirizzo (`?q=`), così tornando da una ricetta c'è ancora.
- **Storico**: ogni volta che hai cucinato è la stessa card delle ricette, con il giorno in alto.
  Sotto ci sono persone e dispensa, rifarei / così così / non rifarei, la nota e le azioni. Una
  ricetta cancellata nel frattempo tiene il titolo, con il disegno al posto della foto. Le card dello storico sono più larghe di quelle del catalogo
  (al massimo tre per riga) e su telefono giudizio e azioni prendono tutta la larghezza della card.
  (Dal 22/12/2026 è un elenco per giorno: «Interfaccia: le azioni della ricetta e lo storico».)
- **Pagine per chi ha un account**: chi non ha accesso vede al centro il disegno animato della
  pagina, lo stesso dei suoi stati vuoti (la pentola per lo storico, i barattoli per la dispensa…),
  con titolo, frase e «Accedi» centrati sotto (la proprietaria). Le tue ricette, che non hanno un
  disegno loro, mostrano il logo.

## Gruppi: una voce sola, niente storico delle stanze (18/12/2026)

*Dal 23/12/2026 la voce sta nella tendina «Decidi»: «La barra in alto divisa per quello che vuoi fare».*

- Voto e ruota sono due modi della stessa pagina: nella barra in alto «Gruppi» è un link diretto
  a `/gruppi` («Boh, decidiamo insieme»), senza tendina. La ruota si sceglie nella pagina. Dalla
  home resta `/gruppi?modo=ruota`.
- «Le tue stanze» mostrava anche quelle chiuse o scadute: la proprietaria non le vuole. Restano
  solo le stanze ancora aperte, per rientrarci. Una stanza chiusa o scaduta, con la sua lista
  condivisa, si rilegge ancora dal suo link, ma non c'è più un elenco da cui ritrovarla.
- «Crea la stanza» sta a destra in fondo al modulo, con la spiegazione a sinistra.
- Tolta la pastiglia «Nessuna dispensa condivisa senza il tuo ok» sotto il titolo.

## Importa: un link alla volta, le ultime importate a card (18/12/2026)

Richiesta della proprietaria (issue #31) per `/importa`:

- **Un link alla volta.** Al posto del riquadro grande per tanti link (spec §8.1: «fino a 20 link
  per volta») c'è un campo su una riga con «Importa». Un incollato con più link separati da spazi
  dice «Un link alla volta» e non parte. L'API non cambia: accetta ancora fino a 20 link per lotto,
  e il percorso «Controlla e salva» del singolo link resta quello di prima.
- **Le fonti, una per blocco.** «Da dove si importa» elenca le fonti attive (GialloZafferano,
  TikTok, …) come righe con più spazio tra l'una e l'altra, ognuna con dove trovare il link; in
  fondo «Altri siti» rimanda a «Scrivila tu». Prima erano una frase sola sotto il campo.
- **Via «Non sai da dove partire».** La pagina non offre più le selezioni consigliate. Restano
  l'API (`GET /recipe-imports/selections`, `POST /recipe-imports` con `selection`) e i dati delle
  selezioni; un lotto già partito da una selezione si rilegge ancora dal suo link.
- **Le ultime importate a card.** Al posto di «Importazioni recenti» (l'elenco dei lotti) ci sono
  le card delle ultime 3 ricette importate dall'account, le stesse del catalogo (`RecipeCard`), con
  «Vedi tutte» se sono di più. Nuova rotta `GET /recipe-imports/recipes?limit=3`
  (`ImportedRecipeList`: le card e il totale): le ricette dell'account con un indirizzo d'origine,
  dalla più recente. Le bozze non bastano perché la pulizia le cancella. «Vedi tutte» porta a
  «Boh, tutte le ricette» con «Le mie» (`/ricette?mie=1`), che mostra anche quelle scritte a mano:
  un filtro per le sole importate non c'è ancora.
- **«Da finire».** Senza l'elenco dei lotti, una bozza non ancora salvata (o una pagina ancora da
  leggere) non si ritroverebbe più dopo aver lasciato la pagina, e la pulizia la cancellerebbe.
  Sopra le card restano quindi, come righe, solo i lotti con qualcosa da controllare o ancora in
  corso, ognuno con il link al suo avanzamento. Quelli finiti non compaiono.
- **«Scrivila tu» con il bordo zucca**, come chiesto: eccezione annotata in `docs/design.md`.

## Sorprendimi personale e senza fine (18/12/2026)

La proprietaria: «Sorprendimi come funziona? Non mostra sempre uguale no? C'è un algoritmo che
sulla base delle tue preferenze e di quello che hai mangiato i giorni prima ti consiglia cose? Poi
non dovrebbe mai finire, ma proporre sempre ricette su ricette, anche se poi ne ripropone alcune,
che è normale.»

Prima «Sorprendimi» mescolava a caso, in modo uguale per tutti, le ricette compatibili; il giudizio
dopo aver cucinato e i preferiti non contavano. Finite le compatibili c'era un vicolo cieco con
«Ricomincia».

- **Senza fine** (scostamento dalla spec §13.5, che chiede di dichiarare il bacino esaurito e
  permettere di ricominciare). «Altre idee» e «Sorprendimi» non finiscono mai:
  - Le proposte vanno a **giri**. In un giro una ricetta compatibile esce una volta sola.
  - Quando ne restano meno di tre, la pagina mostra le ultime del giro e poi comincia il giro
    dopo da sola. Il giro nuovo dimentica la cronologia, tranne le proposte che erano sullo
    schermo: così la pagina dopo cambia sempre. Tra un giro e l'altro le ricette tornano, ed è
    normale.
  - Una riga discreta lo dice: «Le hai viste tutte: ricominciamo il giro». Se quelle che possono
    uscire non bastano per una pagina (per «Sorprendimi» senza le «non rifarei») dice, già dalla
    prima pagina, «Sono le uniche compatibili con questi filtri»: la risposta porta `roundSize`. «Nessuna ricetta
    compatibile», con le proposte per allargare i filtri, resta quando non ce n'è davvero
    nessuna.
  - Una pagina è sempre piena, se le compatibili sono almeno tre: con quattro, cinque o sei la
    pagina che chiude il giro si completa con una di quelle appena viste. Prima restava corta, e
    con quattro una pagina su due aveva una carta sola; peggio, le pagine si alternavano sempre
    uguali e i pesi non contavano più (revisione della PR). Con sei o meno il giro nuovo pesca
    tra tutte, rifiutando solo una pagina identica a quella sullo schermo: altrimenti con sei le
    stesse due terne si alternerebbero per sempre. Ogni pagina cambia comunque almeno una carta
    rispetto alla precedente. Anche la varietà per categoria guarda tutta la pagina,
    giro vecchio e nuovo insieme.
  - Tecnica: la richiesta manda `exclude` (le già viste del giro) e il nuovo `onScreen` (quelle
    sullo schermo); la risposta dice `newRound` al posto di `poolExhausted`. La pagina, dopo una
    risposta con `newRound`, ricomincia la cronologia da quella pagina. La cronologia tenuta nel
    browser passa da 20 a 60 id, il massimo che l'API accetta: giri completi fino a 60 ricette.
- **Personale**, per chi ha un account. L'estrazione resta pura, deterministica e con un seed
  (`packages/domain/src/search/surprise.ts`, `taste.ts`), ma ogni ricetta ha un peso. I pesi si
  moltiplicano:

  | Segnale | Peso | Perché |
  | --- | --- | --- |
  | «Rifarei» (l'ultimo giudizio dato) | ×2,5 | Ti è piaciuta: deve tornare più spesso, ma non sempre |
  | Tra i preferiti | ×1,8 | Un segnale più debole del giudizio dopo averla cucinata |
  | «Così così» | ×0,6 | Non bocciata: esce, ma meno |
  | «Non rifarei» | mai | In «Sorprendimi» non esce; in «Altre idee» sì, perché lì segui l'ordine dei filtri |
  | Cucinata oggi, ieri o l'altro ieri | ×0,15 | Appena mangiata: quasi mai di nuovo |
  | Stessa categoria di quello che hai cucinato oggi, ieri o l'altro ieri | ×0,5 | Varietà |

  - Conta l'ultimo giudizio dato a una ricetta: un «non rifarei» seguito da un «rifarei» la
    riporta. «Ultimo» vuol dire della cottura più recente: un giudizio cambiato dopo su una
    cottura vecchia non ha una data sua, quindi non vince su una più recente. È raro; se servirà,
    una colonna `feedbackAt`.
  - I giorni sono di calendario, a Roma, non finestre di 24 ore: «ieri» è ieri anche se hai
    cucinato a mezzanotte meno un quarto.
  - Teniamo i pesi di partenza della richiesta. Le prove li confermano: una ricetta «rifarei» e
    preferita (×4,5) tra sei esce per prima circa una volta su due, contro una su sei del caso
    uniforme; una appena mangiata e piaciuta (2,5 × 0,15 × 0,5 ≈ 0,19) quasi mai. Non li
    alziamo: dentro un giro ogni ricetta esce comunque una volta, quindi il peso decide l'ordine
    del giro (cosa vedi prima), non quante volte una ricetta esce.
  - L'estrazione pesata usa le chiavi di Efraimidis–Spirakis (−ln u / peso, le più piccole per
    prime): con pesi tutti uguali è lo stesso mescolamento uniforme di prima. Dopo l'estrazione
    resta la varietà tra le tre carte: una per categoria finché si può.
  - L'API legge le cotture degli ultimi 60 giorni, più tutte quelle più vecchie che hanno un
    giudizio: «non rifarei» vale per sempre, non per due mesi. Legge anche i preferiti, sempre
    della sola persona collegata
    (ogni query filtra per `ownerPrincipalId` / `principalId`), con la categoria principale della
    versione cucinata (la prima per slug, come sulle card). Gli ospiti, che non hanno né storico
    né preferiti, hanno l'estrazione uniforme.
  - Una ricetta cancellata dopo averla cucinata conta ancora per la varietà: la sua categoria è
    quella della versione cucinata.
- **Perché te la proponiamo**: ogni carta di «Sorprendimi» mostra al primo posto al massimo una
  ragione personale, dagli stessi dati del peso: «Ti era piaciuta», altrimenti «Tra i tuoi
  preferiti», altrimenti «Qualcosa di diverso da ieri» (o «da oggi», «dall'altro ieri»). Una
  ricetta appena mangiata non dice «Ti era piaciuta», perché il peso la sta trattenendo. Le
  ragioni personali non compaiono in «Altre idee», che non usa i pesi.
- Se tutte le compatibili sono «non rifarei», «Sorprendimi» lo dice e offre «Altre idee».

## Pagina ricetta, tag e modalità cucina (18/12/2026)

- **Pagina ricetta**: la proprietaria: «un mega mess, non si capisce nulla», «i pulsanti in fondo
  sono un bordello». Ora l'ordine è:
  1. titolo, chi l'ha scritta, tag e dati (tempi, difficoltà, resa);
  2. le azioni principali subito sotto: «Cucina passo passo» (l'unico pulsante arancione) e
     «Crea la lista della spesa» / «Aggiungi a una lista», a contorno;
     (dal 22/12/2026 «In lista» e «In calendario»: «Interfaccia: le azioni della ricetta e lo storico»);
  3. ingredienti e procedimento, poi il costo su tutta la riga;
  4. in fondo «Fonte e crediti»: da dove viene, il link all'originale, il testo originale degli
     ingredienti e le versioni.
- **Preferiti**: un cuore sulla riga del titolo, senza testo. È un pulsante a interruttore
  (`aria-pressed`) che si chiama «Preferita» per i lettori di schermo; al passaggio del mouse dice
  «Aggiungi ai preferiti» o «Togli dai preferiti». Pieno e arancione quando è tra i preferiti.
- **«Gestisci»**: accanto al cuore, solo per chi ha scritto o importato la ricetta. È una
  tendina come quelle della barra in alto (Esc la chiude): «Modifica la ricetta»,
  l'interruttore «Privata» (solo le ricette proprie; gli import restano pubblici) ed «Elimina».
  Su telefono resta l'ingranaggio senza la parola. L'interruttore usa una rotta nuova,
  `PUT /recipes/:id/visibility` (in aggiunta alle rotte della spec §20.3, che non si tocca):
  cambia chi la legge senza creare una versione nuova, con lo stesso controllo sui titoli
  pubblici doppi e lo stesso `expectedVersion`. Se la ricetta è già come chiesto risponde subito,
  senza cambiare la versione (così un nuovo tentativo dopo una risposta persa non è un
  conflitto); altrimenti controlla prima la versione e poi i titoli, così una richiesta vecchia
  risponde `VERSION_CONFLICT` e non «titolo già usato». Un import risponde 422. Mentre salva,
  l'interruttore e il cuore restano focalizzabili (`aria-disabled`, non `disabled`). La nota di
  «Gestisci» per gli import dice com'è davvero: pubblica, oppure solo tua quando la stessa
  pagina era già pubblica nel catalogo.
- **Tag delle ricette**: la proprietaria: «non ho capito come dai i tag, anche perché se le cose
  vengono importate dalle persone non vorrei che poi non avessero tag». Come funzionano ora:
  - i tag sono categoria, difficoltà, occasioni e caratteristiche (spec §7.3) e appartengono a
    una versione;
  - **ricette scritte a mano**: li sceglie chi la scrive, nel riquadro «Tag» in alto nel modulo
    (pulsanti a interruttore, non più caselle in fondo). Nessuna deduzione;
  - **il selettore**, uguale nel modulo, nella revisione dell'import e in «Modifica i tag», ha
    una sezione per tipo (Categoria, Difficoltà, Occasione, Caratteristiche) che si apre e si
    chiude come i filtri del catalogo (lo stesso `FilterSection`, con il numero delle scelte). La
    proprietaria: su telefono 28 pulsanti di fila erano una lista lunghissima. Una sezione con una
    scelta, o con una deduzione da controllare, parte aperta. Sotto la difficoltà una riga
    ricorda che premere di nuovo quella scelta la riporta a «Non indicata»;
  - **import da una pagina (JSON-LD)**: la categoria viene da `recipeCategory` quando tutte le
    etichette indicano la stessa; se la pagina non ne ha, dalle `keywords` che corrispondono
    tutte alla stessa; altrimenti dal titolo (la prima parola del nome del piatto che dice la
    portata: «Spaghetti al tonno» è un primo, «Pollo con patate» un secondo). Una
    `recipeCategory` che non sappiamo leggere, o che indica due portate, resta da scegliere.
    Le regole del titolo, dopo la revisione:
    - le parole brevi (fino a 4 lettere: «baba», «purè», «uovo») contano solo intere;
    - le preparazioni di base non sono una portata: «Pasta sfoglia fatta in casa», «Pasta
      brisée», «Pasta madre», «Pasta di zucchero» non danno niente, e contano solo le parole
      dopo;
    - «salata», «salati»… escludono i dolci;
    - un piatto che può essere dolce o salato (torta, crostata, muffin, frittelle, plumcake,
      biscotti; uovo) segue gli ingredienti del titolo: «Torta di patate» e «Torta pasqualina»
      sono piatti unici, «Frittelle di zucchine», «Frittelle di baccalà» e «Muffin salati al
      prosciutto» aperitivi (carne e pesce contano come verdure e salumi; «carne» solo intera,
      non «carnevale»),
      «Uovo di Pasqua al cioccolato» un dolce. Senza indizi resta quello che era («Torta di mele»
      è un dolce);
    - «Baba ganoush» è un aperitivo come l'hummus; le lasagne, anche vegetali, sono un primo;
  - **import da TikTok**: gli hashtag fanno da parole chiave, poi il titolo;
  - **difficoltà degli import**: nessuna fonte che leggiamo la dichiara. La stimiamo dal tempo
    di lavoro e dal numero di passaggi: fino a 20/45/90 minuti e oltre, fino a 3/6/10 passaggi
    e oltre, la media arrotondata per eccesso. Il tempo di lavoro è il lavoro attivo se c'è,
    altrimenti la più lunga tra preparazione e cottura (le fasi non si sommano, §7.5), e il
    totale solo quando non c'è nessuna fase. L'attesa non rende difficile una ricetta: un totale
    oltre 3 ore senza fasi è quasi tutto riposo (lievitazione, una notte in frigo) e non conta,
    così gli overnight oats (480 minuti, 2 passaggi) o un pane di 12 ore con pochi passaggi non
    diventano «Media». Senza tempo né passaggi resta «Non indicata»;
  - **tempi**: non li inventiamo. Restano quelli dichiarati e il totale non si calcola sommando
    (§7.5);
  - ogni valore dedotto è una proposta: nella revisione dell'import la nota dice da dove viene e
    accanto ai tag compare «Dedotta dal titolo…» o «Stimata dai tempi…», finché il valore è
    ancora quello dedotto: scelto un altro, la frase sparisce. Senza categoria la nota è un
    avviso («Da controllare»);
  - l'impronta che riconosce un import già fatto (`sourceContentHash`) si calcola su quello che
    dice la fonte, prima delle deduzioni: una deduzione migliore non sembra un cambio della fonte;
  - **pagina ricetta**: chi l'ha scritta o importata ha «Modifica i tag» accanto ai tag, con lo
    stesso selettore. Salvare crea una nuova versione con lo stesso contenuto, come «Modifica».
    «Modifica i tag» e «Gestisci» sono pulsanti, quindi hanno il raggio dei controlli
    (`--radius-control`, regola 10), e su telefono «Modifica i tag» è alto almeno 44 px;
- **Scostamento dalla spec §7.3** («la difficoltà non si ricava dalla durata»): per gli import
  senza difficoltà la stimiamo da tempo e passaggi, come ha chiesto la proprietaria, perché senza
  difficoltà la ricetta sparisce da «Zero sbatti». Resta una stima segnata come tale nella
  revisione, e l'arrotondamento per eccesso evita di proporre come facile una ricetta lunga.
- **Timer della modalità cucina**: la proprietaria: «il timer è molto brutto e non si capisce,
  compare su una cosa e ci sono min avvia lì ma non sono cliccabili». Ora ogni passaggio ha nella
  sua card un orologio rotondo: un anello che si svuota e i numeri al centro, con «Avvia»,
  «Pausa» / «Riprendi» e «Azzera», pulsanti con icona e bordo. Le durate scritte nel passaggio
  sono pulsanti da scegliere; «Altri minuti» per una durata propria. Un orologio per passaggio:
  «Azzera» lo riporta all'inizio. I timer degli altri passaggi restano in «Altri timer», con «Vai
  al passo». Il modello non cambia: istante di fine, tempo rimasto in pausa, sincronizzati in
  `CookingProgress` (§16.1). Con il movimento ridotto l'anello sparisce e restano i numeri
  (l'anello è un'eccezione scritta alla regola 19 di `docs/design.md`). Con le ore («1:30:00»,
  «10:00:00») le cifre si rimpiccioliscono per stare dentro l'anello. «Avvia» e «Azzera»
  scambiano i pulsanti: il focus passa a quello che prende il posto del premuto. Minuti scritti
  ma non validi (0, 700, lettere) non avviano niente: «Avvia» si spegne e sotto compare «Da 1 a
  600 minuti», invece di partire in silenzio con la durata del passaggio. La fascia «Timer
  finito» non lampeggia più e non ha più l'emoji della sveglia (regole 18 e 22).
- **Fine della cottura**: la proprietaria: «far comparire sotto una cosa non è ottimo». Con «Ho
  finito» i passaggi lasciano il posto a una sola card, «Com'è andata?» (era «Hai cucinato?»,
  §16.1), centrata: rifarei / così così / non rifarei, nota privata, persone e dispensa come
  prima, e sotto «Salva» (era «Sì, ho cucinato»). «Torna ai passaggi» riporta indietro, con il
  focus sul titolo del passaggio; la card resta in memoria, così giudizio e nota scritti restano
  lì al ritorno. Dopo «Salva» la cottura è finita: «Torna ai passaggi» sparisce, e non si può
  salvare una seconda volta (né togliere due volte gli ingredienti dalla dispensa). I timer
  ancora accesi restano sopra la card, con la fascia «Timer finito» quando suonano. Gli ospiti
  vedono la stessa card con «Buon appetito!», senza salvare niente (confermato dalla
  proprietaria).
- **Le frasi della proprietaria**: «kind of», «I mean», «non lo so», colorate come il «Boh,»
  del marchio (parole in melanzana, punteggiatura in zucca, `Phrase` in
  `components/ui/Logo.tsx`). Per ora solo nella card «Com'è andata?»: il chip così così si legge
  «Kind of» e il sottotitolo è «I mean, dicci tu.». Lo storico continua a dire «Così così».

## Negozi vicini con OpenStreetMap (18/12/2026)

La proprietaria: «Dobbiamo veramente prendere i negozi vicini alla posizione». Prima un negozio si
sceglieva da un elenco (i negozi demo, solo con `DEMO_MODE`) o si scriveva a mano. Ora in «Boh,
negozio e prezzi» si cercano i supermercati vicini e se ne sceglie uno. Fonti, regole d'uso e
limiti sono in `docs/sources.md` («openstreetmap»).

- **Dove sei, in due modi**: «Usa la mia posizione» (Geolocation del browser, chiesta solo a quel
  clic: è il permesso del browser a fare da consenso) oppure un comune, un indirizzo o un CAP
  scritto e cercato con «Cerca» (niente ricerca mentre scrivi: Nominatim la vieta). Raggio 1, 2 o
  5 km, 2 per partire.
- **La posizione non si tiene**. Non è una deviazione: la spec §23.7 dice già
  «Coordinate usate per una ricerca non vengono archiviate come cronologia personale; conservare
  il contesto scelto», e facciamo così:
  - il browser arrotonda la posizione a tre decimali (circa 100 m) prima di mandarla;
  - il server la usa solo per le distanze di quella risposta: non la scrive nel database, nei log
    (che hanno solo il percorso) o nelle preferenze, e la richiesta è un POST, quindi non finisce
    in un indirizzo;
  - a OpenStreetMap va solo il **centro della cella** di 0,01° (circa 1 km) in cui cade, mai la
    posizione; la cache è indicizzata per cella e per l'hash delle parole cercate, senza persona,
    e la data di lettura è arrotondata al giorno, così non dice a che ora qualcuno ha cercato;
  - un **indirizzo scritto** (una via o un numero civico: può essere dove abiti) non entra nel
    database: la risposta di Nominatim resta solo nella memoria del processo per un giorno (al
    massimo 500 risposte), quanto basta a non chiedere due volte la stessa cosa. Comuni, frazioni
    e CAP vanno nella cache per 30 giorni;
  - nel browser restano solo i risultati a schermo; nessun `localStorage`.
  Si tiene **solo il negozio scelto**.
- **Negozio pubblico, contesto privato**. Il negozio fisico è un dato pubblico di OpenStreetMap:
  una riga di `stores` per negozio, senza proprietario, chiave `osm_id` (`node/123`), condivisa da
  chi lo sceglie. Il **contesto di vendita** invece è privato (`scope = private`, proprietario la
  persona, provider `manual`, `data_mode = manual`): i prezzi su quel negozio sono quelli che inserisci tu
  (spec §11.6), e nessun altro vede dove fai la spesa (§23.7). Scegliere di nuovo lo stesso
  negozio ritrova lo stesso contesto (indice unico su proprietario e negozio). Il limite è quello
  dei negozi tuoi: 50 in tutto, scritti a mano o trovati vicini. Ora entrambe le strade contano i
  contesti privati, sotto lo stesso lock: prima quella a mano contava i negozi con proprietario, e
  un negozio scelto vicino (che non ha proprietario) le sarebbe sfuggito.
- **Serve un account** per cercare e per scegliere, come per i negozi scritti a mano (decisione
  «Cosa serve l'account»): il contesto è privato, e un visitatore non deve consumare la parte di
  servizi OpenStreetMap che spetta all'app. Il visitatore vede il pannello per accedere.
- **Prezzi**: un negozio trovato così non ha prezzi automatici. La pagina lo dice («I prezzi di
  questo negozio non sono automatici: li inserisci tu»). Un'altra valutazione sulle fonti di prezzo
  delle catene è in corso; quando una fonte supererà il gate §11.8, il suo contesto pubblico potrà
  puntare alla stessa riga di `stores` grazie all'id OSM.
- **Contratti** (deviazione dalla tabella §20.5, che prevedeva coordinate facoltative su
  `GET /sales-contexts`): due rotte nuove, entrambe POST perché una posizione non stia in un URL.
  `POST /nearby-stores/search` (`NearbySearch` → `NearbyResult`) e `POST /nearby-stores/choose`
  (`NearbyChoose` → `SalesContext`, 201 la prima volta, 200 dopo). `SalesContext` ha in più
  `address` e `osmId`. Errori: luogo non trovato 422 (`fieldErrors.place`), servizi giù o
  spenti 503 `DEPENDENCY_UNAVAILABLE`, un negozio mai elencato 404.
- **Cosa mostriamo**: nome, marca (tag `brand`, altrimenti la catena riconosciuta), indirizzo e
  distanza, il più vicino per primo, al massimo 40. Le catene principali (Esselunga, Conad, Coop,
  Carrefour, Lidl, Eurospin, Penny, Aldi, Pam, Despar, Iper, Tigros, Bennet, MD, Crai, Sigma,
  Famila) si riconoscono da `brand:wikidata` (solo i due codici visti nei dati veri: Esselunga e
  Carrefour Express; non ne inventiamo altri), poi da `brand`, poi da `name`, sempre a parole
  intere («Ipercoop» è Coop, «Pamela» non è Pam). Un negozio senza nome ma con un indirizzo si
  chiama «Supermercato» o «Alimentari»; senza nome né indirizzo non si mostra. Dal 23/12/2026 la
  ricerca sta in un campo solo con l'elenco: «Negozio e prezzi, da capo».
- **Dove si sceglie poi**: il negozio scelto entra nell'elenco dei tuoi negozi (`GET
  /sales-contexts`), quindi compare da solo nel filtro «Negozio» di `/scegli`, nel costo della
  ricetta e nelle liste. In `/scegli` e nel costo c'è anche il link «Trova un negozio vicino».
- **Esportazione**: `/me/export` ora ha `stores`, i tuoi negozi (scritti a mano o scelti vicini).
  Prima mancavano anche quelli scritti a mano.
- **Migrazione** `0009_nearby-stores`: solo aggiunte (tabella `place_cache` con un indice GIN
  sulle risposte di Overpass, per ritrovare un negozio dal suo id quando lo scegli; colonne
  `stores.osm_id` e `stores.updated_at`, due indici unici, un vincolo). La versione precedente
  gira sullo stesso schema, quindi il ritorno automatico alla release precedente funziona.
- **Test**: parser di Overpass e Nominatim con fixture sintetiche, client (seconda istanza,
  una richiesta al secondo, code piene, al massimo due Overpass insieme), API con OpenStreetMap finto (cache, nessuna posizione salvata,
  account, negozio condiviso e contesti separati, prezzi a mano, servizi giù), pagina web e un
  e2e con il server di fixture (`PLACES_TEST_UPSTREAM`, vietata in produzione come
  `IMPORT_TEST_UPSTREAM`).

## Allergie e cibi che non mangi (18/12/2026)

La proprietaria: «Dobbiamo salvare allergie e cose che la persona non mangia e non proporgli
ricette con quelle cose». È il primo pezzo di §9.7 (restrizioni alimentari) e dei
`private_constraints` di §19.2.

- **Cosa si salva**: le allergie, scelte tra i 14 allergeni del Reg. (UE) 1169/2011, allegato II, e
  fino a 30 ingredienti del catalogo che la persona non mangia («coriandolo»). Il latte si chiama
  «Latte e derivati» (chiave `latte`), come la voce 7 dell'allegato: «latte e prodotti a base di
  latte (incluso lattosio)». Vale per latte e tutti i latticini, parmigiano compreso, **anche senza
  lattosio**: «latte senza lattosio», «mozzarella senza lattosio», «yogurt delattosato» contengono
  ancora le proteine del latte, quindi «senza lattosio» non toglie mai l'allergene (al contrario di
  «senza latte», che porta al massimo a «da controllare»). Le diete (vegetariano, vegano) restano
  nelle stanze, come prima: nel profilo non le ha chieste nessuno.
- **Domanda aperta per la proprietaria: l'intolleranza al lattosio.** Chi è solo intollerante
  potrebbe mangiare i prodotti senza lattosio e i formaggi stagionati, che «Latte e derivati»
  esclude. Si potrebbe aggiungere una voce separata e facoltativa, «Intolleranza al lattosio», che
  escluda i latticini con lattosio e lasci passare quelli senza. Per ora non c'è: servirebbe sapere,
  ingrediente per ingrediente, quali sono naturalmente senza lattosio, e scegliere dalla parte
  sicura è «Latte e derivati».
- **Solo con account** (§«Cosa serve l'account»): `GET` e `PUT /me/dietary` rispondono
  `ACCOUNT_REQUIRED` agli ospiti. Sono dati sulla salute: un ospite sconosciuto non li lascia sul
  servizio. In Impostazioni l'ospite vede il pannello compatto «Accedi». Il profilo è nel
  `preferences` dell'account (allergeni) e in `avoided_ingredients`; esportazione e cancellazione
  li includono, la cancellazione dell'account li porta via in cascata. Il `PUT` sostituisce tutto il
  profilo, senza versione: lo modifica una persona sola, dalla sua pagina.
- **Gli allergeni stanno sugli ingredienti** (`ingredients.allergens`, `may_contain`, migrazione
  0010), scritti a mano in `seed-data/ingredients.json` e riallineati dal seed a ogni avvio.
  `allergens` mancante vuol dire «non ancora controllato», cioè ignoto: una ricetta con quell'ingrediente
  non è mai «compatibile» con un'allergia. `mayContain` («può contenere», le tracce) è per i
  prodotti generici fatti spesso con un allergene: l'olio di semi (arachidi, soia), il dado
  (sedano, glutine, soia), il cioccolato fondente (latte, frutta a guscio). **Le tracce escludono
  come un allergene certo** (decisione presa per la proprietaria, come nel progetto del catalogo
  `docs/algoritmi/alimenti.md` §7.1): per chi è allergico alle arachidi una ricetta con l'olio di
  semi generico non viene proposta, e il badge dice «Contiene: arachidi», la nota «può contenere». Aggiunti 19 ingredienti per poterli escludere o riconoscere
  (coriandolo, cumino, curry, cetriolo, arachidi, burro di arachidi, nocciole, pistacchi, anacardi,
  semi di sesamo, senape, salsa di soia, tofu, gamberi, cozze, vongole, calamari, merluzzo, funghi
  porcini). I pinoli non sono frutta a guscio per il regolamento: restano senza allergene.
- **Ingredienti non riconosciuti** (righe importate senza ingrediente del catalogo): si leggono le
  parole della riga («pecorino», «gamberi», «farina» ma non «farina di riso», «noci» ma non «noce
  moscata»; `packages/domain/src/dietary/allergens.ts`). Una parola che tradisce un allergene basta
  per «Contiene». Se non c'è nessuna parola utile, la ricetta resta «da controllare», mai sicura.
  «Senza glutine» scritto in una riga non riconosciuta non rende sicura la ricetta: la porta a
  «da controllare».
- **Le parole della riga aggiungono, non tolgono mai.** Anche su una riga collegata a un ingrediente
  del catalogo si leggono le parole, e ogni allergene che nominano si somma a quelli
  dell'ingrediente: «olio di arachidi» collegato all'olio di semi generico è olio di arachidi
  (l'allegato II non ha esenzioni per l'olio di arachidi), «burro di arachidi» collegato al burro ha
  le arachidi. Nessuna parola toglie un allergene dell'ingrediente: «latte di cocco» collegato per
  errore al latte resta latte, «spaghetti senza glutine» collegati agli spaghetti restano glutine.
  Meglio una ricetta nascosta per sbaglio che una proposta per sbaglio. I falsi amici più comuni
  delle ricette sono eccezioni nell'elenco delle parole: «zucchero semolato», «patate a pasta
  gialla», «lievito di birra», «calamarata», «lumachine», «farina di granoturco», «panelle»,
  «funghi portobello», «acetosella».
- **Tre esiti**, gli stessi delle stanze: *contiene* (un ingrediente obbligatorio con l'allergene o
  con le sue tracce), *da controllare* (solo quando non sappiamo: un ingrediente non riconosciuto o
  non ancora controllato, una riga non riconosciuta che si dice «senza glutine», o un ingrediente
  facoltativo o con un'alternativa che si può lasciare fuori) e *compatibile in base ai dati che
  abbiamo*. Non è una garanzia medica e l'interfaccia non lo dice mai.
- **Dove vale**: un solo filtro (`splitByDietary`, `packages/domain/src/dietary/gate.ts`) divide
  le ricette in proponibili, da controllare ed escluse prima di ogni classifica o estrazione; ogni
  pagina decide solo cosa fare di quelle da controllare.
  - *Boh, scegli tu* (`/recipe-search`): le ricette che contengono qualcosa sono tolte prima di ogni
    altro filtro (§13.3, passo 2) e non tornano mai per «riempire» lo schermo. Quelle da controllare
    non sono mai proposte sicure: finiscono in «Forse vanno bene» con il motivo. Sopra le proposte una
    riga dice quante ricette sono state tolte, con il link alle impostazioni.
  - *Stanze*: i vincoli della stanza ora hanno anche gli allergeni. Chi crea o entra in una stanza
    con un account parte dalla copia delle sue impostazioni (§14.2: «si propone una copia delle
    preferenze personali»), che vede e può cambiare solo per quella stanza. Cambiare le impostazioni
    non tocca le stanze già aperte. Suggerimenti e round rifiutano le ricette incompatibili, come già
    facevano con le diete.
  - *Ruota singola*: il riempimento non usa mai una ricetta che contiene qualcosa (vedi «Boh, sceglie
    la ruota»).
  - *Catalogo, preferiti, storico e pagina ricetta*: le ricette non spariscono, hanno il badge rosso
    «Contiene: latte e derivati, coriandolo» o quello giallo «Da controllare»; nella ricetta un riquadro
    sopra gli ingredienti dice cosa e perché.
- **Correzione di passaggio**: tonno sott'olio e acciughe stavano nel reparto «dispensa» e quindi
  risultavano vegetariani nelle stanze. Ora la dieta guarda anche gli allergeni: pesce, crostacei e
  molluschi non sono mai vegetariani, uova e latticini mai vegani.

## Boh, sceglie la ruota (18/12/2026)

La proprietaria: «Una modalità "sceglie la ruota" in cui inserisci a mano tu da solo delle cose e
ti esce qualcosa … e nella ruota singola prevedere un pulsante "riempila con qualcosa che
potrebbe piacermi", e si riempie da sola e poi l'utente può farla girare».

- **Pagina `/ruota`**, con la stessa ruota (`FortuneWheel`) e la stessa animazione delle stanze.
  Si scrivono fino a 12 idee qualsiasi (un piatto, «pizza da asporto», un ristorante), si tolgono
  una alla volta o tutte, e si gira con almeno due idee. La stessa idea due volte (maiuscole e
  spazi a parte) è rifiutata: raddoppierebbe la fetta per sbaglio.
- **Le idee restano nel browser** (`localStorage`), anche per gli ospiti: è una lista usa e getta
  di una persona, non serve al server e non c'è niente da condividere. Su un altro dispositivo la
  ruota riparte vuota. La chiave è **per account** (`boh.ruota.v1.account.<id>`), mentre gli
  ospiti ne condividono una (`boh.ruota.v1.guest`): chi entra col proprio account sul browser di
  un'amica non vede né sovrascrive la sua ruota, e uscendo si torna a quella dell'ospite.
- **L'estrazione avviene nel browser** (`crypto.getRandomValues`), non sul server come nelle
  stanze: lì il server estrae per far vedere a tutti lo stesso risultato, qui guarda solo chi gira.
- **«Riempila con qualcosa che potrebbe piacermi»** (`POST /wheel-fill`) porta la ruota a 8 idee,
  o a 12 se ne ha già 8 o più, con ricette del catalogo visibile a quella persona, senza quelle
  già sulla ruota. **Non ha un punteggio suo**: la proprietaria vuole un solo modo di consigliare
  in tutta l'app, quindi usa quello di Sorprendimi («Sorprendimi personale e senza fine»), cioè
  lo stesso profilo dei gusti (`tasteProfile`), gli stessi pesi (`surpriseWeight`) e la stessa
  estrazione pesata con le categorie alternate (`pickSurprise`). In
  `packages/domain/src/wheel-fill.ts` si aggiungono solo le regole di una ruota, che a
  differenza di Sorprendimi ha un numero fisso di posti:
  - prima il filtro unico per allergie e cibi che non mangi (`splitByDietary`, lo stesso di «Boh,
    scegli tu» e delle stanze): le ricette che li contengono non entrano mai, quelle «da
    controllare» entrano solo dopo tutte le sicure, con la nota;
  - le ricette cucinate oggi, ieri o l'altro ieri (lo stesso «di recente» del profilo) restano
    fuori: Sorprendimi le rende solo rare perché non finisce mai, la ruota ha al massimo 12
    posti e la proprietaria ha chiesto di saltarle;
  - «Non rifarei» non esce mai (peso 0), «Rifarei» e i preferiti escono più spesso, «Così così»
    meno;
  - ospiti: estrazione uniforme sul catalogo visibile, con le categorie alternate, senza storico,
    preferiti né allergie (servono un account). La pagina lo dice, con il link per accedere.
  Accanto a ogni ricetta la ruota scrive il perché con le parole di Sorprendimi («ti era
  piaciuta», «tra i tuoi preferiti», «qualcosa di diverso da ieri») o «da controllare». Se la
  ruota si ferma su una ricetta, «Apri la ricetta» porta alla sua pagina.
  Una prima versione aveva un ordinamento a fasce tutto suo (prima «rifarei» e preferiti, poi il
  resto): è stata sostituita prima della revisione, per non avere due modi di consigliare.
- **Nel menu sta in «Cucina»** (dal 23/12/2026 in «Decidi», con «Boh, decidiamo insieme»), subito dopo «Boh, scegli tu», come «Boh, sceglie la ruota»: è
  l'altro modo di decidere da soli cosa cucinare, non serve un gruppo. La ruota delle stanze resta
  dentro «Gruppi» («Boh, decidiamo insieme», modo ruota), perché lì ognuno mette un piatto e
  decide la stanza.

## Condivisione tra persone: case e gruppi (18/12/2026)

Progetto dell'issue #43, prima del codice: [`algoritmi/condivisione.md`](algoritmi/condivisione.md).
Anticipa R2, «Collaborazione persistente tra account» (spec §3, §17.1), e serve al calendario
condiviso (#29).

- **Il modello**: accanto ai gruppi (stanze), che restano come sono, nasce la **casa**: fino a 6
  persone con account, che condividono dispense, liste e calendario. Ogni dispensa, lista o
  calendario ha un solo padrone, una persona oppure una casa. Inviti e controlli d'accesso usano lo
  stesso codice delle stanze.
- **Le 13 domande aperte** (§14 del documento) le ha decise l'agente il 18/12/2026, **su delega
  della proprietaria** («prendi le risolvi tutte quante»). Si possono ancora cambiare:
  - fino a 5 case per persona;
  - il calendario di casa lo cambiano tutti;
  - gli inviti li creano gli amministratori; i link valgono per un uso solo di default;
  - gli amministratori sono tutti uguali, e non si resta mai senza;
  - chi entra vede il passato della casa;
  - le allergie: lo diciamo chiaramente, con un interruttore personale, e l'avviso «Qualcuno a
    tavola non può mangiarla» compare solo con almeno altre due persone a tavola;
  - le esigenze degli ospiti a tavola le vede solo chi le scrive, e si cancellano dopo 7 giorni;
  - chi cancella l'account lascia alla casa, senza nome, quello che ci ha scritto;
  - «Porta in casa» per dispense e liste;
  - la casa si elimina quando esce l'ultima persona;
  - aggiornamenti con polling;
  - il ponte dalla stanza alla casa arriva dopo il calendario.
- Ogni passo dell'implementazione aggiunge qui la sua voce, con gli scostamenti dal documento.

## Catalogo di alimenti e unità: decisioni su delega (18/12/2026)

Il progetto è in `docs/algoritmi/alimenti.md` (issue #38, PR #47). La proprietaria ha delegato
tutte le sue domande («prendi le risolvi tutte quante e mi apri pr»): le 14 decisioni sono nel §13
del documento, ognuna «decisa su delega della proprietaria, 18/12/2026, si può cambiare». In breve:

- lista di base nostra (circa 400 alimenti), con Wikidata e USDA come aiuto; Open Food Facts solo
  per i prodotti; CREA per ora no;
- l'allergene «lattosio» diventa «Latte e derivati» (il latte senza lattosio conta come latte),
  con l'«Intolleranza al lattosio» a parte: è una correzione per la PR #46;
- tre reparti nuovi: pane e forno, bevande, spezie e condimenti;
- una riga di una ricetta salvata cambia alimento da sola solo da «non riconosciuta» a
  riconosciuta, senza versione nuova;
- obiettivi: 99% di precisione sugli abbinamenti automatici e 85% di righe senza domande, anche
  su una parte del corpus scritta prima delle regole.

## Il motore dei consigli (18/12/2026)

Progetto per l'issue #39, prima del codice: [algoritmi/consigli.md](algoritmi/consigli.md). Un
solo motore per Sorprendimi, la home, il riempimento della ruota, il calendario e le stanze:
filtri rigidi, un peso fatto di fattori che si moltiplicano, un'estrazione pesata con seme, a giri, con varietà, e
una frase sola per proposta.

Le domande aperte le ha decise l'agente su delega della proprietaria, scegliendo l'opzione più
prudente; sono nel §12 del documento e si possono cambiare. Le due principali:

- **Gruppi**: «non dispiace a nessuno». Conta la persona meno contenta, con un decimo della media
  per gli spareggi; un «non rifarei» di chiunque a tavola toglie la ricetta.
- **Risparmio e gusti**: prima i gusti. Il costo sposta una ricetta al massimo del 10%, quindi
  conta solo tra ricette quasi alla pari, tranne con «Risparmio» acceso.

Due decisioni cambiano quello che c'è oggi, quando arriverà il codice:

- **Appena cucinata**: una ricetta cucinata oggi, ieri o l'altro ieri va in coda ovunque (esce
  solo se le altre non bastano), invece di pesare ×0,15 in Sorprendimi e nella home.
- **Il pasto**: la home propone per il pasto principale tutto il giorno, senza guardare l'ora, così
  gli ospiti la vedono uguale dalla mattina alla sera; Sorprendimi e ruota per il prossimo pasto
  principale.

Il codice non cambia con questo documento: i passi per arrivarci senza rompere niente sono nel
§11.

## La spesa: dai pasti al conto (18/12/2026)

Progetto dell'issue #40, prima del codice: [`algoritmi/spesa.md`](algoritmi/spesa.md). Dai pasti
scelti (una settimana del calendario, #29) a cosa comprare, dove e quanto costa. Usa il catalogo
di alimenti e unità (#38) e la condivisione in casa (#43).

- **Le scelte** (§13 del documento) le ha prese l'agente il 18/12/2026, **su delega della
  proprietaria**. Si possono ancora cambiare:
  - un negozio solo; due solo se si risparmiano almeno 5 € e i due negozi distano al massimo 1 km;
  - il prodotto più economico che va bene, ma la marca scelta si ricorda (per alimento e catena);
  - dopo Esselunga: Aldi, poi Penny e Lidl. Le fonti di sole offerte (Penny, Lidl, Eurospin)
    valgono solo sopra un prezzo pieno di un'altra fonte, mai come unico prezzo;
  - Esselunga: API del sito (decisione già presa dalla proprietaria), ma la fonte resta
    `evaluating` finché la proprietaria stessa non confronta 20 prodotti con il suo negozio dopo
    aver verificato il suo indirizzo (spec §11.8). Gli agenti non possono farlo. Se i prezzi
    coincidono con quelli del negozio predefinito letto dall'adapter, la fonte si accende come
    «Esselunga online»; se no, resta spenta;
  - quantità ignote in dispensa: si chiede, e una domanda saltata lascia la riga senza prezzo;
  - le scelte di marca sono di chi possiede la lista (persona o casa);
  - carte fedeltà per catena, nell'account;
  - i pasti del calendario non ancora cucinati prenotano la loro parte di dispensa;
  - un prezzo online usato per un negozio fisico è indicativo.
- **Scostamenti dalla spec** che il documento propone:
  - i pasti del calendario prenotano la dispensa, mentre in R1 la spec non prenota mai (§10.4);
  - per la spesa divisa una soglia di risparmio e una distanza massima al posto di un costo degli
    spostamenti esplicito (§17.2);
  - un prodotto o una marca scelti dall'utente vengono prima del costo, come nell'ordine della
    spec §9.6; la spec §12.3 li mette solo come spareggio;
  - Esselunga si confronta con il negozio della proprietaria, non con il negozio predefinito
    `SULT` letto dall'adapter (§11.8 chiede lo stesso contesto): vale solo se i prezzi coincidono.
- **Cose da correggere nel codice** trovate scrivendo il documento: appendice A.10.
- Ogni passo dell'implementazione aggiunge qui la sua voce, con gli scostamenti dal documento.

## Codice a barre: progetto (18/12/2026)

Il progetto della lettura dei codici a barre (issue #42) è in
[`algoritmi/codice-a-barre.md`](algoritmi/codice-a-barre.md). Sette scelte, delegate dalla
proprietaria e motivate lì («Decisioni»), tutte **decise su delega della proprietaria, 18/12/2026,
si può cambiare**:

- **iPhone e Android**: si usa il lettore del browser dove c'è (Chrome su Android e pochi altri) e
  altrimenti una libreria WebAssembly (`barcode-detector` con `zxing-wasm`), caricata solo quando si
  preme «Scansiona». Il numero si può sempre scrivere a mano, e al server arriva solo il numero.
- **Open Food Facts** va bene per nomi e quantità dei prodotti, non per i prezzi, con
  l'attribuzione ODbL su ogni prodotto e una cache nostra (30 giorni i trovati, 7 i non trovati,
  al massimo 10 richieste al minuto).
- **Nessun contributo a Open Food Facts** nella prima versione: un codice sconosciuto diventa un
  codice privato di chi l'ha scansionato.
- **Licenza ODbL**: mostrare i dati di Open Food Facts con l'attribuzione è un «Produced Work», la
  stessa lettura proposta per Open Prices in [`sources.md`](sources.md). La cache non si
  ridistribuisce; se un giorno la pubblicassimo come database, uscirebbe sotto ODbL. La fonte si può
  accendere quando la PR dell'adapter ha scritto le evidenze in [`sources.md`](sources.md).
- **User-Agent**: `BohFame/<versione> (+https://github.com/BIA3IA/boh-fame)`, con l'indirizzo del
  repository come contatto e nessuna email personale.
- **Il modulo facoltativo di Open Food Facts** su come si usa l'API per ora non si compila.
- **Limite nuovo**: al più **30 ricerche di codice al minuto per persona**
  (`LIMITS.barcodeLookups`). La spec (§23.6) non prevede un limite per questa azione.

Non c'è ancora codice: l'ordine dei lavori è nell'appendice del documento.

## Il frigo che si svuota (18/12/2026)

Progetto dell'issue #41, prima del codice: [`algoritmi/frigo.md`](algoritmi/frigo.md). Serve a
«Da ricomprare» (#30) e alla dispensa (#33); usa il catalogo degli alimenti (#38) e la casa
condivisa (#43).

- **Il modello**: la dispensa contiene solo fatti (spesa, ricetta cucinata, «Finito», correzione,
  «Buttato», risposte). Le stime di quanto resta e di quando finisce si calcolano dagli eventi, si
  mostrano come «stima» con la loro fiducia, e non cambiano mai la dispensa. Una quantità
  sconosciuta resta sconosciuta.
- **Le domande aperte** (§12 del documento) le ha decise l'agente il 18/12/2026, **su delega della
  proprietaria**. Si possono ancora cambiare:
  - al massimo una domanda al giorno per persona, solo dentro l'app;
  - prima «Sta finendo» e «Da ricomprare»; le scadenze nella stessa prima versione, ma solo come
    date proposte che si confermano;
  - nessuna notifica fuori dall'app (spec §3.2);
  - il ritmo impara dai cicli di cui si conosce la fine, non dai soli intervalli tra acquisti;
  - una stima non cambia mai la dispensa, e una scorta con quantità sconosciuta non entra mai da
    sola in «Da ricomprare»;
  - la data proposta è la più prudente del catalogo; quella stampata vince;
  - nella lista sono già selezionate solo le voci da un fatto o da una stima con fiducia alta.
- «Sta finendo» per stima e le domande «in bilico» si accendono solo quando la simulazione del §9
  raggiunge gli obiettivi; le parti fatte solo di fatti (eventi, «Da ricomprare» da finito o sotto
  soglia, date proposte) non aspettano. Ogni passo dell'implementazione aggiunge qui la sua voce, con i valori
  regolati e gli scostamenti dal documento.

## Dati di OpenStreetMap tenuti nei negozi (18/12/2026)

Deciso su delega della proprietaria («prendi le risolvi tutte quante»), si può cambiare: nome,
indirizzo e id OSM dei negozi scelti restano in `stores`, con l'attribuzione «© OpenStreetMap
contributors» dove si mostrano. Non li ridistribuiamo come database; se mai lo facessimo, con
licenza ODbL. Dettagli in `docs/sources.md`, «openstreetmap». Stessa lettura («Produced Work»
con l'attribuzione) per le stime che usano Open Prices, che era rimasta aperta.

## Importare le ricette (18/12/2026)

Progetto per l'issue #44, prima del codice: [algoritmi/import.md](algoritmi/import.md). Già
scelto dalla proprietaria: per TikTok il video lo carica l'utente insieme al link, senza `yt-dlp` e
senza scaricare niente da TikTok; il server estrae l'audio, lo trascrive con whisper.cpp sulla
macchina, unisce trascrizione e didascalia, poi cancella video e audio.

Le altre domande le ha decise l'agente su delega della proprietaria, scegliendo l'opzione più
prudente: sono nel §12 del documento, ognuna «decisa su delega della proprietaria, 18/12/2026, si
può cambiare». In breve:

- **siti**: JSON-LD, poi microdata, poi selettori per sito solo se servono, poi un'AI solo per le
  fonti con `sendToAIAllowed` (mai GialloZafferano), poi solo titolo e immagine. I siti fuori dal
  registro non si aprono;
- **segnalibro**: privato e fuori dal catalogo finché non scrivi la ricetta. È uno scostamento
  dalla regola «gli import salvati sono pubblici», perché un segnalibro non ha ingredienti;
- **tanti link**: fino a 20 in un riquadro secondario sotto il campo per un link solo (PR #55),
  con un resoconto per riga e nessun «Salva tutte»;
- **righe**: solo il lettore a regole di `alimenti.md`; ogni numero scritto da un'AI deve stare
  nel testo di partenza;
- **tag**: la categoria è obbligatoria per salvare un import;
- **whisper**: modello `small`, in un servizio a parte senza rete esterna, 1 thread con peso
  basso, una trascrizione alla volta in un secondo lavoratore dei job. Il video (fino a 100 MB e
  3 minuti) si aggiunge nella revisione di una bozza TikTok, dopo il link; 10 al giorno per
  account. Spento finché la prova non è rifatta su Drago Nero. Vince la didascalia; un numero
  sentito non è mai confermato da solo. La trascrizione resta solo nella bozza;
- **diritti**: una ricetta fatta dalle parole dette è pubblica come le altre da TikTok, con autore
  e link; la trascrizione intera non si pubblica mai.

Scostamenti, spiegati nel §12 del documento:

- **dalla spec §8.4**: l'AI che legge la pagina va oltre «niente tentativi di ricostruire a caso
  una ricetta». È spenta finché una fonte non la permette, e ogni suo numero si controlla;
- **dalla spec §8.5**: per salvare un import serve la categoria;
- **da «Ricette pubbliche»**: il segnalibro è privato;
- **da «Import da TikTok»** (17/12/2026) e dalla voce TikTok di `docs/sources.md`: da TikTok non
  scarichiamo ancora niente, ma il server tiene per pochi secondi il video che carichi tu e per al
  massimo 2 ore il suo audio. `sources.md` si aggiorna con il codice.

La prova di whisper.cpp (v1.9.6), su un audio sintetico di 57 secondi fatto con una voce
artificiale, su Drago Bianco: `small` impiega 32 s con 2 thread (60 s con 1), usa 0,84 GB e trova tutti i
12 dati della ricetta; `large-v3-turbo` q5_0 scrive quasi senza errori ma è 3,5 volte più lento.
I numeri sono nel §8 del documento.

## La voce dei video TikTok (18/12/2026)

Prima parte del progetto dell'import (PR #60, `docs/algoritmi/import.md` §7 e §12, decisioni 8–11 e
15): la ricetta detta a voce in un video TikTok. L'import di tanti link, il segnalibro e l'AI che
legge le pagine arrivano dopo. Come funziona: «Aggiungi il video» nella revisione di una bozza
TikTok, il video salvato dal telefono va al servizio `transcriber`, che tiene solo l'audio e cancella
il video, whisper.cpp (`small`, 1 thread) ascolta in un job, e dopo «È questo video?» le parole
riempiono i campi vuoti. **Spenta** (`TRANSCRIBE_ENABLED=false`) finché la prova non è rifatta su
Drago Nero (decisione 9): spenta, la pagina e l'API sono quelle di prima.

Scostamenti dal documento:

- **Un'immagine sola.** Il §7.4 prevedeva un'immagine a parte per `transcriber`. È invece la stessa
  `boh-fame`, avviata con il comando `transcriber` (`deploy/entrypoint.sh`): il comando di deploy
  di Drago Nero accetta un solo archivio e solo l'immagine `boh-fame`, e così resta com'è (§7.8: alla
  macchina serve solo il servizio nel compose e il limite di nginx sulla rotta del video).
  whisper.cpp e ffmpeg si compilano incrociati in uno stage che gira sulla piattaforma del builder,
  come lo stage di build: l'immagine arm64 si fa ancora senza emulazione. Il prezzo è il peso:
  l'immagine cresce di circa 500 MB (il modello è 488 MB), anche per `app`, che non li usa, e
  l'archivio di ogni deploy passa a circa 540 MB compressi.
- **ffmpeg compilato da noi, non quello di Debian.** Quello di Debian porta con sé un centinaio di
  librerie (codec video, rete, dispositivi). Il nostro (9.1, sha256 fissato) legge solo MP4/MOV e
  WebM/MKV, decodifica solo l'audio (AAC, MP3, Opus, Vorbis, FLAC, ALAC, PCM), scrive solo WAV e
  conosce solo il protocollo `file`: meno codice davanti a file che arrivano da fuori.
- **La trascrizione ha una colonna sua**, `recipe_drafts.transcription`, invece di
  `extracted.transcript`: ha uno stato (in coda, in ascolto, pronta, usata, scartata, non riuscita)
  che cambia mentre la bozza è aperta, mentre `extracted` è quello che ha dato la fonte. Se ne va
  con la bozza, come previsto.
- **I 10 video al giorno** si contano in una tabella `video_uploads` (account, bozza, ora): i video
  rifiutati non contano, una bozza cancellata non azzera il conto. Le righe si cancellano dopo 2
  giorni con la pulizia giornaliera.
- **I campi già scritti.** Le parole si uniscono al modulo com'è in quel momento, anche con le
  modifiche non ancora salvate, e riempiono solo i campi vuoti. Per un campo già scritto non
  compare una proposta accanto: il testo sentito si legge in «Cosa abbiamo sentito». Per gli
  ingredienti valgono «Forse manca» e le dosi diverse del §7.3.
- **I consigli** vanno nella descrizione breve, se è vuota: la ricetta non ha un campo note.
- **«Ho controllato dosi e tempi sentiti nel video».** Un numero sentito non diventa mai
  `confirmed` da solo (decisione 11): oltre allo stato `inferred` e alla nota «Sentito nel video»,
  per salvare una bozza con numeri sentiti serve questa spunta. Senza, l'API risponde 422.
- **Un WebM senza durata.** I WebM registrati da un browser non scrivono la durata
  nell'intestazione: allora si misura l'audio estratto, estraendo un secondo in più del limite per
  riconoscere un video troppo lungo.
- **Richieste lunghe.** Con la funzione accesa il server accetta richieste fino a 15 minuti, per i
  caricamenti lenti da telefono; spenta, i tempi sono quelli di prima.
- **Tentativi di caricamento.** I video rifiutati non contano nei 10 al giorno, ma ognuno costa un
  trasferimento e un `ffprobe`: i tentativi sono al massimo 20 l'ora per persona (`429`).
- **Spenta dopo l'uso.** Se la funzione si spegne quando una bozza ha già usato le parole del video,
  la revisione mostra ancora cosa è stato usato e la spunta «Ho controllato», che resta
  obbligatoria: i numeri sentiti sono già nel modulo.
- **10 audio in attesa e 20 minuti per ascoltarne uno**, non 30 e 10 come nel §7.2: la misura su
  Drago Nero (sotto) dà circa 3 secondi d'ascolto per secondo di video con 1 thread. Un video di
  3 minuti ne chiede circa 9 e mezzo a macchina scarica, troppo vicino ai 10; e 30 audio da 3
  minuti supererebbero le 2 ore, con gli ultimi cancellati prima del loro turno. Con 10 si sta
  sotto i 95 minuti. Deciso su delega della proprietaria, 18/12/2026, si può cambiare.
- **Scartare una bozza.** Non c'è ancora un modo di scartarla: l'audio di una bozza lasciata lì si
  cancella con la pulizia oraria (al massimo 2 ore). Cancellando l'account, l'app chiede subito al
  transcriber di cancellare l'audio in attesa.

Prova dell'immagine, il 18/12/2026 su Drago Bianco: l'immagine amd64 con gli strumenti veri ha
ascoltato gli 11 secondi del campione `samples/jfk.wav` di whisper.cpp (dal tarball fissato),
messo in un WebM e in un MP4 dal Chromium di Playwright, in circa 12 secondi a 1 thread, con 780 MB
di memoria al picco e la cartella di lavoro vuota alla fine. L'immagine arm64 si costruisce, ma qui
non si può avviare: va provata su Drago Nero prima di accendere la funzione (decisione 9).

Misura su Drago Nero, il 18/12/2026 alle 22 (arm64, macchina quasi ferma, i siti accesi): l'immagine
arm64 di questa PR, `whisper-cli` con il modello `small`, un audio sintetico di 45 secondi (una
ricetta inventata di 111 parole letta da espeak-ng, voce italiana, 16 kHz mono), con i limiti del
servizio (`--cpus 1`, `cpu_shares 256`, 1536 MB):

| Thread (e CPU) | Tempo | Memoria al picco |
|---|---|---|
| 1 | 141 s (3,1 volte l'audio) | 821 MB |
| 2 | 84 s (1,9 volte) | 800 MB |

Tutti i 9 numeri della ricetta (persone, grammi, pezzi, cucchiai, minuti) sono usciti giusti. Gli
errori sono su parole che la voce sintetica pronuncia male: «daio» per «d'aglio», «al vento» per
«al dente», «acruido» per «a crudo». Una voce vera dovrebbe andare meglio, la musica di sottofondo
peggio. Resta 1 thread: il secondo processore serve ai siti.

  Le frasi inglesi hanno `lang="en"`, così i lettori di schermo le pronunciano in inglese.

## La ricetta di oggi: stagione, feste e i tuoi gusti (18/12/2026)

La proprietaria: «un algoritmo di raccomandazione … basandoci anche sul periodo dell'anno». E
sulla riga «Spesa da finire»: «se fai vedere questo dai anche vedere accanto la ricetta a cui si
riferisce».

Prima la ricetta di oggi e le altre idee in home erano un mescolamento del catalogo pubblico con
il giorno come seed (`apps/web/src/features/home/today.ts`), uguale per tutti e cieco a stagione,
feste e gusti.

- **Dove**: il punteggio è puro e deterministico in `packages/domain/src/search/recommend.ts`
  (con i test); l'API è `GET /api/v1/recommendations/today` (contratto in
  `packages/contracts/src/recommendations.ts`). La home la usa al posto del mescolamento, che è
  stato tolto.
- **Candidate**: le ricette pubbliche e pronte, più quelle dell'account collegato. Anche le tue
  devono essere pronte: una ricetta «da rivedere» non è un'idea per stasera (la richiesta diceva
  solo «più le tue»).
- **Pesi**, moltiplicati come in «Sorprendimi»:

  | Segnale | Peso | Ragione sulla card |
  | --- | --- | --- |
  | Festa vicina (Natale, Capodanno, Pasqua, Halloween, San Valentino) | ×3 | «Per Natale», «Per Capodanno»… |
  | Picnic, da aprile a settembre | ×1,5 | «Per un picnic» |
  | Frutta o verdura di stagione, nessuna fuori stagione | ×1,5 | «Di stagione» |
  | Frutta o verdura chiaramente fuori stagione | ×0,35 | nessuna |
  | «Rifarei», preferiti, «così così», appena mangiata, stessa categoria di ieri | i pesi di «Sorprendimi» | «Ti era piaciuta», «Tra i tuoi preferiti», «Qualcosa di diverso da ieri» |
  | «Non rifarei» | mai | — |

  - **Finestre**, con il giorno a Roma: Natale dal 1° dicembre all'Epifania; Capodanno dal 26
    dicembre al 1° gennaio; Pasqua da due settimane prima a Pasquetta, con la data calcolata
    (computus gregoriano, `easterSunday`); Halloween dal 20 al 31 ottobre; San Valentino dal 7 al
    14 febbraio; picnic da aprile a settembre, con un peso più basso perché la finestra è lunga.
  - Più feste vicine insieme contano una volta sola: dal 26 dicembre una ricetta di Natale e di
    Capodanno vale ×3, non ×9, e dice «Per Capodanno», la finestra più stretta.
  - **Stagione**: un mese è «di stagione», «vicino» (il mese prima o dopo la stagione) o
    «chiaramente fuori». Contano solo gli ingredienti obbligatori: i facoltativi e le
    alternative si possono togliere o cambiare, quindi non dicono la stagione del piatto. Basta
    un ingrediente chiaramente fuori stagione per abbassare la ricetta (le zucchine a dicembre);
    i mesi vicini e gli ingredienti senza dati sono neutri: **ignoto resta ignoto, mai zero**.
  - La ragione è una sola: quella del fattore che ha spinto di più (festa ×3, «rifarei» ×2,5,
    preferita ×1,8, stagione o picnic ×1,5; a parità vince nell'ordine festa, stagione, gusti).
    «Qualcosa di diverso da ieri» parla solo se non c'è altro, perché trattiene le altre invece
    di spingere questa. Se niente l'ha spinta, la card non ha la riga: niente frasi di
    riempimento (`docs/design.md`, regola 14). Le ragioni corrispondono ai fattori usati
    (spec §13.4).
- **La tabella delle stagioni** (`season` in `packages/db/seed-data/ingredients.json`, colonna
  `ingredients.season_months`, migrazione `0009_ingredient-season`): scritta a mano dall'agente,
  dal calendario comune della frutta e verdura di pieno campo in Italia (centro-nord), senza
  consultare fonti esterne; per questo `docs/sources.md` non cambia. È volutamente prudente:

  | Ingrediente | Mesi |
  | --- | --- |
  | pomodoro, pomodorino, melanzana, peperone, fagiolini | giugno–settembre |
  | zucchina | maggio–settembre |
  | zucca | settembre–gennaio |
  | spinaci | ottobre–aprile |
  | porro | ottobre–marzo |
  | arancia | novembre–aprile |

  Restano senza stagione, quindi neutri: patate, cipolle, carote, aglio, sedano, limoni, mele,
  pere, banane, champignon, lattuga, rucola e le erbe, basilico compreso. Ci sono tutto l'anno,
  conservati o di serra, e dire «fuori stagione» sarebbe sbagliato. Restano neutri anche i
  piselli, perché «piselli surgelati» è un loro sinonimo, e il peperoncino fresco, perché
  «peperoncino» da solo è spesso quello secco. Il seed di produzione riallinea la
  tabella a ogni avvio: per cambiarla basta modificare il file. La colonna nuova accetta `null`
  e la versione precedente la ignora, quindi il ritorno automatico al rilascio precedente
  funziona.
- **Estrazione**: niente taglio alle «migliori N». La ricetta di oggi si estrae tra tutte le
  candidate con i pesi al quadrato; le altre idee tra tutte, con i pesi semplici e la varietà
  (una per categoria finché si può, contando anche la ricetta di oggi). L'estrazione pesata usa
  le chiavi di Efraimidis–Spirakis, come «Sorprendimi». Così le feste e la stagione si vedono,
  ma ogni ricetta può uscire. Con tre ricette di Natale su trentasei, quella di oggi è di Natale
  quasi un giorno su due (contro uno su dodici col caso), con sei due giorni su tre. Con venti
  ricette di zucca su ottanta, a dicembre le altre sono ancora due carte su tre. Quelle fuori
  stagione escono, ma molto meno.
  - Una prima versione estraeva solo tra le 6 e le 18 migliori. La revisione della PR ha
    mostrato che diventava una soglia rigida: con abbastanza ricette di stagione, quelle neutre
    non uscivano più per mesi.
- **Nove, non tre**: la richiesta parlava di «tre proposte», ma la home ne mostra nove (la
  ricetta di oggi e otto nel carosello) e le teniamo. La varietà per categoria vale su tutte e
  nove, finché le categorie bastano.
- **Stabilità**: il seed è il giorno a Roma, più l'account quando la classifica è personale. La
  home è la stessa per tutto il giorno; cambia se cambiano i dati (cucini qualcosa, aggiungi un
  preferito).
- **Ospiti**: solo il periodo dell'anno, nessuna ragione personale. Per gli account lo storico e
  i preferiti si leggono con la stessa query di «Sorprendimi», filtrata per l'account collegato
  (spostata in `apps/api/src/search/taste.ts`).
- **Catalogo vuoto**: al posto della ricetta di oggi c'è lo stato vuoto con «Importa una
  ricetta»; con poche ricette se ne mostrano quante ce ne sono. Se la richiesta fallisce c'è
  lo stato di errore con «Riprova», non quello del catalogo vuoto.
- **Aggiornamento**: la home rilegge le proposte quando cambia una ricetta o un preferito, e
  dopo aver cucinato o cambiato un giudizio nello storico.
- **Spesa da finire**: accanto a ogni lista lasciata a metà ci sono le sue ricette come piccole
  card (foto o disegno, titolo, link alla ricetta), al massimo due e poi «e altre N».
  `ShoppingListSummary` porta `recipes` (id, slug, titolo, foto, categorie) oltre a
  `recipeTitles`: solo le ricette che chi possiede la lista può ancora aprire, con la foto solo
  dove la fonte lo permette. Una ricetta cancellata resta solo nel titolo. Nelle liste delle
  stanze le card mostrano solo ricette pubbliche: chi legge non è l'host.

**Le allergie** (aggiunta del 18/12/2026, quando la ricetta di oggi e le allergie si sono
incontrate). La ricetta di oggi passa dallo stesso filtro di «Boh, scegli tu» e della ruota
(`splitByDietary`): un piatto che contiene un allergene dell'account, o un cibo che non mangia, non
esce mai. A differenza di quelle due, la home lascia fuori anche i piatti «da controllare», cioè
quelli con un ingrediente di cui non si sa ancora se contiene l'allergene: lì la persona ha chiesto
una lista e li vede in fondo con l'avviso, qui nessuno ha chiesto niente e un consiglio dubbio non
serve. Deciso su delega della proprietaria, 18/12/2026, si può cambiare.

## Prezzi delle catene dalle API dei loro siti (18/12/2026)

La proprietaria (18/12/2026): «Per i negozi dobbiamo veramente prendere i negozi vicini alla
posizione e poi tipo scrapare il sito o reverse-ingegnerizzarlo e prenderne le API, dei più
comuni almeno.» Dopo che le è stato detto che le condizioni d'uso possono vietarlo, la sua
decisione, riportata dall'agente che coordina il lavoro su Drago Nero: «per me possiamo anche
usare le API del sito perché tanto davvero non è che la userà chissà chi», e poi «dei vari
negozi intendo»: vale per tutte le catene, non solo Esselunga.

- **Cosa accetta**: il rischio di leggere i prezzi dalle API interne, anonime, dei siti delle
  catene, per un'app privata usata da lei e pochi amici. Nelle condizioni lette il 18/12/2026
  nessuna catena raggiungibile ha una clausola esplicita contro l'accesso automatico; le clausole
  trovate sono in `docs/sources.md` (Esselunga: «accordo vincolante per … l'utilizzo del Sito»,
  vendita «non … destinata ad attività imprenditoriale»; Eurospin e Penny vietano di riprodurre
  i contenuti senza consenso scritto, salvo uso personale; Carrefour non è leggibile perché
  Cloudflare blocca anche `robots.txt`).
- **Cosa resta vietato**, anche con questa decisione: login, account o carte fedeltà usati da
  un programma; aggirare CAPTCHA, sfide anti-bot (Cloudflare, reCAPTCHA) o blocchi; cambiare lo
  User-Agent per sembrare un browser; scaricare cataloghi interi; ripubblicare i dati delle
  catene come banca dati. Solo i prodotti approvati, una richiesta ogni pochi secondi, cache sul
  server, User-Agent che dice chi siamo.
- **Rischi residui**, che la proprietaria si prende:
  - blocco dell'IP del server di produzione da parte della catena (anche per tutto il sito);
  - API cambiate senza preavviso: l'adapter smette di capire le risposte e la fonte passa da
    sola a `degraded`;
  - una richiesta di smettere (diffida) dalla catena.
- **Se una catena obietta o ci blocca**: la fonte si spegne subito
  (`pnpm ops provider-status <chiave> disabled`), senza cercare strade alternative, e lo si
  annota in `docs/sources.md`.
- **Il gate della spec §11.8 resta**: ogni adapter diventa `enabled` solo dopo un campione di
  almeno 20 prodotti confrontati a mano con il sito nello stesso negozio o area, con offerte,
  pesi e pezzi coperti. La decisione apre l'uso delle API, non il gate. *(Dal 23/12/2026 non vale più per
  Esselunga: «Esselunga senza confronto a mano».)*
- **Esselunga** (la più promettente): adapter fatto, registrato `evaluating` con
  l'aggiornamento spento. Non passa il gate per due motivi che non dipendono da noi: la visita
  anonima dà i prezzi di un negozio predefinito (`SULT`) che il sito non nomina e **non
  mostra** a chi non ha verificato un indirizzo, e scegliere un'area richiede reCAPTCHA. Quindi
  il confronto a mano «nello stesso contesto» oggi non si può fare. Le strade sono in
  `docs/sources.md#esselunga--esselunga-spesa-online`.
- **Scostamento dal modello delle osservazioni**: i prezzi di un negozio online letti in quel
  momento hanno precisione `instant` (l'istante della lettura), non «giorno» come Open Prices.
  Un'osservazione per prodotto, giorno e prezzo: un nuovo giro nello stesso giorno non la
  duplica, un prezzo cambiato sì.
- **Ancora da decidere** al 18/12/2026 (risposte del 23/12/2026 in `docs/sources.md`, «Cosa ha deciso la
  proprietaria»): se usare prezzi che Esselunga **non mostra** ai visitatori anonimi (per Pam,
  dove il sito mostra i prezzi solo a chi è registrato, non li abbiamo nemmeno chiesti); chi fa
  il campione di 20 prodotti e contro cosa; quali catene dopo Esselunga (proposta: Aldi, poi
  Penny e Lidl).
- **Aggiornamento del 23/12/2026**: la proprietaria ha scelto di nuovo i siti; Aldi non le interessa,
  Lidl ed Eurospin coprono troppo poco. Vedi «I prezzi letti dai siti delle catene solo a chi ha un
  account».
- **Schema**: `provider_product_mappings.external_code` (migrazione `0009`, solo una colonna
  nuova che può restare vuota: la versione precedente funziona ancora con il database
  migrato). Serve perché Esselunga si legge per codice suo, non per barcode.

## Case condivise: prima versione (18/12/2026, issue #43)

Il progetto è `docs/algoritmi/condivisione.md`. La proprietaria ha delegato le domande del §14 e
le scelte prese il 18/12/2026 sono queste:

- fino a **5 case per persona**, con un selettore («Mie · Casa Milano · …»);
- **6 persone per casa** (`HOUSE_MAX_MEMBERS`, configurabile come i 12 delle stanze);
- dentro la casa **tutti cambiano tutto** quello che è della casa;
- gli **inviti** li creano gli amministratori; l'interruttore «Anche gli altri possono invitare»
  parte spento; un link vale **un uso** se non si sceglie altro (fino a 5);
- gli **amministratori sono tutti uguali** e non si resta mai a zero: se non ce n'è nessuno
  attivo, gestisce la casa il membro attivo entrato per primo;
- chi entra **vede il passato** della casa, mai il personale degli altri;
- **allergie**: dire chiaramente che chi vive con te può dedurle; un interruttore personale per
  mostrarle; l'avviso «Qualcuno a tavola non può mangiarla» solo con almeno altre due persone a
  tavola;
- le esigenze degli **ospiti a tavola** le vede solo chi le scrive e si cancellano 7 giorni dopo
  il pasto;
- chi **cancella l'account** lascia alla casa le righe che ha scritto, senza nome; la sua
  esportazione contiene solo le sue righe;
- dispense e liste personali si possono **portare in casa**; tornano indietro solo **copiandole**;
- l'**ultima persona** che esce elimina la casa dopo una conferma;
- la lista di casa si aggiorna **ogni 4 s** (polling con ETag), niente SSE;
- il **ponte stanza → casa** non è in questa versione.

### Cosa c'è in questa versione

Il passo 2 e il passo 3 del §13: case, membri, ruoli, inviti, uscire e togliere, dispense e liste
di casa con il filtro d'accesso comune, «Porta in casa» e «Copia tra le mie», spunte con nome e
contatore proprio, coda delle spunte senza rete, cancellazione e pulizia. Il calendario è #29.

### Dove ci si scosta dal documento

- **Niente `rooms.house_id` e niente `house_recipe_shares`.** Servono al ponte stanza → casa e
  alle ricette condivise con la casa, che arrivano con il calendario. Le colonne si aggiungeranno
  con la loro migrazione. Finché non c'è la condivisione delle ricette, una lista di casa
  calcolata con una ricetta privata di Anna si legge da tutti (il titolo è salvato nella lista),
  ma se la ricalcola Marco la ricetta non gli è visibile e il ricalcolo risponde 404.
- **Allergie e ospiti a tavola rimandati.** Le esigenze alimentari (#24) non sono ancora nel
  codice, e gli ospiti a tavola sono dei pasti del calendario. L'anteprima dell'invito dice già
  «chi vive con te può dedurle dalle ricette escluse»; l'interruttore personale e l'avviso
  «Qualcuno a tavola non può mangiarla» (con almeno altre due persone a tavola) arrivano con #24
  e #29.
- **Due colonne in più.** `house_members.invited_by_member_id` serve a scrivere «entrato con il
  link di Giulia» anche dopo che il link è stato revocato o pulito (§5.2 lo chiede, la tabella del
  §3.4 non lo elencava). `shopping_lists.notice` tiene la riga «Calcolata con la dispensa di una
  casa da cui sei uscita» (§6.2).
- **Eliminare una dispensa di casa** segue la regola delle liste: per sempre solo chi gestisce la
  casa o chi l'ha creata; gli altri ricevono 403. Il documento lo diceva solo per le liste.
- **Le rotte.** `GET /pantries` e `GET /shopping-lists` restano «le mie», come prima; quelle di
  una casa sono `GET /houses/:id/pantries` e `GET /houses/:id/shopping-lists` (e `POST` per
  crearne). Le rotte di una singola dispensa o lista (`/pantries/:id`, `/shopping-lists/:id`)
  valgono per tutte e due grazie al filtro comune.
- **Un id malformato nel corpo** (per esempio `houseId` in «Porta in casa») risponde 422 come nel
  resto dell'API; nel percorso risponde 404, come chiede il §12.
- **Due amministratori che si tolgono il ruolo a vicenda.** Il lock sulla casa li mette in fila:
  il primo riesce, il secondo non è più amministratore e riceve 403. Quando invece ognuno toglie il
  ruolo a sé stesso, il secondo riceve 409 «Resteresti senza nessuno che gestisce la casa». In
  tutti e due i casi resta un amministratore.
- **Uscire da gestore implicito** (nessun amministratore, ero il primo entrato): non serve
  scegliere un successore, perché il prossimo membro entrato per primo gestisce da solo; se lo si
  sceglie, diventa amministratore.
- **Al più 20 link validi per casa**: abbastanza per qualunque casa vera, un limite contro gli
  abusi.
- **«Porta in casa» con una dispensa che non è della casa** (§7.4): la lista perde la dispensa e
  anche il «già in casa» che quella dispensa copriva, e porta l'avviso `pantry_not_in_house`
  («ricalcola»), perché le righe non comprendono ancora quello che la dispensa aveva.
- **Il filtro d'accesso dentro la scrittura (§8.7)** c'è dove una scrittura tardiva lascerebbe un
  nome sbagliato o sovrascriverebbe il lavoro degli altri: spunte, modifica di una riga, modifica
  di lista e dispensa. Aggiungere o togliere una riga, i lotti, i movimenti della dispensa,
  applicare un ricalcolo ed eliminare controllano l'accesso subito prima: una richiesta già
  partita da chi viene tolto proprio in quell'istante può ancora arrivare, ed equivale a farla un
  attimo prima. Accettato per ora: chiuderlo del tutto vorrebbe un lock sul membro in ogni
  scrittura.
- **Esportazione**: una riga aggiunta da me porta il suo testo finché nessuno l'ha cambiata (non si
  sa chi l'ha cambiata per ultimo, quindi anche una mia modifica lo nasconde); le spunte portano il
  nome della riga spuntata, che è della casa e che ho visto spuntandola.
- **La migrazione è `0014_houses`**: era nata come `0009_houses`, ma `main` ha preso la `0009`
  con i negozi vicini, poi la `0010` (allergie), la `0011` (la voce dei video), la `0012` (le
  stagioni degli ingredienti) e la `0013` (i codici dei prodotti delle catene); è stata
  rigenerata sopra quelle, con lo stesso contenuto.

## Cancellare l'account: i controlli tra tabelle aspettano la fine (21/12/2026)

Chi metteva un acquisto nella propria dispensa e poi passava la lista alla casa non poteva più
cancellare l'account (500, chiave esterna 23503); la pulizia notturna si fermava lì, e anche quando
due persone della stessa casa scadevano insieme. Una sola cancellazione tocca la stessa riga più
volte, e ogni volta Postgres ricontrolla tutte le chiavi della riga, anche verso righe già sparite.
L'ordine dipende da come è nato il database, quindi un ripristino da backup lo cambia.

- **I controlli aspettano la fine.** `erasePrincipals` (`apps/api/src/principals.ts`) cancella con
  `set constraints all deferred`: se alla fine qualcosa punta ancora a una riga sparita, la
  cancellazione fallisce intera. Vale per «Elimina i miei dati» e per la pulizia notturna.
- **Tutte le chiavi esterne sono `DEFERRABLE INITIALLY IMMEDIATE`** (tranne le tre delle opzioni di un pasto,
  che aspettano sempre la fine: passo 4a). Fuori da lì si controllano dopo
  ogni istruzione, come prima, anche con la versione precedente dell'app. Drizzle non lo sa dire
  nello schema: lo fa `runMigrations` dopo le migrazioni, una chiave alla volta, anche per quelle
  future. Un test controlla che non ne resti nessuna fuori.
- **Una persona per transazione**, nella pulizia: chi non si riesce a cancellare finisce nel log
  (`principal_not_erased`) e si riprova la notte dopo; il resto della pulizia va avanti.
- **Se la cancellazione fallisce si resta connessi.** Prima le sessioni erano già revocate.
- **Se incrocia chi sta scrivendo** (un'altra scheda, qualcuno della casa) e Postgres la interrompe per un
  deadlock, riprova da sola fino a tre volte. Dal 22/12/2026 riprova anche l'altra scrittura e
  l'ordine dei lock è uno solo («Scritture che si incrociano»).
- **Un alimento proposto e non ancora approvato è solo di chi l'ha proposto**: se ne va con l'account,
  insieme ai lotti e alle scorte che lo usano, anche nella dispensa di casa, dove nessun altro
  potrebbe leggerne il nome (deciso su delega della proprietaria, 21/12/2026, si può cambiare).

## Case condivise: l'interfaccia (19/12/2026, issue #43)

La seconda parte di #43 (la prima è il modello con le API, sopra). Scelte prese nel farla:

- **Dove sta la casa.** Una quarta sezione nella barra in alto, **Casa**, link diretto a `/casa`
  come Gruppi (una pagina sola: l'elenco delle case e, per ognuna, persone, link e impostazioni).
  Dispense e liste di casa restano in **Spesa**: in alto a Dispensa e Liste c'è il selettore
  «Mie · Casa Milano · …» (§3.3), che compare solo a chi è in almeno una casa. La scelta si ricorda
  per persona in questo browser (`bohfame.owner.<persona>`); una casa da cui si è usciti torna a
  «Mie» senza errori.
- **Chi non gestisce la casa** vede una spiegazione al posto dei comandi: chi può invitare,
  togliere, nominare o eliminare, con il nome di chi gestisce. Gli ospiti senza account vedono il
  pannello d'accesso, come per dispense e liste.
- **Invito.** `/casa/invito#<token>`, come le stanze: il token passa in `sessionStorage` e sparisce
  dall'indirizzo, così sopravvive all'accesso con PocketID nella stessa scheda e non finisce
  nell'indirizzo di ritorno.
- **Crea la lista** da una ricetta chiede «Per chi è la lista» («Per me», «Per Casa Milano») solo a
  chi ha una casa (dal 22/12/2026 è «Per chi», dentro «In lista»: «Interfaccia: le azioni della
  ricetta e lo storico»). Una lista di casa prende la dispensa in uso se è di quella casa, altrimenti
  l'unica dispensa della casa, altrimenti nessuna (§7.4). I selettori di dispensa (costo, «Boh,
  scegli tu», ricalcolo di una lista personale) mostrano anche le dispense delle proprie case, col
  nome della casa; il ricalcolo di una lista di casa solo quelle della sua casa.
- **Polling**: la lista di casa aperta ogni 4 s, la dispensa di casa e l'elenco delle liste di casa
  ogni 15 s, solo a scheda visibile, più lenti dopo gli errori (lo stesso `pollDelay` delle stanze).
  L'ETag lo usa il browser da solo, perché la lista di casa risponde `private, no-cache`.
- **Coda delle spunte** (§10.3, A.6) per tutte le liste, personali e di casa: la spunta mandata con
  la rete non porta contatore e vince l'ultima; quella che non è partita per mancanza di rete
  diventa «senza rete» e porta `expectedCheckVersion`. Su `CHECK_CONFLICT` la pagina dice chi ha
  cambiato la spunta e offre «Spunta di nuovo» (che, con la rete, vince), invece di riprovare da
  sola. Mentre ci sono spunte in coda si riprova ogni 5 s e chiudere la scheda chiede conferma.
- **Un cambio all'API, piccolo**: `checkedBy` di una riga di casa ora dice chi ha cambiato la
  spunta per ultimo anche quando l'ha tolta (prima era `null` per una riga non spuntata). Senza,
  la pagina non poteva scrivere «Mentre eri senza rete Giulia ha tolto la spunta al latte», come
  chiede il §10.3. Nessuna migrazione: la colonna `checked_by_principal_id` c'era già.

## La spesa: correzioni del motore (19/12/2026, issue #40)

Le correzioni 1, 2, 5, 6 e 7 di `docs/algoritmi/spesa.md` A.10. Le 3 (preferenze di marca) e 4
(una carta per catena) sono funzioni nuove e arrivano con i passi successivi. Cosa si nota:

- **La stessa ricetta in due pasti conta due volte** anche per le conferme (A.2). Una conferma
  «ne ho abbastanza» o «una confezione basta» data per il sale q.b. di un pasto non vale più quando
  la stessa ricetta si aggiunge un'altra volta: la lista lo richiede. Prima restava valida, perché
  la scala del requisito si contava una volta per revisione.
- **Una riga si somma nella dimensione dell'alimento** (A.3). «Aglio 10 g» e «2 spicchi» sono un
  fabbisogno solo, in teste, e trovano il prodotto del negozio; «2 patate» diventa 400 g di patate
  con il peso medio registrato, e l'assunzione lo dice («convertito con …»). Il percorso usa al
  massimo due conversioni registrate, anche attraverso una parola dell'alimento («spicchio»), e
  vale anche per i lotti della dispensa e per i formati dei prodotti (l'aglio in rete da 250 g
  copre un fabbisogno in teste). Cambia l'id di questi requisiti (`ing:patata:mass` invece di
  `ing:patata:count`): una conferma data prima per uno di loro si richiede una volta, e una lista
  già fatta con quella riga, al primo ricalcolo, la propone come riga nuova e mette la vecchia fra
  le «non più necessarie» (con la sua spunta, se c'era).
  **Scostamento da A.3**: quando non c'è un percorso verso la dimensione dell'alimento, la riga
  non diventa «unità non convertibile» ma resta un requisito a sé nella sua dimensione, come
  prima, così un prodotto venduto in quella dimensione la copre ancora (si perderebbero prezzi che
  oggi funzionano). Fra due unità il percorso è uno solo, nei due sensi, così andata e ritorno
  danno la stessa quantità. Le conversioni non hanno ancora un segno «stima» nei dati
  (`unit_conversions`): il requisito convertito non è ancora trattato come stima dal budget;
  arriva con il catalogo delle unità di `alimenti.md`.
- **L'avanzo di «una confezione basta» è ignoto, non zero** (A.8). Nel preventivo e nella lista
  l'avanzo di quella confezione è `null` («non si sa»): il contratto `leftover` di `PurchaseLine` e
  della riga di lista è diventato nullable. In un prodotto condiviso fra un «una confezione basta»
  e altri fabbisogni noti, la confezione intera non conta più come fabbisogno: le confezioni le
  decidono i fabbisogni noti (almeno una), quindi non si compra più una confezione in più. Il
  fabbisogno della riga è la parte nota; il costo va ai fabbisogni noti per quello che usano e il
  resto della confezione al fabbisogno ignoto. Al fabbisogno ignoto resta sempre qualcosa: se
  i fabbisogni noti riempiono le confezioni esattamente se ne compra una in più, e con un prodotto
  sfuso si aggiunge un'unità di vendita, come quando è da solo.
- **Prezzi pieni e sole offerte si leggono separati** (A.5). Ogni prezzo salvato può dire nella
  sua `provenance` `priceRole: "offer_only"`; senza la chiave è un prezzo pieno, come tutti quelli
  di oggi (manuali, demo, Open Prices, Esselunga). Il prezzo di un prodotto in un negozio, la
  copertura del negozio e l'elenco dei prodotti con un prezzo usano solo i prezzi pieni; le offerte
  si leggono a parte (`latestObservations(…, "offer_only")`), pronte per Penny, Lidl ed Eurospin.
  Oggi non cambia niente di visibile: nessuna fonte scrive ancora offerte sole. Unirle come
  `promotion` al prezzo pieno e gli «offerHints» arrivano con quelle fonti.
- **Una fonte non attiva non si legge mai** (§10, A.10 punto 7). Lo stato della fonte
  (`price_providers.status`) ora conta anche in lettura, non solo nell'aggiornamento: i negozi di
  una fonte `evaluating` o `disabled` non compaiono (elenco, dettaglio, preventivo: 404), e i suoi
  prezzi non entrano in nessun conto, nemmeno dentro un negozio visibile. Una fonte `degraded`
  resta leggibile: lo stato ferma solo l'aggiornamento, e i prezzi che aveva scritto (dopo aver
  passato il controllo) invecchiano con la loro freschezza. Spegnere una fonte
  (`pnpm ops provider-status <chiave> disabled`) ora la toglie subito anche dal sito. Una riga
  senza fonte (`provider_id` nullo, oggi nessuna) non ha uno stato da controllare e resta visibile.

## Catalogo, passo 1: le colonne (19/12/2026, issue #38)

Il passo 1 del §10 di `docs/algoritmi/alimenti.md`, migrazione `0015_catalog-columns`. Solo
aggiunte: colonne vuote o con un default, un enum con tre valori in più, una tabella nuova vuota.
Niente scrive ancora gli stati nuovi (passo 9) e niente li legge (passo 2). Scelte prese nel farlo:

- **La chiave unica vecchia di `unit_conversions` resta**, accanto a quella nuova con la taglia.
  Il seed della versione precedente fa `ON CONFLICT (ingredient_id, from_unit, from_unit_text,
  to_unit)`, e Postgres vuole un indice con esattamente quelle colonne: togliendola, il ritorno
  automatico alla versione precedente fallirebbe al seed. Finché c'è, due conversioni non possono
  differire solo per la taglia. Si toglie al passo 7 (uova per taglia), quando la versione
  precedente usa già la chiave nuova. È uno scostamento dal §10, che la voleva dentro la chiave
  unica già al passo 1.
- **I reparti nuovi stanno nell'enum del database ma non nei contratti** della spesa: l'API non
  li accetta e non li scrive ancora, così la versione precedente non ne legge mai uno. Se una riga
  della spesa ne avesse uno, l'API lo mostra come «altro». Entrano nei contratti col passo 3.
- **Provenienza dei sinonimi**: la migrazione segna `seed` tutti i sinonimi pubblici di oggi, non
  solo quelli ancora nel file (una migrazione non legge il file). Va bene così: finora solo il
  seed scrive sinonimi pubblici, quindi vengono tutti da lì, anche quelli tolti dal file in
  passato, che il seed del passo 7 cancellerà. I privati diventano `utente`. La colonna resta
  nullable: un sinonimo scritto da una versione precedente non ha provenienza, il seed lo segna
  `seed` se è nel file e non tocca mai quelli dell'operatrice.
- **Tipo del sinonimo** (`kind`): vuoto per tutti, «non classificato». Lo scrive il seed del passo 7.
- **Valori degli enum**: provenienza e tipo dei sinonimi con le parole del §4.3 (`seed`,
  `operatore`, `utente`, `wikidata`; `sinonimo`, `plurale`, …); stato dell'alimento (`approved`,
  `pending`, `merged`), taglia (`small`, `medium`, `large`) e metodo dell'abbinatore (`alias`,
  `variety`, `fuzzy`, `person`) in inglese come gli altri enum.
- **Vincoli in più**, oltre al rimando a se stessi: niente genitore di se stessi; «unito» se e
  solo se c'è il rimando; «accettato dal genitore» solo con un genitore; durata e riferimenti
  esterni sono oggetti JSON. Le catene e i cerchi si controllano nel codice (§3.6), non con un
  vincolo.
- **Un alimento privato sparisce con l'account** di chi lo possiede (`on delete cascade`, come i
  sinonimi privati). Il passo 9, quando nasceranno davvero, dovrà controllare che nessuna riga di
  altri lo usi.
- **Correzioni personali** (`recipe_ingredient_corrections`, §3.4): una per persona e riga, con
  l'alimento scelto e lo stato della proposta per la coda dell'operatrice (`pending` di default).
  Puntano alla riga di una revisione: portarle su una revisione nuova sarà compito del codice.
- **Metodo e versione dell'abbinatore** sulle righe: vuoti per le righe di oggi, nessun riempimento
  a posteriori. Li scrive l'abbinatore del passo 6.
- **Non ancora**: le varietà dichiarate (§6.3) e il legame «si compra come uovo» (§5.4), che il §10
  non mette al passo 1; arriveranno con i passi che li usano.

## Tanti link insieme: il resoconto (19/12/2026, issue #44)

Passo 1 del §10 di [algoritmi/import.md](algoritmi/import.md), come deciso nel §4 e nella
decisione 5 di quel documento. Nessuna migrazione.

- **«Hai tanti link?»** è una riga chiusa sotto il campo per un link solo. Aperta, è un riquadro
  dove incollarne fino a 20, uno per riga; le righe vuote non contano. Il pulsante è a contorno:
  l'azione principale della pagina resta «Importa» del link singolo. Se nel campo singolo si
  incollano più link, la pagina offre «Spostali in «Hai tanti link?»». Avviata l'importazione,
  il riquadro si richiude vuoto.
- **Una riga del resoconto per ogni riga incollata**, nello stesso ordine. Il cambio all'API: un
  link già più su nello stesso incollato non si toglie più, ma diventa un elemento `duplicate`
  con il codice nuovo `DUPLICATE_IN_BATCH`, che non si legge e non si riprova. Nel limite orario
  contano solo le pagine che si leggono davvero: non le ripetute, non le righe rifiutate subito,
  non le pagine già nel catalogo. Una riga che non è un link resta «Questa riga non è un link»
  anche se si ripete. Nel riquadro, una riga con più link (incollati da una chat) vale per più
  righe.
- **«Non importabile»** è solo un sito che non leggiamo o che è sospeso. Una pagina rifiutata da
  un sito che leggiamo, un link `http://` o un link TikTok che non porta a un video sono «non
  riuscita», con il loro messaggio.
- **In cima, i conti** («9 link: 2 in coda, 1 pronta, 1 già nel catalogo, …»), calcolati nella
  pagina dagli elementi; `counts` dell'API non cambia.
- **«In coda»** dice quante pagine al minuto legge la fonte: `ImportItem` ha il campo nuovo
  `sourceRatePerMinute`, preso dai limiti della fonte nel registro.
- **«Prossima da controllare»**: quando nella stessa importazione c'è un'altra bozza pronta,
  «Salva nel catalogo» apre quella, con in cima ««…» è salvata nel catalogo» e il link alla
  ricetta salvata. In fondo alla revisione una riga lo dice e offre «Salta, passa alla prossima»,
  che chiede conferma se il modulo ha modifiche non salvate. Senza altre bozze, salvando si apre
  la ricetta, come prima. Nessun «Salva tutte».
- **Arrivano dopo**: «3 righe da confermare» nella riga di una bozza, quando l'import passerà
  dall'abbinamento agli alimenti (§6.1); «Salva come segnalibro» e «Abbiamo trovato solo titolo e
  foto», con il passo 2 (il segnalibro, una migrazione).

## Caricamento di negozi e prezzi (19/12/2026)

Richiesta della proprietaria: due endpoint nascosti e autenticati, uno per vedere e aggiungere
negozi e uno per mandare prodotti con il prezzo, così un amico carica il suo catalogo alimentare e
il sito ha qualche prezzo vero. Come è fatto (`docs/ingest.md`):

- **Nascosti**: `/api/v1/ingest/*` esiste solo con `INGEST_TOKEN` (almeno 32 caratteri) sul server.
  Un token sbagliato o assente riceve `404`. Non è invisibile del tutto: una `POST` senza origine
  altrove nell'API riceve `403`, qui `404`, quindi chi prova può capire che il prefisso è speciale.
  Senza il token non ottiene comunque niente. Il token si confronta
  a tempo costante. Non passa dalla sessione, dal controllo dell'origine né dai limiti per persona:
  lo chiama uno script, non un browser. Più un terzo endpoint di sola lettura, gli ingredienti del
  catalogo, perché lo script sappia con quali chiavi abbinare i prodotti.
- **Una fonte a sé, spenta finché non è documentata**: tutto va sotto la fonte `ingest`, con lo
  stesso modello delle fonti automatiche (negozio pubblico + contesto di vendita, prodotto pubblico
  sull'id del chiamante, prezzo «provider» aggiunto una volta sola). Parte `evaluating`, quindi
  salva senza mostrare. Per questo un prodotto pubblico di una fonte non attiva ora non si vede più
  da nessuna parte (ricerca, prezzo a mano, candidati di un preventivo), come già i suoi negozi e
  prezzi: vale anche per Open Prices ed Esselunga, che sono in valutazione. Poi si guarda cosa è
  arrivato con `GET /stores` e `ops coverage ingest`, si scrive la provenienza in
  `docs/sources.md#ingest` e solo allora si accende. È la regola di `AGENTS.md`: nessuna fonte di
  prezzi attiva senza evidenze. (Superato il 22/12/2026: «I prezzi caricati si vedono».)
- **Solo prezzi pieni**: niente offerte né prezzi al kg in questa prima versione. Le offerte hanno
  bisogno di date e condizioni certe per ridurre un totale (spec §12.6); si aggiungono quando
  sappiamo cosa contiene il catalogo.
- **Freschezza di 7 giorni**, come i prezzi inseriti a mano, non le 24 ore delle fonti che si
  aggiornano ogni giorno: un carico una tantum, dopo una settimana, resta visibile ma non prova un budget.
- **L'abbinamento all'ingrediente lo dà chi carica** (`ingredientKey`) e diventa pubblico. È uno
  scostamento dalle fonti automatiche, dove ogni codice è rivisto a mano in
  `provider_product_mappings`: lì i prodotti sono pochi e scelti da noi, qui sono un catalogo
  intero. La fonte spenta finché non è controllata è la rete di sicurezza. Dal 22/12/2026 la chiave è
  facoltativa: «Prodotti caricati: l'alimento dal nome».

## Un import si salva solo con la categoria (19/12/2026, issue #44)

Passo 3 del §10 di [algoritmi/import.md](algoritmi/import.md), come deciso nel §6.2 e nella
decisione 7 di quel documento: è lo scostamento dalla spec §8.5 («l'utente può salvare una bozza
incompleta»), solo per la categoria. Nessuna migrazione.

- **Contratti**: `CommitDraftRequest` usa `ImportedRecipeInput`, cioè `RecipeInput` con almeno una
  categoria. Senza, `POST /recipe-drafts/:id/commit` risponde 422 con
  `fieldErrors["recipe.categories"]` = `CATEGORY_REQUIRED_MESSAGE`. Lo stesso vale per ogni
  versione successiva di un import salvato («Modifica», «Modifica i tag»: `POST
  /recipes/:id/versions`), altrimenti la categoria si potrebbe togliere dopo. «Salva la bozza per
  dopo» (`PATCH`) e le ricette scritte a mano non cambiano.
- **La categoria dedotta è proposta**: la bozza arriva già con quella scelta, con la nota «Dalla
  fonte. Controlla.» (o dal titolo, o dalle parole chiave), come prima. Si salva con un tocco.
- **Quando non si deduce**, la nota della bozza diventa un avviso («…: scegli tu la categoria, serve
  per salvarla»), e la sezione «Categoria» dei tag si apre già aperta, segnata «obbligatoria»
  (anche per chi usa un lettore di schermo: è nella legenda del gruppo). Se si preme «Salva nel
  catalogo» senza sceglierla, la pagina non manda niente: dice perché accanto alla sezione (un
  avviso legato al gruppo), la riapre se era chiusa e porta il fuoco sulla prima categoria. Un
  tocco su una categoria toglie l'avviso.
- **Una bozza di un altro** risponde 404 prima di guardare il corpo della richiesta: prima un
  corpo sbagliato dava 422 anche su una bozza non tua.
- Il pulsante resta attivo: uno spento non dice cosa manca.

## Appena cucinata in coda (19/12/2026, issue #39)

Primo cambio di comportamento del passo 4 di [algoritmi/consigli.md](algoritmi/consigli.md) §11,
la decisione 3 del §12. Una ricetta cucinata oggi, ieri o l'altro ieri (giorni di calendario a
Roma) non pesa più ×0,15 in Sorprendimi e nella home e non è più esclusa dalla ruota: **va in
coda**, ovunque. Esce solo se le altre ricette sicure non bastano a riempire la pagina, e sempre
dopo di loro. Sostituisce la riga «Cucinata oggi, ieri o l'altro ieri ×0,15» di «Sorprendimi
personale e senza fine» e il punto 3 di «Boh, sceglie la ruota».

- **Dove**: `packages/domain/src/recommend/gate.ts` divide le candidate in `propose`, `queued`,
  `toCheck`, `excluded` (appendice A.3); `draw.ts` riempie la pagina un gruppo dopo l'altro. Il
  peso `SURPRISE_WEIGHTS.cookedRecently` non c'è più: dentro la coda contano gli altri pesi dei
  gusti (una «rifarei» appena mangiata esce prima di una neutra appena mangiata), ma la frase non
  la loda mai («Ti era piaciuta», «Tra i tuoi preferiti»), come prima.
- **Sorprendimi**: le ricette in coda sono fuori dal giro. Non tornano alla fine di ogni giro come
  «ultime rimaste»; completano una pagina solo quando il giro, tra fresche e già viste, ha meno
  ricette di quante ne servono per una pagina. Quando le completano, girano tra loro con la
  stessa cronologia, così due pagine di fila non sono mai identiche se in coda c'è un'altra
  ricetta. `roundSize` le conta solo quando completano la pagina: se le altre sono esattamente
  quante ne servono per una pagina, la pagina mostra sempre quelle e dice «Sono le uniche
  compatibili con questi filtri», anche se c'è una ricetta appena cucinata che resta in coda. È
  la regola della coda; la frase non cambia in questa PR. «Altre idee» non cambia: le recenti dei
  14 giorni in fondo con «evita le recenti» (decisione 10).
- **Home**: la ricetta di oggi non è mai una appena cucinata, se ce n'è un'altra; le appena
  cucinate prendono solo gli ultimi posti rimasti. Se a un account restano solo ricette appena
  cucinate, la home le propone lo stesso invece di restare vuota.
- **Ruota**: le appena cucinate vengono dopo tutte le altre sicure e prima di quelle da
  controllare per le allergie. Il testo sotto «Riempila» ora lo dice.
- *Deciso su delega della proprietaria, 19/12/2026, si può cambiare* (il documento non lo dice):
  - una ricetta **da controllare** e appena cucinata resta da controllare, e nella ruota viene
    dopo le altre da controllare: la più prudente delle due posizioni;
  - nella home l'estrazione dà la chiave casuale a tutte le candidate come prima e poi mette in
    fondo la coda, invece di estrarre ogni gruppo con un seme a sé. Le probabilità dentro ogni
    gruppo sono le stesse, e le fotografie cambiano il meno possibile: esce la ricetta appena
    cucinata ed entra quella che la seguiva. Nella vita vera la home cambia di più, perché
    cucinare abbassa anche le ricette della stessa categoria (×0,5) e perché, se hai cucinato
    proprio la ricetta di oggi, cambia la prima estratta e con lei le altre.
- **Fotografie** (`recommend/golden.test.ts`): cambiano solo le righe con un account. Home e
  ruota: esce solo la ricetta appena cucinata ed entra quella che la seguiva, nello stesso ordine;
  nella ruota da 40 le appena cucinate compaiono dopo le sicure, prima delle «da controllare».
  Sorprendimi (36 e 80 ricette): il giro perde le ricette in coda (`pool=` da 33 a 31 e da 75 a
  70), quindi l'estrazione, che dà i numeri casuali in ordine di id sulle ricette del giro,
  cambia tutte le pagine; nessuna ricetta appena cucinata compare. Gli ospiti e il catalogo da
  10 ricette (nessuna appena cucinata) restano identici.

## Catalogo, passo 4: il catalogo delle unità (19/12/2026, issue #38)

Il passo 4 del §10 di `docs/algoritmi/alimenti.md`: il catalogo del §5.1 sta in
`packages/domain/src/units.ts`, e il lettore delle righe lo usa al posto delle sue due liste.
Nessuna migrazione e nessun cambio al seed. Prima di cambiare il lettore, un test
(`ingredient-line.lines.test.ts`, 107 righe sintetiche) ha fissato cosa leggeva; cambiano 19
righe, tutte in meglio (tabella nella PR). Scelte che il documento lasciava aperte, ognuna
**decisa su delega della proprietaria, 19/12/2026, si può cambiare**:

- **Le unità di oggi fuori dal §5.1 restano**, con un tipo: `fettina`, `mazzetto`, `foglio` sono
  pezzi; `ciuffo` e `bicchierino` sono di cucina; `cubetto` è una confezione (il cubetto di
  lievito di birra). Toglierle farebbe leggere peggio righe che oggi vanno.
- **«Etto»** (e «hg») entra fra le misure: vale esattamente 100 g, come il decilitro vale 100 ml.
  «2 etti di prosciutto cotto» oggi era «2 pezzi di etti di prosciutto cotto».
- **Abbreviazioni**: `gr`, `lt`, `chilo` come prima, più `cucch` (cucchiaio), `pz` (pezzo),
  `conf` (confezione). Niente `c` o `cc`: troppo facili da confondere.
- **«Pezzo» scritto resta testo** (`unit_text = pezzo`), non diventa l'enum `piece`: «un pezzo di
  zenzero» è un pezzetto, non uno zenzero intero, e con l'enum prenderebbe il peso di un alimento
  intero.
- **«Filetto» è nel catalogo, ma il lettore non lo legge ancora.** Oggi «filetti di acciuga» e
  «filetti di merluzzo» sono sinonimi, e leggendo «filetti» come unità non si abbinerebbero più.
  Entra con il sinonimo «acciuga» del passo 7, come dice il §6.1.
- **«Noce» e «dado»** sono segnate come anche alimento. Il lettore non conosce i sinonimi, quindi
  «1 noce di cocco» si legge ancora come una noce di «cocco», finché l'abbinatore del passo 6 non
  prova la frase intera. Una cosa però si fa già: per queste due parole «da» fa un'unità solo
  prima di un peso, così «1 dado da brodo» torna l'alimento «dado da brodo», che è un sinonimo
  (prima era 1 dado di «da brodo»). Per le altre unità «da» resta com'era («1 confezione da 6
  uova» è una confezione).
- **Un peso tra parentesi dopo un'unità** diventa la quantità solo quando non è ambiguo: per le
  confezioni («2 scatole di pelati (400 g)» = 800 g, come prima), dopo «da», o con un'unità sola
  («1 bicchiere (200 ml)»). Con più pezzi o cucchiai, «2 spicchi d'aglio (10 g)», non si sa se è
  per ognuno o in tutto: prima diventava 20 g, ora restano 2 spicchi e «10 g» va nella nota (§6.1,
  la seconda quantità va nella nota). Lo stesso per «2 bicchieri (200 ml)», che prima dava 400 ml:
  probabilmente giusto, ma era un'ipotesi, e una quantità inventata è peggio di un'unità non
  convertita. Il prezzo: finché l'alimento non ha una conversione sua per quell'unità (passo 7),
  queste righe restano da confermare nel preventivo (dal 24/12/2026 le confezioni si
  contano: «Un rotolo è una confezione»). Per le confezioni la regola di
  prima resta anche sotto l'unità: «mezza bustina di lievito (8 g)» dà 4 g, come prima, perché
  «1/2 bustina di lievito (16 g)» (8 g) è il caso più comune; si rivede con il corpus.
- **Dopo l'unità** il lettore legge anche «e mezzo» («1 cucchiaio e mezzo», «1 litro e mezzo»),
  e mette nella nota quanto è pieno il cucchiaio («raso», «colmo», «abbondante», «scarso») e quale
  cucchiaio («da caffè», «da tavola»). Sono righe del §2 dove prima l'unità si perdeva. Con un
  intervallo («2-3 cucchiai e mezzo») il mezzo non si somma: l'unità resta, e «e mezzo» va nella
  nota.
- **«Un po' di»** è q.b. (tipo indefinito del §5.1): prima era «1 pezzo di po' di prezzemolo».
  Solo quando è tutta la quantità, all'inizio o alla fine della riga: in mezzo è un avverbio
  («500 g di farina (più un po' per spolverare)», «pomodori un po' maturi») e la riga tiene il
  suo numero.
  «Per friggere» invece resta com'è: la riga non ha già un numero, e «olio per friggere» è un
  sinonimo. Lo scopo nella nota arriva con il resto del §6.1.
- **Le conversioni generali** del cucchiaio (15 ml) e del cucchiaino (5 ml), decisione 12, sono
  scritte nel catalogo, ma il motore dei costi non le usa ancora: cambierebbe i preventivi, e le
  conversioni sono del passo 7.
- **Cosa resta del §6.1** (quantità dopo il nome, «e mezzo» dopo il nome, «2/3 uova», parti,
  scopi, righe doppie, taglie) non è di questo passo: arriva con il corpus e l'abbinatore
  (passi 5 e 6).

## Solo ricette pronte, ovunque (19/12/2026, issue #39)

Secondo cambio di comportamento del passo 4 di [algoritmi/consigli.md](algoritmi/consigli.md)
§11: il filtro 2 del §4. Una ricetta **non pronta** non è mai proposta: né in Sorprendimi, né
nella home, né nella ruota, né nei suggerimenti delle stanze. Gli stati diversi da `ready` sono
tre (`recipe_status`): bozza (`draft`), da rivedere (`needs_review`), archiviata (`archived`).
Il documento li tratta allo stesso modo, e così il codice. Prima lo faceva solo la home, con una
condizione sua nella query.

- **Dove**: `readyOnly` in `packages/domain/src/recommend/gate.ts`, il primo dei filtri rigidi,
  prima delle allergie. Lo applicano `gate` (la ruota, con `planWheelFill`) e `picksForToday`
  (la home, la cui query non guarda più lo stato); `routes/search.ts` e `routes/rooms.ts` lo
  applicano alle righe lette, prima di tutto il resto. Nella home il filtro delle allergie della
  route viene prima, ma la home non conta le escluse, quindi l'ordine non si vede. Le candidate
  della home e della ruota ora portano lo stato, obbligatorio: lì una pagina che lo dimentica non
  compila. Sorprendimi e stanze invece chiamano `readyOnly` a mano, finché non passano dal motore
  (`recommend()`, appendice A.1).
- **I percorsi che leggono ricette per proporle**:
  - `POST /recipe-search` (Sorprendimi, «Altre idee», «Forse vanno bene»): cambia;
  - `POST /wheel-fill` (la ruota personale): cambia;
  - `POST /rooms/:id/suggestions` (i suggerimenti all'host): cambia;
  - `GET /recommendations/today` (la home): stesso risultato, ma il filtro ora è quello del motore.
  - Non cambiano: il catalogo e «Le mie ricette» (`GET /recipes`), che sono ricerca e devono
    mostrare al proprietario le sue bozze; `POST /recipe-estimates` (stime delle carte già in
    pagina); `POST /rooms/:id/rounds`, dove l'host sceglie le candidate a mano: una scelta non è
    una proposta.
- **Le ricette pubbliche non pronte** erano già invisibili a tutti (filtro 1, `publicRecipeSql`):
  il cambio riguarda le **proprie**. Oggi l'app crea le ricette già pronte e niente ne cambia lo
  stato, quindi in produzione nessuna pagina cambia: il filtro chiude la strada prima che bozze e
  revisioni arrivino.
- *Deciso su delega della proprietaria, 19/12/2026, si può cambiare* (il documento non lo dice):
  - anche **«Altre idee» e «Forse vanno bene»** tolgono le non pronte. «Altre idee» è ricerca
    (decisione 10), ma usa i filtri rigidi del motore (§11); tutte e due stanno nella stessa
    risposta di Sorprendimi, con gli stessi conteggi. Il catalogo invece no: lì il proprietario
    deve ritrovarle;
  - una ricetta non pronta **non è una candidata** (§1): non conta in nessun numero, come una
    ricetta che non puoi aprire. Né tra le escluse per le allergie («N ricette non te le
    proponiamo: contengono qualcosa che non mangi», `dietaryExcludedCount`), né in
    `candidateCount` e `roundSize`, né nelle incompatibili delle stanze;
  - **stanze**: il limite delle 200 righe lette resta fino al passo «le stanze passano dal
    motore», e il filtro viene dopo la lettura, quindi una bozza dell'host potrebbe occupare uno
    dei 200 posti. Oggi non succede (non ci sono bozze), e il limite sparisce con quel passo.
- **Fotografie** (`recommend/golden.test.ts`): i cataloghi sintetici da 36 e 80 ricette hanno ora
  5 e 13 ricette non pronte, scelte per posizione senza toccare il generatore, così il resto del
  catalogo è identico. Quello da 10 resta tutto pronto: le sue righe non cambiano, ed è il
  controllo. In nessuna riga nuova compare una ricetta non pronta. Righe cambiate:
  - **Sorprendimi** (36 e 80): il giro perde le non pronte (`pool=` degli ospiti da 36 a 31 e da
    80 a 67, degli account da 31 a 27 e da 70 a 58: `r036-31` era già fuori dal giro, «non
    rifarei» e appena cucinata). L'estrazione dà i numeri casuali in ordine di id alle ricette
    del giro, quindi cambiano tutte le pagine, anche quelle che non mostravano ricette non pronte;
  - **«Altre idee»** (36): le prime tre pagine sono identiche; dalla quarta l'ordine è lo stesso
    senza le cinque non pronte, quindi le pagine scorrono prima e il giro ricomincia a pagina 11
    invece che a 13. La riga `seeded:` non cambia, e contiene ancora ricette non pronte: è il
    sorteggio di base (`seededDraw`), non una pagina, e il filtro viene prima di lui;
  - **home** e **ruota** (36 e 80): ogni riga perde le non pronte che conteneva (fino a 4 nella
    home, fino a 8 nella ruota da 40) e ne entrano altre. Per la stessa ragione di Sorprendimi
    cambiano anche le righe che non ne contenevano: togliere una candidata cambia i numeri
    casuali di quelle che la seguono per id.

## I numeri delle foto nei passaggi (19/12/2026, regola nuova il 22/12/2026)

Alcuni siti numerano le foto del procedimento e lasciano il numero nel testo del passaggio,
dopo la parola che la foto mostra: «tritate finemente la cipolla 1 . Trasferitela…», «un filo
d'olio 2 e lasciatela appassire». Importati così, sembravano quantità (segnalato dalla
proprietaria con una schermata del risotto al pomodoro).

- **La regola del 19/12 era troppo prudente.** Pretendeva che tutti i numeri contassero 1, 2, 3…
  senza buchi, e al primo dubbio lasciava il procedimento com'era. Il 22/12 la proprietaria ha
  visto che i numeri c'erano ancora («ti giuro, evita»): ne restavano in un centinaio delle 135
  ricette pubbliche. Ora si decide numero per numero, e uno che non si capisce non salva gli altri.
- **Cosa conta come numero di foto** (`packages/domain/src/step-markers.ts`). L'impronta del
  sito è lo spazio prima della punteggiatura («cipolla 1 .», «prezzemolo 7 8 .», «1 cm 9 .»),
  che nessuno scrive a mano: quel numero va sempre via, anche da solo, salvo dopo una parola che
  imposta qualcosa («minuti 20 .») se è lontano dalla serie. Solo dove c'è almeno un'impronta
  si guardano gli altri numeri, e vanno via solo se tornano con la serie: vicini a lei dopo un
  nome quando la frase va avanti («olio 2 e lasciatela»), attaccati a lei dopo un verbo
  («Mescolate 8 e unite»), in un buco di uno esatto dove le parole possono voler dire tutte e due
  le cose («le altre 17 e», «i restanti 3 e», «(3)»). Resta sempre un numero che conta o misura («i
  2 tuorli», «4 patate», «3 alla volta», «2 o 3 volte», «per 7 minuti») o che segue una parola che
  chiede una quantità («in 2 e», «Ricavatene 12 e», «cm 24 e»), e una ricetta senza impronte non si
  tocca («vel 1», «Fase 2:»). Nel dubbio il numero resta: meglio un numero di foto in più che una
  quantità persa.
- **Come è stata provata:** sui procedimenti delle 135 ricette pubbliche, letti da visitatore
  anonimo il 22/12: 1.445 numeri tolti, letti uno per uno quelli senza impronta e quelli rimasti;
  nessuna quantità persa. Restano tre numeri di foto, dove la numerazione della pagina salta o è
  sbagliata. I testi non sono nel repository: i test usano frasi inventate con le stesse forme.
- **Importazioni nuove:** solo le pagine web, dagli adapter `jsonld-3` e `microdata-2`. Le
  didascalie di TikTok e i passaggi scritti dall'AI non li hanno e non si toccano. L'impronta del
  contenuto (`sourceContentHash`) resta calcolata sui passaggi come li ha la pagina, numeri
  compresi: una pagina già importata e non cambiata resta «già importata».
- **Ricette importate prima (`jsonld-1`, `jsonld-2`, `microdata-1`) e le loro bozze ancora da
  controllare:** le ripulisce il seed di produzione a ogni avvio, insieme alle revisioni che chi le
  ha importate ne ha fatto (salvate come `manual`, con i numeri ancora dentro). Le ricette scritte
  qui, le didascalie e le importazioni nuove non vengono lette. Una seconda volta non cambia
  niente, perché nel testo ripulito non resta nessuna impronta. Il log dice quali versioni e bozze
  ha cambiato. Le bozze ripulite cambiano versione: una revisione lasciata aperta durante il
  rilascio riceve un conflitto invece di salvare il testo vecchio.
- **Eccezione al §19.1 della specifica** («una versione non cambia mai»): il seed riscrive il
  testo dei passaggi di quelle versioni senza crearne una nuova. È una correzione della nostra
  importazione, non una modifica di qualcuno; il testo originale resta nell'`extracted` della
  bozza finché la bozza esiste. L'impronta della versione (`content_hash`) non si ricalcola.
  Non c'è un tasto per tornare indietro: valgono il backup notturno del database o una nuova
  importazione della pagina.

## Pasto e ora (19/12/2026, issue #39)

Terzo cambio di comportamento del passo 4 di [algoritmi/consigli.md](algoritmi/consigli.md) §11:
la decisione 5 del §12 e il §5.4. Le ricette non hanno un pasto, hanno categorie: un nuovo fattore
del peso dice quanto la categoria più adatta della ricetta va bene per il pasto chiesto
(primi, secondi e piatti unici ×1 a pranzo o a cena, antipasti, contorni, aperitivi ×0,6, dolci
×0,5, colazioni e merende ×0,2; le colonne di colazione e merenda come nella tabella del §5.4), e
a un **pranzo in un giorno feriale** anche il tempo: più di 60 minuti ×0,6, fino a 30 ×1,2.

- **Dove**: `packages/domain/src/recommend/factors.ts`, accanto a feste e stagione:
  `MEAL_WEIGHTS`, `MEAL_TIME_WEIGHTS`, `mealFactor`, `nextMainMeal` (il pasto dall'orologio),
  `mainMealAllDay` (quello della home), `isWorkday`. Sorprendimi e ruota pesano con
  `surpriseWeightAt` (`surprise.ts`: gusti × pasto) e scelgono la frase con `surpriseReason`
  (`explain.ts`); la home moltiplica il fattore in `scoreForToday`. Niente `Math.random` né
  `Date.now()`: le route passano l'orologio `now` che già usavano, e i test lo fissano.
- **Le pagine**:
  - **Sorprendimi** (`POST /recipe-search` con `shuffle`) e **ruota** (`POST /wheel-fill`): il
    prossimo pasto principale dall'ora di Roma, pranzo fino alle 15 e poi cena. Vale **anche per
    gli ospiti**, che prima avevano l'estrazione uniforme (§5.8: «Pasto e ora», ospiti sì). Il
    seme non cambia: cambiano i pesi. «Altre idee» e «Forse vanno bene» non cambiano: sono
    ricerca (decisione 10).
  - **Home** (`GET /recommendations/today`): pranzo o cena tutto il giorno, senza ora e senza il
    tempo. Lì il fattore non supera mai 1: trattiene dolci, colazioni, antipasti e contorni, e non
    parla mai. La home di un ospite è la stessa a ogni ora del giorno (test sulle route).
  - **Stanze**: non ancora; entrano con il passo «le stanze passano dal motore». **Calendario**:
    userà il pasto del posto quando ci sarà (#29).
- **La frase** (§8): «Veloce per un pranzo in settimana» quando il fattore supera 1, cioè una
  ricetta da pasto principale (o senza categoria) di al massimo 30 minuti a un pranzo feriale.
  Parla prima di «Qualcosa di diverso da ieri», dopo «Tra i tuoi preferiti» (×1,8) e «Ti era
  piaciuta» (×2,5); mai su una ricetta appena cucinata, che la coda trattiene. Nella risposta di
  Sorprendimi ha un `kind` nuovo, `meal` (`SearchReason` in `packages/contracts`); nella ruota è
  il solito testo. «Per colazione» e «Per merenda» sono già nel codice, ma oggi nessuna pagina
  chiede colazione o merenda.
- **Dati**: nessuna migrazione. Il fattore legge tutte le categorie della ricetta (prima le
  route passavano solo la prima, che resta quella della varietà) e il tempo totale della versione
  corrente (`total_minutes`, lo stesso della card).
- **Limiti del peso** (§5, decisione 9): continuano a non scattare. Il peso più basso possibile
  è circa 0,021 nella home (così così, stessa categoria di ieri, fuori stagione, colazione) e
  0,036 in Sorprendimi (così così, stessa categoria, colazione a un pranzo feriale, lunga); il
  più alto resta 20,25 nella home (il pasto lì non spinge mai) e 5,4 in Sorprendimi.
- *Deciso su delega della proprietaria, 19/12/2026, si può cambiare* (il documento non lo dice,
  o si contraddice):
  - **la home usa la colonna «pranzo o cena»**. Il §5.4 e la decisione 5 dicono che la home
    propone «per il pasto principale»; l'appendice A.2 diceva invece «pasto … 1 nella home». Vale
    il testo e la decisione: nella home un dolce pesa ×0,5 e una colazione ×0,2, senza il tempo
    e senza l'ora. L'appendice ora lo dice;
  - **alle 15:00 è già cena**: «pranzo fino alle 15» vuol dire fino alle 14:59. Dalle 15:00 a
    mezzanotte cena, da mezzanotte pranzo di quel giorno. L'ora è quella di Roma, ora legale
    compresa, qualunque sia il fuso del server;
  - **giorno feriale** («in settimana» nella frase): da lunedì a venerdì, tranne le feste
    nazionali che cadono in settimana: Capodanno, Epifania, Pasquetta, 25 aprile, 1° maggio,
    2 giugno, Ferragosto, 4 ottobre (San Francesco, di nuovo festa nazionale dal 2026),
    Ognissanti, Immacolata, Natale, Santo Stefano. Il sabato no, anche se in italiano è feriale:
    la frase dice «in settimana». I santi patroni (Sant'Ambrogio a Milano) no: sono locali;
  - **i confini del tempo**: 30 minuti esatti sono veloci (×1,2), 60 esatti neutri, da 61 ×0,6. Un
    tempo sconosciuto vale ×1, come ogni dato che manca;
  - **una categoria che non è nella tabella** non conta, come nessuna categoria: con solo quella
    il fattore vale 1, con un'altra della tabella vale l'altra;
  - **colazione e merenda «solo se la persona le sceglie»**: oggi nessuna pagina permette di
    sceglierle, e questa PR non aggiunge il controllo (servirebbe un selettore nuovo in
    Sorprendimi e nella ruota). Il motore le sa già trattare: arriveranno con il calendario o con
    una PR a parte;
  - **la frase della home quando il pasto trattiene**: un dolce di stagione (1,5 × 0,5 = 0,75)
    dice ancora «Di stagione», come oggi una preferita «così così» dice «Tra i tuoi preferiti». La
    frase dice quale fattore ha spinto di più (§8), non che il peso finale superi 1. È la lettura
    letterale della proprietà 10 del §10.2 («il suo fattore ha spinto la ricetta sopra 1»); l'altra
    lettura (frase solo con peso finale almeno 1) toglierebbe la frase anche a una colazione di
    stagione nella home, e cambierebbe le frasi di oggi: se la proprietaria la preferisce, è una PR
    a parte;
  - **Sorprendimi tornando da una ricetta**: la stessa pescata dà la stessa pagina allo stesso
    pasto. Se si torna dopo le 15 (o a mezzanotte) e il browser non ha più la pagina in memoria
    (5 minuti), le carte possono cambiare: è il pasto che cambia.
- **Fotografie** (`recommend/golden.test.ts`). Il catalogo sintetico ha ora tutte le categorie
  (una ricetta su otto ha anche «piatti unici») e un tempo totale (10, 25, 30, 45, 60, 75, 120
  minuti o ignoto), scelti per posizione senza toccare il generatore: il resto è identico.
  L'orologio delle fotografie è venerdì 18/12/2026 alle 20:00, quindi Sorprendimi e la ruota
  propongono per la cena (niente tempo, niente frase del pasto). Righe cambiate:
  - **«Altre idee»** e **`seeded:`**: nessuna, non usano i pesi;
  - **home** (21 righe per catalogo, tutte cambiate): ogni peso è moltiplicato per il fattore
    della sua categoria (controllato riga per riga: per ogni ricetta presente prima e dopo, il
    peso nuovo diviso il vecchio è il suo fattore, e la frase è la stessa). I pesi nuovi cambiano
    l'estrazione e quindi l'ordine. La ricetta di oggi è di una categoria trattenuta (antipasti,
    contorni, aperitivi, dolci, colazioni) in 10 righe su 21 invece di 15 con 10 ricette, 7 invece
    di 10 con 36, 3 invece di 7 con 80; colazioni e merende in pagina passano da 17 a 11 (36) e
    da 21 a 18 (80). Pesi come `0.8999999999999999` sono il prodotto in virgola mobile, come già
    `1.0499999999999998`;
  - **Sorprendimi** (cambiate 26 righe su 28 con 10 ricette, 27 su 28 con 36, 28 su 28 con 80;
    restano uguali «guest #1» e «account #14» da 10, «account #1» da 36): gli ospiti non sono più
    uniformi e gli account pesano gusti × pasto, quindi cambiano le pagine. `pool=` e `new=` non
    cambiano in nessuna riga (il pasto non toglie ricette), e la frase di una stessa ricetta non
    cambia mai. Le proposte di categorie trattenute scendono da 35 a 34 su 84 (10 ricette), da 45
    a 39 (36 e 80); le colazioni da 7 a 6 (36) e da 10 a 7 (80);
  - **ruota** (cambiate 7 righe su 12 con 10 ricette, tutte con 36 e 80; restano uguali quattro
    righe con un account e «guest 12 half», dove i pesi nuovi danno lo stesso ordine): le categorie trattenute
    scendono da 93 a 85 su 188 proposte (36) e da 117 a 106 su 240 (80), le colazioni da 14 a 11 e
    da 33 a 24. Con 10 ricette la ruota le prende quasi tutte: cambia solo l'ordine (42 su 78
    prima e dopo);
  - **nuove**: «at lunch», 36 ricette, giovedì 17 e sabato 19 dicembre alle 12:30, cinque pagine
    di Sorprendimi per ospite e account e una ruota da 12. Il giovedì 15 frasi «Veloce per un
    pranzo in settimana», il sabato nessuna; ricette fino a 30 minuti in pagina 29 contro 26,
    oltre 60 minuti 5 contro 8.

## Catalogo, passo 2: chi legge stato, proprietario e rimando (19/12/2026, issue #38)

Il passo 2 del §10 di `docs/algoritmi/alimenti.md`: il codice **legge** stato, proprietario e
rimando degli alimenti (rilascio N). Niente li scrive ancora (passo 9), ma se il rilascio che li
scrive tornerà indietro, questa versione li tratta già nel modo giusto. Nessuna migrazione. Tutti
i lettori passano da un solo punto, `packages/db/src/ingredients.ts`. Le scelte che il documento
lascia aperte sono **decise su delega della proprietaria, 19/12/2026, si può cambiare**:

- **Un solo salto.** Un alimento unito si legge come quello in cui è stato unito. Il §3.6 vieta le
  catene; se una c'è lo stesso (un rimando verso un alimento a sua volta unito, o un cerchio), il
  riferimento non porta a **nessun** alimento: la riga diventa non riconosciuta. Meglio «non so»
  che un alimento indovinato.
- **Privato = come una riga non riconosciuta, per chi non lo possiede.** Niente nome, stato della
  riga mostrato «non riconosciuto» (il valore salvato non cambia), fuori da costi e lista, e per le
  allergie la ricetta è «da controllare», mai «compatibile». Il nome mostrato resta quello scritto
  nella riga, non quello dell'alimento nascosto.
- **In attesa con proprietario**: per lui vale come approvato (§3.4, «vale subito nelle ricette
  private di chi l'ha proposto»); per gli altri è privato. **In attesa senza proprietario** non
  dovrebbe esistere: non lo vede nessuno.
- **Le ricette pubbliche usano solo alimenti pubblici e approvati** (§3.4) già al salvataggio: un
  import, o una ricetta propria con «Privata» spenta, non si abbina a un alimento privato o in
  attesa dell'autore, neanche attraverso un suo sinonimo privato. Se una riga pubblica punta lo
  stesso a un alimento privato, gli altri la leggono come non riconosciuta e il proprietario la
  vede abbinata. Succede con dati scritti da un'altra versione, e con l'interruttore «Privata»
  spento su una ricetta che usava già un alimento suo: l'interruttore non riabbina le righe.
  **Lasciato al passo 9**, che crea davvero alimenti privati e in attesa: l'interruttore dovrà
  riabbinarle o chiedere, e l'anteprima della revisione (`POST /ingredients/resolve`, la ricerca
  `GET /ingredients/suggest`) dovrà sapere se la ricetta sarà pubblica. Oggi propone anche gli
  alimenti propri, che il salvataggio di una ricetta pubblica poi non tiene.
- **Chi scrive un riferimento scrive il bersaglio.** Un alimento unito scelto in una riga, in un
  lotto della dispensa, tra i cibi evitati, in un prodotto inserito a mano o con una chiave del
  seed si salva come l'alimento in cui è stato unito. Un alimento privato di un altro, o un rimando
  rotto, vale come uno che non esiste: 422 con lo stesso messaggio (sono campi del corpo, non
  dell'indirizzo), mai un 404 che ne riveli l'esistenza.
- **Le righe rimaste su un alimento unito** (§3.6, «resta sull'alimento unito e finisce in una
  lista da rivedere»): i lotti della dispensa, gli abbinamenti ai prodotti e i cibi evitati si
  leggono come il bersaglio (sono doppioni che portano allo stesso posto); le **conversioni no**,
  perché due conversioni dello stesso cucchiaio con fattori diversi darebbero due risultati.
- **Dove si condivide, si legge come chi guarda.** Nella dispensa di una casa, un lotto su un
  alimento privato di un altro membro non si vede e non conta. Una stanza si valuta come chi la
  ospita (spec §14.3): un alimento privato di un altro membro è sconosciuto anche lì. Un vincolo
  («non mangio…») su un alimento privato tiene il suo id ma non mostra il nome; le righe che lo
  usano sono non riconosciute, quindi la ricetta è «da controllare». I vincoli salvati nelle stanze
  e nei round non si riscrivono: chi li legge segue il rimando.
- **Il seed** non tocca mai un alimento privato: se una chiave del file è di un alimento privato,
  si ferma con un errore. Il passo 9 dovrà dare agli alimenti privati chiavi fuori da quelle del
  seed. Una chiave unita porta sinonimi, conversioni, prodotti dimostrativi e associazioni dei
  fornitori sull'alimento in cui è stata unita; i suoi allergeni e i «può contenere» si
  **aggiungono** a quelli del bersaglio (mai uno in meno; un bersaglio mai rivisto resta «non
  rivisto»), mentre nome, dimensione e stagione del bersaglio restano i suoi.
- **Un nome privato unito in un alimento pubblico** si cerca solo dal suo proprietario: per gli
  altri, trovare il bersaglio scrivendolo direbbe che quel nome esiste. La ricerca dipende
  dall'account, quindi la sua risposta ha `Vary: Cookie`.
- **Copiare una dispensa** copia solo i lotti che chi copia vede, come gli alimenti che legge. I
  lotti nascosti contano ancora nel limite di 300 della dispensa di una casa.
- **Restano com'erano, e chi legge segue il rimando**: i vincoli delle stanze si salvano con l'id
  ricevuto (`PUT /me/dietary` invece salva il bersaglio); i lotti congelati in un round si
  rileggono quando si sceglie. Un cibo evitato il cui rimando è rotto (una catena, che il §3.6
  vieta) sparisce dal profilo e il salvataggio successivo lo toglie: le righe su quell'id restano
  comunque «da controllare».
- **Una lista della casa** riceve le righe della ricetta di chi la aggiunge, come le legge lui:
  con un alimento suo privato, il nome arriva nella lista che vede tutta la casa. È un gesto del
  proprietario; il passo 9 decide se va bene.
- **Il catalogo per il caricamento** (`GET /api/v1/ingest/ingredients`) elenca solo gli alimenti
  pubblici e approvati; una chiave unita mandata con un prodotto si abbina al bersaglio, una privata
  o in attesa resta tra i non abbinati.

## Pagina ricetta e modalità cucina: il timer solo quando serve (19/12/2026)

La proprietaria: «migliora l'interfaccia dove è ancora debole, a partire dalla pagina ricetta e
dalla modalità cucina passo passo. Il timer deve comparire solo quando ha senso, non sempre.
Campi e blocchi in ordine, non stirati né attaccati a un lato». Deciso su delega della
proprietaria, 19/12/2026, si può cambiare.

- **Il timer solo per un'attesa.** Fino a ieri ogni passaggio aveva il suo orologio (sezione
  «Pagina ricetta, tag e modalità cucina»), anche «Tritate la cipolla», con «scegli i minuti».
  Ora l'orologio compare da solo quando il passaggio ha qualcosa da aspettare:
  - la durata scritta da chi ha fatto la ricetta (`timerSeconds`), sempre;
  - una durata letta nel testo (`stepTimers` in `packages/domain/src/cooking/timers.ts`) quando
    è un'attesa: la parola più vicina prima della durata, nella stessa frase, dice se il cibo è
    sul fuoco, in forno, a riposare, a lievitare, in frigo o se si aspetta («cuocete per 10
    minuti», «lasciate riposare 1 ora», «tostate il riso per circa 3 minuti mescolando», «dopo
    15 minuti»; anche «cuocete…; ci vorranno circa 15 minuti», dove la durata sta in una frase
    a parte dopo il punto e virgola). Se prima non c'è niente, conta la parola dopo; una durata
    senza verbo suo segue quella prima nella stessa frase («infornate per 20 minuti e poi altri
    10 minuti»). Si leggono anche le forme brevi dopo un numero: «10 min», «1 h», «10'»;
  - **non** la durata di un lavoro con le mani: «tritate in 2 minuti», «impastate per 10
    minuti», «montate per 5 minuti», «mescolate per 2 minuti». Il caso al limite del compito,
    «tritate in 2 minuti», è deciso così: chi trita non aspetta niente e guarda il mixer, non
    l'orologio; un timer da 2 minuti in più sarebbe rumore. I gerundi («mescolando») non
    contano: accompagnano il verbo principale;
  - **non** i tempi che non sono un'attesa a sé: «negli ultimi 5 minuti», «ogni 10 minuti», «a 5
    minuti dalla fine», «pronto in 20 minuti».
  Nei passaggi senza attesa resta un pulsante tranquillo, «Aggiungi un timer», che apre lo
  stesso orologio con il campo dei minuti già selezionato (spec §16.1: durate esplicite o
  inserite dall'utente). Un timer già partito su un passaggio resta visibile anche lì. Il
  modello dei timer non cambia.
- **Modalità cucina, il resto:** su telefono l'orologio è più piccolo (112 px) con i pulsanti
  accanto, così «Avanti» resta sullo schermo; i tasti freccia sono disegnati come due tasti
  con le frecce di Lucide (prima «← →» del font, regola delle frecce di `docs/design.md`);
  «Ingredienti» ha la sua freccia che si gira (un `<details>` con il sommario a riga perde il
  triangolo del browser: stessa cosa per «Testo originale degli ingredienti», «Versioni»,
  «Budget» e «Dettaglio per ingrediente»); una ricetta senza passaggi non mostra «Schermo
  sempre acceso» e il suo messaggio sta nella stessa colonna centrata della card «Com'è
  andata?», non attaccato a sinistra.
- **Ingredienti in due colonne.** Quantità a sinistra, nome a destra: ogni nome parte dallo
  stesso bordo, anche quando va a capo. Quello che accompagna la quantità sta sotto il nome, in
  piccolo: «dose fissa» (era «(fissa)»), «da confermare: in proporzione sarebbero…», i pulsanti
  «usa 2», «quantità non indicata» (nella colonna c'è un trattino), «facoltativo» e
  «ingrediente non riconosciuto». La casella di un facoltativo e il pallino di un'alternativa
  stanno nella colonna della quantità, così il nome resta allineato agli altri.
- **Ritmo:** tra le sezioni degli ingredienti e dei passaggi più spazio sopra il titolo che
  sotto (regola «Ritmo verticale»); i numeri dei passaggi centrati sulla prima riga con un
  calcolo invece di `-2px`; tolta l'ombra dal riquadro dei tempi (regola 11: ombre solo su ciò
  che galleggia); il riquadro «Scegli il negozio» del costo non ha più la cornice tratteggiata
  (regola 15).
- **Le azioni:** «Per chi è la lista» (per chi ha una casa) sta su una riga sua sopra i
  pulsanti; sotto, una riga sola con «Cucina passo passo», «Crea la lista della spesa» e
  «Aggiungi a una lista», tutti alti 56 px, e il selettore della lista da 56 px quando si
  apre. Prima il selettore stava dentro la riga e «Cucina passo passo» restava a metà altezza
  accanto a lui. (Cambiato il 22/12/2026: «Interfaccia: le azioni della ricetta e lo storico».)
- **Il campo delle dosi** si scrive come un campo normale: mentre scrivi può restare vuoto o
  sotto il minimo, e il numero vale quando premi Invio o esci dal campo (prima ogni tasto
  veniva corretto subito: con i grammi, «3» diventava 50 e sul telefono non si poteva
  cancellare). «−» e «+» valgono subito come prima.
- **«Budget»** resta aperto mentre si cancella la cifra per riscriverla: l'apertura la decide
  chi lo apre, non il contenuto del campo.
- **«Costo»** è un titolo di secondo livello come «Ingredienti» e «Procedimento», con lo
  stesso aspetto di prima.

## Modalità cucina: il timer ridisegnato (23/12/2026)

La proprietaria, davanti al timer senza durata su computer: «il timer è brutto». Le scelte sono **decise su delega della
proprietaria, 23/12/2026, si può cambiare**, tranne la barra, che ha chiesto lei. Cambiano l'aspetto e il modo di scegliere i minuti; quando il timer compare, il
suono e i dati restano quelli della sezione qui sopra.

- **Su computer e tablet una barra al posto dell'orologio rotondo** (da 641 px). Parole sue: «magari non rotondo ma come una
  barra che progredisce», «si colora progredendo con arancio viola a strisce animate, a mo' di coso dei barbieri». Il tempo a
  sinistra, i pulsanti a destra, la barra sotto a tutta larghezza. Si riempie con il tempo passato; in pausa le strisce si
  fermano e sbiadiscono; a tempo scaduto è tutta arancione. Con il movimento ridotto le strisce stanno ferme.
- **Sul telefono resta l'orologio rotondo**, ora di 128 px (erano 112 dentro un pannello con il suo margine: lo spazio
  occupato è lo stesso, così «Avanti» resta dov'era), con i pulsanti in colonna a fianco (in fila sotto fino a 350 px): lei ha parlato
  del computer.
- **Niente orologio vuoto.** Senza una durata si chiede «Quanti minuti?»: 5, 10, 15, 20 o 30 con un tocco, oppure «Altri minuti»
  da scrivere. Orologio e barra compaiono quando c'è un tempo da mostrare.
- **Il fuoco va su «5», non sul campo.** Dopo «Aggiungi un timer», e dopo «Azzera» se non c'è una durata scelta, il campo aprirebbe
  la tastiera del telefono sopra le scelte rapide.
- **Un tocco sceglie, «Avvia» fa partire.** Un numero toccato per sbaglio con le mani sporche non fa partire niente.
- **Senza riquadro.** L'orologio stava in un pannello dentro la scheda, quasi tutto vuoto su computer.
- **Numeri più grandi**, da leggere dai fornelli. L'anello del telefono è pieno quando è pronto, si svuota, è grigio in pausa;
  quando il tempo è scaduto si colora anche dentro, così da lontano non si confonde con uno pronto.

## Le frasi della proprietaria e «Boh,» nella barra in basso (19/12/2026, issue #35)

> **Dal 28/12/2026** la barra in basso non c'è più: «Via la barra in basso dal telefono», più sotto.

Deciso su delega della proprietaria, 19/12/2026, si può cambiare. Lei aveva chiesto le sue
frasi «kind of», «I mean», «non lo so», colorate come il «Boh,», «su qualche pulsante o titolo, e
anche nel menu se ci stanno bene», senza metterle ovunque; e «Boh,» anche nella barra in basso
del telefono. Prima c'erano solo nella card «Com'è andata?» (sopra, «Le frasi della
proprietaria»). La regola su dove vanno e dove no è in `docs/design.md`.

- **La regola: la scelta che passa di mano.** Le frasi stanno dove l'app e la persona si passano
  la decisione, perché lì «non lo so» e «I mean» sono quello che una persona direbbe davvero.
  Altrove sarebbero decorazione, e a forza di vederle smetterebbero di far sorridere.
- **«Non lo so, sorprendimi»** (era «Sorprendimi»), in «Boh, scegli tu» accanto ad «Altre idee».
  È il pulsante di chi non sa decidere: lo dice con le parole della proprietaria. Resta un
  pulsante a contorno, con l'icona del dado.
- **«Non lo so, riempila tu»** (era «Riempila con qualcosa che potrebbe piacermi»), sulla ruota.
  Stesso gesto, stessa frase: «Non lo so,» segna sempre l'azione che fa scegliere all'app. Che
  le idee vengano dai tuoi gusti lo dice già la nota sotto il pulsante («Come «Non lo so,
  sorprendimi»: più spesso quello che ti è piaciuto…»), e l'etichetta più corta sta su una riga
  anche sul telefono.
- **«I filtri non li allarghiamo da soli. I mean, scegli tu cosa cambiare:»** (era «Non
  allarghiamo i filtri da soli. Se vuoi, scegli tu cosa cambiare:») nello stato vuoto «Nessuna
  ricetta rispetta tutti i vincoli», seguito dai pulsanti per togliere un limite. È il contrario
  del «Non lo so»: l'app non può decidere e ridà la scelta a te, come «I mean, dicci tu.» in
  «Com'è andata?». Quando non c'è un limite da togliere (resta solo «Sfoglia tutto il
  catalogo») la frase non c'è: non c'è niente da scegliere.
- **Una per schermata.** «Non lo so, sorprendimi» compare solo quando ci sono proposte, «I
  mean, scegli tu…» solo quando non ce ne sono: in «Boh, scegli tu» non si vedono mai insieme.
- **Dove no.** Nel menu no: ogni riga comincia già con «Boh,», e una seconda parola colorata
  accanto si rincorrerebbe con la prima. Nei titoli delle pagine no, per lo stesso motivo. Nei
  voti dei gruppi neanche: «Forse» al posto di «Non lo so» o «Kind of» cambierebbe il senso del
  voto (un «forse» è un mezzo sì, e conta per il compromesso), quindi resta com'è. Niente frasi
  su pulsanti pieni, avvisi, errori, allergie e prezzi.
- **«Boh,» nella barra in basso**: «Boh, scopri», «Boh, dispensa», «Boh, lista», «Boh, gruppi»,
  con «Boh» in melanzana e la virgola in zucca come nel menu. Nel font di sistema a 13 px «Boh,
  dispensa» è largo 89 px, e un quarto di un telefono da 360 px ne ha 86: toccava i vicini.
  L'etichetta della barra passa al font dei titoli (Bricolage Grotesque, quello di «Boh,» nei
  titoli) a 12 px: «Boh, dispensa» è 77 px, e ci stanno tutte su una riga da 360 px in su. Le
  quattro colonne restano uguali (`minmax(0, 1fr)`) e le aree da toccare restano 56 px di altezza
  e almeno 76 di larghezza. Sotto i 350 px (i telefoni da 320) «Boh,» va a capo sopra la parola
  invece di far scorrere la pagina di lato; lì ogni etichetta tiene lo spazio di due righe, così
  le quattro icone restano allineate. Provata e scartata: «Boh,» piccolo su una riga sua
  sopra l'etichetta, che faceva tre piani per voce (icona, «Boh,», parola) e staccava la
  virgola.
- **Accessibilità.** Le frasi sono testo normale dentro il pulsante, quindi il nome letto è la
  frase intera («Non lo so, sorprendimi»); «I mean» e «Kind of» hanno `lang="en"`, così il
  lettore di schermo le pronuncia in inglese. `Phrase` ora le racchiude in un solo `<span>`: in un
  pulsante `inline-flex` con lo spazio tra i figli, «so» e la virgola si sarebbero staccati. Il
  melanzana sul fondo dei pulsanti al passaggio del mouse (`--primary-soft`) è nei test di
  contrasto (`styles/contrast.test.ts`); la virgola zucca lì scende a 4,1:1 nel tema chiaro, e
  allora, solo al passaggio del mouse (non dopo un tocco sul telefono), prende il colore del
  testo del pulsante. Le note della ruota che rimandano a «Sorprendimi» ora lo chiamano «Non lo so,
  sorprendimi»; il titolo «Sorprendimi non ha niente da proporti» resta, perché lì è il nome
  della funzione.



## Microdata, solo titolo e foto, il segnalibro (19/12/2026, issue #44)

Passo 2 del §10 di [algoritmi/import.md](algoritmi/import.md), come deciso nel §3.1, nel §3.3 e
nelle decisioni 1, 2 e 4 di quel documento. Migrazione `0016_recipe-bookmarks`: solo una tabella
nuova, `recipe_bookmarks`, quindi il ritorno alla versione precedente funziona. Quello che il
documento lasciava aperto è **deciso su delega della proprietaria, 19/12/2026, si può cambiare**:

- **Microdata.** Si leggono solo se la pagina non ha una ricetta in JSON-LD (si scarica una volta,
  vince il primo che trova). Un piccolo lettore HTML, senza librerie nuove, costruisce l'albero
  della pagina e trasforma ogni elemento `itemtype` Recipe nello stesso oggetto che dà il JSON-LD,
  così i campi si leggono con lo stesso codice: elementi annidati (`author` Person, `HowToStep`,
  `HowToSection`), `meta content`, `time datetime`, `img src`, `link href`. Non si legge `itemref`
  (raro). La provenienza della ricetta salvata dice `adapter: microdata`, `microdata-1`; la regola
  delle pagine con più ricette resta quella del JSON-LD (vale quella che dichiara come indirizzo la
  pagina, altrimenti `MULTIPLE_RECIPES`). Il lettore ignora script, stili e commenti, legge gli
  attributi come un browser (una virgoletta apre un valore solo dopo `=`, le entità negli indirizzi
  si decodificano) e oltre 256 livelli di annidamento non scende più: una pagina ostile non lo
  manda in errore e non lo rallenta oltre il tempo lineare. Come per il JSON-LD (`jsonld-2`), dai
  passaggi letti in microdata si tolgono i numeri delle foto (sezione «I numeri delle foto nei
  passaggi»); quelle salvate con `microdata-1` le ripulisce il seed, come per `jsonld-2`.
- **Solo titolo e foto.** Se né JSON-LD né microdata hanno una ricetta, si leggono dai metadati
  della stessa pagina, con lo stesso lettore HTML (niente da commenti, script o `<svg>`): titolo da
  `og:title`, poi `twitter:title`, poi `<title>`; immagine da
  `og:image` (anche `secure_url`) o `twitter:image`, solo `https://`; indirizzo canonico come per le
  ricette. Una pagina senza nemmeno il titolo resta «In questa pagina non abbiamo trovato una
  ricetta leggibile». Il titolo si prende com'è, con il nome del sito se c'è: si corregge salvando
  il segnalibro. I passi 3 e 4 del §3.1 (selettori per sito, AI) oggi non ci sono.
- **L'esito «solo titolo»** è un elemento `failed` con il codice nuovo `TITLE_ONLY`, non
  ritentabile («Abbiamo trovato solo titolo e foto: …», o «solo il titolo» senza immagine). Nel
  resoconto conta come «solo titolo», con il pallino neutro: non è un errore. Titolo e immagine
  restano in una bozza (la bozza «propone un segnalibro», §3.1) che non si apre dalla pagina e non
  si salva come import: `commit` risponde 422. La bozza resta `ready`, non `discarded`, perché
  così vive 30 giorni come le altre bozze aperte e il segnalibro si può salvare anche tornando al
  resoconto più tardi; salvato il segnalibro, si chiude. Un'importazione che ha solo elementi
  «solo titolo» o non importabili non compare in «Da finire», che elenca solo quelle con ricette
  da rivedere o ancora in corso: il resoconto resta raggiungibile dal suo link. Una pagina che è già tua o già nel catalogo (stesso
  indirizzo canonico) dà «già tua» o «già nel catalogo», come ogni import.
- **Il segnalibro si salva dalla riga del resoconto** («Salva come segnalibro»), con un campo per il
  titolo: quello trovato, oppure vuoto per un sito che non leggiamo (§3.4) o per una fonte
  sospesa. Link, immagine e fonte li prende il server dall'elemento, mai dalla richiesta: per
  «solo titolo» l'indirizzo canonico e l'immagine letti, per gli altri il link incollato (già
  senza i parametri di tracciamento) e nessuna immagine. Niente viene scaricato o riaperto. Un
  link è un segnalibro solo una volta per persona: salvarlo di nuovo dà quello che c'è. Salvato,
  la bozza di «solo titolo» si chiude (`discarded`); la riga prende il titolo salvato e dice «Tra i
  segnalibri · la trovi in «Da completare»» al posto del suggerimento, con il pallino neutro (il
  link è tenuto, ma non è un'importazione riuscita) e il solo «Scrivila tu». Sul telefono i due
  pulsanti della riga stanno affiancati a metà; aperto il campo del titolo, il campo occupa la
  riga e «Salva» e «Annulla» stanno sotto, affiancati.
- **Al massimo 200 segnalibri a testa**, come per le ricette personali c'è un limite (100).
- **«Da completare»** è una sezione di «Boh, tutte le ricette» quando è attivo «Solo le mie
  ricette», sopra la griglia, a righe con filetti (non schede): miniatura (l'immagine della fonte,
  linkata; senza, o se la fonte smette di darla, la piastrella con le posate delle ricette senza
  foto, mai un'immagine rotta), titolo, il nome della fonte o il sito come link alla
  pagina, «Scrivila tu» e «Togli». Non c'è quando è vuota. Senza ricette tue e con il solo «Solo
  le mie ricette» attivo, sotto non c'è «Con questi filtri…» ma «Non hai ancora ricette tue.», con
  «Scrivi una ricetta» e «Importa da un link»; con altri filtri il messaggio suggerisce solo quello
  che si può togliere (il tempo solo se è impostato).
- **«Scrivila tu»** dal segnalibro apre il modulo con il titolo e, sopra, «Dal segnalibro: sito».
  La nota sta sopra il titolo, dove si legge prima di scrivere. Salvata, la ricetta è tua (privata finché non spegni «Privata», come le altre) e **cita il
  link**: non è un import, quindi non ha un indirizzo canonico (non entra nei doppioni degli import
  né in «Le ultime che hai importato»); il link sta nella provenienza della versione
  (`citedUrl`), passa a ogni versione nuova e la pagina lo mostra in «Fonte e crediti» («Apri la
  pagina di partenza», con `rel="nofollow ugc"`: è un link scelto da chi scrive, non una fonte
  verificata da noi). Nello stesso momento il segnalibro si cancella: è completato. «Scrivila
  tu» dalla riga del resoconto, senza segnalibro, porta solo il titolo trovato: per avere anche il
  link si salva prima il segnalibro.
- **Conservazione.** Un segnalibro resta finché lo togli, lo completi o se ne va l'account
  (cancellazione dei dati o account inattivo: `on delete cascade`). L'importazione da cui è nato
  si cancella dopo 30 giorni come le altre; il segnalibro resta, senza il legame. È nei dati
  esportati (`bookmarks`: link, titolo, indirizzo dell'immagine, data). Quando un ospite entra in
  un account che ha già lo stesso link tra i segnalibri, resta quello dell'account; gli altri
  passano all'account.
- **Da provare su Drago Bianco**: build, e2e (`tests/e2e/import.spec.ts`, tre prove nuove con pagine
  sintetiche del server di prova) e gli screenshot telefono e desktop, scuro e chiaro, di
  `/importa` con una riga «solo titolo», di «Da completare» e del modulo da un segnalibro.



## Codice a barre, passo 1 (19/12/2026, issue #42)

Primo passo dell'ordine dei lavori di [`algoritmi/codice-a-barre.md`](algoritmi/codice-a-barre.md)
(§H): `parseBarcode` in `packages/domain/src/barcode/gtin.ts`, puro, con la forma del §A
(`BarcodeKind`, `BarcodeFormat`, `ParsedCode`). Niente contratti: quelli del §D arrivano con il
passo 2. Dove il documento non diceva abbastanza, *deciso su delega della proprietaria,
19/12/2026, si può cambiare*:

- **Separatori**: oltre a spazi e trattini, si tolgono tutti gli spazi Unicode (anche lo spazio
  che non va a capo di un numero incollato), le lineette (‐ – — − e quella a larghezza piena) e i
  segni invisibili che porta un testo copiato (trattino morbido, spazio a larghezza zero). Qualunque altro segno, punto
  compreso, è `digits`; prima si guarda se sono solo cifre, poi la lunghezza.
- **Il formato del lettore** decide solo per 8 cifre (EAN-8, oppure UPC-E se dice `upc_e`). Per
  12, 13 e 14 cifre conta la lunghezza, qualunque cosa dica il lettore.
- **UPC-E fuori dai sistemi 0 e 1** (prima cifra 2–9) non esiste: risponde `digits`, non
  `check_digit`. Arriva solo da una lettura sbagliata della fotocamera, che riprova; a mano non si
  scrive un UPC-E. La cifra di controllo di un UPC-E è quella dell'UPC-A espanso.
- **Ordine della forma unica**: GTIN-14 con `0` davanti → 13 cifre; UPC-A → `0` + 12; poi, sulle
  13 cifre, cinque zeri davanti → EAN-8. Così anche un EAN-8 scritto in 12 o 14 cifre torna a 8.
- **GTIN-14 con indicatore 1–9**: si tiene a 14 cifre, e il `kind` si legge sulle 13 cifre dopo
  l'indicatore (un cartone di libri è `not_food`, `2…` come indicatore non è un codice del
  negozio); se quelle 13 cifre cominciano con cinque zeri dentro c'è un EAN-8, e valgono le sue
  regole (un cartone di un EAN-8 del negozio resta `store_internal`). L'indicatore 9 (prodotto a peso variabile secondo GS1) si accetta come gli altri.
- **`not_food` solo sulle 13 cifre**: 977, 978, 979, 98 e 99 sono prefissi dei codici a 13 cifre
  (ISSN, ISBN/ISMN, buoni e scontrini). Per gli EAN-8 valgono solo `0` e `2` → `store_internal`.
  Gli UPC-A americani che cominciano con 5 (vecchi buoni) restano `gtin`: il documento non li
  elenca e GS1 US non li usa più.
- **Un codice tutto a zeri** ha la cifra di controllo giusta e diventa l'EAN-8 `00000000`, del
  negozio: non si manda fuori, e il passo 3 lo cerca al più nei dati della catena.
- **Esempio corretto nel documento**: il §G dava `9520000000010` come codice sintetico «con la
  cifra di controllo giusta», ma la cifra giusta è 1: ora dice `9520000000011`. La risposta di
  Open Food Facts citata nel §E resta com'era, perché è quella osservata.

## Controlli che non perdono quello che fai (19/12/2026)

Deciso su delega della proprietaria, 19/12/2026, si può cambiare. Una revisione del codice
(19/12/2026) ha trovato punti in cui l'interfaccia buttava via quello che stavi scrivendo o
toglieva il fuoco al controllo appena premuto. Le scelte:

- **Budget «0» in «Boh, scegli tu».** Zero euro non è un budget: il campo lo dice («Il budget
  deve essere più di 0 €…») e il budget si toglie, invece di restare in silenzio quello di
  prima. Chi scrive «0,50» passa per lo «0» senza danni: il budget torna appena la cifra è valida.
  Una cifra non valida («12,5x») resta com'era: l'errore si vede già e il budget di prima resta.
- **Il negozio scelto** si dimentica solo se non esiste più (404) o serve un account
  (`ACCOUNT_REQUIRED`). Offline nel negozio, o con il servizio giù, resta: la pagina dice che non
  riesce a caricarlo e offre «Riprova».
- **Il numero di persone (`Stepper`)** si può svuotare e riscrivere: mentre scrivi il campo tiene
  quello che hai scritto; un numero dentro i limiti vale subito, il resto si porta al minimo o
  al massimo quando esci dal campo o premi Invio, e un campo vuoto torna al numero di prima.
- **Voto in una stanza.** I pulsanti restano attivi mentre il voto si salva: una seconda scelta
  aspetta il salvataggio in corso e poi parte con la versione nuova. Conta l'ultima.
- **Pulsanti che si disattivano dopo il clic** (basi della dispensa, giudizi dello storico, «Anche
  gli altri possono invitare», «Salva» di allergie e vincoli della stanza, ✕ della ruota,
  «Rimuovi» della dispensa): `aria-disabled` e clic ignorati invece di `disabled`, come il cuore
  della ricetta, così il fuoco resta dov'era. Dopo una rimozione il fuoco va alla riga dopo
  (quella prima, se era l'ultima) o al titolo della lista. Le impostazioni della casa non si
  rimontano più a ogni versione nuova: il nome che stai scrivendo resta.
- **Lettori di schermo.** Proposte, negozi vicini, risultati del catalogo e anteprima degli
  ingredienti annunciano una riga corta («3 proposte», «2 negozi trovati», «24 ricette», «8 righe
  lette, 2 da controllare»), non tutta la lista a ogni cambio. Nel catalogo il numero è quello
  delle ricette caricate («24 ricette, e ce ne sono altre»): l'API non dice il totale.
## Catalogo, passo 3: i reparti nel seed (19/12/2026, issue #38)

Il passo 3 del §10 di `docs/algoritmi/alimenti.md`: ogni alimento di
`packages/db/seed-data/ingredients.json` ha il suo `department`, il seed lo scrive nella colonna
aggiunta al passo 1, e la lista della spesa lo legge dal database (`departmentOf` in
`packages/domain/src/lists/departments.ts`). I tre reparti nuovi entrano nei contratti, con le
etichette «Pane e forno», «Bevande» e «Spezie e condimenti». Nessuna migrazione: i valori nuovi
li scrivono solo il seed e l'API, mai una migrazione. Le scelte che il documento lascia aperte
sono **decise su delega della proprietaria, 19/12/2026, si può cambiare**:

- **Chi cambia reparto.** Il §7.3 dice solo che i reparti nuovi esistono. Cambiano 22 alimenti,
  tutti gli altri restano nel gruppo di prima (un test lo controlla, sui 146 alimenti di oggi):
  - **Pane e forno**: pane casereccio, pangrattato (prima «Dispensa»);
  - **Bevande**: vino bianco, vino rosso (prima «Dispensa»);
  - **Spezie e condimenti**: sale fino e grosso, pepe nero, origano, peperoncino secco, noce
    moscata, zafferano, paprika dolce, cannella, cumino, curry, olio extravergine, olio di semi,
    aceto di vino, aceto balsamico, senape, salsa di soia (prima «Dispensa»), e zafferano in
    pistilli (prima «Altro», perché mancava dalla mappa).
- **Chi resta dov'era**, anche se si poteva discutere: vaniglia, lievito e savoiardi con i dolci
  in «Dispensa»; capperi, olive, dado e brodo in «Dispensa»; caffè e bevanda di soia in
  «Dispensa», dove stanno con la colazione e il latte a lunga conservazione; acqua e tofu in
  «Altro». L'acqua delle ricette è quella del rubinetto, che non si compra; chi scrive «acqua
  frizzante» la trova in «Altro» e la sposta a mano. Il tofu sta di solito nel frigo dei prodotti
  vegetali, che non è un reparto nostro; «Latticini e uova» sarebbe un posto sbagliato per un
  prodotto vegano.
- **L'ordine dei reparti** nella lista: ortofrutta, pane e forno, carne e pesce, latticini e uova,
  dispensa, spezie e condimenti, bevande, surgelati, altro. I sei di prima restano nello stesso
  ordine fra loro.
- **Il seed segue il file**, come per la stagione: un reparto cambiato a mano nel database, o
  vuoto, torna quello del file al seed successivo. Il reparto è obbligatorio nel file: un alimento
  nuovo ne sceglie uno, al limite «altro».
- **La mappa del codice è congelata** com'era prima di questo passo e fa da riserva solo quando la
  colonna è vuota (un alimento scritto da una versione precedente prima che il seed giri, o uno
  privato del passo 9). Per un rilascio, poi la riserva sparisce.
- **La dieta delle stanze non legge il reparto del database.** `violatesDiet` usa ancora la mappa
  congelata («carne e pesce» non è vegetariano, «latticini e uova» non è vegano): dove un negozio
  mette una cosa non deve decidere una dieta (§7.6), e spostare un alimento di reparto nel seed
  non deve cambiare chi può mangiarlo. Per questo la mappa **non può sparire** finché i campi
  vegetariano e vegano (§7.6) non sono scritti e letti al suo posto; oggi i due usi danno lo
  stesso risultato, perché nessuno è entrato o uscito da quei due reparti. La carne non ha un
  allergene che la riconosca: fino ad allora **ogni carne o pesce nuovo del seed va aggiunto anche
  alla mappa** (`carne_pesce`), altrimenti una stanza vegetariana lo lascia passare. Vale per il
  passo 7 (circa 250 alimenti nuovi); il §10 lo dice ai passi 3 e 7.
- **Ritorno indietro**: la versione precedente non scrive la colonna e la ignora; una riga della
  spesa con un reparto nuovo la mostra come «altro» (passo 1). Se in quella versione qualcuno
  salva la nota di una riga del genere, il modulo manda anche il reparto che mostra, e la riga
  resta «altro»: si risistema a mano, poco male.
- **Pagine aperte prima del rilascio**: una scheda rimasta aperta col codice vecchio conosce sei
  reparti, e le righe di olio, sale, pepe, vino e pane non le mostra finché non si ricarica la
  pagina (il sito non si ricarica da solo a ogni versione). Per la prossima volta,
  `groupByDepartment` mette sotto «Altro» un reparto che non conosce, invece di perderlo.
- **Le righe già nelle liste** tengono il loro reparto, anche quello scelto a mano: il ricalcolo
  non confronta il reparto, quindi lo cambia solo su una riga che aggiorna per altri motivi
  (quantità, prodotto, prezzo). Le liste nuove usano subito i reparti del seed.
- **La specifica** (§15.2) elenca i sei reparti di prima: lo scostamento è la decisione 6 del §13
  di `alimenti.md`.
## Campi e colonne in ordine (19/12/2026)

Deciso su delega della proprietaria, 19/12/2026, si può cambiare. Aveva chiesto «campi di testo
non attaccati a un lato né tirati su tutta la larghezza, tutto bello ordinato, e
l'impaginazione migliorata dove è ancora debole».

- **La barra in alto ha un'altezza nei token** (`--header-h`, 65 px: 64 di barra più il
  filetto). Le colonne che restano ferme scorrendo (i filtri del catalogo, la colonna di destra
  di una lista, l'indice dei passaggi in modalità cucina) partono sotto la barra invece di
  infilarcisi sotto. `html` ha uno `scroll-padding` della stessa misura: un'ancora, uno
  `scrollIntoView` o un campo raggiunto con Tab si fermano sotto la barra, e sul telefono sopra
  la barra in basso.
- **Un campo è largo quanto quello che contiene.** Nei pannelli che occupano tutta la pagina i
  campi si fermano a 32rem (il budget e i select dei filtri in «Boh, scegli tu», il nome nelle
  azioni della dispensa); «Dosi per» a 20rem; contenuto e unità di una confezione a 14rem + 8rem.
  Il modulo dei prezzi, il suo invito e la ricerca dei prodotti nella pagina di un negozio
  stanno nella larghezza di lettura (720 px); i prodotti sotto restano in due colonne.
- **Le pagine del modulo ricetta** (nuova, modifica, controllo di un'importazione, anche quando
  la bozza è già salvata) sono una colonna da 900 px al centro (`--page-form`, una terza
  larghezza accanto alle due di `docs/design.md`), titolo, fonte e note comprese, invece di un
  blocco a sinistra con 300 px vuoti a destra. Il titolo quindi non sta più sulla linea del logo,
  come nelle pagine di lettura. I tempi stanno due per riga sul telefono e quattro da 560 px.
- **Le righe di un modulo allineano i campi in alto**: nella modifica di una riga della lista
  Nota, Reparto e Prezzo pagato stanno in colonne e il suggerimento del prezzo va sotto il suo
  campo; i pulsanti hanno una riga loro. ~~«Aggiungi a mano» (lista e lista della stanza) mette il
  nome su una riga, Quanto e Reparto sotto, il pulsante su tutta la riga sul telefono; su una
  riga sola quando la colonna supera 40rem (container query, così conta anche la colonna di
  destra della lista a 960 px).~~ Dal 28/12/2026 è un campo solo con il suo pulsante accanto.
- **I lotti della dispensa vanno in colonne** (minimo 22rem, tre a 1440 px) invece che in righe
  da 1200 px con le matite a un metro dal nome. Il modulo di un lotto si apre dentro la sua
  scheda. Con uno o due lotti su desktop restano tracce vuote a destra (`auto-fill`): è voluto,
  perché `auto-fit` tirerebbe un lotto solo a 1200 px, che è il problema di partenza. Il
  pulsante «Elimina dispensa» e «Porta in casa» erano già larghi quanto il testo: non li ho
  toccati.
- **Un solo pulsante pieno nella pagina di un negozio** (regola 7): finché la pagina offre «Usa
  questo negozio» è lui quello pieno e «Inserisci un prezzo» è a contorno; quando il negozio è
  già in uso «Inserisci un prezzo» torna pieno. Aperto il modulo, «Salva prezzo» resta pieno: è
  l'invio di un modulo che si è scelto di aprire. Le pillole della disponibilità arrivano a
  44 px.
- **Le barre di avanzamento** (liste, stanza, importazione, voce del video, modalità cucina)
  crescono con `transform: scaleX()` invece di `width` (regola 19), in 200 ms, ferme con il
  movimento ridotto. L'estremità destra della parte piena ora è dritta: la taglia il binario.
- **Niente glifi al posto delle icone**: via le frecce «←» nei link per tornare alla stanza
  (quello della lista della stanza ora dice «Torna a «nome della stanza»»); ▾,
  ↻, ›, ⋯, × e ▶ diventano le icone Lucide corrispondenti (ChevronDown, RotateCw, ChevronRight,
  Ellipsis, X, Play), con gli stessi nomi accessibili.
- **Legende senza il margine del browser** (tempi della ricetta, allergie, impostazioni delle
  stanze): stanno sulla stessa linea dei campi sotto.
- Il segnaposto della ricerca nel catalogo è «Cerca: carbonara, ceci…»: quello lungo si tagliava
  a 390 px.

## Nuova ricetta a righe (21/12/2026, issue #32)

Aggiornata il 22/12/2026 da «Il modulo della ricetta come un foglio», in fondo: colonna «Letto come»,
tre pulsanti per riga, sezioni con i due punti e casella del totale non ci sono più.

Richiesta della proprietaria: ingredienti come righe di una tabella, passaggi come righe numerate e
non testo libero, tempi da scrivere o calcolati. Vale per ogni pagina del modulo ricetta (nuova,
modifica, controllo di un'importazione). Colonna unica, «Privata» e tag a sezioni c'erano già. I
dettagli sono **decisi su delega della proprietaria, 21/12/2026, si può cambiare**:

- **Una riga ha un campo solo**, non una casella per la quantità, una per l'unità e una per il nome:
  si scrive «200 g di spaghetti» come su un foglio e accanto si vede come l'abbiamo letto. Così si
  aggiunge in fretta, si incolla un elenco intero e il testo originale resta com'è. La tabella
  «Come l'abbiamo letto» che stava sotto è diventata la colonna «Letto come»; sul telefono sta
  sotto il campo della sua riga.
- **Tastiera.** Invio apre la riga dopo (a metà riga la divide) e non invia il modulo; più righe
  incollate diventano più righe, senza pallini (anche attaccati al testo) e, nei passaggi, senza i
  numeri copiati, anche quelli rimasti soli su una riga; Backspace a
  inizio riga la unisce a quella sopra; le frecce passano da una riga all'altra e Alt con le frecce
  la sposta. Le righe vuote non si salvano.
- **Spostare ed eliminare** con tre pulsanti per riga, niente trascinamento (sul telefono litiga con
  lo scorrimento). Il fuoco resta sulla riga spostata; dopo un'eliminazione va al campo della riga
  vicina (sul telefono a un suo pulsante, per non aprire la tastiera), mai su un altro cestino, e un secondo tocco entro mezzo secondo non conta. «Ripristina la riga
  eliminata» dice quale riga torna e la rimette accanto alla vicina di prima, nella sua sezione, anche
  se nel frattempo le altre si sono spostate. Togliere una riga vuota non tocca il ripristino.
- **Errori del server sulla loro riga**: «ingredients.3…» segna la riga giusta, contando come il server
  (senza sezioni e righe vuote), finché quella riga non cambia.
- **Le sezioni** restano una riga che finisce con i due punti, e «oppure» un inizio di riga: sono le
  stesse regole di prima, quindi le ricette salvate si riaprono uguali. Una sezione non ha numero.
- **Tempi.** Cottura e riposo si leggono dalle attese scritte nei passaggi (`minutesFromSteps`, le
  stesse dei timer) e si propongono con un pulsante: entrano nel campo solo con un tocco, perché due
  attese possono sovrapporsi, e portano «dai passaggi» finché valgono quanto dicono i passaggi; se i
  passaggi cambiano, l'etichetta sparisce e si propone il tempo nuovo. Decide la parola che segna
  l'attesa: se non dice la fase («attendete 5 minuti», «a fuoco spento») non si propone niente. La preparazione non si
  indovina: si scrive. Il totale calcolato ora si vede («Totale calcolato: 55 min») e se manca una
  fase il modulo dice quale, invece di lasciare il totale vuoto in silenzio. Sconosciuto resta `null`.
- **Limite.** Una volta salvata, solo il totale ricorda di essere calcolato (`totalIsDerived`). Una
  cottura presa dai passaggi con un tocco si salva come un tempo confermato da te: distinguerla anche
  dopo chiederebbe colonne nuove, e abbiamo preferito nessuna migrazione.

## Frigo, passo 1 (19/12/2026, issue #41 e #33)

Il primo passo del §10 di `docs/algoritmi/frigo.md`: gli eventi «Finito», «Buttato» e la
correzione registrata, e i tocchi sulla dispensa. Dove il codice si scosta dal documento:

- **La migrazione si divide per passi.** `0017_pantry-events` aggiunge solo `finished`,
  `correction` e `discarded` all'enum `inventory_event_type`. `answer`, le colonne nuove dei lotti
  (luogo, «aperto il», origine della data, confezione), `pantry_staples`, `pantry_questions` e le
  colonne di `shopping_items` dell'appendice A.1 arrivano con i passi che le usano. Resta tutto
  un'aggiunta, e nessuna migrazione usa i valori nuovi nel suo SQL. La tabella degli eventi è la
  `inventory_events` di prima: chi, quando, `operation_id` unico per dispensa, righe mai cambiate.
- **Le correzioni non arrivano dal browser.** `POST /pantries/:id/inventory-events` accetta
  acquisto, consumo, `finished` e `discarded`; la correzione la scrivono le rotte dei lotti, nella
  stessa transazione, come dice A.2. Gli `operationId` del server sono `lot:<id>:add` (aggiunta),
  `lot:<id>:v<versione>` (modifica) e `lot:<id>:delete` (rimozione): con `lot:<id>:v<versione>`
  per tutti, l'aggiunta (versione 0) e la prima modifica avrebbero avuto lo stesso id. Gli id del
  browser con i due punti si rifiutano (422).
- **«Finito» sulla pagina è sul lotto.** La dispensa mostra i lotti, non una card per alimento, e
  il tocco vale per quel lotto. L'API accetta anche «Finito» sull'alimento intero (senza `lotId`),
  che servirà alla risposta «No, è finito» (passo 6). Un alimento senza lotti in quella dispensa
  risponde 404.
- **«Buttato» è un tocco più una conferma nella riga.** Il tocco apre, nella riga e non in un
  dialogo, il motivo facoltativo (niente scelto, tranne «Scaduto» su un lotto con la data passata,
  che si toglie con un tocco) e, se la quantità è nota, «Tutto» o «Una parte»; «Butta via» manda
  l'evento. Il motivo e la parte viaggiano con l'evento, che non si riscrive dopo: chiederli prima è
  l'unico modo di averli senza un secondo evento. «Finito» invece è un tocco solo, senza conferma:
  un errore si corregge dai «Finiti».
- **Una parte di una scorta senza quantità non si butta** (422): non si sa quanto ne resta.
  Buttare un lotto già assente (due telefoni insieme) non cambia niente e non va sotto zero.
- **«Rimuovi» passa nella correzione.** Il cestino accanto a «Buttato» avrebbe detto la stessa
  cosa con un altro significato. Togliere un lotto («non c'è mai stato», «l'ho scritto due volte»)
  è una correzione (§4.3): sta nel pannello della matita, che ora si chiama «Correggi», come
  «Togli dalla dispensa».
- **L'ultimo evento si vede sul lotto** finché il lotto è come l'evento l'ha lasciato (stessa
  versione): «Finito oggi», «Buttati 200 g ieri · andato a male», e in una casa il nome che l'altra
  persona usa in quella casa («Finito il 17 dic · Marco», §8.3), con «(non è più in casa)» se è
  uscita (`condivisione.md` §6.2). Le correzioni non si mostrano: quello che vedi è già la
  correzione. Si leggono solo gli ultimi 200 Finito e Buttato della dispensa: un lotto finito da
  più tempo resta tra i «Finiti» con la sola parola «Finito».
- **I lotti finiti non contano nel limite di 300** per dispensa (A.1), già da ora: con «Finito» i
  lotti assenti diventano la norma. Finché il passo 2 non riusa i lotti assenti, un tetto di 2000
  righe per dispensa, finiti compresi, evita che crescano senza fine: oltre, si tolgono dai
  «Finiti». Se il deploy torna alla release precedente, quella conta di nuovo tutti i lotti nei 300.
- **Il ritmo non c'è ancora**: gli eventi `discarded` hanno già il loro motivo e la quantità
  buttata nel risultato, così il passo 5 non li confonderà con un consumo.

*Deciso su delega della proprietaria, 19/12/2026, si può cambiare.*
## Catalogo, passo 5: il corpus (19/12/2026, issue #38)

Il passo 5 del §10 di `docs/algoritmi/alimenti.md`: il corpus del §9.1, scritto **prima**
dell'abbinatore, e i numeri di oggi come punto di partenza. Nessun cambio al codice che legge le
righe, al seed o al database: solo dati e un test. Scelte che il documento lasciava aperte, ognuna
**decisa su delega della proprietaria, 19/12/2026, si può cambiare**:

- **Due file invece di uno.** `packages/domain/src/matching/corpus.it.json` (sviluppo, 294 righe:
  le regole possono guardarle) e `corpus.held-out.it.json` (tenute da parte, 110 righe). In un
  file solo, aprirlo per scrivere una regola vorrebbe dire vedere anche le righe chiuse. Il test e
  il punteggio (`matching/corpus.ts`) li leggono tutti e due e stampano i numeri separati.
- **Le quote del §9.1** sono rispettate sul totale: 404 righe, almeno 60/50/50/30/20/30/30/30/60/40
  per tipo (46 misure e 62 trappole). Le tenute da parte coprono tutti i tipi, in proporzione.
- **Le righe tenute da parte sono nuove.** Nessuna riga d'ingrediente è già nei test del lettore,
  nei documenti o nelle 18 ricette d'esempio: il lettore è stato scritto guardando quelle righe,
  quindi non sarebbero state davvero «tenute da parte» (fa eccezione un titolo di una parola,
  «Ingredienti»). Le righe d'esempio dei documenti (§2, §5.3, §8, §9.1) stanno nella parte di
  sviluppo. Tutte le righe sono scritte da noi, nessuna presa da un sito.
- **La risposta attesa è quella del progetto, non quella di oggi**: alimento, unità del catalogo
  (`units.ts`, «qb» per q.b., niente unità per una riga senza quantità), minimo, massimo, nota,
  opzionale, se si chiede conferma. Le righe doppie hanno un alimento per parte, in ordine. Le
  misure si confrontano in grammi e millilitri, esatte («1,5 kg» = «1500 g»). Il peso scritto di
  una confezione è la quantità («1 barattolo da 400 g di ceci» = 400 g), come già fa il lettore.
- **38 alimenti attesi non sono ancora nel catalogo** (`latte` e `farina` come genitori, `pesca`,
  `latte-cocco`, `olio-arachidi`, `farina-mandorle`, `pesto-genovese`…). Le chiavi sono proposte
  per il passo 7, che può cambiarle insieme al corpus. Ogni riga con un alimento che manca dice gli
  allergeni che deve portare, certi e «può contenere», con le stesse abitudini del seed (il
  cioccolato «può contenere» frutta a guscio, latte e soia come il fondente; i gnocchi le uova come
  la pasta); il test lo controlla.
- **Dove il documento non sceglieva**, la risposta attesa:
  - «panna» da sola resta non riconosciuta e si chiede (la prima strada del §4.3);
  - «ceci» in una lattina o in un barattolo sono ceci cotti (§5.3);
  - le parole regionali (rughetta, petonciano, scalogna) sono sinonimi di tipo `regionale`: nessuna
    domanda. I refusi passano dalla ricerca approssimata: si chiede, con l'alimento giusto già
    scelto;
  - le varietà e le provenienze (San Marzano, Pachino, Tropea, Sulmona, Amatrice, perline,
    romanesche) sono dichiarate per il loro alimento (§6.3): nessuna domanda, varietà nella nota;
  - «mandorle tritate» è un alimento a sé (§4.1: non sono mandorle intere), come «tonno al
    naturale», «tonno fresco» e «salmone affumicato» rispetto a tonno sott'olio e salmone;
  - «pasta senza glutine» resta non riconosciuta e si chiede, e porta il glutine (§7.1); «latte
    senza lattosio» è un figlio di «latte» e porta il latte (decisione 5);
  - **«2 cucchiai di burro di arachidi»** (§8) oggi ha l'alimento `burro-arachidi`, entrato nel
    catalogo dopo il documento: la frase intera è un sinonimo, quindi la risposta attesa è
    quell'alimento, senza domanda. L'avviso degli allergeni del §6.5 resta per «burro» quando la
    riga parla di arachidi e il sinonimo non c'è.
- **Le risposte attese contano su parole di allergene più precise.** Il §6.5 chiede sempre quando
  le parole della riga indicano un allergene che l'alimento non ha. Con `allergensInName` di oggi
  questo succederebbe per errore su alcune righe con la risposta «nessuna domanda»: «panetto»
  comincia come «pane» (glutine), «noci di burro» e «pesche noci» sembrano frutta a guscio,
  «farina di nocciole» e «l'acqua della pasta» sembrano glutine. Sono errori delle parole, non
  domande giuste: il passo 6 li corregge in `allergensInName` prima di usarla per chiedere.
- **Come si misura oggi.** L'abbinamento di oggi (`packages/db/src/recipes/resolve.ts`) cerca i
  sinonimi nel database, e `packages/domain` non può importare l'ORM. Il test rifà la stessa
  ricerca, esatta, sui sinonimi pubblici letti dal file del seed
  (`packages/db/seed-data/ingredients.json`, nome più `aliases`, come li inserisce
  `seedIngredients`), dopo `parseIngredientsText`, che salta titoli e righe vuote come nella
  revisione. Un solo alimento: abbinato senza chiedere. Più alimenti: si chiede. Nessuno: la riga
  resta non riconosciuta, senza domanda (§6.5, «sì, se ci sono candidati»). I sinonimi privati non
  ci sono: nel corpus non c'è una persona.
- **Le misure del §9.2**, come le conta il test: la precisione è sulle righe abbinate senza
  chiedere; «senza chiedere» sono le righe abbinate giuste senza domanda, sulle righe che hanno un
  alimento (i non-alimenti non contano); le domande e le quantità sono su tutte le righe. Una
  **domanda mancata** è una riga che doveva chiedere (refuso, più candidati, avviso degli allergeni)
  e invece è stata abbinata da sola. Un errore allergene è un allergene dell'alimento atteso (certo
  o «può contenere») che manca dagli allergeni della riga del §7.1. Una riga su cui si chiede non è
  ancora abbinata: porta solo gli allergeni delle sue parole, anche se ha un candidato già scelto.
  Note e opzionale si contano, senza obiettivo.
- **Il test non fallisce sotto gli obiettivi del §9.2, per ora.** Oggi non c'è un abbinatore, e
  gli obiettivi valgono dal passo 6. Fallisce se il corpus è malformato e se un numero peggiora
  rispetto al punto di partenza salvato in `matching/corpus.baseline.json`: precisione, righe senza
  chiedere, quantità giuste, errori allergene, quantità diventate zero, domande mancate. Le domande
  in sé non hanno un limite dal punto di partenza: oggi quasi non se ne fanno, e l'abbinatore deve
  farne di più. Il punto di partenza ha anche l'impronta delle righe: cambiare o aggiungere righe
  fa fallire il test finché non si registrano di nuovo i numeri, così il cambio si vede nella PR.
  `CORPUS_BASELINE=update pnpm --filter @boh/domain test corpus` stampa il file nuovo da copiare.
  Il controllo è sui totali di ogni parte, non tipo per tipo. Il passo 6 mette nel test gli
  obiettivi veri.
- **Gli errori allergene oggi non sono zero** (22), quindi non possono bloccare a zero come dice il
  §9.2: per ora non possono crescere, e il passo 6 deve portarli a zero. Quasi tutte sono righe che
  oggi restano non riconosciute, dove le parole non bastano: pasta sfoglia, brisée e frolla (latte;
  la frolla anche le uova), crema di nocciole, pesto, cioccolato bianco e al latte, maionese (senape),
  gnocchi (uova), dado e brodo (sedano; il dado anche glutine e soia), i refusi «parmiggiano»,
  «mozzarela» e «prosciuto cotto» (latte), «zucchero a velo… per decorare» (glutine), «olio di
  semi per friggere» (arachidi e soia). Una è un errore delle parole di oggi: «pasta senza
  glutine» perde il glutine, perché `allergensInName` lo mette fra i «senza» invece di tenerlo
  (§7.1: le parole aggiungono, non tolgono).

Il punto di partenza, il lettore e l'abbinamento di oggi:

| Parte | Righe | Precisione (obiettivo ≥ 99%) | Senza chiedere (≥ 85%) | Domande (≤ 15%) | Domande mancate | Quantità giuste (≥ 97%) | Errori allergene (0) | Zeri (0) |
|---|---|---|---|---|---|---|---|---|
| Sviluppo | 294 | 96,1% (171 su 178) | 66,3% | 1,0% | 0 | 91,8% | 14 | 0 |
| Tenute da parte | 110 | 100% (59 su 59) | 60,2% | 0% | 0 | 90,9% | 8 | 0 |

- **La precisione è già alta perché l'abbinamento di oggi quasi non tira a indovinare**: trova solo
  frasi intere. Dei suoi 7 errori, 5 sono i sinonimi che il §4.3 toglie («latte» che oggi è latte
  intero, 4 righe, e «olio di arachidi» che oggi è olio di semi); gli altri 2 sono righe doppie
  dove trova solo il primo alimento («olio, sale e pepe q.b.» diventa solo olio).
- **Le righe senza chiedere** sono basse dove serve il §6.1: righe doppie (5,6% e 0%), refusi e
  regionali (9,1% e 12,5%), trappole (47,7% e 23,5%) e parti («il succo di mezzo limone»).
- **Le quantità sbagliate** sono le righe doppie, le parti, «2/3 uova» e «6/8 foglie» (letti come
  frazioni), «un uovo e mezzo», i filetti (unità non ancora letta), «1 noce di cocco» e «2 dadi di
  carne» (l'unità al posto dell'alimento), i pesi dopo il nome («1 confezione di mozzarella da
  125 g») e gli attrezzi con un numero («1 teglia da 24 cm», che non è un ingrediente).




## Catalogo, passo 6: l'abbinatore (19/12/2026, issue #38)

Il passo 6 del §10 di `docs/algoritmi/alimenti.md`: l'abbinatore puro
(`packages/domain/src/matching/matcher.ts`, versione 1) e `packages/db/src/recipes/resolve.ts` che
lo chiama. Il catalogo resta quello di oggi: niente alimenti, sinonimi, plurali o varietà nuovi
(sono il passo 7). Scelte che il documento lasciava aperte, ognuna **decisa su delega della
proprietaria, 19/12/2026, si può cambiare**:

- **Com'è fatto.** `buildMatcherIndex` riceve il catalogo come dati semplici (alimenti con nome,
  plurale, genitore, allergeni, «può contenere», varietà; sinonimi con tipo e fonte), `matchLine`
  legge una riga già letta da `parseIngredientsText`. I passi del §6, in ordine: il nome intero
  fra i sinonimi (anche senza spazi e apostrofi, e con «di» davanti a vocale scritto «d'», così
  «olio di oliva» e «olio d'oliva» sono la stessa chiave); il nome senza uno scopo finale («per friggere», «per la
  spianatoia», solo se la frase intera non è un sinonimo) e senza parole neutre; una varietà
  dichiarata (§6.3); la ricerca approssimata, che propone soltanto. Poi il controllo degli
  allergeni (§6.5), che vince su tutto. `resolve.ts` carica alimenti approvati e sinonimi visibili
  (pubblici più i privati della persona) a ogni chiamata e li passa all'abbinatore.
- **Livelli.** Un solo alimento da sinonimo o varietà: *alta*, abbinato senza chiedere. Un
  sinonimo che porta a più alimenti («farina» oggi: 0 e 00): *nessuna*, si chiede con i
  candidati e nessuno scelto. Ricerca approssimata: *media*, si chiede con il primo candidato
  proposto. Nulla: riga non riconosciuta, senza domanda. *Certa* è solo la scelta di una persona.
- **La ricerca approssimata** prende il punteggio migliore fra lettere (distanza con gli scambi)
  e parole in comune (un refuso ogni cinque lettere), soglia 0,8, al massimo tre candidati. Le
  parole di cinque lettere o meno non hanno refusi: «penna» non è «panna», «pesci» non è «pesca». La soglia è fissata sul corpus di sviluppo: passano «zuchine»,
  «parmiggiano», «pattate»; non passano «pesche» (pesce), «tonno fresco» (tonno sott'olio),
  «farina di riso» (di mais).
- **Gli scopi** (§6.1): uno scopo in fondo al nome va nella nota. Solo quelli di un elenco chiuso
  (cuocere, friggere, ungere, la teglia, lo stampo, la spianatoia, una parte della ricetta come
  l'impasto, il ripieno, il sugo) lasciano l'abbinamento sicuro. Gli altri («per decorare», «per la
  glassa», «per tramezzini») possono voler dire un altro prodotto (zucchero a velo, pane in
  cassetta): l'alimento è proposto e si chiede. Uno scopo davanti («Per servire parmigiano») va
  nella nota allo stesso modo.
- **Parole neutre** (§4.1), oltre a quelle del documento: sgocciolato, sbriciolato, caldo, fuso,
  morbido, ammorbidito, lavato, mondato, pulito, a dadi, a dadini, a rondelle, a pezzetti. Restano fuori
  tritato, grattugiato, secco, fresco, intero: cambiano cosa si compra. Le parole tolte vanno nella
  nota della riga.
- **Righe che non sono alimenti**: titoli senza due punti («Ingredienti per 4 persone», «Per la
  crema»), «per servire», «per decorare» senza altro, righe che cominciano con un attrezzo («1
  teglia da 24 cm», «carta forno»). Non si abbinano e non chiedono. Un attrezzo o una misura dentro
  una riga di cibo non la toglie: «burro per la teglia» è burro, «2 cm di zenzero» è zenzero (con
  «cm» come unità, come «filetti»).
- **Righe doppie** (§6.1): «olio, sale e pepe q.b.» e «sale + pepe» si dividono solo se ogni parte
  è un alimento del catalogo e la riga non ha una quantità; con una quantità («200 g di pasta e
  fagioli» con le parti note) si chiede, con le parti come candidati. **L'API non salva ancora le
  parti**: una riga doppia resta una riga sola, non riconosciuta e senza candidati, come oggi. Il
  contratto delle ricette non cambia; dividere le righe salvate tocca contratti, modulo e revisione
  ed è un passo a sé.
- **Unità che sono alimenti e barattoli.** «1 noce di cocco» e «2 dadi da brodo» sono alimenti
  (la frase intera è un sinonimo), non un'unità; «2 filetti di acciuga» ha l'unità «filetto» anche
  se il catalogo delle unità non la conosce; «1 barattolo di ceci» cerca prima «ceci in
  scatola», «cotti», «lessati» (§5.3). Le quantità rilette così valgono per il corpus; l'API salva
  la quantità del lettore, come oggi.
- **Controllo degli allergeni** (§6.5): se le parole della riga (§7.1, certe e «può contenere»)
  nominano un allergene che il candidato non ha, né certo né come traccia, si chiede sempre, anche
  per una riga facoltativa, e non si propone nessun candidato; l'API restituisce il candidato
  scartato fra quelli da scegliere, mai già scelto. Una riga che si dice «senza glutine», «senza
  latte», «senza uova» o «senza solfiti» chiede sempre, anche se facoltativa: solo chi cucina può
  scegliere l'alimento giusto, e oggi il catalogo non ce l'ha. «Senza lattosio» invece non è una
  dichiarazione d'assenza: il latte senza lattosio è latte (decisione 5), e la riga non chiede per
  questo.
- **Solo le parole che nominano un allergene fanno chiedere.** Le parole delle tracce («olio di
  semi», «dado», «l'acqua di cottura della pasta») restano negli allergeni della riga (§7.1), come
  «può contenere», ma non fanno scattare l'avviso: sono abitudini di produzione, non un altro
  alimento. Così «sale per l'acqua della pasta» resta sale, con la traccia di glutine.
- **`allergensInName` corretta** (§7.1):
  - **«senza X» non toglie più niente.** «Pasta senza glutine» non riconosciuta porta il glutine.
    Questo cambia una riga della decisione «Allergie e cibi che non mangi»: una riga non
    riconosciuta che si dice «senza glutine» non porta più la ricetta a «da controllare» ma a
    «contiene», come ogni altra parola di allergene. La riga si collega a mano all'alimento senza
    glutine quando il catalogo lo avrà.
  - **Falsi allarmi tolti**: «panetto» (il pane è una parola intera: pane, pani, panini,
    panettone, pangrattato e simili), «noci di burro», «pesche noci», «farina di nocciole» (e di
    noci, mandorle, pistacchi, legumi e semi: portano il loro allergene, non il glutine), «l'acqua
    della pasta» e «l'acqua di cottura della pasta» (che però portano il glutine come traccia).
  - **Parole composte**: pasta sfoglia, brisée e frolla (latte; la frolla anche uova), pesto
    (latte, frutta a guscio), focaccia, taralli, friselle, avena (glutine), besciamella (glutine e latte).
  - **Tracce dalle parole**, con le stesse abitudini del seed: zucchero a velo, lievito per dolci e
    farina di mais «possono contenere» glutine; pasta e gnocchi uova; cioccolato e cacao latte,
    frutta a guscio e soia; olio di semi arachidi e soia; dado e brodo sedano (il dado anche
    glutine e soia); maionese senape; paprika e curry sedano e senape; capperi e olive solfiti.
    Nelle stanze contano come tracce, non come «contiene».
  - **Refusi**: una parola di almeno nove lettere a un errore da una parola di allergene, con le
    stesse prime due lettere («parmiggiano», «prosciuto cotto»; non «panetto»). I cibi veri a una
    lettera da una parola di allergene sono esclusi («cannellini» non sono «cannelloni»), e un test
    controlla che nessun nome o sinonimo del catalogo nomini un allergene che il suo alimento non
    ha.
  - «a dadi» è un taglio, non un dado; «noccioline» sono arachidi, non nocciole; la pasta sfoglia,
    la pasta per pizza e la pasta madre non hanno la traccia d'uovo della pasta secca.
- **Il lettore** (§6.1, senza catalogo): «2/3 uova» e «6/8 foglie di salvia» sono intervalli (il
  primo numero almeno 2, il secondo più grande, nessuna unità di misura o un'unità al plurale;
  «2/3 di tazza» e «2/3 kg» restano frazioni); «un uovo e mezzo» è 1,5; «1 confezione di
  mozzarella da 125 g» è 125 g; «il succo di mezzo limone», «la scorza grattugiata di un'arancia»
  sono l'agrume con la parte nella nota (`succo`, `scorza grattugiata`), «appena spremuto» nella
  nota.
- **Metodo e versione sulle righe** (§6.6): `match_method` è `alias`, `variety` o `fuzzy` per
  l'abbinatore, `person` per una scelta della persona, vuoto per una riga senza alimento;
  `matcher_version` è su ogni riga salvata. Una proposta della ricerca approssimata non è un
  abbinamento: la riga resta non riconosciuta e il metodo vuoto finché la persona non sceglie.
- **Ancora da fare** (non in questo passo):
  - i sinonimi sbagliati del §4.3 («latte» → latte intero, «olio di arachidi» → olio di semi)
    restano: toglierli vuol dire cambiare il seed, che li cancella solo dal passo 7 (§3.5), insieme
    ai genitori che li sostituiscono;
  - le varietà: l'abbinatore le legge, ma la colonna e i dati arrivano col catalogo del passo 7;
  - il modulo delle ricette mostra un menu solo con più di un candidato: la proposta già scelta
    del §6.7 per una riga con un solo candidato è un cambio dell'interfaccia, da fare a parte;
  - il reparto viaggia con l'alimento ma l'abbinatore non lo usa;
  - l'anteprima del modulo (`/ingredients/resolve`) manda solo i nomi: le parole della nota, i
    barattoli e le unità che sono alimenti contano solo al salvataggio, e un'anteprima può dire
    «riconosciuto» per una riga che poi chiede. Allinearle vuol dire mandare le righe intere, un
    cambio dei contratti. Il catalogo si carica e si indicizza a ogni chiamata: va bene con 146
    alimenti, col passo 7 conviene tenerlo in memoria;
  - «3/4 mela» diventa un intervallo da 3 a 4 mele: il lettore non sa ancora se il nome è al
    plurale;
  - (già prima di questo passo) l'alimento scelto da una persona si controlla solo che esista, non
    proprietario e stato; e l'abbinamento di un import pubblico usa anche gli alimenti privati di
    chi salva, che il §3.4 esclude. Non succede finché il passo 9 non scrive alimenti privati: va
    sistemato lì.
- **Gli obiettivi del §9.2 nel test.** Bloccano da subito: domande ≤ 15%, quantità ≥ 97%, zero
  quantità diventate zero, zero domande mancate, zero errori allergene sulla parte di sviluppo.
  Precisione ≥ 99% e righe senza chiedere ≥ 85% aspettano il catalogo del passo 7: i 5 errori di
  precisione rimasti sono tutti i sinonimi del §4.3, e quasi tutte le righe che ancora chiedono o
  restano non riconosciute aspettano un alimento (38 chiavi in tutto il corpus) o una varietà.
- **La parte tenuta da parte** si stampa solo come totali, mai riga per riga né per tipo. Ha un
  errore allergene: non lo si è cercato, per non scrivere una regola su quelle righe; il test
  impedisce che cresca, e il passo 7 lo misurerà di nuovo.

Prima e dopo (prima: l'abbinamento di oggi, «Catalogo, passo 5»):

| Parte | Righe | Precisione (obiettivo ≥ 99%) | Senza chiedere (≥ 85%) | Domande (≤ 15%) | Domande mancate | Quantità giuste (≥ 97%) | Errori allergene (0) | Zeri (0) |
|---|---|---|---|---|---|---|---|---|
| Sviluppo, prima | 294 | 96,1% (171 su 178) | 66,3% | 1,0% | 0 | 91,8% | 14 | 0 |
| Sviluppo, dopo | 294 | 97,6% (203 su 208) | 78,7% | 6,5% | 0 | 99,7% | 0 | 0 |
| Tenute da parte, prima | 110 | 100% (59 su 59) | 60,2% | 0% | 0 | 90,9% | 8 | 0 |
| Tenute da parte, dopo | 110 | 100% (73 su 73) | 74,5% | 6,4% | 0 | 99,1% | 1 | 0 |

## Il calendario: più giorni, la casa e i commenti (20/12/2026, issue #29)

Progetto dell'issue #29, prima del codice: [`algoritmi/calendario.md`](algoritmi/calendario.md).
Riprende il punto 1 di #4 ed è un anticipo di R2, «Collaborazione persistente tra account» (spec §3,
§17.1), come le case. Non decide di nuovo quello che hanno già deciso `condivisione.md` (calendario
personale e di casa, chi lo cambia, «A tavola», ospiti, versioni, «Annulla», inviti della casa),
`consigli.md`, `spesa.md` e `frigo.md`: li cita.

Le 29 domande aperte (§17 del documento) le ha decise l'agente il 20/12/2026; ognuna porta la formula
«**deciso su delega della proprietaria, 20/12/2026, si può cambiare**». In breve:

- cinque posti al giorno (colazione, pranzo, merenda, cena, dolce), fino a tre voci per posto; pranzo
  e cena sempre visibili, gli altri quando servono;
- il dolce è un posto a sé, e il motore ci propone solo dolci con il fattore del pasto ×1 (un'aggiunta
  alla tabella di `consigli.md` §5.4, scritta anche lì);
- il calendario chiede un account e nasce con l'account o con la casa; nel personale si vedono, in sola
  lettura, i pasti di casa in cui si è a tavola;
- una voce è una ricetta (che segue l'ultima versione finché non è cucinata), una voce libera o gli
  avanzi di un altro pasto; ogni voce ha una nota di 200 caratteri;
- in casa le persone di un pasto seguono chi è a tavola, finché non si cambiano a mano; un pasto chiuso
  (passato, cucinato o saltato) non cambia più; spostare un pasto in un altro giorno azzera le assenze;
- «Riempi i giorni vuoti» propone e non salva finché non si conferma; di default pranzo e cena; salta
  i posti riempiti nel frattempo; le scadenze contano dal giorno del pasto e spingono un pasto solo;
- tempo massimo nei giorni feriali: impostazione facoltativa del calendario, spenta;
- avanzi: un pasto «Avanzi di…» entro 7 giorni, le cui persone si sommano al pasto d'origine nella
  spesa e in «Ho cucinato»;
- «Non ci sono» con un tocco su ogni pasto di casa, al posto del commento più comune; niente reazioni;
- commenti solo sui pasti del calendario di casa, tra membri attivi, niente sulle stanze; 1–500
  caratteri di testo semplice senza link cliccabili, 50 per pasto, 20 ogni 10 minuti per persona,
  fino a 7 giorni dopo il pasto;
- un commento lo modifica solo l'autore (con «modificato»), lo elimina l'autore, lo toglie chi gestisce
  la casa lasciando «Commento tolto da…»; i commenti seguono il pasto, con una riga quando si sposta o
  cambia ricetta, e spariscono con lui;
- chi esce dalla casa lascia i suoi commenti con «(non è più in casa)»; chi cancella l'account li
  cancella. **È un'eccezione alla decisione 8 di `condivisione.md`** (quello che si scrive in casa
  resta alla casa senza nome), solo per i commenti: i pasti restano come prima. `condivisione.md` §6.4,
  §12 e §14 la riportano;
- commenti nuovi: un contatore sul pasto, in cima al calendario e nella pagina Casa; nessuna notifica
  e nessun «letto da»;
- la lista nasce per il padrone del calendario; un pasto già in un'altra lista aperta resta fuori di
  default; se il calendario cambia, la lista lo dice e propone il ricalcolo di `spesa.md` §8, senza
  cambiare da sola; le liste di casa non prenotano la dispensa per i pasti personali dei membri, perché
  la lista rivelerebbe il calendario personale di qualcuno;
- «Ho cucinato» prende l'identità del pasto anche nel calendario personale (con un contatore delle
  cotture, così cucinare di nuovo dopo «Segna come non cucinato» funziona), si segna fino al giorno
  dopo, e «Segna come non cucinato» non restituisce la dispensa; per 7 giorni «L'hai cucinato?», con
  «No» che segna il pasto saltato;
- polling ogni 15 s per il calendario di casa, ogni 60 s per il personale solo se si è in una casa;
  niente coda senza rete per il calendario;
- limiti: si scrive da 14 giorni fa a 180 avanti, si leggono 42 giorni per richiesta, «Riempi» e la
  spesa fino a 14 giorni, 6 ospiti per pasto, pasti e commenti tenuti 13 mesi;
- il calendario sta nella sezione Cucina («Boh, calendario»; dal 23/12/2026 ha una sezione sua); la barra in basso del telefono non cambia.

**Scostamento dalla spec**: la spec §3.2 esclude «chat tra utenti». I commenti sui pasti li ha chiesti
la proprietaria (20/12/2026) e restano stretti: attaccati a un pasto, solo tra persone con account
nella stessa casa, senza tempo reale, senza notifiche, senza conversazioni fuori da un pasto
(`calendario.md` §7.7).

Ogni passo dell'implementazione (`calendario.md` §14) aggiunge qui la sua voce, con gli scostamenti
dal documento.

## Quota di mai provate (20/12/2026, issue #39)

Quarto cambio di comportamento del passo 4 di [algoritmi/consigli.md](algoritmi/consigli.md) §11:
la decisione 8 del §12 e il §7. **Con un account, almeno una proposta su tre è una ricetta che
non hai mai cucinato, finché ce ne sono.** Una su tre arrotondata per eccesso
(`untriedQuota(count) = ceil(count / 3)`): 1 delle 3 carte di Sorprendimi, 3 delle 9 della home,
3 delle 8 e 4 delle 12 idee della ruota, come nella tabella del §7.

- **Dove**: `packages/domain/src/recommend/draw.ts` (`UntriedQuota`, `untriedQuota`, dentro
  `drawOrder` e `seededDraw`); `pickSurprise` (Sorprendimi e la ruota), `picksForToday` (la home)
  e `planWheelFill` la accendono quando c'è un profilo dei gusti, cioè un account. `neverCooked`
  in `taste.ts` dice se una ricetta è mai provata.
- **«Mai cucinata»** vuol dire: nessuna cottura dell'account per quella ricetta, in tutto lo
  storico. Il profilo dei gusti legge solo le cotture degli ultimi 60 giorni e quelle più vecchie
  con un giudizio, quindi una ricetta cucinata 90 giorni fa senza giudizio sembrerebbe nuova: per
  questo l'API carica anche `loadTried` (`apps/api/src/recommend/load.ts`, un
  `SELECT DISTINCT recipe_id` sulle cotture dell'account, senza limite di tempo, come dice
  l'appendice A.5). Le tre route lo fanno con `loadTaste`. Nessuna migrazione: la query usa
  l'indice `cooking_records_owner_cooked_idx`.
- **Come sceglie**, uguale ovunque: si estrae la pagina come prima; se ha abbastanza mai provate
  resta **identica**. Se no, le ultime scelte che non sono mai provate (le meno volute: scelte
  dopo le altre) lasciano il posto alle mai provate che vengono prima nell'estrazione, con prima
  una categoria che la pagina non ha; poi la pagina si rimette nell'ordine dell'estrazione, con la
  varietà per categoria su tutta la pagina, quota compresa. Senza la varietà è esattamente
  l'appendice A.3, passo 4 («`ceil(count / 3)` posti alle mai cucinate, il resto tra tutte,
  poi l'ordine per chiave»): stesse ricette in pagina. La quota non tira numeri casuali suoi: gli
  ospiti e le pagine che la rispettano già non cambiano. In Sorprendimi, però, una pagina cambiata
  dalla quota cambia la cronologia, che entra nel seme delle pagine dopo: anche quelle cambiano.
- **I filtri rigidi vincono sempre**: la quota pesca solo tra le sicure fresche (gruppo `propose`
  di `gate`), dopo pronte, allergie, «non rifarei» e ruota già piena. Non porta mai avanti una
  ricetta in coda (appena cucinata: è già provata per definizione) né una «da controllare»; se le
  sicure non hanno mai provate, non c'è quota.
- **Le pagine**:
  - **Sorprendimi** (`POST /recipe-search` con `shuffle`): la quota lavora tra le fresche del giro.
    Porta le mai provate all'inizio del giro (una per pagina finché il giro ne ha), ma non le
    riporta in un giro che le ha già mostrate: in un giro ogni ricetta esce ancora una volta sola.
    Quindi su un giro intero le mai provate sono le stesse di prima, solo prima. Nella pagina che
    chiude un giro e apre il successivo la quota conta tutta la pagina, ma le ricette rimaste del
    giro vecchio restano tutte: la quota usa solo i posti liberi. Con 4 carte, 3 rimaste già
    provate e un posto libero, la pagina ha una mai provata sola. «Altre idee» e «Forse
    vanno bene» non cambiano: sono ricerca (decisione 10).
  - **Home** (`GET /recommendations/today`): almeno 3 su 9 tra la ricetta di oggi e le altre.
    **La ricetta di oggi non cambia mai per la quota**: resta la prima estratta con i pesi al
    quadrato, mai provata o no (§7), e conta per la quota se è mai provata. Con `limit=1` la home
    è solo la ricetta di oggi, e la quota non c'entra.
  - **Ruota** (`POST /wheel-fill`): la quota vale su quello che «Riempila» aggiunge, non sulle voci
    già sulla ruota (che possono essere testo scritto a mano).
  - **Stanze** e **calendario**: non ancora. Le stanze entrano con il passo «le stanze passano
    dal motore», e con loro «mai provata» nei gruppi (mai cucinata da nessuno a tavola di cui
    sappiamo qualcosa, §7); il calendario (#29) nascerà con la quota sulla settimana.
- **La frase**: nessuna nuova. «Non l'hai mai provata» è la frase del fattore novità ×1,2 del
  §5.7, che questa PR non aggiunge: la quota non spinge il peso, e la proprietà 10 del §10.2
  vuole una frase solo quando il suo fattore ha spinto la ricetta. Arriverà con quel fattore.
- *Deciso su delega della proprietaria, 20/12/2026, si può cambiare* (il documento non lo dice,
  o lo dice per i gruppi):
  - **«con un account»** basta: la quota vale anche per un account che ha cucinato ma non ha mai
    dato un giudizio né salvato un preferito. «Con dati» (§6, decisione 14) parla dei gusti, e
    l'appendice A.3 lo usa per i gruppi; «mai provata» parla delle cotture. Un account che non ha
    mai cucinato niente ha tutto mai provato, e la quota è già piena;
  - **anche per pagine da una o due**, una mai provata (una su tre arrotondata per eccesso):
    «Riempila» con un solo posto libero sulla ruota propone una mai provata, se ce n'è una tra le
    sicure. La home da una sola è l'eccezione detta sopra;
  - **in Sorprendimi la quota resta dentro il giro**, come detto sopra, invece di riportare una
    mai provata già vista in questo giro: «ogni ricetta esce una volta per giro» (§7) è una regola
    che la pagina mostra, la quota no;
  - **chi lascia il posto** sono le ultime scelte, e **chi entra** le prime mai provate
    dell'estrazione, con prima una categoria nuova; una pagina che rispetta già la quota non
    cambia, così le fotografie e la home di chi ha poca storia restano quelle di prima;
  - **una ricetta salvata tra i preferiti ma mai cucinata** è mai provata;
  - **una ricetta cucinata in una versione precedente** è provata: conta la ricetta, non la
    versione; una ricetta cancellata dopo la cottura non conta (non si può proporre).
- **Da sapere**: con poche mai provate rimaste, sono quasi sempre le stesse a occupare i posti
  della quota: a chi ha cucinato 76 ricette su 80, la home ne mostra 3 delle 4 rimaste ogni giorno,
  e così ogni «Riempila» da 8. È la quota che fa il suo lavoro («finché ce ne sono»); se diventa
  ripetitivo, si può decidere di limitarla, per esempio a una sola mai provata quando sono meno di
  una pagina.
- **Misure** (nessuna simulazione nel repository: §10.1 e `simulate.ts` non ci sono ancora). Un
  conto a parte, non nel repository: 40 persone sintetiche per riga, catalogo sintetico di 80
  ricette (7 categorie, una su dieci «da controllare»), storia a caso con la quota di mai provate
  della prima colonna; 30 pagine di Sorprendimi di fila, 30 giorni di home, 15 «Riempila» da 8 e
  da 12. «Pagine con la quota»: pagine con almeno `min(ceil(n/3), mai provate disponibili)` mai
  provate (in Sorprendimi le disponibili sono quelle fresche del giro). Prima → dopo:

  | Mai provate nel catalogo | Pagina | Pagine con la quota | Carte mai provate |
  | --- | --- | --- | --- |
  | 50% | Sorprendimi (3) | 90,0% → 100% | 49,9% → 50,8% |
  | 50% | Home (9) | 86,6% → 100% | 46,3% → 48,2% |
  | 50% | Ruota (8) | 81,8% → 100% | 47,1% → 50,0% |
  | 50% | Ruota (12) | 88,7% → 100% | 47,2% → 48,4% |
  | 20% | Sorprendimi (3) | 53,8% → 100% | 20,3% → 23,8% |
  | 20% | Home (9) | 18,8% → 100% | 17,5% → 34,1% |
  | 20% | Ruota (8) | 14,0% → 100% | 17,2% → 38,1% |
  | 20% | Ruota (12) | 13,5% → 100% | 17,5% → 33,7% |
  | 5% | Sorprendimi (3) | 35,6% → 100% | 5,2% → 8,3% |
  | 5% | Home (9) | 2,8% → 100% | 4,6% → 28,3% |
  | 5% | Ruota (8) | 3,0% → 100% | 5,3% → 31,9% |
  | 5% | Ruota (12) | 4,5% → 100% | 5,1% → 25,4% |

  In Sorprendimi le carte mai provate crescono poco: su un giro intero ogni ricetta esce una volta,
  con o senza quota, e la quota le anticipa soltanto (la crescita è l'inizio dei giri, che le 30
  pagine contano più della fine).
- **Test**: `recommend/untried.test.ts` (la quota in `drawOrder`, nei giri di Sorprendimi, nella
  coda; quattro proprietà su 2.000 casi a caso ciascuna: la quota tiene, nessun filtro rigido si
  rompe, nessuna ricetta «non rifarei» torna, la ricetta di oggi non cambia, una pagina che
  rispettava già la quota è identica, in Sorprendimi anche la pagina che chiude un giro, stesse
  pagine di home, ruota e Sorprendimi con le ricette in un altro ordine) e
  `apps/api/test/untried-quota.test.ts` (le tre route con un account che ha cucinato tutto tranne
  due ricette tre mesi fa, senza giudizio: senza `loadTried` falliscono). La copia di Sorprendimi
  in `apps/api/test/recommend-photo.test.ts` passa ora la quota come la route. In
  `wheel-fill.test.ts` la prova «favours what was liked» confronta ora due ricette già cucinate:
  con una sola idea da aggiungere la quota sceglieva sempre la preferita mai cucinata.
- **Fotografie** (`recommend/golden.test.ts`). Home e ruota: **nessuna riga cambia**, perché con
  la storia delle fotografie (circa due ricette su tre mai cucinate) ogni loro pagina aveva già
  abbastanza mai provate. Sorprendimi ora passa la quota come la route; cambiano solo righe
  «account»:
  - 10 ricette, `account #13` e `#14`: la pagina 13 (inizio di un giro nuovo) non aveva mai
    provate, `r010-3` lascia il posto a `r030-9`; la 14 cambia di conseguenza (la cronologia
    entra nel seme), con le stesse tre ricette in un altro ordine;
  - 36 ricette, `account #3`–`#14`: la pagina 3 (`r000-0 r010-3 r016-25`, tutte cucinate) diventa
    `r000-0 r010-3 r023-17`; dalla 4 in poi le pagine cambiano perché cambia la cronologia. Le
    pagine senza mai provate passano da 1 a 0 su 14, le carte mai provate da 28 a 30 su 42;
  - a pranzo, 36 ricette, giovedì e sabato, `account #3`–`#5`: la stessa pagina 3 di prima, poi
    la cronologia. Il giovedì `r016-25` diceva «Veloce per un pranzo in settimana», e
    `r023-17` dice «Tra i tuoi preferiti»;
  - 80 ricette: nessuna riga cambia.
  - **Nuove**: «the untried quota», 36 e 80 ricette, un account che ha cucinato tutto tranne una
    ricetta su sei (otto pagine di Sorprendimi, tre home, ruota da 8 e da 12), con il numero di
    mai provate in ogni riga. Senza la quota quelle righe avrebbero: home 0, 0, 0 mai provate con
    36 ricette (con la quota 2, 2, 2: tutte quelle disponibili) e 2, 0, 0 con 80 (con la quota 3,
    3, 3); ruota 0 e 0 con 36 (con la quota 1 e 1: l'altra è esclusa per le allergie; la home delle fotografie non filtra le
    allergie, come le altre righe della home), 1 e 2 con 80 (con
    la quota 3 e 4); Sorprendimi, nelle prime pagine del giro, 0 0 1 1 con 36 e 0 0 1 0 0 0 con 80
    (con la quota 1 1 e poi nessuna rimasta, e 1 in ognuna delle prime sei).

## Calendario, passo 1: il calendario personale (20/12/2026, issue #29)

Il passo 1 di [`algoritmi/calendario.md`](algoritmi/calendario.md) §14: tabelle `calendars` e
`meals` (migrazione `0018_calendar-personal`, solo aggiunte), contratti in
`packages/contracts/src/calendar.ts`, le rotte di A.3 che servono al personale e la pagina
`/calendario` («Boh, calendario» nella tendina Cucina, dal 23/12/2026 in Calendario). Il filtro d'accesso è ancora solo «il mio
calendario»: le case arrivano al passo 2. Gli scostamenti dal documento, ognuno **deciso su delega
della proprietaria, 20/12/2026, si può cambiare**; il documento è corretto nella stessa PR:

- **Il calendario nasce con un trigger.** Il documento diceva «lo crea il codice nella stessa
  transazione». Lo fanno due trigger del database, `principals_calendar` (un principal che è o diventa
  `account`) e `houses_calendar` (una casa nuova), con `INSERT … ON CONFLICT DO NOTHING`: girano nella
  stessa transazione della riga che li fa partire, quindi con lo stesso effetto, ma non si possono
  dimenticare in un punto del codice che crea account o case (accesso, fusione dell'ospite, test). La
  migrazione crea quelli che mancano con lo stesso `INSERT`, che si può ripetere senza effetti.
- **Le persone di default.** Nel personale il documento dice «le persone che usi di solito», cioè il
  contesto della ricerca, che sta nel browser: la pagina le manda sempre. Se una richiesta arriva senza
  (`servings: null`), il server usa la resa della ricetta quando è in persone, altrimenti 2, come la
  pagina ricetta. Nel calendario di casa `null` vorrà dire «segui la tavola» (passo 3).
- **«Segui la tavola» nel personale** risponde 422: nel personale non c'è una tavola da seguire.
- **Le posizioni restano compatte** (0, 1, 2) dopo uno spostamento, uno scambio, un'eliminazione e un
  ripristino. Rinumerare le altre voci del posto non cambia la loro `version`: chi le sta guardando non
  riceve un conflitto per una voce che non ha toccato.
- **`DELETE /meals/:id?expectedVersion=3`.** La versione va nella query, perché un `DELETE` con un
  corpo non lo passano tutti i proxy.
- **Il ripristino dopo 10 minuti risponde 410 `GONE`**, con «È passato troppo tempo». Un ripristino
  ripetuto della stessa voce risponde come il primo.
- **Copiare una voce la cui ricetta non c'è più** (eliminata o non più visibile) risponde 422: la copia
  è una voce nuova, e una voce nuova si fa solo con una ricetta che si vede.
- **Il titolo di una voce ricetta** segue l'ultima versione della ricetta finché la ricetta c'è; se
  sparisce resta il titolo salvato quando la voce è nata (una lettura non scrive), con «ricetta non più
  disponibile».
- **Il contratto `Meal` del passo 1** ha solo i campi che il passo 1 riempie (`recipe` con `slug` e
  `yieldInServings` per il link e le persone, `houseName` sempre `null`, `readOnly` sempre `false`). Gli
  altri campi dello schizzo di A.5 (tavola, avanzi, cucinato, liste, commenti) li aggiunge il passo che
  li riempie, così il contratto non promette campi sempre vuoti. `MealCreate` non ha ancora gli avanzi.
- **I posti facoltativi** (colazione, merenda, dolce) si vedono per settimana: quelli usati in quella
  settimana più quelli fissati nelle impostazioni (`pinnedSlots`, già nell'API; l'interruttore nella
  pagina arriva con le altre impostazioni). Sul telefono ogni giorno ha il suo «Altri posti»; su
  desktop c'è un «Altri posti: colazione, merenda» sotto la griglia, che aggiunge la riga per quella
  settimana.
- **La settimana vuota** mostra il disegno e «Nessun pasto in questa settimana» sopra la griglia, che
  resta per aggiungere; le due azioni di §13.6 («Riempi i giorni vuoti», «Fai la spesa») arrivano con
  i loro passi (5 e 6).
- **L'ordine nel posto** si cambia con «Prima» e «Dopo» nel pannello della voce, quando il posto ha più
  di una voce. **Trascinare** una voce su desktop (§13.3) non c'è ancora: «Sposta», «Prima» e «Dopo»
  fanno tutto quello che farebbe il trascinamento, anche da tastiera e lettore di schermo, e il
  trascinamento arriva in un passo successivo, senza cambiare l'API. (C'è dal 24/12/2026: «Calendario: trascinare i pasti».)
- **Mentre si carica un'altra settimana** resta quella di prima, attenuata e non cliccabile (`inert`),
  così la pagina non salta e non si aggiunge un pasto nella settimana sbagliata. Se la voce aperta
  esce dalla settimana (spostata in un'altra), il pannello si chiude, l'avviso va sulla pagina e il
  fuoco sul titolo della settimana.
- **Il pannello su desktop** è largo 400 px come dice §13.3 e la griglia si stringe: a 1440 px le
  colonne vanno sotto i 100 px e i titoli lunghi vanno a capo con la sillabazione italiana
  (`hyphens: auto`, la pagina è `lang="it"`).
- **Conservazione**: i pasti eliminati si cancellano davvero dopo 24 ore, quelli con una data di più
  di 13 mesi fa, con la pulizia quotidiana (`RETENTION.deletedMealsDays`, `RETENTION.mealsMonths`).
  L'esportazione dei dati (`GET /me/export`) ha il calendario. Un ospite non ha calendario (risponde
  403 `ACCOUNT_REQUIRED`); se un principal ne avesse uno nella fusione con un account, i suoi pasti
  passano nel calendario dell'account.

## Codice a barre, il lettore (20/12/2026, issue #42)

Il lettore nel browser e il campo a mano di [`algoritmi/codice-a-barre.md`](algoritmi/codice-a-barre.md)
(«Per chi scrive il codice» B), con CSP e Permissions-Policy: la parte del browser del passo 5
dell'ordine dei lavori (§H), fatta prima dei passi 2–4. Le scelte che il documento lasciava aperte,
tutte *decise su delega della proprietaria, 20/12/2026, si può cambiare*:

- **Il lettore prima della ricerca.** I passi 2–4 (schema, `POST /barcode-lookups`, Open Food
  Facts) non ci sono ancora, e Open Food Facts non è in [`sources.md`](sources.md): dal codice al
  prodotto (§3) e dal prodotto all'alimento (§4) restano a quei passi. Del passo 5 manca quindi il
  lotto con codice e allergeni.
- **Finché la ricerca non c'è, il codice si legge e basta.** «Aggiungi con il codice», in alto nel
  riquadro «Cosa hai in casa?», apre «Scansiona» e il campo a mano. Un codice accettato si mostra
  («Codice 9 520000 000011 letto»), con la frase che il prodotto dal codice non lo cerchiamo ancora,
  e il fuoco va alla ricerca dell'ingrediente, come per un codice che nessuno conosce (§5). Il codice
  non va al server e non si salva: la colonna `pantry_lots.gtin` arriva col passo 2. Un codice di
  libri, riviste o buoni (`not_food`) lo dice e non sposta il fuoco.
- **I messaggi del campo a mano**, prima di qualunque richiesta: «L'ultima cifra non torna:
  ricontrolla il numero.» (dal documento), «Un codice a barre ha 8, 12, 13 o 14 cifre: qui ce ne
  sono N.», «Scrivi solo le cifre, senza lettere né altri segni.», e a campo vuoto «Scrivi le cifre
  che stanno sotto le barre.». Il segnaposto non mostra un codice vero.
- **Quando c'è «Scansiona».** Serve l'API della fotocamera (pagina sicura) e un lettore possibile
  (`BarcodeDetector` nel browser o WebAssembly per la libreria). Prima di chiedere il permesso si
  guarda se il telefono o il computer ha una fotocamera (`enumerateDevices`, che dice i tipi di
  dispositivo senza permesso): se non ce n'è, solo il campo. Un permesso negato lascia il pulsante
  (si può riprovare dopo averlo riattivato) con il messaggio del §2.4; «nessuna fotocamera»
  (`NotFoundError`, `OverconstrainedError`) lo toglie. `SecurityError` vale come negato. Gli altri
  errori: «La fotocamera non si è accesa: forse la sta usando un'altra app.».
- **La finestra della fotocamera è un `<dialog>` modale del browser**: il fuoco resta dentro, Esc la
  chiude. La fotocamera si spegne alla lettura, con «Chiudi», con Esc, con «Scrivi il numero» (che
  porta al campo), allo smontaggio, e quando la pagina si nasconde: lì la finestra si chiude, e
  riaprirla è un tocco. Una fotocamera che si accende dopo la chiusura si spegne subito.
- **Due letture uguali di fila**: stesso numero e stesso formato. Un fotogramma senza niente di
  leggibile in mezzo non rompe la coppia; un codice diverso sì.
- **Torcia**: un pulsante «Torcia» solo se la traccia la dichiara (`getCapabilities().torch`).
- **La libreria si scarica insieme alla fotocamera**, come dice il §8, anche se poi il permesso
  viene negato: chi nega ha scaricato il lettore per niente (~419 kB compressi), ma chi accetta non
  aspetta. Si prepara una volta per pagina: un secondo «Scansiona» non la ricompila, e un download
  fallito si riprova al tocco dopo. Se il pezzo della finestra stessa non si scarica (senza rete),
  compare «Non riesco a caricare il lettore» e resta il campo, non la pagina d'errore.
- **Da guardare nelle prove sui telefoni veri (§G)**: se un browser rifiutasse l'avvio automatico
  del video, il lettore non riceverebbe fotogrammi e dopo 20 s comparirebbe solo il suggerimento.
  Nessun browser che vogliamo lo fa con un video muto e `playsinline`.
- **Codici nei test**: tutti generati con la cifra di controllo da un helper (prefisso 952, §G).
  Unica eccezione voluta: un `977…` (ISSN, riviste), costruito allo stesso modo, per provare che un
  codice `not_food` si riconosce; non è un prodotto alimentare.
- **Il mirino è fermo**: un riquadro chiaro su un velo scuro, senza linee che scorrono (regola 18 di
  `design.md`), quindi niente da togliere con `prefers-reduced-motion`.
- **I pezzi del lettore.** `detector.ts` e `camera.ts` sono piccoli e stanno con la pagina della
  dispensa, perché servono a decidere se mostrare «Scansiona»; la finestra (`ScannerDialog`), la
  libreria e il WebAssembly sono pezzi separati, scaricati solo premendo «Scansiona», e la libreria
  solo se il browser non ha un lettore suo.
- **Sicurezza del sito**: `script-src 'self' 'wasm-unsafe-eval'` e `Permissions-Policy:
  camera=(self)`, come il documento. Un test e2e legge il codice dalla fotocamera finta di Chromium
  con la libreria (Chromium senza testa su Linux non ha il lettore nativo, come l'iPhone): il
  `.wasm` arriva da `/assets` come `application/wasm`, nessuna richiesta esce dal sito e la CSP non
  blocca niente. Lo stesso test ha visto che il modulo «Aggiungi un ingrediente», già da prima, fa
  scattare la CSP con uno stile inline (`style-src 'self'`): non è del lettore. Era lo stile che
  react-aria aggiunge da solo per i suoi pulsanti: ora `index.html` ha già un elemento con quel
  nome, la regola sta in `base.css` e la CSP resta com'era.
  Su iPhone e iPad la CSP ne rifiuta ancora un altro, senza nome, che react-aria aggiunge mentre un
  menu o una finestra ferma lo scorrimento (`usePreventScroll`).
- **La compressione del `.wasm` in produzione** resta da verificare (§B): l'app non comprime, e se
  nginx su Drago Nero non comprime `application/wasm` la prima apertura scarica 959 kB invece di
  ~419 kB. È una modifica di Drago Nero, della proprietaria.

Il pacchetto del sito, misurato con `pnpm build` prima e dopo:

| Pezzo | Prima | Dopo |
| --- | --- | --- |
| Pacchetto principale (`index-*.js`) | 562,34 kB (178,54 kB gzip) | 562,40 kB (178,58 kB gzip) |
| Pagina della dispensa (`PantryDetailPage-*.js`) | 19,27 kB (6,17 kB gzip) | 28,99 kB (10,01 kB gzip), più 1,86 kB di CSS |
| La finestra (`ScannerDialog-*.js`) | | 3,97 kB (1,84 kB gzip) |
| La libreria (`ponyfill-*.js`) | | 50,33 kB (15,88 kB gzip) |
| Il WebAssembly (`zxing_reader-*.wasm`) | | 958,79 kB (418,90 kB gzip) |

Il pacchetto principale cresce di 60 byte: il nome del nuovo CSS della pagina della dispensa,
nell'elenco di quello che il router precarica con la pagina. Niente del lettore. Il «~120 kB
compressi» del §8 era la misura di M0: oggi sono 178,6 kB.

## Frigo, passo 2: «Aggiungi gli acquisti alla dispensa» (20/12/2026, issue #30 e #4)

Il secondo passo del §10 di `docs/algoritmi/frigo.md` (§4.1, A.6; `spesa.md` §5.5): dopo la spesa,
dalla lista, quello che hai comprato va in una dispensa con le quantità vere. La proprietaria ha
delegato le scelte aperte; ognuna è **decisa su delega della proprietaria, 20/12/2026, si può
cambiare**.

- **Un evento per pressione, non uno per riga.** `spesa.md` A.8 proponeva un acquisto per riga
  con `operationId` = lista + riga, attraverso `POST /pantries/:id/inventory-events`; `frigo.md`
  A.6 una rotta della lista con un evento solo. Teniamo la seconda: `POST
  /shopping-lists/:id/purchases` blocca la lista, salta le righe già entrate, scrive **un**
  evento `purchase` (`operationId` = `list:<lista>:<id del browser>`) e segna le righe nella
  stessa transazione. Due persone che premono insieme: la seconda trova le righe segnate e non
  aggiunge niente (risponde 200, «c'era già»). Lo stesso id con righe diverse è un conflitto
  (409), mai un secondo acquisto, anche verso un'altra dispensa: l'id è della lista.
- **Le righe ricordano di essere entrate**: `shopping_items.added_to_pantry_at`, l'evento e chi
  l'ha fatto (migrazione `0019_list-purchases`, solo colonne nuove e facoltative). Come una spunta,
  non cambiano la versione della riga né quella della lista: chi sta scrivendo il prezzo pagato
  sulla stessa riga non riceve un conflitto. In una lista di casa la riga dice «messa in dispensa
  da Giulia», con il nome usato in casa; in una lista personale solo «in dispensa». «Copia tra le
  mie» tiene il segno ma non l'evento né il nome. Se la dispensa viene eliminata, le righe restano
  «in dispensa»: la spesa è entrata, anche se quella dispensa non c'è più.
- **Una riga in dispensa conta come comprata nel ricalcolo**, spuntata o no: il ricalcolo non
  riscrive quello che è stato comprato e misura la crescita da lì, come per una spunta. Se servono
  più dosi, la riga diventa «da integrare» e torna disponibile per la dispensa, con la sola
  integrazione già proposta.
- **Cosa è già scelto.** Le righe spuntate degli ingredienti. Quelle non spuntate ci sono, sotto
  «Non spuntate», da scegliere a mano (capita di prendere una cosa e non spuntarla). Le righe a
  mano («tovaglioli») non ci sono: sono note, non alimenti (spec §15.1), e l'API le rifiuta (422).
  Una riga «già acquistato, non più necessario» è stata comprata: si può aggiungere.
- **Quanto, di default.** Le confezioni intere del prodotto che la lista ha scelto
  (`product.purchased`): servivano 300 g, entra il pacco da 500 g. Senza prodotto (lista senza
  negozio), quello che mancava. Senza nemmeno quello, il campo è vuoto. Si corregge tutto prima di
  confermare. **Un campo vuoto vuol dire «c'è, non so quanto»**: un lotto con quantità sconosciuta,
  mai zero (lo zero l'API lo rifiuta). Non aggiungiamo `shopping_items.purchased_quantity`
  (`spesa.md` A.11): la quantità vera si scrive in quel momento e resta nell'evento.
- **La confezione si ricorda nell'evento**: `packages` e `packageQuantity` dal prodotto della
  lista (`packages` solo se la quantità scritta è un numero intero di confezioni). La colonna
  `package_quantity` dei lotti arriva con «L'ho aperto» (passo 4), che la leggerà.
- **In quale dispensa.** Si sceglie nel riquadro, e di default è quella con cui la lista è stata
  calcolata. Valgono le stesse regole del calcolo (`condivisione.md` §7.4): una lista di casa solo
  nelle dispense di quella casa, una lista personale nelle proprie o in quelle delle proprie case.
  Un'altra dispensa risponde 404, come un id che non è tuo.
- **La scadenza è facoltativa e la scrivi tu** (di solito quella stampata). Le date proposte dal
  catalogo, il luogo (frigo, freezer, dispensa) e «Prima ne avevi?» per le cose da tenere sempre
  arrivano con i passi 3 e 4, che hanno i dati per farlo.
- **Come entra un acquisto** (A.2), anche da `POST /pantries/:id/inventory-events`, che ora
  accetta una quantità vuota, la confezione e la data: senza data si somma a un lotto noto senza
  data nella stessa dimensione; con una data è un lotto a sé; senza quantità basta un lotto «non so
  quanto» con quella data, e un secondo acquisto sconosciuto non ne crea un altro. Un lotto nuovo
  **riusa un lotto finito** dello stesso alimento invece di crearne uno, anche con una data (A.2
  diceva «crea sempre un lotto nuovo»): resta un lotto a sé, che non si somma a niente, e i finiti
  non si accumulano. I limiti di 300 lotti in uso e 2000 in tutto valgono ora anche per gli
  acquisti. I campi nuovi dell'evento sono assenti, non `null`, quando mancano: un acquisto
  mandato prima del passo 2 e ripetuto dopo ha la stessa impronta.
- **Le liste delle stanze no, per ora.** La spec (§10.5) vuole che la spesa di un gruppo entri
  nella dispensa dell'host solo dopo la sua conferma: è un flusso a sé, e la rotta non vede le
  liste delle stanze (404).
- **Un alimento privato di un altro membro** in una riga di una lista di casa non si vede, come
  altrove (`alimenti.md` §3.4): la richiesta che lo contiene risponde 422 con il nome della riga, e
  non aggiunge niente.
- **Se il deploy torna indietro** (`frigo.md` A.7): la release precedente non legge le colonne
  nuove, quindi non mostra «in dispensa» e il pulsante non c'è; le righe già entrate restano
  segnate nel database e ricompaiono quando torna questa release.

## Catalogo, passo 7: circa 400 alimenti (20/12/2026, issue #38)

Il passo 7 del §10 di `docs/algoritmi/alimenti.md`: il catalogo del seed passa da 146 a 461
alimenti, con famiglie, plurali, nomi regionali, abbreviazioni, varietà e 148 conversioni (erano
24), i sinonimi sbagliati del §4.3 corretti e il seed che cancella i propri sinonimi tolti dal
file. Nello stesso rilascio la migrazione `0020_catalog-400` toglie la chiave unica vecchia di
`unit_conversions` e aggiunge la colonna `varieties`. L'abbinatore non cambia (versione 1). Scelte
che il documento lasciava aperte, ognuna **decisa su delega della proprietaria, 20/12/2026, si può
cambiare**:

- **Quali alimenti.** Il §2 chiedeva la lista per frequenza dalle ricette salvate (numeri
  aggregati che lancia Bianca): non c'era, e la lista è scritta da noi, dalla cucina italiana di
  casa: i 38 alimenti che il corpus di sviluppo aspettava e non c'erano, poi verdure, frutta,
  carni, pesci, salumi, formaggi, legumi, farine, paste, risi, spezie, conserve e dolci comuni. Sono
  461 invece di 400 perché le famiglie portano figli che da soli non si sarebbero aggiunti
  (le farine, i risi, il latte). Quando la lista per frequenza ci sarà, si confronta e si aggiunge
  quello che manca; non si toglie niente (il seed non cancella alimenti).
- **Dati scritti da noi.** Nomi, sinonimi, reparti, stagioni, allergeni e conversioni sono
  conoscenza comune scritti a mano, senza copiare banche dati (`docs/sources.md`, «Alimenti e
  unità»). Gli allergeni seguono le 14 categorie del Reg. UE 1169/2011, allegato II; ogni alimento
  nuovo li ha rivisti, anche quando sono vuoti. L'unico senza revisione resta quello di prima
  (`zafferano-pistilli`): ignoto, non «nessuno».
- **Il formato del file.** Ogni alimento può avere `plural` (il plurale principale, va anche in
  `plural_name`), `plurals` (altri plurali), `regional`, `abbreviations`, `varieties`, `parent` e
  `accepted: false`. Il seed scrive ogni nome come sinonimo pubblico col suo tipo (§4.3):
  `sinonimo` il nome e `aliases`, `plurale`, `regionale`, `abbreviazione`; un nome in due elenchi
  prende il primo tipo, in quest'ordine. Le varietà vanno nella colonna nuova `varieties` e le
  legge l'abbinatore (§6.3), non sono sinonimi.
- **Famiglie e «accettato dal genitore»** (§3.2). Sei famiglie, un livello: latte (intero,
  parzialmente scremato, scremato, senza lattosio), farina (00, 0, manitoba accettate; integrale,
  farro, riso, ceci, cocco, mandorle, grano saraceno, castagne, mais, semola no), pasta (spaghetti,
  corta, lunga accettate; integrale, fresca all'uovo, pastina, lasagne no), riso (carnaroli,
  arborio, vialone nano, originario, parboiled accettati; basmati, integrale, venere no),
  cioccolato (fondente sì; al latte, bianco, gocce no), cipolla (rossa sì). Il seed calcola
  l'accettazione: un figlio è accettato solo se non aggiunge allergeni, cioè i suoi allergeni
  certi sono certi anche sul genitore e i suoi «può contenere» il genitore li ha, certi o no;
  entrambi rivisti, e il file non dice `accepted: false`. Così la farina di mandorle sta nella
  famiglia ma non copre una riga «farina», e il cioccolato al latte (latte certo) non copre
  «cioccolato» (latte solo «può contenere»), anche se nessuno lo scrive. Il seed confronta gli
  allergeni del file; un genitore unito a un altro alimento (passo 9) andrà letto dal database.
  `accepted: false` serve per i figli con gli stessi allergeni ma un altro uso (la farina di riso
  non fa un pan di Spagna). Il seed rifiuta un genitore che non è nel file e una famiglia
  circolare; toglie il genitore a chi non l'ha più nel file.
- **Le famiglie nei costi e nella dispensa.** Una riga sul genitore («200 ml di latte») porta al
  motore anche i figli accettati (`acceptedIngredientIds`, da `loadAcceptedChildren` in
  `apps/api/src/pricing/quote-service.ts`): un prodotto o un lotto di latte intero copre la riga.
  Solo un livello, solo figli che la persona può usare. Una riga su un figlio resta solo quel
  figlio: il latte scremato non accetta il latte intero.
- **Sinonimi corretti** (§4.3): «latte» e «latte fresco» vanno al genitore latte (non più al latte
  intero); «farina» al genitore farina (non più ambigua fra 0 e 00), «farina manitoba» al suo
  alimento; «riso» al genitore riso (non più ad arborio e carnaroli); «olio di arachidi» è un
  alimento suo con l'allergene arachidi, non più un sinonimo dell'olio di semi; «succo di limone»
  non è più il limone (il succo intero è la riga «succo di mezzo limone», col lettore del passo 6);
  «acqua frizzante» è un alimento suo. Restano ambigui, e chiedono: «panna» (fresca o da cucina),
  «fagioli», «borlotti», «cannellini» (secchi o cotti), «peperoncino» (fresco o secco), «brodo»,
  «olive».
- **Il seed cancella i suoi sinonimi tolti** (§3.5). A ogni giro il seed ricorda i sinonimi
  pubblici che ha scritto e cancella quelli con fonte `seed` che non ci sono più. Non tocca mai un
  sinonimo dell'operatrice (`operatore`) o privato (`utente`), né quelli rimasti su un alimento
  unito (servono alla revisione e a disfare l'unione, §3.6), e non cancella alimenti. Un
  sinonimo scritto da un rilascio vecchio senza fonte diventa `seed` e da lì segue il file. Il
  file passato al seed è sempre il catalogo intero: uno più piccolo cancellerebbe i sinonimi `seed`
  di tutti gli alimenti che non contiene.
- **La chiave vecchia delle conversioni** (§10, passo 1). La migrazione toglie
  `unit_conversions_uq` (senza taglia); resta `unit_conversions_size_uq`, con la taglia. Il
  ritorno indietro al passo 6 funziona: quel seed scrive già sulla chiave con la taglia. Il ritorno
  a una versione prima del passo 1 non c'è più, come previsto. Un rilascio del passo 6 che torna
  indietro legge però tutte le conversioni, anche quelle delle uova per taglia, in ordine non
  fisso: per un uovo potrebbe usare 43 o 58 g invece di 50. Lo si accetta: dura un rilascio e la
  conversione usata si vede nelle ipotesi del costo. Nello stesso ritorno il seed del passo 6
  riscrive i sinonimi che questo passo ha tolto: «latte», «farina», «riso», «olio di arachidi» e
  «farina manitoba» tornano a puntare a più alimenti e chiedono, e le righe salvate nel frattempo
  su un genitore (latte, farina, riso, pasta, cioccolato) restano senza prezzo, perché quel
  rilascio non porta al motore i figli accettati. Tornando avanti, il seed del passo 7 rimette
  tutto a posto.
- **Uova e taglie** (§5.2). Uovo: 50 g per qualunque taglia, e 43, 50, 58 g per piccolo, medio e
  grande (le classi S, M, L del Reg. CE 589/2008, al centro di ogni classe); tuorlo 19 g, albume
  32 g, uovo di quaglia 10 g. Il motore non sceglie ancora la taglia della riga («3 uova grandi» ha
  la taglia nella nota): l'API carica solo le conversioni senza taglia, e le altre aspettano il
  motore che le userà.
- **Le conversioni nuove**: pezzi in grammi (spicchio d'aglio 5 g, testa d'aglio 10 spicchi,
  cipolla, carota, patata, zucchina e simili, a peso medio), succo degli agrumi (limone 40 ml,
  arancia 80 ml, lime 25 ml), cucchiai, cucchiaini, pizzichi e noci per sale, zucchero, farina,
  burro e simili, la densità dell'olio d'oliva e di semi (0,92 g/ml), cucchiaio e bicchiere di
  latte, e le confezioni comuni (bustina di
  lievito per dolci 16 g, di lievito secco 7 g, cubetto di lievito fresco 25 g, vasetto di yogurt
  125 g). Tutte «stima editoriale» con il numero nella provenienza.
- **Il cucchiaio generale** (decisione 12): quando un alimento non ha la sua conversione, un
  cucchiaio vale 15 ml e un cucchiaino 5 ml, solo se da lì si arriva alla dimensione dell'alimento
  (un liquido, o un alimento con la densità). L'ipotesi lo dice («convertito con la stima
  generale»). Una conversione dell'alimento vince sempre; un cucchiaio di farina senza conversione
  resta non convertibile, e un «bicchiere» senza stima generale pure. Cambia il risultato per la
  stessa fotografia dei dati: `ENGINE_VERSION` passa da 1 a 2 (spec §12.11).
- **Carni e pesci nella mappa della dieta.** I campi vegetariano e vegano (§7.6) non ci sono
  ancora: le 63 carni, pesci e salumi nuovi entrano anche in `lists/departments.ts`, che
  serve solo alla dieta delle stanze. Brodo di carne, brodo di pollo, gelatina in fogli e
  tortellini (il ripieno classico è di carne) non sono carne per il reparto ma non sono
  vegetariani: un elenco a parte in `rooms/constraints.ts`.
- **Nomi che non sono lo stesso alimento** restano fuori dai sinonimi: l'acqua tonica non è acqua
  frizzante, la paprika forte non è affumicata, il pane di segale e ai cereali non è integrale, il
  camembert non è brie, il macinato di tacchino non è di pollo, i panini al latte non sono panini
  comuni (hanno il latte certo). «Pollo» da solo è intero o a pezzi: chiede, con i due candidati.
  «Dado di carne», «di manzo», «di pollo» non sono sinonimi del dado da brodo, che resta
  generico e vegetariano per le stanze: abbinati al dado, una stanza vegetariana li avrebbe
  lasciati passare. Restano da scegliere a mano, come prima di questo passo. Un alimento «dado
  di carne» a parte è stato provato e tolto: abbinava da solo una riga della parte tenuta da parte a un alimento
  diverso da quello atteso (lo dicono solo i totali; la riga non è stata guardata), e decidere se
  è l'etichetta della riga a essere vecchia spetta a chi può leggere quella parte.
- **«Pasta d'acciughe»** non è pasta: tolta dalle parole del glutine (§7.1).
- **Ancora da fare** (non in questo passo):
  - il catalogo si carica e si indicizza a ogni chiamata di `resolve.ts`: con 461 alimenti va
    ancora, conviene tenerlo in memoria prima del job del passo 8;
  - il motore non usa la taglia delle conversioni (le uova grandi pesano come le medie);
  - «si compra come uovo» per tuorlo e albume (§5.2) non c'è: tuorlo e albume sono alimenti senza
    prezzo proprio;
  - base, durata, vegetariano e vegano restano vuoti;
  - la lista per frequenza dalle ricette salvate, da confrontare con questa;
  - pasta fresca, gnocchi, tortellini e ravioli sono in «dispensa» ma spesso si vendono al banco
    frigo; la piadina tradizionale ha lo strutto ma resta vegetariana finché i campi del §7.6 non
    dicono altro;
  - «zucchero a velo q.b. per decorare» chiede ancora (lo scopo «per decorare» è debole di
    proposito, passo 6);
  - in questo file restano righe `|||||||` di fusioni vecchie, anche su `main`: da togliere a
    parte.

Il corpus (parte di sviluppo per tipo nel test; la parte tenuta da parte solo come totali, mai
guardata riga per riga e mai usata per scegliere). Prima: l'abbinatore del passo 6.

| Parte | Righe | Precisione (≥ 99%) | Senza chiedere (≥ 85%) | Domande (≤ 15%) | Domande mancate | Quantità giuste (≥ 97%) | Errori allergene (0) | Zeri (0) |
|---|---|---|---|---|---|---|---|---|
| Sviluppo, prima | 294 | 97,6% (203 su 208) | 78,7% | 6,5% | 0 | 99,7% | 0 | 0 |
| Sviluppo, dopo | 294 | 100% (248 su 248) | 96,1% | 5,8% | 0 | 100% | 0 | 0 |
| Tenute da parte, prima | 110 | 100% (73 su 73) | 74,5% | 6,4% | 0 | 99,1% | 1 | 0 |
| Tenute da parte, dopo | 110 | 100% (90 su 90) | 91,8% | 5,5% | 0 | 99,1% | 0 | 0 |

Gli obiettivi del §9.2 bloccano tutti da questo passo, anche precisione e righe senza chiedere, e
l'errore allergene blocca su entrambe le parti. Gli alimenti attesi che il catalogo non ha
scendono da 38 a 1.

## Didascalie TikTok: quelle che non leggevamo e quelle in altre lingue (20/12/2026)

Segnalazione della proprietaria, 20/12/2026: «anche se i video TikTok hanno una didascalia,
l'import non la trova e non la aggiunge; alcune ricette e video sono in inglese o in rumeno, non
per forza in italiano». Le cause, trovate con didascalie **sintetiche** (nessuna richiesta a
tiktok.com, come vuole `docs/sources.md#tiktok`):

1. **La didascalia nell'`html` dell'oEmbed.** Leggevamo solo `title`. L'esempio di risposta della
   documentazione di TikTok («Embed Videos», già citata nel registro) **non ha `title`**: la
   didascalia c'è solo dentro il blockquote di `html`. Senza `title` la bozza diceva «TikTok non ci
   ha dato la didascalia» anche quando il video ne aveva una. Non possiamo verificarlo su una
   risposta vera (l'agente non chiama tiktok.com): è la causa più probabile del «non la trova», e
   la prossima importazione della proprietaria lo conferma o lo smentisce.
2. **Didascalie su una riga.** Con gli a capo persi, o con un'emoji al posto dei due punti
   («Ingredienti 🛒 200 g pasta 🌿 50 g basilico…»), le intestazioni non venivano riconosciute e
   **tutta la didascalia diventava il titolo**, troncato a 120 caratteri, con zero ingredienti e
   zero passaggi. Lo stesso con i pallini («• 3 uova • 200 g farina»), che finivano nel titolo e
   nelle righe, e con un elenco senza separatori («200 g pasta 50 g basilico 30 g parmigiano»), che
   diventava un ingrediente solo.
3. **Inglese e rumeno.** «Ingredients», «Directions», «Method», «Ingrediente», «Mod de preparare»
   non erano intestazioni (una didascalia inglese su una riga finiva tutta nel titolo), «Full
   recipe in the video» diventava il titolo, e «2 tbsp olive oil» si leggeva come **2 pezzi** di
   «tbsp olive oil»: un numero giusto con un'unità inventata.
4. **«Non la aggiunge».** La didascalia stava in un riquadro chiuso in fondo alla scheda del video,
   e quando la lettura falliva il modulo restava vuoto: per portarla nella ricetta bisognava
   aprirla e ricopiarla a mano.
5. **La voce** girava con `-l it`: un video in inglese veniva trascritto come se fosse italiano.

Le scelte, ognuna **decisa su delega della proprietaria, 20/12/2026, si può cambiare**:

- **Si legge anche l'`html` dell'oEmbed**, solo come testo: della `<section>` del blockquote si
  tolgono il link all'autore (il primo, «@…»), quello al suono («♬ …»), script e markup; i link
  degli hashtag restano come «#tag». Fra `title` e questo testo vince quello con più lettere, a
  parità quello con più a capo. Il markup non si salva e non si mostra.
- **Le intestazioni si cercano ovunque nella riga**, in italiano, inglese e rumeno, quando sono
  seguite da due punti, trattino o un'emoji; un'emoji subito dopo un'intestazione vale come i due
  punti. I pallini fra gli elementi (• · ▪ ◦ ‣ ■ ► ➤ ○) diventano a capo; il trattino no, perché è
  anche un trattino. Le intestazioni rumene che sono anche parole italiane («ingrediente»,
  «preparare», «pași») valgono solo in una didascalia rumena; le parole comuni («metodo»,
  «passaggi», «steps», «method») a metà riga solo con la maiuscola, e davanti a un'emoji ogni
  intestazione vuole la maiuscola: «facile da preparare: …», «Tre passaggi – e la cena è pronta» e
  «my method 🔥» restano testo. In un elenco, una nuova riga comincia a un numero (non 0…, non dopo
  «da», «x», «tipo», «di», «con», «più», una confezione come «lattina» o «teglia»…) che segue una
  parola ed è seguito da un'unità o da una parola, non da «cm» o «gradi». Nei passaggi, un'emoji
  davanti a una maiuscola separa due passaggi. Il titolo si ferma a un'emoji davanti a una
  maiuscola solo se quello che segue è una frase a sé (con un numero, una punteggiatura o più di
  sei parole: «Torta 🍫 Cioccolato e pere» resta intero), oppure alla fine della prima frase.
- **La lingua** (`packages/domain/src/caption-language.ts`): parole frequenti nelle ricette di
  ciascuna lingua, più le lettere che ha solo il rumeno (ș ț ă â î). Le intestazioni
  («Ingredienti», «Ingredients», «Procedimento», «Method»…) contano tre volte: una frase inglese
  in una didascalia italiana non la fa diventare inglese. Hashtag e menzioni non contano
  («#food #fyp» sono in inglese anche sotto un video italiano). Servono almeno due indizi e un
  distacco chiaro dalla seconda lingua, altrimenti è **ignota** e non si dice niente. Le lingue
  riconosciute sono italiano, inglese e rumeno; le altre sono ignote.
- **Le unità inglesi e rumene** diventano quelle di `units.ts`, parola per parola: tbsp/tablespoon
  e lingură → cucchiaio, tsp/teaspoon e linguriță → cucchiaino, cup e cană → tazza, pinch, praf e
  vârf de cuțit → pizzico, clove e cățel → spicchio, slice e felie → fetta, handful e pumn →
  manciata, can e conservă → lattina, jar e borcan → barattolo; «buc.» (bucăți) si toglie e resta il
  numero; «to taste» e «după gust» → q.b. Un articolo («a pinch», «o lingură») vale 1 solo davanti
  a un'unità: «an onion» resta com'è. **Mai un volume in un peso**: una tazza resta una tazza.
- **Once e libbre** non sono in `units.ts`: diventano grammi con il fattore esatto (1 oz =
  28,349523125 g, 1 lb = 453,59237 g, 1 fl oz = 29,5735295625 ml), **arrotondati al grammo**, e la
  misura scritta resta tra parentesi, che il lettore tiene come nota della riga («227 g cream
  cheese (8 oz)»). L'arrotondamento sposta meno di mezzo grammo; sotto il mezzo grammo la riga
  resta com'è (mai «1 g» inventato). «1 lb 4 oz» è una dose sola (567 g).
- **Senza AI i nomi non si traducono**: la riga resta come l'ha scritta l'autore, con l'unità
  nostra, e la revisione lo dice con una nota: «La didascalia è in inglese: abbiamo letto quantità
  e unità di misura, ma i nomi degli ingredienti sono rimasti come li ha scritti l'autore.
  Traducili in italiano, così li riconosciamo nel catalogo e nei costi; anche titolo e passaggi
  sono da tradurre.» Un dizionario degli alimenti in inglese e rumeno sarebbe un pezzo del
  catalogo (`alimenti.md`), non di questo lavoro.
- **Con l'AI accesa** (oggi spenta su TikTok: `sendToAIAllowed` è `false`), una didascalia non
  italiana va al modello **anche se la lettura ha trovato l'elenco**, per averla in italiano. Il
  prompt di sistema dice sempre di scrivere in italiano, di tradurre titolo, nomi e passaggi con il
  nome comune italiano di ogni alimento, di tenere le quantità come sono scritte, di tradurre le
  unità di cucina parola per parola, di non passare mai da volume a peso e di lasciare once e
  libbre al codice, che le converte come sopra. La didascalia resta un dato non fidato: sta in un
  tag, il prompt dice che non è mai un'istruzione, i tag `<caption>` scritti nella didascalia si
  tolgono prima, e l'indicazione della lingua (nostra) sta fuori dal tag. Se il modello fallisce o
  dice che non è una ricetta, si torna alla lettura a regole con la nota sui nomi da tradurre. La
  didascalia originale resta nella scheda del video, accanto alla traduzione, e una nota chiede di
  confrontarle. Quando arriverà il controllo dei numeri del §5.3 di `import.md`, va fatto sulla
  risposta del modello **prima** della conversione delle once, che è nostra.
- **La didascalia è sempre aperta** nella revisione (dal 22/12/2026 sta nella riga della fonte, che si apre), intera, e sotto ha «Copia negli ingredienti»
  e «Copia nei passaggi». Copiano le righe della didascalia (divise come le divide il lettore,
  senza emoji, pallini, intestazioni e hashtag) **in fondo** al campo, senza sostituire niente: chi
  importa toglie quello che non serve. Se la didascalia ha almeno una delle sue intestazioni
  («Ingredienti», «Ingredients», «Procedimento», «Steps»…), ogni pulsante prende la parte che la
  lettura ha trovato per lui (i passaggi con le loro sezioni); senza intestazioni vanno tutte le
  righe. Le righe che il campo ha già si saltano: contano lettere, accenti e numeri, non maiuscole,
  spazi e punteggiatura, tranne quella tra due cifre («1,5 l» non è «15 l»), e nei passaggi non
  conta la numerazione. Le righe uguali dentro la didascalia (lo stesso zucchero in due sezioni) e
  le intestazioni di sezione entrano comunque. Il messaggio dice quante righe ha aggiunto o che non
  c'era niente da aggiungere: dopo una buona lettura
  copiare non raddoppia niente (trovato dalla verifica su Drago Bianco: prima i passaggi finivano
  anche negli ingredienti e 10 righe su 15 erano da togliere; deciso su delega della proprietaria,
  20/12/2026, si può cambiare). Negli ingredienti le unità inglesi e rumene diventano le
  nostre, come nella lettura («2 tbsp» non deve tornare a essere 2 pezzi). Ogni pulsante si usa
  una volta: un secondo tocco non aggiungerebbe niente di nuovo. Il testo copiato e salvato diventa parte della ricetta
  pubblica, come oggi gli ingredienti e i passaggi letti dalla didascalia
  (`publishInstructionsAllowed`, decisione della proprietaria del 18/12/2026); la didascalia
  intera resta, come prima, solo nella bozza e nella provenienza. La nota «la didascalia non
  contiene gli ingredienti» ora dice di provare con «Copia negli ingredienti» prima di pensare che
  la ricetta sia solo nel video.
- **La voce riconosce la lingua**: whisper.cpp gira con `-l auto` (la lingua si decide sui primi
  30 secondi d'audio, con un passaggio in più dell'encoder) e con `-oj -of`, che scrive il
  risultato in un JSON accanto all'audio: da lì si legge solo `result.language`, e il file si
  cancella subito, anche quando qualcosa va storto (contiene le parole). Nei log c'è il codice
  della lingua, mai il testo. La trascrizione tiene la lingua (`language`); quando la si conferma
  e non è italiano, la revisione dice «Il video è in inglese: le parole sentite sono rimaste in
  quella lingua…». Il lettore della trascrizione resta italiano: in un video inglese trova poco, e
  la nota lo spiega. L'AI sulle trascrizioni non c'è ancora (§7.3), quindi le parole sentite non
  si traducono da sole. Il tempo in più di `-l auto` **non è misurato**: va visto nella prova su
  Drago Nero che serve comunque prima di accendere la voce (decisione 9). Il rischio da guardare
  nella stessa prova: il riconoscimento della lingua sui primi 30 secondi può sbagliare su una
  sigla musicale, e allora un video italiano si trascrive in un'altra lingua (con `-l it` non
  succedeva). Se succede, la strada è tornare a `-l it` quando whisper è poco sicuro, leggendo la
  probabilità che scrive nel suo log.

## Calendario, passo 2: il calendario di casa (20/12/2026, issue #29)

Il passo 2 di [`algoritmi/calendario.md`](algoritmi/calendario.md) §14: il filtro d'accesso di
`condivisione.md` A.1 sui calendari (il proprio, o quello di una casa dove si è membri attivi; il
resto 404), il selettore «Mie · Casa …» in `/calendario` (e `/calendario?casa=<id>`), i pasti di casa
in sola lettura nella vista «Mie» con «Apri in Casa Milano», chi ha messo ogni pasto, il polling con
ETag (15 s il calendario di casa, 60 s il personale di chi è in una casa) e le ricette private
condivise con la casa: tabella `house_recipe_shares` (migrazione `0021_calendar-house`, solo
aggiunte), `GET`/`PUT`/`DELETE /houses/:id/recipe-shares[/:recipeId]`, l'interruttore «Condividi con
Casa Milano» nella pagina della ricetta e «Condividi con Casa Milano e metti in calendario» quando si
aggiunge. Gli scostamenti dal documento, ognuno **deciso su delega della proprietaria, 20/12/2026, si
può cambiare**; i documenti sono corretti nella stessa PR:

- **Chi legge una ricetta condivisa.** Una regola nuova, «leggibile» (`recipeReadableBy`): pubblica e
  pronta, propria, oppure pronta e condivisa con una casa dove si è membri attivi. Vale per la pagina
  della ricetta, il preventivo, la modalità cucina e le ricette di una lista (così una lista di casa
  con una ricetta condivisa si ricalcola anche da chi non l'ha scritta, come dice `condivisione.md`
  §4). **Non** vale per catalogo, ricerca, consigli, stanze, preferiti e calendario personale: lì resta
  «pubblica o propria». Una ricetta condivisa con la casa non diventa una ricetta di tutti i giorni di
  chi è in casa, e non entra nelle stanze, dove la vedrebbe chi non è in casa (calendario §4.2). Per
  questo non si mette tra i preferiti (404, e nella pagina il cuore non c'è) e non va nel
  calendario personale (404).
- **Il ricalcolo di una lista con una ricetta non più leggibile** (condivisione tolta, chi l'ha
  condivisa è uscito) risponde ancora 404, come già prima per una ricetta pubblica tornata privata.
  Tenere quelle righe com'erano (`condivisione.md` §6.2, calendario §8.3) cambia il ricalcolo della
  spesa: arriva con il passo 6, la spesa della settimana, che parte proprio da lì.
- **Una ricetta condivisa che diventa pubblica** tiene le sue condivisioni, senza interruttore (una
  pubblica la leggono tutti); se torna privata, la casa continua a leggerla e l'interruttore torna
  acceso. Togliere le condivisioni a ogni cambio di visibilità sorprenderebbe di più.
- **Nel calendario di casa** una voce nuova, «Cambia ricetta» e la copia accettano le ricette pubbliche
  e quelle pronte condivise con quella casa (`recipeVisibleInHouse`); una propria privata non
  condivisa risponde 404 anche a chi l'ha scritta. È la regola di `condivisione.md` §8.6 detta per
  intero: il calendario di casa prende solo quello che tutti in casa possono aprire.
- **Ospiti e visitatori** che aprono una ricetta privata condivisa ricevono 404, non 403 e 401 come
  diceva la matrice di `condivisione.md` §12. La ricetta si legge da `GET /recipes/:id`, aperta a tutti
  per le pubbliche: per chi non è in casa una ricetta privata non esiste, e un 403 direbbe che l'id è
  giusto. La matrice è corretta.
- **Si condivide ogni propria ricetta**, anche una bozza o una pubblica: condividere non cambia chi la
  può modificare. Gli altri in casa vedono nell'elenco delle condivise solo quelle pronte; chi l'ha
  condivisa le vede tutte. L'interruttore nella pagina della ricetta compare solo per le proprie
  private: una pubblica la leggono già tutti.
- **Le persone di una voce nuova in casa** sono chi è in casa quel giorno (entrato entro quella data,
  non ancora uscito, giorno di Roma); se non c'era nessuno, la resa della ricetta come nel personale.
  La settimana porta questo numero per ogni giorno (`tableSize`, `null` nel personale), e la
  pagina parte da lì quando si aggiunge. «Seguono chi è a tavola» (§3.3) arriva con il
  passo 3: fino ad allora `followTable: true` risponde 422 anche in casa, con «Le persone che seguono
  chi è a tavola arrivano con «A tavola»: per ora si scelgono a mano.»
- **In «Mie» ci sono i pasti di casa dal giorno in cui sei entrata** (giorno di Roma), in sola lettura,
  dopo i tuoi nello stesso posto. Non contano per le tre voci del posto: le tre sono per calendario.
  «Non ci sono» e l'avviso «Hai anche una cena tua giovedì» arrivano con il passo 3, quando ci sono le
  assenze da cui dipendono.
- **Chi ha messo un pasto** (`createdBy`): il nome scelto per la casa, con «non è più in casa» se è
  uscito; senza nome se ha cancellato l'account (decisione 8 di `condivisione.md`). Nel pannello del
  pasto: «Messo da Anna».
- **Il selettore** ricorda la scelta di Dispensa e Liste (`condivisione.md` §3.3), ma un link con
  `?casa=<id>` (quello di «Apri in Casa Milano») vince e diventa la scelta. Un link a una casa dove non
  si è, o una casa che risponde 404 mentre la pagina è aperta, riportano a «Mie» con «Non sei più in
  Casa Milano: ecco il tuo calendario.» (§13.6).
- **Uscire da una casa** toglie le proprie condivisioni con quella casa, come dice `condivisione.md`
  §6.2: nel calendario i pasti restano, con il titolo e «ricetta non più condivisa». I testi della
  pagina Casa, dell'invito, della privacy e del pannello d'accesso ora nominano anche il calendario.
- **L'esportazione** (`GET /me/export`) ha, per ogni casa, i pasti messi (`mealsPut`, con la stessa
  regola delle righe: se il pasto è cambiato dopo resta solo il fatto, `changedLater: true`) e le
  ricette condivise (`recipesShared`).
- **Il polling** usa `pollDelay` delle stanze (più lento dopo gli errori, mai a scheda nascosta) e si
  ferma a un 404, 401 o 403. Il personale chiede ogni 60 secondi solo se si è in almeno una casa.

## Frigo, passo 3: «Da tenere sempre» e «Da ricomprare» (20/12/2026, issue #30 e #41)

Il terzo passo del §10 di `docs/algoritmi/frigo.md` (§5.5, §8.2, §8.3, A.1, A.6): segni le cose
che non devono mancare, la dispensa dice quali ricomprare **solo dai fatti** (finito, buttato,
sotto soglia) e la lista nuova le propone. Niente ritmo, simulazione o «sta finendo» per stima
(passo 5), niente notifiche (spec §3.2). La proprietaria ha delegato le scelte aperte; ognuna è
**decisa su delega della proprietaria, 20/12/2026, si può cambiare**.

- **I motivi sono quattro.** «Finito» e «Buttato» quando tutti i lotti dell'alimento sono finiti
  (vale l'ultimo evento tra i lotti; finito anche quando l'ha esaurito una ricetta o una
  correzione); **«Non è in dispensa»** quando non ce n'è nessun lotto, nemmeno finito: è nuovo
  rispetto al §5.5, ma chi segna «olio» in una dispensa vuota se lo aspetta in lista; «sotto
  soglia» quando quello che la dispensa registra è sotto la soglia.
- **Lo sconosciuto non è un motivo.** Un lotto «c'è, non so quanto» o «da controllare» tiene
  l'alimento fuori, anche con una soglia: niente diventa zero (§3, decisione 5). Con unità che non
  si confrontano (un lotto in pezzi e uno in grammi) è lo stesso.
- **Un lotto scaduto conta finché non è «Buttato»** (§6.3): la data stampata non dice che è finito.
- **La soglia si scrive nella dimensione dell'alimento** (`baseDimension`: grammi o chili per la
  farina, millilitri o litri per il latte, pezzi per le uova); un'altra risponde 422 con la frase
  giusta. Si confronta solo nella stessa dimensione, senza le conversioni del catalogo. È
  facoltativa: senza soglia l'alimento torna solo quando è finito, buttato o assente. La stessa
  soglia scritta in un'altra unità (1 l e 1000 ml) non è un cambiamento.
- **Quanto proporre.** Una confezione dell'ultimo acquisto in questa dispensa (la confezione
  dell'evento, se no la quantità), o quello che manca alla soglia se è di più: per una cosa finita
  manca tutta la soglia, così una bottiglia da 1 l sotto «avvisami sotto 2 l» non torna subito da
  ricomprare. Senza acquisti, la soglia; senza nemmeno quella, «non so quanto» (`null`, mai zero).
  Si leggono gli ultimi 300 acquisti della dispensa.
- **Le righe della lista hanno un'origine nuova, `restock`**, con lo stesso contenuto di una riga
  di ricetta (nome, reparto, quanto) ma senza ricette e **senza prodotto né prezzo**: il totale le
  conta tra le righe senza prezzo, come una riga di cui non conosciamo il prezzo. Il prezzo dal
  negozio scelto arriva quando il motore dei costi le saprà prezzare; fino ad allora è scritto, non
  inventato. Il motivo resta nella riga (`shopping_items.restock`): «da ricomprare · è finito»,
  «· ne risultavano 200 g, soglia 500 g».
- **Le aggiunge la lista nuova, una volta.** Alla creazione, di default sì: la casella «Aggiungi
  anche da ricomprare: …» sotto «Crea la lista» le nomina e si può togliere (`restock: false`); dal 22/12/2026 sta nel riquadro «In lista»;
  finché non le ha nominate (la dispensa non ha ancora risposto) non ne aggiunge. Il ricalcolo
  (dosi, negozio, dispensa) non le aggiunge e non le toglie; si tolgono con «Togli dalla lista».
  Non si rinominano (422): sono quell'alimento, e «Aggiungi gli acquisti» lo metterebbe in
  dispensa con un altro nome; per un'altra cosa c'è la riga a mano. Le liste delle stanze non ne hanno (§10.5 della spec: la spesa del gruppo è un'altra
  cosa), e una lista senza dispensa nemmeno.
- **Una cosa già in lista non si ripropone.** Se una lista attiva che vedi, con la stessa
  dispensa, ha già la riga da ricomprare ancora da comprare (non spuntata e non ancora in
  dispensa: spuntata vuol dire comprata), la dispensa dice «già nella lista
  «Spesa di sabato»» con il link, e la lista nuova non la ripete. Una riga da ricomprare e una di
  ricetta per lo stesso alimento restano tutte e due: dicono cose diverse, e unirle cambierebbe la
  riga di ricetta, che il ricalcolo riscrive.
- **L'acquisto dice da dove viene.** «Aggiungi gli acquisti alla dispensa» accetta le righe da
  ricomprare come quelle di ricetta e scrive `fromRestock: "fact"` nell'evento (A.2, A.4).
  **«Prima ne avevi?»** (A.4) aspetta il passo 5: il ritmo è l'unico a leggerlo, e il «tutto
  finito» di oggi c'è già (A.2). **«Ce l'ho ancora»** aspetta il passo 6, con le domande: intanto
  si corregge il lotto o si toglie il segno.
- **Le cose da tenere sempre sono un'impostazione, non un evento**, e sono della dispensa: in una
  dispensa di casa le vede e le cambia ogni membro (§8.3, `condivisione.md`). Chi esce dalla casa
  riceve 404. Un alimento privato di un altro membro non si vede, come altrove. Dopo una fusione
  di alimenti (`alimenti.md`) le righe si leggono come l'alimento che resta, una volta sola; un
  segno nuovo sposta la riga vecchia sull'alimento giusto, e «Togli» toglie anche le righe fuse.
  Il cambio di soglia usa la versione: due persone che la cambiano insieme, la seconda riceve 409
  e la pagina ricarica; anche salvare una soglia di una cosa che un altro ha appena tolto è un 409,
  non la rimette. «Tieni sempre» senza soglia su una cosa già segnata non tocca la soglia che c'è.
  La pagina ricarica «Da ricomprare» ogni volta che ricarica la dispensa (in casa, a intervalli),
  perché le cose da tenere sempre e le liste cambiano senza cambiare la versione della dispensa.
- **Dove si vede.** In Dispensa, «Da ricomprare» in cima (solo se c'è qualcosa), con il motivo,
  quanto comprare e la lista in cui è già; «Da tenere sempre» in fondo, sopra le impostazioni, con
  la ricerca degli alimenti e le basi in un tocco; sul lotto, «da tenere sempre». Niente lista
  «solo da ricomprare» dalla dispensa per ora: una lista nasce dalle ricette.
- **Se il deploy torna indietro** (A.7): la migrazione `0022_rebuy` aggiunge solo una tabella, una
  colonna facoltativa e un valore dell'enum `item_origin`, usato solo da righe nuove. La release
  precedente non legge la tabella né la colonna. Mentre gira, però, il suo ricalcolo tratta le
  righe da ricomprare come righe di ricetta che le ricette non chiedono più, e le toglie (o le
  mette da parte, se spuntate); «Aggiungi gli acquisti alla dispensa» le rifiuta (422, come le
  righe a mano), e si aggiungono a mano. Le cose da tenere sempre restano e ricompaiono con questa
  release.

## Frigo, passo 4: luogo, «aperto il» e date proposte (21/12/2026, issue #41 e #33)

Il quarto passo del §10 di `docs/algoritmi/frigo.md` (§6, A.1, A.3, A.6, A.7): luogo di
conservazione (`Frigo`, `Freezer`, `Dispensa`), data di apertura («L'ho aperto»), proposte di
scadenza dal catalogo da confermare con «Va bene», «Ancora buono» sui lotti scaduti e «In scadenza»
nell'outlook della dispensa. Le scelte aperte sono **decise su delega della proprietaria,
21/12/2026, si possono cambiare**:

- **Migrazione `0027_pantry-storage-expiry` di sole aggiunte.** Aggiunge gli enum `lot_storage`
  (`fridge`, `freezer`, `pantry`) e `lot_expiry_source` (`user`, `suggested`) e le quattro colonne
  facoltative su `pantry_lots`: `storage`, `opened_on`, `expiry_source`, `package_quantity` (con
  solo il check `package_quantity > 0`). **Nessun vincolo** lega `expires_on` ed `expiry_source`
  (A.1, A.7): se il deploy torna alla release precedente, quella continua a scrivere `expires_on`
  senza `expiry_source`, e una data con `expiry_source` vuoto si legge come `user`.
- **Struttura JSONB di `ingredients.shelf_life`.** La colonna `shelf_life` (`0015_catalog-columns`)
  usa lo schema Zod condiviso `ShelfLife`: `{ defaultStorage?, fridge?, freezer?, pantry? }`, dove
  ogni luogo ha `{ closed?: { min, max? }, open?: { min, max? } }` in giorni interi positivi. Il
  seed (`packages/db/seed-data/ingredients.json`, `packages/db/src/seed/catalog.ts`) popola durate
  prudenti per 31 alimenti comuni (latte, panna da cucina e fresca, burro, uova, formaggi, carni,
  ortaggi, passata, pasta, riso, farina, olio, pane, piselli). Per gli altri alimenti senza durata
  in catalogo la proposta di scadenza resta `null` (il luogo di default si ricava dal reparto, o
  `null` per «altro»).
- **Regole di `suggestExpiry` (A.3).** Usa sempre il minimo (`min`) per luogo e stato; `add` non
  sovrascrive mai una data scritta dall'utente (`user` o `null`); `open` propone la più vicina tra
  la data attuale e `oggi + open.min` nel luogo scelto; `to_freezer` sostituisce con `oggi +
  freezer.closed.min`; `from_freezer` sostituisce con `oggi + fridge.open.min`; senza durata per
  quel luogo e stato risponde `null`. Una data proposta e mai confermata non si salva mai.
- **Rotte esplicite per «L'ho aperto» e «Ancora buono».** `POST /pantries/:id/lots/:lotId/open`
  imposta `opened_on = oggi` (Europe/Rome) e accetta `storage` ed eventuale `expiresOn` confermata;
  su un lotto chiuso con più confezioni (`quantity > package_quantity` nella stessa unità), scala
  una confezione dal lotto chiuso e crea nella stessa transazione un nuovo lotto aperto da una
  confezione, senza scrivere eventi di quantità (il totale dell'alimento non cambia, A.2).
  `POST /pantries/:id/lots/:lotId/still-good` aggiorna un lotto scaduto con una nuova data scritta
  dall'utente (`expirySource: "user"`, da oggi in poi) e registra un evento `correction` in
  `inventory_events` con `beforeExpiresOn` e `afterExpiresOn`, così la data vecchia resta nella
  storia (§6.3). Anche un `PATCH` che estende la data di un lotto già scaduto registra lo stesso
  evento.
- **«In scadenza» nell'outlook (`GET /pantries/:id/outlook`).** Aggiunge `expiring` (lotti non
  assenti con data confermata scaduta `< 0` giorni o in scadenza `0–3` giorni in `Europe/Rome`,
  ordinati per scadenza crescente), popolato anche quando la dispensa non ha cose «da tenere
  sempre». `useSoonSignal(lots, today)` in `packages/domain/src/pantry/expiry.ts` è pronta per il
  collegamento con i consigli (passo 7).
- **Se il deploy torna indietro** (A.7): la release precedente ignora le quattro colonne nuove di
  `pantry_lots` e continua a leggere/scrivere `expires_on` senza `expiry_source`; al ritorno di
  questa release ogni data scritta senza origine si legge come `user`.

## Review frigo, passo 4 (21/12/2026)

- Decisione su delega della proprietaria: ogni data persistita è confermata, anche con
  `expirySource: suggested`; la proposta non confermata non entra nel database. Anteprima e
  consumo saltano tutte le date passate con `isLotExpired`, usando il giorno in Europe/Rome
  dall'orologio iniettato. Oggi resta utilizzabile; ciò che manca torna in `notSubtracted`.
  «Ancora buono» riabilita il lotto, «Buttato» continua ad agire anche sugli scaduti.
- Dopo consumo o scarto la confezione conserva la sua dimensione fisica quando il lotto cambia
  unità (1 l diventa 1000 ml). Una quantità senza unità resta sconosciuta.
- L'aggiunta manuale aggiorna anche «In scadenza»; cambiare luogo dopo aver accettato una
  proposta durante l'apertura la cancella e chiede una nuova conferma. In «Correggi» torna invece
  la data che il lotto aveva.
- Un acquisto non si somma mai a un lotto già aperto: diventa un lotto chiuso a sé, altrimenti la
  confezione nuova risulterebbe aperta.
- Se una correzione passa a un'unità non confrontabile (da grammi a pezzi), la confezione ereditata
  diventa sconosciuta invece di far fallire il salvataggio.

## Le stanze passano dal motore (20/12/2026, issue #39)

Quinto e ultimo cambio di comportamento del passo 4 di [algoritmi/consigli.md](algoritmi/consigli.md)
§11: **i suggerimenti che l'host riceve in una stanza** (`POST /rooms/:id/suggestions`, «Cosa
mettiamo ai voti?») **passano dal motore dei consigli**, con i gusti del gruppo (§6), e **senza il
limite di 200 ricette**. Il voto non cambia: il motore propone, l'host sceglie da 3 a 12 ricette,
decidono i voti con le regole della spec §14.5.

- **Dove**: `packages/domain/src/recommend/group.ts` (`combinePersonal`, `groupWeight`, il veto, la
  coda e «mai provata» di un gruppo), `room.ts` (`planRoomSuggestions`), `factors.ts`
  (`tableFactor`: festa, stagione, pasto); `apps/api/src/routes/rooms.ts` (la route e `tableOf`),
  `apps/api/src/recommend/load.ts` (`loadTable`: cotture, «mai cucinate» e preferiti di più
  persone in tre query `ownerPrincipalId IN (…)`, appendice A.5).
- **Il percorso**, come nel §3:
  1. **filtri rigidi** (§4): solo ricette pronte; tempo e ricerca dell'host, come prima; allergie,
     cibi evitati e dieta dell'unione della stanza (membri e commensali rappresentati), come prima;
     **il veto**: un «non rifarei» (l'ultimo giudizio) di chi ha acceso «Usa i miei gusti» toglie
     la ricetta; con il budget «Rigido» (filtro 6), una ricetta che costa di sicuro di più (un
     prezzo sconosciuto non è «oltre»). Le incompatibili si contano ancora in «N ricette nascoste
     perché qualcuno a tavola non può mangiarla», tutte, anche quelle che qualcuno ha bocciato:
     **il numero non cambia mai per un veto**, così non dice che qualcuno ha bocciato qualcosa;
  2. **i gruppi** dell'appendice A.3: le sicure, poi le sicure appena cucinate (oggi, ieri o l'altro
     ieri) da qualcuno a tavola, poi le «da controllare», con le appena cucinate in fondo. Prima
     le «da controllare» venivano già dopo le compatibili;
  3. **il peso**: «non dispiace a nessuno» (§6, decisione 1) sui pesi dei gusti di Sorprendimi di
     ognuno (rifarei ×2,5, preferita ×1,8, così così ×0,6, stessa categoria di una cottura recente
     ×0,5), tra chi ha almeno un giudizio o un preferito (decisione 14), per i fattori della tavola:
     feste, stagione e pasto principale;
  4. **l'estrazione**: pesata, con il seme `room:<stanza>:<hash delle impostazioni>` (appendice
     A.4), varietà per categoria e la quota di mai provate (§7): 8 delle 24 proposte sono ricette
     che **nessuno a tavola** (chi ha acceso «Usa i miei gusti») ha mai cucinato, finché ce ne sono.
- **«Usa i miei gusti per i suggerimenti»** (§6, decisione 6) è nuovo: un interruttore nella
  pagina d'ingresso della stanza e nel pannello «Per te» → «I tuoi gusti», **spento di default**.
  Acceso, i giudizi, i preferiti e le cotture di quella persona entrano nei suggerimenti
  dell'host. Serve un account: un ospite non ha gusti salvati, nella pagina vede l'invito ad
  accedere, e l'API tiene spento l'interruttore di un ospite che entra (`403 ACCOUNT_REQUIRED` se
  prova ad accenderlo dopo; spegnerlo si può sempre). Resta privato: `RoomView.me.useTaste` lo
  vede solo chi l'ha scelto, nessuno vede quello degli altri. Cambiarlo non tocca il round in
  corso (le candidate le ha già scelte l'host) e **non fa avanzare la versione della stanza**:
  altrimenti la pagina dell'host si rimescolerebbe nel momento esatto in cui qualcuno lo accende,
  e in una stanza piccola direbbe chi. I suggerimenti lo leggono alla richiesta dopo.
- **Quello che l'host può dedurre** (§6): non solo in due. L'host può cercare una ricetta per nome:
  se è pronta, entra nei tempi, non è tra le nascoste e non esce, qualcuno con l'interruttore
  acceso l'ha bocciata, in una stanza di qualsiasi grandezza (chi, no). Non si può evitare senza
  rendere il veto inaffidabile; per questo l'interruttore è spento di default e il testo sotto
  lo dice: «chi propone le ricette potrebbe intuire quelle che hai bocciato».
- **Senza il limite di 200**: la query non ha più `.limit(200)`, il motore guarda tutte le ricette
  che l'host può aprire. Il costo (gli extra rispetto a quello che i membri hanno messo a
  disposizione e la spesa al negozio della stanza) si calcola su tutte prima del sorteggio, come
  in Sorprendimi (spec §13.6, appendice A.5): serve al budget «Rigido».
- **Il budget «Rigido»** («non proporre niente che lo superi») prima era solo un ordine: le più
  economiche prima, le altre dopo, mostrate. Ora che l'ordine è del motore, una ricetta che lo
  supera di sicuro non esce più: è il filtro 6 del §4, e mantiene quello che l'impostazione
  promette. Con il budget non rigido le ricette restano tutte, con il loro prezzo.
- **Cosa resta uguale**: il contratto dei suggerimenti (`SuggestionsResponse`, `Suggestion`), le
  carte (prezzo, «Da verificare», tempo), le 24 proposte, la ricerca dell'host, la scelta a mano
  delle ricette condivise nella stanza, i round, i voti, la ruota.
- **Cambi all'API**, tutti in aggiunta: `RoomJoin.useTaste` (facoltativo, `false`),
  `RoomView.me.useTaste`, `PUT /rooms/:id/me/taste` (`TastePut`); la colonna
  `room_members.use_taste` (migrazione `0023_room-member-taste`, `false` per chi c'era già).
- *Deciso su delega della proprietaria, 20/12/2026, si può cambiare* (il documento non lo dice):
  - **l'ordine della pagina è quello del motore**, non più «meno extra, meno spesa, meno tempo,
    titolo». Extra e costo smettono di ordinare finché non entrano nel motore per tutte le pagine
    (dispensa §5.5 e costo §5.6, passo 5 del §11): spostarli prima solo per le stanze darebbe alla
    stanza una formula diversa dalle altre pagine (§3, «mai la formula»). Ogni carta mostra ancora
    prezzo ed extra;
  - **il pasto delle stanze è quello principale, tutto il giorno, senza l'ora**, come la home: una
    stanza si apre spesso in anticipo per una cena, e così riaprendo i suggerimenti l'host trova
    gli stessi (§9) finché non cambiano impostazioni, giorno o dati della tavola;
  - **chi è a tavola** sono i membri attivi con «Usa i miei gusti» acceso e un account. Gli altri
    membri e i commensali rappresentati contano solo nei filtri rigidi, con i loro vincoli, come
    prima;
  - **veto, coda e «mai provata» valgono per tutti quelli a tavola**, anche senza giudizi né
    preferiti; solo il peso dei gusti è fatto tra chi ha dati (decisione 14). L'appendice A.3 dice
    «con dati» anche per la coda e la quota: qui vale la lettura della «Quota di mai provate»
    («con dati» parla dei gusti, «cucinata» parla delle cotture), così chi ha cucinato ieri senza
    dare un giudizio non si vede riproporre il piatto;
  - **la quota nei gruppi** si accende con almeno una persona a tavola: una ricetta è «mai
    provata» se nessuno di loro l'ha mai cucinata, in tutto lo storico (anche chi non ha giudizi
    né preferiti: il §7 dice «di cui sappiamo qualcosa», e di chi ha acceso l'interruttore
    sappiamo almeno cosa ha cucinato);
  - **l'host** accende il suo interruttore dal pannello «Per te», non nel modulo che crea la
    stanza: il modulo resta com'era, e la scelta è comunque solo sua;
  - **la ruota della stanza** non ha proposte: ognuno mette il suo piatto, cercandolo nel
    catalogo. I suggerimenti passano dal motore in tutte e due le modalità (l'API non guarda la
    modalità), ma oggi la pagina li mostra solo nel voto.
- **La frase** (§8) nelle stanze non c'è ancora: il contratto dei suggerimenti non ha un «perché»
  e la pagina non lo mostra. Arriverà con le frasi di gruppo («Va bene a tutti», «Per Natale»),
  in una PR sua.
- **Fotografie** (`recommend/golden.test.ts`). Il primo commit di questa PR sposta l'ordine di
  prima nel dominio (`rankRoomSuggestions`, senza cambiare niente) e lo fotografa sui cataloghi
  sintetici; il secondo lo toglie e lo sostituisce con `planRoomSuggestions`, fotografato senza gusti, con
  una persona e con due, il 18/12/2026 e il 15/07/2026. Senza gusti, rispetto a prima: con 10
  ricette le stesse 8 in un altro ordine (l'ordine del sorteggio pesato, non più extra e spesa);
  con 36, 22 delle 24 di prima (prima le 24 con meno extra, ora quelle estratte tra le 26
  ammesse); con 80, 5 delle 24 di prima a dicembre e 7 a luglio: prima contavano solo extra e
  spesa, ora feste, stagione e pasto. Con una e due persone a tavola escono anche i veti (una
  ricetta in meno con 10 ricette e una persona, due con due persone) e le appena cucinate vanno
  in fondo. Le altre fotografie non cambiano.
- **Test**: `recommend/room.test.ts` (la regola del gruppo con l'esempio del §6, il veto e la coda
  di chiunque a tavola, la quota del gruppo, nessun taglio a 200; poi le proprietà del §10.2 per i
  gruppi su 2.000 stanze a caso ciascuna: mai un allergene di qualcuno a tavola né una «da
  controllare» prima di una sicura, mai una ricetta vietata, **aggiungere una persona non riporta
  mai dentro una ricetta tolta** né rende sicura una «da controllare», le appena cucinate dopo le
  altre sicure, stessa pagina con le ricette in un altro ordine) e `apps/api/test/room-engine.test.ts`
  (l'interruttore: spento, solo con un account, privato, senza cambiare la versione della stanza;
  il veto che conta solo ad interruttore acceso e non cambia il numero delle nascoste; il budget
  «Rigido»; la route che dà quello che dà `planRoomSuggestions` sugli
  stessi dati; 226 ricette, 201 nascoste e la pagina comunque piena, che con `.limit(200)` non
  poteva succedere). Nel web, `RoomPage.test.tsx` prova l'interruttore in «Per te».
- **Di contorno**: `zonedDate` tiene un formattatore per fuso orario invece di crearne uno a ogni
  chiamata (stesso risultato): il profilo dei gusti la chiama due volte per cottura, e con più
  persone a tavola, e nelle proprietà, pesava.

## Calendario, passo 4: i commenti (20/12/2026, issue #29)

Il passo 4 di [`algoritmi/calendario.md`](algoritmi/calendario.md) §14: i commenti sui pasti del
calendario di casa (§7, §13.4). Tabelle `meal_comments` e `meal_comment_reads` (migrazione
`0026_meal-comments`, solo aggiunte), le rotte `GET`/`POST /meals/:id/comments`,
`PUT /meals/:id/comments/read`, `PATCH`/`DELETE /meal-comments/:id` e
`POST /meal-comments/:id/restore`, le righe del sistema quando un pasto si sposta, si scambia o
cambia ricetta, i contatori «nuovi» (sul pasto, in cima al calendario di casa, nell'elenco delle
case), `LIMITS.mealComments` (20 ogni 10 minuti), l'esportazione, la cancellazione con l'account e la
pulizia notturna. Lo scostamento dalla spec §3.2 è quello già scritto in «Il calendario: più giorni,
la casa e i commenti». I buchi che il documento lasciava, ognuno **deciso su delega della
proprietaria, 20/12/2026, si può cambiare**; il documento è corretto nella stessa PR:

- **La riga sulle esigenze alimentari** rimanda ad «A tavola», ora presente dopo il passo 3,
  dove le esigenze restano private (§7.2).
- **«A tavola tornano tutti»** nella riga dello spostamento: dopo l’integrazione del passo 3,
  `tableReset` è vero quando cambia il giorno e le assenze si azzerano (§7.4).
- **La riga «ha cambiato la ricetta»** si scrive solo se il pasto ha commenti, come quella dello
  spostamento; cambiare solo l'ordine dentro il posto non è uno spostamento (§7.4). Il titolo
  precedente segue la visibilità della casa: dopo la revoca della condivisione si usa quello
  salvato nel pasto, senza leggere modifiche private successive.
- **Togliere il commento di un altro** chiede conferma («Togliere il commento di Giulia?») e non ha
  «Annulla»: la riga «Commento tolto da…» la vedono subito tutti. Le righe del sistema non le toglie e
  non le elimina nessuno (403) (§7.3).
- **Eliminare il proprio commento si può anche dopo i 7 giorni**: chi esce deve poter ripulire i suoi
  commenti vecchi. Modificarlo e scriverne di nuovi no (422 `COMMENTS_CLOSED`) (§7.3).
- **Il limite di 50 per pasto** conta i commenti con testo non eliminati, anche quelli tolti (la riga
  resta); il numero mostrato, «Commenti (3)», non conta i tolti né le righe del sistema (§13.4). Un
  «Annulla» quando il pasto è tornato a 50 risponde 409 `COMMENTS_FULL`; dopo 24 ore 410.
- **Il limite di 20 ogni 10 minuti** si conta dopo il controllo d'accesso (chi non è in casa riceve
  404, non 429) e non conta le ripetizioni con la stessa `Idempotency-Key`.
- **Segnare letti**: `PUT /meals/:id/comments/read` con `lastCommentId`, l'ultimo commento che la
  pagina ha mostrato; uno arrivato dopo resta nuovo. Senza corpo segna tutto. Risponde
  `{ ok: true }`; un id che non è di quel pasto, 422. Non cambia la versione del pasto.
- **Il contatore in cima** guarda tutti i pasti della casa da 7 giorni fa in avanti, non solo la
  settimana aperta: per questo c'è la variante «in un'altra settimana». Letto tutto, «Hai letto tutti
  i commenti nuovi.» resta fino al cambio di settimana, così i giorni sotto non saltano (§7.6).
- **In «Mie»** i pasti di casa portano il numero dei commenti e «2 nuovi», e il pannello dice dove si
  leggono; il segno di lettura è lo stesso del calendario di casa.
- **Nella pagina Casa** il richiamo sta nell'elenco delle case, accanto alla casa, e porta al suo
  calendario (§7.6).
- **Eliminare un pasto con commenti** chiede conferma («Ci sono 3 commenti: spariscono con il
  pasto.»); «Annulla» riporta anche loro.
- **L'esportazione** ha, per ogni casa, `mealComments`: i propri commenti con testo non eliminati,
  con giorno, posto e titolo del pasto, e `removed: true` se qualcuno li ha tolti (il testo, finché
  la pulizia non lo cancella). Dopo l'uscita o la rimozione dalla casa, giorno, posto e titolo
  sono `null`: i propri commenti restano esportabili senza rivelare cambiamenti successivi del pasto.
- **La pulizia notturna** cancella i commenti eliminati da più di un giorno e svuota il testo di
  quelli tolti da più di un giorno (`RETENTION.deletedMealCommentsDays` e
  `removedMealCommentBodiesDays`, A.7).
- **Nei log** non c'è mai il testo di un commento: le rotte registrano solo id e codici, e un test lo
  controlla con `LOG_LEVEL=debug`.

## Catalogo, passo 8: il job che rilegge le righe (21/12/2026, issue #38)

Il passo 8 del §10 di `docs/algoritmi/alimenti.md`: il job del §6.8 che rilegge le righe delle
ricette salvate quando il catalogo migliora, con un giro di prova che conta soltanto. Migrazione
`catalog-relink` (solo aggiunte: due colonne vuote su `recipe_ingredients` e un vincolo che le
tiene insieme). La regola è quella della decisione 10; le scelte che il documento lasciava
aperte sono **decise su delega della proprietaria, 21/12/2026, si può cambiare**:

- **Quali righe.** Solo la revisione attuale di ogni ricetta, di qualunque stato. Le revisioni
  vecchie sono la storia: non si rileggono, e un segno rimasto su una di loro non si mostra.
- **Con quale catalogo.** Una ricetta pubblica (import, ricetta propria con «Privata» spenta,
  catalogo curato) con i sinonimi e gli alimenti pubblici e approvati soltanto, come dice il §6.8;
  una privata come la legge chi la possiede (anche i suoi sinonimi e alimenti privati, §3.4). Una
  riga pubblica che il nome privato del suo autore legge ancora allo stesso modo non è «altrove»:
  non si segna (succederà quando le scelte diventeranno sinonimi privati, §3.4). Per collegare una
  riga non riconosciuta, invece, valgono solo i nomi pubblici: una revisione nuova della stessa
  ricetta pubblica può collegare qualcosa in più col nome privato dell'autore, perché il
  salvataggio li usa (passo 2). La differenza è voluta: il job non è un gesto dell'autore.
- **Cosa vuol dire «porterebbe a un altro alimento».** Per una riga riconosciuta in automatico
  (`inferred`), qualunque risposta diversa dal suo alimento di oggi: un altro alimento, una domanda
  (più candidati, una proposta approssimata, l'avviso sugli allergeni del §6.5), o niente. In tutti
  questi casi l'alimento resta, la riga è segnata «da rivedere» con al massimo tre proposte (anche
  nessuna), e l'alimento di oggi non è tra le proposte. Un alimento salvato che oggi non si legge
  più (un rimando rotto, un alimento privato di un altro) non viene sostituito: la riga si segna.
  Una riga non riconosciuta prende un alimento solo se l'abbinatore lo trova **senza chiedere**
  (sinonimo o varietà, un solo alimento, nessun avviso), con metodo e versione dell'abbinatore.
- **Il segno** (`review_candidate_ids`, `review_marked_at`). Lo vede solo chi possiede la ricetta,
  nella pagina della ricetta: un riquadro «Una riga da rivedere» sopra gli ingredienti, e «da
  rivedere» sotto il nome della riga. Per ogni riga: «Usa …» per ogni proposta, «Tieni …» per
  l'alimento di oggi, «Lasciala non riconosciuta» se la ricetta non lo può più usare. Tutti
  pulsanti a contorno: l'azione principale della pagina resta «Cucina». Proposte e alimento di
  oggi si leggono come li legge chi legge la ricetta (per una pubblica, solo alimenti pubblici e
  approvati), così la pagina offre solo ciò che il salvataggio accetta. Una ricetta curata, senza
  proprietario, ha i suoi segni ma nessuno li vede: li mostrerà la coda dell'operatrice (passo 9).
- **Decidere** (`PUT /recipes/:id/lines/:lineId/review`, `{ ingredientId }`, null = tieni). Solo il
  proprietario; la riga deve stare nella revisione attuale. Una ricetta privata di un altro, o una
  riga di un'altra ricetta, risponde 404; la ricetta pubblica di un altro 403, come le altre
  modifiche. La scelta dev'essere una delle proposte, e per una ricetta pubblica un alimento
  pubblico e approvato (422). La riga diventa **confermata** (metodo `person`) e il job non la tocca
  più. Tenere un alimento che la ricetta non può più usare (l'alimento privato del proprietario su
  una ricetta diventata pubblica con «Privata» spenta, un rimando rotto) non lo conferma: la riga
  diventa non riconosciuta, e il job potrà collegarla più avanti. Come il job, cambia solo
  l'abbinamento: nessuna revisione nuova, la versione della ricetta non sale. La stessa risposta
  ripetuta va bene; una riga non più da rivedere risponde 409, una riga che non è nella revisione
  attuale 404. La scelta **non diventa un sinonimo privato** (§3.4, §6.7): le scelte non ne creano
  ancora da nessuna parte, e quando succederà varrà anche qui.
- **Il segno sparisce da solo** se il catalogo torna a dare l'alimento di oggi. Una revisione
  nuova (modifica, «Modifica i tag») rilegge le righe con l'abbinatore come ha sempre fatto, e le
  righe nuove nascono senza segno: chi salva la ricetta accetta la lettura di oggi.
- **Quando gira.** Ogni giorno dalle 04:30 (ora di Roma), come la pulizia, con una chiave per
  giorno. Non ci sono ancora eventi che dicano «il catalogo è cambiato» (oggi lo cambia solo il
  seed, a ogni rilascio; dal passo 9 anche l'operatrice): una volta al giorno basta, e costa una
  lettura di tutte le righe. `node dist/ops.js relink` lo lancia a mano.
- **Il giro di prova** (§10, passo 8). `CATALOG_RELINK=count`, il default, conta e scrive nel log
  solo i numeri (`linked`, `marked`, `cleared`, `unchanged`, `confirmed`, nessun nome né id);
  `apply` scrive; `off` lo spegne. Si passa ad `apply` quando i numeri del log convincono.
- **Registro.** Il job scrive una pagina di ricette alla volta, in una transazione con il suo
  evento `catalog.relink` in `audit_events`: le righe collegate (alimento e metodo), segnate
  (alimento di prima e proposte) e liberate dal segno, per poterle rimettere a mano. Un giro che si
  ferma a metà ha registrato tutto quello che ha scritto, e il tentativo dopo riparte da lì. Ogni
  scrittura è condizionata allo stato letto e alla revisione attuale: una scelta della persona o
  una revisione nuova salvate nel frattempo vincono sempre, e un segno uguale non si riscrive.
- **Correzioni personali** (§3.4) e **preventivi** non cambiano: le correzioni puntano alla riga, che
  resta la stessa; i preventivi conservano quello che hanno usato (spec §12.11).
- **Ancora da fare** (non in questo passo): il catalogo si carica una volta per giro (e una per
  chi ha nomi privati), non tra un giro e l'altro; un segno su una ricetta curata lo vedrà solo la
  coda dell'operatrice (passo 9).

## Catalogo, passo 9a: la coda dell'operatrice (21/12/2026, issue #38)

Il passo 9 del §10 di `docs/algoritmi/alimenti.md` viene diviso in due PR: **passo 9a** (questa:
coda dell'operatrice, azioni auditate, ganci utente e pagina `/operatore/catalogo`) e **passo 9b**
(successiva: ricerca dei doppioni e unione/annulla unione, §3.6). **Una sola migrazione**, per lo
scarto dei sinonimi proposti (`alias-dismissals`, vedi «Catalogo, revisione del passo 9a»): tutte le
altre colonne e tabelle (`ingredients.status/owner_principal_id/merged_into_id`,
`ingredient_aliases.kind/source/owner_principal_id`, `recipe_ingredient_corrections.review_status`,
`recipe_ingredients.review_candidate_ids/review_marked_at`, `audit_events`,
`principals.kind = 'operator'`) erano già pronte dai passi 1 e 8. Scelte **decise su delega della
proprietaria, 21/12/2026, si possono cambiare**:

- **Accesso operatrice (`requireOperator`) e account.** Le rotte `/operator/catalog/*` ammettono
  solo `principal.kind === 'operator'`: senza sessione rispondono `401 SESSION_REQUIRED`, a ospiti e
  account normali `403 FORBIDDEN`. L'operatrice resta comunque un account a tutti gli effetti
  (`requireAccount` e `accountIdOf` accettano sia `account` sia `operator`, come già faceva il sito
  con `kind !== 'guest'`), così può usare dispense, ricette, allergie e impostazioni. Sul sito,
  `/operatore/catalogo` mostra «Area riservata» a chi non è operatrice senza mai chiamare l'API
  operatore; in Impostazioni il link «Coda del catalogo» compare solo all'operatrice.
- **Privacy nella coda (§3.4).** I «Nomi non riconosciuti» elencano solo i nomi normalizzati che
  compaiono in almeno una ricetta pubblica pronta (`public` o `public_curated`), così nessun testo
  presente solo in una ricetta privata altrui esce mai nella coda; il conteggio totale comprende
  solo le revisioni attuali delle ricette pubbliche pronte e gli esempi (fino a 3, titolo e riga
  originale) vengono
  **esclusivamente** dalle ricette pubbliche pronte. I nomi già coperti da un sinonimo pubblico
  approvato escono subito dalla coda appena l'operatrice aggiunge il sinonimo, senza aspettare il
  giro notturno del job di rilettura. «Alimenti in attesa» e «Correzioni» non espongono mai
  `ownerPrincipalId`, `principalId` né titoli di ricette private.
- **Apprendimento dei sinonimi privati e promozione (§3.4, §6.5).** Salvare una ricetta (o
  scegliere una proposta in «da rivedere») con una scelta esplicita non già inferita dal catalogo
  salva un sinonimo privato (`scope = 'private'`, `source = 'utente'`) per chi salva, **tranne**
  quando scatta il controllo sugli allergeni o una formula «senza …» (`canLearnPrivateAlias` nel
  dominio). Quando almeno due persone distinte hanno lo stesso sinonimo privato verso lo stesso
  alimento pubblico approvato (non ancora sinonimo pubblico), compare tra i «Sinonimi proposti».
  `POST /operator/catalog/aliases` aggiunge un sinonimo pubblico (`source = 'operatore'`), o risponde
  `409 ALIAS_EXISTS` se esiste già.
- **Alimenti proposti (`POST /ingredients/proposals`) e approvazione/rifiuto senza migrazione.**
  Un account propone un alimento nuovo che nasce privato e `status = 'pending'`, con chiave
  `priv-<uuid>` fuori dallo spazio del seed (limite di 100 per account, `409 INGREDIENT_EXISTS` sul
  doppione proprio). Approvandolo (`POST /operator/catalog/ingredients/:id/approve`), l'operatrice
  può rifinire nome, plurale, dimensione, reparto, genitore e allergeni: l'alimento diventa pubblico
  (`owner_principal_id = null`, `status = 'approved'`), `accepted_by_parent` viene calcolato con la
  stessa regola di sicurezza del seed (§3.2) e i nomi canonico/plurale diventano sinonimi pubblici
  `operatore`. Rifiutandolo (`POST /operator/catalog/ingredients/:id/reject`), siccome l'enum
  `ingredient_status` non ha uno stato `rejected` e non aggiungiamo migrazioni, l'alimento proposto
  da un utente resta **privato del proponente** (`status = 'approved'`, `owner_principal_id`
  invariato, con `attributes.proposalRejected = true`): esce dalla coda, resta invisibile agli altri
  e alle ricette pubbliche, e non rompe nessuna ricetta privata o dispensa già salvata. Un'eventuale
  riga `pending` orfana (`owner_principal_id IS NULL`) viene invece eliminata per non renderla mai
  pubblica per sbaglio.
- **Correzioni personali su ricette pubbliche altrui (`PUT/DELETE /recipes/:id/lines/:lineId/correction`).**
  Valgono solo su ricette pubbliche di altri (non sulle proprie, 422), puntano a un alimento pubblico
  approvato, entrano nei preventivi e nelle liste solo per chi le ha salvate (`loadEngineLines`) e
  compaiono nella coda operatore con `review_status = 'pending'`. Accettando
  (`PUT /operator/catalog/corrections/:id`, `{ decision: 'accept' }`), la riga pubblica viene
  aggiornata con `resolution_status = 'confirmed'`, `match_method = 'person'`, pulisce `review_*` e
  segna la proposta (e gli eventuali doppioni pendenti verso lo stesso alimento) come `approved`
  (il valore dell'enum `alias_status` già presente nello schema). Respingendo (`reject`), segna
  `rejected` lasciando intatta la correzione personale del proponente per i propri conti.
- **Righe curate «da rivedere» (`PUT /operator/catalog/curated-lines/:lineId/review`).** Stesso
  contratto del passo 8 (`{ ingredientId: uuid | null }`), riservato alle righe della revisione
  attuale delle ricette curate (`owner_principal_id IS NULL`).
- **Registro (`audit_events`).** Ogni scrittura dell'operatrice avviene in transazione con la propria
  riga in `audit_events` (`catalog.alias.add`, `catalog.ingredient.approve`,
  `catalog.ingredient.reject`, `catalog.correction.accept`, `catalog.correction.reject`,
  `catalog.curated_line.review`), con `actor_principal_id` e `before`/`after` nel `diff`.

## Catalogo, revisione del passo 9a (21/12/2026)

**deciso su delega della proprietaria, 21/12/2026, si può cambiare**.
Le correzioni personali restano limitate all'identità usata nei calcoli di preventivi e liste
e nelle valutazioni economiche/dispensa della ricerca (`loadEngineLines`, `evaluateBatch`).
Non modificano il dettaglio della ricetta, i controlli dietetici (allergeni, dieta e cibi evitati),
né le caratteristiche usate per classificare e ordinare i consigli. Quando i consigli usano
la valutazione economica condivisa, quella valutazione può già riflettere la correzione;
la compatibilità alimentare resta quella della riga pubblica. Il rifiuto della proposta da
parte dell'operatrice non cancella la scelta personale; cancellarla col DELETE dedicato sì.
Solo l'accettazione dell'operatrice aggiorna la riga pubblica per tutti. Questa è una limitazione
esplicita del passo 9a: correggere i conti non certifica la compatibilità alimentare della ricetta.

La coda conta esclusivamente righe di ricette pubbliche pronte, anche quando lo stesso nome
compare in ricette private o non pronte. Nomi canonici, plurali e sinonimi pubblici approvati
non possono essere introdotti dall'operatrice se collidono con un altro alimento pubblico:
409 con `details.existingIngredient`. Le scritture sono serializzate per evitare collisioni
tra richieste concorrenti. Un sinonimo pubblico non approvato non sopprime una proposta privata.
Il rifiuto di un alimento pending senza proprietario ancora referenziato restituisce 409 e
mantiene la riga e il registro invariati, anziché fallire con un errore interno di FK.

**Scarto dei sinonimi proposti** (seconda revisione, stesso giorno). «Scarta» toglie dalle proposte
la coppia nome normalizzato + alimento, anche se poi la scelgono altre persone; «Annulla» la
rimette, dal messaggio appena comparso o dall'elenco «Sinonimi scartati». I sinonimi privati delle
persone non cambiano. Le decisioni stanno in una tabella nuova di sole aggiunte,
`alias_dismissals` (migrazione `alias-dismissals`): vale l'ultima riga della coppia. Non si leggono
da `audit_events` perché lì la coppia starebbe nel `diff` JSON, senza indice né vincoli, e un
registro non deve decidere che cosa si vede. Ogni scelta scrive comunque la sua riga di registro
(`catalog.alias.dismiss`, `catalog.alias.restore`). Se due alimenti vengono uniti, le coppie si
leggono attraverso l'unione e vale la decisione più recente.

**«Mostra altri»** in ogni sezione, 25 righe alla volta. La coda chiede una finestra più lunga per
quella sezione (`GET /operator/catalog/queue?aliasProposals=50`) invece di pagine con offset: a ogni
azione una riga esce dalla coda, e con gli offset se ne salterebbero.

**Ordine dei lock sulle correzioni**: prima la riga della ricetta, poi tutte le sue correzioni in
ordine di id, poi si rilegge lo stato. Accettare una correzione approva anche i doppioni, e con
l'ordine opposto due accettazioni insieme si bloccavano a vicenda. Ora la seconda riceve 409.

## Catalogo, passo 9b: doppioni, unione, annulla unione (22/12/2026, issue #38)

`docs/algoritmi/alimenti.md` §3.6. Codice: `packages/domain/src/matching/duplicates.ts` (le coppie e
i rifiuti, puro), `apps/api/src/catalog/merge.ts` e `duplicates.ts`,
`apps/api/src/routes/operator-merges.ts`, `apps/web/src/features/operator/Duplicates.tsx`. **Nessuna
migrazione**: le colonne c'erano dal passo 1. Dove il progetto lasciava aperto, **deciso su delega
della proprietaria, 22/12/2026, si può cambiare**.

**Quali coppie.** Due alimenti con un nome in comune (nome, plurale o sinonimo pubblico approvato),
oppure con nomi quasi uguali secondo la stessa misura dell'abbinatore. Prima i nomi in comune. Non
compaiono: due alimenti del seed (li distingue il file, che qualcuno ha riletto), due proposte (se ne
approva una, poi si unisce l'altra), padre e figlio di una famiglia con nomi soltanto simili, e le
coppie segnate **«Non sono doppioni»**. Quella scelta sta in `ingredients.attributes.distinctFrom`,
non nel registro, e si annulla dalla stessa pagina. Vale per quei due alimenti: dopo un'unione non passa a chi è rimasto.

**Che cosa si può unire.** Resta sempre un alimento pubblico approvato. Se ne va un alimento pubblico,
una proposta in coda o un alimento privato dell'operatrice; quelli che gli altri tengono privati
rispondono 404, come se non ci fossero. Si rifiuta (422 `MERGE_REFUSED`, con il motivo): lo stesso
alimento, un alimento che resta e non è pubblico, l'unione verso un alimento che sta sotto nella stessa
famiglia (nel verso opposto si può), dimensioni diverse senza una conversione tra le due. Dimensione
sconosciuta: un avviso, non un rifiuto, perché sconosciuto non vuol dire diverso.

**I propri alimenti privati.** §3.6 lascia a ognuno l'unione dei suoi. Quel giorno l'app non aveva una
pagina che li elencasse; c'è dal 25/12/2026: «I propri alimenti doppi», in fondo a questo documento.

**Che cosa si sposta**: sinonimi, conversioni, abbinamenti ai prodotti e alle ricerche dei negozi, lotti,
cose da tenere sempre, cose condivise nelle stanze, cibi evitati, figli della famiglia, alimenti già
uniti a quello che se ne va. Cambia solo la colonna dell'alimento. Quello che chi resta ha già resta
sull'alimento unito e l'anteprima lo elenca, con i due valori quando sono conversioni diverse. Il nome
di chi se ne va diventa un sinonimo di chi resta: pubblico se era pubblico, privato di chi l'aveva
proposto se era una proposta, così la coda non pubblica un nome scritto da una persona.
**L'unione non riscrive** righe di ricetta, revisioni, preventivi, correzioni e movimenti di dispensa: chi
legge segue il rimando. L'elenco dei lettori è stato ricontrollato; seguivano già tutti il
rimando tranne il ricalcolo delle liste (che perdeva la spunta) e i bisogni scritti per gli ospiti del
calendario, corretti qui.

**Allergeni.** La regola: per una persona allergica mai un falso «compatibile». Chi resta prende anche
quelli di chi se ne va. Se i suoi non erano mai stati verificati restano da verificare, e quelli noti
dell'altro (certi compresi) diventano **«può contenere»**, che esclude la ricetta. Se invece non sono
mai stati verificati quelli di chi se ne va, l'anteprima lo dice e mostra quelli che varranno. Se chi
resta guadagna un allergene, smette di essere accettato al posto del padre nella famiglia.
Il seed riscrive gli allergeni dal file e rimette quelli delle unioni **nella stessa transazione**: chi
legge nel mezzo, o un seed che si ferma a metà, non vede mai i soli allergeni del file. Quelli del file
restano anche a parte, in `ingredients.attributes.fileAllergens`, per l'annullamento.

**L'anteprima è l'operazione vera**, eseguita in una transazione e poi disfatta: quello che mostra è
quello che succede, non un conto a parte che può restare indietro. La conferma porta l'impronta
dell'esito che era sullo schermo: se nel frattempo l'esito è cambiato risponde 409 e non fa niente. Vale
per l'unione e per l'annullamento.

**Che cosa l'operatrice non vede.** Che qualcuno evita quell'alimento: «una persona», su una proposta,
direbbe qualcosa di chi l'ha scritta. L'anteprima dice solo che i cibi evitati seguono l'unione.

**Annullare.** La riga di registro dell'unione (`catalog.ingredient.merge`) contiene l'id di ogni riga
spostata e il valore di prima: qui il registro è davvero la fonte, come chiede §3.6. Si annulla per id
dell'unione, anche due volte con la stessa risposta. Ogni riga si rilegge prima di toccarla:

| Nel frattempo la riga… | L'annullamento |
| --- | --- |
| è com'era | la rimette |
| è stata modificata (quantità, scadenza…) | la rimette **con le modifiche**, e le conta |
| è stata eliminata, spostata su un altro alimento, o il suo posto è occupato | la lascia, e lo dice |
| è un lotto a cui si è aggiunta una spesa fatta dopo | lo lascia a chi è rimasto: non si sa più quanta parte è di chi, e lo dice |
| è un cibo evitato, in una lista risalvata con l'alimento rimasto | li evita tutti e due |
| è un cibo evitato, tolto dalla lista | resta tolto |
| era su tutti e due gli alimenti (cibi evitati, cose da tenere sempre) e risalvandola ne è rimasta una | chi ha ancora quella riottiene l'altra, con la sua soglia |
| è una confezione aperta da un lotto spostato | torna con il suo lotto (`pantry.lot.split` nel registro), o resta con lui |

Chi ha cominciato a evitare l'alimento rimasto **durante** l'unione, dopo li evita tutti e due: quando l'ha
scelto valeva per entrambi. Può toglierne uno.

**Le righe di ricetta scritte o collegate durante l'unione** (**decisa su delega, 22/12/2026, si può
cambiare**). Possono nominare solo chi è rimasto, chiunque dei due si intendesse: lasciarle lì darebbe un
falso «compatibile» a chi è allergico a qualcosa dell'altro. L'unione scrive nel registro gli id delle righe che
c'erano; l'annullamento guarda le altre, di tutte le revisioni, anche quelle collegate dal job del passo 8, da
«da rivedere» o da una correzione accettata. Cambia **solo l'abbinamento**: mai il testo, nessuna revisione
nuova. Per ogni riga vale la prima regola che risponde:

| La riga | Dopo l'annullamento |
| --- | --- |
| ha un nome o un sinonimo di chi torna, e non di chi è rimasto | è di chi torna |
| era già nella ricetta prima dell'unione, su uno solo dei due | resta di quello |
| ha un nome di chi è rimasto, e non di chi torna | è di chi è rimasto |
| ha un nome di tutti e due | **senza alimento** |
| non ha un nome di nessuno dei due | di quello che ci legge l'abbinatore; se non è uno dei due, **senza alimento** |

«Senza alimento» si legge **«da verificare»** per chi ha un'allergia, mai «compatibile», e la ricetta non ha quel
prezzo finché qualcuno sceglie. Vale anche se chi torna oggi non ha allergeni in più: potrebbero
arrivare dopo, e c'è chi quell'alimento lo evita.
I nomi si leggono come li legge la ricetta: i sinonimi privati valgono solo per chi li ha, e la proposta di
una persona riprende solo le sue ricette private (in una pubblica la riga resta senza alimento, §3.4).
I sinonimi privati imparati da una scelta fatta durante l'unione seguono la stessa regola: passano a chi
torna, restano, o si cancellano; altrimenti la ricetta dopo ripeterebbe l'errore. L'anteprima dice
quante righe passano e quante restano senza alimento; il registro ne tiene gli id.
Chi salva una ricetta, il job e chi sistema una riga condividono il lock sui nomi del catalogo: non si
aspettano tra loro, ma un annullamento non ne trova mai una a metà.

«Dopo» è l'orologio letto con la dispensa bloccata, non l'inizio della transazione: una spesa cominciata
prima dell'unione e finita dopo conta come fatta dopo.

Un allergene arrivato con l'unione se ne va solo se non lo porta anche un'altra unione in vigore e se il
file non lo dichiara per quell'alimento. Chi torna riprende gli allergeni di tutto quello che è unito a
lui. Poi si ricontrollano i figli dei due: chi ha un allergene che il padre non ha più smette di essere
accettato al suo posto.
Unioni una sopra l'altra si annullano dall'ultima: le altre dicono quale viene prima (409).

**Account cancellato.** Dopo l'unione lotti, scorte e cose condivise sono dell'alimento pubblico:
la cancellazione di chi l'aveva proposto (`apps/api/src/principals.ts`) non li tocca più. La sua proposta
invece sparisce, quindi quell'unione non si può più annullare (410) ed esce da «Unioni fatte». Il
registro conserva gli id, non i nomi, di chi evitava quell'alimento.

**Due operazioni insieme.** Ordine fisso: il lock sui nomi del catalogo (lo stesso del 9a), le dispense
interessate in ordine di id, i due alimenti in ordine di id, poi le righe. Chi scrive in dispensa, nelle
scorte, nei cibi evitati e nelle stanze blocca l'alimento con `FOR KEY SHARE` e lo rilegge: una
riga scritta mentre si unisce va all'alimento giusto. Se Postgres interrompe per un deadlock si
riprova fino a tre volte, poi 409. La stessa unione chiesta due volte risponde 200 senza rifarla.

**«Ricarica».** Quando un'azione della coda riceve 409 perché la voce è già stata sistemata (o 410), sotto
l'errore c'è «Ricarica», che rilegge tutto il catalogo dell'operatrice. Sugli altri errori non c'è.

**Se il deploy torna indietro** la versione precedente regge i dati: legge già stato e rimando. Il suo
seed, però, rimette a chi resta i soli allergeni del file, e una ricetta può sembrare «compatibile»
senza esserlo: a una versione prima di questa si torna **solo con `SEED_ON_START=false`**
(`docs/deploy.md`). Lì il ricalcolo delle liste e gli ospiti del calendario non seguono le unioni.

**Cercare le coppie** non confronta più ogni nome con tutti gli altri: due indici (nomi interi per
lunghezza e lettere, parole che si somigliano) danno i soli confronti utili, con le stesse coppie di
prima. Con 1000 alimenti fuori dal seed circa 90 ms invece di oltre 6 secondi. Il risultato resta in
memoria finché non cambia un nome o un alimento.

**Le liste della spesa** (incrocio con #120, `packages/domain/src/lists/merged.ts`). Una riga tiene gli id dei
fabbisogni com'erano (`ing:<alimento e figli accettati>:<dimensione>`), e un'unione li cambia, anche a chi resta
se prende dei figli. A ogni ricalcolo, prima del confronto, le righe si **leggono** con gli id di oggi:
chiave, fabbisogni, alimento, nome, quanto copriva la dispensa e la risposta «Basta così». Il fabbisogno si
riconosce dall'alimento (il padre degli altri id), non dall'elenco intero. Su una riga comprata non si scrive
niente di tutto questo, così l'annullamento ritrova le parole di prima.

Se la lista ha **tutti e due** gli alimenti:

| Le due righe | Al ricalcolo |
| --- | --- |
| comprate tutte e due | restano tutte e due e contano tutte e due; quello che manca sta su una sola |
| comprata una | resta quella, con «da integrare» per quello che manca; l'altra se ne va |
| nessuna comprata | una riga sola, per tutto |

Se sono state contate da giorni diversi e la differenza decide tra «basta» e «manca», la riga dice «controlla».
«Basta così» detto su una riga resta detto dopo l'unione, per quella parte; con due righe vale per la somma.
Se si risponde durante l'unione, la risposta riguarda tutti e due gli alimenti (`checked_for.of`): dopo
l'annullamento non vale per uno solo, e la domanda torna.

Dopo la seconda review, sempre **deciso su delega della proprietaria, 22/12/2026, si può cambiare**:

- **I due alimenti si misurano in modo diverso** (uno a millilitri, l'altro a grammi). Il fabbisogno è nella
  misura di chi resta: le quantità della riga comprata (quanto serviva, quanto è entrato in dispensa, quanto
  copriva, «Basta così») si convertono con le conversioni del catalogo, solo per il confronto. Se una
  conversione non c'è, la riga dice «controlla», mai «non più necessario». Lo dice anche la riga comprata con una
  confezione sola per due cose, ma solo se le due cose restano insieme, cioè in un fabbisogno solo. Se si
  separano, non si sa quanto era per ciascuna: si richiede tutto, e la riga comprata resta «non più necessario».
  Una differenza fino a 0,001, o a un centomillesimo di quello che serve se è di più, è arrotondamento e non roba
  da comprare: le quantità hanno sei decimali, e la conversione moltiplica quello che manca (un terzo di un pezzo
  da 3 kg fa 999,999 g).
- **L'alimento privato di un altro**, in una ricetta condivisa con la casa, per chi non lo vede è solo una riga
  di ricetta (`line:<id>`). Se viene unito a un alimento pubblico, quella riga si legge come l'alimento pubblico.
  Se resta privato, resta una riga, e il suo nome non compare in nessuna risposta.
- **L'account di chi l'aveva proposto non c'è più**: l'alimento e il rimando se ne sono andati con lui, e la
  riga si ritrova dal registro dell'operatrice (`catalog.ingredient.merge`), che ha già i due id. Non si
  conserva nessun dato personale in più. Quello che era stato comprato conta come per ogni altro alimento.
- **Un'anteprima non si applica** (409, si ricalcola) anche se l'alimento unito era coperto dalla dispensa, o
  stava solo su una riga già scritta e non tra i fabbisogni nuovi. Vale anche dove l'anteprima non c'è, tra il
  calcolo e la scrittura: «Fai la spesa» su una lista aperta e una ricetta aggiunta alla lista della stanza. Si
  riprova, e i conti si rifanno.
- **La lista della stanza** segue le stesse regole quando si aggiunge una ricetta. Due righe con la stessa
  chiave di contenuto nascono solo accanto alla riga di una ricetta che non c'è più, che resta da sola: le liste
  di stanza non hanno righe così, quindi copiarle non può urtare l'indice unico.

**Cancellare l'account** mentre si unisce: `erasePerson` aspetta un tempo a caso tra un tentativo e l'altro
(issue #127, solo questo pezzo).

**Limiti noti.**
- Le conversioni che il seed aggiunge a chi resta mentre l'unione è in vigore restano lì dopo
  l'annullamento. I sinonimi si sistemano al seed successivo.
- Un sinonimo **pubblico** che l'operatrice dà a chi è rimasto durante l'unione resta suo dopo l'annullamento,
  con le righe che hanno quel nome: è una scelta scritta da una persona. Se era un nome dell'altro, lo corregge lei.
- Una pagina di modifica aperta prima dell'annullamento e salvata dopo manda ancora l'alimento scelto allora, e
  vale come una scelta nuova.
- Chi, durante l'unione, scrive tra le esigenze di un ospite del calendario di evitare l'alimento rimasto dopo
  l'annullamento evita solo quello: quelle esigenze non hanno una data per riga.
- Un allergene che il file aggiunge a un alimento già unito resta a chi è fuori dal seed anche dopo
  l'annullamento: uno in più, mai uno in meno.
- Una dispensa copiata durante l'unione tiene l'alimento rimasto.
- Nelle liste: quello che si compra **durante** l'unione, su una riga nata allora per tutti e due, dopo
  l'annullamento conta solo per chi è rimasto, e la parte dell'altro si chiede di nuovo.
- Una riga già comprata con **una confezione per più cose** («datterino, basilico») si ritrova se la confezione
  copre ancora le stesse cose. Se con l'unione le cose si dividono in altro modo tra le confezioni, si chiede
  di nuovo tutto, anche quello già comprato.
- Un'anteprima della lista fatta prima di un'unione, o del suo annullamento, non si applica: 409, si ricalcola.
- Una voce già scritta in una lista della casa con l'alimento di un account cancellato resta leggibile, ma
  non si può mettere in dispensa finché non si ricalcola la lista.
- Una riga **non comprata** che se ne va perché l'altra copre anche lei perde la sua nota e il prezzo scritto a
  mano. L'annullamento la rifà da capo, senza.
- Con tutte e due le righe comprate, dopo l'annullamento la **seconda** può richiedere «Basta così» anche se la
  risposta era già stata data durante l'unione: valeva per la somma, non per lei sola.
- Quello che si compra durante l'unione, dopo l'annullamento può tornare da comprare in altri due casi: chi non
  vede l'alimento privato l'ha comprato con il nome pubblico; oppure la misura della riga si converte solo
  con le conversioni dell'altro alimento.

## Calendario, passo 3: a tavola, ospiti e «Non ci sono» (20/12/2026, issue #29)

Il passo 3 di [`algoritmi/calendario.md`](algoritmi/calendario.md) §14: tabelle `meal_absences` e
`meal_guests` (migrazione `0024_meal-table`, solo aggiunte), `PUT /meals/:id/table/:memberId` (`me` per
sé), `POST /meals/:id/guests` e `DELETE /meals/:id/guests/:guestId`, le persone che seguono la tavola,
l'avviso «Qualcuno a tavola non può mangiarla» con la regola delle due persone, la pulizia delle
esigenze degli ospiti e, nella pagina, la sezione «A tavola» del pasto. Le regole pure stanno in
`packages/domain/src/calendar/table.ts`. Gli scostamenti e i buchi del documento, ognuno **deciso su
delega della proprietaria, 20/12/2026, si può cambiare**; il documento è corretto nella stessa PR:

- **Una voce nuova senza numero segue la tavola; con un numero no.** A.1 diceva che il codice mette
  `servings_follow_table` a vero per ogni voce di casa. Ma chi sceglie 5 persone a mano le ha
  «cambiate a mano», e §3.3 dice che così si staccano. La pagina manda `servings: null` finché non si
  tocca il numero, e lo dice: «Seguono chi è a tavola: se qualcuno dice «Non ci sono», scendono da
  sole».
- **Nessuno a tavola.** Se tutti dicono «Non ci sono» e non ci sono ospiti, le persone restano quelle
  di prima, e il pasto dice «Nessuno a tavola: rimetti qualcuno o elimina il pasto». Il documento non
  lo diceva; zero persone non si può (una ricetta ha sempre le sue persone, A.1), e una persona sola
  inventerebbe un numero.
- **L'avviso è un oggetto, non un valore solo.** Lo schizzo di A.5 aveva `someone_cannot_eat` o
  `you_cannot_eat`, ma le cose possono essere vere insieme. Ora è `{ you, yourGuests, someone }`:
  `you` è il dettaglio di chi legge («Non puoi mangiarla: contiene uova»), `yourGuests` i suoi ospiti
  che non possono mangiarla, `someone` vale solo con almeno due persone a tavola di cui chi legge non
  vede le esigenze. Conta solo «non si può mangiare», non «da controllare», e solo per una ricetta che
  chi legge può aprire. L'avviso c'è anche sui pasti di casa in «Mie».
- **Chi è a tavola ha l'id del membro**, per dire «Non c'è» agli altri: chiunque in casa può togliere
  qualcuno (`condivisione.md` §7.1). «Non ci sono» per chi quel giorno non era in casa risponde 422;
  per il membro di un'altra casa, su un pasto del personale o con un id malformato 404. Vale la
  finestra dei giorni in cui si scrive (422 `DATE_OUT_OF_RANGE` fuori).
- **«Non ci sono» e gli ospiti prendono il lock del calendario** come ogni scrittura (A.4), ma non
  toccano la versione del pasto: due persone che dicono «C'è» e «Non c'è» insieme ricevono 200 tutte e
  due, e vince l'ultima.
- **Le persone si ricontano con una sola query**, la stessa regola di `splitTable` e
  `followedServings` del dominio scritta in SQL, così entrare, uscire o cancellare l'account riconta
  un calendario intero in una volta. Un test controlla che dopo ingressi, assenze, ospiti e
  spostamenti le persone di ogni pasto che segue la tavola siano quelle lette in «A tavola».
- **Entrare e uscire** prendono il lock della casa e poi quello del calendario; le scritture del
  calendario non prendono mai quello della casa, così l'ordine non si incrocia. **Cancellare
  l'account** riconta le case in cui si era, subito dopo; la pulizia notturna, dopo aver cancellato
  gli account scaduti, riconta i calendari di casa con pasti aperti.
- **Gli ospiti non si modificano**: si tolgono e si rimettono. Le esigenze sono quelle delle
  Impostazioni (i quattordici allergeni e gli alimenti del catalogo, controllati come in `PUT
  /me/dietary`), salvate con il loro nome per mostrarle a chi le ha scritte. Il settimo ospite risponde
  409 `GUESTS_FULL` (un codice nuovo, come `SLOT_FULL`); aggiungere un ospite chiede l'`Idempotency-Key`.
- **«Copia in…» non copia ospiti e assenze**: sono fatti di quel giorno, e la copia parte con tutti a
  tavola. **Uno scambio tra due giorni** azzera le assenze come uno spostamento (§4.4); nello stesso
  giorno no.
- **La pulizia delle esigenze**: dal settimo giorno dopo il pasto (la data del pasto più 7, a Roma),
  e subito quando chi le ha scritte ha cancellato l'account. Resta «Luca (ospite)», con
  `needs_cleared_at`.
- **In «Mie»** il pasto di casa accanto a un pasto proprio nello stesso posto porta «Hai anche un
  pasto tuo» nella riga e, nel pannello, «Hai anche una cena tua lunedì: ci sei alla cena di casa?» con
  «Non ci sono». Lì si cambia solo la propria presenza: il resto della tavola si cambia nel calendario
  di casa.
- **L'esportazione non cambia**: le proprie assenze e gli ospiti scritti non ci sono. Sono fatti di un
  pasto di casa, e le esigenze degli ospiti sono di altre persone.

Dopo la review a occhi freschi, sempre **deciso su delega della proprietaria, 20/12/2026, si può
cambiare**:

- **Un pasto passato segue la sua tavola.** §3.3 diceva che il numero si aggiorna «finché il pasto è
  aperto». Ma nei 14 giorni indietro in cui si scrive si può dire «Non ci sono» alla cena di ieri o
  aggiungere un ospite, e la pagina scriveva «Le persone seguono chi è a tavola» accanto a un numero
  vecchio. Ora ogni scrittura sulla tavola di un pasto (assenza, ospite, spostamento, scambio, copia,
  ripristino, «Segui chi è a tavola») riconta quel pasto qualunque sia la data; entrare, uscire e la
  pulizia notturna toccano solo i pasti aperti, come prima.
- **Chi esce perde i suoi «Non ci sono» dei giorni dopo l'uscita.** Rientrando si riusa la stessa
  riga di membro, e un'assenza vecchia l'avrebbe tolta da una cena a cui non aveva detto di no.
- **Le esigenze degli ospiti di un pasto eliminato** si cancellano quando «Annulla» non può più
  riportarlo (la pulizia della notte, dopo i 10 minuti), non nel momento dell'eliminazione:
  `condivisione.md` §7.3 diceva «subito», ma il ripristino deve ridare il pasto com'era.
- **La pulizia notturna riconta sempre** i calendari di casa con pasti aperti che seguono la tavola,
  non solo dopo aver cancellato account: rimedia anche a un riconteggio fallito dopo «Elimina i miei
  dati», che avviene in una transazione separata.
- **Lo spostamento in un altro giorno** dice «a tavola tornano tutti, controlla chi c'è» se c'erano
  assenze e chiede degli ospiti («Luca e un ospite vengono anche giovedì?») con «Toglili» o «Togli
  l'ospite» accanto, come §4.4.
- **Nella riga** l'avviso dice «Un tuo ospite non può mangiarla» quando il problema è solo un ospite
  scritto da chi legge. In «Mie», dopo «Non ci sono» il pasto esce dalla lista, e l'avviso dice dove
  ritrovare «Ci sono»: nel calendario di casa.
- **Cambiato il 22/12/2026**: cancellare un account mentre qualcuno dice «Non ci sono» poteva finire
  in un deadlock e in un 500. Ora la cancellazione aspetta il calendario e la scrittura si rifà da
  sola («Scritture che si incrociano», issue #127).


## Calendario: proposte, voti, ruota e opzioni scartate (21/12/2026, issue #29)

Richiesta della proprietaria: proporre più opzioni per giorno e pasto, votare, girare una ruota,
commentare il pasto e tenere le opzioni scartate in una tendina chiusa. Il progetto prima del codice
è in [`algoritmi/calendario-proposte.md`](algoritmi/calendario-proposte.md). I dettagli del §15 sono
**decisi su delega della proprietaria, 21/12/2026, si possono cambiare**: pasto da decidere con id
stabile, approvazione «Mi va», nomi dei votanti visibili in casa, scadenza facoltativa (default la
sera prima alle20), ruota decisa dal server, storico dei giri e «Annulla». Nessun codice della
funzione è ancora attivo.

La review del progetto ha richiesto dati persistenti per ripristinare persone/scadenza e raccontare
ogni giro, ritiro storico indipendente dai voti poi cancellati, selezione esplicita di massimo
quattro opzioni quando si copia in casa, migrazioni che non usano un nuovo enum prima del commit,
e una release di compatibilità4a0 prima di scrivere pasti nuovi. Le opzioni ritirate del giro
aperto restano subito consultabili; l’export dopo l’uscita non legge il contesto attuale della casa.
Il codice viene dopo il progetto e il passo4 dei commenti, nei passi4a0,4a,4b,4c descritti nel documento.

## Calendario, passo 4a0: compatibilità per i pasti da decidere (21/12/2026, issue #29)

Release di preparazione prima del passo 4a (`docs/algoritmi/calendario-proposte.md` §14, §A.1, §A.9):
**nessuna migrazione database**, nessuna lettura di tabelle o colonne future e creazione di pasti
`undecided` ancora disabilitata (`422` su `POST /calendars/:id/meals`). Serve a rendere sicuro il
ritorno automatico da 4a (limite minimo di ritorno annotato in `docs/deploy.md`).

- **Contratti** (`packages/contracts/src/calendar.ts`, `errors.ts`): `MealKind` in lettura ammette
  `"undecided"` (mai in `MealCreate` né in `MealUpdate`); `MealCommentKind` accetta i sei nuovi tipi
  di sistema del passo 4a (`vote_opened`, `meal_undecided`, `option_added`, `decided`,
  `vote_unresolved`, `decision_undone`) più un ripiego neutro `"system"` per eventuali tipi futuri
  sconosciuti; `ErrorCode` aggiunge `"MEAL_UNDECIDED"`.
- **API** (`apps/api/src/routes/calendars.ts`, `meal-comments.ts`): i pasti `undecided` si leggono in
  sola lettura con titolo «Da decidere», `recipe: null` e senza avvisi allergie; ogni mutazione sul
  pasto (`PATCH`, `copy`, `swap` quando `first` o `second` è `undecided`, `DELETE`, `restore`,
  `PUT …/table/:memberId`, `POST`/`DELETE …/guests`) risponde `409 MEAL_UNDECIDED` senza toccare la
  riga né le sue opzioni. Le operazioni su pasti normali nello stesso posto continuano a funzionare
  senza danneggiare il pasto `undecided`. Lettura commenti, segna-letti, conteggi non letti ed export
  (`/me/export`) gestiscono senza errori sia i pasti `undecided` sia le future righe di sistema.
- **Pagine** (`apps/web/src/features/calendar/`): nella settimana e nel pannello un pasto `undecided`
  compare in sola lettura («Da decidere» in corsivo, senza bottoni di modifica, spostamento, scambio,
  copia, eliminazione o gestione della tavola, e disabilitato come destinazione di uno scambio); le
  future righe di sistema nei commenti mostrano il testo neutro «Aggiornamento del pasto.».
- **Verifica** (il test è uscito dal repo con il passo 4a, sotto): `apps/api/test/rollback-4a0.test.ts` prova l'app 4a0 via HTTP contro un database
  isolato su cui vengono applicate le DDL sintetiche del futuro passo 4a (`meal_kind`,
  `meal_comment_kind`, colonne extra su `meals`, `meal_option_rounds` e `meal_options` con
  `ON DELETE CASCADE`).

## Calendario, passo 4a: il pasto da decidere e le opzioni (21/12/2026, issue #29)

Attua il passo 4a di [`algoritmi/calendario-proposte.md`](algoritmi/calendario-proposte.md) (§14, con §3,
§4, §7, §9–§13 e l'appendice A per la parte senza voti). Niente voti e scadenze (4b), niente ruota (4c).
Va distribuito solo dopo il passo 4a0 (`docs/deploy.md`).

Dove il codice si scosta dal progetto, o lo precisa:

- **Solo le colonne che esistono già.** I vincoli e le colonne del §A.1 che dipendono da passi non
  ancora fatti (`leftovers_of_meal_id`, `cooked_at`, `skipped_at`, `vote_close_*`) arrivano con quei
  passi. «Fai la spesa» dal calendario, «Ho cucinato» e gli avanzi non ci sono ancora: chi li scrive
  esclude i pasti `undecided` (§9).
- **Le proposte del motore nel foglio delle opzioni** (§9.1, dopo il passo 5): le tre ricette con «Aggiungi
  come opzione», «Altre tre» e «Aggiungi tutte e tre». Contano come «già presenti» le opzioni aperte dello
  stesso giorno; quelle dei due giorni dopo no, perché nessuno le ha ancora scelte. Le tre sullo schermo
  restano ferme finché non si chiede altro, con «✓ Aggiunta» su quelle messe: il server le toglierebbe e
  l'elenco cambierebbe sotto il dito. «Aggiungi tutte» dice quante sono («tutte e due» se una c'è già) e
  non compare se non ci stanno. Anche «Proponi un'alternativa» mostra le tre, senza «tutte e tre».
- **Nella vista Giorno** il pasto da decidere è una scheda come le altre, con le opzioni aperte dentro.
  L'immagine è il segnaposto neutro (posate), anche se tra le opzioni c'è una ricetta con foto: il piatto
  non è ancora scelto. L'icona del voto arriva con i voti (4b). Nessun pulsante in zucca nelle schede.
- **Una sola migrazione, un valore nuovo di enum nella stessa transazione.** Drizzle applica tutte le
  migrazioni in sospeso in una transazione, e Postgres non lascia usare lì un valore appena aggiunto:
  il vincolo sul pasto da decidere confronta `kind::text`.
- **Accesso e lucchetto prima della chiave.** Creare e copiare un pasto ora bloccano il calendario e
  controllano l'accesso prima di cercare l'`Idempotency-Key`, come i commenti: chi è uscito dalla casa
  riceve 404 anche ripetendo una richiesta andata a buon fine.
- **`decided` si mostra solo se il pasto è ancora l'opzione scelta.** Una versione 4a0 tornata in
  servizio può cambiare la ricetta di un pasto deciso senza sapere di dover togliere la decisione.
  `decided` porta anche `round`, che «Annulla» rimanda insieme a `decidedVersion` (§A.9), e
  `undoUntil` non dipende dall'ora della lettura, così l'ETag della settimana resta stabile.
- **Proporre non cambia la versione del pasto**: due persone che propongono insieme non si danno 409.
  Scegliere, annullare e aprire un'alternativa sì.
- **Un'alternativa uguale al pasto che c'è** è un 422 («Il pasto è già questo»). **Un pasto da decidere
  si mette o si copia solo da oggi in poi** (422): in un giorno passato non si potrebbe proporre niente.
- **Un doppione** risponde 200 con l'opzione che c'è («C'era già: …»); il «Mi va» che il progetto
  aggiunge arriva con i voti. Per lo stesso motivo nessuna opzione ritirata resta nello storico:
  `keep_in_history` c'è, ma oggi è sempre falso.
- **Le righe nei commenti si scrivono anche se il pasto non ne ha ancora**, a differenza di spostamenti
  e cambi di ricetta: sono il modo in cui la casa si accorge che c'è da decidere (§9.5).
- **I pulsanti dicono l'azione**: nel foglio «Aggiungi» c'è «Metti un pasto da decidere», non «Da
  decidere», che sembrava uno stato. Senza voti la conferma di «Elimina» parla di «scelta aperta», non di
  «voto aperto», e l'annullamento dice «di nuovo da decidere», non «si torna a votare».
- **L'azione in zucca** c'è quando è una sola: «Scegli …» con un'opzione, «Aggiungi un'opzione» senza.
  Con due o più opzioni ogni riga ha «Scegli questa» e nessuna spicca: il pulsante pieno (chi è in testa,
  la ruota) arriva con 4b e 4c. Su un pasto da decidere «Salva» è a contorno.
- **Un pasto da decidere senza opzioni apre subito il foglio** per proporre: è quello che si fa dopo
  averlo messo.
- **«Novità», non «commenti nuovi», quando ci sono righe del sistema.** Le proposte e le scelte scrivono
  righe anche su pasti senza commenti: «3 commenti nuovi» accanto a «Commenti (0)» era falso. L'API
  distingue i nuovi scritti (`unreadWritten`, `written`); se sono tutti scritti il testo resta quello di
  prima. Nella pagina Casa, senza numero, si dice sempre «Novità nel calendario».
- **Sul pasto personale da decidere gli appunti restano appunti**: opzioni, scelta e «Annulla» non
  scrivono righe del sistema (le leggerebbe solo chi le ha appena fatte), e niente è mai «nuovo».
- **Una copia non è mai vuota in silenzio.** Quando non ci stanno tutte (§7.3), le prime opzioni che ci
  stanno sono già spuntate e una riga nomina quelle che restano fuori; senza spunte «Copia qui» è spento
  e dice perché. Un'opzione ritirata da altri nel frattempo esce da sola dalla selezione.
- **Chi esce dalla casa** legge che i commenti si possono eliminare, ma delle opzioni si ritirano solo
  quelle dei pasti ancora da decidere, e che resta scritto di averle proposte.
- **Tre chiavi esterne si controllano a fine transazione**: `meal_option_rounds_meal_id_meals_id_fk`,
  `meal_options_meal_id_meals_id_fk` e `meal_options_round_fk` sono `DEFERRABLE INITIALLY DEFERRED`.
  Una riga può nominare due volte la stessa persona (ha aperto e deciso, ha proposto e ritirato);
  cancellando l'account Postgres la modifica due volte e ricontrolla tutte le sue chiavi, quando il
  pasto è già andato: la cancellazione falliva (23503), anche con la versione precedente dell'app sullo
  schema nuovo. Drizzle non sa esprimerlo: è scritto a mano nell'SQL della migrazione, e un test lo
  legge da `pg_constraint`. Nessun codice conta sull'errore immediato di queste chiavi.
- **«Altre tre» nel foglio delle opzioni manda ciò che si è già visto** (`seen`). Il server di norma
  ridisegna le pagine precedenti; ma le ricette appena aggiunte escono dalla rosa, il ridisegno cambiava
  e saltava ricette mai mostrate. Negli altri due posti («Aggiungi», «Cambia») scegliere chiude il
  foglio, e resta il ridisegno.
- **La compatibilità di ritorno** è stata provata con il codice vero di 4a0 (commit `1a8c3a2`) sulle
  migrazioni di questo passo: il suo test di ritorno, senza le DDL finte, un pasto deciso da 4a
  modificato, copiato, eliminato e ripristinato, e i suoi test di calendario, tavola, commenti e pulizia.
  `rollback-4a0.test.ts` è uscito dal repo: descriveva il comportamento di 4a0 sulla versione corrente,
  che ora è un'altra, e le sue DDL finte si scontrano con quelle vere.

## Calendario, passo 4b: «Mi va» e la scadenza (22/12/2026, issue #29)

Attua il passo 4b di [`algoritmi/calendario-proposte.md`](algoritmi/calendario-proposte.md) (§14, con §5,
§8, §9.4–§9.6, §10–§13 e l'appendice A per i voti). Niente ruota: arriva con 4c. Dove il progetto lascia
aperto, o il codice se ne scosta, è **deciso su delega della proprietaria, 22/12/2026, si può cambiare**:

- **Regola e ora stanno sul giro, non sul pasto**: `meal_option_rounds.close_rule` e `closes_at`, invece di
  `meals.vote_close_*` (§A.1). Una decisione non le cancella e «Annulla» le ritrova lì, quindi non servono
  nel `decision_snapshot`. È anche ciò che rende innocuo il ritorno alla versione di prima, che decide e
  annulla senza sapere che esistono: con le colonne su `meals` avrebbe violato il vincolo «solo
  `undecided` ha una scadenza» a ogni «Scegli questa».
- **I pasti da decidere nati con 4a** si leggono «Decidiamo a mano» e senza voti. Non si inventa il «Mi va» di
  chi aveva proposto, e una scadenza che nessuno ha scelto non decide da sola; chiunque la può mettere.
- **Pari alla scadenza, senza quello che c'era**: il pasto resta da decidere, «Decidiamo a mano», con la riga
  «Pari alla scadenza: decidete voi.». Finché non c'è la ruota, su una parità la pagina non propone nessun
  pulsante pieno: ogni riga ha «Scegli questa». Cambiato dal passo 4c: decide la ruota.
- **La chiusura pigra è una transazione sua**, prima della scrittura (§A.4 la voleva nella stessa). Chi vota
  un secondo dopo la scadenza riceve 409 `VOTE_CLOSED`, e un errore annulla la sua transazione: dentro ci
  sarebbe finita anche la chiusura. La fa solo chi può vedere il pasto; una lettura non chiude mai.
- **`leading` anche a parità con quello che c'era**: il progetto lo fa vincere (§5.4), quindi è «In testa» e
  non «Pari». «Scegli …» su chi è in testa è «Deciso col voto»; sceglierne una con gli stessi voti è una
  scelta di una persona, senza conferma: la conferma c'è solo contro chi ha **più** voti.
- **I numeri della decisione restano quelli di allora** (`tally` nel `decision_snapshot`: voti e persone a
  tavola). Se domani Giulia dice «Non ci sono», «Deciso col voto: 3 voti su 3» non diventa falso.
- **Le righe non si riordinano mentre il pannello è aperto.** L'API manda l'ordine dei voti, e la settimana lo
  segue; nel pannello un voto spostava la riga sotto il dito e il «Mi va» dopo finiva su un'altra. Chi è in
  testa lo dicono la pillola e il numero. Per lo stesso motivo la riga dei voti c'è sempre («Nessun voto»), e
  «Scegli questa» resta anche su chi è in testa quando le opzioni sono più di una. `rank` è uscito dal contratto: è la posizione nell'elenco.
- **«Mi va» si accende subito**, ma ogni pulsante aspetta la sua risposta prima di un altro tocco. Se il
  server rifiuta, torna com'era e la pagina dice perché.
- **Copiare un pasto da decidere** porta le opzioni, non i voti, e prende la scadenza di default del posto
  nuovo: è un altro pasto (§7.3). «Proponi un'alternativa» mette invece i due voti del §A.4.
- **Una scadenza già passata non si può scegliere**: 422 dal server, voce spenta con «(già passata)» nella
  pagina. Per la colazione «La mattina stessa» non c'è proprio.
- **«La mattina stessa» spostata su una colazione** prende la scadenza di default di quel posto, invece di
  «Decidiamo a mano». **Voti solo su ricette che non si possono più scegliere**: la riga lo dice, invece di
  «senza voti», che sarebbe falso.
- **Ritirare un'opzione votata da altri chiede conferma** con i nomi, e la tiene tra le scartate
  (`keep_in_history`, fissato al ritiro). Prima della decisione si legge sotto «Ritirate durante questo voto».
- **«2 pasti da decidere…» conta da oggi in poi, in qualunque settimana**, e sta solo nel calendario di casa: in
  «Mie» il pasto di casa è in sola lettura e ha già la pillola «Da votare». Il server manda quanti sono e il primo
  da votare (`toDecide`, facoltativo); nella vista Giorno la riga c'è solo se quel pasto è di un altro giorno. **«Giovedì cena è
  rimasta da decidere»** (7 giorni) c'è anche nel personale; se sono di più, nomina l'ultimo e conta gli altri.
- **Nella pagina Casa «Pasti da decidere nel calendario»** apre il primo da votare, o il primo di tutti: il link ha
  `&pasto=<id>`, che la pagina toglie dall'indirizzo appena ha aperto il pannello.
- **«Vedi» verso un'altra settimana** passa dallo stesso `&pasto=<id>`. Prima il pannello si chiudeva appena
  aperto, perché il pasto si cercava nella settimana ancora sullo schermo: valeva anche per i commenti nuovi.
- **La vista Giorno** mette l'icona del voto sui pasti da decidere di casa; nel personale la scheda è solo testo.
  Sul telefono è una fascia alta 5,5 rem, non 16:9: un segnaposto grande come una foto spingeva giù le opzioni.
- **La scadenza sta sopra le opzioni**, non nella riga chiusa «Modifica»: è la prima cosa da sapere di un voto. Di
  chiuso c'è la modifica: le tre scelte si aprono con «Cambia». Dopo «Scegli lo stesso», «Ritira lo stesso» o
  «Lascia stare» il focus torna sul pulsante che aveva fatto la domanda.
- **Nella griglia la tessera** dice solo «mer 20:00» (nell'elenco del telefono «si decide mer 20:00»), poi «Pari» e
  «Da votare»; chi usa un lettore di schermo sente sempre la frase intera.
- **Con l'app aperta e il server tornato indietro**, la pagina nuova legge risposte senza voti né scadenza: non
  mostra «Mi va» né «Cambia», e il resto funziona.

**La compatibilità di ritorno** (§A.9) è stata provata con il codice vero di `main` prima di questo passo (4a,
commit `0028120`) sulla migrazione di questo: i suoi test di
calendario, opzioni, tavola, commenti, case, pulizia, sessione e cancellazione dell'account (303), e uno scenario
con le due versioni sullo stesso database. 4a legge i pasti con voti e scadenza, decide, annulla (anche ciò che
4b ha deciso col voto o alla scadenza), sposta, scambia, copia, elimina, ripristina, esporta e cancella un account:
nessun 500, voti e regola restano. Quindi **nessuna release di compatibilità a parte**. Quando 4b torna, lo
scheduler ricalcola la scadenza dei pasti che 4a ha spostato, e mette «Decidiamo a mano» su quelli annullati dopo
l'ora. Un limite, accettato: un'opzione votata da altri e ritirata mentre gira 4a sparisce dopo 24 ore invece di
restare tra le scartate, perché 4a non sa dei voti. Lo scenario non è nel repo: servono due copie del codice.

## Calendario, passo 4c: la ruota del pasto (22/12/2026, issue #29)

Attua il passo 4c di [`algoritmi/calendario-proposte.md`](algoritmi/calendario-proposte.md) (§14, con §5.5, §6,
§7.1, §12.6 e l'appendice A per i giri). La richiesta della proprietaria: «la possibilità di creare una ruota per
quel giorno per quel pasto». Il server estrae una volta sola, salva spicchi e vincitore e decide il pasto nella
stessa transazione. Dove il progetto lascia aperto, o il codice se ne scosta, è **deciso su delega della
proprietaria, 22/12/2026, si può cambiare**:

- **I giri stanno sul pasto, non dentro il voto**: `Meal.wheel` (`draws`, `last`), invece di `MealVote.wheel`
  (§A.5). Appena la ruota decide, il pasto non ha più un `vote`, e l'altro telefono non avrebbe saputo quale giro
  mostrare. `tiedOptionIds` non c'è: le pari si leggono già da `standing`.
- **La parità alla scadenza la scioglie la ruota**, e la riga «Pari alla scadenza: decidete voi.» del passo 4b resta
  in un caso solo: i 20 giri del pasto sono finiti. Il limite conta anche i giri automatici, quindi lì decide una
  persona. I pasti rimasti aperti su una parità prima di questo passo restano com'erano: nessuno li gira da solo.
- **Gli spicchi si ricalcolano quando si gira**, sotto il lock, dalle opzioni e dai voti di quel momento: chi gira
  manda solo «le pari» o «tutte». Se intanto non ce ne sono più due, o non ci sono più pari, risponde 409
  `VERSION_CONFLICT` con il pasto di adesso, e la pagina lo mostra; non si gira su altro senza dirlo.
- **Una ricetta che qualcuno sta eliminando non va sugli spicchi**, come se fosse sparita un attimo prima: i lock
  sono quelli di «Scegli questa» (`holdRecipes`), nello stesso ordine.
- **Cosa si può scegliere e il suo titolo si leggono con una query sola** (`standings`), e la scadenza gira sul voto che
  ha appena letto. Condividere una ricetta con la casa, o smettere, non prende il lock del calendario: con due letture
  una ricetta poteva mancare nella prima ed esserci nella seconda, e finire sulla ruota senza titolo. Gli spicchi si
  controllano prima di salvarli, perché una riga illeggibile renderebbe illeggibile tutta la settimana.
- **Chi gira per secondo riceve 409 con il giro del primo** (`details: { draw, meal }`): la sua ruota gira verso quel
  risultato. Se il primo giro è già stato annullato, il messaggio lo dice e la ruota resta da girare.
- **«Annullato» si deduce, non si legge solo da `undone_at`**: un giro vale se è l'ultimo di un giro di voto deciso
  dalla ruota. Così resta vero anche se ad annullare è stata la versione di prima, che non conosce la tabella.
- **La ruota gira sotto gli occhi solo a chi ha il pannello aperto**, una volta per giro. Chi apre dopo vede il pasto
  deciso, fermo; rileggere la settimana ogni 15 secondi non la fa mai ripartire. Finché gira, titolo, foto e casella
  della settimana restano quelli di prima: altrimenti direbbero il risultato in anticipo. Lo può ancora anticipare la
  riga del sistema, per chi tiene aperti i «Commenti» di quel pasto: accettato.
- **A chi non l'ha chiesta la pagina non si muove**: la ruota girata da un altro, o dalla scadenza, compare al posto
  delle opzioni, senza foglio, senza scorrere e senza spostare il focus. Il foglio a tutta altezza è solo per chi
  tocca «Gira la ruota» sul telefono.
- **«Annulla» sulla pagina ce l'ha chi ha girato**, per 10 secondi da quando la ruota **si ferma** e non dalla
  risposta: con l'animazione ne sarebbero rimasti pochi. Il server lo accetta da chiunque in casa per 10 minuti,
  come per «Scegli questa». Chi chiude il foglio mentre gira legge subito il risultato, con lo stesso «Annulla».
- **Se la risposta del giro si perde**, la pagina dice «Non salvato» solo finché non vede girare la ruota. Allora
  rimanda la stessa richiesta con la stessa chiave, che non può girare di nuovo: se il giro era suo riceve il suo
  «Annulla», se era di un altro il 409 di sempre. La stessa richiesta ripetuta risponde con lo stato di adesso, non con
  quello di allora: se intanto qualcuno ha annullato, lo dice.
- **Su una parità, o senza voti, il pulsante pieno è «Gira la ruota»**; se qualcuno è in testa resta «Scegli …», e la ruota è un
  pulsante secondario. Con meno di due opzioni sceglibili il pulsante non c'è; dopo 20 giri al suo posto si
  legge «Basta ruota per questo pasto: sceglietene una.».
- **La tendina «Opzioni scartate» c'è anche con soli giri annullati**: i giri del voto ancora aperto (`currentDraws`)
  si leggono subito, senza aspettare la decisione. Un risultato annullato di nascosto è proprio quello che il §6.4
  vuole evitare.
- **Sotto il risultato, più di due opzioni si contano** («Girata da Bruno, tra 6 opzioni.»): i nomi sono già nella
  legenda, e su un telefono piccolo il riquadro copriva mezza ruota. Per intero restano in «I giri della ruota». Su
  tutte le ruote, con 2, 3 o 4 spicchi un nome lungo va su due righe invece di fermarsi a 11 caratteri.
- **La riga nei commenti salva su quanti spicchi si è girato** (`slices`): «Pari tra 2 opzioni» resta vero anche
  quando le opzioni cambiano.

**La compatibilità di ritorno** (§A.9) è stata provata con il codice vero di `main` prima di questo passo (4b, commit
`1be0935`) sulla migrazione di questo: i suoi test di calendario, opzioni, voti, tavola, commenti, case, spesa,
pulizia, sessione e cancellazione dell'account (422), e uno scenario con le due versioni sullo stesso database. 4b legge un
pasto deciso dalla ruota (anche alla scadenza), lo annulla, ne sceglie un altro, lo sposta, scambia, copia, elimina,
ripristina, esporta e cancella l'account di chi ha girato: nessun 500, i giri restano, e 4c non scambia mai per valido
un giro che 4b ha annullato. Quindi **nessuna release di compatibilità a parte**. Mentre gira 4b una parità alla
scadenza torna «decidete voi», e resta così anche al ritorno di 4c. Lo scenario non è nel repo: servono due copie del
codice.

## Vista giornaliera e presenze (21/12/2026, issue #29)

Richiesta della proprietaria dopo il feedback sulla pagina del calendario: i pulsanti di presenza
non si capivano («ci sono», «non ci sono» sembravano frasi, non comandi) e immaginava una vista
giornaliera con una bella foto per ciascun pasto e un filo di commenti sotto ogni pasto. Il progetto
prima del codice è in [`algoritmi/calendario-giornaliero.md`](algoritmi/calendario-giornaliero.md).
I Passi A (presenze) e B (vista Giorno) sono attuati; i commenti personali e il filo nelle schede
restano ai passi C e D. Le
scelte sono **deciso su delega della proprietaria, 21/12/2026, si può cambiare**:

- **Le presenze mostrano lo stato come stato e l'azione come azione**: lo stato resta una frase
  descrittiva, non un pulsante («Stato: non sei a tavola», «Giulia: non c'è»); le azioni sono
  controlli con verbo esplicito: `Ci sarò` / `Non ci sarò` per sé (due `Chip` con `aria-pressed` e
  la spunta sullo stato attivo) e `Segna che Giulia c'è` / `Segna che Giulia non c'è` per gli
  altri. Scompaiono le etichette ambigue «Ci sono», «Non ci sono», «C'è», «Non c'è» come pulsanti.
- **La settimana resta la vista principale**: si aggiunge una seconda vista **Giorno** sullo stesso
  giorno, con una foto per ciascun pasto, senza sostituire la settimana né cambiare le quattro mete
  della barra del telefono.
- **I commenti valgono anche nei pasti personali**: è una deviazione esplicita da `calendario.md`
  §7.1. In «Mie» il filo lo legge e lo scrive solo il principal che possiede il calendario, l'autore
  è mostrato come «Tu», niente contatore di non letti, 404 a ogni altro principal o ospite.
- **Le foto restano solo link alla fonte con diritti validi**: l'immagine viene da `imageUrl` della
  ricetta solo dove i diritti già verificati lo consentono, caricata dal browser come oggi
  (`RecipeArt` come segnaposto quando la foto non c'è o la ricetta non è più leggibile). Nessuna
  foto generata presentata come vera, nessuna copia nuova in locale e nessuna nuova fonte in
  `docs/sources.md`.

### Commenti personali, passo C (21/12/2026)

Richiesta della proprietaria: «Anche personali». I commenti dei pasti personali sono appunti
privati del principal proprietario, firmati «Tu», senza email, moderazione o non letti.
Gli stessi limiti e le stesse rotte della casa valgono anche qui; le righe del sistema personali
non azzerano una tavola inesistente. L'export li include in `mealComments` al livello principale.
Senza account le rotte dei commenti rispondono come tutte le altre: 401 senza sessione, 403
all'ospite, prima di guardare l'id, quindi senza dire se il pasto esiste. Un altro account riceve 404.

Gli indici unici di lettura sono **non parziali**: i NULL distinti permettono entrambi i tipi di
lettore e la vecchia `ON CONFLICT (meal_id, house_member_id)` continua a funzionare anche dopo
rollback dell'app senza rollback schema. Le vecchie rotte rifiutano i pasti personali prima di
leggere i commenti; la vecchia pulizia, basata su deleted_at/removed_at, continua a cancellarli.
Il vecchio export, filtrato per autore membro e casa, omette gli appunti personali durante un
rollback senza divulgarli; tornano esportabili con questa release. La cancellazione dell'account
li rimuove anche con la vecchia release grazie alle FK CASCADE.

*Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*

## Calendario, passo 5: «Metti in calendario» e proposte per un posto (21/12/2026, issue #29)

Il passo 5 di [`algoritmi/calendario.md`](algoritmi/calendario.md) §14, senza migrazioni del
database: il motore dei consigli (`packages/domain/src/recommend/calendar.ts`) con il contesto del
calendario, la rotta `POST /calendars/:id/suggestions`, «Metti in calendario» sulla pagina della
ricetta e «Proposte per questo posto» (con «Altre tre» e «Cambia») in `/calendario`. Tutto ciò che
sta fuori dal calendario (Sorprendimi, home, ruota, stanze e le loro fotografie in `golden.test.ts`)
resta invariato. Le scelte di dettaglio, ognuna **decisa su delega della proprietaria, 21/12/2026,
si può cambiare**:

- **Contratto di `POST /calendars/:id/suggestions`**: accetta `{ date, slot, draw?, mealId? }`
  (`draw` da 0 a 50, default 0) e risponde con `{ date, slot, draw, hasMore, poolSize, items }`,
  dove ogni elemento ha `{ recipe: RecipeSummary, reason: { kind, text } | null }`.
- **`mealId` facoltativo per «Cambia»**: quando si cambiano le proposte di un pasto già nel
  calendario di casa, la pagina manda `mealId`. Il server verifica che il pasto appartenga a quel
  calendario, sia attivo (altrimenti 404) e coincida con `date` e `slot` (altrimenti 422), e usa la
  tavola vera di quel pasto (`splitTable` alla data del pasto, tolte le assenze e aggiunti gli
  ospiti con le loro esigenze). Senza `mealId` usa comunque `splitTable` alla data `date` (così chi
  è entrato dopo `date` non impone vincoli o gusti a un posto di quel giorno).
- **Visibilità e privacy**: nel personale entrano solo ricette pronte pubbliche o proprie; in casa
  solo pronte pubbliche o condivise con la casa (mai le private non condivise di chi chiede).
  L'unione rigida delle allergie e dei cibi evitati di chi è a tavola (ospiti compresi) esclude sia
  le incompatibili sia le «Da controllare» (`consigli.md` §4, decisione 4). Ogni `RecipeSummary`
  porta solo il profilo di chi legge (`loadExtras` del chiamante): nessuna allergia, alimento
  evitato, voto o preferito altrui entra mai nel JSON.
- **Posto `dessert` («Dolce»)**: filtro rigido sulla categoria `dolci`, con fattore del pasto ×1
  (`calendario.md` §3.2, §4.2).
- **Già presente e domani/dopodomani**: nel calendario di casa si guardano i pasti del calendario;
  in «Mie» anche i pasti di casa in cui sei a tavola. Le ricette dello stesso giorno escono per
  filtro rigido (§4 filtro 8); quelle già messe per `date + 1` o `date + 2` entrano in `queued`
  insieme alle ricette appena cucinate da qualcuno a tavola (`consigli.md` §5.1, A.3), e non
  ricevono mai frasi di lode sui gusti.
- **Tempo massimo nei giorni feriali (`weekdayMaxMinutes`)**: `PATCH /calendars/:id` accetta ora
  anche `weekdayMaxMinutes` (5–600 o `null`, già in `calendars.settings`). Quando è acceso vale
  come filtro rigido su pranzo e cena dei giorni feriali italiani (`isWorkday`, escluse feste
  nazionali e weekend); le ricette con tempo sconosciuto restano fuori.
- **Scadenze della dispensa** (superata dal passo 7: ora è la dispensa del calendario): finché il passo 7 non aggiunge `calendars.pantry_id`, il calendario
  usa la dispensa unica del padrone (l'unica dispensa della casa per un calendario di casa, l'unica
  personale per «Mie»; con zero o più di una, nessuna). I lotti con data confermata si valutano
  rispetto alla data del pasto (`date`), non a oggi: `1` a 0–1 giorni, `0,6` a 2–3 giorni, `0` se
  già scaduti prima di `date`. Le scadenze parlano sempre per prime nella frase.
- **«Altre tre» (`draw`)**: seme deterministico `plan:<ownerId>:<date>:<slot>:<step>` su giri
  infiniti `pickSurprise`/`takeEndless` da `0` a `draw` (come Sorprendimi): riaprire dà le stesse
  tre proposte, non si ripetono ricette finché il giro non finisce e poi riparte un giro nuovo
  evitando la pagina appena vista. `hasMore` vale `poolSize > items.length` (vero quando ci sono
  più ricette di una pagina, così il giro successivo cambia sempre almeno una proposta).
- **Etichetta e interfaccia**: «Proposte per questo posto» non usa «Non lo so,» (`calendario.md`
  §4.1, `docs/design.md`). Sulla pagina della ricetta «Metti in calendario» sta accanto alle azioni
  secondarie (l'unica azione arancione resta «Cucina»; dal 22/12/2026 il pulsante è «In calendario»:
  «Interfaccia: le azioni della ricetta e lo storico») e, per una propria ricetta privata scelta per
  una casa, propone «Condividi con <Casa> e metti in calendario». Le bozze proprie si mettono solo
  in «Mie»; una ricetta privata condivisa da un altro membro solo nelle case con cui è condivisa.

### Vista Giorno, passo B

Scelte **deciso su delega della proprietaria, 21/12/2026, si può cambiare**:

- La scheda riusa `MealPanel` espanso, senza overlay né lettura automatica dei commenti. Il comando
  «Vedi» degli avvisi apre ancora il pannello della settimana per leggere i commenti esistenti;
  il filo nelle schede arriva al passo D, senza anticipare i commenti personali del C.
- Il selettore «Giorno» apre oggi se è nella settimana mostrata, altrimenti il lunedì mostrato.
  I link dei sette giorni sono disponibili anche su desktop. Tornare a Settimana conserva la
  settimana del giorno aperto; ogni cambio è una voce di cronologia e non azzera lo scroll.
- L'intervallo tecnico delle date è 0100-01-04–9999-12-26: conserva settimane intere nel formato
  ISO a quattro cifre supportato dal dominio. Date invalide o esterne tornano alla settimana;
  la finestra di scrittura resta quella del server, senza limitare la lettura allo scrivibile.
- Per questo passo build, e2e e screenshot telefono/desktop chiaro/scuro sono differiti a Drago
  Bianco su istruzione della proprietaria; la PR resta in MERGE-HOLD fino a tale verifica.

## «Non la voglio»: scartare una ricetta importata (22/12/2026)

Richiesta della proprietaria, 22/12/2026: «dopo aver controllato una ricetta da inserire, devi anche
poter decidere di non inserirla, e annullarla e non tenerla on hold». Il comportamento è nel §4.3 di
[algoritmi/import.md](algoritmi/import.md). Nessuna migrazione. Le scelte qui sotto sono **decise su
delega, si può cambiare**:

- **Le modifiche non salvate si salvano nella bozza**, nella stessa richiesta dello scarto, invece di
  chiedere: chi scarta ha già deciso, e «Annulla» deve ridare la bozza come l'aveva davanti. La
  pagina chiede solo se la bozza non le può tenere (un campo non valido).
- **«Annulla» dopo la revisione non cambia pagina**: la rimette tra quelle da controllare e offre
  «Aprila». Riportare subito indietro farebbe perdere quello che si è cominciato nella prossima.
- **Dall'elenco la risposta è nella riga** («Scartata», con «Rimettila» al posto di «Non la
  voglio»), non un avviso in cima: con venti righe l'avviso sarebbe fuori dallo schermo.
- **«Scarta le N da controllare»** c'è da due in su, chiede conferma e scarta solo le bozze viste in
  pagina, alla versione vista. Una diventata pronta, salvata o cambiata intanto resta. Non tocca
  quelle «Solo titolo», che non sono tra le ricette da controllare.
- **Il codice `DISCARDED`** sull'elemento `cancelled` invece di uno stato nuovo: un valore nuovo
  dell'enum chiederebbe una migrazione. La versione del sito di prima lo legge come «Fermata», senza
  rompersi, quindi il ritorno alla versione precedente funziona.
- **L'audio in attesa si dimentica, le parole già sentite no**: stanno nella bozza e se ne vanno con
  lei, come diceva già il §7.5. Il video caricato conta comunque tra i 10 del giorno.
- **«Solo titolo»** non aveva un modo di dire no: ora ha «Non la voglio». **I segnalibri** in «Da
  completare» ce l'avevano già («Togli») e restano così. Un sito non importabile non ha una bozza,
  quindi non c'è niente da scartare.
- **La bozza si rilegge ogni volta che si apre la pagina.** Prima, riaperta entro cinque minuti,
  mostrava il testo di quando era stata aperta la prima volta, anche dopo «Salva la bozza per dopo».
- **La data è l'ultimo giorno intero sicuro**, non il settimo: la pulizia passa di notte, o più tardi
  se il server era spento. Le bozze scartate restano 7 giorni, come dice la specifica.
- **«Rimettila» dopo aver salvato la stessa pagina da un'altra importazione** avvisa che la bozza
  aggiorna quella ricetta. L'avviso non dice più «sulla fonte è cambiata»: qui può non esserlo.
- **Gli e2e alzano il ritmo di lettura delle fonti nel loro database** (`tests/e2e/setup.ts`) e alla fine
  lo rimettono: insieme superavano le 6 pagine al minuto. Il codice dell'app non cambia.

## Calendario, passo 6: la spesa della settimana (21/12/2026, issue #40 e #29)

È il passo 6 di `docs/algoritmi/calendario.md` §14 e il passo 1 di `docs/algoritmi/spesa.md` §11: dai
pasti alla lista, e l'avviso quando il calendario cambia. Il progetto è quello approvato; qui ci sono
le aggiunte e i buchi riempiti scrivendo il codice (**decisi da noi, si possono cambiare**).

**Cosa è diverso dai documenti**

- **Due rotte in più** di A.3: l'anteprima della finestra «Fai la spesa» e
  `recalculate-from-calendar`, che prepara «Aggiorna la lista». Si applica con la rotta di sempre.
  La creazione riceve anche dispensa, negozio, carta e «da ricomprare», come una lista da ricetta.
- **`shopping_lists.free_entries`** arriva adesso, da spesa A.11: serve a «Non nella spesa». Finché la
  lista è aperta, la pagina la legge dal calendario di adesso; la copia serve quando si archivia.
- **La spesa parte da oggi**: i giorni passati non si scelgono, anche se la settimana sullo schermo li
  contiene.
- **La dispensa** (superata dal passo 7: ora parte da quella del calendario) è quella di sempre per le liste (la predefinita, o una della casa): la dispensa del
  calendario (§9.2) arriva con il passo 7. Le prenotazioni (spesa §11 passo 2) non ci
  sono ancora, quindi non contano; gli avanzi (§5) contano dal passo 9.
- Un tipo di pasto che questo codice non conosce, come il «da decidere» in arrivo, va in «Non nella
  spesa» e non rompe niente.

**Aggiungere a una lista aperta** si applica subito, senza anteprima: entrano solo pasti nuovi, le
spunte e le righe a mano restano. Dispensa e negozio sono quelli della lista. Se il negozio della lista
non è più utilizzabile da chi aggiunge, la risposta è 422 e dice di sceglierne un altro in «Ricette e
dosi».

**Quando il calendario cambia** (§8.3)

- Il confronto c'è finché la lista è aperta e il suo ultimo giorno non è più vecchio dei 14 giorni in cui
  il calendario si scrive ancora. Un pasto nuovo in un giorno già passato non è una novità.
- **I pasti passati** (giorno prima di oggi, a Roma) restano nella lista come storia ma **non contano nel
  fabbisogno da togliere alla dispensa** (deciso su delega della proprietaria, 21/12/2026, si può cambiare): dopo aver
  cucinato la dispensa è scalata, e contarli ancora ricomprerebbe la cena di ieri. Quello che era già
  comprato resta, con il suo prezzo, e restano le righe a mano. Una riga non spuntata che serviva solo a
  loro si propone da togliere nell'anteprima, mai in silenzio: aggiungendo giorni a una lista aperta, che
  non ha anteprima, resta dov'è. Una riga non spuntata che serve anche a pasti da cucinare prende subito
  la quantità giusta.
- **Il pasto di oggi conta fino a mezzanotte** (superata dal passo 7 per i pasti segnati «Cucinato»), anche se l'hai già cucinato e la dispensa è scalata: per
  quelle ore la lista può chiedere troppo, mai troppo poco. «Ho cucinato» oggi non sa per quale pasto è;
  lo saprà con il passo 7 («Ho cucinato» dal calendario).
- Le persone si confrontano solo se la ricetta è «per N persone». Un pasto tornato «da decidere» conta
  come tolto. Una nuova revisione della ricetta non è una novità: restano la revisione e le scelte fatte
  nella lista. Quando cambiano le persone, gli arrotondamenti a mano di quel pasto si azzerano.
- Un pasto tolto a mano dalla lista è «lasciato fuori apposta»: non torna come «pasto nuovo». Torna se si
  rifà la spesa di quel giorno in quella lista.
- **Ricetta non più condivisa**: la revisione che la lista usa già resta leggibile per i conti di quella
  lista, e solo per quella. **Ricetta cancellata**: le sue righe restano ferme. Limite: una riga che
  serviva anche ad altre ricette cresce solo se le altre, da sole, ne chiedono di più.
- Al momento di applicare, un pasto finito nel frattempo in un'altra lista aperta fa rispondere 409: si
  rifà l'anteprima.

**Quello che è già comprato si conta una volta sola, e mai troppo poco.** La regola, con i casi e la
simulazione che la controlla, è in `spesa.md` §8.1: fabbisogno, meno la dispensa della lista adesso, meno
il comprato che lì non è mai entrato; contro quest'ultimo contano anche i pasti passati, che l'hanno
mangiato. Gli acquisti sono quelli registrati da «Aggiungi gli acquisti alla dispensa», in tutte le
dispense (indice nuovo su `inventory_events.operation_id`). Scelte:

- **Nel dubbio si chiede di più, o si dice «controlla».** Per esempio, se la dispensa della lista copriva
  una parte e un pasto passato l'ha usata, la lista può chiedere quella parte in più. Se il comprato è un
  po' in quella dispensa e un po' altrove, e da questo dipende se manca qualcosa, l'anteprima dice «Già
  presi, ma non sappiamo quanto ne resta: controlla se bastano», e la riga resta com'è con scritto
  «Controlla se basta» e il pulsante «Basta così». Risposto una volta, torna solo se c'è più da cucinare o
  se nella dispensa della lista ce n'è meno.
  Limite: un secondo pasto senza quantità, dopo la risposta sul primo, non lo fa tornare.
- **Spuntare vuol dire aver comprato quello che la lista chiedeva**, non la confezione intera: il resto
  del pacco conta solo quando entra in dispensa, dove si scrive quanto si è preso davvero.
- **Un pasto passato tolto dalla lista o dal calendario vale come non cucinato**: quello che era per lui
  risulta ancora in casa. Limite: se invece l'avevi mangiato, la lista chiede troppo poco.
- **Un acquisto messo in un'altra dispensa conta per la quantità registrata**, anche se lì poi l'hai
  buttato o corretto: la lista guarda dentro una dispensa sola, la sua. Limite: in quel caso chiede troppo
  poco; si rimedia con una riga a mano.
- **«Da integrare» se ne va** quando non manca più niente, e l'anteprima lo dice («Già presi, non c'è più
  niente da integrare»). La riga torna «in dispensa», così lo stesso acquisto non si propone due volte.

Una riga comprata che la dispensa ora copre resta tra quelle prese, invece di passare in «già acquistato,
non più necessario». Quando c'è «da integrare», «Aggiungi gli acquisti» propone solo l'integrazione se il
resto è già in una dispensa, altrimenti tutte e due.

**Le liste di sempre**

- Una lista dal calendario può restare senza ricette; le altre ne hanno sempre almeno una. Le ricette
  aggiunte a mano restano al massimo 10, i pasti si contano a parte.
- Una pagina aperta da prima, che non manda il pasto di ogni ricetta, si ricollega dalla revisione.
- «Copia» e «Porta in casa» lasciano indietro il legame con il calendario, i pasti e «Non nella spesa»:
  altrimenti la casa leggerebbe le voci del calendario personale.
- «Non nella spesa» non entra in «Copia testo»: è un promemoria, non una cosa da comprare.

**La pagina.** «Fai la spesa» è l'azione principale del calendario: a destra sotto la settimana sul
desktop, fissa sopra la barra in basso sul telefono; con un pannello aperto diventa un contorno, così
l'azione zucca resta una. La finestra non chiede il nome («Spesa di sabato», si cambia nella lista). I
giorni portano il numero solo quando due hanno lo stesso nome.

**Tornare alla versione precedente, e poi avanti.** La migrazione aggiunge soltanto, e i campi nuovi delle
risposte sono facoltativi. La versione vecchia però può riscrivere una lista senza le colonne che non
conosce:

- **se la ricalcola**, le ricette perdono il pasto. Questa versione segna `by_hand` sulle ricette aggiunte a
  mano, quindi riconosce quelle rimaste senza. Ritrova il pasto da sola quando il modo è uno solo: stessa
  ricetta e stesse persone, oppure una ricetta e un pasto soli. Altrimenti lo chiede, e fino alla risposta
  non aggiunge niente. Una ricetta che nessun pasto usa più resta in lista come aggiunta a mano, e la
  lista lo dice una volta. Una nuova «Fai la spesa» guarda anche i pasti ritrovati nelle altre liste;
  se non è sicura, li lascia fuori e scrive «forse è già in…» (si rimette da «Scegli i pasti»). Limite: finché
  la lista non viene riscritta da questa versione, i suoi pasti non risultano «In lista» nel calendario;
  e un pasto spostato fuori dai giorni della lista proprio in quel mentre non si ritrova: una nuova «Fai la
  spesa» lo prende senza il «forse è già in…»;
- **se la porta in una casa**, restano il calendario personale e «Non nella spesa». Una lista vale come
  «dal calendario» solo se il padrone è lo stesso: altrimenti si legge, si ricalcola e si aggiungono pasti
  come a una lista senza calendario, e alla prima scrittura i resti si cancellano.

**Due cose insieme.** I pasti si bloccano prima delle ricette della lista e in ordine di id, come quando la
pulizia notturna li elimina per sempre. Anche «Fai la spesa» ricontrolla la versione della dispensa mentre scrive, e se è cambiata
risponde 409. La chiave della richiesta resta la stessa finché la richiesta è la stessa: ripremere dopo una
risposta persa non fa una seconda lista, e due richieste uguali nello stesso istante ne fanno una sola.
Una spunta che sta arrivando si aspetta: la riga appena presa non si riscrive come se fosse da comprare.

**Chi se ne va.** Una lista personale se ne va con l'account; quella di una casa resta, senza i nomi, i
pasti del calendario personale e le ricette private di chi è uscito. I collegamenti nuovi (il calendario
della lista, il pasto di ogni ricetta) aspettano la fine della cancellazione come gli altri: vedi
«Cancellare l'account: i controlli tra tabelle aspettano la fine».

## Il modulo della ricetta come un foglio (22/12/2026)

Richiesta della proprietaria, 22/12/2026, guardando «Controlla e salva» online: «anche qui, una serie
di cose difficili da capire, molto brutta la ui di inserimento». Vale per «Nuova ricetta», «Modifica la
ricetta» e «Controlla e salva». La regola di stile è in `docs/design.md`, «Il foglio». Contratti, API e
quello che si salva non cambiano. I dettagli sono **decisi su delega della proprietaria, 22/12/2026, si
può cambiare**:

- **Ordine**: titolo, ingredienti (con «Dosi per» subito sotto il titolo), procedimento, quanto ci
  vuole, che piatto è, «Altri dettagli» (descrizione, difficoltà, occasioni, caratteristiche), azioni.
  Le otto categorie si vedono tutte. Invio nel titolo porta al primo ingrediente.
- **Dosi**: − e + sulle persone; da vuoto, + parte da 4. Quello che non si riconosce resta com'è scritto.
  Dal 24/12/2026 persone, pezzi e peso si scelgono: vedi «Le dosi: persone, pezzi o peso».
- **Righe**: ce n'è sempre una vuota in fondo, quindi «Aggiungi ingrediente» e «Aggiungi passaggio» non
  servono. Sposta su, sposta giù, inizia una parte da qui e togli stanno in un «⋯» per riga (con il menu
  la protezione dal doppio tocco non serve più); Alt con le frecce, Invio, Backspace e incolla restano.
- **Parti**: «Dividi in parti» crea una riga titolo, che nel modulo si vede senza i due punti; si salva
  come prima («Per la crema:»), quindi le ricette di prima si riaprono uguali. Backspace non unisce mai
  una parte a un ingrediente. «Per la crema:» scritto a mano diventa una parte appena si esce dalla riga.
  Un elenco incollato nel nome di una parte arriva intero: il nome si ferma alla sua lunghezza massima e
  quello che avanza va su una riga sua.
- **Come l'abbiamo letto** si dice solo quando c'è da guardare: «letto come sale fino» se l'alimento non è
  quello scritto, «Quale pepe?», «non riconosciuto» (che va bene lo stesso), la quantità se è diversa da
  quella scritta («letto 800 g», «quantità non letta») o se la misura non è stata capita («5 dag di
  burro»: «letto 5 pezzi»). Una riga letta com'è scritta non dice niente: la spunta da sola non si capiva.
  Le etichette «facoltativo» e «alternativa» non ci sono più: lo dice già il testo.
- **Tempi**: niente casella «Le fasi sono una dopo l'altra». Se «In tutto» è vuoto e ci sono la
  preparazione e almeno un'altra fase, il modulo chiede «In tutto fanno 25 minuti?» e lo scrive solo con
  il sì. Dopo il sì il totale segue le sue fasi finché restano quelle; con una fase in più o in meno si
  richiede. `totalIsDerived` («stimato») vale solo con tutte e tre le fasi note, come prima: con una
  sconosciuta il totale è quello che hai confermato tu. Una ricetta salvata con un totale calcolato si
  riapre e si risalva identica.
- **Controlla e salva** comincia dal titolo della ricetta. Subito sotto c'è quello che c'è da controllare:
  ogni avviso intero, una volta sola, con un pulsante che porta al primo campo da sistemare; accanto al
  campo restano poche parole («Mancano i tempi.»), che spariscono quando lo hai sistemato (gli ingredienti
  e i passaggi già letti restano da confrontare). Le note che non chiedono niente stanno chiuse in «Come
  l'abbiamo letta». Poi una riga che si apre, «Da TikTok · …», con l'originale, la didascalia e il video:
  la didascalia non è più aperta dall'inizio (lo era dal 20/12/2026), ma basta un tocco; se il video
  aspetta una risposta la riga è già aperta.
- **Azioni** in una barra ferma in basso. Dopo un rifiuto il fuoco va al primo campo da correggere, o
  alla categoria che manca. «Salva la bozza per dopo» è «Salva per dopo»; che la ricetta la leggono tutti
  lo dice una riga, con il resto a richiesta.
- **Uscire con modifiche non salvate** chiede conferma, in tutte e tre le pagine: un link, «indietro», la
  scheda chiusa. Mai dopo un salvataggio riuscito; dopo «Salva per dopo» contano solo le modifiche nuove.
  Nemmeno dopo «Non la voglio»: le modifiche sono nella bozza scartata, e «Annulla» le ridà.
- **«Non la voglio»** è la terza azione della barra, solo parole: in fondo alla riga, o sotto i due
  pulsanti sul telefono.
- **Invio** nelle persone e nei minuti passa al campo dopo, come nel titolo: salva solo il pulsante.
- **Gli errori** del server spariscono quando si cambia il loro campo, e «Da controllare (N)» scende.
- **Titolo della ricetta**: un campo con la sua etichetta e il bordo. Il titolo della pagina resta il più
  grande, e in modifica non ripete il nome della ricetta.

## Le dosi: persone, pezzi o peso (24/12/2026)

La proprietaria, guardando «per − 32 + persone Pezzi o peso»: «non posso selezionare persone pezzi, o
peso?». Le parole colorate accanto al campo non sembravano una scelta. **Deciso su delega della
proprietaria, 24/12/2026, si può cambiare**:

- **«Dosi per»** è un selettore a segmenti: Persone, Pezzi, Peso, Altro. Persone ha − e +; Pezzi ha
  − e + e cosa sono («biscotti»); Peso ha il numero e g o kg. Sta sotto «Ingredienti», non più accanto:
  parte da sinistra, così la scelta non si sposta quando cambia quello che ha di fianco.
- **«Altro»** è per quello che non è un numero: «una teglia», «4-6 persone», «1 kg di pane». Prima si
  scriveva nel testo libero; senza, non ci sarebbe più stato un posto dove scriverlo.
- **La ricetta tiene ancora un testo solo**: contratti e database non cambiano. Un testo già scritto si
  apre sotto la scelta che lo mostra intero, altrimenti sotto «Altro», e finché non lo si tocca si
  salva identico. Ogni scelta tiene quello che ci si è scritto mentre si va avanti e indietro, ma si
  salva solo quella accesa.
- **Un numero di pezzi senza nome** si salva «12 pezzi»: «12» da solo vorrebbe dire dodici persone.
- **Cambiare g in kg non converte il numero**: chi lo fa sta correggendo l'unità. «1.500» vale
  millecinquecento, e il campo lo dice.
- **Pezzi con l'accento** («12 bignè», «6 crêpes») ora si riconoscono, anche nelle ricette importate.

## Un numero da solo non sono persone (24/12/2026)

Certi siti scrivono la resa con un numero e basta. «Polpette di carne» con «32» era salvata per 32
persone: dosi, costo a testa, lista e calendario venivano divisi per dieci. **Deciso su delega della
proprietaria, 24/12/2026, si può cambiare**:

- **Fino a 12 un numero da solo resta persone, sopra no** (`MOST_PEOPLE_UNSAID`). Chi scrive solo «4»
  o «8» intende persone, e una ricetta di casa di rado passa una tavolata da dodici; «24» o «32» da
  soli sono quasi sempre polpette o biscotti. Sopra il limite la resa è sconosciuta e il testo della
  fonte resta com'è. «20 persone» non cambia: lo dice.
- **Non si indovina «pezzi».** Nell'importazione vince la resa che dice cosa conta («6», «6 pezzi» →
  pezzi); se c'è solo il numero, si guarda se il titolo o la descrizione dicono lo stesso numero con
  «persone» o «pezzi». In quel caso la bozza lo usa e chiede di controllare; altrimenti chiede «sono
  persone o pezzi?». Ingredienti e passaggi non si guardano: lì i numeri parlano d'altro.
- **Nel modulo** il numero si apre sotto «Altro», e un tocco su Persone, Pezzi o Peso lo porta di là.
  Senza toccare niente il testo non cambia.
- **Nella pagina e nelle schede** si legge «32, senza unità». La pagina spiega che le dosi restano
  quelle scritte, e chi può modificare la ricetta ha il pulsante «Scegli persone o pezzi».
- **Resa sconosciuta vuol dire dosi originali, ovunque.** Se una lista, una stanza o una pagina aperta
  chiede ancora «per 4» di una ricetta così, il server risponde con le dosi scritte e senza persone;
  prima rifiutava la richiesta.
- **Le ricette già salvate** le corregge l'avvio (`clearGuessedPeople`, accanto ai numeri delle foto),
  non una migrazione SQL: usa la stessa regola del codice, senza una copia in SQL, e si può ripetere,
  quindi prende anche quello che scrivesse una versione vecchia dell'app dopo un ritorno indietro.
  Toglie anche le persone chieste a quelle ricette nelle liste e nelle stanze, perché la versione
  vecchia darebbe errore, e aggiorna le bozze da controllare. È reversibile per le ricette: il testo
  resta. Le persone tolte da liste e stanze invece non si recuperano.
- **Non cambiano da soli**: le righe delle liste già fatte (cambiano con «Ricalcola», dopo
  l'anteprima), i pasti in calendario con le loro persone, lo storico e i preventivi salvati. Una
  stanza che sta votando può mostrare il nuovo totale da confermare.
- **«Già importata» vale ancora**: l'impronta della pagina usa la lettura di prima, congelata in
  `yieldInHash`, altrimenti ogni ricetta con un numero da solo sembrerebbe cambiata alla fonte.

## Interfaccia: bordi, tendine e righe uguali in tutto il sito (22/12/2026)

Richiesta della proprietaria, 22/12/2026: su «Boh, casa» la riga della casa era più stretta del
riquadro sotto, la tendina aveva il triangolo del browser e «Gestisci tu» sembrava un pulsante.
Sistemata la pagina e cercati gli stessi errori nelle altre. Le regole sono in `docs/design.md`,
«Impaginazione».

- **Tre componenti al posto di copie**: `Disclosure`, `LinkRow`, `OpenInPlace` in `components/ui/`.
- **Schede delle ricette**: tempo, difficoltà e resa su una riga sola a ogni larghezza («40 min ·
  Facile · 4 persone»), come già sul telefono. Le etichette restano per i lettori di schermo.
- **«Boh, scegli tu»** dice «16 h 45 min in tutto», non «1005 minuti totali».
- **Dispensa**: la matita sta accanto al nome e le azioni in una riga sotto. Dopo «Togli dalla
  dispensa» il fuoco va ancora alla prima azione della riga vicina. «Elimina dispensa» è l'ultima.
- **Lista**: «Gestisci lista» è un pulsante come gli altri e apre un pannello sotto la fila.
- **Ruota**: la nota sotto «Non lo so, riempila tu» è più corta; dice ancora che le idee vengono
  dai tuoi gusti e che mancano quelle che non mangi.
- **Restano com'erano** calendario, `ScopePicker` e la pagina che importa: ci lavora altro codice in
  parallelo. In «Controlla e salva» la riga della fonte usa la tendina comune.

## Interfaccia: le azioni della ricetta e lo storico (22/12/2026)

Deciso su delega della proprietaria, 22/12/2026: ha visto il disegno e non ha obiettato. Si può
cambiare. Le regole che valgono anche altrove sono in `docs/design.md`, «Impaginazione» e «Controlli che tornano».

**Ricetta.** Prima: due domande sempre aperte e quattro pulsanti larghi uno sotto l'altro.

- «Cucina passo passo» è largo e in zucca. Sotto, uguali e affiancati, «In lista» e «In calendario»:
  ognuno apriva il suo riquadro lì sotto (dal 24/12/2026 una finestra sopra la pagina: «La ricetta: «In lista» e «In
  calendario» in una finestra»). Niente icona davanti, così a 320 px le parole stanno su una riga.
- «In lista» chiede «Per chi» (solo a chi ha una casa) e «Dove» (solo se c'è una lista aperta), con le
  liste dalla più recente: poche e con nomi corti sono segmenti, altrimenti la tendina le mostra
  tutte. Cambiando «Per chi» si torna a «Lista nuova», perché le liste sono altre.
- Un solo pulsante: «Crea la lista» o «Aggiungi a «Spesa di sabato»». Aggiungere passa ancora dalla
  pagina della lista, dove si vedono le porzioni e le altre ricette.
- La spunta «Anche burro, da ricomprare» c'è solo se c'è qualcosa e solo per una lista nuova: a una
  lista che esiste già non si aggiungono, come prima. Senza articolo, perché i nomi degli
  alimenti non hanno il genere.
- Riprovare la stessa richiesta non crea due liste, come prima; se nel frattempo cambi una risposta è
  una richiesta nuova, con la sua chiave.
- Finché non si sa quali case e quali liste ci sono, «In lista» lo dice e non crea niente: altrimenti
  la lista sarebbe tua invece che della casa scelta l'ultima volta. Se le liste non si leggono lo dice,
  con «Riprova», e se ne può fare comunque una nuova; se non si leggono le case, no.
- L'errore di una richiesta sparisce quando si cambia una risposta: parlava di quella di prima.
- Sul telefono le domande e i pulsanti di «In lista» e «In calendario» sono larghi quanto la finestra.
- Su desktop le azioni stanno nella colonna di sempre, larghe al massimo 36rem.

**Storico.** Prima: una scheda per volta, con la data ripetuta e sei pulsanti.

- Un riquadro per giorno, nella colonna di lettura; il giorno (quello di Roma) è il titolo. L'elenco
  si raggruppa intero: l'API dà le ultime 200 volte e non ha pagine, quindi un giorno non può
  ripetere il titolo. Con le pagine basterà raggruppare tutte quelle caricate, non una alla volta.
- Ogni riga: disegno o foto piccola, nome che porta alla ricetta, «Per 2», nota, e un «⋯» con
  «Rifalla», «Aggiungi una nota» o «Modifica la nota», «Togli» (con la conferma di prima).
- Il giudizio è a segmenti, con la spunta su quello scelto; premuto di nuovo si toglie, come prima.
- «Dispensa non toccata» non c'è più: è il caso normale, non chiede niente e si leggeva come un
  errore. Resta «Tolto dalla dispensa «Casa»: …» quando qualcosa è stato tolto davvero.
- L'avviso su allergie e dieta («Contiene: …», «Da controllare») sta nella riga, come prima nella
  scheda: «Rifalla» porta dritto in cucina, senza passare dalla pagina della ricetta.
- «Modifica la nota» con la nota già aperta riporta solo il fuoco nel campo: la bozza resta.
- Dopo «Togli» il fuoco va alla riga che ne prende il posto, o al titolo della pagina se era l'ultima.

## Scritture che si incrociano (22/12/2026, issue #127)

Una persona cancellava l'account mentre un'altra sceglieva la cena in casa: Postgres ne fermava una e
chi scriveva leggeva «Qualcosa è andato storto». Lo stesso tra «Applica» e «Aggiungi gli acquisti»
sulla stessa dispensa. Deciso su delega della proprietaria, 22/12/2026, si può cambiare:

- **Prima l'ordine, poi il riprovare.** Casa, calendario, dispensa, stanza, lista, ricetta, righe,
  persona, uguale per tutti (`algoritmi/condivisione.md` A.4): chi segue lo stesso ordine si aspetta e non si
  incrocia. Riprovare copre quello che l'ordine non prevede.
- **Si riprova solo se Postgres ha annullato tutto** (`40P01`, `40001`), fino a tre volte in tutto. Una
  connessione caduta no: la scrittura potrebbe essere già passata.
- **Dove**: calendario, opzioni, commenti, tavola, liste, dispense, scorte, «Ho cucinato», case ed
  eliminazione di una ricetta. Quest'ultima all'inizio era fuori, ma provandola con richieste vere si
  incrociava con «Proponi un'alternativa» e con «Applica». Restano fuori le stanze, le importazioni e
  il resto delle ricette; l'unione degli alimenti riprovava già per conto suo.
- **Una ricetta eliminata mentre qualcuno la usa** conta come eliminata un attimo prima. Metterla su un
  pasto o tra le opzioni risponde che non c'è; «Scegli questa» e «Riproponi» dicono «Questa ricetta non
  si può più scegliere.»; una lista la tiene con il solo titolo; un voto che si chiude passa all'opzione
  dopo. Chi elimina non riceve errori: al massimo aspetta un momento.
- **Chi viene tolto dalla casa mentre la sua scrittura aspetta** riceve 404 e non scrive niente.
- **Cancellare l'account aspetta** chi sta scrivendo nelle sue case, e per quel momento le tiene ferme.
  In cambio nessuno perde una scrittura.
- **Una richiesta conta una volta sola** nei limiti di frequenza, anche se la transazione si rifà.
- **La spunta di una stanza** resta com'era. Nessuna migrazione.

## Calendario: scheda, testata e settimana (22/12/2026, issue #29)

La proprietaria ha guardato il calendario online e ha chiesto tre cose:

> però questa ui è molto brutta... vedi come sono tutti i cambi, e poi tutto dovrebbe essere
> chiudibile nella sua card, e poi i pulsanti settimana giorno pure sono brutti

> anche qui, "gestisci la casa" lì non ha minimamente senso in quella posizione

> anche la griglia della settimana è difficile da guardare

Il disegno è in `docs/design.md` («Impaginazione» e «Controlli che tornano») e in
[`algoritmi/calendario-giornaliero.md`](algoritmi/calendario-giornaliero.md) §3.3, §4.4 e §4.5. Con la
scheda arriva anche il passo D: il filo dei commenti dentro la scheda del giorno. Nessuna migrazione.

Chiesto da lei: righe richiudibili nella scheda, un selettore solo per Settimana | Giorno, interruttori al
posto di frasi e pulsanti per le presenze, «Gestisci la casa» fuori dalla fila dei selettori, una settimana
in cui si vedono i piatti.

Le scelte di dettaglio, **decise da noi, si possono cambiare**:

- **«Gestisci la casa» sparisce da Dispensa e Liste**: lì non c'è una frase sulla casa a cui attaccarlo, e
  «Casa» è già nel menu. Nel calendario chiude la frase sotto il titolo.
- **«Porzioni», non «persone», per un pasto già in calendario**: accanto a «2 a tavola», «5 persone»
  sembrava contare qualcun altro. Il pannello per aggiungere una ricetta dice ancora «Persone».
- **Porzioni e testi si salvano da soli, ognuno col suo «Salva»**, che c'è solo quando serve; prima un
  «Salva» unico era sempre in fondo alla scheda. Gli interruttori valgono subito.
- **L'ultimo commento nel riassunto** viaggia con il pasto (`Meal.comments.last`, facoltativo), tagliato a
  80 caratteri e solo per chi può leggere il filo; la pagina non chiede i commenti di ogni pasto. Il filo
  si apre sui dieci più recenti e sui nuovi, con «Mostra tutti i commenti (N)».
- **I giorni passati non hanno il «+» nella settimana**, come nel mockup. Si possono ancora riempire entro
  la finestra di scrittura dalla vista Giorno; una settimana tutta passata lo dice.
- **In settimana niente segnaposto per le foto che mancano**, nel giorno sì: lì la scheda è una sola per
  volta, qui sarebbero venti disegni.
- **Il bordo tratteggiato** ora vuol dire solo «Da decidere». Un pasto di casa in «Mie» si riconosce
  dall'icona e dal nome della casa.
- **«In lista»** sulla tessera non dice più quale lista: il nome intero è nel pannello e nel nome
  accessibile.
- **«Mostra colazione, merenda e dolce»** vale per tutta la settimana anche sul telefono, dove prima si
  apriva un giorno alla volta, e diventa «Nascondi …». Sotto, se nella settimana ci sono giorni passati,
  una riga dice che lì si aggiunge aprendo il giorno.

Dopo una revisione indipendente, lo stesso giorno:

- **Spegnere «Come chi è a tavola» con un numero non salvato salva quel numero**: spegnere vuol dire «le
  scelgo io», e il numero scelto è lì. Accenderlo, invece, lo butta via.
- **«Vedi» verso un altro giorno o un'altra settimana** passa dall'indirizzo: `&pasto=<id>`, più
  `&commenti=1` per aprire la riga dei commenti. Resta nella vista in cui si è (Giorno o Settimana), e la
  pagina toglie i due segni appena ha aperto il pasto.
- **L'ultimo commento non entra nelle risposte conservate** per le richieste ripetute
  (`idempotency_records`, 24 ore): è testo di un'altra persona, e deve sparire quando lei lo elimina.
  Quelle risposte (ospite, opzione, opzione riportata, alternativa) non hanno `comments.last`.
- **«Opzioni», non «proposte»**, per un pasto da decidere: è la parola di
  [`algoritmi/calendario-proposte.md`](algoritmi/calendario-proposte.md). «Proposte per questo posto»
  resta per le ricette scelte dal motore.
- **La frase sotto «Boh, calendario» in «Mie»** torna a dire che lo vedi solo tu e, se hai una casa, dove
  si cambiano i pasti di casa.

Secondo giro, lo stesso giorno, guardando le schermate della prima versione: la griglia e il giorno su
desktop non andavano ancora. Scelte **prese su delega della proprietaria (22/12/2026), si possono
cambiare**; dove contraddicono i punti sopra, valgono queste:

- **Su desktop il pannello è un cassetto sopra la pagina**, a destra, largo 400 px: velo leggero, si
  chiude con Esc, «Chiudi» o un clic fuori, e il fuoco torna alla tessera. Prima stringeva la griglia
  fino a spezzare i titoli; ora la griglia è la stessa, aperto o chiuso. Il prezzo: per passare da un
  pasto all'altro prima si chiude.
- **Tessere**: titolo di tre righe al massimo, poi i puntini, senza trattini; il titolo intero è nel nome
  accessibile e nel cassetto. Foto bassa e uguale per tutte. «nota» e «2 commenti» scritti, non solo
  un'icona.
- **Un posto vuoto della griglia è un «+» tenue senza fondo**: il riquadro c'è solo con il puntatore o il
  fuoco. Sotto un pasto non c'è più un secondo «+»: «Aggiungi un altro pasto» sta nel suo pannello.
- **Telefono, settimana: un solo «Aggiungi» per giorno**, accanto al nome. Il posto si sceglie in cima al
  modulo, con tutti e cinque i posti (tranne quelli pieni) e già scelto il primo vuoto tra quelli che la
  settimana mostra. Per questo lì non serve più «Mostra colazione, merenda e dolce». Un giorno vuoto è una
  riga sola.
- **Giorno: una colonna sola a ogni larghezza**, nell'ordine della giornata. Da 600 px la foto sta a
  sinistra (fino a 320 per 240 px circa) e tutto il resto, righe comprese, a destra. Sul telefono la foto
  grande resta.
- **Senza foto niente segnaposto, neanche nel giorno**: la scheda è il suo testo.
- **Testata**: due mesi si scrivono corti («28 dic 2026 – 3 gen 2027»), così la data sta su una riga; «Fai
  la spesa» su desktop è sulla riga di Settimana | Giorno; sul telefono la frase sotto il titolo è una riga
  e il ritorno a questa settimana dice «Oggi», accanto alle frecce. Il nome lungo di una casa finisce con i
  puntini dentro il suo pulsante, anche in Dispensa e Liste.

Terzo giro, lo stesso giorno, unendo `main` con le tendine comuni (#131); sempre su delega:

- **Chiudere il pannello non perde le parole scritte.** Commento, modifica di un proprio commento, nota e
  voce libera restano per pasto finché la pagina del calendario è aperta, comunque la si chiuda; riaprendo,
  la riga dice «da salvare». Niente finestra di conferma: chiederebbe a ogni clic fuori una cosa che si può
  semplicemente non perdere. Niente nel browser: uscendo dalla pagina o dall'account le bozze spariscono.
- **Ospite, spostamento, porzioni e il modulo «Aggiungi» no**: si rifanno in un attimo.
- **«Opzioni scartate» usa `Disclosure`.** Le righe di un pasto restano `MealRow`; il perché è in
  `docs/design.md`.
- **«Mostra colazione, merenda e dolce» ha il colore di ciò che si preme e una freccia**: grigio sembrava
  una frase, e la proprietaria se n'era già lamentata.
- **In «Mie» il piatto viene prima della casa**: il nome della casa sta sotto, su una riga, con i puntini;
  intero è nel nome accessibile.
- **«0 a tavola» non si scrive accanto alle porzioni**: lo dice già la riga «A tavola», «nessuno».
- **La riga «Commenti» aperta non ripete l'ultimo commento**, che è subito sotto.
- **Una bozza ricorda da che parole è partita.** Tornata a quelle, non è più una bozza e il campo segue il
  pasto; si salvano solo i campi cambiati davvero. Se intanto la nota o la voce libera è cambiata, una riga
  accanto al campo dice com'è adesso: salvare la sostituisce, ma sapendolo. Le porzioni no: quelle di adesso
  sono già scritte in testa al pannello.
- **Una risposta che arriva tardi non tocca il pannello di un altro pasto**: non lo chiude, non gli prende il
  fuoco e non ci scrive dentro. L'esito si legge sulla pagina, a pannello chiuso.
- **Cambiare settimana, giorno o vista chiude il pannello**, anche con «indietro» del browser.
- **Lo scorrimento dietro al pannello si ferma con una regola di `base.css`** (`data-scroll-lock` su `html`),
  non con `usePreventScroll` di React Aria: su iOS quello aggiunge uno `<style>` che la CSP rifiuta.

## Lista: una spunta vale per la quantità che si vedeva (22/12/2026, issue #130)

Una pagina rimasta indietro mostrava «200 g di spaghetti», la lista intanto era passata a 800 g, e la
spunta contava come 800 g comprati: nessun ricalcolo chiedeva più i 600 che mancavano. Deciso su delega
della proprietaria, 22/12/2026, si può cambiare:

- **La spunta non si salva e la pagina lo dice nella riga**, sotto il nome: «Era 200 g, adesso sono
  800 g: spunta non salvata.», con «Spunta di nuovo» (vale per la quantità nuova) e «Va bene». La lista
  si rilegge, le altre spunte e quelle in coda restano.
  L'issue proponeva altro: tenere la spunta per i 200 g visti e mostrare «da integrare: 600 g». Qui il
  server dovrebbe fidarsi di una quantità mandata dalla pagina e scriverla al posto della sua; la frase
  chiede un tocco in più, ma chi è al supermercato sa subito che ne serve altra.
- **Conta quello che resta da comprare**, di più o di meno, la parte «q.b.» e le parole scritte a mano,
  con la tolleranza degli arrotondamenti. Non la versione della riga: una nota, un reparto o un prezzo
  cambiati non fermano una spunta.
- **Togliere una spunta non si rifiuta mai**, e una spunta che c'è già risponde «fatto»: non cambia
  niente.
- **Durante un aggiornamento del sito** (`seen` è facoltativo): una pagina vecchia non lo manda e la sua
  spunta vale per la riga com'è, come prima, finché non si ricarica; un server vecchio ignora il campo di
  una pagina nuova. Per le pagine vecchie l'errore dell'issue resta quindi possibile fino al
  ricaricamento.
- **L'avviso sta dove c'è il dito, non in cima.** La prova nel browser, con 20 righe a 390 px, lo
  trovava circa 1.800 px più su: sembrava che la spunta non funzionasse. Ora ce n'è uno per riga, nella
  lista e nella stanza, anche per le spunte cambiate da altri mentre non c'era rete. La riga resta
  ferma, scendono quelle sotto; lo legge anche chi usa uno screen reader, e dopo un tasto il focus va
  alla casella della riga.
- **Una riga che non c'è più lo dice al suo posto**, finché non si tocca «Va bene»: ««Spaghetti» non è
  più nella lista», e «è già in dispensa» quando la lista riletta lo dice («a disposizione» nella
  stanza, come il resto di quella pagina). Solo il nome che era già sullo schermo; di una riga in coda da
  prima di un ricaricamento il nome non si sa, e non si inventa. Se è sparita tutta la lista, come prima.
- **L'avviso si deve vedere**: se la riga è sullo schermo e l'avviso finirebbe sotto il bordo o dietro la
  barra in basso, la pagina scorre quel tanto. Se la riga non è in vista tra le due barre, o se la quantità
  cambia ancora dopo, la pagina resta ferma.
- **Anche gli altri errori stanno nella riga** («Spunta non salvata.» e il motivo), non più in cima. In una
  stanza chiusa le caselle sono spente (`aria-disabled`: chi ci sta sopra con la tastiera non perde il
  posto) e la pagina dice che la lista si può solo leggere e copiare.
- **Si dice una volta sola**: chi ha cambiato la spunta si sa solo dopo aver riletto la lista, quindi
  l'avviso aspetta quella lettura.
- **Dopo «Va bene» su una riga sparita** il focus va alla riga più vicina, non al titolo del reparto o della
  pagina: con un reparto lungo il titolo è molto più su, e la pagina saltava.
- **Più tocchi veloci su una riga vecchia**: dopo il rifiuto parte subito l'ultima scelta, senza i 5
  secondi del nuovo tentativo.
- **La spunta blocca la riga mentre la guarda**: se un ricalcolo la sta riscrivendo aspetta e confronta
  con la quantità nuova. Nessuna migrazione.

## Interfaccia: la dispensa (22/12/2026)

Deciso su delega della proprietaria, 22/12/2026, si può cambiare. La regola è in `docs/design.md`, «La
dispensa». Sostituisce, dell'interfaccia del 18/12/2026 («La dispensa: prima cosa hai, poi la lista»), il
riquadro «Cosa hai in casa?» con le basi a destra; poi la fila di azioni della #131 e, delle voci sul frigo,
il posto di «Da ricomprare» e «In scadenza». Nessun cambio a API o database.

- **Prima**: sopra la lista c'erano un riquadro grande per aggiungere, le basi, «In scadenza» e «Da
  ricomprare»; ogni cosa aveva quattro o cinque pulsanti, e chi scadeva compariva due volte.
- **Ora**: un campo solo, «Da usare presto», «Tutto il resto», e le altre cose in tendine chiuse in fondo.
- **Una cosa sta in una lista sola.** «Da usare presto» usa la regola delle date che c'era già (scaduto o
  entro tre giorni, `classifyExpiry`): non è un elenco in più.
- **«Finito» si annulla, non si conferma.** «Annulla» rimette tutto com'era (quantità, posto, date,
  confezione, nota) con la correzione di frigo.md §4.3: nella storia restano sia «Finito» sia la correzione.
  Vale per l'ultima cosa segnata, finché si resta nella pagina e nessun altro la cambia; dopo si corregge da
  «Finiti».
- **Niente «Annulla» se la cosa era già cambiata** quando si è premuto «Finito»: in una casa la pagina può
  essere indietro di 15 secondi, e «com'era» sul mio schermo cancellerebbe la modifica di un altro. Si capisce
  dalla versione: «Finito» la aumenta di uno esatto. La riga lo dice e rimanda a «Finiti».
- **Quello che si scrive in una riga non si perde** aprendone un'altra, o passando da «Correggi» a «Buttato» e
  ritorno: resta finché si salva, si annulla o si lascia la pagina. Esc e la matita chiudono senza buttarlo.
- **«Le basi» ci sono anche se «Da ricomprare» non si carica**: segnare quelle che hai non ne ha bisogno. Il
  resto della tendina dice l'errore, con «Riprova».
- **Anche «Buttato» tutto si annulla**, allo stesso modo: è lo stesso errore, con lo stesso rimedio. Buttarne
  una parte no: la riga resta lì e si corregge.
- **Aprendo una cosa scaduta si parte da «Ancora buono»**, che le altre non hanno (frigo.md §6.3).
- **«Scadeva ieri», non «scaduta ieri»**: del genere degli ingredienti non sappiamo niente.
- **Una data che manca si dice nel pannello, non in ogni riga** («Non segnata: non sappiamo quando scade»):
  ripetuta quaranta volte non direbbe più niente. La quantità che manca invece sta nella riga.
- **Una riga aperta resta dov'è** anche se un aggiornamento la sposterebbe nell'altra lista: chi sta scrivendo
  non perde le parole. Chiusa, va al suo posto e il fuoco la segue.
- **«Togli» delle basi sta con la soglia**, dietro la matita, e si chiama «Non tenere sempre».
- **«Niente di urgente da controllare»** (importazione) ha un bordo neutro: l'ambra resta a «Da controllare».

### Aprire «Boh, dispensa» (22/12/2026)

La proprietaria, sulla pagina online: «Questa pagina non si capisce molto, è un po' bruttina». C'erano due
pillole («Mie», il nome della casa) che non dicevano cosa fossero, una sola scheda chiamata «Casa» che era una
dispensa personale, e poi niente: per vedere del cibo serviva un altro tocco. Nessun cambio a API o database.

**Chiesto dalla proprietaria, 22/12/2026:**

- **Il selettore parla di chi è la dispensa** e ha l'aspetto di «Settimana | Giorno»: «La mia», «Casa Milano».
  Le stesse parole e lo stesso aspetto in Lista («Le mie») e Calendario («Il mio»), dove il comportamento non
  cambia. Prima erano pillole «Mie · Casa …».
- **Niente riga «La vedi solo tu»**, e «Nuova dispensa» è un pulsante a contorno con il più.
- **Pulsanti, non parole sottolineate**, in tutto il sito: «Non mi piacciono in generale i link sottolineati al
  posto dei pulsanti». Come sono i link dentro una frase lo dice «Link e pulsanti», sotto.

**Deciso su delega della proprietaria, 22/12/2026, si può cambiare:**

- **Niente pagina di mezzo.** `/dispense` apre l'ultima dispensa guardata in questo browser; se non c'è più,
  quella in uso per la spesa; poi la prima delle mie, poi la prima di una casa. L'ultima guardata si ricorda
  solo nel browser (`lastPantryId`); aprirne una non cambia mai quella in uso per la spesa. Se quella scelta
  così è stata eliminata altrove, se ne apre un'altra; un link diretto invece dice «Dispensa non trovata». Se le
  dispense di una casa non si riescono a leggere, quella aperta al loro posto non diventa l'ultima guardata.
- **Una casa che non risponde non nasconde il cibo**: la dispensa si apre appena arriva, e il selettore si
  completa dopo. Se è la dispensa a non rispondere, il selettore resta sopra l'errore.
- **Il pulsante «Dispensa di casa» apre la dispensa di quella casa** (`/dispense?casa=<id>`), o la pagina per
  crearla. Prima cambiava anche la scelta di Lista e Calendario; ora no.
- **Una casa senza dispensa è una voce del selettore** che porta a crearla, non un secondo pulsante.
- **«Nuova dispensa» chiede di chi è** solo a chi ha una casa, e parte da «Mia».
- **La prima dispensa si propone «Dispensa», non «Casa»**: accanto a una casa vera sembrava la sua.
- **«Per la spesa» sta sotto il cibo** e dice cosa fa davvero: idee, costi e nuove liste partono da quella
  dispensa, solo su quel dispositivo; le liste di una casa usano sempre le dispense della casa.
  **Dal 23/12/2026** (issue #33, «togliere «In uso per la spesa»») compare solo dove c'è da scegliere: sulla
  dispensa già in uso non c'è più né il blocco né l'etichetta. Sulle altre resta una frase con il pulsante.
- **Eliminata una dispensa se ne apre un'altra**, e la pagina dice quale non c'è più. Se era quella in uso per
  la spesa, nessuna prende il suo posto da sola. «Indietro» non torna alla pagina di quella eliminata.
- **Solo la prima dispensa in assoluto va in uso per la spesa da sola**, contando le mie e quelle delle case.
  Dalla seconda in poi, o se non si sa se ce ne sono altre, lo decide il pulsante «Usala per la spesa».
- **«Casa» davanti al nome di una casa** solo se il nome non dice già «casa», «casetta» o «casina»: «Casa
  Milano», ma «La nostra casa».

### Un acquisto che vale per più ingredienti (22/12/2026)

Una riga della lista può essere un prodotto solo per più ingredienti: «Uovo, tuorlo», una confezione di uova.
Quando si mettevano gli acquisti in dispensa quella riga non compariva, e niente diceva perché. Nessuna
migrazione: gli ingredienti coperti erano già scritti nella riga (`content.requirementIds`), anche nelle liste
vecchie.

**Deciso dalla proprietaria, 22/12/2026:**

- **La riga compare nel pannello** come le altre, e **la persona sceglie quale ingrediente va in dispensa**.
  «Uovo» è già scelto.

**Deciso su delega della proprietaria, 22/12/2026, si può cambiare:**

- **«Uovo» viene dal catalogo, non dal codice**: tuorlo e albume hanno `boughtAs: "uovo"` nei dati del
  catalogo. Se il legame manca, o porta a un ingrediente che la riga non copre, è scelto il primo in ordine
  alfabetico. Una riga «tuorlo, albume» propone quindi «albume», e «uovo» non si può scegliere.
- **Una riga per un ingrediente solo non cambia**: «tuorlo» da solo va in dispensa come tuorlo. (Dal 24/12/2026, se il
  prodotto sono uova, va in dispensa come uova: «Prodotti trovati da soli, anche al posto di quello che manca».)
- **Il server controlla la scelta**: solo un ingrediente della riga, altrimenti 422, anche se è di un altro o non
  esiste. Se la riga ne copre più di uno e la scelta manca, 422 con i nomi. Un ingrediente unito a un altro nel
  catalogo vale come quello rimasto.
- **La quantità proposta non dipende dalla scelta** e non si converte: 6 uova non diventano 6 tuorli da sole. La
  corregge la persona, o la lascia vuota se non la sa.
- **Se la confezione è entrata come uova, il ricalcolo non ne chiede un'altra per i tuorli**: la riga già
  comprata dice «controlla», anche se è entrata senza quantità o se il ricalcolo separa uova e tuorli. Se quelle
  in dispensa sono di meno per certo, dice quante ne mancano.
- **Un'integrazione già messa in dispensa non si chiede più**: se il ricalcolo dopo non sa quanto manca, la riga
  dice solo «controlla». Quella ancora da comprare resta.
- **Limiti noti**, quando il ricalcolo separa uova e tuorli e non sa della confezione (spuntata e mai messa in
  dispensa, o lista senza dispensa scelta): può chiedere di nuovo tutto, come fa per le righe normali. Chiede in
  più, mai in meno.
- **Se resta un solo ingrediente che si può aggiungere**, il pannello lo dice e non chiede. Un alimento privato
  di un altro membro della casa non è tra le scelte.
- **Se non sappiamo più quali ingredienti copre**, la riga resta nel pannello sotto «Da aggiungere a mano», con
  il motivo.
- **Sul telefono i campi del pannello sono larghi quanto la riga**, per tutte le righe.

## Link e pulsanti (22/12/2026)

La proprietaria: «Non mi piacciono in generale i link sottolineati al posto dei pulsanti» e «in giro per il
sito se riusciamo ad evitare i link sottolineati è meglio». La regola è in `docs/design.md`, «Link e
pulsanti»; qui il perché delle scelte, che si possono cambiare. Nessun cambio a API o database.

- **La regola sta in `base.css`, con `:where()`**: specificità zero, così un pulsante o una scheda non si
  sottolineano per sbaglio al passaggio del puntatore. Il peso 600 vale solo per i link senza classe, e nei
  titoli resta quello del titolo.
- **Un colore in più, `--link`.** Senza sottolineatura il colore conta, e `--primary` dal testo intorno si
  stacca poco: 1,7:1 nel tema scuro, 2,0:1 nel chiaro. `--link` è lo stesso viola, più scuro nel tema scuro e
  più chiaro nel chiaro: 3,1:1 e 3,3:1 dal testo, almeno 4,5:1 sulla pagina e sui riquadri
  (`contrast.test.ts`). Accanto al testo attenuato si ferma a 1,8:1 e 1,4:1: un colore che arrivi a 3:1 da lì
  non si leggerebbe più sullo sfondo. Lì il segno è il peso, più la sottolineatura con puntatore e tastiera.
- **Nel banner demo il link usa `--primary`**: sul fondo ambra `--link` non si legge abbastanza.
- **`quiet` ha un fondo tenue** al posto della sottolineatura. Un bordo l'avrebbe reso uguale a `secondary`,
  accanto al quale sta sempre.
- **Stessa larghezza, in un posto solo**: `fill-narrow` (un pulsante) e `fill-rows` (una fila) in `base.css`.
  Guardano la larghezza della colonna, non dello schermo, così valgono anche nelle schede strette del computer.
  Restano larghi quanto le parole i pulsanti dentro un avviso scritto come una frase e «Torna a…».
- **Restano link** le attribuzioni (fonte, autore, OpenStreetMap), l'elenco delle versioni di una ricetta e gli
  indirizzi delle pagine importate: sono riferimenti, non azioni.

## Chiavi AI personali per TikTok (22/12/2026, issue #36)

Decisione della proprietaria, parole sue: «PEr quanto riguarda i video di tiktok, io farei che serve
effettivamente una chiave di un ai, e noi nella ui scriviamo che dalle impostazioni devono inserire una chiave AI
per poter usare la modalitá tiktok. Se no, niente modalitá tiktok. E gli diamo un campo nelle impostazioni in cui
metterla... mica posso dargli la mia.»

Progetto e motivi in `docs/algoritmi/chiavi-ai.md`. Supera la decisione 12 di `import.md` e «AI facoltativa e
spenta» di «Import da TikTok», solo per TikTok: ogni altra fonte resta con `sendToAIAllowed: false`, GialloZafferano
per sempre. Le scelte qui sotto sono *decise su delega della proprietaria, 22/12/2026, si può cambiare*.

- **La chiave del server non esiste più**: `ANTHROPIC_API_KEY` non si legge. Nessuno paga per un altro.
- **È di un account**, non di un ospite né di una casa. Un solo fornitore per ora, Anthropic.
- **Cifrata nel database** con un segreto che nel database non c'è (`AI_KEYS_SECRET`). L'API ne mostra solo gli
  ultimi 4 caratteri. Se il segreto cambia, la si riscrive.
- **Senza `AI_KEYS_SECRET`** i link TikTok rispondono «non disponibile per ora» e il resto del sito funziona:
  questa versione si può pubblicare prima che il segreto ci sia.
- **Si prova prima di salvarla**, con una richiesta gratuita. Il credito non si può controllare gratis: se manca,
  lo dice la revisione al primo uso.
- **Senza chiave il server rifiuta il link** prima di aprirlo. Una ricetta già nel catalogo si apre comunque, se il
  link è quello intero del video; bozze e ricette che c'erano già restano come prima.
- **Modello `claude-haiku-5-5`** al posto di `claude-opus-5-5`: costa molto meno a chi paga. La qualità su
  didascalie vere non è stata misurata.
- **Se l'AI non ce la fa** resta la bozza a regole, e la revisione dice perché e cosa fare. Prima l'errore spariva.
- **Un numero dell'AI che non è nella didascalia si toglie**, e la riga lo dice.
- **La trascrizione del video all'AI: non in questo passo** (`chiavi-ai.md` §6).

## Prodotti caricati: l'alimento dal nome (22/12/2026, issue #28)

Un prodotto caricato senza `ingredientKey` trova da solo il suo alimento quando il nome è sicuro; gli altri
vanno in una revisione corta con le proposte. Progetto in `docs/algoritmi/prodotti.md`. Le scelte qui sotto sono
*decise su delega della proprietaria, 22/12/2026, si può cambiare*.

- **Precisione prima del recupero**: si abbina solo se tutto il nome, tolti marca, formato e una lista chiusa di
  parole innocue, è il nome di un solo alimento. L'abbinatore delle ricette qui propone soltanto.
- **Le marche sono un elenco di quelle ammesse, non di quelle vietate**: se il negozio non ne mostra, con il marchio normale di
  un'insegna, o con un produttore elencato per quel tipo di alimento, il nome può bastare. Una marca che non
  conosciamo è un dubbio (`brand_unknown`) con l'alimento già proposto. Una marca nota per altro non fa mai un
  frutto. Si abbina meno, e va bene: un dubbio si conferma una volta, un abbinamento sbagliato non si nota.
- **Marca non detta e nessuna marca sono due cose diverse**: senza il campo `brand` il nome non abbina mai da solo
  (`brand_missing`), con `brand: null`, «il negozio non ne mostra», sì. In una prova alla cieca di 238 nomi, togliere
  la marca portava gli abbinamenti da 88, tutti giusti, a 131 con circa 21 sbagliati. Un testo vuoto vale come
  campo assente; «Senza marca», «Generico», «N/D» e «-» come una marca che non conosciamo.
- **La differenza è una colonna, `products.no_brand`** (migrazione 0035): serve al giro notturno. Vale falso per i
  prodotti che ci sono già, quindi quelli senza marca contano come «non detta». La migrazione aggiunge soltanto, e la
  versione di prima continua a funzionare; per questo il database non vieta `no_brand` insieme a una marca, che
  quella versione potrebbe scrivere: chi legge guarda prima la marca.
- **Un carico senza `brand` cancella la marca di prima**, come già fa ogni campo facoltativo che manca. Tenerla
  vorrebbe dire abbinare un prodotto che ha cambiato marca. Le scelte di una persona o di chi carica restano.
- **Il peso conta anche a peso variabile**: carne cruda, salmone e trota da 200 g, roastbeef e petto di tacchino da 400 g,
  frutta e verdura da 50 g. Sotto è affettato, affumicato o semi. Chi compra davvero una fettina da 150 g la trova
  in revisione.
- **Anche la confezione deve essere plausibile** (`pack_size`), e frutta e verdura vogliono un segno che sono
  fresche.
- **La chiave di chi carica vince sempre**, anche su una scelta fatta nella pagina operatore: è la sola via per
  correggere un abbinamento da fuori. Il nome invece non cambia mai la scelta di qualcuno, né un «Nessuno di
  questi».
- **Una chiave che non conosciamo non si sostituisce con il nome**, neanche se il nome è sicuro: torna in
  `unmatched` con le proposte.
- **Chi ha deciso sta in `products.attributes.match`**, senza una colonna. Un abbinamento che non lo dice è di chi
  carica.
- **Un abbinamento automatico si può spostare o togliere da solo** quando il catalogo o le regole cambiano, a
  differenza delle righe delle ricette, che chiedono: nessuno l'aveva scelto, e un costo che manca è meglio di uno
  sbagliato.
- **Il giro notturno usa l'interruttore che c'è**, `CATALOG_RELINK`: con `count`, il default, i prodotti già salvati
  si contano e basta.
- **Nella pagina operatore solo i dubbi con una proposta**, non tutto quello che il catalogo non ha.
- **Un abbinamento automatico sbagliato si corregge dalla stessa pagina**, nella riga chiusa «Abbinati dal nome»
  sotto «Prodotti da abbinare»: chiusa perché di solito non serve. La correzione conta come scelta di una persona.
- **La fonte `ingest` resta in valutazione** (superato lo stesso giorno: «I prezzi caricati si vedono»). La precisione è provata solo su nomi scritti a mano: prima di
  accenderla serve un campione vero guardato a mano (`docs/sources.md#ingest`).

## «Boh, importa ricette» rifatta (22/12/2026, issue #36)

La proprietaria ha approvato il disegno della pagina: un campo solo in un blocco melanzana, «Scrivila tu» accanto,
«Da controllare» con le bozze di tutte le importazioni, poi le ultime 4 importate. Com'è fatta sta in
`docs/algoritmi/import.md` §4 e in `docs/design.md`. Supera «Hai tanti link?» (19/12/2026) e «Da finire»
(18/12/2026), che non ci sono più. Nessuna migrazione. Quello che il disegno non diceva è *deciso su delega della
proprietaria, 22/12/2026, si può cambiare*:

- **Il resoconto resta, ma solo dove serve.** Per tanti link, o per uno di cui non resta niente da controllare (già
  nel catalogo, già tua), sta tra il campo e l'elenco. Per un link normale parla la sua riga.
- **Una riga sta in un posto solo**: nell'elenco se aspetta una risposta, nel resoconto se non aspetta più niente.
- **L'elenco è in tre gruppi, secondo quello che puoi fare**: le bozze pronte, le pagine in lettura, le non riuscite.
  Nei gruppi delle pronte e delle non riuscite viene prima l'importazione più recente; la coda è nell'ordine in cui
  verrà letta. In un elenco solo, per data, due ricette pronte finivano sotto dieci righe in coda.
- **Il limite di righe vale per ogni gruppo** (20, fino a 100): una coda lunga non nasconde mai una bozza pronta.
- **Con più di 3 pagine in coda si vede solo quella che si sta leggendo**; le altre stanno in una tendina chiusa. Per
  fermarle tutte c'è «Ferma quelle in coda».
- **Una non riuscita sparisce quando la stessa pagina è importata di nuovo**, anche dal resoconto e dai conti. Resta
  solo nel caso di un link corto mai aperto e poi importato con il link lungo: non sappiamo che è la stessa pagina.
  La pulizia notturna la cancella, altrimenti tornerebbe quando se ne va la bozza che le aveva risposto.
- **Una pagina letta che è già una ricetta lo dice sulla sua riga**, con «Apri la ricetta», quando il resoconto della
  sua importazione non è sullo schermo: ogni link incollato ha una risposta. Dopo una ricarica l'indirizzo ne ricorda
  una sola, l'importazione in `?lotto=`.
- **«Non la voglio» lascia la riga dov'è**, con «Rimettila». Dopo una ricarica sta nel resoconto della sua
  importazione: per questo l'indirizzo prende `?lotto=` senza dirlo. La data «fino al…» compare solo lì dove
  «Rimettila» si ritrova davvero.
- **«Toglila» vale per sempre** e non si annulla: non c'è una bozza da perdere, e il link si può incollare di nuovo.
- **Ciò che non era riuscito negli ultimi 30 giorni** ricompare una volta, la prima volta che si apre la pagina
  nuova: prima restava nascosto nel suo lotto.
- **«Non la voglio», «Ferma» e «Toglila» hanno il fondo tenue** (`quiet`) invece del solo testo del disegno: la
  regola «Link e pulsanti» vuole che un'azione sembri un pulsante.
- **Il nome del sito è il link all'originale**, con una piccola icona: sulla riga serve a chi vuole confrontare.
- **Il motivo di una riga non riuscita è il messaggio del server**, anche se va a capo, senza la frase che ripete i
  pulsanti («Puoi salvare il link o inserire una tua ricetta»). Altrove il messaggio resta intero.
- **«Importa» si preme sempre.** A campo vuoto risponde «Incolla prima il link.»; spento non direbbe perché.
- **La riga delle Fonti sta in fondo alla pagina**, con «Le ricette che salvi le leggono tutti».
- **«Salva il link» e «Scrivila tu»** compaiono sulla riga di un sito che non leggiamo o di una pagina con solo titolo
  e foto. «Salva il link» era «Salva come segnalibro», che andava a capo: sul telefono i tre pulsanti stanno su una
  riga, e sotto i 360 px il terzo va a capo.
- **«Fermata» non torna nell'elenco**: chi ferma una pagina ha già risposto.

## La pagina della ricetta (23/12/2026)

Chiesto dalla proprietaria guardando una ricetta importata sul computer: la foto occupava mezzo schermo con il vuoto
accanto, il costo era un blocco enorme, l'avviso delle allergie diceva quanti ingredienti non erano riconosciuti ma non
quali, il totale diceva 35 minuti con 30 di riposo a parte, e ogni riga senza dose occupava due righe. Le scelte qui
sotto sono **decise su delega della proprietaria, 23/12/2026, si può cambiare**; le regole sono in `design.md`, «La
pagina di una ricetta».

- **Il costo sta tra il blocco in alto e gli ingredienti**, come riga chiusa. Sotto gli ingredienti si troverebbe solo
  scorrendo; accanto alla foto toglierebbe posto a quello che si guarda prima. Niente è stato tolto: conferme, dettaglio,
  «Aggiorna stima», dispensa, carta fedeltà e budget sono dentro.
- **La riga chiusa dice «Circa» anche quando ci sono tutti i prezzi**: è una stima. Con dei prezzi che mancano dice «Almeno»
  e quanti ne mancano; se non ne sa nessuno non dice una cifra. Un ingrediente senza dose o non riconosciuto non è un
  prezzo che manca: è «da confermare», come nel pannello.
- **«Calcola il costo» non è più il pulsante pieno**: quello della pagina è «Cucina passo passo».
- **Il totale non si corregge, si spiega.** Il dato della fonte resta quello, nel database e nei filtri; cambiano solo le
  parole sulla pagina della ricetta. Schede, filtri per tempo e suggerimenti usano ancora il totale della fonte.
- **`unrecognised` nell'API** (`DietaryCheck`): i nomi, come li scrive la ricetta, delle righe che non riconosciamo. Li vede solo
  chi può già leggere la ricetta, e solo se ha allergie o cibi che non mangia. Nei gruppi la frase resta tra le note, con i nomi.

**Ritorno alla versione precedente.** Nessuna migrazione: il campo in più nella risposta si può togliere e rimettere.

## I prezzi caricati si vedono (22/12/2026)

La proprietaria ha chiesto di mostrare i prezzi veri. La fonte `ingest` passa da «in valutazione» ad «attiva».
È uno **scostamento dalla spec §11.8** e dalla regola «nessuna fonte di prezzi attiva senza evidenze»: non sappiamo
ancora da dove vengono quei prezzi, e nessuno ne ha confrontati venti con lo scaffale. Lo dice la nota della
fonte nella pagina Fonti, e lo dice `docs/sources.md#ingest`, dove restano scritte le due cose da fare.

- **Lo accende una migrazione** (0036), una volta sola e solo se la fonte era in valutazione: il seed non cambia mai
  lo stato di una fonte che c'è già, così l'interruttore dell'operatore resta l'ultima parola.
- **Accanto a ogni prezzo caricato** si legge «catalogo caricato, da verificare», anche nella lista della spesa.
- **Le altre fonti in valutazione restano spente** (Open Prices, Esselunga).
- **La freschezza non cambia**: dopo 7 giorni un prezzo si vede ancora ma non prova un budget.

## I prezzi letti dai siti delle catene solo a chi ha un account (23/12/2026, issue #28)

Il 22/12/2026 la proprietaria, richiesta di nuovo su come avere i prezzi, ha scelto «dai siti» e non gli scontrini.
Riapre le catene, che lo stesso giorno erano state messe da parte a favore dei caricamenti. Quello che ha accettato
e quello che resta vietato sono in «Prezzi delle catene dalle API dei loro siti (18/12/2026)» e valgono ancora. I
prezzi caricati (`ingest`) restano come sono.

Il 23/12/2026: «esselunga, eurospin, carrefour, md, lidl, coop… un po' di negozi che trovi, prova tu, tanto li
prendiamo solo per uso personale»; e poi «aldi non mi interessa in realtà».

**Uso personale vuol dire: solo a chi ha un account.** Una fonte con `accountOnly: true` nel registro
(`packages/db/src/seed/registry.ts`) si vede solo con un account. Lo controlla l'API, in un punto solo
(`apps/api/src/pricing/visibility.ts`), per negozi, prodotti, prezzi, stime, ricerca e liste. Per chi non ha un
account il negozio non c'è: 404 se lo chiede, nessun costo «0». La pagina Fonti, pubblica, nomina la fonte ma non i
suoi prezzi. *Deciso su delega della proprietaria, 23/12/2026, si può cambiare.*

- **La prima fonte con `accountOnly` è Esselunga** (accesa più tardi, «Esselunga si accende»): chi accende la prossima catena lo mette nel registro. Per `ingest`,
  `open-prices`, i prezzi propri e la demo non cambia niente.
- **In una stanza quei negozi non si usano mai**, nemmeno se chi ospita ha un account: nella stanza si entra senza, e
  i costi li vedono tutti. Le impostazioni non li elencano e l'API li rifiuta (422). *Deciso su delega della
  proprietaria, 23/12/2026, si può cambiare.*
- **`accountOnly` si mette prima di accendere una fonte, mai su una già in uso.** Messo dopo, una stanza che usava un suo
  negozio lo perde: niente nome né costi, e i giri nuovi partono senza. Ma un giro già cominciato con quel negozio non
  si può più chiudere (404 alla scelta), e la lista già fatta di una stanza può avere ancora le cifre salvate allora. Non
  lo gestiamo, perché seguendo la regola non capita.
- **Una stima già fatta resta di chi l'ha chiesta**, come prima: contiene i prezzi di quel momento.

**Lidl e le offerte Eurospin: misurate, non fatte.** La regola era: sotto 15 alimenti con un prezzo, niente adapter.
Sui 461 alimenti del catalogo, con il riconoscimento dei nomi di oggi, Lidl ne dà 3 ed Eurospin 2; trattando come note le marche delle catene, 5 e 8. I
numeri sono in `docs/sources.md`. Nessuna fonte nuova è accesa e nessuna variabile di produzione cambia.

**Il negozio già scelto in «Costo».** Se un solo negozio ha dei prezzi e la persona non ne ha mai scelto uno, «Costo» usa
quello, lo dice sotto il campo e lascia cambiare. Vale lo stesso negozio nei filtri, nelle stime sulle schede e nelle
liste nuove. Con due o più non indovina, e nemmeno con 50 negozi o più, perché l'elenco si ferma a 50. Se il negozio scelto
sparisce si resta senza: non si passa a un altro da soli. Chi sceglie «nessuno» in «Costo» o nei
filtri di «Boh, scegli tu» resta senza. La scelta automatica non si salva: quando arriva un secondo negozio con dei
prezzi sparisce da sola. *Deciso su delega della proprietaria, 22/12/2026, si può cambiare.*

- **Manca un pezzo**: «Non usare un negozio», nella pagina dei negozi, cancella la scelta invece di salvare «nessuno», quindi
  dopo «Costo» può riproporre l'unico negozio. Quella pagina la sta rifacendo un altro lavoro: basta salvare `""` al
  posto di `null`.

**Ritorno alla versione precedente.** Nessuna migrazione. Ma la versione di prima non conosce `accountOnly`: se una fonte
così è accesa, prima di tornare indietro va spenta (`pnpm ops provider-status <chiave> disabled`).

## Si importa da qualsiasi sito (22/12/2026)

La proprietaria ha chiesto di importare da qualsiasi sito, non solo da quelli del registro, e ha deciso che quelle
ricette «sono pubbliche» subito, senza approvare prima ogni sito: «Tanto le usiamo noi». È uno **scostamento dalla
spec §8.3** («Default per una fonte non verificata: recupero automatico disabilitato») e dalla regola che vuole host
esatti e abilitati uno per uno (§23.3). `docs/sources.md#web` dice cosa resta non verificato.

Il resto è deciso su delega della proprietaria, 22/12/2026, si può cambiare:

- **Una voce sola nel registro**, «Altri siti», con una regola al posto degli host. Chi importa vede il nome del sito.
- **Il `robots.txt` si legge prima di ogni pagina** e si rispetta, perché nessuno lo ha letto prima per noi.
- **I social restano segnalibri**: dalla loro pagina non si legge una ricetta. TikTok resta com'era.
- **Le protezioni restano tutte**: solo `https`, mai indirizzi privati, ogni redirect ricontrollato. In più la pagina
  si legge in un thread con tempo e memoria limitati, e non può dichiararsi la pagina di un altro sito.
- **«Salva il link» compare anche quando il sito rifiuta la pagina**: prima si poteva solo scrivere la ricetta.
- **I link `http://` si aprono in `https://`**, per tutte le fonti: prima erano rifiutati.
- **Il link all'originale è `nofollow ugc`**: lo sceglie chi importa, non è un sito che abbiamo controllato.
- **Una voce spenta non si riapre da qui**: un sito con una voce sua segue le sue regole.

## Esselunga senza confronto a mano (23/12/2026, issue #28)

La spec §11.8 chiede di confrontare a mano una ventina di prezzi con il negozio prima di mostrare una fonte. Per
Esselunga la proprietaria ha risposto: «non la confronto, mi fido di te».

**È una rinuncia, non un controllo superato.** Nessuno ha confrontato questi prezzi con un negozio, e il sito non
dice di quale negozio sono. Vale solo per Esselunga: per lei non vale più il punto «Il gate della spec §11.8
resta» di «Prezzi delle catene dalle API dei loro siti». Gli altri divieti di quella sezione restano tutti.

Al posto del confronto:

- ogni associazione tra prodotto e alimento è guardata una per una: 20 guardate, 19 approvate, 1 scartata;
- Open Prices come indicazione: un solo prezzo di un Esselunga, vecchio di oltre due anni e mezzo. Non prova niente;
- **se la confezione sul sito cambia, il prezzo si salta e si conta**;
- il nome è «Esselunga online, prezzi indicativi», e la pagina Fonti dice che nel proprio negozio possono essere
  diversi.

La fonte era rimasta **spenta** in quella modifica. La accende quella dopo: «Esselunga si accende», qui sotto.

Deciso su delega della proprietaria, 23/12/2026, si può cambiare:

- **Il tonno resta fuori**: non è chiaro se il prezzo vada riferito al peso con l'olio o sgocciolato.
- **Ceci, cannellini e mozzarella valgono per il peso sgocciolato**; i pelati per il peso con il succo.
- **Una confezione che non si riesce a leggere si salta** come una cambiata: meglio nessun prezzo che uno sbagliato.
- **Accanto a ogni prezzo c'è solo il nome della fonte**; la spiegazione intera è nella pagina Fonti.
- **Negozio e prezzi li vede solo chi ha un account** (`accountOnly`), come per ogni catena letta dal suo sito; in
  una stanza non si usano mai.
- **Un prodotto cambiato o sparito perde subito anche il prezzo vecchio**, invece di tenerlo finché invecchia. Il
  prezzo non si cancella: resta segnato come ritirato, e torna valido se il prodotto torna quello approvato.
- **Un codice a barre diverso vale come un altro prodotto**, ma solo tra due EAN veri: i codici interni di
  Esselunga non si confrontano.
- **Se non si riconosce nessun prodotto, la fonte si ferma** (`degraded`) e i prezzi salvati restano.
- **I prezzi indicativi sono sempre stime.** Un preventivo che ne usa anche uno solo non dice mai «Entro il budget
  stimato»: dice che non si può sapere. Lo decide la fonte (`policy.indicative`), non il singolo prezzo.
- **Panna e passata si convertono tra ml e grammi** con due densità prese da FAO/INFOODS e USDA
  (`docs/sources.md`, «Alimenti e unità»).

**Le altre catene.** Aldi esce dalle candidate: la proprietaria non è interessata. Sono state guardate MD, In's,
Unes/U2, Il Gigante, Tigros e Bennet. MD era già in programma; le altre (delega come sopra) sono le quattro con più
negozi su OpenStreetMap tra Milano e Acqui Terme, più Bennet perché è in tutte e due le zone. Nessuna dà
oggi prezzi leggibili senza scegliere una zona o aprire un PDF. Dettagli in `docs/sources.md`.

**Ritorno alla versione precedente.** Nessuna migrazione, e la fonte è spenta prima e dopo.

## I totali incompleti contano anche i prezzi indicativi (23/12/2026, issue #28)

Il subtotale contava solo i prezzi certi. Con prezzi tutti indicativi una lista scriveva «0,00 € + ?» e «2 righe senza
prezzo», anche se ogni riga aveva il suo «circa». Succedeva già con i prodotti a peso variabile.

Deciso su delega della proprietaria, 23/12/2026, si può cambiare:

- **Un subtotale stimato a parte** (`estimatedSubtotalCents`; nelle liste `estimatedCents`): prezzi certi e indicativi
  insieme. È un'aggiunta alla spec §12.8: il subtotale noto resta quello dei soli prezzi certi.
- **Non prova mai il budget**, né «entro» né «oltre»: la regola della spec §12.7 non cambia.
- **«Circa X €»** quando dentro c'è un prezzo indicativo, «almeno X €» quando sono tutti certi, e accanto quanti prezzi
  mancano (cambiato il 24/12/2026: prima era «+ ?», vedi «La lista: prima il cibo»). «Almeno X €» solo con prezzi certi: un prezzo indicativo può essere più alto di quello vero.
- **«Senza prezzo»** conta solo le righe che non hanno nessun prezzo.
- **Se non c'è nessun prezzo non c'è una cifra**: «Non calcolabile», o «—» nelle liste. Mai «0,00 €».
- **Un ingrediente da confermare non è un prezzo che manca.** «Costo», le proposte e le stanze li contano a parte:
  «manca 1 prezzo · 2 ingredienti da confermare».
- **I campi nuovi sono facoltativi**: i preventivi e i turni di voto già salvati non li hanno, e si leggono come prima.
  La versione del motore resta 3: gli altri risultati non cambiano.

## Esselunga si accende (23/12/2026, issue #28)

Segue la rinuncia al confronto («Esselunga senza confronto a mano»): nessuno ha confrontato questi prezzi con un
negozio, e accenderla non cambia questo.

- **Il codice e la migrazione 0041 non bastano.** Senza `PROVIDER_REFRESH_ENABLED=true` sul server non parte nessuna
  richiesta: chi gestisce il server decide quando.
- **La migrazione cambia solo una fonte in valutazione**, come la 0036: se qualcuno l'ha spenta, resta spenta.
- **Il ritmo resta quello già scritto**: una volta al giorno, solo i 19 prodotti approvati, 2 secondi prima di ognuno,
  con uno User-Agent che dice chi siamo.
- **Open Prices resta spento**, anche con la variabile accesa.

**Ritorno alla versione precedente.** La migrazione cambia solo lo stato. Il seed della versione vecchia rimette
`refresh.enabled: false`, quindi le letture si fermano; i prezzi già letti restano visibili a chi ha un account finché
non si mette la fonte `disabled`. Tornando ancora più indietro, a una versione che non conosce `accountOnly`, li vedrebbero
tutti: prima va messa `disabled`.

## Calendario, passo 7: «Ho cucinato» (22/12/2026, issue #29)

Il passo 7 di `calendario.md` §14, migrazione 0037 `meal-cooked`. Dove i documenti lasciavano una scelta
aperta vale quello che segue: **deciso su delega della proprietaria, 22/12/2026, si può cambiare.**

**Cucinare.**

- **Un modulo solo**: è quello di fine «Cucina» (com'è andata, nota, dispensa, quantità), con la stessa rotta
  `POST /cooking-records` e in più `mealId`. L'evento di dispensa è `meal:<id>:<n>`.
- **`cook_count` cresce a ogni «Ho cucinato»**, anche con «Non scalare niente»: conta le volte che il pasto è
  stato segnato, non quelle in cui la dispensa è cambiata. Così due eventi non hanno mai la stessa identità.
- **Chi preme per secondo** non tocca la dispensa: il piatto entra solo nel suo storico, e la pagina dice chi
  l'aveva già segnato. La stessa persona da un'altra scheda ritrova la riga che ha già.
- **Quando**: da 7 giorni fa a domani (la cena di domani cucinata stasera). Vale anche per «Segna come non
  cucinato».
- **Che cosa**: solo una ricetta che si può ancora leggere. Se non c'è più, niente bottone (422
  `RECIPE_UNAVAILABLE`) e niente domanda. Un pasto di casa visto da «Il mio» si segna nel calendario della casa.
- **Un pasto cucinato è fermo**: giorno, ricetta, porzioni, tavola che decide le porzioni e alternative
  rispondono 409 `MEAL_COOKED`. Si può ancora scrivere la nota, commentare, riordinare nello stesso posto ed
  eliminare con «Annulla». Per cambiare il resto, prima «Segna come non cucinato».
- **La revisione cucinata e il titolo restano** sul pasto anche se la ricetta sparisce.
- **«Segna come non cucinato»** non rimette niente in dispensa e non tocca lo storico: lo dice prima e dopo.

- **Un nuovo tentativo dopo «Segna come non cucinato»** non risponde «già fatto»: la conferma di prima vale solo finché il
  pasto è segnato con quella cottura. Altrimenti è un 409, e premendo ancora si segna di nuovo.
- **Se la dispensa non si riesce a leggere** non si salva: si riprova, oppure si sceglie «Non scalare niente».
- **Chi conferma per secondo** ha nello storico la revisione cucinata, anche se intanto la ricetta è cambiata.

**«L'hai cucinato?»** (al maschile, è il piatto; il §9.3 diceva «cucinata»).

- Una domanda per volta, solo per il calendario sullo schermo. «No» segna il pasto come saltato
  (`POST /meals/:id/skip`, un valore e non un interruttore: due «No» insieme fanno la stessa cosa).
- Si salta solo una ricetta, da 7 giorni fa a oggi. Spostare il pasto o cambiare la ricetta toglie «Saltato», e così
  cucinarlo.

**La dispensa del calendario.**

- `PATCH /calendars/:id` con `pantryId`; `null` torna alla predefinita. La usano «Ho cucinato», le proposte e
  «Fai la spesa». Si sceglie nelle impostazioni del calendario (dal 24/12/2026; prima in una riga chiusa in fondo
  alla pagina), solo se le dispense sono più di una.
- **Uscire da una casa** (o venirne tolti) stacca la dispensa di quella casa dal calendario personale e scrive
  `calendars.notice = 'pantry_left_house'`, colonna in più rispetto al documento. Finché l'avviso c'è non si usa
  nessuna predefinita: scalare da una dispensa non scelta sarebbe peggio che chiedere.

**La spesa.** Un pasto cucinato conta come già mangiato anche se è di oggi o di domani: la lista non ne chiede più gli
ingredienti. Uno saltato resta nella lista e si toglie a mano; quello che avevi comprato per lui non conta come mangiato.

**Privacy.** Lo storico dice «Dal calendario di <Casa>» solo finché quel calendario si può leggere. Chi è in casa vede chi
ha cucinato, mai voto e nota. Se l'account sparisce, il pasto resta «Cucinato» senza nome.

**Rimandato.** Le domande di `frigo.md` §4.2 («Ne avevi più…», «Ne è rimasto?») restano al loro passo.

**Migrazione e ritorno indietro.** Solo aggiunte. Le quattro chiavi esterne nuove aspettano la fine della transazione,
come le altre del calendario (nella migrazione sono scritte a mano: `db:generate` non le sa fare). I test API
della release precedente (f460f0c5) sullo schema nuovo: 1465 su 1466; l'altro confronta l'elenco esatto delle
colonne. Limiti finché gira la versione vecchia:

- non sa che un pasto è cucinato, quindi lascia spostarlo o cambiarlo, e il suo «Ho cucinato» non lo segna;
- se da un pasto già cucinato si propone un'alternativa, il vincolo
  `meals_cooked_not_undecided` rifiuta: errore 500, dati intatti.

## L'AI legge le pagine senza ricetta (22/12/2026)

Quando una pagina di «Altri siti» non ha i dati della ricetta, la legge l'AI con la chiave di chi importa e propone una
bozza (`docs/algoritmi/import.md` §3.2). Deciso su delega della proprietaria, 22/12/2026, si può cambiare:

- **Solo con la propria chiave.** Senza, tutto resta come prima: titolo e foto, e il link da salvare. Non lo diciamo a ogni
  importazione: la chiave si spiega nelle Impostazioni.
- **Parte solo il testo che si legge**, fino a 12.000 caratteri, trattato come dato. Mai i dati di chi importa.
- **L'AI non completa una ricetta che la pagina dà già**, nemmeno se le mancano dei pezzi.
- **Un numero che nella pagina non c'è si toglie**, e ogni campo resta «dedotto». La revisione dice «Letta dall'AI».
- **Un sito che nel `robots.txt` esclude un agente AI è rispettato**, anche se quell'agente non siamo noi. Se il file
  non si riesce a leggere, la pagina si apre ma il testo non va all'AI: qui nel dubbio è no.
- **GialloZafferano mai**, con tutti i suoi sottodomini: è scritto nel codice, non solo nel registro.
- **Si paga una volta.** Se il server si ferma mentre l'AI risponde non chiediamo di nuovo: lo decide la persona,
  incollando ancora il link. E non si chiede per una ricetta che un altro ha già reso pubblica. Una
  pagina propria incollata di nuovo invece si rilegge, e si paga: è il modo per riprovare.
- **Se l'AI non riesce**, il messaggio dice perché e restano titolo e foto.

## Calendario, passo 8: «Riempi i giorni vuoti» (22/12/2026, issue #29)

Il §4.3 di `docs/algoritmi/calendario.md`: si scelgono giorni e pasti, il motore propone una ricetta per ogni posto
vuoto, si cambia o si toglie quello che non va, e solo l'ultimo pulsante salva. Le scelte qui sotto sono **decise su
delega della proprietaria, 22/12/2026, si può cambiare**.

**Il motore** è quello delle «Proposte per questo posto»: `planCalendarFill` chiama lo stesso punteggio posto per posto e
aggiunge solo le regole della settimana.

- **Il seme** è quello della settimana, e ogni posto ne ha un ramo suo: chiedere giorni diversi non cambia l'ordine di
  partenza degli altri posti. «Rigenera» aggiunge il numero del tentativo.
- **La categoria diversa vince sulla quota** delle ricette mai provate, quando non si possono avere tutte e due. La quota
  conta le proposte, settimana per settimana.
- **Una ricetta messa nei due giorni prima o dopo** aspetta in coda, anche a cavallo della domenica.
- **Un pasto già messo che usa un alimento in scadenza lo consuma**: quell'alimento non spinge altre proposte. Non vale
  per i pasti cucinati, saltati, di casa (visti dal calendario personale) o dei giorni passati.
- **Le opzioni di un pasto da decidere non contano per la varietà**: non si sa ancora quale vincerà.
- **A pranzo e a cena mai una ricetta che è solo un dolce o solo una colazione**: qui la proposta è tutto il pasto, e un
  tiramisù per cena non lo è. Se restano solo quelle, il posto resta vuoto e lo dice. Le «Proposte per questo posto»
  non cambiano: lì sono tre e si sceglie, e il dolce pesa la metà.

**L'anteprima.**

- Il server non la ricorda: a ogni «Rigenera» la pagina manda le altre proposte e quello che il posto ha già mostrato.
- **«Togli»** lascia la riga, spenta, con «Rimetti». Una proposta tolta conta ancora per la varietà, perché può tornare.
- **In casa sono a tavola tutti**: nell'anteprima non si sceglie chi c'è. Dopo, su ogni pasto, si cambia da «A tavola».
- **Nel personale** i posti in cui sei a tavola in casa si saltano sempre, anche al salvataggio.
- **«Cerca anche tra quelle più lunghe»** toglie il limite di minuti dei giorni feriali a un posto solo. È il modo di
  «allargare il tempo» del §4.3, perché quel limite non ha ancora un campo nelle impostazioni del calendario.
- Con una proposta già sullo schermo e niente altro di veloce, la riga lo dice, e il «Rigenera» dopo cerca anche tra
  quelle più lunghe.
- Un tocco fuori dal dialogo non chiude l'anteprima; Esc e «Chiudi» sì. Mentre salva non si chiude: l'esito si
  perderebbe.
- La settimana vuota nomina il pulsante e non lo ripete (il §13.6 ne voleva due nel riquadro).

**Il salvataggio.**

- Ricontrolla posto, visibilità, allergie e cibi di chi è a tavola. **Non ricontrolla «non rifarei» né i minuti**: chi
  conferma ha visto la ricetta, come quando la mette a mano.
- Una ricetta eliminata e una che non puoi vedere danno la stessa risposta, «la ricetta non c'è più».
- **Un nuovo tentativo dopo una risposta persa** usa la stessa chiave e salva una volta. La chiave vive quanto
  l'anteprima: riempire di nuovo gli stessi giorni, dopo aver eliminato i pasti, è una richiesta nuova.

**Misure** (Drago Bianco, 6 vCPU): l'anteprima di 14 giorni con le 18 ricette del seed chiede
circa 25 ms, 56 la prima volta; con 1.018 ricette circa 100 ms per pranzo e cena e 130 per tutti e quattro i pasti.
Nella simulazione del §10.1 le ricette gradite crescono del 23% rispetto al caso, non del 30%: lì si cucina tutto quello
che il calendario propone, mentre l'obiettivo del 30% suppone che si cucini solo quello che piace.

**Ritorno alla versione precedente.** Nessuna migrazione: si scrivono pasti normali. Provato con il codice della PR #151
sui dati scritti da questa: legge la settimana, modifica ed elimina un pasto, propone per un altro posto.

## Calendario, passo 9: «Avanzi» (22/12/2026, issue #29)

Il §5 di `docs/algoritmi/calendario.md`, migrazione 0038 `meal-leftovers`. Le scelte qui sotto sono **decise su delega
della proprietaria, 22/12/2026, si può cambiare**.

**Quanto si compra e si cucina.**

- **Il pasto d'origine conta le sue persone più quelle dei suoi avanzi**: 2 + 2 fa 4 nella spesa, nel modulo di «Ho
  cucinato» e sulla scheda («2 porzioni, si cucina per 4»). Non c'è un massimo sul totale di un pasto.
- **«Ho cucinato» fissa il totale confermato nel modulo** (`cooked_servings`, colonna in più rispetto al documento), lo
  stesso che scala la dispensa: se intanto qualcuno ha messo altri avanzi, non contano. Gli avanzi aggiunti o tolti dopo
  non cambiano per quante persone si è cucinato.
- **Gli avanzi già mangiati contano ancora**: erano nella pentola.
- **Contano anche se la spesa si ferma prima di loro**: chi compra solo per lunedì compra anche per gli avanzi di martedì.
- **Un pasto d'origine saltato** non conta più i suoi avanzi: non c'è niente da mangiare. Lo stesso se è da decidere.
- Nella lista la riga dice «2 + 2 per martedì» solo finché il totale è quello della lista: se le persone si cambiano a mano,
  la somma sarebbe falsa.
- In «Non nella spesa» vanno gli avanzi che quella lista non compra: senza origine, con l'origine in un altro giorno di
  spesa o con la sua ricetta non più leggibile. Gli altri sono già nella riga dell'origine.

**Scrivere.**

- **Creare, copiare e collegare controllano il posto** (dopo l'origine, entro 7 giorni). **Spostare, scambiare e
  ripristinare no**: si può sempre, e la scheda dice perché la spesa non conta più quegli avanzi.
- **Copiare gli avanzi** tiene la stessa origine; se non c'è più, 422. **Copiare l'origine** non copia i suoi avanzi.
- **Mettere avanzi non cambia la versione del pasto d'origine**: chi lo sta modificando non si prende un conflitto.
- **Le persone si scelgono a mano** quando gli avanzi nascono; in casa dopo possono seguire la tavola.
- Su un pasto già cucinato la riga si chiama «Avanzi per un altro pasto», e dice che spesa e dispensa non cambiano.
- **Da dove vengono** si sceglie tra le ricette dei 7 giorni prima nello stesso calendario, la più vicina per prima.
- Il titolo «Avanzi di …» segue quello dell'origine; quando questa sparisce resta l'ultimo.
- **Niente alternative né voti sugli avanzi**: prima si trasformano in voce libera (`calendario-proposte.md` §9.2).

**«Mangiati»** è una riga chiusa, come «Ho cucinato», e non dice chi ha premuto. Nel personale si riapre con «Non li ho
mangiati», in casa con «Non li abbiamo mangiati». Vale nei giorni di «Ho cucinato».

**«Riempi i giorni vuoti» e proposte.** Gli avanzi occupano il posto e per la varietà contano come il
piatto d'origine: dopo il ragù di lunedì e i suoi avanzi di martedì, il ragù aspetta. Non consumano niente dalla dispensa.

**Migrazione e ritorno indietro.** Solo aggiunte. Il database non controlla che `leftovers_of_meal_id` ci sia solo sugli
avanzi, come voleva A.1: la versione vecchia non conosce la colonna, e trasformando un pasto andrebbe in errore.
Provato con il codice di main (41943906) sullo stesso database, dopo aver scritto avanzi e spesa con quello nuovo: legge la
settimana e la lista, sposta, scambia, copia, commenta ed elimina gli avanzi, cucina, elimina e ripristina l'origine. I
suoi test API sullo schema nuovo: 1632 su 1633; l'altro confronta l'elenco esatto delle colonne. Limiti finché gira la versione vecchia:

- non somma gli avanzi: una lista fatta prima dice «da 4 a 2 persone», e aggiornandola si compra per 2;
- una copia degli avanzi fatta lì nasce senza pasto d'origine, e dopo si può ricollegare;
- un pasto cucinato con la versione nuova, poi riaperto e ricucinato con la vecchia, tiene il numero di persone di prima.

## Calendario, passo 10: «Regole dei pasti» (22/12/2026, issue #29)

Il passo 10 di `docs/algoritmi/calendario.md` §14 e la decisione 11 di `consigli.md`, migrazione 0039 `calendar-rules`. Le
scelte qui sotto sono **decise su delega della proprietaria, 22/12/2026, si può cambiare**.

**Che cos'è una regola.**

- Un pasto (colazione, pranzo, merenda, cena), ogni giorno o un giorno della settimana, e che cosa si può proporre:
  «Venerdì a cena: pesce». Più cose nella stessa regola vogliono dire «una di queste».
- **La regola di un giorno prende il posto di quella di ogni giorno**, non si somma. Con «ogni giorno a cena: primi» e «venerdì a
  cena: pesce», il venerdì va bene anche un secondo di pesce.
- **Una sola regola per pasto e giorno**: riscriverla la cambia. Due persone insieme: vale l'ultima. La versione del
  calendario non cambia, quindi chi ha le impostazioni aperte non si prende un conflitto.
- **Si sceglie tra le otto categorie delle ricette, più «pesce».** Occasioni, attributi e famiglie di alimenti (consigli §4)
  aspettano che servano. Il dolce non ha regole: lì vanno già solo i dolci.
- In casa le scrive chiunque ne faccia parte, come il resto del calendario.

**«Pesce»** non è una categoria, e non è un campo nuovo: si legge dagli ingredienti.

- Vale con pesce, crostacei o molluschi freschi o surgelati e nessuna carne; anche con tonno o sgombro in scatola.
- **Quello che non si sa non conta come pesce**: allergeni mai controllati non provano niente. Con il solo pesce in scatola basta
  una riga non riconosciuta per dire no, perché può essere la carne (vitello tonnato). Con il pesce fresco no: una
  riga non riconosciuta si ignora.
- Acciughe, colatura, bottarga, salsa Worcester, fumetto e nero di seppia condiscono e non bastano. Ingredienti facoltativi o in
  alternativa non contano.
- Una ricetta senza categorie non soddisfa una regola di categoria.

**Dove valgono.** «Proposte per questo posto» e «Riempi i giorni vuoti», come filtro rigido. Non toccano i pasti già messi né quello che si
aggiunge a mano. La ruota del pasto gira solo le opzioni messe dalle persone, quindi non le guarda; `/ruota` non è di un
calendario. Il salvataggio di «Riempi» non le ricontrolla: chi conferma ha visto la ricetta.

**Un pasto intero.** Senza regole, a pranzo e a cena «Riempi» non mette più una ricetta che è solo antipasto, aperitivo o
contorno (Hummus, Patate al forno), oltre a dolci e colazioni. Una regola che chiede quella categoria la riammette. «Pesce» no: un
antipasto di pesce resta un antipasto. Con poche ricette restano vuoti più posti di prima.

**Un posto vuoto.**

- «Nessuna ricetta per venerdì a cena con queste regole», con «Cambia la regola» lì sotto, solo se senza la regola una ricetta ci
  sarebbe. Altrimenti la frase finisce prima, perché la regola non c'entra. Mai allergie o «non rifarei».
- Cambiata o tolta in «Riempi», si richiedono solo i posti che quella regola aveva lasciato vuoti: con la regola di un giorno quelli di
  quel giorno della settimana, con quella di ogni giorno quelli dei giorni senza una regola loro. Le altre proposte restano.
- Ogni richiesta conta nel limite di 30 anteprime ogni 10 minuti. Al primo errore (limite, rete) ci si ferma: quel posto e i
  successivi hanno «Riprova», uno per uno.

**Migrazione e ritorno indietro.** Solo una tabella nuova. La versione vecchia non la conosce: propone senza guardare le regole, che
restano per quando si torna avanti. Provato: i test API del codice di main (66b05cb6) sullo schema nuovo passano tutti, 1663.

## Calendario: la foto nel pannello del pasto (24/12/2026)

La proprietaria, sul pannello laterale di un pasto: «qui voglio vedere anche la foto». Il resto è
**deciso su delega della proprietaria, 24/12/2026, si può cambiare**.

- **La foto sta sopra il titolo**, in 16:9 e mai più alta di 208 px, così titolo e azioni restano in vista. È quella del
  riquadro della settimana: collegata dalla fonte, mai copiata. Se manca o non si carica non resta né un buco né un'icona rotta,
  anche nella vista Giorno.
- **«Apri la ricetta» è un pulsante** sotto il titolo: il titolo era già un link, ma non si capiva.
- Un pasto ancora da votare non ha una foto sua: i piatti proposti restano senza miniatura, la foto arriva quando si decide.

## Calendario: l'ingranaggio delle impostazioni (24/12/2026)

La proprietaria, guardando il calendario: «qui quel gestisci una regola non mi piace, dovrebbe essere tipo un ingranaggio da un
altra parte».

**Deciso su delega della proprietaria, 24/12/2026, si può cambiare:**

- **Un ingranaggio accanto a Settimana | Giorno**, su telefono e desktop, apre la finestra «Impostazioni del calendario» con
  «Regole dei pasti» e, per una casa, «Gestisci la casa». Sotto i giorni non resta né l'una né l'altra.
- **Ci va anche la dispensa del calendario** (solo se sono più di una): è un'altra scelta che si fa una volta, e sarebbe
  rimasta da sola sotto la griglia. L'avviso «Scegli una dispensa» resta nella pagina, perché chiede una risposta.
- **Il numero delle regole attive sta sull'ingranaggio** e nel suo nome accessibile: cambiano le proposte, quindi si deve sapere
  che ci sono senza aprire. «Riempi i giorni vuoti» lo dice prima di cercare e indica l'ingranaggio; «Cambia la regola» in un
  posto rimasto vuoto resta dov'era.
- **«Mostra colazione, merenda e dolce» resta sotto la griglia**: vale per la settimana che si guarda, non è un'impostazione.
- **Mentre si salva la finestra non si chiude**, e senza rete lo dice subito invece di aspettare.

**Ritorno alla versione precedente.** Cambia solo il sito.

## Calendario: trascinare i pasti (24/12/2026)

> Dal 24/12/2026 la settimana è un'agenda («La settimana come un'agenda»): si trascina su un giorno o su un suo posto, non in una cella. Le
> regole dello spostamento restano queste.

La proprietaria, guardando la settimana sul computer: «voglio poter trascinare le cose da un giorno all altro qui.»

**Deciso su delega della proprietaria, 24/12/2026, si può cambiare:**

- **Un pasto si trascina in un altro giorno, in un altro posto e, dentro il suo, prima o dopo gli altri** (l'ordine c'era già).
  Su un posto pieno si aggiunge e non sostituisce né scambia: una riga dice dove va. Il progetto prevedeva uno scambio con
  conferma (calendario.md §13.3): una domanda a metà di un gesto, e «Scambia» c'è già.
- **Le regole sono quelle di «Sposta»**, scritte una volta sola (`features/calendar/move.ts`): un pasto cucinato cambia solo ordine,
  uno di casa visto in «Il mio» si sposta nel calendario di casa, tre pasti al massimo per posto, da 14 giorni fa a 180 avanti. L'API non cambia.
- **Si vede subito, e torna indietro se il server rifiuta**, con il motivo. Finché non risponde non si trascina altro.
- **«Annulla» c'è anche dopo «Sposta»** e rimette giorno, posto, ordine, chi aveva detto che non c'era, «Saltato» e la scadenza del
  voto. Resta finché non si fa altro. Se nel frattempo qualcuno ha cambiato il pasto non lo tocca, e lo dice.
- **Nessuna libreria nuova**: `useDrag` e `useDrop` sono già in `react-aria-components`. Si usa il trascinamento del browser, quindi
  nella griglia di un tablet parte tenendo premuto, e lo scorrimento resta normale.

**Lasciato fuori:**

- Il telefono e la vista Giorno: i giorni sono uno sotto l'altro, quello di arrivo è quasi sempre fuori dallo schermo. C'è «Sposta».
- Portare un pasto in un'altra settimana passando sulle frecce: la griglia cambierebbe mentre si trascina. C'è «Sposta».
- «Annulla» dopo la scadenza del voto: quella passata non torna, si decide a mano, e lo dice.
- Nei commenti di un pasto di casa restano le due righe, spostato e rispostato: sono successe.
- Firefox prima della versione 147 non trascina i pulsanti: lì c'è «Sposta».

**Ritorno alla versione precedente.** Cambia solo il sito.

## «Pistacchi non salati» (23/12/2026)

La proprietaria ha visto «Un ingrediente non è riconosciuto: «Pistacchi non salati»», ma i pistacchi sono nel catalogo.

**Scelte** (deciso su delega della proprietaria, 23/12/2026, si può cambiare):

- **Una regola, non un sinonimo.** «Non salato», «senza sale», «al naturale», «tostato» e simili si tolgono solo dalla
  fine del nome e solo per gli alimenti in cui non cambiano niente. La tabella è in `algoritmi/alimenti.md` §4.1.
- **«Salati» non si toglie.** «Pistacchi salati» resta non riconosciuto e «burro salato» resta il suo alimento.
- **«Tostato» e «crudo» per tutta la frutta secca**: il catalogo lo faceva già per arachidi e nocciole.
- **L'avviso dice l'allergene anche per una riga facoltativa** o con un'alternativa: prima c'era solo il nome
  dell'alimento.

L'abbinatore passa alla versione 2. Le ricette già salvate le corregge la rilettura della notte (§6.8), senza una
revisione nuova. Il corpus ha 12 righe in più; la precisione resta al 100%.

**Ritorno alla versione precedente.** Nessuna migrazione. Le righe già riconosciute tengono il loro alimento, ma la
rilettura della versione vecchia le segna «da rivedere».

## Più ingredienti riconosciuti (23/12/2026)

La proprietaria vedeva spesso «Da controllare per le tue allergie: 4 ingredienti non sono riconosciuti» su ricette
normali. Nelle 137 ricette pubbliche c'erano 1.567 righe, 344 non riconosciute. La rilettura della notte ne avrebbe
sistemate 121. Ne restavano 223, in 100 ricette. Con questo lavoro ne restano 34, in 29 ricette.

**Scelte** (deciso su delega della proprietaria, 23/12/2026, si può cambiare):

- **La quantità dopo il nome si legge anche senza unità** («cipolle 1») e con altre parole dopo («latte di cocco 250 ml
  non zuccherato»). Solo le parole di un elenco chiuso vanno nella nota. Le altre, dopo una misura, tornano nel nome:
  «burro 50 g salato» è burro salato. Se il numero può far parte del nome («farina tipo 1», «spaghetti n. 5») non si
  legge nessuna quantità. Le regole sono in `algoritmi/alimenti.md` §6.1.
- **Un numero senza unità conta pezzi solo per gli alimenti che si contano, e fino a 12.** «Burro 80» e «farfalle 65»
  (il numero del formato) restano senza quantità, col numero nella nota. Una riga già letta con una dose non si
  rilegge più, quindi una dose sbagliata resterebbe. Un alimento aggiunto a mano nel catalogo non è nell'elenco: il suo
  numero va nella nota.
- **«Savoiardi 1 pacco» è un pacco**, non un biscotto: il peso resta ignoto.
- **«Pomodori 400 g pelati» e «cocco 50 g grattugiato» chiedono**: possono essere un altro prodotto o un lavoro da fare
  in casa. «Fresco» invece dice cosa comprare, e basta.
- **«Stinco» da solo resta non riconosciuto**: può essere di maiale o di vitello.
- **«Anice stellato 1 bacca» è un pezzo, con «bacca» nella nota.** Il catalogo delle unità non ha la bacca, e
  aggiungerla avrebbe chiesto una migrazione.
- **Le ricette già salvate riprendono la dose** con la rilettura della notte, solo se la riga è ancora come l'aveva
  lasciata uno dei lettori di prima e nessuno l'ha confermata. Il testo originale non cambia. Il registro tiene la
  quantità, non le parole, perché resta anche quando una ricetta viene cancellata.
- **«Olio d'oliva» è un alimento suo**, non un sinonimo dell'extravergine: il prezzo è diverso. L'extravergine è un suo
  figlio accettato, quindi chi ce l'ha in dispensa è coperto quando la ricetta chiede olio d'oliva. Il contrario no.
- **Il garam masala segue il curry**: può contenere sedano e senape.
- **Il ghiaccio è acqua**, senza costo.
- **Gli zuccherini colorati non hanno allergeni rivisti**: cambiano troppo da una marca all'altra. L'app dice «da
  controllare».
- **La Nutella resta non riconosciuta.** La nostra crema di nocciole «può contenere» soia, la Nutella la contiene.
- **Restano domande** i nomi che indicano più alimenti: «peperoncino» (fresco o secco), «olive», «panna», «pollo»,
  «fagioli borlotti». Lo stesso vale per i tagli e i formaggi che non abbiamo, come la noce di vitello o la ricotta di
  pecora.

L'abbinatore resta alla versione 2, la stessa di «Pistacchi non salati»: escono insieme. Il corpus ha altre 24 righe e
la precisione resta al 100%.

**Ritorno alla versione precedente.** Nessuna migrazione. Le dosi recuperate restano, e la versione vecchia le legge
come tutte le altre. Gli alimenti nuovi restano nel catalogo, ma il seed vecchio toglie i sinonimi nuovi: la sua
rilettura segna «da rivedere» le righe che li usano.

## Mollica, polveri e altri nomi non riconosciuti (24/12/2026)

«Pane mollica grattugiata 60 g» restava non riconosciuto, anche se «pane raffermo mollica» era già pane casereccio.
Lo stesso succedeva all'aglio e alla cipolla in polvere e a un'altra trentina di nomi delle ricette pubbliche.

**Scelte** (deciso su delega della proprietaria, 24/12/2026, si può cambiare):

- **La mollica è pane casereccio, anche grattugiata**, non pangrattato. È l'interno del pane: si compra una pagnotta e
  si grattugia in casa, e così erano già lette le altre molliche. Il glutine c'è in tutti e due i casi. «Pane
  grattugiato» resta pangrattato. «Mollica di pane senza glutine» resta non riconosciuta.
- **Aglio e cipolla in polvere sono alimenti loro**, non sinonimi di quelli freschi: cambiano prezzo, reparto e dosi.
  Come la paprika, possono contenere sedano e senape. Sono alimenti loro anche la senape in polvere (contiene senape)
  e basilico, prezzemolo, rosmarino, timo, salvia, menta e maggiorana secchi, senza tracce segnate. «Aglio macinato» e
  «cipolla macinata» restano una domanda: possono essere freschi e tritati.
- **Una spezia che nel catalogo ha un alimento solo** (curcuma, cumino, pepe…) è la stessa «in polvere» o «macinata».
- **Altri alimenti nuovi**: mirto, lievito per preparazioni salate, Nutella, cucunci, foglie di cappero, patè di olive
  nere, panettone, caciotta, ricotta di pecora, patatine surgelate, liquore all'anice. In tutto sono 21, e il catalogo
  arriva a 502.
- **La Nutella è un alimento suo**, con latte, frutta a guscio e soia certi. Il 23/12 era rimasta fuori perché la nostra
  crema di nocciole la soia «può» contenerla: un alimento a parte toglie il problema.
- **Noce, sottofesa e magatello di vitello sono «fettine di vitello»**, come già fesa e girello: tagli magri della
  coscia. Cambia quello che si era detto il 23/12 per la noce, che lì restava una domanda.
- **«Mozzarella per pizza» è mozzarella nelle ricette, non nei listini**: sullo scaffale è un prodotto più asciutto.
- **I confettini argentati seguono gli zuccherini colorati**: allergeni non rivisti, quindi «da controllare».

**Restano non riconosciuti**, perché un alimento sbagliato è peggio di nessuno:

- non si sa quale: «vitello» senza taglio, «pollo» (intero o a pezzi), «fagioli borlotti» (secchi o in scatola),
  «sfoglie per involtini» (di riso o di frumento), «insalata russa» (ogni ricetta è diversa), «aglio secco» e «cipolla
  secca» (il bulbo o la spezia), «pane senza crosta» (spesso confezionato, con altre tracce);
- il catalogo non ha quel taglio: carrè di vitello, capocollo di manzo, ossi di manzo, pancetta fresca, noce di manzo.

**Le ricette già salvate** passano dalla rilettura della notte (dalle 04:30). Il seed a ogni avvio porta gli alimenti
nuovi nel catalogo, ma **la rilettura scrive solo con `CATALOG_RELINK=apply`**: con `count`, che è il default, conta e
basta. A mano: `node dist/ops.js relink --apply`. Un test fa tutto il giro, dal seed alla riga riletta. L'abbinatore
passa alla versione 3.

**Accanto alla fonte l'autore si scrive solo se è un altro.** Molti siti firmano le ricette con il proprio nome, e si
leggeva «Da GialloZafferano · GialloZafferano». Il confronto ignora maiuscole e spazi ai bordi. Il dato salvato non
cambia.

**Ritorno alla versione precedente.** Nessuna migrazione. Gli alimenti nuovi restano nel catalogo, ma il seed vecchio
toglie i sinonimi nuovi: la sua rilettura segna «da rivedere» le righe che li usano.

## Cheddar, formaggi stranieri e il peso di una fetta (24/12/2026)

Nello smash burger per 2 della proprietaria «Cheddar», 4 fette, era «ingrediente non riconosciuto», e il costo
diceva «6 ingredienti da confermare» su 9 con il listino Esselunga caricato. Le scelte sono **decise su delega della
proprietaria, 24/12/2026, si può cambiare**.

- **Formaggi nuovi**, tutti a peso, reparto latticini e uova, con latte certo: cheddar, gouda, camembert, maasdam
  (anche «leerdammer»), fontal, halloumi, manchego, roquefort, raclette, montasio, quartirolo, primo sale, fiocchi di
  latte (anche «cottage cheese»). Il catalogo arriva a 515. Feta, brie, emmental, edamer, groviera, asiago, fontina
  c'erano già. Sinonimi nuovi: «sottiletta» e «sottilette» sono formaggio a fette, «philadelphia» è formaggio
  spalmabile, «gruyere» senza accento è groviera. Prima «fiocchi di latte» finiva vicino al sale in fiocchi, con un
  avviso sul latte.
- **«A fette» e «affettato» si tolgono** anche per cheddar, gouda, maasdam, fontal e groviera, come per gli altri
  formaggi da taglio. «Cheddar grattugiato», «salsa cheddar» e «2 fette di formaggio» restano non riconosciuti: non
  si sa quale prodotto.
- **Una fetta di formaggio confezionato pesa circa 20 g**: formaggio a fette, cheddar, emmental, edamer, gouda,
  maasdam, fontal, provola, scamorza, provolone, asiago, fontina, groviera. È una conversione dell'alimento come la
  fetta di pane o di prosciutto, con provenienza «stima editoriale», e il preventivo la scrive tra le ipotesi della
  riga. Le confezioni da 150–200 g in vendita hanno 8–10 fette. Non la mozzarella: una fetta tagliata da una
  mozzarella non ha un peso tipico. Anche **una sottiletta è un pezzo da 20 g**, così «4 sottilette» ha un prezzo.
- **Una foglia di lattuga pesa circa 15 g** (stima editoriale): con il cespo da 300 g già registrato, «2 foglie» di
  insalata sono un decimo di cespo, e si compra un cespo.
- Nei listini i formaggi nuovi stanno sullo scaffale dei formaggi e con le marche dei formaggi
  (`product-shelves.ts`, `product-brands.ts`). «Fontal» nel corpus dei prodotti adesso è fontal, non più una trappola.
- L'abbinatore passa alla versione 4.

**I 6 da confermare.** Ricostruiti con prodotti inventati, uno per alimento, tutti con un prezzo
(`packages/domain/src/cost/smash-burger.test.ts`): erano il cheddar non riconosciuto, «2 foglie» di insalata senza un
peso per foglia, e i quattro «q.b.» (pepe nero, cetriolini, maionese, ketchup). Nessuno era una scelta tra prodotti:
non c'era un «caso chiaro» da scegliere da soli. Adesso ne restano 4, i «q.b.». Contarli come una confezione
ciascuno sarebbe inventare una quantità, e il 24/12 si era già deciso che restano da confermare con il prezzo di una
confezione in grigio («Un rotolo è una confezione»): resta così. I 2 prezzi mancanti dipendono dal listino di
produzione, che qui non si apre.

**Ritorno alla versione precedente.** Nessuna migrazione. Gli alimenti nuovi restano nel catalogo, ma il seed vecchio
toglie i sinonimi nuovi: la sua rilettura segna «da rivedere» le righe che li usano.

## Frigo, passo 5: il ritmo e la simulazione (22/12/2026, issue #41)

Il quinto passo del §10 di `docs/algoritmi/frigo.md` (§5, §7.1, §9, A.4, A.8). **La simulazione non raggiunge gli
obiettivi del §9.2, quindi le stime restano spente**, come dice quel paragrafo: niente «Sta finendo» per stima, niente
data di fine, niente quantità stimata. **Nell'app non cambia niente**: né nelle pagine né nell'API. Le scelte aperte
sono **decise su delega della proprietaria, 22/12/2026, si può cambiare**.

**Cosa c'è.**

- `packages/domain/src/pantry/estimate.ts`: il ritmo imparato dai cicli, il livello, la fine con la sua finestra, la
  fiducia, il motivo per ricomprare. È una funzione pura che legge fatti e non scrive niente. `packages/domain` **non la
  esporta**: finché è spenta, l'app non la può usare per sbaglio.
- `packages/domain/src/pantry/simulate.ts` e `pnpm --filter @boh/domain sim:frigo`: un anno in case finte, 10 scenari,
  50 semi fissi ciascuno, circa 25 secondi. Sta nei test normali, che fissano **quali obiettivi manca ogni scenario**:
  l'A.8 voleva un test che fallisce fuori obiettivo, ma sarebbe sempre rosso. Così invece fallisce se cambia
  qualcosa, in peggio o in meglio.

**«Prima ne avevi?» non esce finché le stime sono spente** (decisa su delega della proprietaria, 22/12/2026, si può
cambiare). Chiederebbe una cosa che non serve ancora a niente di visibile. Torna insieme alle stime, chiesta **una volta
sola per alimento**, anche se nella lista ha due righe. La stima la sa già leggere (`before`).

**I numeri** (il nostro, con le domande; in grassetto fuori obiettivo). «Senza avviso» è sul modo «solo Finito»; i falsi
allarmi sono con il 90% delle ricette segnate / gli altri; «crescita» è la scorta dell'ultimo trimestre sul secondo;
le domande sono a settimana per persona.

| Scenario | Finiti all'anno, da solo Finito a noi | Senza avviso (≤ 30%) | Falsi allarmi (≤ 30% / 50%) | Crescita (≤ 110%) | Errore data (≤ 25%) | Finestra giusta, alta / media (≥ 80% / 60%) | Domande (≤ 3) | Utili (≥ 20%) | Cicli (≤ 2) |
|---|---|---|---|---|---|---|---|---|---|
| Casa regolare | 16,0 → 4,2 | 29,8% | **30,4%** / 46% | 105% | 17% | 91% / 83% | **5,6** | **6%** | 1,5 |
| Casa irregolare | 15,0 → 4,5 | **32%** | **38%** / **59%** | **110,02%** | **30%** | **78%** / 69% | **5,7** | **6%** | 1,5 |
| Vacanza | 15,4 → 4,0 | 29,5% | 29% / **52%** | **110,1%** | 19% | 89% / 80% | **5,3** | **6%** | 1,5 |
| Ospiti | 16,7 → 4,5 | **32%** | 29% / 49% | 107% | 19% | 90% / 82% | **5,7** | **6%** | 1,5 |
| Una cosa nuova | 15,9 → 4,2 | **30,1%** | 29,7% / 46% | 107% | 17% | 91% / 83% | **5,5** | **7%** | 1,4 |
| Confezioni che cambiano | 13,1 → 3,1 | 26% | **31%** / **50,2%** | **162%** | 16% | 93% / 85% | **5,3** | **8%** | 1,4 |
| Nessuna ricetta segnata | 15,5 → 3,9 | 28% | — / **51%** | 107% | 21% | 93% / 90% | **5,9** | **6%** | 1,6 |
| Ricette segnate (90%) | 15,5 → 4,3 | **33%** | **33%** / — | **112%** | 13% | 92% / 74% | **5,0** | **6%** | 1,4 |
| Casa di tre persone | 16,0 → 3,5 | 25% | **40%** / **53%** | **112%** | 17% | 91% / 81% | **3,5** | **5%** | 1,3 |
| Cibi freschi con scadenza | 26,0 → 12,3 | **57%** | 18% / 26% | 100% | 17% | 92% / 83% | **5,8** | **9%** | 1,7 |

- **Il metodo funziona, ma non abbastanza**: tranne i freschi, le cose finiscono da tre a quattro volte e mezzo meno. Le
  date sono giuste e la fiducia è onesta dappertutto tranne nella casa irregolare, la partenza è veloce. Senza domande:
  senza avviso 36–41%, falsi allarmi 19–28% / 39–51% (freschi 65%, 13% / 19%).
- **Le domande sono il problema più grande**: mancano l'obiettivo in tutti gli scenari. Quasi sempre la risposta è «ce
  n'è ancora».
- **I cibi freschi sono il caso peggiore**: i finiti si dimezzano soltanto, perché molta roba si butta prima di
  mangiarla. Se ne usa prima della data il 32%, contro il 78% di «solo Finito». La quantità proposta copre fino alla
  spesa dopo la prossima e non guarda quanto dura il cibo: se ne compra troppo.
- **Se «da usare presto» aiuti non è dimostrato**, quindi quell'obiettivo non conta come raggiunto. Sui 50 semi della
  verifica se ne usa in tempo 1,8 punti in più (errore standard 0,5), sugli altri 20 la differenza non si distingue dal
  caso.
- **Confezioni che cambiano**: la scorta cresce del 67% anche con «solo Finito», perché le confezioni sono più grandi. Quella
  casella non distingue l'accumulo. Conta lo stesso come mancata: l'obiettivo non si allarga a posteriori.
- **Gli intervalli tra acquisti** si inseguono da soli, come dice il §5.3: non finisce quasi niente, ma il 95–96% degli
  avvisi è falso (metà, per i freschi) e la scorta cresce di 16–21 volte. La prova in Python
  (`docs/algoritmi/prove/frigo_prova.py`) divide la quantità appena comprata per i giorni dall'acquisto prima, invece di
  quella comprata allora: la sua riga «Intervalli tra acquisti» (§9.3) ha questo errore. La conclusione non cambia.

**I valori restano quelli di partenza**: α 0,3, soglia 35%, irregolarità dei giorni 0,7, «Sta finendo» un ottavo di
confezione. Provati su altri 20 semi (`sim:frigo --try`), così la scelta non si adatta ai semi della verifica, nessun
altro valore raggiunge tutto:

| Cambio | Obiettivi mancati, somma dei 10 scenari | Senza avviso | Falsi allarmi | Domande | Utili |
|---|---|---|---|---|---|
| nessuno | 38 | 31% | 30% / 48% | 5,4 | 7% |
| α 0,2 | 34 | 32% | 28% / 46% | 5,4 | 7% |
| α 0,4 | 44 | 32% | 31% / 50% | 5,4 | 6% |
| soglia 25% | 45 | 28% | 38% / 58% | 5,3 | 6% |
| soglia 45% | 36 | 36% | 23% / 38% | 5,4 | 7% |
| soglia 55% | 34 | 41% | 16% / 24% | 5,3 | 9% |
| irregolarità 0,5 | 38 | 32% | 29% / 48% | 5,3 | 7% |
| irregolarità 0,9 | 36 | 31% | 32% / 48% | 5,5 | 7% |
| «Sta finendo» 1/16 | 42 | 31% | 33% / 48% | 5,4 | 7% |
| «Sta finendo» 1/5 | 41 | 33% | 29% / 47% | 5,5 | 7% |
| domande solo da 2 giorni prima della spesa prevista | 27 | 34% | 26% / 46% | 2,1 | 13% |
| domande solo dal giorno della spesa prevista, finché non si fa | 23 | 37% | 23% / 43% | 0,9 | 16% |
| da 2 giorni prima, soglia 25% | 33 | 31% | 33% / 56% | 2,1 | 12% |
| da 2 giorni prima, soglia 45% | 24 | 38% | 20% / 34% | 2,1 | 13% |

**Da decidere con Bianca** prima di riprovare (cambia il documento, non solo i valori):

1. **Chiedere solo vicino alla spesa?** La prova in Python lo faceva (due giorni prima); l'appendice A.5 non lo dice
   più. Porta le domande sotto le 3 a settimana, ma quelle utili restano sotto il 20% e i finiti senza avviso salgono.
2. **Una quantità proposta che guarda quanto dura il cibo**, almeno per i freschi? Oggi lì la stima fa buttare molto di
   più di «solo Finito».
3. **Gli obiettivi sono quelli giusti?** Meno finiti e meno falsi allarmi tirano da parti opposte: con questi dati
   sembra di dover scegliere quale conta di più. E la crescita della scorta va misurata in un altro modo quando cambiano le
   confezioni.

**Per accendere le stime servirà anche** la lettura degli eventi della dispensa dal database verso `StapleEvent`, e
«Prima ne avevi?» negli acquisti: non ci sono, perché oggi non li userebbe nessuno.

**Scelte nella stima.**

- Le quantità sono in `decimal.js`; ritmo, varianza e probabilità sono numeri normali: sono statistiche.
- **Due punti fermi nello stesso giorno sono uno**: il secondo richiude il ciclo che il primo aveva chiuso.
- **«Prima ne avevi?» vale una volta al giorno per alimento**, prima di sommare gli acquisti di quel giorno: con due righe
  della stessa spesa il ciclo si chiuderebbe due volte e una confezione sparirebbe.
- **Finito, e ricomprato giorni dopo**: il ciclo nuovo parte dall'acquisto, perché in mezzo non c'era niente da usare.
- **Il primo acquisto parte da zero.** «Buttato» fino all'ultimo riparte da zero senza insegnare niente: non si sa quanto
  se n'era usato prima.
- **Una quantità sconosciuta o in un'altra unità** rompe il ciclo, che si scarta.
- La quantità proposta usa il ritmo solo con fiducia media o alta; se no, una confezione. Oltre 730 giorni non si dà una
  data.

**Scelte nella simulazione** (il §9 non le fissa).

- Spesa ogni 5–9 giorni; giorni irregolari con una distribuzione gamma, o chi quadrato nella casa irregolare; due vacanze
  di 10 giorni, due settimane di ospiti; confezioni che crescono di 1,5–2 volte; una cosa nuova al giorno 90; «finito» in
  «Prima ne avevi?» sotto il 5% di una confezione.
- **Un finito**: si mangia l'ultimo pezzo, oppure l'ultimo si è buttato e, prima della spesa dopo, qualcuno lo avrebbe
  mangiato. È «senza avviso» se non era già da ricomprare. Vale uguale per tutti i modi, dopo i primi due cicli.
- **Un falso allarme**: un acquisto suggerito, di una cosa non segnata finita, quando quello che c'è **e si può mangiare
  entro la sua data** bastava fino alla spesa dopo con il 30% di margine. La prova in Python aveva un margine più largo,
  per questo i suoi numeri sembrano migliori.
- **Le domande arrivano prima della spesa** del giorno (§7.2). Dopo tre ignorate di fila, sette giorni interi senza.
- **La scorta** si misura sempre in confezioni della prima misura, cioè in grammi: contando le confezioni vere, quelle più
  grandi nasconderebbero una crescita.

**Ritorno alla versione precedente.** Nessuna migrazione e nessun cambio nell'app.

## Codice a barre, passi 2–4: dal codice al prodotto e all'alimento (22/12/2026, issue #42)

I passi 2, 3 e 4 di `docs/algoritmi/codice-a-barre.md` §H: tabelle (migrazione 0040), `POST /barcode-lookups`,
`PUT /barcode-foods` e la lettura da Open Food Facts, **spenta**. Solo API: nessuna pagina la usa ancora.
Quello che segue è **deciso su delega della proprietaria, 22/12/2026, si può cambiare**.

**Diverso dal progetto.**

- **`PUT /barcode-foods` ha il codice nel corpo**, non nell'indirizzo: gli indirizzi finiscono nel log delle
  richieste accanto alla sessione, i corpi no.
- **`kind` è vuoto per un numero sbagliato**: non è di nessun tipo.
- **`allergensAttribution`** in più: gli allergeni possono essere di Open Food Facts anche quando il prodotto è di una
  catena, e vanno attribuiti a chi li ha scritti.
- **Il giorno, non l'ora**, in `off_products.checked_at` e nell'ultima lettura riuscita che `GET /sources` mostra a
  tutti: con l'ora direbbero quando qualcuno ha scansionato.
- **Dieci richieste negli ultimi 60 secondi**, invece del secchiello di gettoni, che ne lascerebbe partire quasi venti
  in un minuto. In fila stanno in quattro; chi arriva dopo riceve subito `source_unavailable`.
- **Il nome propone già l'alimento** (§4, passo 4): l'abbinatore dei prodotti ora c'è (`docs/algoritmi/prodotti.md`). Il
  passo 3 (categorie) è scritto ma la sua tabella è vuota fino al passo 7 dei lavori.
- **Un «product_type» diverso** (un detersivo) vale come «non ce l'hanno». Una risposta con un altro codice è un
  errore, mai mostrata.

**Scelte dove il progetto taceva.**

- Un abbinamento pubblico, anche rivisto, si **conferma** sempre la prima volta: solo la tua scelta su quel codice no.
  Un prodotto tuo già abbinato a un alimento lo propone come «scelta tua», ma la conferma serve lo stesso.
- Se prodotti diversi con lo stesso codice portano a **alimenti diversi**, non si propone nessuno dei due, nemmeno se il nome ne indica
  uno: sono i primi candidati.
- Se una persona ha detto **«Nessuno di questi»** per un prodotto con quel codice, categoria e nome non propongono più
  niente, nemmeno tra i candidati. Contano ancora le scelte fatte da persone.
- L'**avviso allergeni** ferma anche una scelta vecchia tua, fatta prima di conoscere l'etichetta. L'alimento fermato
  resta il primo tra i candidati, perché si può usare per una volta. Le **tracce** non fermano niente. Un alimento con gli
  allergeni non ancora rivisti non si può confrontare: niente avviso, ma l'etichetta si vede.
- Un candidato **tolto per gli allergeni** si dice: l'avviso nomina il primo.
- Una voce di allergeni **che non sappiamo leggere** segna l'etichetta come incompleta: avviso sempre, conferma ogni
  volta. La scelta però si ricorda, perché niente la contraddice. Le parole italiane trovate in un'altra lingua contano,
  ma l'etichetta resta incompleta.
- Una pagina di Open Food Facts **senza nome** vale «non trovato», ma i suoi allergeni si tengono e fermano gli alimenti
  sbagliati. Una risposta senza nome, o «non ce l'hanno», aggiunge a quelli già noti e non ne toglie; una pagina intera li
  sostituisce.
- Con Open Food Facts **spento**, della copia già salvata restano validi solo gli allergeni, con la loro fonte: servono
  per avvisi e rifiuti. Nome, categorie e quantità non si usano, e non parte nessuna richiesta.
- Una riga tua **senza nome** ricorda solo l'alimento: il prodotto si cerca come sempre.
- Il **codice stampato dal negozio** (inizia con 2) vale per la catena del negozio scelto. Senza una catena la scelta
  non si può ricordare e la richiesta è rifiutata, con il perché.
- I **prezzi solo in offerta** non si mostrano, come nella ricerca dei prodotti.
- Un alimento altrui o inesistente risponde 404; un id **scritto male nel corpo** risponde 422, come in tutte le altre
  richieste del sito.
- I codici ricordati sono in «Scarica i tuoi dati» e spariscono con l'account.
- Nei file delle associazioni delle catene un **codice con l'ultima cifra sbagliata** ferma il seed.

**La coda dell'operatrice**: `GET /operator/catalog/barcode-proposals` elenca i codici che due persone o più hanno
collegato allo stesso alimento pubblico, con il numero di persone e mai chi né i nomi scritti. Accanto ci sono il
collegamento pubblico di oggi, che approvando si sostituisce, e quante persone hanno scelto altro («non è un alimento»
compreso; gli alimenti privati si contano senza nominarli). `…/approve` lo propone a tutti. Approvare due volte è come una.

**Non fatto, apposta.**

- Pagina dell'operatrice per questa coda, e «Scarta» una proposta.
- Pulizia delle copie vecchie in `off_products`: non hanno dati di persone, e una copia vecchia serve quando loro non
  rispondono.
- Il server di prova di Open Food Facts chiede un accesso (pubblico, scritto nella loro documentazione) che non
  mandiamo: nessuno lo usa ancora, i test hanno risposte scritte a mano.
- La pausa dopo gli errori è in memoria: un riavvio la dimentica. L'app è un solo processo.
- Un tetto ai codici che una persona può ricordare: le scritture hanno già il limite al minuto.
- `product_matches` non cambia mai da qui: scegliere un alimento per un codice non cambia nessun preventivo.

**Ritorno alla versione precedente.** La migrazione 0040 aggiunge soltanto: tre tabelle, un indice e colonne che possono
restare vuote. La versione di prima ci gira sopra senza vederle.

## Frigo, passo 7: i collegamenti (22/12/2026, issue #41)

Il §8 di `docs/algoritmi/frigo.md`: la dispensa parla ai consigli e alla lista della spesa. Le scelte qui sotto sono
**decise su delega della proprietaria, 22/12/2026, si può cambiare**. Nessuna migrazione.

**«Da usare presto» nei consigli.** C'era già solo nel calendario («Proposte per questo posto» e «Riempi i giorni vuoti»).
Ora lo stesso fattore e la stessa frase (`packages/domain/src/recommend/expiry.ts`) valgono anche in home, Sorprendimi e ruota.

- **Quale dispensa**: in Sorprendimi quella scelta nella ricerca; in home e sulla ruota quella in uso o, se è una sola,
  quella; se una dispensa non si è potuta leggere non è detto che sia una sola, e non se ne usa nessuna. Più dispense non si
  sommano: «usa gli spinaci» che stanno in un'altra casa non serve.
- **Non si aspetta la dispensa per più di un secondo circa**: poi la home chiede le idee senza, e non le cambia più finché la
  pagina è aperta. Sulla ruota il secondo parte quando si preme.
- **Nelle stanze no**: chi c'è vedrebbe cosa scade a casa di un altro.
- **La frase** è «Usa spinaci, da finire entro domani», senza articolo: il catalogo non sa quale mettere.
- **Conta solo una data scritta o confermata**, da oggi a tre giorni. Una cosa scaduta non spinge niente.
- **È un peso, non un filtro**: allergie e diete tolgono la ricetta prima, «Non rifarei» vale zero e zero resta.
- **Sulla ruota** il motivo vale solo per il giorno in cui l'idea è uscita: la ruota resta salvata, «entro domani» no.
- **Non ancora**: quanto del lotto usa la ricetta, la quota di ingredienti che hai già e il costo (`consigli.md` §5.5).
- La dispensa si rilegge al massimo ogni 30 secondi: un lotto appena finito può spingere ancora per quel poco.

**La riga «da controllare».** Prima diceva solo «non sappiamo se quello in dispensa basta» e restava lì. Ora chiede, e risponde un tocco:
**«C'è»** la sposta in «Ci sono già», **«Da comprare»** la mette in lista con quantità e prezzo.

- **Quando si chiede**: la dispensa ha l'alimento ma non si sa quanto; la ricetta non dice quanto («q.b.») e in dispensa
  qualcosa c'è; oppure il lotto non ha data ed è lì da più della durata più lunga che il catalogo dà per quel posto.
- **Quello che manca di sicuro non si chiede**: un lotto vecchio fa la domanda solo se, con la quantità scritta, il
  bisogno sarebbe coperto. Con 100 ml di latte vecchio e 500 da usare, si comprano 400 ml come prima.
- **L'età** si conta da «aperto il» o, se non c'è, dall'ultima volta che il lotto è stato toccato: una spesa riempie lo stesso lotto,
  e contare dalla creazione direbbe vecchio il latte di ieri. Serve solo a fare la domanda: una data confermata vince
  sempre, e una durata del catalogo non dice mai che una cosa è scaduta.
- **Finché nessuno risponde** la riga non ha prezzo e il totale lo dice a parte: «1 riga da controllare e 2 senza prezzo».
- **La risposta sta sulla riga** (dentro `content`), non tra le conferme della lista: lì un tocco ricalcolerebbe anche le altre
  righe, e quella con «C'è» sparirebbe senza poter cambiare idea.
- **La dispensa non cambia**: nessuno ha detto quanto ce n'è. «Ne ho ___» non c'è: la quantità si corregge lì.
- **Si cambia idea** da «Ci sono già» o con «C'è già» nelle modifiche della riga, finché non è nel carrello. Due persone insieme: vince
  la prima, l'altra vede la riga aggiornata.
- **Quando la lista si aggiorna**, «Da comprare» resta finché c'è il dubbio; «C'è» resta finché non serve di più, poi si richiede.
- **Una spunta vuol dire comprata**: se qualcuno spunta una riga che un altro aveva già messo in «Ci sono già» (il telefono
  era senza rete), la risposta diventa «Da comprare» e la riga torna normale, nel carrello.
- **Una confezione per due righe** (uova e tuorli) sta su una sola: quella che si compra comunque o, se sono tutte in dubbio,
  la prima. L'altra dice «già nella confezione di un'altra riga» e non conta come prezzo mancante. Se una confezione non basta
  più, la riga in dubbio ha solo quelle in più; se quella con la confezione diventa «C'è», la confezione passa all'altra.
  Se insieme servirebbe un prodotto diverso da quello già in lista, il prezzo resta mancante.
- **Nelle stanze** risponde chiunque ne faccia parte, e si chiede solo per le quantità sconosciute: l'età di quello che ognuno
  porta non si dice agli altri.
- Il preventivo e la ricerca non cambiano. Le liste già fatte chiedono dal prossimo aggiornamento.

**Il passo 6, la domanda del giorno, non si costruisce.** Serviva a imparare il ritmo con cui le cose finiscono, ma nella
simulazione le stime mancano gli obiettivi del §9.2 (PR #155) e restano spente: chiederemmo qualcosa ogni giorno senza che si veda a cosa
serve. L'unico caso utile da solo, una cosa con quantità sconosciuta e più vecchia del solito, si chiede nella lista, quando la risposta
cambia la spesa. Se un giorno le stime si accendono, il §7.2 resta il punto da cui ripartire.

**Ritorno indietro.** La versione di prima ignora la domanda sulla riga: quelle senza risposta tornano «non sappiamo se quello in
dispensa basta», quelle con «C'è» stanno sotto «Già acquistato, non più necessario». Aggiornando la lista lì, le risposte si perdono.

## La lista guidata (22/12/2026, issue #34)

La proprietaria ha chiesto una creazione guidata della lista: una lista fatta da sola con quello che
manca, da cambiare dopo. E ha detto che la pagina della lista oggi confonde. Ci ha lasciato le scelte.
Il disegno è in `docs/algoritmi/spesa.md` §3.6.

- **Un'azione sola in «Boh, lista»: «Fai una lista».** Apre una pagina sola (`/liste/nuova`), non dei
  passi: di chi è, da dove prende le cose, cosa entrerà, «Crea la lista». Niente si scrive prima del tocco.
- **Le fonti si vedono solo se hanno qualcosa.**
  - Le ricette del calendario da oggi a domenica (di domenica fino alla domenica dopo): già scelte. Senza
    ricette resta una riga chiusa per cambiare i giorni.
  - «Da ricomprare» della dispensa: tutte già scelte. Sono solo fatti; le stime restano spente.
  - Le righe scritte a mano: ci sono sempre, così chi non ha calendario né dispensa fa una lista subito.
  - Una ricetta si aggiunge dopo, come oggi.
- **Dispensa e negozio** sono quelli in uso; per una lista di casa una dispensa della casa; quando
  entrano le ricette del calendario quella del calendario, e lo stesso quando non ce n'è una in uso.
  Si cambiano in una riga chiusa.
- **Ricetta e «Da ricomprare» dello stesso alimento restano due righe**, come già in «In lista» e «Fai la
  spesa»: unirle farebbe perdere un bisogno (togliendo la ricetta sparirebbe la scorta). Una riga
  scritta a mano uguale a un'altra (maiuscole e spazi a parte) non entra due volte.
- **Una lista può restare senza ricette.** Prima «Togli» sull'ultima ricetta era spento; ora una lista
  può avere solo righe a mano e da ricomprare, quindi l'ultima ricetta si toglie e le altre righe restano.
- **La pagina della lista mette prima quello che si compra**, per reparto. Tutto il resto sta in righe
  chiuse: già in dispensa, già comprato, aggiungi a mano, ricette, negozio e dispensa, gestisci (copia, stampa, rinomina…).
- **Niente migrazione.** Un nuovo endpoint, `POST /shopping-lists/guided`, con la chiave di idempotenza
  e gli stessi lucchetti di «Fai la spesa» (casa, calendario).

*Deciso su delega della proprietaria, 22/12/2026, si può cambiare.*

## «Leggi i passi» in modalità cucina (23/12/2026)

Richiesta della proprietaria: sentire i passi mentre si cucina, passo dopo passo. Questa parte usa la voce del dispositivo
(`speechSynthesis`); la voce personale registrata è venuta dopo («Una voce personale per i passi», in fondo).

**Deciso dalla proprietaria (23/12/2026), per la voce personale.** La sente chiunque abbia fatto l'accesso; mai gli anonimi.
I file si servono solo con una sessione valida, senza link pubblici. Non si sprecano risorse: solo le ricette
che servono, ogni testo una volta sola, con un tetto.

Le scelte qui sotto sono **decise su delega della proprietaria, 23/12/2026, si può cambiare**.

- **Spento all'inizio**, e la scelta si ricorda sul dispositivo, non nell'account: il telefono in cucina può leggere e il
  computer no. Chi usa uno screen reader così non sente tutto due volte; il passo non è `aria-live`.
- **Solo una voce italiana.** Prima quelle del dispositivo, poi quelle in rete, che possono mandare il testo del passo a chi fa
  il browser. Se non ce n'è nessuna lo diciamo e non leggiamo: un italiano letto da una voce inglese non si capisce.
- **Scheda nascosta: la lettura si ferma e non riparte da sola.** Una voce che continua o ricomincia da una scheda che non si
  vede sorprende; al ritorno c'è «Rileggi». Il suono dei timer resta, il loro nome a voce no.
- **Dopo un ricaricamento** il browser può volere un tocco: lo scriviamo, e il primo tocco sulla pagina fa partire la lettura.
  «Ferma» compare solo quando il suono è cominciato davvero.
- **Un timer finito** suona subito; il suo nome si dice dopo il passo in corso, e sopravvive a un cambio di passo. «Ferma»
  zittisce tutto, anche i nomi in attesa; «Azzera» toglie quello del suo timer. Dopo «Ho finito» la voce tace: restano il
  suono e l'avviso scritto.
- **La sezione si dice quando cambia** rispetto all'ultima sentita fino in fondo.
- **Se il motore vocale perde una frase** la ripetiamo una volta sola; se non parte nemmeno allora, lo diciamo. Se non segnala
  mai la fine, dopo un tempo largo passiamo alla frase dopo.
- **Il testo si prepara nel dominio** (`speakableText`): unità, frazioni e intervalli diventano parole; quello che non è sicuro
  resta com'è, e il testo mostrato non cambia. «3/4 cucchiai» può voler dire «3 o 4», e «1/2 cucchiai» «1 o 2»: non
  diventano «tre quarti» e «mezzo». «3-4» si legge «3 o 4»; un intervallo più largo resta un intervallo («per 20, fino a 40
  minuti»).
- **Una frase per volta**: alcune versioni di Chrome si fermano dopo circa 15 secondi di testo.
- **Il riconoscimento vocale** (dire «avanti») non c'è. Provato il 23/12/2026: troppi falsi «avanti». Riprovato il 25/12/2026 con una
  parola di richiamo: vedi «Comandi a voce in cucina: la prova sul dispositivo», in fondo.

## La pagina di un negozio (23/12/2026)

La proprietaria, 23/12/2026: «la pagina dei negozi è tipo una lista infinita e non mi piace». Mostrava fino a 100 prodotti in ordine
alfabetico, tagliati senza dirlo, e i primi erano luci LED e tappetini per animali.

**Solo cibo. Deciso dalla proprietaria, 23/12/2026**: «non devi mostrare cose che non sono alimentari, solo quello che matcha
i cibi». Nelle pagine dei negozi un prodotto c'è solo se è abbinato a un alimento, con un abbinamento approvato che chi
guarda può vedere. Vale per i reparti, per la ricerca e per i numeri, e lo decide l'API
(`/sales-contexts/:id/departments` e `/sales-contexts/:id/products`), non la pagina. Il campo «Aggiungi a mano» della
lista, dal 28/12/2026, cerca invece tra tutto quello che il negozio vende: lì servono anche i bicchieri. Quindi:

- «45 cibi con prezzo» (`coverage.pricedProducts`) conta la stessa cosa in ogni pagina: cibi abbinati con almeno un prezzo
  intero in quel negozio. Il numero grezzo resta solo nell'API di caricamento dei cataloghi, per chi li carica.
- La ricerca guarda nome e marca del prodotto e anche il nome del cibo, i suoi sinonimi e la sua famiglia: «pasta» trova gli
  spaghetti, non «Adesivo in pasta per protesi».
- Un negozio senza abbinamenti dice una frase sola, senza un campo di ricerca che non può trovare niente.
- I prodotti scritti a mano hanno già il loro alimento: chi li ha inseriti li vede, gli altri no.
- Le pagine dell'operatore vedono ancora tutto: gli abbinamenti si correggono lì. Anche `GET /products` vede tutto, ma il
  sito non la usa più: resta solo per le pagine già aperte con la versione di prima.

**Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **Soglia: una pagina, 20 cibi** (`STORE_PRODUCTS_PAGE`). Fino a 20 si mostrano subito, senza reparti né ricerca; da 21 in su
  ci sono la ricerca e i reparti chiusi. Un reparto e una ricerca portano 20 cibi alla volta, con «Mostra altri».
- **Reparti e parole della lista della spesa**: «Ortofrutta», non «Frutta e verdura». Un prodotto abbinato a cibi di due
  reparti sta nel primo dei due, così i numeri sommati fanno il totale. Un alimento senza reparto sta in «Altro».
- **L'ordine è per nome, quantità e identificativo**, e la pagina dopo parte dall'ultimo visto: nessun cibo salta o si ripete.
- **Come si cerca.** Ogni parola scritta deve stare all'inizio di una parola del nome, della marca o del cibo, senza badare ad
  accenti, apostrofi e maiuscole: «caffe» trova «CAFFE' MACINATO», «spaghetti barilla» trova gli spaghetti di quella marca.
  Almeno una parola deve dire che cos'è: ciò che segue «a», «al», «alla», «con» descrive e basta, nei prodotti come nei cibi.
  Così «pasta» non trova «Patate a pasta gialla» e «latte» non trova «cioccolato al latte». «Di» invece nomina («trancio di
  tonno» è tonno), tranne dopo un cibo fatto con un altro: «farina di riso» non è riso, «olio di oliva» non è olive. L'elenco è
  in `apps/api/src/pricing/store-products.ts`. Chi scrive il nome intero trova comunque il prodotto.
- **Due prezzi nello stesso giorno**: vince quello scritto da chi guarda, che non ha un'ora e perciò perderebbe sempre; poi il
  più recente. Vale anche per il costo delle ricette (`latestObservations`). Un prezzo di un giorno dopo vince come prima.
- **«Non usare un negozio» resta una scelta**: si salva vuota, non cancellata, così nessuna pagina ne propone uno da sola.
- **Il negozio proposto da solo si vede anche qui**: chi non ha mai scelto e ha un solo negozio con i prezzi lo trova già in uso
  nelle pagine dei negozi, con la stessa frase di «Costo». Conta i cibi: un negozio con prezzi ma senza abbinamenti non si propone.
- **Le fonti solo per chi ha un account** valgono anche per reparti, ricerca e numeri: un ospite non vede niente di loro.
- **Negozi** (la pagina è cambiata lo stesso giorno: «Negozio e prezzi, da capo»): **i primi 5**, poi «Mostra altri» ne aggiunge 5, sia per quelli vicini sia per l'elenco. Quello in uso sta in cima e
  non si ripete nell'elenco, tranne quando lo cerca il filtro. L'API ne manda al massimo 50: a 50 la pagina lo dice.
- **«Inserisci un prezzo» sta dopo i cibi**: la pagina si apre più spesso per guardare che per scrivere.
- **L'avviso in fondo** dice com'è oggi: alcuni prezzi vengono da cataloghi caricati e ancora da verificare, altri li inserisce
  chi usa il sito, nessuno si aggiorna da solo.

**Ritorno alla versione precedente.** Nessuna migrazione. Con 5.000 prodotti sintetici in un negozio la prima versione di
queste letture stava sotto i 60 ms sulla macchina di sviluppo: nessun indice nuovo. La ricerca è cambiata dopo quella misura.

## Una voce personale per i passi (23/12/2026)

La parte del sito del progetto in `docs/algoritmi/voce-cucina.md`: chi ha un account sente i passi con una voce personale
quando l'audio c'è, gli altri con quella del dispositivo. Chi genera l'audio sta fuori da questo repository e il sito non lo
chiama mai. Senza `VOICE_TOKEN` non cambia niente.

**Già deciso dalla proprietaria (23/12/2026):** la sente chiunque abbia fatto l'accesso, mai gli anonimi; niente link pubblici;
non si sprecano risorse. Il resto è **deciso su delega della proprietaria, 23/12/2026, si può cambiare**:

- **L'audio sta in Postgres** (`bytea`), non in un volume: la produzione conserva e copia ogni notte solo il database, quindi
  sopravvive ai deploy senza toccare la macchina. Con il tetto di 300 MB il database lo regge; il prezzo è che ogni
  backup può crescere di altrettanto e tiene l'audio cancellato fino alla sua scadenza (14 giorni).
- **Le ricette private restano fuori del tutto**, anche per chi le ha scritte. L'interruttore per includerle è lavoro futuro.
- **La stessa risposta, `404`**, per chi non ha un account, per una ricetta che non può vedere e per un audio che non c'è.
  Il browser sa se chiedere l'audio da `personalVoice` in `/me`: un ospite non fa nessuna richiesta.
- **L'elenco dei file è un `POST`** perché può segnare la ricetta nella coda. Si segna la ricetta e il giorno, non la persona.
- **Il tetto conta secondi stimati, alla consegna.** Un testo riconsegnato conta due volte: meglio fermarsi prima che dopo.
- **Se un pezzo del passo non avrà mai l'audio** (tre errori, o più di 2 minuti) non si chiedono nemmeno gli altri.
- **Se qualcosa va storto legge il dispositivo**, se può, dall'inizio del passo e senza messaggi. Senza rete subito, salvo i passi già scaricati; se il file tarda,
  dopo 2 secondi.
- **Niente `Range` né link ai file**: la pagina scarica il file intero (massimo 1 MB) e lo suona dalla memoria. Per questo la
  regola di sicurezza della pagina ammette `media-src 'self' blob:`.
- **La voce italiana del dispositivo non serve.** Prima serviva, perché è quella che subentra: così però chi non l'aveva non
  sentiva mai le registrazioni e la ricetta non entrava nemmeno in coda. Corretto il 23/12/2026 su richiesta della
  proprietaria: «dovrebbe farlo con la mia voce». Se per un passo non può leggere nessuno, la pagina dice perché, senza
  promettere quando. Chi non ha l'accesso vede quello che vedeva prima.
- **Una versione nuova dei passi** usa i file dei passi rimasti uguali; per gli altri legge il dispositivo finché non arrivano.
- **I test usano file muti e sintetici**, mai una voce vera.

**Ritorno alla versione precedente.** La migrazione 0042 aggiunge solo tabelle, che la versione di prima ignora. Per spegnere la voce
basta togliere `VOICE_TOKEN`; per cancellare anche i file, dopo averla tolta, `ops voice-delete-all --yes`.

## La spesa: prodotti ricordati (23/12/2026)

Il passo 3 di `docs/algoritmi/spesa.md` §11 (S5, issue #40): da una riga della lista si cambia prodotto, e la scelta vale anche
per le liste dopo. **Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **Una tabella sola**, `product_preferences`. La marca è quella dell'ultimo prodotto scelto per quell'alimento, in qualunque
  catena. Niente `ingredient_preferences` e niente preferenza per «bio» (A.4 le prevedeva): nessuna fonte dice in modo
  affidabile se un prodotto è bio. Per lo stesso motivo lo spareggio per marca della spec §12.3 non c'è: decide la scelta.
- **La scelta vale per tutta la catena**; in un negozio senza catena solo lì. Altrove conta la marca, poi il più economico, e la
  riga lo dice. Un prodotto esaurito o senza prezzo non conta.
- **La casa ha le sue scelte**, separate da quelle di ciascuno: nelle sue liste valgono solo quelle, e chiunque ci viva le cambia.
  Il pannello dice chi ha fatto l'ultima. Una lista portata in casa, o copiata da lì, tiene i prodotti ma non dice più di chi era la scelta.
- **Le scelte di una persona valgono anche nei costi delle ricette e nella ricerca**: il prezzo è di quello che compra davvero.
  Mai nei gruppi, dove direbbero agli altri che cosa compra; gli ospiti non ne hanno.
- **La differenza si dice solo tra prezzi ugualmente sicuri**: tra uno certo e uno indicativo non c'è un numero.
- **La scelta cambia subito tutte le righe di quell'alimento ancora da comprare nella lista aperta**; le altre liste la prendono al
  prossimo ricalcolo. Due righe che finiscono sullo stesso prodotto restano separate fino ad allora.
- **«Torna al più economico» toglie la scelta in tutte le catene**, altrimenti la sua marca continuerebbe a contare.
- **Non si cambia** una riga nel carrello, scritta a mano, già in dispensa, da integrare o senza prezzo, né una la cui confezione
  serve anche per un'altra riga. Un prodotto che finisce per servire due alimenti diventa una riga sola, che non dice di chi era la scelta.
- **Si vedono i primi 5 prodotti**, dal più economico per la quantità che serve, poi «Mostra tutti».

**Ritorno alla versione precedente.** La migrazione 0043 aggiunge solo una tabella, che la versione di prima ignora.

## La spesa: carte per catena (23/12/2026)

La prima metà del passo 4 di `docs/algoritmi/spesa.md` §11 (S8, issue #40). **Deciso su delega della proprietaria, 23/12/2026,
si può cambiare:**

- **«Ho la carta fedeltà di …» si dice da un negozio e vale per tutta la sua catena**, nella pagina del negozio e nel costo di
  una ricetta. Si salva solo la catena, mai il numero. Un negozio senza catena non ha la domanda.
- **Il motore non cambia** (A.5 prevedeva un elenco di catene): un calcolo è di un negozio solo, quindi il server guarda se chi
  calcola ha la carta di quella catena. Il confronto tra negozi farà un calcolo per negozio.
- **Vale nei costi, nelle proposte e nelle liste**, anche in quelle di casa: lì conta la carta di chi crea o ricalcola la lista.
  Prima le proposte non la guardavano mai. Nei gruppi no: lo direbbe agli altri.
- **Una lista già fatta non cambia da sola** quando si segna una carta: i prezzi nuovi arrivano la prossima volta che si
  ricalcola. Succede cambiando ricette, dosi, negozio o dispensa, o i pasti, e con «Aggiorna i prezzi» («La spesa: i prezzi che cambiano»).
- **L'interruttore di prima**, uno solo nel browser, resta per chi non ha un account. Per chi ce l'ha non conta più, nemmeno nelle
  liste che lo ricordano: la carta va segnata una volta per catena. A.5 lo teneva come riserva per un rilascio, ma avrebbe
  mostrato la casella accesa con le proposte a prezzo pieno, e in casa avrebbe dato la carta di uno a tutti.

**Ritorno alla versione precedente.** La migrazione 0044 aggiunge solo una tabella, che la versione di prima ignora.

## La spesa: il giorno della spesa (23/12/2026)

La seconda metà del passo 4 di `docs/algoritmi/spesa.md` §11 (S8, issue #40). **Deciso su delega della proprietaria, 23/12/2026,
si può cambiare:**

- **Si scrive nella lista, in «Ricette, negozio e dispensa»**, e come il negozio passa dall'anteprima. Creando la lista non si
  chiede: è una domanda in più che serve di rado. Senza un negozio il campo non c'è.
- **Contano le offerte valide quel giorno**, guardate a mezzogiorno. L'età di un prezzo si misura sempre da oggi.
- **La riga lo dice in tutti e due i versi**: «In offerta solo fino a giovedì 24 dicembre» (non contata) e «In offerta da sabato 26 dicembre»
  (contata, ma oggi in negozio non c'è ancora). In cima si legge «Prezzi di … per sabato 26 dicembre».
- **Un giorno passato vale come nessun giorno**: la lista torna a oggi al prossimo ricalcolo.
- **L'anteprima dice il prezzo** quando la quantità resta la stessa («Spaghetti: da 0,87 € a 1,09 €»). Se cambia solo la fine
  dell'offerta, la riga si aggiorna senza dirlo.
- Nei gruppi e nei costi di una ricetta il giorno non c'è: lì vale oggi.

**Ritorno alla versione precedente.** La migrazione 0045 aggiunge solo una colonna vuota, che la versione di prima ignora.

## La spesa: il confronto tra negozi (23/12/2026)

La prima metà del passo 5 di `docs/algoritmi/spesa.md` §11 (S6, issue #40). **Deciso su delega della proprietaria, 23/12/2026,
si può cambiare:**

- **«Altri negozi» sta chiuso nella lista** e si calcola solo quando si apre. L'ordine è quello di §7.1: prima chi ha più righe con
  un prezzo, poi il totale, poi i prezzi più freschi. «Scegli» passa dall'anteprima, come ogni cambio di negozio.
- **Si confrontano al massimo 8 negozi**: quello della lista e quelli che hanno un prezzo per più alimenti della lista. Il documento
  diceva «scelti e vicini», ma le distanze non ci sono ancora (S7). Prezzi demo e veri non si confrontano mai.
- **Conta solo quello che resta da prendere per le ricette**: non le righe spuntate (nemmeno il pezzo «da integrare»), non quelle
  scritte a mano o «da ricomprare», che non hanno un prezzo del motore. Le righe con una domanda aperta sulla dispensa
  restano fuori in tutti i negozi, e la pagina dice quante sono.
- **I negozi online stanno a parte**, sotto gli altri: consegna e minimo d'ordine non li sappiamo.
- **Un negozio con due fonti di prezzi compare due volte**, una per fonte: unirle (A.7) chiede di scegliere quale prezzo vale.
  Il listino di una catena invece è già dentro ai suoi negozi («Un listino per catena»).
- **L'anteprima dice anche i prezzi che prima mancavano** («Zafferano in polvere: 2,99 €, prima senza prezzo»), o che mancano ora.
- **Niente si salva**: nessuna migrazione, e il confronto si rifà a ogni apertura, un negozio alla volta.
- La proposta dei due negozi, la distanza e «chi ce l'ha» sulle righe senza prezzo (S7, §7.3) sono nella sezione qui sotto.

## La spesa: due negozi (23/12/2026)

La seconda metà del passo 5 di `docs/algoritmi/spesa.md` §11 (S7, issue #40). **Deciso su delega della proprietaria, 23/12/2026,
si può cambiare:**

- **La proposta informa e basta**: sta in cima ad «Altri negozi», dice cosa prendere in ciascuno, quanto si risparmia, rispetto a
  quale negozio e quanto distano. La lista resta di un negozio solo, e non c'è un pulsante per dividerla.
- **Il risparmio si dice solo se è sicuro**: un prezzo recente ed esatto per ogni riga, anche nel miglior negozio da solo. Se manca,
  non si propone niente e non si dice perché. Quello che sta nella stessa confezione non si divide.
- **Solo negozi fisici**, con la posizione nota, e non due fonti dello stesso negozio (stessa catena a meno di 100 m).
- **Sotto la soglia si tace**: la riga «da B risparmieresti 2,60 €» di §7.2 non c'è, i totali si leggono già uno sotto l'altro.
- **«Quando proporti due negozi» sta in fondo allo stesso pannello**, non in una pagina di impostazioni: acceso, almeno 5 € in meno,
  entro 1 km. È di ogni persona e vale per tutte le sue liste.
- **«Chi ce l'ha» si legge sotto il negozio della lista** («Da Mercato: pepe nero 1,29 €»), non sulle righe della lista: lì
  chiederebbe un calcolo per negozio a ogni apertura.
- **La distanza si legge, ma non cambia l'ordine** dei negozi. È in linea d'aria.
- **La soglia fa da costo dello spostamento**, uguale per tutti: la spec (§17.2) ne chiede uno esplicito, che non sappiamo misurare.
- **La posizione è quella del negozio**, presa da OpenStreetMap o da Open Prices, mai quella di chi cerca. I negozi scritti a mano
  non ce l'hanno e restano fuori dalla proposta.

**Ritorno alla versione precedente.** La migrazione 0046 aggiunge due colonne vuote e una tabella, che la versione di prima ignora;
ai negozi già scelti mette la posizione, se è ancora tra le ricerche tenute da parte.

## La spesa: i prezzi che cambiano (23/12/2026)

Issue #40, S13 (`docs/algoritmi/spesa.md` §8 e A.9). Deciso su delega della proprietaria, 23/12/2026, si può cambiare.

- **La lista non cambia prezzi da sola**: se quelli di adesso sono diversi, un avviso dice di quanto e su quali righe, e
  cambiano solo con «Aggiorna i prezzi». Vale anche dopo aver segnato una carta fedeltà.
- **Aggiorna solo i prezzi.** Nessuna riga nuova, tolta o con un'altra quantità, così si può premere in mezzo alla spesa. Una riga
  di cui è cambiato anche il fabbisogno (dispensa, pasti) resta com'è, con quelle che stanno nella stessa confezione.
- **Il prodotto può cambiare**, se adesso ne conviene un altro: l'avviso lo dice con il nome, anche a parità di prezzo.
- **Le righe spuntate tengono il prezzo** a cui sono state prese, e non entrano nella differenza.
- **Se di una riga non c'era o non c'è più il prezzo**, l'avviso non dice una differenza in tutto: un prezzo che manca non è zero.
- **In una lista di casa l'avviso lo vede solo chi ha fatto l'ultimo conto.** Carte e prezzi scritti a mano sono di ciascuno:
  altrimenti due persone si cambierebbero i prezzi a vicenda.
- **I 15 minuti li conta la pagina**, non il server (A.9 diceva `recheckAfter`): così una carta appena segnata si vede subito.
- **Le righe stanno in una tendina chiusa**, con la differenza e il pulsante sempre a vista: l'avviso arriva quando la lista è già
  sotto il dito, e deve spostarla il meno possibile.
- Con l'avviso del calendario aperto questo non compare: aggiornare dal calendario porta già i prezzi nuovi.
- **Rimandato**: l'avviso per un'offerta che finisce prima del giorno della spesa (la riga dice già la data).

## La spesa: la dispensa che cambia (23/12/2026)

`algoritmi/spesa.md` §8, issue #40. Aprendo una lista, `GET /shopping-lists/:id/pantry-change` rifà il conto con la dispensa di
adesso, senza scrivere niente. Se qualche riga non torna più, un avviso dice quante, e «Vedi cosa cambia» apre l'anteprima di
sempre. Le scelte qui sotto sono **decise su delega della proprietaria, 23/12/2026, si può cambiare**.

- **Conta le righe, non la versione della dispensa.** La versione cambia anche per un nome nuovo o per un alimento che nella lista
  non c'entra: un avviso così, ogni volta, non lo leggerebbe più nessuno.
- **Una riga non torna** se arriva, se ne va, chiede un'altra quantità, fa un'altra domanda, o se di una già comprata manca altro.
  Prezzi e prodotti diversi non contano: hanno il loro avviso, che arriva solo quando questo non c'è.
- **Niente si applica da solo**: le righe che appaiono o spariscono si vedono prima, anche in mezzo alla spesa.
- **Non dice niente** nelle liste di gruppo, senza dispensa o archiviate; con l'avviso del calendario aperto (aggiornare da lì
  conta già la dispensa); quando è già tutto spuntato; se non resta niente da cucinare; se il negozio della lista
  non lo puoi usare tu.
- **Ricette aggiunte a mano, poi cucinate**: nemmeno. La lista non sa che quel «Ho cucinato» era per lei, e chiederebbe di
  ricomprare quello che si è appena mangiato. Con i pasti del calendario lo sa.
- **Le righe nate insieme sono in ordine di nome** dentro il reparto. Prima l'ordine era casuale, diverso in ogni lista.
- **«Solo offerte» (S9) non è più un passo a parte**: vale la regola nuova di `spesa.md` §6.6, un'offerta è il prezzo finché
  dura.

## La spesa: la dispensa già promessa a un altro pasto (23/12/2026)

`algoritmi/spesa.md` §4.4 e S12, issue #40. Una lista fatta dal calendario per venerdì non conta più quello che in dispensa serve
già a mercoledì. È uno **scostamento dalla spec §10.4**, che in R1 non prenota mai: vale solo per le liste del calendario. Le
scelte qui sotto sono **decise su delega della proprietaria, 23/12/2026, si può cambiare**.

- **Chi tiene da parte**: i pasti con una ricetta, non cucinati e non saltati, da oggi al giorno prima della lista, sulla stessa
  dispensa. Ognuno prende la sua parte in ordine di giorno, con le regole con cui la lista conta la dispensa.
- **Una lista di casa conta solo i pasti di casa**, anche se qualcuno usa quella dispensa per i suoi: la riga direbbe agli altri
  cosa mangia da solo (`calendario.md` §8). La lista personale conta i propri e quelli della casa di cui usa la dispensa.
- **Un pasto già in un'altra lista tiene da parte lo stesso.** Finché non è cucinato, il cibo che c'è è il suo; la parte da
  comprare la compra l'altra lista.
- **Nella riga, una frase**: «400 g in dispensa già per mercoledì 23 a cena», o «per 2 pasti prima della spesa». I nomi stanno in
  «Ricette, negozio e dispensa», sotto «Tenuto da parte per i pasti prima della spesa»: tolta la spunta a un pasto, la sua parte torna alla
  lista, passando dall'anteprima di sempre. La scelta resta nella lista (`shopping_lists.released_meal_ids`).
- **Quello che hai comprato con la lista resta della lista**, anche messo in dispensa: i pasti di prima non lo prendono. Prendono
  quello buono e non il cibo vecchio da controllare: la domanda la fa la lista.
- **Se il calendario non ha una dispensa scelta** e ce n'è più d'una, vale quella della lista.
- **Se quel pasto cambia o si salta**, anche tra l'anteprima e «Applica», lo dice «La dispensa è cambiata», riaprendo la lista. Cucinarlo togliendo il cibo dalla
  dispensa non cambia il conto, quindi non dice niente.
- **Non tiene da parte niente** quello che non ha una quantità (q.b., «c'è ma non so quanto»), né un pasto lasciato fuori
  apposta nei giorni della lista. Nella riga un alimento già coperto del tutto non compare: non c'è la riga.
- **Le liste senza calendario e quelle di gruppo** restano come prima.

**Ritorno alla versione precedente.** La colonna può restare: ha un valore di partenza e la versione di prima non la legge. Al
primo ricalcolo le liste tornano a contare tutta la dispensa.

## La barra in alto divisa per quello che vuoi fare (23/12/2026)

La proprietaria: «dobbiamo dividere un attimo le cose nella barra per rendere più chiaro come cliccare dove», perché «Cucina» era
una tendina di sette voci, alcune scollegate tra loro. La divisione è decisa su delega della proprietaria, 23/12/2026, si può cambiare.

- **Cinque sezioni, al massimo tre pagine ciascuna**: Decidi (scegli tu, sceglie la ruota, decidiamo insieme), Ricette (tutte,
  preferiti, importa), Calendario (calendario, storico), Spesa (dispensa, lista, negozio e prezzi), Casa (link diretto). Il nome
  dice cosa vuoi fare, non dove sta la pagina. Un test ferma la quarta voce.
- **«Gruppi» entra in Decidi.** È il terzo modo di rispondere alla stessa domanda: sceglie l'app, sceglie la ruota, scegliete voi.
  Fuori, la barra avrebbe avuto sei nomi e due posti con una ruota. La riga sotto comincia con «In gruppo», la parola che si cerca.
  Costa un clic in più dal computer; sul telefono resta in basso, e la home ha già i suoi pulsanti.
- **Lo storico sta con il calendario**: quello che hai cucinato e quello che mangerete sono la stessa linea del tempo.
- **Sotto i 900 px c'è il pulsante Menu** (prima sotto i 768): cinque nomi in fila non ci stanno, e toglierne la freccetta
  nasconderebbe quali si aprono. Tra 900 e 1023 i nomi restano senza icona. Nel Menu ci sono gli stessi gruppi con gli stessi nomi.
- **Non cambiano** gli indirizzi, i titoli delle pagine e la barra in basso del telefono.

## Negozio e prezzi, da capo (23/12/2026)

La proprietaria, 23/12/2026: «una pagina che rimane ancora molto brutta è questa. È molto squilibrata, tutta allungata, con un sacco
di info e non si capisce per niente come va usata». Il negozio in uso, la ricerca vicino, l'elenco con il suo filtro e gli avvisi
stavano tutti insieme sullo schermo. **Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **Larga come le altre e affiancata** (chiesto dalla proprietaria lo stesso giorno, davanti alle prime immagini: «è ancora molto
  verticale», «perché ci sono negozi sotto e sopra e ovunque», «almeno in larghezza dovrebbero essere uguali le pagine»). Da
  768 px in su, a sinistra il tuo negozio e a destra gli altri; senza un negozio, a sinistra la domanda e a destra l'elenco.
- **Un elenco alla volta**: cercando una zona, i negozi trovati prendono il posto dell'elenco; «Torna a tutti i negozi» lo riporta.
- **Sul telefono**, con un negozio in uso, gli altri compaiono premendo «Cambia negozio». «Trova un negozio vicino», da `/scegli`
  e dal costo, arriva con la ricerca già aperta (`/negozi#vicini`).
- **Il pulsante pieno è il prossimo passo**: «Inserisci un prezzo» se il negozio non ne ha (apre il modulo nella sua pagina,
  `#prezzo`), «Vedi i prezzi» se ne ha. Un ospite non inserisce prezzi e vede sempre «Vedi i prezzi».
- **«Non c'è? Aggiungilo tu»** al posto di «Aggiungi un tuo negozio», che sembrava parlare di un negozio di proprietà (approvato dalla
  proprietaria, 23/12/2026). Il negozio aggiunto è privato e diventa subito quello in uso.
- **Un campo solo al posto di due.** Mentre si scrive si restringe l'elenco dei negozi che il sito conosce già; «Cerca» e «Usa la
  mia posizione» chiedono i negozi della zona a OpenStreetMap, sempre e solo premendo. L'elenco è quello che manda l'API, al
  massimo 50 negozi: oltre, un negozio può mancare, e la pagina dice «almeno».
- **Le parole scritte non vanno in un indirizzo.** Il filtro di prima stava in `?q=`. Ora nello stesso campo si può scrivere
  la via di casa, quindi resta nella pagina: tornando indietro il campo è vuoto.
- **Prima i negozi con dei prezzi**, che servono subito.
- **«Non usare un negozio»** sta accanto al negozio in uso; sul telefono dentro «Cambia negozio», perché serve di rado.
- Dalle righe è sparito «Negozio fisico · In negozio», che era uguale per tutti.

## Casa e storico, larghi come le altre pagine (23/12/2026)

La proprietaria, 23/12/2026: «allarga anche le pagine Case e Storico». **Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **«Boh, casa»** (disposizione chiesta dalla proprietaria): da 768 px in su due colonne uguali, con le case e «Crea un'altra casa»
  della stessa dimensione. Chi resta da solo sull'ultima riga la prende tutta. Il modulo si apre al posto della sua scheda. Senza case,
  un riquadro largo: a sinistra cos'è una casa, a destra i due campi.
- **«Boh, storico»**: da 900 px in su il giorno sta a sinistra e le sue ricette accanto; da 1100 px il giudizio va in fondo alla riga
  invece che sotto (prima toglierebbe spazio al nome).
  Non due colonne di giorni: quasi sempre un giorno ha una ricetta sola, e l'ordine nel tempo si legge meglio dall'alto in basso.
- Sul telefono cambia solo «Crea un'altra casa», che ora è una scheda come le case. Chi non ha fatto l'accesso vede il
  pannello di prima.

**Ritorno alla versione precedente.** Cambia solo il sito: nessuna migrazione, nessuna modifica all'API.

## Impostazioni, larghe e per argomento (23/12/2026)

La proprietaria, 23/12/2026: «le impostazioni, a differenza di altre pagine sono strette e molto verticali al posto di essere tipo larga
come il resto e così è molto confusionaria». **Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **Larga come le altre, un riquadro per argomento.** Da 768 px in su due colonne: a sinistra account, tema e chiave AI, a destra
  allergie e cibi che non mangi. Sotto, i tuoi dati e accanto «Cancella tutto». L'operatrice ha in mezzo una riga larga con la coda del
  catalogo: in una delle due colonne lasciava un buco nell'altra.
- **Un ospite** ha la chiave AI a destra: per lui allergie e chiave sono una frase l'una, e così le colonne finiscono quasi insieme.
- **Il tema è un selettore a segmenti**, non tre righe.
- **La chiave AI si aggiunge da un pulsante**: il campo si apre lì. Chi arriva da «Aggiungi la chiave» dell'importazione lo trova già
  aperto.
- **Cancellare i dati** resta com'era, con la spunta prima del pulsante, ma in un riquadro suo in fondo alla pagina.
- Tolta dai tuoi dati la frase che ripeteva quella dell'account («li ritrovi da qualsiasi dispositivo»).

**Ritorno alla versione precedente.** Cambia solo il sito: nessuna migrazione, nessuna modifica all'API.

## Via la pagina Fonti (23/12/2026)

La proprietaria ha chiesto di togliere `/fonti` («Boh, fonti e limiti dei prezzi»): chi usa il sito non ha bisogno di vederla.
È uno scostamento dalla spec §4.4. Il registro resta in `docs/sources.md` e in `GET /sources`, che serve alla pagina «Importa».

- **I crediti obbligatori (ODbL) stanno accanto ai dati**, con il link:
  - Open Prices: nel costo della ricetta, nella pagina del negozio, nelle righe e nel confronto della lista, e nella lista copiata come testo;
  - OpenStreetMap: sotto i negozi vicini e nella pagina di un negozio trovato così;
  - Open Food Facts: ogni prodotto e ogni elenco di allergeni arriva dall'API con la fonte e il link. Il sito li mostra
    nella scheda del codice a barre e, per gli allergeni, sul cibo in dispensa.
- **Una riga per OpenStreetMap in Privacy**, perché nome, indirizzo e distanza di quei negozi si leggono anche altrove (per esempio
  nel confronto della lista).
- **I limiti dei prezzi si leggono nel nome della fonte**: «Esselunga online, prezzi indicativi», «catalogo caricato, da verificare».
  Le note più lunghe del registro non compaiono più sul sito.
- **Il vecchio indirizzo dà «Pagina non trovata»**, senza rimando: quella pagina porta già alla home e alle ricette. *Deciso su delega
  della proprietaria, si può cambiare.*
- Le decisioni più vecchie che nominano la pagina Fonti restano scritte com'erano.

## Un listino per catena (23/12/2026)

I negozi vicini si trovavano, ma senza prezzi. Ora i prezzi di una catena valgono in ogni suo negozio. Li legge un
programma della proprietaria, a parte, una volta a settimana; lo storico resta lì e qui arriva solo quello che si paga
adesso (`docs/ingest.md`, «Listino di una catena»; provenienza in `docs/sources.md#chain-lists`).

**Deciso dalla proprietaria, 23/12/2026:**

- **Un prezzo vale per la catena.** Un negozio vicino di quella catena usa il suo listino. Prende il posto della
  decisione 9 di `docs/algoritmi/spesa.md`: questi prezzi non sono «indicativi».
- **Anche le offerte.** Un'offerta senza prezzo pieno (i volantini) è il prezzo finché dura, poi il prodotto è di nuovo
  senza prezzo. Prende il posto della decisione 3 di `spesa.md`.
- **I prodotti in dubbio si risolvono**, non si scartano: aspettano nella pagina operatore con il loro prezzo. Fino ad
  allora nessun costo li usa. Quelli che la catena non vende più escono dalla coda.
- **Nessun avviso** che i prezzi possono cambiare o sono indicativi.
- **iN's e Italmark** sono tra le catene riconosciute.
- **Un negozio di cui non abbiamo prezzi si vede e basta**: «Nessun prezzo», e non si sceglie per i calcoli da lì.
- **Solo a chi ha un account** (`accountOnly`): ospiti, visitatori e stanze non ne vedono niente.

**Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **Si tengono solo i prodotti che somigliano a un nostro alimento**, non i cataloghi interi.
- **Tra il listino e un prezzo tuo vale il più recente**, e nello stesso giorno il tuo. Se il più recente è una sola
  offerta che quel giorno non vale (finita, o con una carta che non hai), torna l'ultimo prezzo pieno.
- **Un'offerta senza scadenza dura fino alla lettura dopo**: sette giorni, compreso quello della lettura.
- **Il listino è un `sales_contexts` senza negozio**, con `retailer_id`: nessuno lo può scegliere. Lo leggono i negozi
  della catena scelti da chi ha un account, non i negozi demo.
- **I prezzi del listino si aggiornano sul posto**: è l'unica fonte che lo fa. I preventivi salvati hanno la loro copia.
- **Quello che manca dalla lettura si toglie solo a lettura completa**, e solo se i conti tornano: se si è persa una
  richiesta resta il listino di prima.
- **Lo sfuso costa quanto se ne prende**, a passi di 50 g. Resta una stima, come tutto quello che si pesa.
- **Righe doppie della stessa catena si uniscono** al primo listino («IN'S Mercato» e «iN's»), con le carte e le scelte.

Finché di una catena non c'è almeno un alimento abbinato con un prezzo che vale oggi, i suoi negozi vicini dicono «Nessun
prezzo».

**Ritorno alla versione precedente.** La migrazione aggiunge una colonna vuota, un indice e due controlli. La versione di
prima però non sa che un listino non è un negozio, e a chi ha un account lo mostrerebbe senza nome tra quelli da scegliere:
**prima di tornare indietro** `ops provider-status chain-lists disabled`. I negozi tornano senza prezzi, e i tuoi restano.

## Codice a barre, passo 5: dal codice alla dispensa (23/12/2026, issue #42)

In dispensa «Aggiungi con il codice» ora cerca il codice, mostra la scheda del prodotto, propone alimento e quantità, e
salva il lotto con il codice e gli allergeni dell'etichetta. Nessuna migrazione: le colonne ci sono dalla 0040. Le scelte
qui sotto sono **decise su delega della proprietaria, 23/12/2026, si può cambiare**.

- **Il telefono manda solo il codice**: gli allergeni li legge il server dalla sua copia, perché nessuno possa salvare
  un'etichetta che non è quella. Un codice sbagliato, di un libro o di un buono è rifiutato (422).
- **`product_id` del lotto resta vuoto**: oggi non lo legge nessuno.
- **Gli allergeni seguono il cibo** nella copia della dispensa e nella confezione aperta. Una spesa segnata senza codice
  **non si somma** a un lotto che ha un codice: quell'etichetta non dice niente di quello che hai appena comprato. Una
  riga finita che si riusa riparte vuota.
- **Si vedono, non bloccano ancora**: aprendo la matita di un alimento. Togliere quel lotto a chi evita l'allergene è di
  #24 e #33, come scritto nel progetto.
- **Confezione senza quantità leggibile**: il lotto è proposto come «Ce l'ho ma non so quanto», mai con un numero nostro.
- **La scelta si ricorda dopo** aver salvato il lotto, solo se è nuova. Se il server la rifiuta perché l'etichetta
  dichiara qualcosa che quell'alimento non ha, non è un errore: la scheda l'ha già detto e la volta dopo si chiede ancora.
  Ogni altro errore si dice, e il cibo resta in dispensa.
- **Se scegli un altro alimento** al posto di quello proposto, la scheda continua a dire gli allergeni dell'etichetta, ma
  non li confronta con la tua scelta: il confronto lo fa il server, e se non torna la scelta non si ricorda.
- **Se la ricerca non risponde** si va avanti a mano, e il lotto tiene comunque il codice.
- **Se scrivi a mano mentre cerca**, il codice si lascia perdere e te lo diciamo: la risposta cancellerebbe quello che
  stai scrivendo.
- **Un codice sconosciuto** può avere un nome, facoltativo, scritto da te: con il nome si ricorda anche la quantità.
- Finito un prodotto **torna il lettore**, pronto per il successivo.
- **«Non è un alimento»** ricorda la risposta e non mette niente in dispensa.

## Il pannello di un pasto è una conversazione (23/12/2026)

> Dal 24/12/2026 («La settimana come un'agenda») la conversazione è l'ultima cosa del pannello, e «Proponi un altro piatto» sta in «Altro».
> Il resto vale ancora.

La proprietaria, guardando il pannello di un pasto nel calendario: «magari riusciamo più che altro a farlo sembrare un forum con
messaggi commentati? sa dx sx con nome di chi scrive? Poi da qui come si propongono dei piatti e poi si votano?».

**Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **L'ordine del pannello**: il piatto, «Proponi un altro piatto» (o le opzioni da votare), la conversazione, poi le altre cose in righe
  chiuse.
- **La conversazione è sempre in vista nel pannello**: gli altri a sinistra con iniziale, nome e ora, i miei a destra con «Tu». Il campo
  con «Invia» resta in basso mentre si scorre.
- **Le righe del sistema** («Marco ha proposto…») stanno al centro della conversazione, piccole: spiegano di cosa si parla.
- **Nella vista Giorno la conversazione è la prima riga, chiusa**: lì ci sono più pasti insieme, e aprirli tutti segnerebbe come letti
  messaggi che nessuno ha guardato. Nel pannello si segnano letti quando l'ultimo è arrivato sullo schermo.
- **«Vai ai commenti»** sta sotto il titolo quando ce ne sono di nuovi («3 nuovi») o quando le opzioni da votare spingono la
  conversazione più in basso dello schermo.
- **Nei pasti personali** restano appunti: niente nome, niente lati, perché li scrive e li legge una persona sola.
- **«Proponi un'alternativa» diventa «Proponi un altro piatto»** ed esce da «Modifica»: sta sotto il piatto, con accanto cosa succede
  dopo («Poi ognuno vota i piatti che gli vanno»). Il modulo si apre lì.
- **«Aggiungi un altro pasto»** ora dice anche dove («a cena»), per non sembrare una proposta.

**Ritorno alla versione precedente.** Cambia solo il sito: nessuna migrazione, nessuna modifica all'API.

## I due interruttori della modalità cucina (23/12/2026)

La proprietaria: «i due checkbox del sempre acceso (funziona?) e della voce si possono mettere in un punto diverso e rendere più
bellini».

**Deciso su delega della proprietaria, 23/12/2026, si può cambiare:**

- **«Schermo acceso» e «Leggi i passi»** stanno in alto, accanto a «Esci», anche sul telefono, dove il titolo passa sotto. **Solo
  l'icona**, chiesto dalla proprietaria lo stesso giorno dopo averli visti con il nome. L'icona è barrata da spento, così non lo dice
  solo il colore. Le parole restano per chi non riconosce l'icona: passando il puntatore, e per due secondi e mezzo dopo ogni tocco
  («Lo schermo resta acceso»), sopra la pagina, senza spostare niente.
- **La riga che spiega perché non si sente niente** sta nella scheda del passo, sopra il testo che dovrebbe essere letto.
- **Tutte e due le scelte si ricordano** in questo browser, da una ricetta all'altra (chiesto dalla proprietaria, 23/12/2026). Se
  il browser vuole un tocco prima di tenere acceso lo schermo, la pagina lo dice e riprova al primo tocco.
- **Lo schermo acceso** si chiede di nuovo quando si torna sulla pagina. Se il sistema lo toglie mentre si guarda (batteria scarica,
  risparmio energetico) la pagina lo dice; spento mentre il browser sta ancora rispondendo, resta spento.

## Codice a barre, passo 6: spuntare la lista (23/12/2026, issue #42)

«Spunta con il codice» nelle liste tue, di casa e di gruppo (`algoritmi/codice-a-barre.md` §6). Nessuna migrazione:
`shopping_items.purchased_gtin` c'è dalla 0040. Le scelte qui sotto sono **decise su delega della proprietaria,
23/12/2026, si può cambiare**.

- **«Annulla» resta** fino al codice successivo, invece di sparire dopo qualche secondo: con le mani occupate i secondi
  non bastano mai.
- **La riga di proprio questo prodotto vince finché è da prendere**. Se è già spuntata, una seconda confezione può
  servire a un'altra riga dello stesso alimento.
- **La risposta dice anche le righe già spuntate** (`taken`): «già nel carrello» non è «non è in lista».
- **Il codice resta solo nelle liste tue.** Una lista di casa la leggono tutti: lì si spunta e basta, come in una di
  gruppo. Se sposti una tua lista in casa, i codici si cancellano.
- **In una lista che leggono altri** il nome da aggiungere non è mai proposto dalle tue parole o dalla tua scelta per quel
  codice: il campo è vuoto e scrivi tu. Nemmeno il nome di Open Food Facts finisce in una riga, perché lì la fonte
  non si vedrebbe.
- **Scegliere una riga a mano non insegna l'alimento** di un codice sconosciuto: quello si fa dalla dispensa, dove si
  conferma davvero.
- **«Aggiungi gli acquisti alla dispensa» non legge ancora il codice**: è salvato per quando servirà.
- **Senza rete** si dice subito di spuntare a mano: il codice va cercato sul server, e una risposta tardiva non spunta nulla.
- **Se l'etichetta contraddice l'alimento, o non si legge tutta**, la riga non si spunta da sola: prima si vede l'avviso,
  poi si tocca la riga.
- `scan-matches` non ha un limite suo: ogni scansione passa prima dalla ricerca, che ne ha uno (30 al minuto).

## Codice a barre, passo 7 (23/12/2026)

La tabella delle categorie di Open Food Facts (`algoritmi/codice-a-barre.md` §4, passo 3) è
`packages/db/seed-data/off-categories.json`: il seed, a ogni avvio, rende la tabella uguale al file. Le scelte qui sotto
sono **decise su delega della proprietaria, 23/12/2026, si può cambiare**.

- **Solo categorie che sono un alimento solo.** Restano fuori quelle larghe («pasta», «latte», «riso bianco», «farina»,
  «panna») e quelle ambigue (la «shortcrust» può essere brisée o frolla): non propongono niente, e si prova con il nome.
- **Categorie che fermano.** Open Food Facts dà a un prodotto anche tutte le categorie più larghe: un fondente ripieno
  al caramello è anche «cioccolato fondente». Le categorie più strette che sono un'altra cosa stanno in `other`, e nella
  tabella non hanno un alimento (migrazione 0048: `ingredient_id` può essere vuoto): un prodotto che ne ha una non
  riceve proposte dalle categorie. Può ancora riceverla dal nome.
- **Nel file ci sono varianti dello stesso alimento**, non solo il nome esatto: gli spaghetti integrali sono
  «pasta integrale», il miele d'acacia è «miele», le arachidi salate sono «arachidi».
- **La proposta va sempre confermata** in dispensa, e un'etichetta con altri allergeni la toglie, come prima.
- **Due categorie di rami diversi** (un prodotto segnato sia «cioccolato fondente» sia «nocciole»): vince l'ultima della loro
  lista, che può essere quella sbagliata. Per saperlo servirebbe la loro tassonomia; la conferma basta, per ora.
- **I nomi delle categorie** sono stati controllati il 23/12/2026 sulla tassonomia pubblica di Open Food Facts, che non è
  copiata nel repo: una categoria rinominata da loro smette di proporre, senza errori.
- **Quanto prende davvero** non è misurato: si vede nella prova a mano (§F), su prodotti veri.

**Ritorno alla versione precedente.** Le righe possono restare: la versione di prima non conosce le categorie che fermano, quindi al
massimo propone un alimento più largo, da confermare.

## Un rotolo è una confezione (24/12/2026)

La proprietaria, sul dettaglio per ingrediente di una ricetta con «1 rotolo di pasta sfoglia»: «qui
non va bene che dice unità non convertibile e non fa vedere». La riga diceva «q.b.» e non mostrava
né prodotto né prezzo. Il resto è deciso su delega della proprietaria, 24/12/2026, si può cambiare.

- **Le confezioni si contano.** Per «busta», «barattolo», «lattina», «scatola», «vasetto»,
  «panetto», «rotolo» e «confezione» senza una conversione registrata per quell'alimento, «1
  rotolo» è una confezione del prodotto del negozio, «2 rotoli» sono due; un rotolo e mezzo sono
  due da comprare. **È una deviazione dalla spec** (§5.6 e, in §9.2, «una confezione» senza
  dimensione): il formato in vendita può non essere quello della ricetta. Per questo il
  prezzo è una **stima**: sta in «circa», mai nel totale certo, non dimostra mai che un budget
  basta, non dice quanto avanza, e la riga ricorda di controllare il formato.
- **Non «bustina», «dado» e «cubetto»**: si vendono a più per confezione, e «2 bustine di lievito»
  non sono due scatole.
- Se l'alimento **ha una sua conversione**, vince quella, come prima. Se nella stessa ricetta o
  settimana lo stesso alimento è chiesto anche in grammi o «q.b.», la somma non si sa: la riga resta
  da confermare. (Dal 24/12/2026 grammi e rotoli si sommano: «Prodotti trovati da soli, anche al posto
  di quello che manca».)
- **Se in dispensa ce n'è**, in qualunque quantità, non sappiamo se basta: lo chiede, e «Non basta»
  compra le confezioni della ricetta.
- **«Pezzi» sono confezioni solo per sfoglia, brisée e frolla** (`ONE_PIECE_PER_PACKAGE`): si vendono
  una per confezione, e «2 pezzi» sono due rotoli. «Per la pasta sfoglia c'è scritto due pezzi nella
  ricetta, mentre lì c'è scritto q.b.». Per un altro alimento venduto a peso, «2 pezzi» senza una
  conversione può essere qualunque cosa: resta da confermare. Non la pasta fillo: un pezzo è un foglio.
- **Quello che resta da confermare si vede lo stesso** («i prezzi dovrebbero esserci per tutto, anche
  se q.b.»). Per «q.b.», «2 pizzichi» o «3 pezzi» di una cosa venduta a peso la riga mostra che cosa si
  comprerebbe e a quanto una confezione (`possibleLines`), in grigio. Prima c'era solo un trattino.
- **Lo sfuso non ha confezioni**: «1 rotolo» non è un etto al banco. Se il negozio vende l'alimento
  solo sfuso, la riga resta da confermare e mostra il prodotto con il suo prezzo.
- **Una risposta vale per le confezioni di allora**: «ce l'ho» o «una confezione basta» detto per una
  non vale per tre, e la riga lo chiede di nuovo. Lo stesso per una riga della lista già spuntata: con
  più confezioni di quelle comprate dice «controlla se basta», una volta sola; con meno non dice niente.
- **Il dettaglio è un elenco in gruppi, non più una tabella a sei colonne con le etichette** («è molto
  brutta e poco chiara»): «Da comprare», «Da confermare» (che dice di non essere nel totale), «In
  dispensa». Ogni riga ha ingrediente e quantità, il prodotto, e a destra quanto si spende con sotto
  quante confezioni. Giorno e fonte dei prezzi stanno in una riga sola in fondo quando sono uguali per
  tutti, sotto il prodotto quando non lo sono.
- La quantità si dice **con le parole della ricetta** («1 rotolo», «2 pizzichi»): «q.b.» solo dove
  la ricetta non ne dice una. Al posto di «unità non convertibile» c'è «non sappiamo quanto pesa».
- **Sotto i totali si legge «5 di 7 ingredienti nel conto»**, non più «con prezzo»: adesso il prezzo si vede anche per quelli da
  confermare. Tolta la riga «Da comprare: da 5 a 6 ingredienti», che contava anche quelli e non tornava con i gruppi.
- `ENGINE_VERSION` passa a 4. I preventivi già salvati restano come sono; le liste si aggiornano
  quando si ricalcolano.

## Codice a barre, passo 8: la prova a mano (23/12/2026)

**Deciso su delega della proprietaria, 23/12/2026, si può cambiare:** la prova di `docs/sources.md` si fa con un comando sul
server (`ops.js off-trial <codici>`), non accendendo la fonte per tutti. Mostra solo quello che direbbe Open Food Facts a chi non
ha mai visto il prodotto: i codici già ricordati e i listini delle catene non contano, o la prova sembrerebbe più bella. Non
salva niente: né i codici, né le risposte, né l'esito nel registro della fonte. Si ferma subito se rispondono `429`, `503`,
`401` o `403`, e dopo due codici di fila senza risposta.

## La ricetta: «In lista» e «In calendario» in una finestra (24/12/2026)

La proprietaria, guardando «Metti in calendario» aperto sulla ricetta: «non mi piace come diventa questo, che apri e si allunga
tutto così». Il come è **deciso su delega della proprietaria, 24/12/2026, si può cambiare**.

- **I due pulsanti aprono una finestra sopra la pagina**, che non si sposta: compatta e al centro su desktop, un foglio dal basso
  sul telefono. È `Window` (`components/ui/`), uguale per tutte e due; regole in `docs/design.md`, «La finestra».
- **Senza chevron**: indicava un riquadro che si apre lì sotto, e non c'è più.
- **Le domande a due a due** (Calendario, Giorno, Pasto, Persone), una sotto l'altra sul telefono. I pulsanti in fondo sono
  affiancati e larghi quanto la finestra, impilati dove le parole non ci stanno. Anche «In lista» ora ha «Annulla».
- **La conferma del calendario sta nella stessa finestra** («Messa in calendario», con «Apri il calendario» e «Resta qui»): sotto
  i pulsanti spostava la pagina anche lei.
- **Mentre la richiesta è in corso la finestra non si chiude**, altrimenti non si saprebbe com'è finita. Senza rete la richiesta
  fallisce subito e lo dice, invece di restare in attesa.
- **Le risposte di «In lista» restano** se si chiude e si riapre; «In calendario» riparte da capo, come prima.
- «Fai la spesa» e «Riempi» del calendario restano con la loro finestra: passarle a `Window` è un lavoro a parte.

## Eliminare un pasto dal pannello (24/12/2026)

> Cambiato lo stesso giorno («La settimana come un'agenda»): nel pannello «Elimina il pasto» sta in alto, tra le azioni, sempre in vista.
> Conferma e «Annulla» restano questi.

La proprietaria, sul pannello di un pasto della settimana: «da qui é difficile cancellare i pasti». «Elimina» c'era, ma in
fondo alla riga chiusa «Modifica», dopo nota e azioni. Il come è **deciso su delega della proprietaria, 24/12/2026, si può
cambiare**.

- **«Elimina il pasto» è l'ultima cosa del pannello**, dopo un filetto e dopo «Aggiungi un altro pasto»: un pulsante rosso a
  contorno (`danger`), non pieno, perché non è l'azione principale. Prima viene il pasto, poi le righe; la fine del pannello è
  il posto dove si cerca come toglierlo.
- **Le parole**: «Elimina il pasto», uguali anche dentro «Modifica» delle schede del giorno. Il verbo resta quello di sempre
  («Eliminare questo pasto?», «Hai eliminato…»); «il pasto» lo distingue dall'«Elimina» dei commenti, che sta nello stesso
  pannello.
- **Conferma e «Annulla» come prima**: senza commenti né opzioni il pasto se ne va subito e la pagina offre «Annulla» per
  10 secondi; con commenti, un voto aperto o avanzi collegati la domanda prende il posto del pulsante, con il fuoco sul suo
  titolo, «Elimina comunque» e «Lascia stare». Niente `Window`: una domanda in più dove l'annullamento c'è già sarebbe un
  passo inutile.
- **Chi può**: chi può modificare il pasto, come prima (non nei pasti di casa visti in «Mie», non fuori dalle settimane
  aperte); il server decide comunque.
- **Nelle schede del giorno resta dentro «Modifica»**: lì le schede sono una sotto l'altra, e un pulsante rosso per ognuna
  sarebbe un muro.

## Lista: dosi scritte e pezzi interi (24/12/2026)

La proprietaria, sulla sua «Spesa»: dosi sbagliate per le ricette importate che scrivono solo un numero («400», «34») e
aglio in «0,7 pz». Deciso su delega della proprietaria, 24/12/2026, si può cambiare. Si appoggia alla regola della #209
(«Dosi per: 32» non sono persone sopra le 12).

- **Le dosi restano quelle scritte.** Una ricetta che non dice per quante persone è entra nella lista con le quantità
  della ricetta, qualunque sia il numero di persone del pasto: non si divide né si moltiplica. Prove con 400, 34, 750,
  260, 50, 32, 30, 24, 18, 15 e 14 (`scaling.test.ts`, `list-doses.test.ts`).
- **La riga lo dice**: «dosi scritte in «Titolo»: non dice per quante persone è». Il segno (`asWritten`) sta nella riga
  salvata, così resta vero finché la lista non si ricalcola.
- **Le liste fatte prima**: all'avvio, una lista ancora aperta calcolata prima che la #209 fosse in linea (24/12/2026, 13:00 UTC) con una di quelle ricette
  riceve l'avviso «Dosi da rifare», con «Vedi cosa cambia» e l'anteprima di sempre; applicarla toglie l'avviso. Non si
  riscrive da sola: chi l'ha già spuntata vede prima cosa cambia. Una lista fatta in quei minuti può ricevere l'avviso
  lo stesso: l'anteprima allora non cambia nulla. Le liste archiviate non si toccano, e nemmeno quelle che hanno già un
  avviso della dispensa (un avviso alla volta): la loro anteprima rifà anche le dosi. Spostare la lista in una casa non
  toglie l'avviso.
- **Pezzi in parole loro, arrotondati in su.** Se ogni ricetta di una riga conta l'alimento nella stessa parola
  («spicchio», «foglia») e l'alimento ha la conversione, la riga dice «servono 7 spicchi» e non «0,7 pz»; senza una
  parola, «3 pz». Si arrotonda sempre in su al pezzo intero (non si compra mezzo spicchio). Solo quel che si legge:
  quantità e costi restano esatti. «ne mancano» si scrive solo se il numero intero è diverso da «servono».
- **Completezza**: verificata con un calendario 28/12–3/1 con pasti spostati, sostituiti, due piatti nello stesso pasto
  e i giorni ai bordi, a mezzanotte e mezza a Roma (`list-completeness.test.ts`). Ogni pasto entra e ogni riga nomina
  tutte le sue ricette: non era un errore. La differenza vista veniva da un calendario cambiato dopo la lista.

## La barra del calendario: icona e lista della spesa (24/12/2026)

> Dal 24/12/2026 («La settimana come un'agenda») «Riempi i giorni vuoti» è un'icona anche sul telefono.

La proprietaria: «riempi giorni e fai la spesa possono essere icone, inoltre fai la spesa non si capisce affatto». Il come
è **deciso su delega della proprietaria, 24/12/2026, si può cambiare**.

- **«Riempi i giorni vuoti» diventa un'icona su desktop** (il calendario con il più), accanto all'ingranaggio, con la stessa
  cornice e la stessa altezza. Il nome accessibile resta «Riempi i giorni vuoti», e lo stesso nome compare in un
  suggerimento al passaggio del mouse e al fuoco della tastiera (React Aria `Tooltip`, si chiude con Esc).
- **Sul telefono, e dove non c'è il mouse (un tablet), resta scritto.** Senza passaggio del mouse un calendario con il più non si capisce, e si confonderebbe con
  «Aggiungi» dei giorni; in fondo alla pagina lo spazio per le parole c'è.
- **«Fai la spesa» diventa «Crea la lista della spesa»**, con il carrello: dice quello che esce, una lista, non un'uscita
  al supermercato. Solo icona sarebbe ancora meno chiaro, ed è l'azione principale della pagina. La parola è la stessa
  ovunque: il titolo del dialogo è «Lista della spesa dai pasti», i testi d'aiuto e i test dicono «Crea la lista della
  spesa».
- **Il dialogo dice subito cosa succede**, nella prima riga sotto il titolo: quanti pasti, quali giorni, quale lista
  («Gli ingredienti di 8 pasti, da lunedì 21 a domenica 27, vanno in una nuova lista.»; con una lista aperta scelta,
  «nella lista «…»»). Il riepilogo sotto i campi resta per i dettagli (voci libere, pasti già in un'altra lista).
- **Niente «Apri la lista» al posto del pulsante** quando i pasti di quei giorni sono già in una lista: un pulsante che
  cambia nome e azione secondo lo stato si ritrova male, e la lista si apre già da «In lista» del pasto. Il dialogo
  continua a proporre di aggiungere a una lista aperta.
- Il calcolo delle liste non cambia: solo nomi, testi e la forma dei pulsanti.

## La spesa q.b. ha il prezzo di una confezione (24/12/2026)

La proprietaria, su una lista «Spesa» dal calendario (Esselunga, senza dispensa): 38 righe su 84
senza prezzo, tra cui le «q.b., quantità da completare» come aneto e basilico. Il dettaglio dei
costi della ricetta per le stesse righe mostra già il prezzo di una confezione («Un rotolo è una
confezione»), la lista no: costruiva le righe solo dalle confezioni da comprare e lasciava fuori
`possibleLines`. Deciso su delega della proprietaria, 24/12/2026, si può cambiare.

- Una riga q.b. (o con una quantità che non si confronta con il prodotto, «3 pezzi» di una cosa a
  peso) mostra il prodotto del negozio e il prezzo di **una confezione**, con «circa» e la nota
  «quantità da completare: prezzo stimato di una confezione».
- **Nel totale conta come stima**: entra nella cifra «circa» di «Da spendere», mai nel totale certo,
  e la lista con una riga così non è mai «completa». Non c'è una terza cifra «stimati» a parte: la
  lista ha già un totale certo e uno «circa», e le confezioni assunte («1 rotolo») stanno lì.
- **Se l'alimento può essere in dispensa**, la riga chiede «C'è?» come prima e non mostra il prezzo:
  contarlo sarebbe comprarne una in più.
- Le liste già salvate lo vedono con «Aggiorna i prezzi» (da nessun prezzo a «circa»).

## Erbe e spezie del listino: secche tra le spezie, fresche tra la verdura (24/12/2026)

Nella stessa lista, l'alloro e altre erbe avevano «Nessun prodotto in questo negozio». Il listino arriva
con nome, marca e categoria; il riconoscimento non sapeva che sullo scaffale delle spezie un'erba è
secca (le erbe secche del catalogo non erano tra le spezie), lasciava in dubbio ogni barattolo di
alloro (alimento «fresco o no») e riconosceva le erbe fresche solo sotto una categoria detta «Aromi».
Un prodotto né sicuro né in dubbio non viene nemmeno salvato. Deciso su delega della proprietaria,
24/12/2026, si può cambiare.

- **Spezie**: tra le spezie «Rosmarino 20 g» è il rosmarino secco, e così salvia, timo, basilico,
  prezzemolo, menta e maggiorana. Senza categoria vale lo stesso se il nome lo dice («essiccato»,
  «secco», «disidratato», «liofilizzato») o se la marca fa solo spezie (Cannamela e le altre della lista).
- **Alloro**: nel catalogo è un alimento solo, fresco o secco; una ricetta usa l'uno o l'altro e i
  negozi lo vendono secco. Un barattolo di alloro è alloro.
- **Erbe fresche**: anche sotto «Erbe aromatiche» o «Aromi freschi» di frutta e verdura. Senza
  categoria, basilico, prezzemolo, menta, coriandolo, aneto ed erba cipollina col solo nome e da 25 g
  in su sono freschi (le erbe secche pesano pochi grammi); rosmarino, salvia e timo no, perché il
  barattolo secco pesa come la vaschetta.
- **Altri nomi sicuri**: «zafferano» (la polvere in bustine), «peperoncino macinato», «farina di semola
  rimacinata». «Dado vegetale» resta in dubbio, come prima.
- Un'erba fresca chiesta dalla ricetta non prende il prezzo di quella secca: sono alimenti diversi.
  Se il negozio ha solo quella secca, la riga resta senza prodotto.
- I prodotti già salvati si ricollegano con la rilettura notturna (versione 7 del riconoscimento);
  quelli scartati prima tornano con il prossimo listino settimanale.

## Nomi dei prodotti leggibili (24/12/2026)

Alcuni listini mandano il nome con le entità HTML e il produttore ripetuto
(«Pelosi S. &amp;amp; C. s.r.l. Alloro … Pelosi S. &amp;amp; C. s.r.l.»). Quando un listino arriva,
`cleanProductText` (`packages/domain/src/text/product-name.ts`) decodifica le entità (anche quelle
codificate due volte), toglie gli spazi doppi e lascia il produttore una volta sola, alla prima
occorrenza e solo come parola intera («Coop» non tocca «Cooperativa»). Il nome pulito è anche quello
che legge il matcher. Per i prodotti già salvati c'è la migrazione `0050_product-names-entities`, che
fa la stessa cosa in SQL su `products` e sul prodotto copiato nelle righe delle liste salvate; se la
si riesegue non cambia nulla. Le copie dentro i preventivi già salvati restano come sono: si
rifanno al prossimo calcolo. Si è scelta una migrazione e non una pulizia a ogni lettura perché il
nome sbagliato non deve restare nel database né arrivare a chi legge i dati per altre strade.
Deciso su delega della proprietaria, 24/12/2026, si può cambiare.

## Reparti che si chiudono (24/12/2026)

Cambiato lo stesso giorno, dopo che la proprietaria l'ha usata: vedi «La lista: prima il cibo». Le voci barrate non valgono più.

La proprietaria, sulla lista della spesa: «qui la ui é un po' difficile da capire nella lista, magari rendere card chiudibili
le varie sezioni?». Il come è **deciso su delega della proprietaria, 24/12/2026, si può cambiare**.

- **Ogni reparto è una scheda che si chiude** (`Disclosure` con `heading="h2"`): il titolo è un vero titolo con dentro un
  pulsante largo quanto la scheda, con `aria-expanded`. Dice il reparto, quante righe sono nel carrello («2/5») e, quando c'è
  almeno un prezzo, quanto costa il reparto: «circa» se un prezzo è indicativo, ~~«+ ?» se una riga non ne ha~~. Una riga senza
  prezzo non diventa zero.
- **All'inizio sono aperti**, tranne i reparti già tutti nel carrello quando si apre la pagina. ~~Un reparto finito mentre si
  spunta resta aperto: chiuderlo da solo farebbe saltare la pagina sotto il dito. Si chiude alla prossima apertura.~~
- **Un reparto con una riga che chiede qualcosa resta aperto** («C'è?», «Controlla», una spunta non salvata), anche se
  l'avevi chiuso: chiuso, nessuno la vedrebbe. Come già «Già acquistato».
- **«Chiudi tutti i reparti» / «Apri tutti i reparti»** ~~sopra i reparti~~, quando ce n'è più di uno.
- ~~**Aperto o chiuso si ricorda per lista e per dispositivo** (`localStorage`, chiave `boh:list-aisles:<id lista>`), per nome
  del reparto e non per posizione: resta uguale quando la lista si rilegge o si ricalcola e le righe cambiano.~~
- **Righe più leggere**: nome, quanto comprare e prezzo. «Servono…», l'offerta scelta, ~~«per quali ricette»,~~ «aggiunta a
  mano» e quanto hai pagato stanno nei dettagli della riga (il «⋯», ora «Dettagli di …»), insieme a quello che si modifica.
  Restano in vista gli avvisi che chiedono di fare qualcosa, «spuntata da…», «messo in dispensa», il dubbio sul prezzo
  e «la tua marca qui non c'è».
- **Per quale ricetta serve ogni cibo si legge nella riga** (chiesto dalla proprietaria il 28/12/2026, per le liste fatte
  dalla settimana in calendario: decisione sua, non delegata). Anche la riga più corta sul telefono è una sua richiesta
  dello stesso giorno. Il come è **deciso su delega della proprietaria, 28/12/2026, si può cambiare**:
  - solo se la lista ha più di una ricetta, altrimenti ogni riga direbbe la stessa cosa. Vale per ogni lista così, non solo
    per quelle dal calendario;
  - ~~in grigio e in una riga sola di telefono (circa 36 caratteri): il primo titolo, il secondo solo se ci sta intero, poi «e
    un'altra» o «e altre N». Tutti e interi stanno nei dettagli della riga.~~ Ora tutti, interi e in vista («La lista:
    ricette, opzioni e aggiunte»). La stessa ricetta in due pasti conta una volta;
  - niente sulle righe scritte a mano, su «Da ricomprare» e su quelle che non servono più;
  - anche in stampa e in «Copia testo». La lista di una stanza dice ancora tutti i titoli, e sul telefono ha
    la stessa disposizione della riga;
  - il giorno del pasto non c'è: non è stato chiesto e allungherebbe la riga;
  - chi vede la lista vedeva già gli stessi titoli tra le ricette della lista: nessuno ne vede di nuovi;
  - sul telefono le righe sotto il nome usano tutta la larghezza. Il prodotto non ripete il nome del cibo quando è lo
    stesso («1 × Marca · 500 g»), e «questo negozio non risulta averlo» è diventato «non risulta in negozio». Un prodotto
    lungo si taglia nel nome, mai nella confezione, e intero sta nei dettagli. Il pulsante «Prezzo» è diventato «€» con la
    matita: basso 32 px ma si tocca su almeno 44, e lascia posto al nome.
- **La fonte dei prezzi una volta sola**: se tutte le righe con un prezzo vengono dalla stessa fonte, la fonte e la licenza
  si scrivono una volta sotto i reparti, non su ogni riga. Con fonti diverse resta su ogni riga.
- **«Spunta con il codice» si apre nella finestra** (`Window`), come «In calendario», non dentro la pagina. «Gestisci lista»
  resta lì dove si apre: dentro c'è la copia in un'altra casa, che deve ricordare la sua richiesta se la si chiude e riapre.
- ~~**«Aggiungi a mano», «Ricette, negozio e dispensa», «Altri negozi»,~~ «Già in dispensa» e «Già acquistato»** sono schede
  uguali ai reparti. Nessuna scheda dentro un'altra.
- **Stampa e «Copia testo»** contengono anche i reparti chiusi (in stampa si aprono tutti).
- Gli avvisi su cosa è cambiato nella lista restano sopra il totale, dove sono già.

## La lista si ricalcola da sola (24/12/2026)

Decisione della proprietaria del 24/12/2026 («fai che le liste si ricalcolino da sole»), presa da lei e non delegata.
Prima una lista cambiava solo quando qualcuno premeva «Vedi cosa cambia» negli avvisi «La dispensa è cambiata» e
«Prezzi cambiati»; ora una lista ancora aperta si rimette in pari da sola.

- **Quando**: quando la lista si apre o si rilegge (`GET /shopping-lists/:id`, anche il giro di 4 s delle liste di
  casa). Nessun ciclo in background e nessun lavoro per le liste che nessuno guarda: si aggiornano alla prima lettura.
- **Su cosa**: un'impronta (`shopping_lists.auto_recalc.stamp`, `apps/api/src/lists/auto-recalc.ts`) di tutto ciò da
  cui la lista dipende: ricette e versioni (dosi, resa), righe e riconoscimento degli ingredienti (compreso il
  ricollegamento delle 04:30), correzioni, conversioni, abbinamenti ai prodotti, prodotti e prezzi del negozio della
  lista, i pasti del calendario dei suoi giorni (aggiunti, tolti, spostati, persone), la dispensa se la conta, la
  versione del motore e il giorno. Ci sono anche i listini della catena per un negozio aggiunto a mano, gli alimenti
  in cui uno è stato unito, i figli accettati (il «latte» prende il prezzo del «latte intero») e gli avanzi dei pasti
  della lista in altri giorni. Impronta uguale: niente calcolo. Impronta diversa: si calcola con la stessa anteprima
  e lo stesso «applica» di «Vedi cosa cambia», come senza anteprima (una riga non spuntata servita solo a pasti
  passati resta: può essere stata comprata senza spunta), e si scrive solo se qualche riga cambia davvero: una riga
  spuntata con la stessa integrazione e lo stesso controllo non si riscrive, così la sua versione non cambia.
- **Ricetta cambiata**: la lista passa alla versione attuale della ricetta, se chi la calcola può leggerla e il tipo
  di resa non cambia; le scelte tra alternative e le righe facoltative seguono la riga con la stessa posizione e nome.
- **Calendario**: i pasti nuovi, tolti o con altre persone sui giorni della lista entrano da soli. Un pasto che non si
  sa se appartenga alla lista (l'avviso del calendario lo chiede già) non si indovina: resta l'avviso di sempre.
- **Cosa fa la persona resta**: spunte, righe a mano, righe tolte o cambiate, note, prodotto scelto, «C'è», il nome.
  Una riga spuntata che ora serve di più resta spuntata e mostra solo la differenza («da integrare»); una riga
  spuntata non sparisce mai (se non serve più diventa «non serve»). Le righe nuove vanno in fondo: chi sta facendo la
  spesa non vede la lista saltare, solo una riga «Aggiornata da sola alle 18:40»
  che, premuta, dice cosa è cambiato con i nomi, e sparisce dopo 12 ore (prima era un riquadro con «Ok»: vedi «La lista:
  prima il cibo»). Un reparto scelto a mano resta.
- **Concorrenza**: il calcolo prende i lock di «applica» (calendario, dispensa, lista) e riscrive solo se la lista ha
  ancora la versione da cui è partito; le spunte hanno la loro versione per riga e il controllo `seen`, quindi una
  spunta arrivata intanto non si perde (al più chi l'ha data riceve il 409 di sempre e la ridà sul numero nuovo).
- **Mai toccate**: liste archiviate, liste con righe già messe in dispensa, la storia, le liste delle stanze. Quando
  tutte le righe da comprare sono spuntate la spesa è fatta: la dispensa non conta più (quel che si mangia dopo non è
  di questa lista), le ricette sì.
- **Parsimonia**: niente calcolo se nulla è cambiato; cambi vicini (meno di 10 s dall'ultimo aggiornamento da solo) si
  prendono insieme alla lettura dopo; se il calcolo fallisce la lista resta quella di prima con la sua ora vera. Un
  errore che tornerebbe uguale non si riprova finché l'impronta non cambia; uno passeggero (un conflitto, il
  database che non risponde) si riprova dopo un minuto.
- **Permessi come prima**: una lista di casa si calcola come chi l'ha calcolata (se è ancora in casa, se no chi la
  legge); i prezzi si mostrano solo a chi può vederli.
- **«Ricalcola»** resta come comando secondario (l'editor delle ricette della lista). Gli avvisi «La dispensa è
  cambiata» e «Prezzi cambiati» sono tolti; «Dosi da rifare» resta solo per le liste che il calcolo da solo non
  riesce a rifare, e il calcolo da solo lo toglie quando riesce.
- **Limiti noti**: l'impronta non conta preferenze di prodotto, carte fedeltà, alias e i pasti presi da altre liste
  (cambiano con un «Ricalcola» a mano); un'anteprima a mano aperta prima di un aggiornamento da solo riceve 409 e va
  rifatta; le prove API già esistenti girano con l'aggiornamento da solo spento (codificano il comportamento di
  prima), quelle nuove sono in `list-autorecalc.test.ts`. Una lista il cui calcolo fallisce sempre non lo dice
  sulla pagina (resta l'ora del calcolo, e «Ricalcola» a mano mostra l'errore). Una riga inserita in cima alla
  ricetta sposta le posizioni: le scelte tra alternative e le facoltative tornano quelle di base.

## La settimana: pasti chiudibili, ogni piatto con la foto (24/12/2026)

> Superata lo stesso giorno da «La settimana come un'agenda»: niente più griglia. Restano la foto su ogni piatto, i pasti che si chiudono dal
> loro nome e la scelta ricordata sul dispositivo.

La proprietaria voleva una settimana più compatta, con pranzo e cena visibili insieme su un portatile. Tra due bozze ha
scelto «tutto con la foto»: ogni piatto ha la sua tessera con la foto, nessuno nascosto sotto «Altri N», e i pasti
(Pranzo, Cena, …) si chiudono dentro la griglia (**decisione della proprietaria, 24/12/2026**). Il resto è **deciso su
delega della proprietaria, 24/12/2026, si può cambiare**.

- **Ogni posto è una riga che si apre e si chiude dal suo nome**, un pulsante con la freccia e `aria-expanded`. Chiusa
  mostra una foto piccola per ogni piatto, giorno per giorno; ogni foto è un pulsante che apre il pasto, con il nome del
  pasto per i lettori di schermo e nel suggerimento. Con un solo piatto accanto alla foto c'è anche il nome.
- **La scelta resta sul dispositivo** (`localStorage`, `boh:settimana-pasti`), solo per i posti toccati: gli altri
  seguono la regola di prima (pranzo e cena aperti, gli altri aperti se hanno qualcosa o sono fissati nelle
  impostazioni). Non va sul server: su telefono e portatile si vogliono cose diverse. Quindi un posto mai toccato
  può cambiare da una settimana all'altra (la colazione aperta nella settimana in cui c'è, chiusa in quella dopo),
  come prima si vedeva o no: chi lo vuole fermo lo apre o lo chiude una volta.
- **Una riga chiusa non ha «+»** e le sue foto piccole non si trascinano: per aggiungere o spostare da lì si apre.
- **«Mostra colazione, merenda e dolce» non c'è più nella settimana**: colazione, merenda e dolce sono righe chiuse
  come le altre, e si aprono una per una. Nel giorno resta.
- **Su una riga chiusa si lascia ancora un pasto trascinato** (#207): il pasto va in fondo a quella cella, con lo stesso avviso e
  «Annulla». La riga resta chiusa.
- **Ogni tessera ha un'immagine.** Senza foto, o se la foto non si carica, c'è il disegno della categoria
  (`RecipeArt`), grande uguale e **fermo**: una settimana di disegni che si muovono sarebbe troppo. Il «niente
  segnaposto» di `design.md` è superato.
- **Con più piatti nello stesso posto le tessere si abbassano**: la foto va di lato e il titolo ha tre righe, ma non si
  toglie nessuna foto.
- **«In lista», nota e commenti diventano piccole icone**, con il nome nel suggerimento e nel nome accessibile della
  tessera; per i commenti resta il numero.
- **Sotto l'ultimo piatto c'è un «+» basso** finché il posto ha spazio (tre pasti). Prima il secondo pasto si
  aggiungeva solo dal pannello del primo: con le tessere più basse un «+» lì è più diretto, e il pannello lo offre
  ancora.
- **L'intestazione dei giorni è più bassa**: nome e numero sulla stessa riga. Ogni riga dei pasti è un riquadro tenue
  con gli angoli tondi, al posto dei filetti.
- **Sul telefono** i posti vuoti continuano a non vedersi; quelli con qualcosa hanno il nome con la freccia e si
  chiudono allo stesso modo, con le foto piccole in fila.
- Su un portatile 1440×900, con le scelte di partenza, pranzo si vede intero e cena comincia in fondo; chiudendo
  colazione (se ha qualcosa) si vedono entrambi.

## Il costo della ricetta, da capo (24/12/2026)

La proprietaria, sul riquadro «Costo» della ricetta: «è strano anche il blocco enorme del costo» e, dopo la #203, «questo
continua ad essere brutto e poco comprensibile». Il riquadro è rifatto da capo. Il come è **deciso su delega della
proprietaria, 24/12/2026, si può cambiare**. Il motore e i numeri non cambiano, e nemmeno API e contratti: cambia solo come si
legge.

- **Un numero solo.** Al posto delle tre caselle («Da spendere», «Spesa partendo da zero», «Valore degli ingredienti usati»,
  spec §12.1) c'è un numero grande: «Circa 5,68 €», cioè «Da spendere». Sotto, la quota a persona quando la ricetta è per
  persone, e a parole cosa resta fuori («senza i semi di sesamo»). Mai «Almeno», mai «+ ?»: un prezzo che manca è un nome,
  non un segno. Senza nessun prezzo restano «Mancano N prezzi su M».
- **Le altre due metriche sono frasi**, e solo quando dicono qualcosa di diverso dal numero: «Quello che finisce nel piatto
  vale circa 3,51 €» e, solo se una dispensa è contata, «Senza la dispensa spenderesti circa 7,20 €». È una deviazione dalla
  spec §12.1 nella presentazione: le etichette cambiano, ma ogni metrica resta col suo nome a parole e nessuna prende il posto
  di un'altra.
- **Le righe sono sempre in vista**: ingrediente e dose, prodotto e confezione, prezzo. Niente più «Dettaglio per
  ingrediente» né gruppi «Da comprare» / «Da confermare».
- **q.b. nella stessa lista**, con il prezzo di una confezione («se lo compri», fuori dal totale) e «Ce l'ho» / «Lo compro»
  sulla riga. «Ce l'ho» è la conferma `sufficient`; «Lo compro» è `one_package` per quello senza quantità e `not_enough` per un
  lotto in dispensa di quantità sconosciuta. Dove si può dire solo «Ce l'ho» (tre pezzi di qualcosa venduto a peso) c'è solo
  quello. Le risposte restano sulla riga e si tolgono ripremendo; se le dosi cambiano la riga lo dice («le dosi sono cambiate:
  scegli di nuovo»). Le vecchie parole «Ce l'ho, basta», «Compro una confezione», «Basta», «Non basta» non ci sono più.
- **Negozio, dispensa, carta e budget dietro «Cambia»**, nella stessa `Window` di «In calendario», con una riga che li
  riassume («Esselunga, Pavia · senza dispensa · con carta · budget 20 €»). Senza negozio la scelta del negozio sta invece nel
  riquadro, perché è l'unica cosa da fare.
- **«Aggiorna stima» non c'è più**: la stima si rifà da sola a ogni cambio, e i prezzi si rileggono se si torna sulla pagina
  dopo dieci minuti.
- **La riga col prezzo è un pezzo condiviso** (`ItemPrice.tsx`: prezzo a fine riga e «Ce l'ho» / «Lo compro»), perché la
  lista della spesa usi le stesse parole e la stessa forma.
- Restano come prima: la riga chiusa (ora «Circa 5,68 € · senza … · Esselunga»), l'annuncio a riga chiusa, «Calcola il costo»
  per chi non ha una sessione, «Prezzi demo», «Inserisci o correggi un prezzo».
- Le schede di «Cosa cucino» e delle stanze, che qui usavano ancora «+ ?», sono cambiate in «La lista: prima il cibo».
- Una riga q.b. con il prodotto del negozio usa le parole della lista («La spesa q.b. ha il prezzo di una confezione»):
  «circa» davanti al prezzo e la nota «prezzo stimato di una confezione» (`ONE_PACKAGE_ESTIMATE` in `pricing/format.ts`).

## «Lista della spesa dai pasti» senza elenco di caselle (24/12/2026)

La proprietaria, dal telefono: quindici caselle uguali «Martedì pranzo è già in «Spesa di giovedì». Metti lo stesso», senza
il nome del piatto e con il bottone fuori dallo schermo. Tutto questo è **deciso su delega della proprietaria, 24/12/2026, si
può cambiare**.

- **Una frase al posto delle caselle**: «Aggiungo 4 pasti. Altri 11 sono già in «Spesa di giovedì».» Con più liste, una riga
  per lista con quanti pasti ha e «Apri», mai una riga per pasto.
- **Tutti già in una lista**: il bottone principale è «Apri la lista», e accanto «Fanne un'altra lo stesso», che li rimette
  tutti.
- **«Scegli i pasti»** è chiuso. Aperto, ha i piatti divisi per giorno, con foto, porzioni e «già in lista»; la casella del
  giorno li prende o li toglie tutti.
- **Un pasto tolto a mano resta fuori per sempre da quella lista** (`excludeMealIds`): senza, il ricalcolo all'apertura (#217)
  lo rimetterebbe subito.
- **Il dialogo dice cosa la lista fa da sola.** Una lista aperta prende all'apertura i pasti nuovi dei suoi giorni: se è il
  caso, il dialogo scrive che i nuovi entrano da soli. Non lo scrive per una lista con ingredienti già messi in dispensa o con
  ricette che non sa più collegare, perché quelle non lo fanno.
- **Il bottone è sempre in vista e conta** («Crea lista con 4 pasti»). Con zero pasti è spento e senza numero.

## Prodotti trovati da soli, anche al posto di quello che manca (24/12/2026)

Una lista vera aveva 38 righe senza prodotto o senza prezzo. La proprietaria: «trova tutto», con regole che
valgano in generale. Le regole stanno in `alimenti.md` §5.2, §5.4 e §5.5, `spesa.md` §5.1, §5.3 e §5.6,
`prodotti.md` §2.3.

**Decisioni della proprietaria:**

- **Macinato di manzo**: se il negozio non ce l'ha vanno bene gli hamburger di bovino.
- **Peperoncino fresco**: se manca si usa quello secco.
- **Tuorlo**: si compra come uovo. **Pane casereccio**: vale come pane.
- **Per gli altri casi** le regole le sceglie chi implementa.

**È una deviazione**: `alimenti.md` diceva che le sostituzioni sono sempre scelte esplicite, e la spec (§9.3) le
propone come varianti della preparazione. Qui la ricetta non cambia: cambia solo che cosa si compra, solo se
l'alimento non si può comprare in quel negozio, solo per le coppie scritte nel catalogo, e la riga lo dice.

**Deciso su delega della proprietaria, si può cambiare:**

- **Le altre coppie**: lamponi, ribes, mirtilli e more → frutti di bosco misti; Digestive → biscotti secchi;
  zafferano in pistilli → in polvere; pane casereccio → baguette; pane per hamburger → panini.
- **Peperoncino secco, 0,13 g per grammo di fresco**: è il rapporto fra le parti che non sono acqua
  (`docs/sources.md`). Dice quanto comprarne, non quanto è piccante.
- **Zafferano 1 a 1**: polvere e pistilli sono la stessa spezia. La polvere colora prima, quindi al massimo se ne
  compra un po' troppa.
- **«Peperoncino dolce in polvere» è paprika dolce**, «peperoncino in polvere piccante» è peperoncino secco.
- **Un sostituto in dispensa non copre l'alimento**, e quando si compra ci va con il suo nome.
- **Le uova in dispensa coprono anche tuorli e albumi**: prima la riga diceva «controlla». Vale solo se si sa quante sono.
- **Pesi di un pezzo**: foglia di alloro 0,5 g, cespo di sedano 400 g, panino 75 g, baguette 250 g. Sono stime.
- `ENGINE_VERSION` passa a 5 e `PRODUCT_MATCHER_VERSION` a 8: i prodotti già caricati si rileggono con il job notturno, le
  liste aperte quando qualcuno le apre. Il timbro che lo decide conta anche i prezzi e gli abbinamenti di quello che si
  compra al posto di un alimento: se torna il macinato, la lista lascia gli hamburger.

## Perché mancano i prezzi: quindici ricette in un discount (24/12/2026)

La proprietaria, su una lista vera con 23 righe senza prezzo su 81: «va ancora capito perché non ci sono». Le cause e i
loro codici stanno in `spesa.md` §5.7, con la prova scritta a mano che le ripete.

- **Una causa nuova, `not_in_store`**: prima «questo negozio non ce l'ha» e «il prezzo è scaduto» erano tutti e due
  `missing_price`. È un valore in più, e si dice solo se del negozio abbiamo il listino della catena.
- **Alimenti, scaffali e misure**: sistemate le cause generali, non quella lista. Le erbe fresche hanno il peso di
  mazzetto, ciuffo, rametto e foglia: sono stime, e lo dicono. «8 foglie grandi» non dice quanto pesa un pezzo, e resta
  da confermare: contarle come otto mazzetti darebbe un prezzo sbagliato.
- **La colla di pesce può contenere pesce**: la gelatina in fogli ora avvisa chi lo evita.
- **«Bacon» è pancetta, «panna montata» è panna fresca, «marmellata di frutti di bosco» è marmellata**: è quello che si
  compra.
- **«Pane tostato» e «1 peperoncino» restano una domanda**: pane o pancarré, fresco o secco.
- `ENGINE_VERSION` passa a 6, `MATCHER_VERSION` a 5, `PRODUCT_MATCHER_VERSION` a 9. I prodotti e le ricette già salvati si
  rileggono con il job notturno (`CATALOG_RELINK=apply`) o con `ops relink --apply`; fino ad allora sul sito valgono gli
  abbinamenti di prima.
- **`ops coverage --unpriced`** usa solo dati pubblici: con pochi utenti anche i conteggi sulle liste direbbero cosa
  compra qualcuno.

## I negozi, più belli e divisi per catena (24/12/2026)

La proprietaria, su «Boh, negozio e prezzi»: «anche qui è brutto, fai meglio la UI» e «rendi tutto più bello please».
La stessa catena compariva più volte con nomi simili, senza dire quale scegliere. **Deciso su delega della proprietaria,
24/12/2026, si può cambiare:**

- **Il tuo negozio in grande**, sul blocco melanzana: nome, posto, quanto sono completi i prezzi e quando sono stati
  aggiornati. Un solo pulsante zucca.
- **Quanto è completo un listino si dice a parole**, su quattro gradini: nessun prezzo, «Pochi prezzi» (meno di 200 cibi),
  «Una parte del listino» (da 200), «Listino ampio» (da 1000). Le soglie sono una stima di chi implementa, in
  `storeGroups.ts`. Non diciamo mai «listino completo»: non lo sappiamo.
- **I negozi di una catena stanno in una scheda sola**, prima quelli con più prezzi. A parità, il negozio viene prima del
  sito. «Il più completo» c'è solo se uno ne ha davvero più di tutti gli altri.
- **Se stai usando un negozio con pochi prezzi** e un altro della stessa catena è almeno un gradino sopra, la pagina lo dice
  accanto ai prezzi. Non cambia niente da sola.
- La catena si riconosce dal catalogo o, se manca, dal nome del negozio, con le regole di `recognizeChain`.
- L'elenco mostra 9 negozi alla volta invece di 5: tre righe da tre.
- Niente loghi o immagini delle catene: non abbiamo la licenza.

**Ritorno alla versione precedente.** Cambia solo il sito: nessuna migrazione, nessuna modifica all'API.

## La dispensa per posto, con il cibo prima delle impostazioni (24/12/2026)

La proprietaria, guardando «Boh, dispensa» sul sito: «pure qui non mi piace, confuso», e «rendi tutto più bello
please». Le impostazioni pesavano quanto il cibo, e tutto stava in un elenco senza gruppi.

**Deciso su delega della proprietaria, 24/12/2026, si può cambiare:**

- **Una scheda per posto**: «Da usare presto» in testa, poi «Frigo», «Freezer», «Dispensa», «Senza un posto». Se nessuna
  cosa ha un posto resta un elenco solo. Cambia l'elenco unico «Tutto il resto» deciso prima.
- **Sul desktop la larghezza delle schede dipende da quante cose hanno**: una regola nel codice (`arrange.ts`) sceglie
  la divisione con meno altezza e meno vuoto, senza cambiare l'ordine.
- **La quantità è in grassetto sotto il nome.** «c'è, non so quanto» diventa «c'è»: per chi aggiunge la scelta si chiama ancora
  «Ce l'ho ma non so quanto».
- **Aggiungere è nel blocco melanzana**, in cima.
- **«Conta per la spesa» è un interruttore** accanto, al posto del paragrafo in fondo con «Usala per la spesa». Ora si può anche
  spegnere: allora idee, costi e nuove liste non usano nessuna dispensa. Vale su questo dispositivo, come prima.
- **Un menu solo** per rinominare, creare, portare in casa, copiare ed eliminare, al posto di «Nuova dispensa» in cima e della
  tendina «Nome e altre azioni» in fondo.

**Ritorno alla versione precedente.** Cambia solo il sito: nessuna migrazione, nessuna modifica all'API.

## La lista: prima il cibo (24/12/2026)

La proprietaria, sul sito vero, dal computer: «la lista della spesa uguale, confusionarissima, non capisco nulla con quei
??? dei prezzi che non ci sono»; e sull'elenco delle liste: «questo pure cosa sono tutti sti nomi, e poi non posso cambiare
il titolo».

**Decisioni della proprietaria:** via «+ ?», via l'elenco dei nomi, titolo che si cambia.
Il resto è **deciso su delega della proprietaria, 24/12/2026, si può cambiare**.

- **Il cibo è la pagina.** Sopra i reparti ci sono solo il titolo, una riga («15 ricette · 29 dic – 1 gen · Esselunga»),
  una barra sottile con «12 di 80 presi» e il totale.
- **I reparti sono tutti aperti.** Uno finito si chiude da solo dopo un attimo, anche mentre si fa la spesa, e si riapre se
  qualcosa torna da prendere. Non si chiude se dentro si sta scrivendo o se sta sopra quello che si guarda: la pagina non
  salta. Aperto o chiuso non si ricorda più: dei reparti chiusi giorni prima erano una lista senza cibo.
- **Un'azione principale alla volta.** Finché non c'è niente nel carrello le azioni sono ~~«Aggiungi a mano» e «Opzioni», tutte e
  due secondarie~~ «Opzioni», secondaria, e il campo «Aggiungi a mano» sopra il cibo: la cosa da fare è spuntare. Dalla prima spunta quella principale è «Aggiungi gli acquisti alla dispensa»;
  prima sta in «Opzioni».
- **«Opzioni»** raccoglie quello che serve ogni tanto: «Spunta con il codice», chiudere i reparti, ricette, negozio e
  dispensa, altri negozi, gestione della lista. Non «Altro», che è già il nome di un reparto. Com'è diviso dal 28/12/2026:
  «La lista: ricette, opzioni e aggiunte».
- **Mai un punto interrogativo al posto di un prezzo**, né nella lista, né nelle schede di «Cosa cucino», né nelle stanze.
  Il totale è «circa 156 €» e sotto c'è «23 prodotti senza prezzo», un pulsante che mostra solo quelli. Un totale incompleto
  ha sempre accanto quanti ne mancano; con prezzi tutti certi dice «almeno». Se non c'è nessun prezzo non c'è una cifra.
- **I centesimi solo sotto i 10 €** quando la somma è indicativa: «circa 156 €». Una somma tutta certa li tiene.
- **I reparti dicono quante righe e quanto costano**, se un prezzo c'è; «almeno» quando a qualche riga manca. Quante sono lo dice il
  totale, non ogni reparto.
- **Una riga senza prezzo dice perché**, con le parole di quello che i dati sanno davvero (`rowReason` in `lists/text.ts`), e
  offre «Scrivi il prezzo» (sul telefono una matita e «Prezzo»: lo spazio è del cibo). Il negozio non è ripetuto in ogni riga:
  sta sotto il titolo. Il prezzo scritto entra nel totale della pagina. Il confronto fra negozi non lo conta: vale per
  quello che si è comprato, non per un altro negozio.
- **«Aggiornata da sola alle 18:40» è una riga**, senza riquadro e senza «Ok». Premuta, dice cosa è cambiato con i nomi
  (`autoChange.names`, solo per i ricalcoli da qui in poi: prima restano i numeri).
- **Il titolo si cambia nella pagina**: la matita accanto, Invio salva, Esc annulla. Può farlo chi può modificare la lista. Il
  ricalcolo da solo non tocca mai il titolo.
- **La scheda nell'elenco**: titolo, «15 ricette · 29 dic – 1 gen», quanto manca e fino a quattro foto, con «+11». I nomi dei
  piatti sono nella lista. I giorni sono quelli dei pasti presi dal calendario (`days`); senza calendario non ci sono.

## Codice a barre acceso senza la prova a mano (24/12/2026, issue #42)

`docs/sources.md` chiedeva, prima di accendere Open Food Facts, una prova su 20 codici di prodotti veri. Alla proprietaria
è stato detto che mancava; ha risposto: «accendi codice a barre».

**È una rinuncia, non una prova superata.** Nessuno ha contato quanti prodotti si trovano, quanti hanno una quantità
leggibile e quante volte l'alimento proposto è quello giusto. Vale solo per Open Food Facts.

Quello che c'era già e resta com'è:

- **l'alimento e la quantità sono una proposta**: in dispensa entra solo quello che la persona conferma. Nella lista no: se il
  codice porta a una riga sola la spunta subito, con «Annulla». Una proposta sbagliata può quindi spuntare la riga sbagliata;
- **gli allergeni portano scritto da chi vengono**, con il link alla pagina del prodotto; se non ne dichiarano, si dice di
  guardare l'etichetta;
- **parte solo per chi ha un account**, un codice alla volta, al massimo 10 al minuto per tutto il sito, con la pausa dopo
  `429` e `503`. A loro arriva il codice e nient'altro.

Aggiunto con l'accensione, **deciso su delega della proprietaria, 24/12/2026, si può cambiare**:

- **«Controlla comunque l'etichetta»** anche quando Open Food Facts dichiara degli allergeni: prima lo dicevamo solo se
  non ne dichiarava;
- **chi aspetta in fila non parte** se intanto ci hanno rifiutato o qualcuno ha spento la fonte;
- **`ops.js off-trial` non parte mentre il sito li interroga**, o dopo un rifiuto: è un programma a parte, e insieme
  supererebbero il limite di 15 al minuto;
- la pagina Privacy dice che il codice può arrivare a Open Food Facts.

**Due interruttori.** Questa modifica porta lo stato `enabled`, nel registro e con la migrazione 0052 per il database che c'è
già. La migrazione cambia solo una fonte in valutazione, come la 0041: se qualcuno l'ha spenta, o se loro ci hanno
rifiutato, resta così. Senza `OFF_LOOKUP_ENABLED=true` sul server il sito non chiede niente a nessuno.

**Ritorno alla versione precedente.** Il seed non cambia lo stato di una fonte che c'è già, quindi la fonte resterebbe
accesa: per spegnerla basta `ops.js provider-status open-food-facts disabled`.

## La settimana come un'agenda (24/12/2026)

La proprietaria, sulla settimana del calendario: «questo calendario così non mi piace, troviamo un modo migliore». Sul
pannello di un pasto: «neanche qui mi piace, lì sotto è confusionario».

**La settimana è una sua scelta** (24/12/2026), tra tre bozze: **un'agenda, una riga per giorno**. Vista la bozza su desktop:
«la foto che hai mandato del calendario mi piace». La griglia aveva un riquadro per ogni posto di ogni giorno, quasi tutti
vuoti; qui si disegna solo quello che c'è.

- **Una riga per giorno**: numero e nome a sinistra (il link alla giornata), accanto i posti che hanno qualcosa. Un giorno
  vuoto è una riga bassa. Una settimana normale, senza avvisi sopra, sta in uno
  schermo da 1440×900; una molto piena si scorre.
- **Una scheda sola**, uguale dappertutto: foto a sinistra, titolo, e solo ciò che chiede qualcosa o è fatto.
- **Resta la foto su ogni piatto** («tutto con la foto»), con il disegno della categoria dove manca.
- **I pasti si chiudono ancora**, dal nome del posto, per tutta la settimana e su quel dispositivo.

Il resto, e tutto il **pannello**, è **deciso su delega della proprietaria, 24/12/2026, si può cambiare**:

- **Un «Aggiungi» per giorno**, che chiede il posto nel modulo, al posto di un «+» in ogni cella e sotto ogni piatto. Con il
  mouse compare sulla riga; con la tastiera e il tocco ci si arriva sempre.
- **Porzioni, «In lista», nota e numero dei commenti** non sono più sulla scheda: si leggono nel pannello, e nel nome
  accessibile. I commenti nuovi restano sulla scheda.
- **Trascinare**: su un giorno il pasto resta nel suo posto; i posti liberi compaiono mentre si trascina, solo quelli che la
  settimana usa. Per un altro posto, e senza mouse, c'è «Sposta in un altro giorno».
- **La testata è più corta**: niente frase sotto il titolo, il selettore accanto. Sul telefono non c'è più la fila dei sette
  giorni, e «Riempi i giorni vuoti» è un'icona accanto all'ingranaggio.
- **Una settimana vuota** è una riga di testo sopra i sette giorni, senza il disegno grande.
- **L'ordine del pannello**: foto, titolo, giorno e posto, porzioni, «Apri la ricetta» e «Ho cucinato»; poi le azioni; poi chi è
  a tavola; poi «Nota», «Avanzi» e «Spesa»; i commenti per ultimi.
- **«Elimina» sta tra le azioni in alto**, accanto a «Sposta» e «Cambia», con la sua icona: quieto, ma si vede appena si apre il
  pannello. Prima era un pulsante rosso in fondo, sotto a tutto.
- **Nel menu «Altro»** stanno le azioni più rare: proporre un altro piatto, aggiungere un altro pasto, collegare gli avanzi,
  trasformare in voce libera, scambiare, copiare, cambiare l'ordine.
- **Niente paragrafi di aiuto**: l'avviso sulle allergie nei commenti sta dietro una «i».
- **I commenti restano una conversazione**, gli altri a sinistra e i miei a destra, come aveva chiesto il 23/12/2026: nella bozza
  del pannello erano una lista semplice. Sono più vicini tra loro.
- **«Da decidere» nella settimana ha il disegno** (nel pannello né foto né disegno: lì ci sono le proposte), non le foto dei piatti proposti come nella bozza: l'API non le dà, e per una foto non si
  cambia un contratto.

**Ritorno alla versione precedente.** Cambia solo il sito: nessuna migrazione, nessuna modifica all'API.

## Via la barra in basso dal telefono (28/12/2026)

**Scelta della proprietaria**: «in mobile la barra sotto non ha senso», e in generale le pagine sul telefono si vedono male e
confondono. La barra in basso (§4.4, issue #35) è tolta: con quella in alto faceva due navigazioni, e insieme prendevano quasi
un quinto dello schermo.

Il resto è **deciso su delega della proprietaria, 28/12/2026, si può cambiare**:

- **Tutto dal «Menu» in alto.** Aveva già le stesse pagine: «Boh, scopri» era la home, cioè il logo; «Boh, gruppi» è «Boh, decidiamo
  insieme». Dispensa e lista sono a due tocchi da ogni pagina.
- **Il Menu si vede tutto insieme.** Prima era più lungo dello schermo e la Spesa restava sotto: per arrivare alla lista bisognava
  scorrere. Ora il nome della sezione è a sinistra e le sue pagine a destra, una riga ciascuna, senza la spiegazione sotto.
  Dai 640 px in su le spiegazioni restano.
- **Niente pulsanti in più nella barra in alto** per lista e dispensa: con logo, Menu e omino su un telefono da 360 px non ci
  stanno, e sarebbe di nuovo una seconda navigazione.
- **Le azioni ferme in basso** (salva una ricetta, la scelta nei gruppi) scendono sul bordo dello schermo,
  sopra la barra dei gesti del telefono (`--screen-end`).

### Il calendario sul telefono

- **«Crea la lista della spesa» sale accanto al titolo**, come «Crea la lista» con il carrello. In fondo copriva sempre un pasto,
  nella settimana e nel giorno.
- **Il pannello di un pasto comincia più in alto**: senza foto il disegno è alto 80 px e non 128, così si vedono prima i comandi e
  i commenti. Senza commenti il campo per scriverne non resta fermo in fondo: copriva la riga «Ancora nessun commento».
- **Le righe di un pasto** non mostrano più una lettera sola a destra («a» di «avanzi»): se il titolo è lungo va su due righe.
- **La finestra della lista**: i due giorni affiancati dove ci stanno e i due pulsanti sulla stessa riga, così «Scegli i pasti» si vede.

### Le ricette sul telefono

Deciso su delega della proprietaria, 28/12/2026: si può cambiare. Dal tablet in su cambia solo una cosa: il
catalogo non ha più la frase sotto il titolo.

- **Le schede del catalogo sono più basse**: titolo, categoria, tempo, difficoltà e quanto si spende. Quante cose mancano, quante
  sono da confermare e le porzioni stanno nella pagina della ricetta: è una deviazione da `docs/spec.md` §5.1, solo sul telefono.
  Un costo parziale dice «incompleto»; uno che non si può calcolare non si scrive.
- **«Come la vuoi?» e i modi di partire di Scegli** sono schede basse con il solo nome. La spiegazione resta per chi usa un
  lettore di schermo.
- **Nella pagina di una ricetta il cuore e «Gestisci» stanno sopra la foto**, così il titolo ha tutta la riga e non si spezza in
  quattro.
- **Nel modulo resta ferma in basso solo l'azione principale** («Salva»). Tre pulsanti coprivano un terzo dello schermo: gli
  altri sono in fondo al modulo, larghi uguali.

### Scegliere sul telefono

Deciso su delega della proprietaria, 28/12/2026: si può cambiare.

- **Scegli**: i sei filtri su due righe da tre, senza icona; il nome lungo di un negozio si ferma alla seconda riga e si legge
  intero aprendo il filtro. «Altre idee» e «Non lo so, sorprendimi» stanno sulla stessa riga. Una proposta senza foto ha il disegno
  piccolo accanto al titolo e non ripete il tempo. Così la prima si vede senza scorrere (prima cominciava a 1269 px).
- **Decidiamo insieme**: prima le stanze aperte, poi «Apri una stanza» e l'invito, anche sul computer. Lo stato della stanza sta
  sotto il nome.
- **Il voto**: quando hanno votato tutti, «Ecco com'è andata» sale sopra i voti, anche sul computer. Solo il primo piatto
  che si può scegliere ha il pulsante pieno.
- **La ruota**: le idee sono scritte una volta sola, nell'elenco che si modifica, con il colore dello spicchio accanto. Prima
  c'erano due elenchi uguali.
- Le frasi sotto i titoli di queste pagine sono più corte o tolte, anche sul computer.

### Dispensa, casa e impostazioni sul telefono

Deciso su delega della proprietaria, 28/12/2026: si può cambiare.

- **Dispensa**: «Conta per la spesa» non ripete che le liste di casa usano le dispense di casa. Correggendo un cibo,
  «Salva» e «Annulla» si dividono la riga e «Togli dalla dispensa» ne ha una sua.
- **Casa**: liste, dispensa e calendario sono tre pulsanti uguali su una riga. «Nomina amministratore» e «Togli dalla casa»
  stanno nel «⋯» accanto al nome, anche sul computer. Che cosa resta in casa di chi esce si legge dopo «Voglio uscire», in un
  elenco, prima di confermare.
- **Impostazioni**: testi più corti, anche sul computer. L'avviso sulle allergie serie resta.

## La lista: ricette, opzioni e aggiunte (28/12/2026)

Cinque richieste della proprietaria, 28/12/2026, dopo aver usato la lista sul telefono. Le richieste sono **decisioni sue**; il
come è **deciso su delega della proprietaria, 28/12/2026, si può cambiare**.

- **«Deve essere più chiaro e del tutto leggibile a che ricette si riferisce».** Sotto ogni cibo ci sono i nomi di tutte le
  sue ricette, interi, con una pentola davanti: mai tagliati, mai «e altre 2». Una riga può quindi essere più alta. Con una
  ricetta sola non si ripete su ogni riga, come prima.
- **«La visualizzazione per ricetta anche, non solo per reparto».** Un selettore «Per reparto / Per ricetta» sopra il cibo,
  solo se le ricette sono più di una. Lo ricorda il dispositivo, per tutte le liste.
  - Per ricetta c'è una scheda per ognuna, nell'ordine della lista, e in fondo «Altre cose da comprare» per quello che non
    chiede nessuna ricetta. Un cibo di due ricette sta sotto tutte e due («anche per …»): è la stessa riga, e spuntarla in
    una la spunta nell'altra. Quello che si sta scrivendo in una riga resta se si cambia vista.
  - La quantità è quella da comprare per tutta la lista, non la parte di quella ricetta. Per questo la scheda di una ricetta
    non ha un prezzo: sommando le schede si conterebbe due volte lo stesso pacco.
  - «N prodotti senza prezzo», la stampa e «Copia testo»: il primo mostra sempre i reparti, e il testo copiato resta per
    reparto con le ricette accanto. La stampa segue quello che si vede.
- **«Queste opzioni sono molto confuse».** Il pannello è diviso per momento: «Mentre fai la spesa», «Cosa cucini e dove
  compri», «Questa lista», e per una lista di casa anche di chi è. Ogni azione è una riga intera con il suo disegno; quello che
  si apre ha un riquadro suo e una frase che dice cosa c'è dentro. «Gestisci lista» non c'è più: copia, stampa, archivia ed
  elimina si vedono subito, elimina in rosso.
- **«Voglio poter aggiungere a mano qualcosa alla lista», «tipo patatine, bicchieri».** Si poteva, ma dietro un pulsante che non
  si trovava. Il campo «Aggiungi a mano» sta sempre sopra il cibo, anche nella lista di una stanza aperta. Uno solo: scrivi,
  Invio, e il campo è pronto per la cosa dopo. «Quanto» si scrive nel nome («2 pacchi di tovaglioli») o dopo, nei dettagli
  della riga, dove c'è anche il reparto. In una stanza quei due campi li ha solo
  chi l'ha creata, come prima: gli altri scrivono quanto nel nome o nella nota.
- **«Una select che si popola con le cose del negozio, con ricerca, e puoi inserire se non è nella lista».** Se la lista ha un
  negozio, da due lettere in su sotto il campo compaiono fino a 12 suoi prodotti con marca, confezione e prezzo
  (`GET /sales-contexts/:id/suggestions`). La prima riga è sempre quello che hai scritto, e Invio aggiunge quella: non si
  finisce per comprare un prodotto non scelto. Toccando un prodotto entrano nome, marca, confezione e reparto.
  - Si cerca tra tutto quello che il negozio vende, anche quello che non si mangia: è l'unico posto (vedi «La pagina di un
    negozio»). Un prodotto non abbinato a un alimento va in «Altro».
  - Prima quelli che cominciano con le parole scritte, poi quelli che le hanno nella parte del nome che dice cos'è, poi i
    nomi più corti.
  - **Il prezzo si vede nei suggerimenti ma non entra nel totale**: la riga aggiunta resta una riga scritta a mano, che non
    ha un prodotto dietro. Contarlo vorrebbe dire tenere il prodotto sulla riga e ricalcolarlo con gli altri: è un passo a
    parte, da decidere.

## Togliere dalla lista e aggiungere a una ricetta (28/12/2026)

«Devo anche poter eliminare cose dalla lista» e «aggiungerli anche a una ricetta, non per forza a caso»: **richieste della
proprietaria**, 28/12/2026. Il come è **deciso su delega della proprietaria, 28/12/2026, si può cambiare**.

**Togliere.** «Togli dalla lista» è nei dettagli («…») di ogni riga, in cima. Prima c'era solo per le righe scritte a mano e per
«Da ricomprare».

- **Quello che chiede una ricetta non si cancella: si mette da parte**, in «Tolte dalla lista», chiuso in fondo, con «Rimetti».
  Cancellandolo, il primo aggiornamento della lista lo riscriverebbe. Non entra nel totale, nella copia né nella stampa.
- **Resta tolto anche se la lista si aggiorna** e ne serve di più, senza dirlo ogni volta. Rimesso, ha la quantità di adesso. Se la
  sua ricetta esce dalla lista sparisce anche lui.
- **Vale anche per una cosa già messa in dispensa**: chi l'ha tolta non ne vuole altra, e un aggiornamento la lascia com'è. E vale
  se la lista mette insieme o divide le righe in un altro modo («tuorlo, uovo» in una riga, poi in due), purché fosse tolto tutto.
- **Una cosa già spuntata** va prima tolta dal carrello: la riga lo dice. Al contrario, se un telefono senza rete la spunta dopo che
  un altro l'ha tolta, è stata comprata: torna in lista, spuntata.
- **Le altre righe** si eliminano davvero, come prima.
- **In una stanza** lo fa solo chi l'ha creata, come per il resto della lista.
- La ricetta non cambia, e nemmeno il suo costo.

**Aggiungere a una ricetta.** Sotto «Aggiungi a mano» c'è «Per quale ricetta», con le ricette della lista e «Nessuna in
particolare», che è la scelta di partenza. Resta quella scelta per la cosa dopo. Si cambia nei dettagli della riga.

- La riga dice «per …» come le altre, e nella vista per ricetta sta nella scheda di quella ricetta.
- **Serve solo a dire per cosa è**: non entra nella ricetta, nelle dosi o nei costi, e non cambia con le porzioni.
- Se la ricetta esce dalla lista la riga resta, tra «Altre cose da comprare». Se torna, la ritrova.

**Dati.** Il segno «tolto» sta nel contenuto della riga; la ricetta in una colonna nuova, `shopping_items.for_recipe` (migrazione 0053), vuota per
tutte le righe che ci sono già. **Ritorno alla versione precedente:** la colonna in più non dà fastidio. Le righe tolte si vedrebbero tra
quelle «non più necessarie», e un aggiornamento della lista le rimetterebbe da comprare.

## I propri alimenti doppi (25/12/2026, issue #38)

Che ognuno abbia una pagina per unire i **propri** alimenti privati è una **richiesta della proprietaria** (25/12/2026): era il
pezzo che mancava alla decisione 2 di `docs/algoritmi/alimenti.md`. Le regole sono quelle del passo 9b, con lo stesso codice
(`apps/api/src/catalog/merge.ts`); qui c'è solo quello che cambia. API: `apps/api/src/routes/own-foods.ts`. Pagina:
`apps/web/src/features/foods/`. **Nessuna migrazione**: il registro delle unioni ha già tutto.

Il resto è **deciso su delega della proprietaria, 25/12/2026, si può cambiare**.

**Che cosa si può unire.** Due alimenti privati della stessa persona, in attesa o tenuti privati. Un alimento pubblico, di un
altro, inesistente o un id scritto male: sempre lo stesso 404, così la risposta non dice se esiste. Serve un account.
**Un privato in uno pubblico no**: §3.6 non ne parla. Lo fa l'operatrice dalla coda.

**Le unioni di ognuno e quelle dell'operatrice non si mescolano.** La riga di registro dice chi l'ha fatta e come
(`scope: "own"`): lei non vede le unioni di una persona e non può annullarle, e viceversa. Anche «Sono diversi» e «Non sono
doppioni» sono due risposte separate: `distinctForOwner` e `distinctFrom`, in `ingredients.attributes`.

**Che cosa conta l'anteprima.** Solo quello che la persona vede oggi: le sue ricette, le dispense e le liste sue o di una casa in
cui sta, i gruppi in cui è. Se è uscita da una casa, quello che ha lasciato lì segue l'unione ma non viene contato.

**Gli altri di una casa o di un gruppo** non imparano niente. In dispensa e nei gruppi vedono le stesse cose di prima. In una
lista di casa chi la aggiorna legge il nome rimasto, e l'anteprima lo dice.

**Annullare** si può finché chi è rimasto è ancora un alimento privato della persona. Se nel frattempo l'operatrice l'ha
approvato per tutti, o l'ha unito a uno del catalogo, la riga in «Unioni fatte» dice che non si annulla più. Se la persona l'ha unito a un
altro dei suoi, dice quale unione annullare prima.

**Il limite di 100 alimenti privati** conta anche quelli uniti ad altri propri: annullando tornano, e non devono superarlo.

**Account cancellato.** Dalle righe di registro di queste unioni spariscono i nomi e restano i due id, che servono alle liste
di una casa per ritrovare una cosa già comprata.

**La pagina**, «Boh, i tuoi alimenti»:

- **Prima le coppie che si somigliano**, cinque, poi «Mostra altri». Ogni alimento ha il disegno del reparto (le foto non ci
  sono; una proposta non ha ancora un reparto, e prende le posate), il nome e dove si usa.
- **«Unisci» e «Sono diversi» stanno sulla riga**, non in un «⋯»: rispondere è la sola cosa che si fa qui, come nei doppioni
  dell'operatrice.
- **Una finestra sola**: quale nome resta, che cosa cambia, «Unisci». Dice solo i posti toccati. Le due anteprime
  si chiedono insieme, così cambiare idea non fa aspettare.
- **Dopo, un avviso al posto della riga**, con «Annulla». Annulla subito se torna tutto com'era; se qualcosa non torna, prima lo
  dice.
- **Chiuse sotto**: «Scegli tu due alimenti» (con la ricerca se sono più di cinque), «Unioni fatte», «Segnati come diversi».
- **Ci si arriva** dalle impostazioni, dove il riquadro c'è per chiunque abbia un account (dal 26/12/2026: prima solo per chi
  aveva già un alimento suo, perché la pagina non serviva ad altro). Non sta nella barra né nei menu: si usa di rado. Nella barra resta accesa «Spesa».
- **Se un aggiornamento non riesce** la pagina resta com'è, con l'avviso e il suo «Annulla».

Per aggiungerne uno: «Aggiungere un alimento proprio», in fondo.

**Altri due limiti, accettati.** «Sono diversi» vale per i due alimenti di quel momento: se poi uno si unisce a un terzo, la
coppia nuova può essere proposta. Un'unione annullata, di chiunque, mentre gira la rilettura delle ricette fa saltare i
collegamenti di quel giro, per tutti: li fa il giro dopo.

**Ritorno alla versione precedente.** I dati reggono: quella versione legge già stato e rimando. La pagina dell'operatrice di
allora, però, elenca tra le sue anche le unioni di due proposte fatte da una persona, e le può annullare.

## «Dai un'occhiata prima di uscire» (26/12/2026)

**Deciso dalla proprietaria, 26/12/2026.** La stima «Sta finendo» **resta spenta**. Il metodo nuovo manca ancora un obiettivo: quando le
confezioni cambiano, la scorta in casa arriva al 131% del dovuto e il limite è 110% (con quello di prima gli obiettivi mancati erano
circa 40). Al suo posto, nella lista, un elenco da guardare prima di uscire: le cose «Da tenere sempre» che non risultano finite, dalla
spesa più vecchia, con il fatto e basta («comprato 3 settimane fa») e un tocco per aggiungerle. Non stima, non indovina, non cambia
quantità e non aggiunge righe da solo. La stima resta sul ramo `bia/pantry-estimate`, non pubblicata.

I dettagli sono **decisi su delega della proprietaria, 26/12/2026, si può cambiare**:

- **Dove.** Un riquadro chiuso nella pagina della lista, sopra i reparti. C'è se la lista è attiva, ha una dispensa e, quando si apre, niente è già spuntato: dopo è
  tardi per guardare in casa. Una volta aperta la pagina non sparisce alla prima spunta, o le righe si sposterebbero sotto il dito.
- **Che cosa non c'è.** Quello che «Da ricomprare» propone già (finito, buttato, mancante o sotto la soglia di «Avvisami sotto…»), quello
  che è già in questa lista in qualunque riga, comprese quelle «da controllare» e quelle scritte a mano con lo stesso nome, e quello ancora da comprare in un'altra lista.
- **La data.** «Comprato» solo se viene da una spesa. Per quello che è stato inserito a mano si sa solo quel giorno: «messo in
  dispensa 3 settimane fa». Se non si sa niente, lo dice, ed è in fondo.
- **«Aggiungi»** mette la riga dell'alimento, non un appunto: così dopo la spesa può entrare in dispensa. La quantità è una confezione come
  l'ultima volta, o sconosciuta. Premuto due volte, o da due persone della casa, la riga è una.
- **Per lo studio del ritmo** (frigo.md §5.3) non conta come «Da ricomprare»: nessun fatto diceva di comprarlo, ha deciso chi ha guardato.

## Comandi a voce in cucina: la prova sul dispositivo (25/12/2026)

La proprietaria ha chiesto i comandi a voce in modalità cucina: «avanti», «indietro», «ripeti» e poco altro. **Vincoli della richiesta**: l'audio
non si salva e non si manda a nessuno, nemmeno al nostro server; il riconoscimento sta sul dispositivo; il sito non deve reagire
alla propria voce che legge; licenza e peso del modello vanno controllati. Che anche i dati di addestramento debbano essere
dichiarati lo abbiamo aggiunto noi nel criterio, su delega.

Il resto è **deciso su delega della proprietaria, 25/12/2026, si può cambiare**. Numeri, criterio e fonti sono in
`docs/algoritmi/voce-cucina.md`, «Comandi a voce: seconda prova».

- **Per ora i comandi a voce non si fanno.** Nessuna via rispetta tutto il criterio, scritto prima di misurare.
- **Browser sul dispositivo: no.** Sui telefoni non esiste.
- **Vosk con la parola di richiamo «dispensa»: funziona, ma si ferma sulla licenza.** Riconosce il 96,7% dei comandi puliti e il 95,8% con
  rumore a 15 dB, senza comandi falsi in 74,5 minuti di parole e frasi e in 187 di parlato vero. Codice e pesi sono Apache 2.0, ma chi pubblica il
  modello non dichiara con quali registrazioni è stato addestrato. «Non chiaro» non passa, e il criterio non si abbassa.
- **Il sito che legge: basta la pausa.** L'ascolto si ferma durante la lettura e per 1 secondo dopo: 0 comandi falsi su 96 letture.
- **La prima prova finale era andata male** (10 falsi in 73,5 minuti). La seconda, con una regola in più e materiale nuovo, era dichiarata
  l'ultima: per questo un altro modello non è stato provato.

**Che cosa può sbloccarla**, a scelta della proprietaria: una risposta scritta di Alpha Cephei sui dati del modello; una prova nuova con
Citrinet italiano, che i dati li elenca; oppure la sua decisione di farsi bastare la licenza Apache 2.0 dichiarata da chi pubblica Vosk (una
rinuncia a quella riga del criterio, da scrivere qui come tale). Prima dell'interfaccia serve comunque un telefono vero.

## Aggiungere un alimento proprio (26/12/2026)

Il pulsante che mancava: **approvato dalla proprietaria** (26/12/2026). L'API c'era dal passo 9a (`POST /ingredients/proposals`)
e non cambia. Codice: `apps/web/src/components/ingredients/NewFoodWindow.tsx`. Come funziona è **deciso su delega della
proprietaria, 26/12/2026, si può cambiare**.

- **Dove.** Dove si cerca un alimento per sé e non si trova: in dispensa («Aggiungi un ingrediente»), tra quelli da tenere
  sempre e accanto a «non riconosciuto» quando si scrive una ricetta. Poi in «Boh, i tuoi alimenti». Una volta aggiunto è già
  scelto: si continua da dove si era.
- **Non** nelle pagine dell'operatrice, nei prezzi e tra i cibi da evitare: lì un nome nuovo, solo proprio, non
  corrisponderebbe a niente.
- **Nella ricetta solo se è privata.** Una ricetta pubblica, e quindi ogni import, usa solo alimenti pubblici (alimenti.md §3.4):
  il pulsante prometterebbe una cosa che il salvataggio non fa.
- **Si chiede solo il nome.** Reparto e «a peso o a pezzi» restano sconosciuti; li mette l'operatrice se lo approva. La finestra
  dice che gli allergeni non li sappiamo.
- **Prima si guarda se c'è già**, con lo stesso riconoscimento delle ricette. Se qualcosa somiglia, lo mostra e si può usare
  quello; «Aggiungi lo stesso» è una scelta. Con lo stesso identico nome si può solo usare quello che c'è.
- **In «Boh, i tuoi alimenti»** ora c'è anche l'elenco di tutti, chiuso: chi ne aggiunge uno deve poterlo vedere.

**Limiti noti.**

- Un alimento proprio non si può rinominare né eliminare: con un nome sbagliato se ne aggiunge uno giusto e si uniscono i due.
- Lo vede solo chi l'ha aggiunto, anche nella dispensa di casa (alimenti.md §3.4): la finestra lo dice.
- Se la ricetta diventa pubblica, l'alimento proprio non conta più per quella riga. Per uno appena aggiunto il modulo lo mostra subito
  («non riconosciuto»); per uno salvato prima, no.
