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
  browser resta collegato per `SESSION_IDLE_DAYS` (90) dall'ultima visita. **Da fare**: oggi
  nessun job cancella i principal scaduti (né ospiti né account, come già in M0); la pulizia
  periodica va aggiunta con M6, prima del deploy.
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
- **Limite di frequenza su `/auth/google/start`**: non c'è ancora. Ogni chiamata scrive una riga
  che scade in 10 minuti (le scadute si cancellano alla chiamata successiva); il rate limit
  generale arriva in M6.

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
- **AI facoltativa e spenta**: serve `ANTHROPIC_API_KEY` **e** `sendToAIAllowed` sulla fonte.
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
| @anthropic-ai/sdk | 1.20.0 | Solo se l'AI è accesa; importato comunque dal runtime |
| @opentelemetry/api | 1.10.0 | Dipendenza di `packages/db`: l'SDK Anthropic la porta come peer di drizzle-orm, che altrimenti si risolveva in due varianti con tipi `SQL` incompatibili |

