# Caricare negozi e prezzi (API nascosta)

Per riempire il catalogo prezzi da un catalogo esterno con uno script. Non è una pagina del sito e
non usa la sessione: ogni richiesta porta `Authorization: Bearer <INGEST_TOKEN>`. Senza la variabile
sul server, o con un token sbagliato, ogni indirizzo qui sotto risponde `404` come se non esistesse.
Perché e con quali limiti: `docs/decisions.md`, «Caricamento di negozi e prezzi».

Tutto finisce sotto la fonte `ingest`, **attiva** dal 22/12/2026 (`docs/sources.md#ingest`): quello che si
carica **si vede subito sul sito**, quindi niente dati di prova. Si spegne con
`node dist/ops.js provider-status ingest evaluating` (o `disabled`): i dati si salvano ancora ma il sito
non ne mostra niente, né negozi né prodotti né prezzi, e non si cancella niente. Si riaccende con `enabled`.

## Cosa ci serve sapere da chi carica

La fonte è accesa ma queste risposte mancano ancora in `docs/sources.md#ingest`:

- **da dove vengono i dati**: quale sito o sistema, come sono stati raccolti, e se le sue condizioni
  permettono di riusarli qui;
- **quali negozi** coprono: catena, città, negozio fisico o online, e se il prezzo è di quel negozio o di
  tutta la catena;
- **ogni quanto si aggiornano**, e di quando è il primo carico.

## Indirizzi

| Metodo | Indirizzo | Cosa fa |
| --- | --- | --- |
| `GET` | `/api/v1/ingest/stores` | I negozi caricati, con quanti prodotti e prezzi ha ciascuno, e lo stato della fonte |
| `POST` | `/api/v1/ingest/stores` | Aggiunge negozi, o li aggiorna se il loro `externalId` c'è già |
| `GET` | `/api/v1/ingest/ingredients` | Gli ingredienti del catalogo, per chi vuole mandare `ingredientKey` |
| `POST` | `/api/v1/ingest/products` | Prodotti con il loro prezzo in un negozio |

Al massimo 500 voci e 256 KB per richiesta: un catalogo grande va mandato a blocchi. Mandare due volte
lo stesso blocco non duplica niente.

## Negozi

```sh
curl -sS https://bohfame.bia3ia.com/api/v1/ingest/stores \
  -H "Authorization: Bearer $INGEST_TOKEN" -H 'Content-Type: application/json' \
  -d '{"stores":[{"externalId":"coop-milano-12","name":"Coop Viale Prova","brand":"Coop","city":"Milano","postalCode":"20121"}]}'
```

- `externalId` (obbligatorio): il vostro id del negozio, stabile. Lettere, cifre e `. _ : / -`, fino a 80.
- `name` (obbligatorio), `brand` (la catena), `city`, `postalCode` (5 cifre).
- `channel`: `physical` (predefinito) o `online`.

## Prodotti e prezzi

Solo alimenti per persone: niente cibo per animali, detersivi o cosmetici. I più riconoscibili li scartiamo
dagli abbinamenti, ma un «Petto di pollo 70 g» per gatti passerebbe per pollo.

```json
{
  "products": [
    {
      "storeExternalId": "coop-milano-12",
      "externalId": "8001234567890",
      "gtin": "8001234567890",
      "name": "Farina di grano tenero tipo 00",
      "brand": "Barilla",
      "packageQuantity": { "value": "1", "unit": "kg" },
      "priceCents": 129,
      "observedAt": "2026-12-18"
    }
  ]
}
```

- `storeExternalId`: un negozio già caricato. Se non c'è, la voce torna in `skipped` (`unknown_store`).
- `externalId`: il vostro id del prodotto, lo stesso in tutti i negozi che lo vendono. Il prodotto è
  uno, i prezzi sono per negozio. Rimandandolo, nome e confezione si aggiornano.
- `name`: il nome intero, come lo scrive il negozio. `gtin`: EAN di 8-14 cifre, se c'è.
- `brand`: la marca, o `null` se il negozio non ne mostra nessuna. **Mandatela sempre**: vedi «La marca», qui sotto.
- `category` (facoltativa): lo scaffale con le parole del negozio («Dispensa > Legumi in scatola»), fino a 200
  caratteri. Aiuta ad abbinare quello che il nome non dice (`docs/algoritmi/prodotti.md` §2.3). Non si mostra.
- `packageQuantity`: la confezione come è venduta. `value` è una stringa decimale con il punto
  (`"0.5"`), `unit` è uno fra `mg g kg ml cl l piece`.
- `usableQuantity`: solo se diversa (peso sgocciolato). `multipackCount`: confezioni multiple (2-48).
  `variableWeight: true` per i prodotti a peso variabile.
- `ingredientKey`: l'ingrediente del catalogo (`GET /ingredients`). **Facoltativa**: senza, lo cerchiamo
  noi dal nome e lo abbiniamo solo se è sicuro (`docs/algoritmi/prodotti.md`). Se la mandate vince sempre, anche
  su un abbinamento già fatto. Una chiave che non esiste torna in `unmatched`, e un abbinamento fatto prima
  resta com'era.
- **La vostra chiave resta anche se il prodotto cambia nome.** Se rimandate lo stesso `externalId` senza
  chiave, teniamo quella di prima e il nome nuovo non si guarda. Se quell'id ora è un altro prodotto, mandate
  la chiave giusta, o un `externalId` nuovo.
- `priceCents`: il prezzo pieno della confezione, in centesimi interi. Mai il prezzo al kg, mai un'offerta.
- `observedAt`: quando il prezzo era quello, come data (`2026-12-18`) o istante con fuso
  (`2026-12-18T09:30:00+01:00`). Nel futuro: `skipped` (`future_date`). Un prezzo vale come «fresco»
  per 7 giorni, poi resta visibile ma non prova un budget.
- Facoltativi: `availability` (`available`, `unavailable`, `unknown`), `sourceUrl` (https), `priceId`
  (il vostro id di quel prezzo in quel negozio; senza, lo identificano negozio, prodotto, data e
  prezzo). Un `priceId` già visto in quel negozio non si salva di nuovo: un prezzo nuovo vuole un id
  nuovo, non l'id della riga del prodotto. Nel dubbio non mandatelo.

### La marca

Una «Mozzarella 125 g» può essere mozzarella o un prodotto vegetale con lo stesso nome: spesso solo la marca lo
dice. Per questo un prodotto senza `ingredientKey` si abbina da solo solo se sappiamo che marca ha, o che il
negozio non ne mostra nessuna. Quattro casi, con «Farina 00 1 kg»:

| Cosa mandate | Cosa vuol dire | Cosa succede |
| --- | --- | --- |
| `"brand": "Barilla"` | È di questa marca | La marca fa farina: si abbina. Con una marca che non conosciamo per quell'alimento resta in dubbio, `brand_unknown` |
| `"brand": null` | Avete guardato, e il negozio non mostra nessuna marca | Si abbina, se il nome è sicuro |
| niente `brand`, o `"brand": ""` | Non ci state dicendo la marca | Non si abbina **mai** da solo: resta in dubbio, `brand_missing`, con l'alimento già proposto |
| `"brand": "Senza marca"`, `"Generico"`, `"N/D"`, `"-"` | Un testo messo al posto della marca | Vale come una marca che non conosciamo: resta in dubbio, `brand_unknown` |

- **Non mandate `null` per comodità.** Se il vostro programma non legge la marca, non mandate il campo: con `null`
  una mozzarella vegetale finirebbe nel costo delle ricette.
- Se il negozio scrive proprio «Senza marca», e avete controllato che vuol dire questo, mandate `null`.
- **Vale l'ultimo carico, anche per la marca.** Se prima avevate mandato `"Barilla"` e poi rimandate il prodotto
  senza `brand`, la marca di prima si perde e il prodotto torna in dubbio. Rimandatela ogni volta.
- Un prodotto abbinato con la vostra `ingredientKey`, o da una persona, resta abbinato anche senza marca.
- I prodotti caricati prima di questa regola senza marca contano come «non ce l'avete detta».

### La risposta

La risposta dice cosa è successo. **Ignorate i campi che non conoscete**: ne possiamo aggiungere, anche dentro
`unmatched` e fra i valori di `reason` e `why`, senza cambiare indirizzo.

```json
{
  "received": 2,
  "products": { "created": 2, "updated": 0 },
  "prices": { "inserted": 2, "alreadyKnown": 0 },
  "skipped": [],
  "autoMatched": [
    { "index": 0, "externalId": "8001234567890", "ingredientKey": "farina-00", "ingredientName": "farina 00" }
  ],
  "unmatched": [
    {
      "index": 1,
      "externalId": "8001234567906",
      "ingredientKey": null,
      "reason": "doubtful",
      "candidates": [{ "key": "biscotti-secchi", "name": "biscotti secchi", "why": "extra_words" }]
    }
  ]
}
```

(La seconda voce era «Biscotti al burro 300 g».)

- `autoMatched`: le voci mandate senza chiave che abbiamo abbinato noi dal nome. Dateci un'occhiata: se una è
  sbagliata, rimandate il prodotto con la chiave giusta.
- `unmatched`: il prezzo è salvato, ma **nessun costo di ricetta usa il prodotto** (con `unknown_key`, a meno che
  fosse già abbinato). `reason` dice perché:
  - `unknown_key`: la chiave non è nel catalogo;
  - `doubtful`: senza chiave, e il nome non basta;
  - `no_match`: senza chiave, e nel catalogo non c'è niente di simile;
  - `refused`: qui è già stato deciso che nessun alimento del catalogo va bene.
- `candidates`: al massimo tre proposte, con la chiave da rimandare se una è giusta. `why` dice perché non
  l'abbiamo abbinata: l'elenco è in `docs/algoritmi/prodotti.md` §2. Il più comune è
  `brand_unknown`: l'alimento sembra giusto, ma non conosciamo la marca. `brand_missing` vuol dire che la marca non
  ce l'avete detta: rimandate il prodotto con `brand`. Se nessuna va bene non serve fare niente.

Un blocco con una voce non valida (campo mancante, prezzo zero, quantità zero) è rifiutato tutto con
`422` e `fieldErrors` che dicono quale voce: niente viene salvato.

## Listino di una catena

Prezzi e offerte che valgono in **ogni negozio** di una catena (`docs/decisions.md`, «Un listino per catena»). Stesso
token, fonte `chain-lists`: li vede solo chi ha un account.

| Metodo | Indirizzo | Cosa fa |
| --- | --- | --- |
| `POST` | `/api/v1/ingest/chains/prices` | Un blocco di prodotti di una lettura |
| `POST` | `/api/v1/ingest/chains/finish` | La lettura è finita: toglie i prezzi che non ci sono più |

```json
{
  "chain": "Eurospin",
  "readId": "2026-12-21",
  "readDay": "2026-12-21",
  "products": [
    {
      "externalId": "farina-prova",
      "name": "Farina 00",
      "brand": "Marca Prova",
      "category": "Dispensa > Farine",
      "packageQuantity": { "value": "1", "unit": "kg" },
      "priceCents": 129,
      "offer": { "priceCents": 99, "card": false, "until": "2026-12-31" }
    }
  ]
}
```

- `chain`: il nome come lo scrive Boh Fame («Esselunga», «iN's»). Una catena che non conosciamo è un errore 422.
- `readId`: lo stesso per tutti i blocchi di una lettura, diverso da quello della lettura prima. `readDay`: il giorno
  della lettura, mai nel futuro.
- `externalId`: unico nella catena e stabile. Nome, marca, reparto e confezione come sopra; qui non c'è `ingredientKey`.
- `priceCents`: il prezzo pieno, o `null` se si sa solo l'offerta. `offer`: il prezzo scontato, se serve la carta
  (`card`) e l'ultimo giorno (`until`, o `null` se non si sa: allora vale 7 giorni dalla lettura).
- `loose: true`: venduto sfuso. Il prezzo è quello di `packageQuantity` (di solito 1 kg), e il costo è di quanto se ne prende.

La risposta conta i prodotti: `stored` (prezzi salvati, di cui `linked` abbinati e `doubtful` in attesa nella pagina
operatore) e `ignored` (non somigliano a nessun alimento, o l'offerta è già finita).

Alla fine si sommano gli `stored` di tutti i blocchi e si chiude:

```json
{ "chain": "Eurospin", "readId": "2026-12-21", "stored": 653 }
```

Se il numero non torna la risposta è `409` e non si toglie niente: una richiesta si è persa, e va rimandata la lettura.
Mandare due volte lo stesso blocco non duplica niente, ma il suo `stored` va contato una volta sola.
