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

- Stato: **evaluating**, tutti i permessi a `false`.
- Host ammessi: `www.giallozafferano.it`, `ricette.giallozafferano.it`.
- Evidenza: le condizioni consultate nella stesura della specifica contengono limiti alla
  riproduzione/pubblicazione e una clausola sull'estrazione per sistemi AI (spec §8.2, [S03]).
- Decisione della proprietaria (16/12/2026): uso **privato**, lei e qualche amico. Le ricette
  vengono importate da una selezione di ~40 piatti, salvate come private, con link e autore
  della fonte sempre visibili e foto solo linkate, mai ricopiate.
- Da fare in M2: registrare qui l'esito della rilettura delle condizioni, poi abilitare solo
  `fetchAllowed` e `storePrivateAllowed`. `publish*` e `sendToAIAllowed` restano `false`. Ritmo
  lento (6 richieste/minuto), nessun aggiramento di CAPTCHA, login o blocchi.

## Prezzi

### demo — Prezzi dimostrativi

- Stato: **enabled**, `is_demo = true`. Due negozi inventati ("Bottega Demo Alfa", "Mercato Demo
  Beta" a "Borgo Demo"). Visibili solo con `DEMO_MODE=true`; il provider non può essere ottenuto
  con `DEMO_MODE=false` (test `apps/api/test/demo-mode.test.ts`).

### manual — Prezzi inseriti da te

- Stato: **enabled**. Prezzi privati con confezione, negozio e data (arriva in M3).

### open-prices — Open Prices (Open Food Facts)

- Stato: **evaluating**, nessuna capacità.
- Zone pilota indicate dalla proprietaria: **Milano** e **San Giorgio Scarampi (AT)**, località Tassito,
  vicino a Roccaverano (Langa Astigiana): negozi della zona e dei paesi vicini.
- Da fare in M6: misurare la copertura su quelle zone e sugli ingredienti del catalogo, verificare
  licenza e campi restituiti, superare il gate della spec §11.8 con un campione di almeno 20
  prodotti.
