# Caricare negozi e prezzi (API nascosta)

Per riempire il catalogo prezzi da un catalogo esterno con uno script. Non è una pagina del sito e
non usa la sessione: ogni richiesta porta `Authorization: Bearer <INGEST_TOKEN>`. Senza la variabile
sul server, o con un token sbagliato, ogni indirizzo qui sotto risponde `404` come se non esistesse.
Perché e con quali limiti: `docs/decisions.md`, «Caricamento di negozi e prezzi».

Tutto finisce sotto la fonte `ingest`, che parte **in valutazione**: i dati si salvano ma il sito non
ne mostra niente, né negozi né prodotti né prezzi. Si accende con `node dist/ops.js provider-status ingest enabled`, dopo aver scritto da dove
vengono in `docs/sources.md#ingest`. Si spegne allo stesso modo (`evaluating` o `disabled`), senza
cancellare niente.

| Metodo | Indirizzo | Cosa fa |
| --- | --- | --- |
| `GET` | `/api/v1/ingest/stores` | I negozi caricati, con quanti prodotti e prezzi ha ciascuno, e lo stato della fonte |
| `POST` | `/api/v1/ingest/stores` | Aggiunge negozi, o li aggiorna se il loro `externalId` c'è già |
| `GET` | `/api/v1/ingest/ingredients` | Gli ingredienti del catalogo, per scegliere `ingredientKey` |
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

```json
{
  "products": [
    {
      "storeExternalId": "coop-milano-12",
      "externalId": "8001234567890",
      "gtin": "8001234567890",
      "name": "Farina di grano tenero tipo 00",
      "brand": "Marca",
      "packageQuantity": { "value": "1", "unit": "kg" },
      "ingredientKey": "farina-00",
      "priceCents": 129,
      "observedAt": "2026-12-18"
    }
  ]
}
```

- `storeExternalId`: un negozio già caricato. Se non c'è, la voce torna in `skipped` (`unknown_store`).
- `externalId`: il vostro id del prodotto, lo stesso in tutti i negozi che lo vendono. Il prodotto è
  uno, i prezzi sono per negozio. Rimandandolo, nome e confezione si aggiornano.
- `name`, `brand`, `gtin` (EAN di 8-14 cifre, se c'è).
- `packageQuantity`: la confezione come è venduta. `value` è una stringa decimale con il punto
  (`"0.5"`), `unit` è uno fra `mg g kg ml cl l piece`.
- `usableQuantity`: solo se diversa (peso sgocciolato). `multipackCount`: confezioni multiple (2-48).
  `variableWeight: true` per i prodotti a peso variabile.
- `ingredientKey`: l'ingrediente del catalogo (`GET /ingredients`). **Senza, il prezzo si salva ma
  nessun costo di ricetta lo usa**: queste voci tornano in `unmatched`. Anche una chiave che non
  esiste torna lì, e un abbinamento fatto prima resta com'era. Rimandando il prodotto con la chiave
  giusta, si collega.
- `priceCents`: il prezzo pieno della confezione, in centesimi interi. Mai il prezzo al kg, mai un'offerta.
- `observedAt`: quando il prezzo era quello, come data (`2026-12-18`) o istante con fuso
  (`2026-12-18T09:30:00+01:00`). Nel futuro: `skipped` (`future_date`). Un prezzo vale come «fresco»
  per 7 giorni, poi resta visibile ma non prova un budget.
- Facoltativi: `availability` (`available`, `unavailable`, `unknown`), `sourceUrl` (https), `priceId`
  (il vostro id di quel prezzo in quel negozio; senza, lo identificano negozio, prodotto, data e
  prezzo). Un `priceId` già visto in quel negozio non si salva di nuovo: un prezzo nuovo vuole un id
  nuovo, non l'id della riga del prodotto. Nel dubbio non mandatelo.

La risposta dice cosa è successo:

```json
{
  "received": 1,
  "products": { "created": 1, "updated": 0 },
  "prices": { "inserted": 1, "alreadyKnown": 0 },
  "skipped": [],
  "unmatched": []
}
```

Un blocco con una voce non valida (campo mancante, prezzo zero, quantità zero) è rifiutato tutto con
`422` e `fieldErrors` che dicono quale voce: niente viene salvato.
