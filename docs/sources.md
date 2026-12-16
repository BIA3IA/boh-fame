# Registro delle fonti

Stato e permessi di ogni fonte di ricette e prezzi (spec §8.3, §11.8). Il database
(`recipe_sources`, `price_providers`) parte da `packages/db/src/seed/registry.ts`; questo file
tiene le evidenze e le decisioni che giustificano ogni stato. Nessuna fonte esterna è attiva
per presunzione.

## Ricette

### own — Ricette inserite a mano

- Stato: **enabled**. Nessun recupero di rete.
- Permessi: salvataggio e pubblicazione dei contenuti scritti dagli utenti stessi; la visibilità
  resta quella della singola ricetta (privata per default).

### giallozafferano

- Stato: **enabled** dal 16/12/2026, solo `fetchAllowed` e `storePrivateAllowed`.
  `publishMetadataAllowed`, `publishContentAllowed`, `sendToAIAllowed` e le immagini restano
  `false`. Parser `jsonld-1`.
- Host ammessi: `www.giallozafferano.it`, `ricette.giallozafferano.it`.
- Evidenza: le condizioni consultate nella stesura della specifica contengono limiti alla
  riproduzione/pubblicazione e una clausola sull'estrazione per sistemi AI (spec §8.2, [S03]).
  Per questo nulla di importato viene pubblicato o mandato a modelli AI.
- `robots.txt` (letto il 16/12/2026): per `User-agent: *` le pagine ricetta non sono escluse (sono
  esclusi percorsi come `/ricerca/` e `/ingredienti/`); gli agenti di Anthropic (`ClaudeBot`,
  `Claude-Web`, `anthropic-ai`) sono invece esclusi del tutto. Per questo l'agente che ha
  sviluppato M2 **non ha aperto pagine ricetta** di GialloZafferano: adapter e test usano solo
  pagine sintetiche scritte per il progetto, e le condizioni d'uso non sono state rilette.
- Decisione della proprietaria (16/12/2026): uso **privato**, lei e qualche amico. Le ricette si
  importano su richiesta dell'utente, restano private, con link e autore della fonte sempre
  visibili; le foto sono solo linkate, mai ricopiate.
- Come scarichiamo: una pagina per richiesta dell'utente, User-Agent
  `BohFame/0.2 (ricettario privato; importa una ricetta su richiesta del suo utente)`, al massimo
  6 richieste al minuto, timeout 10 s, massimo 5 MB, massimo 3 redirect sugli host ammessi.
  Un 403/401 ferma l'elemento senza nuovi tentativi; un 429 rispetta `Retry-After`. Nessun
  aggiramento di CAPTCHA, login o blocchi.
- Selezione «I grandi classici» (`packages/db/seed-data/import-selections/giallozafferano-classici.json`):
  41 titoli con URL scritti a mano, **non verificati in rete** (vedi sopra). Il primo import
  segnala gli URL morti come «Questa pagina non esiste»: vanno corretti nel file.
- Adapter dimostrato nei test con fixture sintetiche; non c'è stata una prova reale contro il
  sito. La prima importazione vera della proprietaria è anche la prima verifica sul campo.

### tiktok — Video TikTok (solo oEmbed pubblico)

- Stato: **enabled** dal 17/12/2026, solo `fetchAllowed` e `storePrivateAllowed`.
  `sendToAIAllowed`, pubblicazione e immagini restano `false`. Parser `tiktok-oembed-1`.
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
- Diritti: la ricetta salvata è **privata**, con «Da TikTok · @autore · video originale» e il
  link sempre visibili; nulla viene pubblicato. La didascalia resta nella bozza (per confronto)
  e nella provenienza della ricetta, visibile solo a chi l'ha importata.
- AI: **spenta**. Si accende solo con `ANTHROPIC_API_KEY` nell'ambiente **e** `sendToAIAllowed:
  true` in questa voce del registro (procedura nel README, «Importare da TikTok e lettura con
  l'AI»). Anche allora si manda al modello solo il testo della didascalia, e solo quando la
  lettura euristica non trova un elenco di ingredienti. Chi la accende annota qui data e motivo.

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

- Stato: **evaluating**, nessuna capacità.
- Zone pilota indicate dalla proprietaria: **Milano** e **San Giorgio Scarampi (AT)**, località Tassito,
  vicino a Roccaverano (Langa Astigiana): negozi della zona e dei paesi vicini.
- Da fare in M6: misurare la copertura su quelle zone e sugli ingredienti del catalogo, verificare
  licenza e campi restituiti, superare il gate della spec §11.8 con un campione di almeno 20
  prodotti.
