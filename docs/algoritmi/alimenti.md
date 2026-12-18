# Alimenti e unità

Progetto, non codice. Risponde alla issue #38. Il codice parte solo dopo l'ok di Bianca; le
domande aperte sono in fondo.

La spesa, il frigo, il codice a barre, le allergie e la stagione lavorano sugli **alimenti**,
non sul testo delle righe. Se «2 spicchi d'aglio», «aglio 10 g» e «1 testa d'aglio» non
diventano lo stesso alimento con unità convertibili, la lista non somma, la dispensa non
scala e il prezzo non si trova. Questo documento decide come ci arriviamo.

Riferimenti: spec §7.4 (resa), §9 (normalizzazione), §10 (dispensa), §12 (costi), §19.3
(tabelle).

## 1. Parole

| Parola | Cosa vuol dire qui | Dove sta oggi |
|---|---|---|
| **Riga** | Il testo di una ricetta: «250 g di pomodorini datterini, lavati» | `recipe_ingredients` |
| **Alimento** | Una cosa da mangiare, senza marca: «pomodoro datterino» | `ingredients` |
| **Unità** | Come si misura: g, ml, pezzo, spicchio, cucchiaio, q.b. | enum `unit` + `CULINARY_UNITS` nel parser |
| **Conversione** | Il passaggio da un'unità all'altra, con la sua provenienza | `unit_conversions` |
| **Prodotto** | Una confezione vera in un negozio, con il suo codice a barre | `products`, `product_matches` |

Le tabelle restano con i nomi inglesi di oggi: nel testo diciamo «alimento», nel codice resta
`ingredient`. Rinominare non porterebbe niente e romperebbe tutto.

## 2. Cosa c'è già

Il documento parte da qui, non da zero.

- **126 alimenti** con sinonimi rivisti in `packages/db/seed-data/ingredients.json`, ciascuno
  con una dimensione di base (massa, volume o conteggio).
- **24 conversioni** scritte a mano in `seed-data/unit-conversions.json`, ognuna con la sua
  provenienza: cucchiaio d'olio 10 ml, spicchio d'aglio 0,1 teste, patata 200 g. L'uovo non c'è.
- **Il lettore di righe** `packages/domain/src/ingredient-line.ts`: virgola decimale,
  frazioni, ½, intervalli, «q.b.», «facoltativo», 35 unità culinarie e la confezione con
  peso («1 bustina di lievito (16 g)» diventa 16 g).
- **L'abbinamento** in `packages/db/src/recipes/resolve.ts`: solo per sinonimo esatto. Un
  sinonimo con un solo alimento dà `inferred`; con più alimenti la riga resta `unresolved` con i
  candidati; la scelta della persona dà `confirmed`. Nessuna ricerca approssimata.
- **Il motore dei costi** converte tra dimensioni solo con una conversione registrata; senza,
  la riga resta «unità non convertibile» (`packages/domain/src/cost/engine.ts`).
- **I reparti** sono una mappa nel codice (`packages/domain/src/lists/departments.ts`), non un
  dato dell'alimento.
- **In arrivo**:
  - la PR #37 aggiunge `ingredients.season_months` (migrazione `0009_ingredient-season`);
  - il ramo `feat/allergies-solo-wheel` (#24) aggiunge `ingredients.allergens`,
    `ingredients.may_contain` e `avoided_ingredients` (migrazione `0009_allergies`).

  Hanno lo **stesso numero di migrazione**: chi entra per secondo deve rigenerare la sua come
  `0010`.

Dove il lettore di oggi sbaglia, su righe vere:

| Riga | Oggi | Problema |
|---|---|---|
| `aglio 10 g` | nome «aglio 10 g», quantità non indicata | la quantità dopo il nome non si legge |
| `1 testa d'aglio` | 1 pezzo di «testa d'aglio» | «testa» non è un'unità, e «testa d'aglio» non è un sinonimo |
| `sale e pepe q.b.` | un alimento «sale e pepe» | sono due alimenti |
| `il succo di mezzo limone` | nome intero, quantità non indicata | la parte («succo di») nasconde la quantità |
| `2 uova + 1 tuorlo` | 2 pezzi di «uova + 1 tuorlo» | sono due righe |
| `zuchine 300 g` | nessun abbinamento | refuso e quantità dopo il nome |

## 3. Il catalogo degli alimenti

### 3.1 Un alimento

| Campo | Esempio | Note |
|---|---|---|
| `key` | `aglio` | stabile, mai riusata |
| nome | aglio | singolare, minuscolo |
| **plurale** | — (aglio), uova (uovo) | nuovo: per scrivere «1 uovo», «2 uova» quando si scala |
| dimensione di base | conteggio | la quantità di riferimento per spesa e dispensa |
| **famiglia** (`parent_id`) | `aglio` → `ortaggi` | nuovo, vedi 3.2 |
| **reparto** | ortofrutta | nuovo come dato; oggi è nel codice |
| allergeni, «può contenere» | `[]`, `[]` | dal ramo di #24 |
| mesi di stagione | `[6,7,8,9]` o `null` | dalla PR #37 |
| **durata** | frigo 3–5 giorni dopo l'apertura | nuovo, vedi §7 |
| **base** | sì per sale e olio | nuovo, vedi §7 |
| **stato** | `approved`, `pending`, `merged` | nuovo, vedi 3.4 |
| **proprietario** | `null` = pubblico | nuovo, vedi 3.4 |
| **riferimenti esterni** | `{"wikidata": "Q…"}` | nuovo, solo per tracciare da dove viene un sinonimo |

### 3.2 Famiglie: un albero, non etichette

Mealie dà a ogni alimento un'**etichetta**, che fa sia da reparto del negozio sia da gruppo. Da
noi le due cose vanno separate, perché non coincidono: il salmone fresco sta al banco del pesce,
quello surgelato in surgelati, ma è sempre pesce.

- **Reparto**: dove si compra. Uno per alimento, con eccezione possibile sul prodotto
  (piselli surgelati o in scatola).
- **Famiglia**: cosa è. Un alimento può avere un genitore, e il genitore un altro genitore.

Esempio:

```text
latte
├── latte intero
├── latte parzialmente scremato
└── latte senza lattosio
pesce
├── salmone
├── tonno
└── acciughe
```

Regole:

- Una riga sul genitore accetta i figli: «200 ml di latte» si copre con latte intero o
  parzialmente scremato. È quello che il motore già sa fare con `acceptedIngredientIds`.
- Una riga sul figlio non accetta il genitore né i fratelli: «latte intero» non si copre con
  «latte parzialmente scremato».
- Nella dispensa si usa prima il lotto più preciso (spec §10.4).
- «Non mangio pesce» (#24) vale per tutta la famiglia.
- **Le alternative non sono famiglie**: latte e bevanda di soia non hanno un genitore comune
  (spec §9.3). Le sostituzioni restano scelte esplicite.
- Gli allergeni di un genitore valgono per tutti i figli. Un figlio non può averne meno del
  genitore; il seed lo controlla.

### 3.3 Da dove nasce la lista di base

Abbiamo controllato il 18/12/2026 le fonti candidate, leggendo le loro condizioni:

| Fonte | Licenza verificata | Cosa ci dà | Verdetto |
|---|---|---|---|
| **Lista nostra** (126 voci oggi) | nostra | nomi, sinonimi, conversioni con provenienza | **è la base** |
| **Wikidata** | **CC0**, pubblico dominio (pagina `Wikidata:Licensing`: tutti i dati strutturati sono CC0) | nomi italiani e «noto anche come» per migliaia di alimenti | **sì, come aiuto** per proporre sinonimi; ogni sinonimo lo rivediamo noi |
| **USDA FoodData Central** | **CC0** (pagina principale di fdc.nal.usda.gov: «public domain… CC0 1.0»; chiedono di citarli) | pesi delle porzioni («1 large egg = 50 g»), densità | **sì, come aiuto** per pesi e densità, con la provenienza su ogni conversione |
| **Reg. (UE) 1169/2011, allegato II** (EUR-Lex) | riuso consentito (Decisione 2011/833/UE; contenuti EUR-Lex in CC BY 4.0) | i 14 allergeni e le loro eccezioni | **sì**, è già la base di #24 |
| **Open Food Facts, tassonomie** (`ingredients.txt`, `allergens.txt`) | il database è **ODbL**, che è *share-alike*; i file delle tassonomie stanno in un repository **AGPL-3.0** e il loro README non indica una licenza dei dati | nomi in molte lingue, allergeni | **no come base**. La licenza non è chiara, e con l'ODbL il nostro catalogo diventerebbe un database derivato da pubblicare con la stessa licenza |
| **CREA, tabelle di composizione** (alimentinutrizione.it) | nessuna licenza di riuso trovata | nomi italiani, valori nutrizionali | **no**: senza licenza non si riusa |

Proposta:

1. **La base resta la lista nostra**, scritta e rivista a mano. Va portata da 126 a circa
   **400 alimenti**, quelli che servono davvero.
2. **Quali 400**: li sceglie la frequenza. Contiamo i nomi non riconosciuti nelle ricette salvate
   (solo i conteggi per nome, nessun dato personale) e aggiungiamo prima i più frequenti.
3. **Wikidata e USDA** sono solo aiuti: uno script, lanciato a mano fuori dal sito, propone sinonimi
   e pesi in un file. Noi li rivediamo e li copiamo nel seed con la provenienza. Il sito non chiama
   mai queste fonti.
4. **`docs/sources.md`** riceve una sezione «Alimenti e unità» con le tre fonti, la licenza,
   la data della verifica e il modo di citarle (AGENTS.md: nessuna fonte senza evidenza).

Open Food Facts resta la fonte dei **prodotti** per il codice a barre (#33), con l'attribuzione
ODbL già descritta in `docs/sources.md` per Open Prices. Il legame prodotto → alimento lo
scriviamo noi (§10).

### 3.4 Come cresce, e chi lo cambia

- **Il catalogo pubblico** lo cambia solo l'operatrice (oggi Bianca, principal `operator`): nuovi
  alimenti, sinonimi pubblici, conversioni, unioni.
- **Chi importa una ricetta** può, nella revisione:
  - scegliere un alimento esistente per una riga. Diventa un **sinonimo privato** suo (spec
    §9.6): la prossima volta, per chi l'ha scelto, «zuchine» è già zucchina;
  - lasciare la riga non riconosciuta. La ricetta si salva lo stesso; quella riga non entra nei
    costi, e le allergie la trattano come «da controllare»;
  - **proporre un alimento nuovo**, se Bianca lo vuole (domanda 3). Nasce `pending` e privato,
    vale subito nelle sue ricette, e diventa pubblico solo con l'ok dell'operatrice.
- **La coda «Nomi non riconosciuti»**, per l'operatrice: i nomi delle righe `unresolved`,
  raggruppati e contati, con due esempi ciascuno. È una query, non una tabella nuova.
- **La promozione dei sinonimi**: quando due persone diverse scelgono in privato lo stesso
  sinonimo per lo stesso alimento, il sinonimo compare nella coda come proposta pubblica. Non
  diventa mai pubblico da solo.

### 3.5 Unire i doppioni

Due alimenti che sono la stessa cosa («pomodorino» e «pomodoro ciliegino»):

1. **Trovarli**: la coda dell'operatrice mostra le coppie sospette, cioè stesso nome una volta
   tolto il plurale, un sinonimo in comune, o nomi molto simili.
2. **Unire = reindirizzare.** L'alimento tolto resta nel database con `status = merged` e
   `merged_into_id`. Chi legge segue il rimando. Così:
   - le revisioni delle ricette e i preventivi, che sono immutabili, non si riscrivono;
   - si può annullare finché il rimando c'è.
3. **Spostare** sinonimi, conversioni, abbinamenti ai prodotti, lotti della dispensa e cibi
   evitati (#24) verso l'alimento che resta, togliendo i doppioni.
   - Se le conversioni sono in conflitto (uno dice 150 g, l'altro 120 g), vince quella
     dell'alimento che resta. L'altra diventa `pending` per una revisione.
   - Se gli allergeni sono diversi, si **uniscono**: in caso di dubbio, se ne tengono di più.
4. **Scriverlo** nel registro (`audit`): chi, quando, cosa è finito dove.

Chi può unire: domanda 2.

## 4. Nomi: sinonimi e plurali

### 4.1 La chiave di confronto

Esiste già `normalizeIngredientName`: minuscole, apostrofi uniformi, via gli articoli. Si
aggiungono altri due passi, usati **solo per confrontare** (il testo originale resta com'è):

- una **seconda chiave senza accenti**, solo per la ricerca approssimata («pate» trova «paté»);
- **via le parole neutre**, che non cambiano l'alimento. Finiscono nella nota o nella taglia:
  - stato: maturo, fresco di giornata, a temperatura ambiente, freddo, tiepido;
  - taglio: tritato, a cubetti, a fettine, grattugiato, sbucciato;
  - taglia: piccolo, medio, grande;
  - marchi di qualità: DOP, IGP, bio, biologico.

Le **parole che cambiano l'alimento** invece non si tolgono mai:

| Parole | Esempi |
|---|---|
| secco / cotto | ceci secchi, ceci cotti |
| fresco / secco | lievito di birra fresco, lievito di birra secco |
| in scatola, sott'olio | tonno sott'olio |
| intero / scremato | latte intero |
| integrale, 00, 0 | farina 00, farina integrale |
| da montare / da cucina | panna da montare, panna da cucina |
| di cocco, di soia, di mandorla | latte di cocco, latte di soia |

La lista delle parole neutre è corta, scritta a mano e provata nel corpus (§9). Una parola
dubbia non entra.

### 4.2 Plurali

L'italiano ha regole, ma le eccezioni fanno danni: «pesca» fa «pesche», non «pesce».

- **Generati, poi rivisti.** Uno script propone il plurale con le regole:
  - -o → -i, -a → -e, -e → -i;
  - -ca → -che, -go → -ghi, -cia → -ce o -cie.

  L'operatrice lo approva o lo corregge, e solo allora diventa un sinonimo `plurale`.
- **Irregolari scritti a mano**: uovo/uova, carciofo/carciofi, bue/buoi; e i nomi senza
  singolare d'uso (spinaci, fagiolini).
- **Il plurale si salva sull'alimento**, per scrivere «1 uovo», «2 uova», «1,5 uova → 2 uova»
  quando si scala (spec §7.4).

### 4.3 Tipi di sinonimo

`ingredient_aliases` riceve due colonne:

- `kind`: `sinonimo` (olio evo), `plurale` (zucchine), `abbreviazione` (parmigiano), `regionale`
  (melanzana/petonciano), `refuso` (zuchine);
- `source`: `seed`, `operatore`, `utente`, `wikidata`.

Servono per la qualità (§9), non cambiano l'abbinamento.

I sinonimi che oggi cambiano l'alimento si tolgono e diventano altro. Due esempi nel seed:

- `succo di limone` → `limone`. Il succo è una **parte** dell'alimento (vedi 5.4): «2 cucchiai di
  succo di limone» non sono 2 limoni;
- `latte` → `latte intero`. Con le famiglie, «latte» diventa il genitore.

## 5. Unità

### 5.1 Il catalogo delle unità sta nel codice

Le unità sono poche e cambiano di rado. Il catalogo resta nel codice
(`packages/domain/src/units.ts`, nuovo), con i test, e cambia con una PR. Non serve una tabella:
nessuno aggiunge unità dal sito.

Per ogni unità: chiave, singolare, plurale, abbreviazioni e tipo.

| Tipo | Unità | Si converte |
|---|---|---|
| **misura** | mg, g, kg, ml, cl, dl, l | sempre, con un fattore esatto (dl → 100 ml) |
| **pezzo** | pezzo, e i pezzi propri di un alimento: spicchio, testa, foglia, costa, rametto, fetta, filetto, gambo, cespo | solo con una conversione dell'alimento |
| **cucina** | cucchiaio, cucchiaino, tazza, tazzina, bicchiere, mestolo, pizzico, noce, goccio, filo, manciata | cucchiaio e cucchiaino in generale; le altre solo per alimento |
| **confezione** | bustina, busta, barattolo, lattina, scatola, vasetto, panetto, dado, rotolo, confezione | solo con un peso scritto nella riga o un formato comune dell'alimento |
| **indefinita** | q.b., a piacere, «per friggere», «un po'» | mai |

Nel database l'enum `unit` resta com'è (g, ml, pezzo e le misure): sono le unità con cui si
compra e si conta. Le altre restano testo (`unit_text`), con chiavi prese dal catalogo.

### 5.2 Le conversioni, a livelli

Per arrivare dall'unità della riga alla dimensione di base dell'alimento si prova in ordine. Vince
il primo livello che risponde.

1. **Misura → misura, stessa dimensione**: esatta, sempre (1 kg = 1000 g).
2. **Conversione dell'alimento, con la taglia**: uovo medio 60 g; patata grande 300 g.
3. **Conversione dell'alimento, senza taglia**: spicchio d'aglio ≈ 0,1 teste ≈ 5 g;
   cucchiaio d'olio ≈ 10 ml.
4. **Densità dell'alimento**, da volume a massa o viceversa: olio ≈ 0,92 g/ml, farina in
   cucchiai ≈ 10 g l'uno.
5. **Conversione generale**, solo per cucchiaio (15 ml) e cucchiaino (5 ml), e solo verso un
   volume. Per un alimento che si misura a peso serve poi il livello 4.

Regole:

- **Al massimo due passaggi.** «2 spicchi» → 0,2 teste → 10 g va bene; tre passaggi no. Ogni
  passaggio lascia la sua provenienza, che il preventivo mostra («spicchio convertito con: stima
  editoriale, una testa ≈ 10 spicchi»).
- **Massa e volume non si mescolano** senza una densità registrata (spec §9.3).
- **Una conversione stimata resta stimata.** Il risultato è segnato «stima», e il budget lo tratta
  come le altre stime (spec §12.8).
- **Le conversioni di un alimento valgono per i suoi figli** quando il figlio non ne ha di sue:
  «latte intero» usa le densità di «latte».

### 5.3 Pezzi, spicchi, q.b., «un pizzico»

| Riga | Cosa diventa | Perché |
|---|---|---|
| `3 uova medie` | uovo, 3 pezzi, taglia media → ≈ 180 g con guscio | per la spesa conta il pezzo; il peso serve per sostituire con uova grandi |
| `2 spicchi d'aglio` | aglio, 2 spicchi → 0,2 teste → ≈ 10 g | l'aglio si compra a teste o a peso |
| `1 testa d'aglio` | aglio, 1 testa | «testa» è il pezzo dell'aglio |
| `Sale q.b.` | sale fino, `to_taste`, nessuna quantità | **mai zero** (spec §9.4) |
| `un pizzico di sale` | sale fino, 1 pizzico → ≈ 0,5 g, stima | il pizzico vale solo per le polveri che hanno una conversione: sale, pepe, zucchero, cannella, noce moscata |
| `un pizzico di prezzemolo` | prezzemolo, 1 pizzico, non convertibile | nessuna conversione: la quantità resta «1 pizzico» |
| `una noce di burro` | burro, 1 noce → ≈ 10 g, stima | conversione del burro |
| `un filo d'olio` | olio evo, 1 filo, non convertibile | troppo vago anche come stima; per la spesa basta sapere che serve olio |
| `1 bustina di lievito per dolci` | lievito per dolci, 1 bustina → 16 g | formato comune italiano, provenienza scritta |
| `1 barattolo di pelati` | pomodori pelati, 1 barattolo → 400 g, stima | formato comune; se la riga dice «da 800 g», vince la riga |
| `1 confezione di panna` | panna, 1 confezione, non convertibile | nessun formato comune affidabile |

Cosa resta sconosciuto, e come si vede:

- **Nessuna quantità** (`Olio per friggere`): `unspecified`. In lista c'è «olio di semi», senza
  numero.
- **q.b.**: `to_taste`. In lista c'è «controlla di avere: sale». Per comprarlo serve la conferma
  «una confezione basta» (spec §9.4).
- **Unità non convertibile**: la quantità resta nella sua unità («1 filo») e il requisito si
  segna «unità non convertibile», come fa già il motore.
- **Mai uno zero al posto di un dato che manca**: né nella quantità, né nel peso, né nel costo.

### 5.4 Parti di un alimento

«Il succo di mezzo limone», «la scorza grattugiata di 1 arancia», «2 tuorli».

- **Succo e scorza** sono una **parte**: l'alimento resta il limone, la quantità resta in
  limoni (0,5 pezzi), e la nota dice «succo». Per la spesa conta il limone intero.
- Quando la quantità è della parte («2 cucchiai di succo di limone»), serve una conversione
  dell'alimento: 1 limone ≈ 40 ml di succo, stima. Senza, la riga resta non convertibile.
- **Tuorlo e albume** restano alimenti a sé, come oggi: si comprano come uova. Ce lo dicono gli
  abbinamenti uovo → tuorlo e uovo → albume, che il motore usa già (`docs/decisions.md`,
  «Ingredienti generici»).

## 6. Abbinare una riga

Dalla riga si arriva ad alimento, unità e quantità in sei passi. Sono tutti funzioni pure in
`packages/domain`, quindi niente database, React o rete. Il catalogo arriva come istantanea in
memoria (qualche migliaio di sinonimi).

### 6.1 Leggere

Si parte da `parseIngredientLine`, con queste aggiunte:

- **la quantità dopo il nome**: `aglio 10 g`, `zuchine 300 g`, `farina 00 – 200 g`;
- **le unità del catalogo**, comprese quelle che oggi mancano, come «testa» e «filetto»;
- **due alimenti in una riga** solo quando entrambi i pezzi sono alimenti noti: `sale e pepe
  q.b.` diventa due righe. Lo stesso per «+» (`2 uova + 1 tuorlo`). «Sale e pepe» si divide,
  «pasta e fagioli» no;
- **le parti**: `il succo di`, `la scorza di`;
- **lo scopo**: «per friggere», «per la spianatoia», «per spennellare» va nella nota;
- **la seconda quantità tra parentesi** (`500 g di patate (circa 4 medie)`) va nella nota, ma si
  confronta con la conversione: se dicono cose molto diverse, è un segnale da mostrare.

### 6.2 Cercare per sinonimo

Si cerca la chiave del nome (4.1) tra i sinonimi approvati: quelli pubblici e quelli privati
della persona (filtrati per lei, come ogni dato privato).

### 6.3 Varianti a regola

Se il sinonimo non c'è, si provano in ordine:

1. il plurale o il singolare;
2. il nome senza le parole neutre;
3. il nome senza le code di provenienza: «di Sorrento», «San Marzano», «di Tropea». Si tolgono
   solo se ciò che resta è un alimento noto;
4. **il genitore**: «pomodori cuore di bue» → «pomodoro», se «cuore di bue» non è un alimento.
   È un abbinamento **generico**, e si vede come tale.

### 6.4 Ricerca approssimata

Solo se le regole non trovano niente. Somiglianza tra trigrammi e distanza di modifica sulle due
chiavi, con e senza accenti. Al massimo tre candidati, sopra una soglia minima. La ricerca
**propone e basta**: non abbina mai da sola (spec §9.6).

### 6.5 Fiducia

La fiducia è un livello, non una percentuale (spec §8.4). Il punteggio numerico serve solo a
ordinare i candidati.

| Livello | Quando | Stato della riga | Si chiede? |
|---|---|---|---|
| **certa** | l'ha scelto una persona | `confirmed` | no |
| **alta** | un solo alimento per sinonimo esatto o per variante a regola (1–3 di 6.3) | `inferred` | no |
| **media** | il genitore (6.3, passo 4), o un candidato approssimato | `unresolved`, con il candidato già selezionato | sì, un tocco |
| **nessuna** | più alimenti per lo stesso sinonimo, o nessun candidato | `unresolved` | sì, se ci sono candidati |

Le soglie si fissano col corpus (§9), non a occhio.

Due regole in più, che vincono sulla tabella:

- **Allergeni**: se le parole della riga indicano un allergene (la funzione di #24,
  `allergensInName`) e l'alimento trovato non ce l'ha, la riga scende a **media**.
  Esempio: «burro di arachidi» non deve diventare «burro».
- **Le righe che non contano** non chiedono mai: acqua, e le righe opzionali finché non si
  attivano.

### 6.6 Unità e quantità

- L'unità si prende dal catalogo. Un'unità di pezzo che non appartiene all'alimento
  («1 spicchio di burro») resta testo e non si converte.
- La quantità resta quella letta (min e max). **Non si salva la quantità convertita**: si
  calcola quando serve con le conversioni del momento. Così una conversione corretta vale
  subito per tutte le ricette. Il preventivo conserva comunque ciò che ha usato (spec §12.11).
- Sulla riga si salvano solo il **metodo** (`alias`, `regola`, `genitore`, `approssimata`,
  `persona`) e la **versione** dell'abbinatore, per poter rifare i conti e misurare.

### 6.7 Quando chiedere

Nella revisione dell'import (spec §8.5) e nel modulo della ricetta:

- **in cima**, le righe da confermare, con il candidato già scelto: un tocco per confermare,
  uno per cambiare;
- **le altre** si possono aprire, ma non si chiedono;
- **si può salvare** con righe in sospeso: la ricetta funziona, solo quelle righe restano fuori
  da costi e lista, e le allergie dicono «da controllare»;
- **la scelta** diventa un sinonimo privato (3.4), quindi la stessa domanda non torna.

### 6.8 Quando il catalogo migliora

Quando arrivano sinonimi o alimenti nuovi, un job rifà l'abbinamento delle righe `unresolved` e
`inferred` delle ricette salvate. Non tocca mai le `confirmed`.

Cambia solo l'abbinamento, non il testo: il testo della revisione resta immutabile. Domanda 10.

## 7. Attributi per gli altri algoritmi

| Attributo | Forma | Sconosciuto | Chi lo usa |
|---|---|---|---|
| **Allergeni** (14 UE) | `allergens allergen[]`, `may_contain allergen[]` | `allergens = null`: «da controllare», mai «senza» | #24, stanze, ruota |
| **Stagione** | `season_months int[]`, mesi in Italia | `null`: neutro nel punteggio | consigli del giorno (#37) |
| **Reparto** | `department`, l'enum di oggi | `altro` | lista (#34, #40), basi (#33) |
| **Durata** | `shelf_life jsonb`, vedi sotto | assente: nessun suggerimento | dispensa (#30, #33) |
| **Base** | `is_staple boolean` | `false` | dispensa (#33), filtro «ingredienti in più» |
| **Dieta** | dalla famiglia: carne e pesce non sono vegetariani; latte, uova e miele non sono vegani | non dedotta: «da controllare» | filtri, stanze |
| **Dimensione di base** | c'è già | `null`: la riga non si somma | motore |

### 7.1 Allergeni

- La lista e le eccezioni vengono dall'allegato II del Reg. (UE) 1169/2011 (§3.3).
- Si scrivono sull'alimento e si rivedono. Un genitore passa i suoi ai figli.
- `null` vuol dire «non rivisto», non «nessuno».
- **Una cosa da correggere in #24**: la chiave `lattosio` mescola due cose diverse.
  - L'allergene UE è «latte e prodotti a base di latte (incluso lattosio)».
  - Chi è allergico alle proteine del latte non può bere latte senza lattosio. Nel ramo di #24,
    invece, una riga con «senza lattosio» non conta come latte.
  - Proposta: chiamarlo «latte e derivati», tenere «senza lattosio» dentro l'allergene, e
    aggiungere l'intolleranza al lattosio come preferenza a parte. Domanda 5.

### 7.2 Stagione

- Mesi interi, Italia, prudenti, come nella PR #37.
- Solo frutta, verdura e qualche pesce. Il resto rimane `null`.
- Nessuna fonte esterna per ora: è una tabella nostra, scritta in `docs/decisions.md`.

### 7.3 Reparto

- La mappa di `departments.ts` passa nel seed (`department` su ogni alimento). Il codice la
  legge dal database.
- Un prodotto può avere il suo reparto, che vince su quello dell'alimento.
- I reparti sono i sei di oggi; se ne servono altri, domanda 6.

### 7.4 Durata

```json
{ "frigo": { "chiuso": null, "aperto": [3, 5] }, "dispensa": { "chiuso": [180, 365] }, "freezer": null }
```

- Giorni minimi e massimi per luogo e stato.
- Serve **solo a proporre** una data di scadenza quando si aggiunge un lotto senza data. La
  persona la vede e la conferma.
- **Non è un giudizio di sicurezza** (spec §10.2): non nasconde e non butta niente.
- La data stampata su un prodotto vince sempre.
- Fonte: una tabella nostra, prudente. FoodKeeper (USDA) è un candidato, ma la sua licenza non
  l'abbiamo ancora verificata. Domanda 8.

### 7.5 Base

- Sale, pepe, olio, aceto, zucchero, farina e acqua: la lista esatta la decide Bianca
  (domanda 7).
- **Cosa fa**:
  - compare nell'aggiunta rapida della dispensa (spec §10.3);
  - nel filtro «al massimo N ingredienti in più» si conta a parte: «+2, più le basi».
- **Cosa non fa**: non si presume di averla e non costa zero (spec §10.3).
- Solo l'acqua del rubinetto è esclusa dal prezzo, come già oggi.

## 8. Esempi completi

| Riga | Alimento | Quantità e unità | In base | Fiducia |
|---|---|---|---|---|
| `2 spicchi d'aglio` | aglio | 2 spicchi | 0,2 teste (stima) | alta |
| `aglio 10 g` | aglio | 10 g | 0,2 teste (stima, testa ≈ 50 g) | alta |
| `1 testa d'aglio` | aglio | 1 testa | 1 testa | alta |
| `3 uova medie` | uovo | 3 pezzi, taglia media | 3 pezzi | alta |
| `Sale q.b.` | sale fino | q.b. | — | alta |
| `un pizzico di noce moscata` | noce moscata (non è frutta a guscio) | 1 pizzico | ≈ 0,3 g (stima) | alta |
| `il succo di mezzo limone` | limone, parte «succo» | 0,5 pezzi | 0,5 pezzi | alta |
| `200 ml di latte di cocco` | latte di cocco (non è latte) | 200 ml | 200 ml | alta |
| `pomodori cuore di bue` | pomodoro (generico) | — | — | media: si chiede |
| `zuchine 300 g` | zucchina, proposta | 300 g | 1,5 pezzi (stima) | media: si chiede |
| `2 filetti di orata` | orata | 2 filetti | non convertibile | alta |
| `panna 200 ml` | panna da cucina o panna fresca? | 200 ml | 200 ml | nessuna: si chiede |

Le prime tre righe, in una lista della stessa settimana, fanno **1,4 teste d'aglio**: per la
spesa si compra il formato che copre 1,4 teste. È il caso della issue.

## 9. Misurare la qualità

### 9.1 Il corpus

Un file `packages/domain/test/corpus/righe.it.json` con **almeno 400 righe italiane
sintetiche**, scritte da noi nello stile delle ricette vere. Non sono copiate da nessun sito.

Per ogni riga, il risultato atteso:

- l'alimento (o «nessuno»);
- unità, minimo e massimo;
- nota e opzionale;
- se va chiesta conferma.

Quote per tipo, perché i casi facili non nascondano quelli difficili:

| Tipo | Righe | Esempi |
|---|---|---|
| misure | 60 | `1,5 kg di patate`, `farina 00 – 200 g` |
| pezzi e taglie | 50 | `3 uova medie`, `1 testa d'aglio` |
| unità di cucina | 50 | `2 cucchiai d'olio`, `un filo d'olio` |
| q.b. e pizzichi | 30 | `pepe q.b.`, `un pizzico di sale` |
| intervalli | 20 | `3-4 foglie di basilico` |
| confezioni | 30 | `1 rotolo di pasta sfoglia`, `1 barattolo da 400 g di ceci` |
| righe doppie e parti | 30 | `sale e pepe`, `2 uova + 1 tuorlo`, `la scorza di 1 arancia` |
| refusi e regionali | 30 | `zuchine`, `melanzane perline` |
| **trappole** | 60 | pesche/pesce, noce di burro/noci, latte di cocco, farina di mandorle, burro di arachidi, ceci secchi/cotti, panna da montare/da cucina, «olio per friggere» |
| non alimenti | 40 | titoli di sezione, «Per la crema:», righe vuote |

### 9.2 I numeri

| Misura | Obiettivo | Cosa vuol dire |
|---|---|---|
| **Precisione degli abbinamenti automatici** | **≥ 99%** | tra le righe abbinate senza chiedere, quelle giuste. Un errore qui è il caso grave: un allergene perso, una spesa sbagliata |
| **Righe abbinate senza chiedere** | **≥ 85%** | quante righe non disturbano la persona |
| **Domande** | **≤ 15%** delle righe | l'altra faccia della riga sopra |
| Quantità e unità giuste | ≥ 97% | su tutte le righe |
| **Trappole allergeni** | **0 errori** | blocca: il test fallisce |
| **q.b. o quantità mancante diventata zero** | **0** | blocca |

- Il test del corpus gira con `pnpm test`. Stampa i numeri per tipo e fallisce sotto gli
  obiettivi.
- Ogni errore trovato in uso diventa una riga nuova del corpus, scritta da noi.
- Sulle ricette salvate (dati veri) si misura solo la **copertura**, cioè quante righe sono
  abbinate e con quale metodo, come numeri aggregati. Non c'è una risposta giusta da confrontare,
  e nessuna riga vera entra nel corpus.

## 10. Migrazione

Ogni passo è una PR con i suoi test. Nessun passo toglie colonne. Ogni migrazione aggiunge solo
colonne che possono essere `null` o hanno un default, così il ritorno automatico alla versione
precedente funziona (`docs/deploy.md`).

| Passo | Cosa | Tabelle |
|---|---|---|
| 0 | Mettere in fila le due `0009` (#37 e #24) | — |
| 1 | Colonne nuove sugli alimenti: `plural_name`, `parent_id`, `department`, `is_staple`, `shelf_life`, `status` (default `approved`), `owner_principal_id`, `merged_into_id`, `external_refs` | `ingredients` |
| 1 | `kind` e `source` sui sinonimi | `ingredient_aliases` |
| 1 | `size` (taglia) sulle conversioni, nella chiave unica | `unit_conversions` |
| 1 | `match_method`, `matcher_version` | `recipe_ingredients` |
| 2 | Reparti dal codice al seed; `departmentOf` legge il database, con la mappa come riserva per un rilascio, poi la mappa sparisce | seed, `lists/departments.ts` |
| 3 | Catalogo delle unità in `packages/domain/src/units.ts`; il lettore lo usa | codice |
| 4 | Il corpus, prima dell'abbinatore, con i numeri di oggi come punto di partenza | test |
| 5 | L'abbinatore puro in `packages/domain`; `resolve.ts` lo chiama | codice |
| 6 | Il catalogo da 126 a circa 400 alimenti; famiglie; plurali; conversioni (uovo compreso) | seed |
| 7 | Il job che rifà gli abbinamenti non confermati. Prima un giro di prova che conta soltanto | job |
| 8 | Coda dell'operatrice: nomi non riconosciuti, sinonimi proposti, doppioni, unione | API, web |

Le tabelle dei prodotti (`products`, `product_matches`) non cambiano. Più avanti un prodotto
potrà avere il suo reparto (§7.3).

Il seed di produzione aggiorna gli alimenti per `key`, come oggi. Non cancella mai un alimento
usato: al massimo lo unisce (3.5).

## 11. Cosa cambia per le altre issue

- **#24, allergie e cibi che non mangi**
  - Gli allergeni stanno sull'alimento e passano ai figli.
  - «Non mangio pesce» copre tutta la famiglia.
  - Meno righe non riconosciute vuol dire meno ricette «da controllare».
  - Correzione proposta su `lattosio` (7.1).
  - La regola di 6.5 impedisce che «burro di arachidi» diventi «burro».
- **#30, «Da ricomprare»**
  - La soglia «da tenere sempre» si scrive nella dimensione di base dell'alimento (2 teste
    d'aglio, 500 ml d'olio), così si confronta con quello che le ricette consumano in spicchi e
    cucchiai.
  - La durata (7.4) propone la scadenza.
  - Una quantità ignota resta ignota: il promemoria parte quando la segni finita.
- **#33, dispensa**
  - Le basi si ordinano per reparto e per base (`is_staple`).
  - L'inserimento guidato cerca tra alimenti, plurali e sinonimi.
  - Il codice a barre porta al prodotto Open Food Facts (attribuzione ODbL). Dal prodotto si
    arriva all'alimento con `product_matches`; la categoria Open Food Facts serve solo a
    proporre l'alimento, e la persona conferma.
  - La quantità netta del prodotto diventa la quantità del lotto.
- **#34, lista guidata**
  - Due righe si sommano se hanno lo stesso alimento (o un genitore che accetta l'altro) e unità
    convertibili. È la regola di Mealie, più le famiglie.
  - Si raggruppa per reparto.
  - I q.b. compaiono come «controlla di avere».
  - Le righe non convertibili restano separate, con il loro testo.
- **#40, dalla settimana alla spesa**
  - Riceve fabbisogni nella dimensione di base, ognuno con la sua catena di conversioni e la sua
    fiducia.
  - Il contratto fra i due documenti è una funzione:
    `toBase(alimento, quantità, unità) → { valore, unità, passaggi, stima } | null`.
  - `null` vuol dire «non so», e `spesa.md` lo tratta come tale.

## 12. Fuori da questo documento

- Valori nutrizionali e calorie.
- Altre lingue oltre all'italiano.
- Un modello di linguaggio per leggere le righe: regole e corpus bastano per l'italiano delle
  ricette di casa, e si possono provare.
- Prezzi e scelta dei prodotti: sono in #40.

## 13. Domande per Bianca

1. **La lista di base.** Va bene partire dalla nostra lista (da 126 a circa 400 alimenti, scelti
   per frequenza)? Wikidata (CC0) aiuterebbe con i sinonimi e USDA (CC0) con pesi e densità.
   Open Food Facts resterebbe fuori come base per la licenza *share-alike*, e solo per i
   prodotti.
2. **Unire i doppioni.** Solo tu come operatrice, o anche ogni persona per i propri alimenti
   privati?
3. **Alimenti nuovi dagli utenti.** Chi importa può proporre un alimento nuovo (privato, in
   attesa del tuo ok)? Oppure sceglie solo tra quelli esistenti, o lascia la riga non
   riconosciuta?
4. **Ricerca approssimata.** Sempre con una conferma, anche per un refuso evidente come
   «zuchine»? Proposta: sì, con il candidato già scelto e un tocco solo.
5. **Latte e lattosio.** Rinominiamo l'allergene «lattosio» in «latte e derivati», contiamo il
   latte senza lattosio come latte, e mettiamo l'intolleranza al lattosio come voce a parte?
6. **Reparti.** Bastano i sei di oggi (ortofrutta, carne e pesce, latticini e uova, dispensa,
   surgelati, altro)? Oppure ne vuoi altri, come pane, bevande o spezie? E vuoi poterli ordinare
   come nel tuo supermercato?
7. **Basi.** Quali sono? Proposta: sale, pepe, olio extravergine, olio di semi, aceto, zucchero,
   farina 00, acqua.
8. **Durate.** Va bene una tabella prudente scritta da noi, usata solo per proporre una data che
   confermi tu?
9. **L'uovo.** Uovo medio = 60 g con il guscio, circa 50 g senza? Per la spesa conta il pezzo.
10. **Ricette già salvate.** Quando il catalogo migliora, possiamo aggiornare da soli gli
    abbinamenti non confermati (mai quelli confermati) senza creare una revisione nuova?
11. **Obiettivi di qualità.** Vanno bene il 99% di precisione sugli abbinamenti automatici e
    l'85% di righe senza domande?
