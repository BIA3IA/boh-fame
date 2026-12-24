# Registro delle fonti

Stato e permessi di ogni fonte di ricette, prezzi e luoghi (spec §8.3, §11.8). Il database
(`recipe_sources`, `price_providers`) parte da `packages/db/src/seed/registry.ts`; questo file
tiene le evidenze e le decisioni che giustificano ogni stato. Nessuna fonte esterna è attiva
per presunzione, con una sola eccezione voluta dalla proprietaria: i prezzi caricati in blocco
([ingest](#ingest--catalogo-caricato)), attivi dal 22/12/2026 mentre le evidenze mancano ancora.
Per le ricette, dal 22/12/2026 vale anche per i siti senza una voce loro: [web](#web--altri-siti).

## Ricette

### own — Ricette inserite a mano

- Stato: **enabled**. Nessun recupero di rete.
- Permessi: salvataggio e pubblicazione dei contenuti scritti dagli utenti stessi; la visibilità
  resta quella della singola ricetta: privata per default, pubblica se chi la scrive spegne
  l'interruttore «Privata» (decisione della proprietaria del 18/12/2026, `docs/decisions.md`).

### giallozafferano

- Stato: **enabled** dal 16/12/2026 (`fetchAllowed`, `storePrivateAllowed`). Dal 18/12/2026
  anche `publishMetadataAllowed`, `publishInstructionsAllowed` e `publishImagesAllowed` (la foto
  solo come link alla fonte, vedi sotto). `sendToAIAllowed` resta `false`. Parser `jsonld-1`.
- Host ammessi: `www.giallozafferano.it`, `ricette.giallozafferano.it`.
- Evidenza: le condizioni consultate nella stesura della specifica contengono limiti alla
  riproduzione/pubblicazione e una clausola sull'estrazione per sistemi AI (spec §8.2, [S03]).
  Per questo, fino al 18/12/2026, nulla di importato veniva pubblicato; nulla viene mandato a
  modelli AI.
- `robots.txt` (letto il 16/12/2026): per `User-agent: *` le pagine ricetta non sono escluse (sono
  esclusi percorsi come `/ricerca/` e `/ingredienti/`); gli agenti di Anthropic (`ClaudeBot`,
  `Claude-Web`, `anthropic-ai`) sono invece esclusi del tutto. Per questo l'agente che ha
  sviluppato M2 **non ha aperto pagine ricetta** di GialloZafferano: adapter e test usano solo
  pagine sintetiche scritte per il progetto, e le condizioni d'uso non sono state rilette.
- Decisione della proprietaria (16/12/2026): uso **privato**, lei e qualche amico. Le ricette si
  importano su richiesta dell'utente, restano private, con link e autore della fonte sempre
  visibili; le foto sono solo linkate, mai ricopiate.
- **Decisione esplicita della proprietaria del 18/12/2026**, presa dopo che le è stato detto che
  le condizioni di GialloZafferano limitano la riproduzione e la ripubblicazione dei contenuti:
  una ricetta importata e salvata è **pubblica**, anche per chi non ha un account. Titolo,
  ingredienti e passaggi li leggono tutti, sempre con «Da GialloZafferano · autore · ricetta
  originale» e il link alla pagina. La foto è solo l'indirizzo dell'immagine sul sito di origine
  (`imageUrl`), caricata dal browser di chi guarda: **mai scaricata né ricopiata** sui nostri
  server. Una sola ricetta pubblica per pagina (URL canonico); chi l'ha importata la può
  modificare o eliminare, gli altri no. Dettagli in `docs/decisions.md` («Ricette pubbliche»).
- Come scarichiamo: una pagina per richiesta dell'utente, User-Agent
  `BohFame/0.2 (ricettario privato; importa una ricetta su richiesta del suo utente)`, al massimo
  6 richieste al minuto, timeout 10 s, massimo 5 MB, massimo 3 redirect sugli host ammessi.
  Un 403/401 ferma l'elemento senza nuovi tentativi; un 429 rispetta `Retry-After`. Nessun
  aggiramento di CAPTCHA, login o blocchi.
- Selezioni «Le ricette di casa» (`giallozafferano-casa.json`, 48 link) e «Le ricette di casa: le
  feste» (`giallozafferano-casa-2.json`, 29 link), nella stessa cartella: link scelti e dati
  dalla proprietaria il 18/12/2026. Titoli ricavati dagli indirizzi, categorie assegnate a mano;
  nessuna pagina della fonte è stata aperta dall'agente. Un link che compare in entrambe le liste
  (Brasato al Barolo) sta solo nella prima. Sono due file perché un lotto ha al massimo 60 link.
- Selezione «I grandi classici» (`packages/db/seed-data/import-selections/giallozafferano-classici.json`):
  41 titoli con URL scritti a mano, **non verificati in rete** (vedi sopra). Il primo import
  segnala gli URL morti come «Questa pagina non esiste»: vanno corretti nel file.
- Adapter dimostrato nei test con fixture sintetiche; non c'è stata una prova reale contro il
  sito. La prima importazione vera della proprietaria è anche la prima verifica sul campo.

### tiktok — Video TikTok (solo oEmbed pubblico)

- Stato: **enabled** dal 17/12/2026 (`fetchAllowed`, `storePrivateAllowed`). Dal 18/12/2026
  anche `publishMetadataAllowed`, `publishInstructionsAllowed` e `publishImagesAllowed` (solo
  link, vedi «Diritti»). Dal 22/12/2026 `sendToAIAllowed` è `true`, per questa fonte e per `web`,
  solo con la chiave AI personale di chi importa (sotto, «AI»). Parser `tiktok-oembed-1`.
- Host ammessi: `www.tiktok.com`, `tiktok.com`, `m.tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`.
- Cosa leggiamo: **solo** `https://www.tiktok.com/oembed?url=<link del video>`, l'endpoint
  pubblico pensato per incorporare i video in altri siti. Dalla risposta usiamo `title` (la
  didascalia), `author_name`, `author_unique_id`, `author_url` e, dal 20/12/2026, il **testo**
  del blockquote di `html` (la didascalia, che nell'esempio della documentazione c'è solo lì:
  senza markup, senza il link all'autore e quello al suono; il più completo tra i due vince,
  `docs/decisions.md`, «Didascalie TikTok»); `thumbnail_url` si mostra
  soltanto nella pagina di revisione, caricata dal browser dal CDN di TikTok, e non viene salvata
  (è un link firmato che scade). Non scarichiamo né ricopiamo video, audio o immagini, non
  apriamo le pagine di tiktok.com, non usiamo API private o con login.
- Link corti (`vm.tiktok.com/…`, `vt.tiktok.com/…`, `www.tiktok.com/t/…`): seguiamo a mano al
  massimo 3 redirect, sempre con il client sicuro e solo verso host ammessi, **senza leggere il
  corpo** delle risposte, finché arriviamo a un indirizzo `/@utente/video/<id>`. Link che non
  portano a un video vengono rifiutati prima di qualsiasi richiesta.
- Evidenza (consultata il 17/12/2026):
  - Documentazione ufficiale «Embed Videos» (developers.tiktok.com/doc/embed-videos, aggiornata
    il 26/11/2026): descrive l'endpoint oEmbed senza autenticazione né limiti dichiarati. La
    pagina avvisa che «Embed Videos will be deprecated soon», che le integrazioni esistenti
    migreranno da sole e raccomanda l'«Embed Player» per quelle nuove. L'esempio di risposta
    mostra `version`, `type`, `width`, `height`, `html`, `provider_url`, `provider_name`,
    `embed_product_id`, `embed_type`, ma **non** `title`, `author_name` o `thumbnail_url`: per
    questo tutti i campi sono trattati come facoltativi. Se la didascalia non arriva, la bozza
    lo dice e l'utente scrive la ricetta guardando il video (il link resta sempre).
  - `robots.txt` di www.tiktok.com: per `User-agent: *` `/oembed` non è escluso (sono esclusi,
    tra gli altri, `/embed/v2`, `/auth`, `/link`, `/search?`). `anthropic-ai`, `ClaudeBot`,
    `Claude-User` e `Claude-SearchBot` sono invece esclusi da tutto il sito: per questo
    l'agente che ha sviluppato l'adapter **non ha chiamato tiktok.com** oltre a queste due
    letture di documentazione e robots. Il `robots.txt` di vm/vt.tiktok.com non è stato letto.
  - Adapter e test usano solo risposte oEmbed **sintetiche** (`apps/api/test/tiktok.test.ts`,
    `tests/e2e/fixture-server.mjs`). Non c'è stata una prova reale: la prima importazione della
    proprietaria è anche la prima verifica sul campo.
- Come scarichiamo: su richiesta dell'utente, stesso User-Agent dell'import JSON-LD, al massimo
  6 richieste al minuto, timeout 10 s, massimo 256 KB per risposta. Un 400/404 dall'oEmbed vuol
  dire video privato, rimosso o link sbagliato («Questo video non è disponibile…»); 401/403
  fermano l'elemento senza nuovi tentativi; 429 rispetta `Retry-After`.
- Diritti: fino al 18/12/2026 la ricetta salvata era **privata**. **Decisione esplicita della
  proprietaria del 18/12/2026** (la stessa presa per GialloZafferano, dopo che le è stato detto
  che le condizioni di quel sito limitano riproduzione e ripubblicazione): la ricetta salvata è
  **pubblica**, anche per chi non ha un account, con «Da TikTok · @autore · video originale» e
  il link al video sempre visibili. Video, audio e miniatura non vengono mai scaricati né
  ricopiati (la miniatura non viene nemmeno salvata). Una sola ricetta pubblica per video; solo
  chi l'ha importata la modifica o la elimina. La didascalia intera resta nella bozza (per
  confronto) e nella provenienza della ricetta, che l'API non mostra a nessuno.
- AI: **accesa dal 22/12/2026, con la chiave di chi importa**. Decisione esplicita della
  proprietaria del 22/12/2026: «serve effettivamente una chiave di un ai, e noi nella ui scriviamo
  che dalle impostazioni devono inserire una chiave AI per poter usare la modalitá tiktok. Se no,
  niente modalitá tiktok. […] mica posso dargli la mia». Senza una chiave salvata nelle
  Impostazioni il server non apre il link (`docs/algoritmi/chiavi-ai.md`); una chiave del server non
  esiste. Ad Anthropic, sul conto di chi importa, va solo il testo della didascalia, e solo quando la
  lettura a regole non trova un elenco di ingredienti o la didascalia non è in italiano (il modello
  la traduce, l'originale resta in revisione). Mai il video, l'audio, l'autore o il link. Ogni numero
  scritto dal modello deve essere nella didascalia, se no si toglie.
- Lingue (dal 20/12/2026): la lettura a regole capisce intestazioni, tempi, persone e unità di
  cucina in italiano, inglese e rumeno; once e libbre diventano grammi con il fattore esatto.
  Senza AI i nomi degli ingredienti restano come li ha scritti l'autore e la revisione chiede di
  tradurli. La didascalia intera si vede sempre in revisione e si copia nel modulo con un tocco.
- Voce del video (dal 18/12/2026, **spenta** finché la prova non è rifatta su Drago Nero;
  `docs/algoritmi/import.md` §7, `docs/decisions.md` «La voce dei video TikTok»):
  - **il video lo carica l'utente**, dalla revisione di una bozza nata da un link: lo salva dal
    telefono con «Salva video», dove TikTok lo permette. Il server **non scarica niente da
    TikTok** (niente `yt-dlp`, niente pagine di tiktok.com): da TikTok legge solo l'oEmbed,
    come sopra;
  - il video si cancella appena estratto l'audio (pochi secondi, mai in coda); l'audio si
    cancella dopo la trascrizione, anche se qualcosa va storto, e comunque entro 2 ore. Nessuno
    dei due tocca il database o i backup;
  - la trascrizione resta solo nella bozza (e quindi nei backup per i loro 14 giorni) e se ne va
    con lei; nella ricetta restano le righe scelte in revisione e la provenienza (motore,
    versione, modello, durata), mai il testo. Nei log solo id, durate e dimensioni;
  - la lingua si riconosce dall'audio (`-l auto`, dal 20/12/2026; prima era fissata
    all'italiano); il JSON che whisper scrive per dirla si cancella subito;
  - motore: whisper.cpp v1.9.6 (MIT), con i pesi Whisper `small` di OpenAI (MIT) nel formato
    `ggml` del repository `ggerganov/whisper.cpp` su Hugging Face, a una revisione e uno sha256
    fissati nel `Dockerfile`. Gira sulla macchina, senza rete: la voce non va a nessun servizio
    esterno. ffmpeg 9.1 (LGPL), compilato con solo quello che serve a leggere l'audio;
  - diritti: la ricetta salvata è pubblica come le altre da TikTok, con autore e link, anche
    quando ingredienti e passaggi vengono dalle parole dette; la trascrizione intera non si
    pubblica mai (decisione 15 del documento, che estende la decisione della proprietaria del
    18/12/2026 sulle ricette pubbliche);
  - la trascrizione non va a nessun modello, nemmeno dal 22/12/2026: la leggono le regole. Per
    caricare un video nuovo serve comunque la chiave AI, come per il resto dell'import da TikTok.

### web — Altri siti

- Stato: **enabled** dal 22/12/2026, con gli stessi permessi di GialloZafferano (`fetchAllowed`,
  `storePrivateAllowed` e i tre di pubblicazione; la foto solo come link). `sendToAIAllowed` è
  `true` dallo stesso giorno, solo con la chiave AI di chi importa (sotto, «AI»). Parser `jsonld-1`.
- Host: nessun elenco. Vale per ogni sito pubblico senza una voce in questo registro, tranne i
  social (TikTok, Instagram, Facebook, Threads, YouTube) e questo sito (`docs/algoritmi/import.md` §3.4).
- **Decisione esplicita della proprietaria (22/12/2026)**: le ricette importate da qualsiasi sito
  «sono pubbliche», subito e senza approvare prima il sito; il sito lo usano lei e pochi amici.
- **Cosa non è verificato**: nessuno ha letto le condizioni d'uso di questi siti prima di
  importarne una pagina. Un sito può limitare la ripubblicazione dei suoi testi, come fa
  GialloZafferano. Al posto della verifica ci sono: il `robots.txt` letto e rispettato prima di
  ogni pagina, una pagina per volta e solo quando qualcuno la chiede, nome del sito, autore e link
  sempre visibili, nessuna foto ricopiata, e la ricetta che si toglie dal
  catalogo se il sito lo chiede.
- Come scarichiamo: come GialloZafferano (User-Agent, 10 s per richiesta e 15 in tutto, 5 MB, 3 redirect), 6 pagine al minuto
  **per sito**, più il suo `robots.txt` una volta al giorno. Solo `https`, solo indirizzi pubblici.
- **AI** (deciso su delega della proprietaria, 22/12/2026, `docs/decisions.md` «L'AI legge le pagine senza
  ricetta»): se la pagina non ha una ricetta strutturata e chi importa ha la sua chiave, il testo visibile
  della parte principale (al massimo 12.000 caratteri) va ad Anthropic con quella chiave. Mai l'HTML, le
  immagini, i commenti o dati di chi importa; il testo non si conserva e non va nei log. Mai se il
  `robots.txt` esclude la pagina per un agente AI, o se non si è potuto leggere; mai per
  `giallozafferano.it`, `giallozafferano.com` e i loro sottodomini. Le condizioni d'uso dei singoli siti sull'AI non le ha lette
  nessuno, come il resto (sopra).
- Per fermare un sito si aggiunge la sua voce, `disabled`, con i suoi host. Per fermarli tutti si
  spegne `web`: i link tornano a offrire il segnalibro. Si fa in `packages/db/src/seed/registry.ts`: una
  modifica nel database dura fino al prossimo avvio, che riscrive il registro.

## Prezzi

### demo — Prezzi dimostrativi

- Stato: **enabled**, `is_demo = true`. Due negozi inventati ("Bottega Demo Alfa", "Mercato Demo
  Beta" a "Borgo Demo"). Visibili solo con `DEMO_MODE=true`; il provider non può essere ottenuto
  con `DEMO_MODE=false` (test `apps/api/test/demo-mode.test.ts`).
- M3: 39 prodotti «Marca Demo» con prezzi diversi tra i due negozi, un prodotto esaurito, un
  prezzo mancante, un'offerta scaduta, un'offerta con carta fedeltà, tre prodotti a peso variabile.
  Freschezza 1 anno (`policy.freshnessMaxAgeHours = 8760`) perché i dati sono statici. Le stime
  fatte con questi prezzi sono marcate `demo` e non contano come recupero automatico.

### manual — Prezzi inseriti da te

- Stato: **enabled** (M3). Prezzi privati dell'utente, ciascuno legato a un negozio (contesto di
  vendita), a un prodotto con confezione e a una data. Inserimento atomico di negozio, prodotto e
  osservazione (AC-27); una data nel futuro è rifiutata. Mai condivisi con altri utenti.
- Freschezza: 7 giorni (`policy.freshnessMaxAgeHours = 168`); una data senza ora vale dall'inizio
  di quel giorno a Roma. Un prezzo vecchio resta visibile ma non prova un budget.

### open-prices — Open Prices (Open Food Facts)

- Stato: **evaluating**, aggiornamento **spento** (`policy.refresh.enabled = false`,
  `PROVIDER_REFRESH_ENABLED=false`). Capacità dichiarate: `contexts`, `observations`. L'adapter
  (`apps/api/src/providers/open-prices.ts`, versione `1`) e l'aggiornamento giornaliero esistono
  e sono provati, ma **il gate della spec §11.8 non è superato**: la fonte non è attiva, nessun
  prezzo Open Prices compare nel sito e M6 resta nella variante «prezzi manuali».
- Zone pilota indicate dalla proprietaria: **Milano** (città) e **San Giorgio Scarampi (AT)**,
  località Tassito, vicino a Roccaverano (Langa Astigiana). Nel registro: `milano` (città
  «Milano», IT) e `langa-astigiana` (lat 44.6115, lon 8.2425, raggio 30 km).

#### Evidenze (raccolte il 17/12/2026)

API pubblica `https://prices.openfoodfacts.org/api/v1`, letture senza autenticazione (schema
OpenAPI in `/api/schema`). Circa 40 richieste in tutto, con lo User-Agent generico qui sotto.

- **Milano** (`/locations?osm_address_city__like=Milano&osm_address_country_code=IT`): 14 punti
  vendita OSM (15 cercando anche «Milan»), 13 con almeno un prezzo, **91 prezzi in tutto**:
  - per negozio: Esselunga (id 283) 59, Carrefour Market (7081) 8, Esselunga (6256) 7, Conad
    (3646) 4, gli altri 3 o meno;
  - 62 prodotti distinti, tutti `PRODUCT` con EAN, tutti in EUR; prove: 81 scontrini, 10
    cartellini; 16 prezzi scontati, di cui 3 senza prezzo pieno; 17 senza quantità del prodotto;
  - date: il più recente è dell'11/11/2026 (36 giorni fa), il più vecchio del 22/03/2024;
    **0 prezzi negli ultimi 30 giorni**, 1 negli ultimi 90, 22 nel 2026;
  - utili per il nostro catalogo (18 ricette): **3** prodotti riconducibili senza dubbi a un
    ingrediente e 4 candidati discutibili; il resto sono piatti pronti, snack e bevande.
- **San Giorgio Scarampi / Roccaverano** (`/locations/nearby`): **0 punti vendita** entro 15 km
  e entro 30 km. Entro 60 km ce ne sono 4 (Bra, Alessandria, Novi Ligure, Serravalle Scrivia)
  con 3 prezzi in tutto: nessuno è un negozio della zona.
- **Italia intera**: 1.737 prezzi in tutto, 12 negli ultimi 30 giorni.
- Prova dell'adapter vero contro l'API (database di sviluppo usa e getta, gate aperto solo per
  la prova e poi richiuso, finestra allargata a 365 giorni): 13 negozi di Milano creati come
  contesti pubblici, **2 osservazioni** salvate (latte intero 8002580018446 a 1,89 € del
  05/09/2026 al Carrefour Market 7081; datterino 8001440132339 a 1,89 € del 05/08/2026
  all'Esselunga 6461), 0 negozi in Langa. Con la finestra normale di 30 giorni: 0 prezzi.
  La prima richiesta non in cache di `/locations` ha impiegato 7,4 s (la seconda 0,1 s):
  per questo il timeout di inattività dell'adapter è 15 s.

#### Cosa manca per attivarla (gate §11.8)

1. Un campione di almeno **20 prodotti rilevanti** per le ricette, in negozi delle zone pilota,
   con prezzi **recenti** (oggi: 3 prodotti, il più recente di 3 mesi fa).
2. Copertura in Langa Astigiana: oggi zero.
3. Confronto a mano di qualche prezzo con lo scaffale o lo scontrino.

Una strada concreta: la proprietaria e gli amici caricano i propri scontrini su Open Prices
(prices.openfoodfacts.org, con un account Open Food Facts loro). L'app non scrive mai su
Open Prices. Quando i dati ci sono, chi attiva la fonte annota qui data, numeri del nuovo
campione e motivo, poi accende i tre interruttori descritti in `docs/deploy.md`.

#### Licenza e come la rispettiamo

- Dati: **ODbL** (Open Database License). Dalla documentazione del progetto
  (`API.md` e `docs/guides/data.md` nel repository `openfoodfacts/open-prices`): «Make sure you
  comply with the OdBL licence, mentioning the source of your data, and ensuring to avoid
  combining non free data you can't release legally as open data». Il codice dell'API è
  AGPL-3.0 (non lo usiamo, chiamiamo solo l'API). Esistono anche esportazioni giornaliere JSONL
  e un dataset su Hugging Face; l'ambiente di prova è `prices.openfoodfacts.net`. Non c'è un
  limite di richieste documentato; le scritture richiedono un token (non ci servono).
- Attribuzione: ogni prezzo Open Prices porta `attribution` (nome, licenza ODbL, link) e si
  mostra sempre con fonte e data nel costo della ricetta e nella pagina del negozio.
  Ogni osservazione ha anche `source_url` verso la pagina del prezzo.
- Separazione: osservazioni, contesti e prodotti Open Prices sono righe del provider
  `open-prices` (`provider_id`, `external_id`), distinte dai prezzi manuali privati e mai
  mescolate con essi nel database. Non ripubblichiamo il database.
- **Deciso su delega della proprietaria (18/12/2026, si può cambiare)**: una stima che usa
  insieme prezzi tuoi e prezzi Open Prices la trattiamo come «Produced Work» ODbL (basta
  l'attribuzione, che c'è), non come un database derivato da rilasciare. Stessa lettura per
  OpenStreetMap e Open Food Facts.

#### Come leggiamo e cosa teniamo

- User-Agent `BohFame/0.3 (ricettario privato; aggiornamento giornaliero di pochi prezzi)`, nessun
  dato personale; al massimo 10 richieste al minuto, timeout 15 s, risposte fino a 2 MB, nessun
  redirect seguito, client sicuro (`SafeFetcher`).
- Una volta al giorno (dalle 05:00, ora di Roma, sfasato per zona) un job per zona elenca fino
  a 25 negozi con prezzi; un job per negozio chiede solo i codici EAN **approvati** degli ultimi
  30 giorni (`lookbackDays`). Doppioni impossibili: indice unico su (`provider_id`,
  `external_id`) per contesti e osservazioni.
- Teniamo: prezzo in centesimi, data (precisione «giorno», vale dall'inizio del giorno a Roma),
  negozio, EAN, e una provenienza con id del prezzo e del negozio, prezzo e valuta originali,
  tipo di prova, tipo di sconto, licenza. **Non** teniamo proprietario, commenti, foto o file
  delle prove.
- Scartiamo: prezzi non legati a un prodotto con EAN, valute diverse dall'euro, prezzi al
  chilo, senza data o con data futura, troppo vecchi, sotto il centesimo, prezzi «in scadenza»,
  «usato» o «raccolto da te», e sconti senza prezzo pieno. Uno sconto diventa un'offerta non
  modellata (`modeled: false`) sopra il prezzo pieno.
- Freschezza: 24 ore (`policy.freshnessMaxAgeHours`, default della spec per i provider): un
  prezzo più vecchio resta visibile con la sua data ma non prova un budget.
- Prodotto ↔ ingrediente: **mai indovinato**. Solo gli abbinamenti `approved` di
  `packages/db/seed-data/provider-mappings/open-prices.json` (riletti da `pnpm db:seed`, che
  porta a `rejected` i codici tolti dal file) diventano corrispondenze usate dal motore dei
  costi. Oggi: approvati 8002580018446 latte intero 1 l, 8001440132339 pomodorino datterino
  350 g, 8002330004132 bevanda di soia 1 l; candidati non usati 8009004815384 (pasta corta di
  Khorasan), 4335619378452 (ceci cotti, peso sgocciolato ignoto), 8002330010317 (yogurt magro),
  8004127000693 (mozzarella di bufala).
- Errori: `429` rispetta `Retry-After` (almeno 30 s); 5xx, timeout e errori di rete ritentano
  con attesa crescente; `401`/`403` o risposte che non capiamo portano la fonte in `degraded`
  da sola e fermano i job. Lo stato `disabled` (comando `ops.js provider-status`) ferma tutto
  subito, anche i job già in coda.
- Test: solo fixture **sintetiche** registrate a mano (`apps/api/test/fixtures/open-prices/`,
  id e codici inventati, nessun dato personale); nessun test chiama l'API vera.

### Catene della grande distribuzione: valutazione del 18/12/2026

Richiesta della proprietaria del 18/12/2026: prendere i prezzi dai siti delle catene più comuni,
anche dalle loro API interne (decisione in `docs/decisions.md`, «Prezzi delle catene dalle API
dei loro siti»). Nessuna di queste fonti è attiva; sono **candidate**. Raccolta con `curl` e lo
User-Agent `BohFame-ricerca/0.1 (valutazione fonti prezzi per un ricettario privato; poche
richieste a mano)`, almeno 2 s tra due richieste allo stesso host, al massimo una trentina per
sito (circa 25 per Esselunga, 14 per Conad, 30 per Coop, 1 per Carrefour, 20 per Lidl, 13 per
Eurospin, 13 per Penny, 18 per Aldi, 13 per Pam). Nessun login, nessun dato personale, nessuna
sfida anti-bot aggirata: dove c'era, ci siamo fermati alla prima risposta. Nessun `robots.txt`
letto esclude gli agenti di Anthropic (quello di Aldi li ammette esplicitamente).

**Aggiunta del 23/12/2026**: MD e altre cinque catene (In's, Unes/U2, Il Gigante, Tigros, Bennet),
più un ricontrollo di Coop e Carrefour. Stessi limiti, con lo User-Agent `BohFame-ricerca/0.2 (valutazione
fonti prezzi per un ricettario privato; poche richieste a mano)` e almeno 2,5 s tra due richieste. Richieste: 13 per
MD, 7 per In's, 9 per Unes, 11 per Il Gigante, 3 per Tigros, 1 per Bennet, 2 per Coop, 1 per
Carrefour. MD era già in programma. Le altre vengono dal conteggio dei negozi su OpenStreetMap (© i contributori
di OpenStreetMap, ODbL) a circa 13 km da Milano e a circa 20 km da Acqui Terme: le quattro con più negozi, più
Bennet. Bennet ne ha meno di Famila e Iper, ma è presente in tutte e due le zone:

| Catena | Milano | Acqui Terme e dintorni |
|---|---|---|
| Unes/U2 | 32 circa | 1 |
| In's | 20 circa | 2 |
| Il Gigante | 15 circa | 0 |
| MD | 13 | 0 |
| Tigros | 12 | 0 |
| Famila | 3 | 0 |
| Iper | 2 | 0 |
| Bennet | 1 | 1 |
| Dpiù | 1 | 0 |

La mappa può essere incompleta. Vicino ad Acqui la più presente è **Gulliver** (4 negozi), che non
era tra le candidate: non è stata guardata.

#### Riepilogo

| Catena | Dati leggibili senza login | Prezzi di quale contesto | EAN | Ostacoli | Rischio legale | Rischio operativo | Esito |
|---|---|---|---|---|---|---|---|
| **Esselunga** | Sì, tutto l'assortimento online (API JSON del sito) | Negozio predefinito anonimo `SULT`, non nominato e non mostrato dal sito | Sì (scheda) | Scegliere l'area richiede reCAPTCHA | Basso-medio: nessun divieto esplicito; il sito nasconde quei prezzi | Basso | **Attiva nel codice**, legge solo con `PROVIDER_REFRESH_ENABLED=true` sul server. Confronto a mano tolto dalla proprietaria (23/12/2026) |
| **Aldi** | Sì, API commerce pubblica, prezzi in centesimi e al chilo | Per punto vendita (`servicePoint`, 358 negozi nel sitemap); due negozi provati, stessi prezzi | No | Catalogo online ridotto | Basso-medio: divieto di riprodurre i «Servizi» | Basso | **Non fatta**: alla proprietaria non interessa (23/12/2026) |
| **Penny** | Sì, API JSON pulita, prezzo PENNYCard e validità | Nazionale (nessun parametro negozio) | No | Solo i prodotti del volantino | Medio: divieto di riprodurre senza autorizzazione scritta, salvo uso personale | Basso | Fattibile, solo offerte |
| **Lidl** | Sì, JSON nelle pagine e API di ricerca; prezzo Lidl Plus e date | Per regione di magazzino; uniforme nei campioni | Solo EAN-8 interni in scheda | Soprattutto offerte e assortimento in vetrina; WAF Myra | Basso: nessuna clausola trovata | Medio | **Misurata il 23/12/2026, non fatta**: 3 alimenti con prezzo |
| **Coop (EasyCoop)** | Sì, GraphQL con prezzi; area scelta con l'intestazione `Store` | Per sito/dark store online | Sì (JSON-LD) | Copre solo Emilia-Romagna e Veneto | Basso | Basso-medio | Fattibile, ma fuori dalle zone della proprietaria |
| **Coop (coopshop.it, Lombardia)** | Catalogo ed EAN sì, prezzi no | Per cooperativa e magazzino (dedotto) | Sì | Prezzi solo con negozio di sessione, non impostabile da anonimi; condizioni non leggibili (errore 500) | Medio | Medio | Non fattibile oggi |
| **Eurospin** | Sì, JSON del catalogo | Negozio nazionale `100023` per gli anonimi | No | Prezzi solo dei prodotti in offerta; gli altri richiedono login | Medio: divieto di copiare salvo uso personale | Medio | Solo offerte. **Misurata il 23/12/2026, non fatta**: 2 alimenti con prezzo |
| **Conad** | Volantini per negozio (metadati JSON, articoli in PDF) | Per negozio (`anacanId`) | Sì (scheda, senza prezzo) | Prezzi della spesa online dietro reCAPTCHA; volantini in PDF/ShopFully | Basso-medio: nessuna clausola trovata | Medio-alto | Non fattibile per la spesa; volantini solo con parsing PDF |
| **Carrefour** | Non verificato | Non verificato | Non verificato | Cloudflare blocca anche `robots.txt` (403, `cf-mitigated: challenge`) | Medio (condizioni non leggibili) | Alto | **Non fattibile** |
| **Pam** | Contenuti sì, prezzi no | Volantini per negozio (immagini) | Non verificato | Pam a casa risponde 403 (Azure Front Door) già a `robots.txt`; prezzi solo a utenti registrati | Basso | Alto | **Non fattibile** |
| **MD** (23/12/2026) | No: nessun prezzo nelle pagine; volantino in PDF, uno per gruppo di negozi | Per negozio (volantino) | No per il cibo | Solo offerte, solo dentro un PDF | Basso: nessuna clausola trovata | Medio-alto | **Non fattibile** senza leggere i PDF |
| **In's** (23/12/2026) | No: marchi e volantini, senza prezzi | Per negozio (volantino) | No | Solo volantini in PDF | Basso: nessuna clausola trovata | Medio-alto | **Non fattibile** senza leggere i PDF |
| **Unes/U2** (23/12/2026) | No: senza servizio scelto le categorie sono vuote | Per zona (CAP) e servizio | Non verificato | Bisogna scegliere un servizio o accedere | Non valutato: condizioni non lette | Medio | Non fattibile oggi; la meno lontana delle nuove |
| **Il Gigante** (23/12/2026) | No: il negozio online (CosìComodo) chiede prima CAP o località | Per punto vendita | Non verificato | Ogni pagina rimanda alla scelta del negozio; volantini su ShopFully | Medio: divieto di copiare i contenuti a scopo commerciale o di riproduzione | Medio | **Non fattibile** oggi |
| **Tigros** (23/12/2026) | Non verificato | Non verificato | Non verificato | `robots.txt` esclude `/ebsn/`, da dove arrivano i dati | Medio: `robots.txt` lo esclude | Alto | **Non fattibile** |
| **Bennet** (23/12/2026) | Non verificato | Non verificato | Non verificato | `robots.txt` ammette letture solo dalle 04:00 alle 08:45 UTC, una ogni 10 s | Non valutato | Medio | **Non valutata** oltre `robots.txt` |

**Aggiornamento del 23/12/2026.** La proprietaria ha scelto di prendere i prezzi dai siti
(`docs/decisions.md`, «I prezzi letti dai siti delle catene solo a chi ha un account»), ma Aldi non
le interessa. Abbiamo misurato Lidl e le offerte Eurospin prima di scrivere gli adapter: danno un
prezzo a troppo pochi alimenti, e gli adapter non ci sono. I numeri sono sotto, nelle due sezioni.
La raccomandazione qui sotto sostituisce quella del 18/12/2026.

**Raccomandazione (aggiornata il 23/12/2026).** Ordine:
1. **Esselunga**: l'unica con l'assortimento intero leggibile. I suoi prezzi anonimi sono di un negozio che
   non sappiamo quale sia: vanno bene come «prezzi indicativi», non come prezzi del negozio vicino.
2. **Penny**, per le offerte della settimana: non misurata, potrebbe coprire pochi alimenti come Lidl ed
   Eurospin.
3. **Unes/U2**, solo se la proprietaria accetta che il programma scelga una zona sul sito, come fa un
   visitatore senza account. Non l'abbiamo provato.

EasyCoop solo se serve l'Emilia-Romagna o il Veneto. MD, In's, Il Gigante, Tigros, Conad, Coop
Lombardia, Carrefour e Pam no, finché non cambiano accesso. **Aldi** è fuori: la proprietaria non è
interessata, 23/12/2026.

**Cosa ha deciso la proprietaria (23/12/2026).** Esselunga si usa come «prezzi indicativi», senza il
confronto a mano («non la confronto, mi fido di te»); Aldi no. Lidl ed Eurospin le aveva chieste, ma
misurate danno troppo pochi prezzi. Resta da decidere solo se provare Unes/U2 scegliendo una zona.

#### Conad (spesaonline.conad.it, www.conad.it)

- **Accesso**: la spesa online (Adobe AEM, Fastly; backend SAP Commerce) ha JSON sotto
  `/api/ecommerce/it-it.*.json`; la scheda prodotto ha JSON-LD `Product` con `sku` (6 cifre) e
  `gtin`, `offers` **senza prezzo**, e un attributo `data-product` con `netQuantity`,
  `netQuantityUm`, `basePrice`. I volantini su `www.conad.it`:
  `POST /api/corporate/it-it.retrievePointOfService.json` (negozi vicino a un punto, con
  `anacanId`) e `GET /api/corporate/it-it.flyers.json?anacanId=…` (titolo, `validFrom`/`validTo`,
  `pdfUrl`, `shopfullyFlyerCode`): gli articoli stanno solo nel PDF o nel visualizzatore ShopFully.
- **Negozio**: scegliere il punto vendita chiama `gpGetProtectionToken("entryaccess")`:
  impronta del browser e **reCAPTCHA Enterprise** («Sorry, I think you are a bot»). Senza, nessun
  prezzo. Le condizioni: il punto vendita «viene selezionato dal Cliente … sulla base di un
  criterio di prossimità con il CAP»; «procedendo i prezzi e i prodotti del tuo ordine potrebbero
  variare».
- **robots.txt**: spesaonline 404; www.conad.it `User-agent: *` `Allow: /`
  `Disallow: /excel-volantini.xlsx`.
- **Condizioni** (`https://spesaonline.conad.it/condizioni-di-vendita`): nessuna clausola su
  accesso automatico o banche dati. «Nel caso in cui a un prodotto si applichino delle
  promozioni, sulla relativa pagina di visualizzazione sarà mostrato il Prezzo iniziale e quello
  finale»; 8.6: «Le promozioni riservate ai possessori di Carta Insieme o CONAD Card saranno
  applicate solo se il Cliente effettua l'Ordine da registrato». Nessuna pagina di condizioni
  d'uso di conad.it (`/note-legali` 404).
- **Protezioni**: nessuna sfida sulle GET; reCAPTCHA sulla scelta del negozio.

#### Coop (coopshop.it, easycoop.com, coop.it)

- **coopshop.it** (Nova Coop, Coop Liguria, Coop Lombardia): `GET /ebsn/api/products?q=…`
  risponde con `code`, `barcode` (EAN), `description` («1000 G»), `productInfos.WEIGHT_NET`, ma
  **senza** campi prezzo per un anonimo; scegliere il negozio (`/ebsn/api/store-proximity/select`)
  risponde 404 senza sessione. `robots.txt`: `User-agent: *` `Disallow:` (niente escluso).
  Condizioni non lette: il CMS rispondeva 500 «Errore del database».
- **easycoop.com** (Digitail S.r.l. per Coop Alleanza 3.0): GraphQL `/graphql` con
  l'intestazione `Store: c_901` (dark store di Bologna) dà `sku`, nome,
  `price_range.minimum_price.regular_price`/`final_price`/`discount.percent_off`; le schede hanno
  JSON-LD con `gtin`. Servizio solo in Emilia-Romagna e Veneto. `robots.txt` non esclude
  `/graphql`. Condizioni (`/condizioni-generali-di-vendita`): nessuna clausola su accesso
  automatico; «Tutti i prezzi dei Prodotti pubblicati sulle Piattaforme EasyCoop sono espressi
  in euro, sono comprensivi di IVA e non comprendono le spese di consegna».
- **coop.it**: elenco negozi pubblico (`/api/esb/storelocator/getStoresLocation`, 1903 negozi),
  nessun prezzo; nessuna pagina di condizioni d'uso trovata. `www.e-coop.it` rimanda a coop.it.
- Nessun volantino Coop leggibile come dati trovato.
- **Ricontrollo del 23/12/2026** (2 richieste a coopshop.it): uguale. `robots.txt` non esclude niente; i
  prodotti arrivano con l'EAN, ma `price`, `priceDisplay` e `warehouse` sono vuoti.

#### Carrefour (www.carrefour.it)

- La **prima** richiesta, `robots.txt`, ha ricevuto 403 con sfida Cloudflare (`server:
  cloudflare`, `cf-mitigated: challenge`, «Just a moment...»). Ci siamo fermati: nessun'altra
  richiesta all'host, condizioni non lette (una ricerca web cita
  `https://www.carrefour.it/condizioni-generali.html`, non verificata).
- **Ricontrollo del 23/12/2026** (1 richiesta): uguale, `robots.txt` risponde ancora 403 con la sfida.

#### Lidl (www.lidl.it)

- **Accesso**: griglie con il JSON dei prodotti nell'attributo `data-grid-data`; schede con
  JSON-LD `Product`/`Offer`; API di ricerca `GET /q/api/search?q=…&assortment=IT&locale=it_IT…`
  (`numFound`, `items[].gridbox.data`); volantino su Schwarz «leaflets»
  (`endpoints.leaflets.schwarz/v4/flyer`, con `pdfUrl` e `products`, vuoto per il volantino
  provato). La spesa online rimanda a Everli (terzi, non esplorato).
- **Campi**: `erpNumber`/`productId`, `price.price`, `oldPrice`, `price.packaging.text`
  («500 g confezione»), `price.basePrice.text` («1 kg = 1.50 €»), `price.discount`,
  `lidlPlus[].price` («Con Lidl Plus»), `regionsPrices.*.currentPrice.startDate/endDate`.
  EAN solo in scheda e a 8 cifre interno.
- **Contesto**: `regionsV2` con ~18 regioni di magazzino, tutte con lo stesso `regionPriceId`
  nei campioni; il volantino chiede un punto vendita.
- **Limiti**: copre soprattutto offerte e assortimento in vetrina (ricerca «farina»: 5
  risultati, nessuna farina).
- **robots.txt**: `User-agent: *` con `Disallow: /q/search?id=*`, `/cc.js*`, `/1*`…`/9*`.
- **Condizioni**: nessuna clausola su accesso automatico o riuso nelle pagine lette
  (`/c/informazioni-legali/s10018358`, `/c/informazioni-legali/s10019370`, termini Lidl Plus).
- **Protezioni**: WAF Myra (`server: myracloud`), nessuna sfida.
- **Misura del 23/12/2026** (5 richieste, tutte 200, nessuna sfida; `robots.txt` riletto e uguale,
  condizioni non rilette):
  - `GET /q/api/search?category=Cibo+e+bevande&assortment=IT&locale=it_IT&version=v2.0.0&fetchsize=60&offset=N`
    dà tutto il cibo in 3 richieste: **155 articoli, 130 con un prezzo**. Un solo `regionPriceId`:
    il prezzo è nazionale, non di un negozio. Gli articoli Lidl Plus non avevano un prezzo pubblico.
  - Con il riconoscimento dei nomi che usiamo già, **3 alimenti del nostro catalogo** hanno un prezzo
    e una confezione leggibile (carota, clementina, cosce di pollo); 7 con quelli al chilo, al pezzo o
    senza confezione scritta. Trattando come note le marche di Lidl diventano 5 e 9. Letti a mano uno
    per uno, al massimo circa 17.
  - 86 articoli non c'entrano con le ricette (piante, cibo per animali, snack); 30 hanno parole in più
    che cambiano il prodotto («Salmone affumicato», «Cipolle caramellate»).
  - **Esito: sotto la soglia di 15 alimenti, adapter non fatto.** Il confronto della §11.8 non è stato
    fatto, perché non c'è niente da accendere.

#### Eurospin (www.eurospin.com/it-it)

- **Accesso**: JSON pubblico del catalogo AEM
  (`/content/eurospin/it/it/home/products/jcr:content/root/container/productlisting.model.json?q=…`):
  `code`, `name`, `weight`, `visiblePrice`, `visiblePriceToKg`, `promotionType`,
  `promotionEndDate`; 1453 prodotti. **Per un anonimo i prezzi ci sono solo per i prodotti in
  offerta** («Per visualizzare i prezzi di tutti i prodotti accedi o registrati»). Il volantino
  (`flyer.eurospin.com`) usa un'API con un codice di autorizzazione nella pagina: non usata.
- **Contesto**: negozio nazionale `100023` per gli anonimi; «Le offerte possono variare in base
  al negozio e al periodo».
- **robots.txt**: `Disallow: /error/`, `/area-riservata/`, `/leaflet/`, `/404/`,
  `/search-results/`.
- **Condizioni** (`/it-it/termini-condizioni/`): «I contenuti delle pagine del sito sono
  riservati e pertanto non possono – né totalmente né in parte – essere copiati, riprodotti,
  trasferiti, caricati, pubblicati o distribuiti in qualsiasi modo senza il preventivo consenso
  scritto della scrivente società; per utilizzo personale è tuttavia consentito immagazzinarli
  nel proprio computer o di stamparne estratti.»
- Nessun EAN nei dati; prezzo «Family» (carta) mostrato accanto al pieno.
- **Misura del 23/12/2026** (4 richieste, tutte 200, nessuna sfida; `robots.txt` riletto e uguale,
  condizioni non rilette):
  - lo stesso JSON con `?by_typeOffer=offerta&page=N&size=100` dà tutte le offerte in 2 richieste:
    **139 prodotti**, negozio nazionale `100023`, con `visiblePrice`, `visibleOriginalPrice` e
    `promotionEndDate` (manca la data d'inizio). Nessun prezzo «Family» tra le offerte viste.
  - **2 alimenti** con un prezzo sicuro (burro, farina di castagne). Trattando come note le marche di
    Eurospin diventano **8**: anche besciamella, passata di pomodoro, prosciutto cotto, riso arborio,
    riso carnaroli, spinaci. Il tonno resta fuori: il prezzo al chilo è sul peso sgocciolato e non torna
    con la confezione. Letti a mano uno per uno, al massimo circa 25.
  - 47 offerte hanno parole in più («di Gragnano», «di grano tenero», «in tubo»): riconoscerle vuol dire
    allargare il vocabolario per tutte le fonti. Le offerte cambiano ogni settimana (quasi tutte
    finivano il 24/12/2026): adattarlo ai nomi di questa settimana darebbe un numero troppo bello.
  - **Esito: sotto la soglia di 15 alimenti, adapter non fatto.** Se un giorno il vocabolario si
    allarga, questa è la catena da rimisurare per prima.

#### Penny (www.penny.it)

- **Accesso**: API JSON pubblica (`/api/product-discovery/categories/tree`,
  `/api/product-discovery/categories/{categoria}/products`, `/api/product-discovery/products/{sku}`),
  backend commercetools. Prezzi in centesimi: `price.regular.value`, `price.loyalty.value`
  (PENNYCard), `price.crossed`, `discountPercentage`, `validityStart`/`validityEnd`,
  `amount` + `volumeLabelShort`, `perStandardizedQuantity`. Solo i prodotti del volantino.
- **Contesto**: nessun parametro di negozio: nazionale (dedotto).
- **robots.txt**: solo `Sitemap:`, nessun divieto.
- **Condizioni** (`/note-legali`, «Termini di Utilizzo»): «L'accesso al sito non fornisce al
  singolo utente il diritto di appropriarsi, riprodurre, modificare, distribuire, ripubblicare,
  in qualsiasi forma, totalmente o in parte le informazioni in esso contenute senza l'espressa
  autorizzazione scritta da parte di PENNY. E' fatta salva la possibilità di memorizzare e/o
  stampare tali informazioni e/o contenuti soli per usi esclusivamente personali.»
- Nessun EAN (`sku` «11-109389»). Nessuna sfida (Friendly Captcha solo sui moduli).

#### Aldi (www.aldi.it)

**23/12/2026: non fatta.** La proprietaria: «aldi non mi interessa in realtà». Il 22 e 23/12/2026
`www.aldi.it` rispondeva 403 al nostro User-Agent, anche per `robots.txt`. Quello che segue è la
valutazione del 18/12/2026.

- **Accesso**: API commerce pubblica senza autenticazione,
  `https://asl.api.aldi.it/commerce/v3/product-search?currency=EUR&serviceType=walk-in&categoryKey=…&servicePoint=H371`
  (`sku` di 18 cifre, `name`, `brandName`, `sellingSize` «500 g», `price.amount` in centesimi,
  `price.comparison` e `comparisonDisplay` «2,18 €/1 kg», `wasPriceDisplay`, `onSaleDate`) e
  dettaglio `/commerce/v2/products/{sku}?servicePoint=…`. Volantino Publitas senza prezzi nei dati.
- **Contesto**: `servicePoint` = punto vendita (358 negozi in `sitemap_stores.xml`, es.
  `/milano/via-cenisio-11/h371` → `H371`); sceglibile e ripetibile. H254 (Veneto) e H371
  (Milano): stessi prezzi per 10 prodotti.
- **robots.txt**: `User-agent: *` `Disallow: /tools`, `Disallow: /*?q=`; e `User-Agent:
  ClaudeBot` / `User-agent: anthropic-ai` / `User-Agent: Claude-Web` con `Allow: /`.
- **Condizioni** (`/servizi-aldi/servizio-clienti/condizioni-duso`): «l'utente non è autorizzato
  a utilizzare i Servizi oltre l'uso concordato; in particolare, non è consentito riprodurre,
  vendere o mettere a disposizione di terzi i Servizi, in tutto o in parte … salvo previa
  espressa approvazione per iscritto di ALDI»; «Un Account può essere utilizzato solo per le
  proprie finalità personali e non commerciali».
- Nessun EAN; catalogo online ridotto (`notForSale: true`, niente spesa online). Nessuna sfida.

#### Pam (www.pampanorama.it, pamacasa.pampanorama.it)

- **Pam a casa**: 403 «The request is blocked» (Azure Front Door) già su `robots.txt`: fermi lì.
- **Sito**: contenuti da `coeus.ppapi.it` (volantini come immagini per negozio, un piccolo
  catalogo editoriale); le schede mostrano il prezzo solo a utenti registrati
  (`priceIsShown: null !== user`): non abbiamo chiesto i prezzi.
- **robots.txt**: `User-agent: *` `Allow: /` (un solo `Disallow` su un regolamento di concorso).
- **Condizioni**: nessuna clausola su accesso automatico; le condizioni di vendita online
  riguardano gli ordini («Il Prezzo dei Prodotti … è quello indicato nella Conferma d'Ordine»).

#### MD (www.mdspa.it, webstore.mdspa.it), 23/12/2026

- **Accesso**: nessun prezzo nelle pagine lette (volantino, un negozio di Milano). La pagina del negozio ha
  le date delle offerte («Dal 15 al 31 Dicembre 2026»), «Sfoglia online» e un PDF su mdspa.it, in una
  cartella per gruppo di negozi (`/cdn/upload/presente/volantini/…/volantino.pdf`). Il PDF supera il nostro
  limite di dimensione e non l'abbiamo letto: non sappiamo se ha testo o solo immagini.
- **Negozio online** (`webstore.mdspa.it`): solo elettrodomestici e altri prodotti non alimentari.
- **Contesto**: per negozio, scelto dalla posizione o dalla sua pagina; «Le offerte possono variare in base»
  al luogo. Solo offerte, nessun assortimento completo.
- **robots.txt**: `User-agent: *` `Disallow:` (niente escluso); quello del webstore esclude solo pagine
  private e parametri.
- **Condizioni**: nessuna pagina di condizioni d'uso trovata tra i link, solo privacy e cookie: nessuna
  clausola da citare. Nessuna sfida.
- **Esito**: non fattibile come dati. Resterebbe la lettura del PDF, da valutare a parte.

#### In's (www.insmercato.it), 23/12/2026

- **Accesso**: pagine con marchi e informazioni, senza prezzi. Il volantino si sceglie per provincia, città
  e filiale e porta a un PDF o a un visualizzatore su `insmercato-cdn.it`, che non abbiamo aperto.
- **Contesto**: per negozio, solo offerte. Nessun EAN.
- **robots.txt**: esclude solo `/wp-admin/`.
- **Condizioni** (`/legal/`): nessuna frase su riuso o accesso automatico. reCAPTCHA v3 sui moduli.
- **Esito**: non fattibile come dati, come MD.

#### Unes/U2 (www.unes.it, spesaonline.unes.it), 23/12/2026

- **Accesso**: le pagine delle categorie si aprono, ma senza prodotti e senza prezzi: «Scegli il servizio o
  accedi per vedere la disponibilità e il costo dei prodotti nella tua zona». Il servizio si sceglie con un
  CAP. Ci siamo fermati lì: non sappiamo se basta il CAP, né se ci sono gli EAN.
- **robots.txt**: `spesaonline.unes.it` ha `Allow: /` ed esclude solo carrello, cassa e account;
  `www.unes.it` esclude tra l'altro `/*content`, `/*.json$` e la ricerca.
- **Condizioni**: **non lette**. Il sito le dà solo come PDF sotto `www.unes.it/content/`, che `robots.txt`
  esclude. Per errore quel PDF è stato scaricato una volta; l'abbiamo cancellato senza leggerlo.
- **Esito**: non fattibile oggi. Prima di provarci servono le condizioni, lette da una persona, e il sì
  della proprietaria alla scelta della zona.

#### Il Gigante (ilgigante.net, www.cosicomodo.it/ilgigante), 23/12/2026

- **Accesso**: il negozio online è su CosìComodo (gruppo Selex). Ogni pagina provata, anche le condizioni di
  vendita, rimanda a «Inserisci un CAP o una località»: nessun prezzo prima. I volantini sono nel
  visualizzatore di ShopFully o in PDF.
- **robots.txt**: `www.ilgigante.net` 404; `www.cosicomodo.it` esclude per tutti solo login e alcuni
  parametri, e del tutto otto robot con nome (nessuno di Anthropic).
- **Condizioni** (`https://ilgigante.net/copyright/`): «I contenuti del sito www.ilgigante.net sono protetti
  da copyright … e pertanto non possono essere copiati a scopo commerciale o di riproduzione, né modificati
  ed utilizzati su altri siti web.» Quelle di CosìComodo non sono state lette.
- **Esito**: non fattibile oggi.

#### Tigros (www.tigros.it), 23/12/2026

- **Accesso**: il sito prende i dati da `/ebsn/` (la stessa piattaforma di coopshop.it), ma il suo
  `robots.txt` ha `Disallow: /ebsn/`, oltre a `/my/` e `/cart/`: non li abbiamo chiesti. La mappa del sito
  elenca i prodotti, ma i prezzi passano da lì.
- **Protezioni**: reCAPTCHA Enterprise caricato già nella home. Condizioni non lette.
- **Esito**: non fattibile.

#### Bennet (www.bennet.com), 23/12/2026

- **robots.txt**: esclude carrello, cassa e account; chiede `Crawl-delay: 10`, `Request-rate: 1/10` e
  `Visit-time: 0400-0845` (UTC). Era fuori orario, quindi ci siamo fermati dopo quella richiesta.
- **Esito**: non valutata. Con pochi negozi in zona non è una priorità; servirebbe una lettura tra le 05:00
  e le 09:45, ora italiana invernale.

### esselunga — Esselunga Spesa Online

- Stato: **enabled** (migrazione 0041), aggiornamento **acceso** nel registro (`policy.refresh.enabled = true`).
  Legge il sito solo dove `PROVIDER_REFRESH_ENABLED=true`; il default è `false`. Capacità
  dichiarate: `contexts`, `observations`, `promotions`. Adapter `apps/api/src/providers/esselunga.ts`
  (versione `3`), provato con fixture sintetiche. Finché la variabile è spenta, nessun prezzo Esselunga compare nel sito.
- **Rinuncia al confronto a mano (23/12/2026).** La proprietaria: «non la confronto, mi fido di te». Rinuncia
  al confronto della spec §11.8, solo per Esselunga. **Non è un confronto fatto né un controllo superato:
  nessuno ha confrontato questi prezzi con un negozio.** Al suo posto ci sono i controlli qui sotto
  («Controlli del 23/12/2026»), che non dicono se il prezzo è giusto (`docs/decisions.md`, «Esselunga
  senza confronto a mano»).
- **Decisione della proprietaria del 18/12/2026** (riportata dall'agente che coordina il lavoro
  su Drago Nero): «per me possiamo anche usare le API del sito perché tanto davvero non è che la
  userà chissà chi», e poi «dei vari negozi intendo». Accetta il rischio di usare le API interne
  dei siti delle catene per questa app privata (lei e pochi amici). Dettagli e rischi residui in
  `docs/decisions.md` («Prezzi delle catene dalle API dei loro siti»). Quella decisione da sola non
  toglieva il confronto a mano: l'ha tolto quella del 23/12/2026.

#### Evidenze (raccolte il 18/12/2026)

Circa 25 richieste con `curl` e lo User-Agent `BohFame-ricerca/0.1 (valutazione fonti prezzi per
un ricettario privato; poche richieste a mano)`, almeno 2 s tra l'una e l'altra, più **una**
visita a una scheda prodotto con il Chromium headless della macchina (stesso User-Agent) per
vedere cosa mostra il sito a un visitatore anonimo. Nessun login, nessun indirizzo inserito,
nessun CAPTCHA toccato.

- **Accesso**: sito Angular che chiama JSON sotto `https://spesaonline.esselunga.it/commerce/resources/`.
  Tutte le chiamate mandano l'intestazione `X-PAGE-PATH: supermercato`. Anonime, senza account:
  - `GET /commerce/resources/route/v1/supermercato` (≈ 0,9 MB): reparti (`leftMenuItems[].menuItemProductSets[].pk.productSetId`)
    e la configurazione della visita, tra cui `"freeVisit": true`, `"hideProductPrice": true` e
    `"store": {"code": "SULT", "storeRef": 335, "storeAbbreviation": "SULW", "name": null, "city": null}`;
  - `POST /commerce/resources/displayable/productset` (`productSetIds`, `start`, `length` ≤ 25,
    `menuItemId`…): un reparto, con `rowCount` (47 per «Riso bianco»);
  - `POST /commerce/resources/search/facet` (`query`, `length` ≤ 100…): ricerca, risposta in
    `displayables.entities` e `displayables.rowCount` (39 per «zucchine»);
  - `GET /commerce/resources/displayable/detail/code/{code}`: un prodotto, con il barcode. Risponde
    anche **senza** cookie di sessione, con lo stesso prezzo. È l'unica chiamata che usa l'adapter.
- **Negozio e area**: la visita anonima è legata dal sito a un negozio predefinito che non nomina
  (codice `SULT`, ref. 335: uguale in due sessioni nuove). **Il sito non mostra i prezzi** a chi
  non ha verificato un indirizzo: la scheda di «Riso Gallo Carnaroli 1 kg» nel browser headless
  ha il pulsante «Aggiungi» e «Inizia la spesa — VERIFICA INDIRIZZO», nessun prezzo; ogni
  prodotto dice `"showPriceInFreeVisit": false`. L'API invece restituisce i prezzi di quel
  negozio. Per scegliere una zona il sito apre una sessione «power guest» con CAP e via
  (`/commerce/resources/onboarding/postcode/check`, `…/street/search`), preceduta da un token
  **reCAPTCHA Enterprise** (azione `power_guest_session` in `/ng-app/shell.min.js`). Non lo
  automatizziamo: **non c'è una scelta ripetibile del negozio o dell'area** senza aggirare un
  CAPTCHA.
- **Prezzi per negozio o per area**: per negozio di servizio dell'online (il `store` della
  sessione); le Condizioni dicono anche che la vendita online ha prezzi suoi («Alla spesa del
  cliente si applicherà esclusivamente il prezzo … calcolato al momento dell'Ordine»). Non
  sappiamo a quale zona corrisponda `SULT`.
- **robots.txt** (`https://spesaonline.esselunga.it/robots.txt`, modificato il 25/11/2026): solo
  `User-agent: *`, con tra l'altro `Disallow: */ricerca/*`, `*/account/*`, `*/auth/*`,
  `*/nav/supermercato/visit*`, `*state=*`, `*freevisit=*`, `/*/checkout/`, `/*/lista/`. Le
  risorse `/commerce/resources/…` e le schede `/commerce/nav/supermercato/store/prodotto/…` non
  sono escluse. Nessuna regola per gli agenti di Anthropic. `www.esselunga.it/robots.txt`:
  esclude ricerca, area utenti e le API di ricerca del sito istituzionale.
- **Condizioni** (`https://spesaonline.esselunga.it/content/ecommerce35/Pagine_info/condizioni-35.html`,
  «Condizioni generali per l'utilizzo del sito / Condizioni generali di vendita», lette il
  18/12/2026): **nessuna clausola** su accesso automatico, scraping, robot, estrazione o banche
  dati. Le frasi pertinenti: «costituiscono un accordo vincolante per la fruizione del Servizio e
  l'utilizzo del Sito e/o dell'App»; «Tutti i prodotti ed i prezzi indicati sul Sito e/o sull'App
  costituiscono un'offerta al pubblico»; «La vendita al dettaglio … non potrà essere destinata ad
  attività imprenditoriale o professionale»; per il peso variabile il peso effettivo «potrà
  variare fino al 20% in più o in meno»; «Esselunga declina ogni responsabilità … conseguenti
  all'utilizzo del Sito e dell'App e/o delle notizie, foto ed informazioni ivi contenute». Nel
  sitemap di `www.esselunga.it` non c'è una pagina «Note legali» o «Condizioni d'uso» del sito.
  Una ricerca web non ha trovato altro.
- **Identificatori**: `code` di 6 cifre (es. 107157), stabile nell'URL della scheda; `barcode`
  solo nella scheda di dettaglio (EAN-13 per i quattro prodotti guardati, es. 8001420010732;
  secondo l'esempio dell'amica della proprietaria a volte è un codice interno di 11 cifre o un
  EAN con zeri davanti: noi teniamo il codice Esselunga come chiave e il barcode come GTIN).
- **Quantità e prezzo**: `price` (prezzo pieno della confezione, numero in euro), `discountedPrice`,
  `unitText` + `unitValue` (es. `kg`/`1`, `g`/`850`, `pz`/`6`, `l`/`1`, `cl`/`50`; anche `ms`
  per i lavaggi), `label` col prezzo al chilo o al pezzo come testo («5,87 € / kg »),
  `variableWeight`, `outOfStock`. Per il peso variabile `price` è al chilo (Zucchine 2,48 €/kg,
  con `intervals[].value` 900 g): l'adapter li salta.
- **Offerte e carta**: `promotionsDetail[]` (`promoType` `DISCOUNT` o `STRAWBERRY`; la
  `description` comincia con un numero d'azione) e `values[]` con `messageType: "PROMO"` e un
  testo con le date, es. «Il prezzo finale e' gia' scontato (dal 13/12/2026 al 07/01/2027)».
  Visti: `4 - Prezzo Imposto` e `3 - Prezzi Corti` (sconti per tutti), `15 - Sconto Articolo
  Fìdaty` (sconto con la carta, «Il prodotto e' scontato del 20 %»), `35 - Sconto Valore Q.tà
  Limitata` e `44 - Sconto Set Q.tà Limitata` («MAX 1 PEZZO»), `45`/`20` punti Fragola (non sono
  prezzi). Il prezzo con carta è in `discountedPrice`, il pieno in `price`.
- **Limiti e protezioni**: nessun limite dichiarato, nessuna intestazione di rate limit, nessuna
  sfida anti-bot sulle GET e sulle POST anonime (server Apache/WebLogic dietro F5 BIG-IP, cookie
  `JSESSIONID` e `BIGipServer…`). L'unica protezione vista è il reCAPTCHA Enterprise sulla
  verifica dell'indirizzo.

#### Controlli del 23/12/2026

Trenta richieste (12 ricerche, 18 schede) con lo User-Agent `BohFame-ricerca/0.2 (valutazione fonti prezzi per un
ricettario privato; poche richieste a mano)`, almeno 2,5 s tra l'una e l'altra. È il limite che ci eravamo dati: per questo i prodotti guardati sono
20 e non una trentina. Il repo è pubblico: i prezzi letti non sono scritti qui.

- **Associazioni**: 20 guardate, **19 approvate**. Per ognuna: stesso alimento, confezione dichiarata uguale a
  quella del sito, peso fisso, disponibile, prezzo al chilo o al litro coerente con prezzo e confezione.
  I due risi sono stati visti solo nella ricerca, non nella scheda.
- **Scartata, 1**: il tonno 431249. Il sito conta 105 g con l'olio, lo sgocciolato è 78 g: non è chiaro a quale
  peso riferire il prezzo. Resta `candidate` nel file, con il motivo.
- **Open Prices** (2 richieste): 74 prezzi per i 20 codici a barre, quasi tutti di altre catene o esteri. Uno
  solo è di un Esselunga (latte, Sesto San Giovanni, 16/05/2024): ha più di due anni e mezzo ed è diverso da
  quello di oggi. **È un'indicazione, non una prova**, e in pratica non conferma né smentisce niente.

#### Come leggiamo e cosa teniamo

- User-Agent `BohFame/0.4 (ricettario privato; legge pochi prezzi una volta al giorno, con cache)`;
  solo `GET`, solo `spesaonline.esselunga.it`, nessun cookie, nessun redirect seguito (un
  redirect è trattato come blocco), risposte fino a 2 MB, timeout 15 s.
- Una volta al giorno (con la variabile accesa) o con `pnpm ops refresh esselunga`: una lettura della
  navigazione per sapere il negozio predefinito (un solo contesto pubblico, canale `online`,
  «Esselunga online, prezzi indicativi»), poi **una scheda per codice approvato**,
  con 2 s di pausa prima di ogni lettura, anche della prima (`rateLimitPerMinute: 30`). Cache in memoria di 6 ore per codice. Un giro dura
  al massimo ~50 s (nessuna lettura che possa finire oltre); se restano codici il job si riprende da solo dopo un minuto.
  Se il giro di oggi è già fallito, `refresh` non rilegge i prodotti: si trova il job con `ops failed-jobs` e lo si rimette in coda con `ops retry-job <id>`.
- Teniamo: prezzo pieno in centesimi, l'istante della lettura (`observedAtPrecision: instant`),
  disponibilità come la dice il sito, l'offerta, il link alla scheda e una provenienza con
  codice, barcode, descrizione, confezione dichiarata dal sito, prezzo al chilo come testo e
  codici promozione. Non scarichiamo immagini.
- Offerte: «Fìdaty» → prezzo con carta (`loyalty_price`, vale solo per chi dice di averla);
  sconto per tutti con date note e un solo codice → applicabile (`modeled: true`); «Q.tà
  Limitata», date mancanti o codici sconosciuti → mostrati, mai applicati. Validità fino alla
  fine dell'ultimo giorno, ora di Roma.
- Saltati e contati: peso variabile, prezzo assente o zero, importi non in centesimi, prodotto
  diverso da quello chiesto, codici malformati, prodotti spariti (404), **confezione diversa da quella
  approvata** (`package_changed`) o non leggibile (`package_unknown`), **codice a barre diverso da quello
  approvato** (`barcode_changed`). I codici a barre si confrontano senza gli zeri davanti e solo se sono tutti e due
  EAN veri: un codice interno di Esselunga non dimostra niente.
- **Prezzo vecchio di un prodotto saltato**: se il prodotto non è più quello approvato (confezione, codice a barre,
  peso variabile, altro prodotto) o è sparito (404), anche i prezzi già salvati smettono di valere subito. Restano
  nel database con `priceRole: "withdrawn"` e il motivo, così i preventivi già fatti non cambiano. Tornano validi
  quando il prodotto torna quello di prima. Se manca solo il prezzo, o non è in centesimi, il vecchio resta e
  invecchia come gli altri.
- **Se nessun prodotto si trova, o di nessuno si legge la confezione**, il problema è nostro o del sito, non dei
  prodotti: la fonte diventa `degraded` e nessun prezzo viene ritirato.
- **Solo a chi ha un account** (`policy.accountOnly`): ospiti e stanze non vedono né il negozio né i prezzi
  (`docs/decisions.md`, «I prezzi letti dai siti delle catene solo a chi ha un account»).
- **Prezzi indicativi** (`policy.indicative`): ogni costo fatto con questi prezzi è una stima. Non prova mai che si
  sta nel budget, qualunque sia la cifra.
- Errori: 403/401 o redirect → fonte `degraded` e stop; 429 → `Retry-After`; 5xx e rete →
  nuovi tentativi con attesa. Nessun aggiramento.
- Prodotto ↔ ingrediente: solo le righe `approved` di
  `packages/db/seed-data/provider-mappings/esselunga.json` (con `externalCode`, il codice
  Esselunga). Oggi 19 `approved` e 1 `candidate`.
- Cosa legge chi usa il sito: il nome «Esselunga online, prezzi indicativi», accanto ai prezzi. Il sito
  non dice di quale negozio sono, e nel proprio possono essere diversi.
- Test: fixture **sintetiche** (`apps/api/test/fixtures/esselunga/`, codici `9000xx`, barcode
  `20…`, nomi «prova»), con la forma delle risposte vere; nessun test chiama il sito.

#### Cosa manca per attivarla (gate §11.8)

| Requisito | Stato |
|---|---|
| Accesso e condizioni verificati | Accesso anonimo sì; condizioni senza divieti espliciti; rischio accettato dalla proprietaria il 18/12/2026 |
| Selezione ripetibile di negozio/area | **No**: solo il negozio predefinito `SULT`, senza nome né zona; sceglierne un altro richiede il reCAPTCHA. Accettato come «prezzi indicativi» (23/12/2026) |
| Identificazione stabile | Sì: codice Esselunga + barcode |
| Quantità e prezzo senza ambiguità | In parte: confezioni e pezzi controllati a ogni lettura contro quelli approvati, peso variabile escluso. Che il prezzo sia quello giusto nessuno l'ha verificato |
| Assenze, offerte, scadenze, indisponibilità | Sì (test) |
| Aggiornamento idempotente e guasti | Sì (test) |
| Campione di ≥ 20 prodotti | 20 guardati, 19 approvati: controllo di prodotto e confezione, non del prezzo |
| Confronto a mano nello stesso contesto | **Non fatto.** La proprietaria ci ha rinunciato il 23/12/2026 |

**Totali con prezzi indicativi**: un conto incompleto mostra «circa X €» e quanti prezzi mancano, mai «0,00 €»
(`docs/decisions.md`, «I totali incompleti contano anche i prezzi indicativi» e «La lista: prima il cibo»).

**Per accenderla** servono tre interruttori. I primi due arrivano con il rilascio, il terzo è sul server:
1. nel codice, `policy.refresh.enabled: true` per `esselunga` in `packages/db/src/seed/registry.ts`;
2. la migrazione 0041, che la porta una volta sola da `evaluating` a `enabled`. Se qualcuno l'ha messa `disabled`,
   resta spenta;
3. in produzione, `PROVIDER_REFRESH_ENABLED=true` (`docs/deploy.md`, «Prezzi automatici»). `IMPORT_WORKER_ENABLED`
   deve essere acceso, come è se non lo si cambia.

La variabile vale per tutte le fonti, ma **non sveglia Open Prices**: ha il suo interruttore spento nel codice e
lo stato `evaluating`. Un test controlla che apra solo Esselunga. Per spegnere Esselunga:
`ops.js provider-status esselunga disabled`. Le letture si fermano e i suoi prezzi non si vedono più.

**Non provato**: le letture dal server di produzione. Quelle fatte finora partivano da un'altra macchina: se il sito
rifiuta l'indirizzo del server, la fonte passa a `degraded` e si ferma da sola.

### ingest — Catalogo caricato

- Stato: **attiva** dal 22/12/2026, per decisione della proprietaria («fai vedere i prezzi veri»), **prima**
  del controllo della spec §11.8 (`docs/decisions.md`, «I prezzi caricati si vedono»). Negozi e prezzi mandati in blocco da uno script alle API nascoste
  `/api/v1/ingest/*` (`docs/ingest.md`; decisione in `docs/decisions.md`, «Caricamento di negozi e
  prezzi»). Accanto ai prezzi si legge «catalogo caricato, da verificare». Per nasconderli:
  `ops provider-status ingest evaluating` (`docs/algoritmi/spesa.md` §10).
- **Evidenze: mancano ancora.** Il primo carico previsto (19/12/2026) è il catalogo alimentare che ha un
  amico della proprietaria; lei non sa da quale sito o sistema venga. Qui va scritto da dove
  vengono quei prezzi (quale sito o sistema, come sono stati raccolti, di quando sono, a quali
  negozi si riferiscono) e il confronto a mano di una ventina di prezzi con lo scaffale o il sito
  del negozio, come per le altre fonti (spec §11.8). Dati finti o di prova non si caricano qui.
- Freschezza: 7 giorni (`policy.freshnessMaxAgeHours = 168`), come i prezzi inseriti a mano: un
  carico una tantum non si aggiorna ogni giorno.
- Abbinamenti: se il carico dà `ingredientKey`, lo script se ne assume la responsabilità. Senza chiave
  l'abbinamento lo fa il nome, solo se è sicuro (`docs/algoritmi/prodotti.md`); gli altri restano
  inutilizzati, con le proposte nella risposta (`unmatched`) e nella pagina operatore. L'abbinamento è
  pubblico. Le regole sono provate solo su nomi scritti a mano: resta da guardare
  a mano un campione di quelli fatti in automatico (`autoMatched`).
- Da chiedere a chi carica: `docs/ingest.md`, «Cosa ci serve sapere da chi carica».

### chain-lists — Listini delle catene

- Stato: **attiva** dal 23/12/2026, per decisione della proprietaria (`docs/decisions.md`, «Un listino per catena»).
  Solo a chi ha un account (`policy.accountOnly`), per uso personale. Per nasconderla:
  `ops provider-status chain-lists evaluating`.
- **Da dove vengono**: un programma separato della proprietaria legge una volta a settimana le pagine pubbliche delle
  catene, senza accesso, una richiesta alla volta, e si ferma se un sito rifiuta. Non aggira blocchi né CAPTCHA.
  Boh Fame riceve il risultato (`docs/ingest.md`) e non chiama mai quei siti.

| Catena | Da dove | Limiti |
|---|---|---|
| Esselunga | Spesa online, tutto l'alimentare | Il sito non dice di quale negozio sono i prezzi |
| Eurospin | Negozio online, reparti alimentari | Non sappiamo se nei punti vendita sono gli stessi |
| Lidl | Sito, prezzo nazionale | Circa 140 alimenti, molti solo per una settimana |
| Italmark | CosìComodo, un negozio in provincia di Bergamo | Ogni negozio ha i suoi prezzi; la scadenza delle offerte non c'è |
| MD | Volantino di un negozio, e un negozio di Milano su Glovo | Il volantino ha solo offerte; i prezzi su Glovo possono essere diversi dallo scaffale |
| iN's | Volantino usato dalla maggior parte dei negozi | Solo offerte; il testo è letto dalle immagini |
| Carrefour | Un negozio di Milano su Glovo | Possono essere diversi dallo scaffale |

- **Questa tabella corregge il riepilogo del 18-23/12/2026** qui sopra: MD, iN's e Carrefour si leggono da un'altra
  parte, ed Eurospin ha anche i prezzi pieni.
- **Il controllo a mano della spec §11.8 non è fatto**: la proprietaria ha accettato che un prezzo valga per tutta la
  catena sapendo questi limiti.
- Condizioni d'uso: valgono le note di ogni catena qui sopra. Per le altre due pagine, lette il 23/12/2026:
  - **Glovo** (`https://glovoapp.com/docs/it/legal/terms/`, versione del 6/11/2023): nessuna clausola nomina la
    lettura automatica, ma è vietato copiare, riutilizzare o elaborare i contenuti «per scopi pubblici o commerciali»
    senza autorizzazione scritta. `robots.txt` non esclude le pagine dei negozi. Questi prezzi li vede
    solo chi ha un account; mostrarli a tutti si avvicinerebbe di più a quel divieto.
  - **CosìComodo** (`https://www.cosicomodo.it/spesa-online/pagine/condizioni-generali-d-uso`): nessuna clausola su
    lettura automatica o riuso; chi non è iscritto può guardare i prodotti. Le condizioni di vendita del negozio
    Italmark non sono state lette: la pagina chiede prima di scegliere un negozio.
- Freschezza: 9 giorni, una lettura a settimana più un margine.
- Si tengono solo i prodotti che somigliano a un alimento del catalogo, e solo il prezzo di adesso. Niente foto e
  niente storico.

## Prodotti

### open-food-facts — Open Food Facts (prodotti)

- Stato: **enabled** dal 24/12/2026, su richiesta della proprietaria e **senza la prova a mano** (punto 3 qui sotto).
  Chiede qualcosa solo se sul server c'è anche `OFF_LOOKUP_ENABLED=true` (il default è `false`). Capacità: `products`.
  Nessun prezzo: è un'altra cosa da Open Prices, che ha la sua voce sopra.
- Chi la fa partire: solo chi ha un account. A un ospite l'API risponde `403`, a chi non è entrato `401`.
- Evidenze (lette il 18/12/2026): API pubblica `world.openfoodfacts.org/api/v3/product/{code}`, lettura senza
  account; limiti di 15 letture di prodotto e 10 ricerche al minuto per IP; User-Agent
  `NomeApp/Versione (contatto)` richiesto; server di prova `world.openfoodfacts.net`; «1 API call = 1 real scan
  by a user». Indirizzi in `docs/algoritmi/codice-a-barre.md` §11.
- Licenza: ODbL (database), DbCL (contenuti), CC BY-SA (foto, che non chiediamo né usiamo). Ogni prodotto, e ogni
  elenco di allergeni, porta la fonte con il link alla sua pagina. I dati stanno in una
  tabella loro (`off_products`), mai mescolati ai nostri prodotti. A fonte spenta la copia serve solo per gli allergeni. Lettura: «Produced Work»; la copia non si
  ridistribuisce, e se si pubblicasse come database uscirebbe sotto ODbL (decisione su delega della proprietaria del
  18/12/2026, `docs/decisions.md`).
- Come leggiamo: solo quando una persona chiede un codice che nessun altro conosce, uno alla volta, al massimo 10 al
  minuto per tutto il sito; mai in blocco, mai in anticipo, mai i codici stampati da un negozio, mai un secondo
  tentativo. Una risposta vale 30 giorni, «non ce l'hanno» 7. Dopo `429`, `503` o due errori di fila ci fermiamo 10
  minuti (di più se lo chiedono, fino a un'ora); `401` o `403` mettono la fonte in `degraded`.
- Privacy: a loro arriva solo il codice, dal nostro server. Nei log c'è l'esito, mai il codice. La copia ha solo il
  giorno in cui l'abbiamo letta, non l'ora, e non dice chi l'ha chiesta.
- Come si è accesa:
  1. questa voce, con le evidenze: **fatto**;
  2. adapter con test verdi, User-Agent `BohFame/<versione> (+https://github.com/BIA3IA/boh-fame)`: **fatto**
     (22/12/2026), solo con risposte scritte a mano: fino all'accensione nessuna richiesta vera è partita da questo codice;
  3. prova a mano su 20 codici di prodotti veri presi dalla dispensa della proprietaria (lanciata da lei: gli agenti
     non vedono codici veri di nessuno), con quanti trovati, quanti con quantità leggibile, quanti con l'alimento
     proposto giusto: **non fatta, la proprietaria vi ha rinunciato il 24/12/2026** (`docs/decisions.md`, «Codice a barre
     acceso senza la prova a mano»). È una rinuncia, non una verifica: quanti prodotti si trovano, e quanto spesso
     l'alimento proposto è giusto, non lo sappiamo. Il comando resta (`ops.js off-trial`, `docs/deploy.md`): va
     lento quanto il sito, non salva niente e non parte mentre il sito li interroga. Se un giorno si fa, qui si scrivono solo i conteggi, mai i codici;
  4. i due interruttori di `docs/deploy.md`: lo stato nel registro (migrazione 0052) e `OFF_LOOKUP_ENABLED=true`.

## Luoghi

### openstreetmap — Negozi vicini (Overpass e Nominatim)

- Stato: **attiva** dal 18/12/2026 (`OSM_PLACES_ENABLED=true`, il default). Serve solo a trovare
  i negozi vicini e a dare un nome e un indirizzo al negozio scelto. **Non è una fonte di prezzi**:
  un negozio trovato così ha solo i prezzi che inserisci tu (provider `manual`), e la pagina lo
  dice. I prezzi automatici di una catena stanno solo nel suo negozio, mai su uno trovato qui.
- Cosa chiediamo, sempre dal server e mai dal browser (`apps/api/src/places/`):
  - **Overpass** (shop dell'area): `shop=supermarket` e `shop=convenience` entro 5,8 km dal
    centro di una cella di 0,01° (circa 1,1 × 0,8 km); `[timeout:20]`, `out center tags qt`.
    `greengrocer` e `butcher` no: un fruttivendolo o una macelleria da soli non bastano a fare il
    costo di una ricetta. `convenience` sì: in un paese spesso è l'unico negozio (prova del
    18/12/2026: entro 5 km da Roccaverano ci sono due «alimentari» e nessun supermercato).
  - **Nominatim** (un comune, un indirizzo o un CAP scritto da chi cerca): `/search` con
    `countrycodes=it`, `format=jsonv2`, `addressdetails=1`, `limit=5`, `accept-language=it`; un
    CAP di cinque cifre va nella ricerca strutturata `postalcode=`. Solo quando si preme
    «Cerca»: **nessun completamento automatico** mentre si scrive.
- Dove: Overpass `https://overpass.private.coffee/api/interpreter`, e se non risponde bene
  `https://ovp.dresel.systems/api/interpreter` (`OSM_OVERPASS_URLS`, in ordine). Nominatim
  `https://nominatim.openstreetmap.org/search` (`OSM_NOMINATIM_URL`).
- User-Agent `BohFame/0.4 (+<APP_ORIGIN>; ricettario privato: cerca i negozi vicini su
  richiesta di chi lo usa)`: il nome dell'app e il suo indirizzo pubblico, così chi gestisce i
  servizi sa chi siamo. Nessun dato personale. Client sicuro (`SafeFetcher`): solo https, solo
  l'host configurato, timeout 25 s per Overpass e 10 s per Nominatim, risposte fino a 4 MB e
  512 KB. Una ricerca di negozi finisce entro 30 s in tutto, seconda istanza compresa.

#### Evidenze (lette il 18/12/2026)

- **Nominatim**, regole d'uso (operations.osmfoundation.org/policies/nominatim): «an absolute
  maximum of 1 request per second», somma di tutti gli utenti dell'app; «Provide a valid HTTP
  Referer or User-Agent identifying the application (stock User-Agents as set by http libraries
  will not do)»; «Results must be cached on your side»; niente completamento automatico lato
  client; niente scaricamento sistematico dei punti di interesse di un'area (per quello c'è
  Overpass, e non lo chiediamo a Nominatim); attribuzione chiara; le app devono poter essere
  spente su richiesta. Documentazione di `/search` (nominatim.org/release-docs/latest/api/Search):
  `countrycodes`, `format=jsonv2`, `addressdetails`, `limit` (massimo 40) e `accept-language`
  esistono; l'indirizzo email serve solo per «large numbers of request», non è il nostro caso.
- **Overpass**, istanze pubbliche (wiki.openstreetmap.org/wiki/Overpass_API, testo della
  pagina letto il 18/12/2026):
  - l'istanza principale `overpass-api.de` (FOSSGIS) dice: «Usage in websites and apps that only
    use OpenStreetMap data (as opposed to editing/maintaining OSM data) is strongly
    discouraged». Per questo **non la usiamo**;
  - `overpass.private.coffee`: «Feel free to use our service in any project, there is no rate
    limit in place. Please notify us in advance if you intend to use our service in a large
    scale project.» Il nostro non è un progetto grande (qualche persona, risposte in cache);
  - `ovp.dresel.systems` (Europa): «Free to use, no API key. Limit of 4 parallel queries per IP
    address [...] Please send a User-Agent or Referer that identifies your app.»;
  - regole generali (dev.overpass-api.de/overpass-doc/en/preface/commons.html): circa 10.000
    richieste e 1 GB al giorno al massimo; un 429 è il limite di frequenza.
- **Attribuzione e licenza** (openstreetmap.org/copyright, osmfoundation.org/wiki/Licence/
  Attribution_Guidelines): dati ODbL; la dicitura «© OpenStreetMap contributors» con il link a
  `openstreetmap.org/copyright` va «in the vicinity» di ciò che mostriamo; chi usa un geocoder
  basato su OSM deve citare OpenStreetMap.
- **Prova reale** (sviluppo, 18/12/2026, 5 richieste in tutto): 2 a Nominatim («Roccaverano», CAP
  20121) e 3 a Overpass. `overpass.private.coffee` in quel momento rispondeva con una pagina
  HTML di errore («runtime error: open64 … osm3s_osm_base»): è il motivo della seconda istanza
  e del passaggio automatico all'altra. `ovp.dresel.systems` ha risposto in 2 s con 17 negozi
  entro 1 km dal centro di Milano (9 KB). Le forme delle risposte sono copiate nelle fixture
  sintetiche (`apps/api/test/fixtures/osm/`, nomi e id inventati); nessun test chiama i servizi.

#### Come rispettiamo le regole

- **Cache** in PostgreSQL (`place_cache`): le botteghe di una cella per **7 giorni**, un luogo
  scritto per **30 giorni** (un luogo non trovato per 1 giorno). Una via o un numero civico non
  entrano nel database: restano un giorno nella memoria del processo (vedi la decisione «Negozi
  vicini»). La chiave delle botteghe contiene tipi di negozio e raggio: se cambiano, le vecchie
  risposte non valgono più. Stessa area e qualunque raggio
  (1, 2 o 5 km) vogliono dire **nessuna nuova richiesta**: chiediamo sempre il raggio più grande e
  filtriamo noi. Due persone che cercano la stessa area insieme aspettano la stessa risposta. Se
  il servizio non risponde, una risposta scaduta resta buona (con la sua data) per altri 30
  giorni, poi la pulizia giornaliera la toglie. Una risposta parziale di Overpass (`remark` con
  un errore) non entra mai in cache.
- **Frequenza**: Nominatim al massimo una richiesta ogni 1,1 s per tutta l'app (una coda nel
  processo; in R1 c'è un solo processo API); se l'attesa supererebbe 5 s la ricerca risponde
  «riprova» invece di restare appesa. Overpass al massimo due richieste insieme (le istanze ne
  accettano poche per indirizzo), con al più sei in coda. In tutto, al massimo 60 richieste a Overpass e 120 a
  Nominatim l'ora; oltre, la ricerca risponde «riprova più tardi». Ogni persona può cercare 20
  volte ogni 10 minuti. Solo chi ha un account può cercare: un visitatore non consuma la nostra
  parte dei servizi.
- **Interruttore**: `OSM_PLACES_ENABLED=false` spegne tutto (le rotte rispondono 503 e la pagina
  propone di aggiungere il negozio a mano), come chiedono le regole di Nominatim. Gli indirizzi
  dei servizi si cambiano con `OSM_OVERPASS_URLS` e `OSM_NOMINATIM_URL` senza toccare il codice.
- **Attribuzione**: «© OpenStreetMap contributors» con il link sotto ogni elenco di negozi
  vicini, nella pagina di un negozio trovato così e in Privacy.
- **Cosa teniamo**: della risposta di Overpass solo id OSM, nome, marca, catena riconosciuta,
  tipo, via e numero, comune, CAP e coordinate del negozio (niente telefono, orari, siti). Del
  negozio scelto, una riga pubblica di `stores` con nome, indirizzo e id OSM (`stores.osm_id`);
  la catena diventa un `retailer`. **La posizione di chi cerca non la teniamo mai** (vedi
  `docs/decisions.md`, «Negozi vicini»).
- **Licenza dei dati tenuti**: i negozi scelti e le risposte in cache sono un estratto piccolo di
  OpenStreetMap, ODbL, che non ridistribuiamo. **Deciso su delega della proprietaria
  (18/12/2026, si può cambiare)**: li teniamo, come per Open Prices li trattiamo come «Produced
  Work» con l'attribuzione «© OpenStreetMap contributors» e il link alla pagina dei diritti dove
  si mostrano. Se un giorno quei dati si pubblicassero come database (un'esportazione, un'API),
  andrebbero rilasciati con licenza ODbL e la stessa attribuzione.
- **Per la produzione**: con poche persone siamo lontanissimi dai limiti. Se l'uso crescesse, le
  istanze gratuite non vanno bene per un'app con molti utenti: servirebbe un'istanza nostra o a
  pagamento (lo dicono le stesse pagine). Se un'istanza smette di rispondere o chiede di
  smettere, si cambia `OSM_OVERPASS_URLS`; se Nominatim ci blocca, `OSM_PLACES_ENABLED=false`.

## Alimenti e unità

Il catalogo degli alimenti del seed (`packages/db/seed-data/ingredients.json`) e le conversioni
(`packages/db/seed-data/unit-conversions.json`). Il sito non chiama nessuna fonte per gli
alimenti: tutto sta nei file del repository. Decisione 1 di `docs/algoritmi/alimenti.md` (§3.3);
il passo 7 in `docs/decisions.md`, «Catalogo, passo 7».

- **Lista nostra** (passo 7, 20/12/2026): 461 alimenti e 148 conversioni (481 e 175 dal 23/12/2026, 502 e 185, poi 517 e 222, dal 24/12/2026) scritti da noi, a mano,
  come conoscenza comune della cucina italiana di casa: nomi, plurali, sinonimi, nomi regionali,
  varietà, reparti, stagioni, allergeni, pesi medi e stime («stima editoriale», «peso medio
  indicativo», «formato tipico», con il numero nella provenienza di ogni conversione). **Nessun
  dato copiato** da banche dati di terzi: né Wikidata, né USDA FoodData Central, né FoodKeeper, né
  CREA, né le tassonomie di Open Food Facts. Wikidata, USDA e FoodKeeper restano aiuti ammessi
  (§3.3) per un passo futuro: chi li usa scrive qui la data della verifica e la provenienza su
  ogni riga che ne viene.
- **Numeri da fonti esterne** (23 e 24/12/2026), gli unici: servono perché le ricette scrivono panna, latte o vino sia
  in ml sia in grammi. Ne prendiamo un numero ciascuna, arrotondato, con la fonte sulla riga.
  - Panna fresca, 0,98 g/ml: FAO/INFOODS Density Database, versione 2.0 (2012), panna al 38% di grassi, 0,984
    (<https://www.fao.org/4/ap815e/ap815e.pdf>).
  - Passata di pomodoro, 1,06 g/ml: USDA FoodData Central 170460, purea di pomodoro senza sale, 250 g per tazza da
    236,6 ml. Letta il 23/12/2026 su una copia
    (<https://foodstruct.com/food/tomatoproducts-canned-puree-withoutsaltadded/calcium>), non sul sito USDA.
  - Dallo stesso FAO/INFOODS 2.0, letto il 24/12/2026: acqua 1 (0,998), latte 1,03, vino bianco e rosso 0,99, rosato 1
    (1,003), birra 1,01, caffè pronto 1, salsa di soia 1,12, panna acida 1 (1,005), sciroppo d'acero 1,32, olio di
    arachidi 0,914. Il brodo non c'è: 1, come l'acqua, è una stima nostra.
  - Zafferano, 0,7 g per cucchiaino: USDA FoodData Central 170934.
  - Peperoncino secco, 0,13 g per grammo di fresco: dall'acqua di USDA FoodData Central 170106 (fresco, 88 g su 100) e
    168570 (secco, 7,15 g su 100, letta su una copia, rawpawiq.com): 12 / 93.
- **Reg. (UE) 1169/2011, allegato II** (EUR-Lex, contenuti CC BY 4.0, riuso consentito dalla
  Decisione 2011/833/UE): le 14 categorie di allergeni e le loro eccezioni. Ne prendiamo solo le
  categorie, che sono l'enum `allergen`; l'assegnazione a ogni alimento l'abbiamo scritta e
  rivista noi. Un alimento non rivisto ha gli allergeni vuoti nel senso di «ignoti» (`null`), mai
  una lista vuota che vorrebbe dire «nessuno».
- **Reg. (CE) 589/2008** (EUR-Lex, stesse condizioni): le classi di peso delle uova (S sotto 53 g,
  M 53–63 g, L 63–73 g, con il guscio). I pesi senza guscio delle conversioni per taglia (43, 50,
  58 g) sono stime nostre al centro di ogni classe.
- **Mealie** (AGPL-3.0): solo idee per il modello (etichette, unità, la regola delle righe che si
  sommano), mai dati o codice.
