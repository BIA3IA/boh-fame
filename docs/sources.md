# Registro delle fonti

Stato e permessi di ogni fonte di ricette, prezzi e luoghi (spec §8.3, §11.8). Il database
(`recipe_sources`, `price_providers`) parte da `packages/db/src/seed/registry.ts`; questo file
tiene le evidenze e le decisioni che giustificano ogni stato. Nessuna fonte esterna è attiva
per presunzione.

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
  link, vedi «Diritti»). `sendToAIAllowed` resta `false`. Parser `tiktok-oembed-1`.
- Host ammessi: `www.tiktok.com`, `tiktok.com`, `m.tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`.
- Cosa leggiamo: **solo** `https://www.tiktok.com/oembed?url=<link del video>`, l'endpoint
  pubblico pensato per incorporare i video in altri siti. Dalla risposta usiamo `title` (la
  didascalia), `author_name`, `author_unique_id`, `author_url`; `thumbnail_url` si mostra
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
- AI: **spenta**. Si accende solo con `ANTHROPIC_API_KEY` nell'ambiente **e** `sendToAIAllowed:
  true` in questa voce del registro (procedura nel README, «Importare da TikTok e lettura con
  l'AI»). Anche allora si manda al modello solo il testo della didascalia, e solo quando la
  lettura euristica non trova un elenco di ingredienti. Chi la accende annota qui data e motivo.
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
  - motore: whisper.cpp v1.9.6 (MIT), con i pesi Whisper `small` di OpenAI (MIT) nel formato
    `ggml` del repository `ggerganov/whisper.cpp` su Hugging Face, a una revisione e uno sha256
    fissati nel `Dockerfile`. Gira sulla macchina, senza rete: la voce non va a nessun servizio
    esterno. ffmpeg 9.1 (LGPL), compilato con solo quello che serve a leggere l'audio;
  - diritti: la ricetta salvata è pubblica come le altre da TikTok, con autore e link, anche
    quando ingredienti e passaggi vengono dalle parole dette; la trascrizione intera non si
    pubblica mai (decisione 15 del documento, che estende la decisione della proprietaria del
    18/12/2026 sulle ricette pubbliche);
  - `sendToAIAllowed` resta `false`: la trascrizione non va a nessun modello.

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
  mostra sempre con fonte e data nel costo della ricetta e nella pagina del negozio; `/fonti`
  ha la riga «Dati di Open Prices (Open Food Facts), licenza ODbL» con la data dell'ultimo
  aggiornamento. Ogni osservazione ha anche `source_url` verso la pagina del prezzo.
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

## Luoghi

### openstreetmap — Negozi vicini (Overpass e Nominatim)

- Stato: **attiva** dal 18/12/2026 (`OSM_PLACES_ENABLED=true`, il default). Serve solo a trovare
  i negozi vicini e a dare un nome e un indirizzo al negozio scelto. **Non è una fonte di prezzi**:
  un negozio trovato così ha solo i prezzi che inserisci tu (provider `manual`), e la pagina lo
  dice. Nessun prezzo automatico è attivo per una catena.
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
  vicini, nella pagina di un negozio trovato così e in `/fonti`.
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
