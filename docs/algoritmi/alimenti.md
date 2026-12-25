# Alimenti e unità

Progetto, non codice. Risponde alla issue #38. Le domande aperte sono state decise il 18/12/2026
su delega della proprietaria: sono in fondo, al §13, e si possono cambiare.

La spesa, il frigo, il codice a barre, le allergie e la stagione lavorano sugli **alimenti**,
non sul testo delle righe. Se «2 spicchi d'aglio», «aglio 10 g» e «1 testa d'aglio» non
diventano lo stesso alimento con unità convertibili, la lista non somma, la dispensa non
scala e il prezzo non si trova. Questo documento decide come ci arriviamo.

Riferimenti: spec §7.4 (resa), §8.4 (stati e fiducia), §9 (normalizzazione), §10 (dispensa),
§12 (costi), §19.3 (tabelle).

**Una regola sopra tutte**: le allergie. Nessuna scelta di questo documento (sinonimi, regole,
famiglie, unioni, conferme) può far sparire un allergene da una riga. Le regole sono al §7.1.

## 1. Parole

| Parola | Cosa vuol dire qui | Dove sta oggi |
|---|---|---|
| **Riga** | Il testo di una ricetta: «250 g di pomodorini datterini, lavati» | `recipe_ingredients` |
| **Alimento** | Una cosa da mangiare, senza marca: «pomodoro datterino» | `ingredients` |
| **Unità** | Come si misura: g, ml, pezzo, spicchio, cucchiaio, q.b. | enum `unit` + il catalogo `packages/domain/src/units.ts` (passo 4) |
| **Conversione** | Il passaggio da un'unità all'altra, con la sua provenienza | `unit_conversions` |
| **Prodotto** | Una confezione vera in un negozio, con il suo codice a barre | `products`, `product_matches` |

Le tabelle restano con i nomi inglesi di oggi: nel testo diciamo «alimento», nel codice resta
`ingredient`. Rinominare non porterebbe niente e romperebbe tutto.

## 2. Cosa c'è già

Il documento parte da `main` (ddc2f5a), non da zero.

- **126 alimenti** con sinonimi in `packages/db/seed-data/ingredients.json`, ciascuno con una
  dimensione di base (massa, volume o conteggio).
- **24 conversioni** scritte a mano in `seed-data/unit-conversions.json`, ognuna con la sua
  provenienza: cucchiaio d'olio 10 ml, cucchiaio di latte 15 ml, spicchio d'aglio 0,1 teste,
  patata 200 g. L'uovo non c'è.
- **Il seed dei sinonimi** (`seedIngredients` in `packages/db/src/seed/catalog.ts`) li inserisce
  e basta: un sinonimo tolto dal file resta nel database di produzione.
- **Il lettore di righe** `packages/domain/src/ingredient-line.ts`: virgola decimale,
  frazioni, ½, intervalli, «q.b.», «facoltativo», 35 unità culinarie e la confezione con
  peso («1 bustina di lievito (16 g)» diventa 16 g).
- **L'abbinamento** in `packages/db/src/recipes/resolve.ts`: solo per sinonimo esatto. Un
  sinonimo con un solo alimento dà `inferred`; con più alimenti la riga resta `unresolved` con i
  candidati; la scelta della persona dà `confirmed`. Nessuna ricerca approssimata.
- **Il motore dei costi** converte tra dimensioni solo con una conversione registrata, nei due
  sensi; senza, la riga resta «unità non convertibile» (`packages/domain/src/cost/engine.ts`).
- **I reparti** sono una mappa nel codice (`packages/domain/src/lists/departments.ts`), non un
  dato dell'alimento.
- **Uova, tuorli e albumi**: oggi sono legati solo dai **prodotti** dimostrativi
  (`packages/db/src/seed/demo.ts`: la confezione «6 uova» copre uovo, tuorlo e albume). Dal 22/12/2026
  c'è anche il legame «si compra come» (§5.4), che dal 24/12/2026 vale anche per la spesa e la dispensa.
- **In arrivo**, tre PR aperte con una migrazione numero **0009**:
  - PR #37: `0009_ingredient-season` (`ingredients.season_months`);
  - PR #46: `0009_allergies` (`ingredients.allergens`, `ingredients.may_contain`,
    `avoided_ingredients`, e la funzione `allergensInName` che riconosce gli allergeni dalle
    parole di una riga);
  - PR #48: `0009_provider-mapping-code`.

  Solo una può restare 0009. Le altre vanno **rigenerate** dopo il rebase (`pnpm db:generate`),
  non rinominate: drizzle tiene il numero anche in `meta/_journal.json` e nello snapshot.

### Dove il lettore di oggi sbaglia

| Riga | Oggi | Problema |
|---|---|---|
| `aglio 10 g` | nome «aglio 10 g», quantità non indicata | la quantità dopo il nome non si legge |
| `zuchine 300 g` | nessun abbinamento | refuso, e quantità dopo il nome |
| `1 testa d'aglio` | 1 pezzo di «testa d'aglio» | «testa» non è un'unità, e «testa d'aglio» non è un sinonimo |
| `sale e pepe q.b.` | un alimento «sale e pepe» | sono due alimenti |
| `2 uova + 1 tuorlo` | 2 pezzi di «uova + 1 tuorlo» | sono due righe |
| `il succo di mezzo limone` | nome intero, quantità non indicata | la parte («succo di») nasconde la quantità |
| `un cucchiaio raso di zucchero` | il cucchiaio si perde | «raso», «colmo», «abbondante», «scarso» vanno nella nota |
| `1 cucchiaio e mezzo di olio` | il cucchiaio si perde | «e mezzo» dopo l'unità non si legge |
| `un uovo e mezzo` | 1 pezzo di «uovo e mezzo» | «e mezzo» dopo il nome non si legge |
| `2/3 uova` | 0,67 uova | con un alimento che si conta è un intervallo, da 2 a 3 |
| `1 noce di cocco` | 1 «noce» di cocco | «noce» qui è l'alimento, non l'unità |
| `2 filetti di acciuga` | oggi va, perché «filetti di acciuga» è un sinonimo | aggiungendo l'unità «filetto» si rompe: resta «acciuga», che non è un sinonimo |

Tutte queste righe entrano nel corpus (§9).

## 3. Il catalogo degli alimenti

### 3.1 Un alimento

| Campo | Esempio | Note |
|---|---|---|
| `key` | `aglio` | stabile, mai riusata |
| nome | aglio | singolare, minuscolo |
| **plurale** | uova (per uovo) | nuovo: per scrivere «1 uovo», «2 uova» quando si scala |
| dimensione di base | conteggio | la quantità di riferimento per spesa e dispensa |
| **famiglia** (`parent_id`) | `latte-intero` → `latte` | nuovo, vedi 3.2 |
| **varietà dichiarate** | per pomodoro: cuore di bue, ramato, San Marzano | nuovo, vedi 6.3 |
| **reparto** | ortofrutta | nuovo come dato; oggi è nel codice |
| allergeni, «può contenere» | `[]`, `[]` | dalla PR #46 |
| **vegetariano, vegano** | sì / no / non rivisto | nuovo, vedi 7.6 |
| mesi di stagione | `[6,7,8,9]` o vuoto | dalla PR #37 |
| **durata** | in frigo 3–5 giorni dopo l'apertura | nuovo, vedi 7.4 |
| **base** | sì per sale e olio | nuovo, vedi 7.5 |
| **stato** | approvato, in attesa, unito | nuovo, vedi 3.4 e 3.6 |
| **proprietario** | nessuno = pubblico | nuovo, vedi 3.4 |
| **riferimenti esterni** | Wikidata `Q…` | nuovo, solo per sapere da dove viene un sinonimo |

### 3.2 Famiglie: un albero, non etichette

Mealie dà a ogni alimento un'**etichetta**, che fa sia da reparto del negozio sia da gruppo. Da
noi le due cose restano separate, perché non coincidono: il salmone fresco sta al banco del
pesce, quello surgelato nei surgelati, ma è sempre pesce.

- **Reparto**: dove si compra. Uno per alimento; un prodotto può avere il suo (piselli surgelati
  o in scatola).
- **Famiglia**: cosa è. Un alimento può avere un genitore, e il genitore un altro genitore.

```text
latte
├── latte intero
├── latte parzialmente scremato
└── latte senza lattosio
farina
├── farina 00
├── farina 0
└── farina di mandorle     (famiglia sì, ma NON copre «farina»: ha la frutta a guscio)
```

Regole:

- **Una riga sul genitore accetta i figli accettati**: «200 ml di latte» si copre con latte
  intero o parzialmente scremato. È quello che il motore già sa fare con `acceptedIngredientIds`.
- **Un figlio è accettato dal genitore solo se non ha allergeni in più**, né certi né «può
  contenere». La farina di mandorle sta nella famiglia «farina» (serve a «non mangio...» e ai
  raggruppamenti), ma non copre una riga «farina». Lo stesso per il gianduia rispetto al
  cioccolato. Il seed lo controlla e segna da solo i figli non accettati; un controllo nei test
  impedisce di cambiarlo a mano.
- Una riga sul figlio non accetta il genitore né i fratelli: «latte intero» non si copre con
  «latte parzialmente scremato».
- **Dispensa** (spec §10.4): un lotto copre un requisito solo se l'alimento è lo stesso o un figlio
  accettato. Si usa prima il lotto più preciso.
- **«Non mangio pesce»** (#24) vale per tutta la famiglia, figli accettati e no.
- **Le alternative non sono famiglie**: latte e bevanda di soia non hanno un genitore comune
  (spec §9.3). Le sostituzioni restano scelte esplicite, tranne le poche scritte nel catalogo per
  quando un negozio non ha l'alimento (§5.5).

### 3.3 Da dove nasce la lista di base

Le fonti candidate, con le loro condizioni lette il 18/12/2026:

| Fonte | Cosa dicono le condizioni | Cosa ci dà | Verdetto |
|---|---|---|---|
| **Lista nostra** (126 voci oggi) | nostra | nomi, sinonimi, conversioni con provenienza | **è la base** |
| **Wikidata** | **CC0**, pubblico dominio: lo dice `Wikidata:Licensing` per i dati, compresi i **lessemi** (le forme delle parole, plurali compresi) | nomi italiani, «noto anche come», plurali | **sì, come aiuto** per proporre sinonimi e plurali, che rivediamo noi |
| **USDA FoodData Central** | **CC0** (fdc.nal.usda.gov); chiedono di citarli come fonte | pesi delle porzioni, densità | **sì, come aiuto** per pesi e densità; la provenienza va su ogni conversione |
| **USDA FSIS FoodKeeper** (catalog.data.gov) | opera del governo federale USA, quindi pubblico dominio negli USA (17 U.S.C. §105); il catalogo non indica altre licenze | quanto dura un alimento in frigo, dispensa e freezer | **sì, come aiuto** per le durate. Sono consigli americani: li adattiamo e li rendiamo più prudenti |
| **Reg. (UE) 1169/2011, allegato II** (EUR-Lex) | riuso consentito (Decisione 2011/833/UE); i contenuti EUR-Lex sono **CC BY 4.0**: citare la fonte e dire cosa abbiamo cambiato | i 14 allergeni e le loro eccezioni | **sì**, è già la base della PR #46 |
| **CREA, tabelle di composizione** (alimentinutrizione.it) | le note del sito: dati e testi «non possono essere copiati… senza una chiara indicazione della fonte originale». Quindi si possono riprendere citando la fonte; c'è anche il principio dei dati aperti per default della PA (art. 52, c. 2, D.Lgs. 82/2005). Non dicono niente sulle opere derivate | nomi italiani, pensati per la nutrizione («Bufalo, solo tessuto muscolare, crudo») | **non per ora** (decisione 1): le condizioni non parlano di opere derivate, e Wikidata copre già i nomi |
| **Open Food Facts, tassonomie** (`ingredients.txt`, `allergens.txt`) | il database è **ODbL**, *share-alike*: un database derivato e usato in pubblico va ripubblicato con la stessa licenza. I file delle tassonomie stanno in un repository **AGPL-3.0**, e il loro README non indica una licenza dei dati | nomi in molte lingue, allergeni | **no come base**: il nostro catalogo è un database pubblico, e diventerebbe un derivato ODbL |

Decisione 1:

1. **La base resta la lista nostra**, scritta e rivista a mano. Va portata da 126 a circa
   **400 alimenti**, quelli che servono davvero.
2. **Quali 400**: li sceglie la frequenza nelle ricette salvate, che sono dati veri. **I conteggi
   li lancia Bianca**, con uno script che produce solo nomi e numeri. Agli agenti arriva quella
   lista, dopo che Bianca l'ha guardata.
3. **Wikidata, USDA e FoodKeeper** sono solo aiuti: uno script, lanciato a
   mano fuori dal sito, propone sinonimi, plurali, pesi e durate in un file. Noi li rivediamo e
   li copiamo nel seed con la provenienza. Il sito non chiama mai queste fonti.
4. **`docs/sources.md`** riceve una sezione «Alimenti e unità» con le fonti usate, la licenza,
   la data della verifica e il modo di citarle (AGENTS.md: nessuna fonte senza evidenza).

Open Food Facts resta la fonte dei **prodotti** per il codice a barre (#33). Vale la stessa
lettura dell'ODbL già scritta in `docs/sources.md` (sezione Open Prices, «Licenza e come la
rispettiamo»): un risultato mostrato con l'attribuzione è un «Produced Work», mentre il database
dei prodotti non va mescolato con dati non liberi. Il legame prodotto → alimento lo scriviamo
noi (§11).

### 3.4 Come cresce, e chi lo cambia

- **Il catalogo pubblico** lo cambia solo l'operatrice (oggi Bianca, principal `operator`): nuovi
  alimenti, sinonimi pubblici, conversioni, unioni.
- **Le ricette pubbliche usano solo alimenti pubblici e approvati.** Gli import salvati sono
  pubblici (AGENTS.md), quindi una loro riga non può puntare a un alimento privato o in attesa.
- **Chi importa o scrive una ricetta**, nella revisione:
  - **sceglie un alimento esistente per una riga**. La scelta vale per quella riga. Diventa anche
    un **sinonimo privato** suo, così la prossima volta «zuchine» per chi l'ha scelto è già
    zucchina. Eccezione: dopo un avviso sugli allergeni (6.5) non si impara niente;
  - **lascia la riga non riconosciuta**. La ricetta si salva lo stesso. Quella riga non entra nei
    costi, e per le allergie la ricetta è «da controllare»;
  - **propone un alimento nuovo** (decisione 3). Nasce in attesa e privato, e
    vale subito nelle ricette **private** di chi l'ha proposto. Diventa pubblico solo con l'ok
    dell'operatrice.
- **Chi guarda la ricetta pubblica di un altro** e corregge un abbinamento: la correzione vale
  **solo per sé** (nei suoi costi e nelle sue liste), salvata a parte, senza toccare la ricetta.
  Diventa anche una **proposta** nella coda dell'operatrice. La mappatura pubblica non cambia mai
  da sola (spec §9.6). Decisione 13.
  **Ambito del passo 9a**: identità nei calcoli di preventivi/liste e valutazioni economiche
  e dispensa della ricerca. Dettaglio, controlli dietetici (allergeni, dieta, cibi evitati) e
  caratteristiche per classificare/ordinare i consigli leggono ancora la riga pubblica.
  Le valutazioni economiche condivise dai consigli possono invece riflettere la correzione.
  Correggere i conti non certifica la compatibilità alimentare. Il rifiuto dell'operatrice
  lascia attiva la scelta personale; il DELETE la rimuove; l'accettazione aggiorna la riga per
  tutti. **deciso su delega della proprietaria, 21/12/2026, si può cambiare**.
- **La coda «Nomi non riconosciuti»**, per l'operatrice: i nomi delle righe non riconosciute,
  raggruppati e contati **solo sulle ricette pubbliche pronte**. Anche gli esempi vengono solo da queste ricette. È una
  query, non una tabella nuova.
- **La promozione dei sinonimi**: quando due persone diverse scelgono in privato lo stesso
  sinonimo per lo stesso alimento, il sinonimo compare nella coda come proposta pubblica. Non
  diventa mai pubblico da solo. L'operatrice lo approva o lo **scarta**: lo scarto vale per la coppia
  nome + alimento, si può annullare e non tocca i sinonimi privati.

### 3.5 Il seed dei sinonimi

Oggi il seed aggiunge e non toglie mai. Per poter correggere un sinonimo sbagliato:

- ogni sinonimo pubblico ha una **provenienza**: `seed`, `operatore`, `utente`, `wikidata`
  (4.3);
- una migrazione segna `seed` i sinonimi pubblici che oggi sono nel file (in pratica tutti i pubblici, perché finora li scrive solo il seed: `docs/decisions.md`, «Catalogo, passo 1»);
- il seed **cancella i sinonimi pubblici `seed` che non sono più nel file**. Non tocca quelli
  dell'operatrice né quelli privati.

Questo deve uscire **nello stesso rilascio** che crea i genitori nuovi. Esempio: «latte» oggi è
sinonimo di `latte-intero`. Se nasce l'alimento «latte» senza togliere quel sinonimo, «latte»
punta a due alimenti, e ogni riga «latte» diventa non riconosciuta.

### 3.6 Unire i doppioni

Due alimenti che sono la stessa cosa («pomodorino» e «pomodoro ciliegino»):

1. **Trovarli**: la coda dell'operatrice mostra le coppie sospette: un sinonimo in comune,
   oppure nomi quasi uguali.
2. **Controllare**: l'unione si rifiuta se i due alimenti hanno dimensioni diverse (uno a peso,
   uno a pezzi) e non c'è una conversione tra le due.
3. **Unire = reindirizzare.** L'alimento tolto resta nel database, segnato «unito», con il rimando
   all'altro. Chi legge segue il rimando. Così le revisioni delle ricette e i preventivi, che sono
   immutabili, non si riscrivono.
4. **Spostare** sinonimi, conversioni, abbinamenti ai prodotti, lotti della dispensa e cibi
   evitati (#24) verso l'alimento che resta.
   - Quando la riga esiste già dall'altra parte, non si sposta: **resta sull'alimento unito** e
     finisce in una lista da rivedere. Succede per esempio con due conversioni dello stesso
     cucchiaio (le chiavi uniche di `unit_conversions`, `product_matches` e `avoided_ingredients`
     non lasciano due righe uguali).
   - Gli allergeni si **uniscono**: nel dubbio, se ne tengono di più. Se quelli di chi resta non sono mai
     stati verificati, quelli noti dell'altro diventano «può contenere».
5. **Scriverlo** nel registro (`audit`): chi, quando, e l'id di ogni riga spostata con il suo
   valore di prima. Così annullare un'unione rimette davvero tutto com'era.
6. **Niente catene e niente cerchi.**
   - Un vincolo nel database impedisce a un alimento di rimandare a se stesso.
   - Non si unisce verso un alimento già unito.
   - Quando si unisce A in B, gli alimenti che rimandavano ad A passano a B, e il registro lo
     scrive.
   - Il seed controlla che non esistano cerchi.
7. **Annullare non sovrascrive.** Ogni riga spostata torna all'alimento di prima con il contenuto
   che ha adesso. Quella che nel frattempo è stata eliminata, spostata altrove o mescolata con cose
   nuove resta dov'è, e l'annullamento lo dice prima e dopo (`docs/decisions.md`, «Catalogo, passo 9b»).
   Le righe di ricetta scritte durante l'unione vanno all'alimento che nominano; se non si capisce quale,
   restano senza alimento e da verificare. Il loro testo non cambia mai.

Chi può unire (decisione 2): i doppioni **pubblici** li unisce solo l'operatrice; ognuno può
unire i **propri alimenti privati**, con le stesse regole, dalla pagina «Boh, i tuoi alimenti»
(`/alimenti`; `docs/decisions.md`, «I propri alimenti doppi»). Lì un alimento privato va solo in un
altro privato della stessa persona. Unirne uno a uno **pubblico** qui non era previsto: ognuno per
conto suo per ora non può, lo fa solo l'operatrice dalla coda delle proposte.

## 4. Nomi: sinonimi e plurali

### 4.1 La chiave di confronto

Esiste già `normalizeIngredientName`: minuscole, apostrofi uniformi, via gli articoli. Si
aggiungono altri due passi, usati **solo per confrontare** (il testo originale resta com'è).

**Una seconda chiave senza accenti**, solo per la ricerca approssimata: «pate» trova «paté».

**Via le parole neutre**, che non cambiano l'alimento e finiscono nella nota o nella taglia:

- stato: maturo, a temperatura ambiente, freddo, tiepido;
- taglio: a cubetti, a fettine, sbucciato;
- taglia: piccolo, medio, grande;
- cosa resta da fare a casa: da grattugiare, da pulire, da denocciolare;
- quanto: raso, colmo, abbondante, circa;
- marchi di qualità: DOP, IGP, bio, biologico.

Si toglie una parola neutra **solo se la frase intera non è già un sinonimo**. «Tritato» e
«grattugiato» non sono neutri, perché ci sono prodotti diversi: pane grattugiato è pangrattato,
carne tritata è macinato, mandorle tritate non sono mandorle intere. Questi casi entrano nel
corpus.

**Le parole che cambiano l'alimento** non si tolgono mai:

| Parole | Esempi |
|---|---|
| secco / cotto | ceci secchi, ceci cotti |
| fresco / secco | lievito di birra fresco, lievito di birra secco |
| in scatola, sott'olio | tonno sott'olio |
| intero / scremato | latte intero |
| integrale, 00, 0 | farina 00, farina integrale |
| da montare / da cucina | panna da montare, panna da cucina |
| di cocco, di soia, di mandorla, di arachidi | latte di cocco, olio di arachidi |
| tritato, grattugiato | carne tritata, pane grattugiato |

**Le parole neutre solo per certi alimenti** si tolgono dalla fine del nome, una alla volta, e solo
se quello che resta è un sinonimo:

| Parole | Alimenti |
|---|---|
| non salato, senza sale | frutta secca, semi, burro, margarina, ricotta, pane, cracker, grissini, brodo, dado, passata, polpa e pelati, acqua |
| al naturale, naturale | frutta secca, semi, burro, margarina, yogurt; «naturale» anche per l'acqua |
| tostato, crudo, sgusciato, pelato, spellato | frutta secca e semi |
| non zuccherato, senza zucchero | cacao, yogurt, panna, burro di arachidi, latte vegetale |
| non trattato | agrumi |
| non affumicato | pancetta, scamorza, provola |
| non piccante | salame, salsiccia, paprika |
| fresco | erbe, verdura, frutta, formaggi freschi, uova e pesce che di solito si comprano così |
| a fette, in un pezzo intero | salumi, salmone affumicato, formaggi da taglio (anche cheddar, gouda, maasdam, fontal, groviera) |
| in scaglie, stagionatura media | formaggi stagionati |
| W 260 | farina |
| al 55% | cioccolato |
| rigato, grosso | formati di pasta |
| raffermo | pane |
| grattugiata, fresca | mollica (è pane: «pane grattugiato» invece è pangrattato) |
| senza crosta | pancarrè, pane in cassetta, raffermo, casereccio e toscano; mai «pane» da solo |
| del giorno prima | pane, mozzarella |
| in polvere, macinato | curcuma, cumino, cannella, paprika, noce moscata, pepe e le altre spezie che hanno un alimento solo; mai aglio, cipolla, zenzero, senape |
| per qualsiasi uso | sale grosso |
| per pizza | mozzarella, solo nelle ricette: sullo scaffale è un altro prodotto |
| denocciolato, snocciolato | olive, prugne |
| precotto | cotechino, zampone |

«Fresco» non si toglie da pasta, tonno, peperoncino, funghi porcini, fagioli, pecorino e origano: lì è un altro
prodotto. «Per decorare» e «per guarnire» si tolgono solo da erbe, frutta, semi e frutta secca: «zucchero per
decorare» può essere zucchero a velo, quindi chiede.

Fuori da questi alimenti cambiano quello che si compra: «lenticchie al naturale» sono in scatola,
«latte condensato non zuccherato» è un altro latte. **«Salato» da solo non si toglie mai**: «burro
salato» è un alimento a sé, «pistacchi salati» resta non riconosciuto.

**La parentesi** di solito va nella nota. Vale come parte del nome solo se nome e parentesi insieme sono un sinonimo di
un solo alimento: «ricotta di pecora (salata, siciliana)» è ricotta salata. Un lavoro da fare in casa non conta:
«pomodori (pelati)» restano pomodori.

La lista delle parole neutre è corta, scritta a mano e provata nel corpus (§9). Una parola
dubbia non entra.

### 4.2 Plurali

**I plurali sono sinonimi salvati e rivisti**, mai calcolati mentre si legge una riga. Togliere o
aggiungere una lettera fa danni: «pesce» → «pesca».

- **Proposti da uno script**, da Wikidata (lessemi, CC0) o con le regole dell'italiano (-o → -i,
  -a → -e, -e → -i, -ca → -che, -go → -ghi). L'operatrice li approva o li corregge.
- **Irregolari**: uovo/uova, bue/buoi.
- **Senza singolare d'uso**: spinaci, fagiolini, finocchi, asparagi (si trova anche
  «1 finocchio», quindi tutte e due le forme).
- **Invariabili**: caffè, tè, kiwi, yogurt, würstel, ragù: una forma sola.
- **Il plurale si salva sull'alimento**, per scrivere «1 uovo», «2 uova», «1,5 uova → 2 uova»
  quando si scala (spec §7.4).

### 4.3 Tipi di sinonimo, e quelli da togliere

`ingredient_aliases` riceve due colonne:

- `kind`: `sinonimo` (olio evo), `plurale` (zucchine), `abbreviazione` (parmigiano), `regionale`
  (melanzana/petonciano), `refuso` (zuchine);
- `source`: `seed`, `operatore`, `utente`, `wikidata` (serve al seed, 3.5).

Servono per la qualità e per il seed, non cambiano l'abbinamento.

**Sinonimi di oggi da togliere**, perché cambiano l'alimento:

| Sinonimo | Oggi punta a | Problema | Diventa |
|---|---|---|---|
| `olio di arachidi` | olio di semi | l'olio di semi ha le arachidi solo come «può contenere». L'allegato II non esclude l'olio di arachidi raffinato (lo fa solo per la soia), quindi qui le arachidi sono certe | alimento a sé, «olio di arachidi», con l'allergene arachidi |
| `succo di limone` | limone | «2 cucchiai di succo di limone» non sono 2 limoni | una **parte** del limone (5.4) |
| `latte` | latte intero | con le famiglie, «latte» è il genitore | sinonimo del genitore «latte» (3.5) |
| `panna` | panna fresca **e** panna da cucina | oggi la riga resta non riconosciuta, giustamente | resta così, oppure un genitore «panna» che accetta le due |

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
| **cucina** | cucchiaio, cucchiaino, tazza, tazzina, bicchiere, mestolo, pizzico, noce, goccio, filo, manciata | cucchiaio e cucchiaino anche in generale (decisione 12); le altre solo per alimento |
| **confezione** | bustina, busta, barattolo, lattina, scatola, vasetto, panetto, dado, rotolo, confezione | solo con un peso scritto nella riga o un formato comune dell'alimento |
| **indefinita** | q.b., a piacere, «per friggere», «un po'» | mai |

Quando la parola di un'unità è anche un alimento («noce», «dado»), vince l'alimento se la frase
intera è un sinonimo: «1 noce di cocco» è una noce di cocco, «1 noce di burro» è burro.

Nel database l'enum `unit` resta com'è (g, ml, pezzo e le misure): sono le unità con cui si
compra e si conta. Le altre restano testo (`unit_text`), con chiavi prese dal catalogo.

### 5.2 Le conversioni

Una conversione dice quanto vale un'unità in un'altra. Ne esistono quattro tipi:

| Tipo | Esempio | Vale per |
|---|---|---|
| **misura** | 1 kg = 1000 g | sempre, esatta |
| **dell'alimento** | uovo medio ≈ 50 g sgusciato; spicchio d'aglio ≈ 5 g; 1 testa d'aglio ≈ 10 spicchi; cucchiaio di farina ≈ 10 g; cucchiaio d'olio ≈ 10 ml | quell'alimento, a volte con la taglia |
| **densità dell'alimento** | olio ≈ 0,92 g per ml | quell'alimento e i suoi figli |
| **generale** | cucchiaio ≈ 15 ml (decisione 12), cucchiaino ≈ 5 ml | solo verso un volume, e solo se l'alimento non ne ha una sua |

Per arrivare dall'unità della riga alla dimensione di base dell'alimento si cerca un **percorso
di al massimo due conversioni**. Se ce n'è più d'uno, si sceglie così:

1. il percorso con meno stime (una misura esatta non è una stima);
2. a parità, quello con le conversioni più specifiche: alimento con taglia, poi alimento, poi
   densità, poi generale;
3. a parità, l'id più basso, così il risultato non cambia da un giorno all'altro.

Regole:

- **Le conversioni valgono nei due sensi**, anche quelle di cucina. «Aglio 10 g» diventa 2
  spicchi (5 g l'uno), poi 0,2 teste: due passaggi, ammessi. Il motore lo fa già.
- **Ogni passaggio lascia la sua provenienza**, e il preventivo la mostra («spicchio convertito
  con: stima editoriale, una testa ≈ 10 spicchi»).
- **Massa e volume non si mescolano** senza una densità registrata (spec §9.3).
- **Una conversione stimata resta stimata.** Il risultato è segnato «stima», e il budget lo
  tratta come le altre stime (spec §12.8).
- **I figli ereditano dal genitore solo la densità.** Non ereditano pezzi, unità di cucina o
  taglie: un pomodorino non pesa 150 g come un pomodoro.
- **Un cucchiaio sono 3 cucchiaini dello stesso alimento** (e viceversa) quando se ne conosce uno
  solo: la paprika ha il cucchiaino, 2,5 g, quindi il cucchiaio è 7,5 g.
- **Una conversione dell'alimento vince sempre su quella generale.** Oggi il seed ha cucchiaio
  d'olio 10 ml e cucchiaio di latte 15 ml: restano, e il cucchiaio generale vale solo per gli
  alimenti senza una conversione loro.

### 5.3 Pezzi, spicchi, q.b., «un pizzico»

| Riga | Cosa diventa | Perché |
|---|---|---|
| `3 uova medie` | uovo, 3 pezzi, taglia media | per la spesa conta il pezzo |
| `150 g di uova` | uovo, 150 g sgusciate → 3 pezzi (stima) | i grammi delle uova sono sempre **senza guscio** |
| `2 spicchi d'aglio` | aglio, 2 spicchi → 0,2 teste (stima) | l'aglio si compra a teste o a peso |
| `1 testa d'aglio` | aglio, 1 testa | «testa» è il pezzo dell'aglio |
| `Sale q.b.` | sale fino, q.b., nessuna quantità | **mai zero** (spec §9.4) |
| `un pizzico di sale` | sale fino, 1 pizzico → ≈ 0,5 g (stima) | il pizzico si converte solo per le polveri che hanno una conversione: sale, pepe, zucchero, cannella, noce moscata |
| `un pizzico di prezzemolo` | prezzemolo, 1 pizzico, non convertibile | nessuna conversione: la quantità resta «1 pizzico» |
| `una noce di burro` | burro, 1 noce → ≈ 10 g (stima) | conversione del burro |
| `un filo d'olio` | olio evo, 1 filo, non convertibile | troppo vago anche come stima; per la spesa basta sapere che serve olio |
| `1 bustina di lievito per dolci` | lievito per dolci, 1 bustina → 16 g | formato comune italiano, con la provenienza |
| `1 barattolo da 400 g di ceci` | ceci cotti, 1 barattolo, **400 g netti** | 400 g è il peso netto, liquido compreso. Ai ceci scolati servono circa 240 g: è il peso sgocciolato, una conversione a parte, segnata come stima (spec §9.3) |
| `1 cotechino da 500 g`, `2 petti di pollo da 200 g l'uno` | 500 g; 400 g | il peso di ognuno è scritto. Le uova restano pezzi: «4 uova da 60 g» sono 4. Anche «4 pomodori da 1 kg» (forse tutti insieme) e un peso scritto dopo due alimenti |
| `qualche foglia di basilico` | basilico, q.b. | nessuno le ha contate. Mazzetto, ciuffo, rametto e foglia hanno un peso stimato; un «pezzo» di erba no, perché può essere una foglia o un vaso |
| `1 confezione di panna` | panna, 1 confezione, non convertibile | nessun formato comune affidabile: nel costo è una confezione del prodotto, a prezzo stimato |

Cosa resta sconosciuto, e come si vede:

- **Nessuna quantità** (`Olio per friggere`): in lista c'è «olio di semi», senza numero.
- **q.b.**: in lista c'è «controlla di avere: sale». Per comprarlo serve la conferma «una
  confezione basta» (spec §9.4).
- **Unità non convertibile**: la quantità resta nella sua unità («1 filo») e il requisito si
  segna «unità non convertibile», come fa già il motore. Fanno eccezione le parole che dicono una
  confezione intera («1 rotolo»): si contano come confezioni, con un prezzo stimato
  (`docs/decisions.md`, «Un rotolo è una confezione»).
- **Mai uno zero al posto di un dato che manca**: né nella quantità, né nel peso, né nel costo.

### 5.4 Uova e parti di un alimento

**Uova.**

- Uovo medio: circa **50 g senza guscio**, la quantità che si usa in cucina. Il valore USDA per un
  uovo grande, 50 g, è già senza guscio.
- Circa **60 g con il guscio**: solo da mostrare, mai per i conti.
- **Tuorlo** circa 19 g, **albume** circa 32 g: conversioni dei loro alimenti (decisione 9).
- Tuorlo e albume restano alimenti a sé, che si comprano come uova. Il legame «si
  compra come uovo» è `boughtAs` in `seed-data/ingredients.json` (nel database
  `ingredients.attributes.boughtAs`). Vale sempre, nel costo, nella lista e in dispensa.
- **1 uovo = 1 tuorlo + 1 albume.** Tuorli e albumi escono dalle stesse uova, le uova intere no: 3 uova,
  4 tuorli e 3 albumi sono 3 + 4 = 7 uova. Le uova in dispensa coprono prima quelle intere, poi il resto.
  Tuorli e albumi già separati in dispensa si usano prima di aprire altre uova.
- Gli albumi escono gratis dai tuorli (o viceversa) solo se si comprano davvero uova: con un brick di tuorli gli
  albumi hanno il loro prodotto e il loro prezzo, o il loro motivo. Chi sceglie il brick per una riga ha quello,
  anche se la ricetta vuole pure uova intere.
- Se il negozio vende l'alimento a sé (albume in brick), si può comprare quello.

**Parti.** «Il succo di mezzo limone», «la scorza grattugiata di 1 arancia».

- **Succo e scorza** sono una **parte**: l'alimento resta il limone, la quantità resta in
  limoni (0,5 pezzi), e la nota dice «succo». Per la spesa conta il limone intero.
- Quando la quantità è della parte («2 cucchiai di succo di limone»), serve una conversione
  dell'alimento: 1 limone ≈ 40 ml di succo, stima. Senza, la riga resta non convertibile.

### 5.5 Cosa lo sostituisce, se manca

«È lo stesso alimento» (§3.2), «si compra come» (§5.4) e «lo sostituisce se manca» sono tre cose diverse. La
terza è `substitutes` in `seed-data/ingredients.json`: un elenco in ordine di preferenza, con `ratio`, i grammi
del sostituto per ogni grammo dell'alimento. Cosa ne fa la spesa sta in `spesa.md` §5.6.

| Alimento | Se il negozio non ce l'ha | Rapporto |
|---|---|---|
| macinato di manzo | hamburger di manzo | 1 |
| pane casereccio | baguette | 1 |
| pane per hamburger | panini | 1 |
| peperoncino fresco | peperoncino secco | 0,13 |
| zafferano in pistilli | zafferano in polvere | 1 |
| lamponi, ribes, mirtilli, more | frutti di bosco misti | 1 |
| biscotti Digestive | biscotti secchi | 1 |

- **Vale in un verso solo**: chi chiede hamburger non riceve macinato.
- **Non aggiunge mai un allergene**, certo o possibile: il seed rifiuta il file, e quando si legge il catalogo la
  coppia non vale se nel frattempo un'unione o un operatore ne ha aggiunto uno, o se nessuno li ha controllati.
- **Non cambia la ricetta** e non è una catena: il sostituto di un sostituto non conta.
- Si scrive solo dove la ricetta riesce lo stesso. Latte e bevanda di soia no: lì decide chi cucina.

## 6. Abbinare una riga

Dalla riga si arriva ad alimento, unità e quantità con i passi qui sotto. Sono tutte funzioni pure
in `packages/domain`: niente database, React o rete.

Il catalogo arriva come istantanea in memoria. Contiene i sinonimi pubblici, più i sinonimi
privati **solo della persona per cui si legge**, mai quelli di altri.

### 6.1 Leggere

Si parte da `parseIngredientLine`, con le correzioni della tabella al §2:

- la quantità dopo il nome (`aglio 10 g`), anche senza unità (`cipolle 1`, `limone ½`) e con altre parole dopo
  (`latte di cocco 250 ml non zuccherato`). Le regole:
  - un numero che fa parte del nome non è una quantità: «farina 00», «farina tipo 1», «W 260», «al 55%»,
    «spaghetti n. 5»;
  - le parole dopo la quantità vanno nella nota solo se sono in una lista chiusa (tritato, fresco, non zuccherato, il
    succo…). Colori e «secco» tornano nel nome («cipolla 1 rossa»), e così tutto il resto dopo una misura («burro 50 g
    salato»). Dopo un numero senza unità, una parola fuori lista ferma la lettura: «pane 5 cereali» resta un nome;
  - un numero senza unità conta pezzi **solo per gli alimenti che si contano**: quelli del catalogo che vanno a pezzi
    o hanno un peso al pezzo. Il lettore non ha il catalogo, quindi i loro nomi sono in `countable.ts`, e un test li
    tiene uguali al seed. Per gli altri («burro 80», «farfalle 65») il numero esce dal nome, va nella nota e la
    quantità resta non indicata. Lo stesso sopra i 12 pezzi («carote 80»): di solito sono grammi;
  - un contenitore è l'unità, non un pezzo: «savoiardi 1 pacco» è 1 pacco, di peso ignoto. Vale per pacco, pacchetto,
    vaschetta e bottiglia;
  - l'abbinatore cerca prima il nome **insieme** alle parole che possono dire quale alimento è: «pasta 250 g fresca» è
    pasta fresca. Taglia, pulizia e «il succo» non contano, nemmeno per il sinonimo imparato. Se un modo di preparare
    cambierebbe l'alimento («pomodori 400 g pelati»: in scatola o da pelare?), lo propone e chiede;
  - la parola di un pezzo che non è un'unità resta nella nota: «anice stellato 1 bacca» è 1 pezzo, nota «bacca»;
  - un decimale senza unità («zafferano 0,3», «patate 1,5») non si conta e va nella nota;
  - nel dubbio la quantità resta non indicata;
- le unità del catalogo, con «testa» e «filetto». «Filetto» entra insieme al sinonimo «acciuga»;
- «raso», «colmo», «abbondante», «scarso» nella nota;
- «e mezzo» dopo l'unità o dopo il nome;
- «2/3» con un alimento che si conta: un intervallo da 2 a 3;
- le **parti**: `il succo di`, `la scorza di`;
- lo **scopo**: «per friggere», «per la spianatoia», «per spennellare» vanno nella nota;
- la **seconda quantità tra parentesi** (`500 g di patate (circa 4 medie)`) va nella nota, ma si
  confronta con la conversione. Se le due dicono cose molto diverse, si segnala.

**Dividere una riga in due**, con regole strette:

- **mai** se la frase intera è un sinonimo: «pasta e fagioli» resta una riga;
- **«e»** solo con q.b. o senza quantità («sale e pepe q.b.»), e mai in «e mezzo»;
- **«+»** solo se ogni parte ha la sua quantità («2 uova + 1 tuorlo»);
- negli altri casi la riga non si divide e resta **non riconosciuta**. Esempio: «500 g di
  macinato di manzo e maiale» (quanto dell'uno e quanto dell'altro?).

### 6.2 Cercare per sinonimo

Si cerca la chiave del nome (4.1) tra i sinonimi approvati, plurali compresi.

### 6.3 Varietà e provenienze dichiarate

Se il sinonimo non c'è, si guarda se il nome è un alimento noto seguito da una **varietà o
provenienza dichiarata per quell'alimento**:

- «pomodori cuore di bue» → pomodoro, se «cuore di bue» è tra le varietà del pomodoro;
- «cipolla di Tropea» → cipolla rossa, se «di Tropea» è tra le sue provenienze.

La varietà va nella nota. Le liste sono **chiuse**, scritte nel seed alimento per alimento
(Sorrento, Tropea, San Marzano, Pachino…). **Non si toglie mai** una coda generica «di X», e mai
una coda che contiene un alimento noto o una parola di allergene. Se lo facessimo:

- «olio di arachidi» diventerebbe olio;
- «latte di cocco» diventerebbe latte;
- «farina di mandorle» diventerebbe farina;
- «noce di cocco» diventerebbe noce.

Il **genitore** si usa solo così, attraverso una varietà dichiarata. Mai togliendo parole finché
resta qualcosa che si riconosce.

### 6.4 Ricerca approssimata

Solo se i passi prima non trovano niente. Si confrontano le lettere: quante ne bisogna cambiare
per passare da un nome all'altro («zuchine» → «zucchine»: una), e quanti pezzi di parola hanno in
comune. Si usano le due chiavi, con e senza accenti, e si tengono al massimo tre candidati, sopra
una soglia minima.

La ricerca **propone e basta**: non abbina mai da sola (spec §9.6).

### 6.5 Fiducia, e il controllo degli allergeni

La fiducia è un livello, non una percentuale (spec §8.4: una probabilità non sostituisce la
revisione). Il punteggio numerico serve solo a ordinare i candidati.

| Livello | Quando | Stato della riga | Si chiede? |
|---|---|---|---|
| **certa** | l'ha scelto una persona | `confirmed` | no |
| **alta** | un solo alimento, per sinonimo (6.2) o per varietà dichiarata (6.3) | `inferred` | no |
| **media** | un candidato dalla ricerca approssimata | `unresolved`, con il candidato già selezionato | sì, un tocco |
| **nessuna** | più alimenti per lo stesso sinonimo, o nessun candidato | `unresolved` | sì, se ci sono candidati |

**Il controllo degli allergeni** vince sulla tabella:

- Si confrontano le parole della riga (`allergensInName` sul testo originale, dalla PR #46) con
  l'alimento candidato.
- Se le parole indicano un allergene che il candidato non ha, né certo né «può contenere»:
  - la riga **si chiede sempre**, anche se è opzionale o se la fiducia sarebbe alta;
  - **nessun candidato è selezionato**;
  - la domanda lo spiega: «questa riga parla di arachidi; "burro" non le contiene»;
  - la scelta vale solo per quella riga: **non diventa un sinonimo**, privato o pubblico.
- Anche dopo la scelta, l'allergene delle parole resta sulla riga (7.1).

Le soglie dei livelli si fissano col corpus (§9), non a occhio. Le righe senza allergeni nelle
parole e che non contano non chiedono mai: l'acqua, e le opzionali finché non si attivano.

### 6.6 Unità e quantità

- L'unità si prende dal catalogo. Un'unità di pezzo che non appartiene all'alimento
  («1 spicchio di burro») resta testo e non si converte.
- La quantità resta quella letta (minimo e massimo). **Non si salva la quantità convertita**: si
  calcola quando serve con le conversioni del momento. Così una conversione corretta vale subito
  per tutte le ricette. Il preventivo conserva comunque ciò che ha usato (spec §12.11).
- Sulla riga si salvano solo il **metodo** (sinonimo, varietà, approssimata, persona) e la
  **versione** dell'abbinatore, per poter rifare i conti e misurare.

### 6.7 Quando chiedere

Nella revisione dell'import (spec §8.5) e nel modulo della ricetta:

- **in cima** le righe da confermare. Dove è permesso (6.5), il candidato è già scelto: un tocco
  per confermare, uno per cambiare;
- **le altre** si possono aprire, ma non si chiedono;
- **si può salvare** con righe in sospeso. La ricetta funziona; solo quelle righe restano fuori da
  costi e lista, e per le allergie la ricetta è «da controllare»;
- **la scelta diventa un sinonimo privato** (3.4), quindi la stessa domanda non torna. Fanno
  eccezione le scelte dopo un avviso sugli allergeni.

### 6.8 Quando il catalogo migliora

Quando arrivano sinonimi o alimenti nuovi, un job rilegge le righe delle ricette salvate:

- una riga **non riconosciuta** che ora ha un solo candidato sicuro diventa riconosciuta, da sola;
- una riga **già riconosciuta in automatico** che ora porterebbe a un **altro** alimento non
  cambia: torna «da rivedere» per chi possiede la ricetta;
- una riga **confermata** da una persona non si tocca mai;
- per le **ricette pubbliche** il job usa solo i sinonimi pubblici;
- una riga **salvata senza quantità** (o con quella sbagliata) perché il lettore non la capiva («cipolle 1») prende quantità, nome e nota dalla
  lettura di oggi del suo testo, e poi si abbina. Lo stesso per chi aveva la dose rimasta nel nome («cotechino da 500 g»).

Il testo originale della riga (`raw_text`) non cambia mai, e non nasce una revisione nuova. Decisione 10.

Come lo fa (passo 8, `docs/decisions.md`, «Catalogo, passo 8»):

- legge **solo la revisione attuale** di ogni ricetta: le revisioni vecchie restano come erano;
- «portare a un altro alimento» vuol dire anche **chiedere** (più candidati, una proposta
  approssimata, l'avviso sugli allergeni) o **non trovare più niente**: in tutti questi casi la
  riga tiene il suo alimento ed è segnata «da rivedere», con al massimo tre proposte;
- il segno lo vede solo chi possiede la ricetta, nella pagina della ricetta: «Usa …» prende una
  proposta, «Tieni …» lascia l'alimento di prima. Tutte e due rendono la riga **confermata**, senza
  una revisione nuova; un alimento che la ricetta non può più usare non si tiene, e la riga torna
  non riconosciuta. Se il catalogo torna a dare l'alimento di prima, il segno sparisce da solo;
- il giro di prova (`CATALOG_RELINK=count`, il default) conta soltanto; scrive solo con
  `CATALOG_RELINK=apply`, e ogni giro che scrive lascia le righe cambiate nel registro (`audit`);
- la quantità si recupera solo se la riga è **ancora esattamente** come la lasciava uno dei lettori di prima (`rereadLine`):
  se una persona ha confermato l'alimento o cambiato anche un solo valore, resta com'è. Per lo stesso motivo un secondo
  giro non trova niente da fare. Nel registro vanno la riga e la quantità nuova (`reread`), non le parole: il testo è
  già nella riga;
- lo stesso job rilegge anche i **prodotti caricati** senza una scelta di qualcuno
  ([prodotti.md](prodotti.md) §5).

## 7. Attributi per gli altri algoritmi

| Attributo | Forma | Se non si sa | Chi lo usa |
|---|---|---|---|
| **Allergeni** (14 UE) | due elenchi: certi e «può contenere» | elenco vuoto ma mai rivisto: «da controllare», mai «senza» | #24, stanze, ruota |
| **Stagione** | i mesi in Italia | nessun mese: neutro nel punteggio | consigli del giorno (#37) |
| **Reparto** | uno dei reparti | «altro» | lista (#34, #40), basi (#33) |
| **Durata** | giorni per luogo e stato, vedi 7.4 | nessun suggerimento | dispensa (#30, #33) |
| **Base** | sì / no | no | dispensa (#33), filtro «ingredienti in più» |
| **Vegetariano, vegano** | sì / no / non rivisto | «da controllare» | filtri, stanze |
| **Dimensione di base** | c'è già | la riga non si somma | motore |

### 7.1 Allergeni della riga

La lista e le eccezioni vengono dall'allegato II del Reg. (UE) 1169/2011 (§3.3). Gli allergeni si
scrivono sull'alimento e si rivedono. Un elenco mai rivisto vuol dire «non lo so», non «nessuno».

**La regola**, per ogni riga, confermata o no, obbligatoria o opzionale:

```text
allergeni della riga = allergeni dell'alimento
                     ∪ «può contenere» dell'alimento
                     ∪ allergeni trovati nelle parole della riga (allergensInName sul testo originale)
```

- Le parole della riga possono **aggiungere** allergeni, mai toglierli. «Pasta senza glutine»
  resta con il glutine finché chi cucina non decide altro (spec §9.7).
- Una riga non riconosciuta ha solo gli allergeni delle sue parole, e rende la ricetta «da
  controllare».
- Quale allergene è certo e quale «può contenere» si vede nell'avviso «Contiene: …». Per
  escludere una ricetta contano tutti e due, come già fa la PR #46.
- Nessuna scelta, unione, famiglia o sinonimo può togliere un allergene da una riga: è la
  garanzia del §6.5.

**Una cosa da correggere nella PR #46** (decisione 5): la chiave `lattosio` mescola due cose
diverse.

- L'allergene UE è «latte e prodotti a base di latte (incluso lattosio)».
- Chi è allergico alle proteine del latte non può prendere latte senza lattosio. Nella PR #46,
  invece, una riga con «senza lattosio» non conta come latte.
- Deciso: l'allergene si chiama **«Latte e derivati»**, e il latte senza lattosio conta come
  latte. L'**«Intolleranza al lattosio»** diventa una voce a parte, che esclude il lattosio ma non
  il latte delattosato.

### 7.2 Stagione

- Mesi interi, Italia, prudenti, come nella PR #37.
- Solo frutta, verdura e qualche pesce. Il resto non ha mesi.
- Nessuna fonte esterna per ora: è una tabella nostra, scritta in `docs/decisions.md`.

### 7.3 Reparto

- La mappa di `departments.ts` passa nel seed, con un reparto su ogni alimento. Il codice lo
  legge dal database.
- Un prodotto può avere il suo reparto, che vince su quello dell'alimento.
- I reparti (decisione 6): i sei di oggi (ortofrutta, carne e pesce, latticini e uova, dispensa,
  surgelati, altro) più **pane e forno**, **bevande** e **spezie e condimenti**. I surgelati
  c'erano già. Servono tre valori nuovi nell'enum `department` (passo 1 del §10).
- Ordinare i reparti come il proprio supermercato verrà dopo, per persona.

### 7.4 Durata

Per ogni luogo (frigo, dispensa, freezer) e stato (chiuso, aperto), i giorni minimi e massimi.
Esempio per la panna da cucina: chiusa in dispensa 3–6 mesi, aperta in frigo 2–3 giorni.

- Serve **solo a proporre** una data di scadenza quando si aggiunge un lotto senza data. La
  persona la vede e la conferma.
- **Non è un giudizio di sicurezza** (spec §10.2): non nasconde e non butta niente.
- La data stampata su un prodotto vince sempre.
- Fonte (decisione 8): una tabella nostra, prudente, aiutata da FoodKeeper (§3.3), che dà
  consigli americani. FoodKeeper va registrato in `docs/sources.md`.

### 7.5 Base

- Le basi (decisione 7): sale, pepe, olio extravergine, olio di semi, aceto, zucchero,
  farina 00, acqua.
- **Cosa fa**:
  - compare nell'aggiunta rapida della dispensa (spec §10.3);
  - nel filtro «al massimo N ingredienti in più» si conta a parte: «+2, più le basi».
- **Cosa non fa**: non si presume di averla e non costa zero (spec §10.3).
- Solo l'acqua del rubinetto è esclusa dal prezzo, come già oggi.

### 7.6 Vegetariano e vegano

Sono **due campi rivisti** sull'alimento: sì, no, oppure non rivisto («da controllare»). Non si
ricavano dalla famiglia, perché la famiglia sbaglia proprio dove conta:

- strutto, gelatina, colatura di alici e salsa Worcester non stanno nella famiglia «carne» o
  «pesce», ma non sono vegetariani;
- brodo e dado possono esserlo o no.

La famiglia serve solo a proporre il valore durante la revisione del seed.

## 8. Esempi completi

| Riga | Alimento | Quantità e unità | Nella dimensione di base | Fiducia |
|---|---|---|---|---|
| `2 spicchi d'aglio` | aglio | 2 spicchi | 0,2 teste (stima) | alta |
| `aglio 10 g` | aglio | 10 g | 0,2 teste (stima: 2 spicchi da 5 g) | alta |
| `1 testa d'aglio` | aglio | 1 testa | 1 testa | alta |
| `3 uova medie` | uovo | 3 pezzi, taglia media | 3 pezzi | alta |
| `Sale q.b.` | sale fino | q.b. | — | alta |
| `un pizzico di noce moscata` | noce moscata (non è frutta a guscio) | 1 pizzico | ≈ 0,3 g (stima) | alta |
| `il succo di mezzo limone` | limone, parte «succo» | 0,5 pezzi | 0,5 pezzi | alta |
| `200 ml di latte di cocco` | latte di cocco (non è latte) | 200 ml | 200 ml | alta |
| `pomodori cuore di bue` | pomodoro, varietà dichiarata | — | — | alta |
| `zuchine 300 g` | zucchina, proposta | 300 g | 1,5 pezzi (stima) | media: si chiede |
| `2 filetti di acciuga` | acciughe | 2 filetti | non convertibile | alta |
| `panna 200 ml` | panna da cucina o panna fresca? | 200 ml | 200 ml | nessuna: si chiede |
| `2 cucchiai di burro di arachidi` | nessun candidato scelto («burro» non ha le arachidi) | 2 cucchiai | — | si chiede, con l'avviso; allergene arachidi in ogni caso |

Le prime tre righe, in una lista della stessa settimana, fanno **1,4 teste d'aglio**: per la
spesa si compra il formato che copre 1,4 teste. È il caso della issue.

## 9. Misurare la qualità

### 9.1 Il corpus

Un file accanto al codice, `packages/domain/src/matching/corpus.it.json`, con il suo test, e le
righe tenute da parte in un secondo file, `corpus.held-out.it.json` (`docs/decisions.md`,
«Catalogo, passo 5»).
Contiene **almeno 400 righe italiane sintetiche**, scritte da noi nello stile delle ricette vere,
non copiate da nessun sito.

Per ogni riga, il risultato atteso:

- l'alimento (o «nessuno»);
- unità, minimo e massimo;
- nota e opzionale;
- se va chiesta conferma.

Quote per tipo, perché i casi facili non nascondano quelli difficili:

| Tipo | Righe | Esempi |
|---|---|---|
| misure | 60 | `1,5 kg di patate`, `aglio 10 g` |
| pezzi e taglie | 50 | `3 uova medie`, `1 testa d'aglio`, `2/3 uova`, `un uovo e mezzo` |
| unità di cucina | 50 | `1 cucchiaio e mezzo di olio`, `un cucchiaio raso di zucchero`, `un filo d'olio` |
| q.b. e pizzichi | 30 | `pepe q.b.`, `un pizzico di sale` |
| intervalli | 20 | `3-4 foglie di basilico` |
| confezioni | 30 | `1 rotolo di pasta sfoglia`, `1 barattolo da 400 g di ceci` |
| righe doppie e parti | 30 | `sale e pepe q.b.`, `2 uova + 1 tuorlo`, `pasta e fagioli`, `500 g di macinato di manzo e maiale` |
| refusi e regionali | 30 | `zuchine`, `melanzane perline` |
| **trappole** | 60 | pesche/pesce, noce di burro/noce di cocco/noci, latte di cocco, farina di mandorle, olio di arachidi, burro di arachidi, ceci secchi/cotti, panna da montare/da cucina, pane grattugiato, carne tritata, mandorle tritate, `2 filetti di acciuga` |
| non alimenti | 40 | titoli di sezione, «Per la crema:», righe vuote |

**Una parte tenuta da parte.** Chi scrive le regole scrive anche il corpus, quindi le regole
finiscono per «imparare» il corpus. Per questo:

- almeno **100 righe** si scrivono **prima** delle regole (decisioni 11 e 14);
- si chiudono e non si guardano mentre si scrivono le regole;
- gli obiettivi valgono su queste righe.

### 9.2 I numeri

| Misura | Obiettivo | Cosa vuol dire |
|---|---|---|
| **Precisione degli abbinamenti automatici** | **≥ 99%** | tra le righe abbinate senza chiedere, quelle giuste. Su circa 340 righe abbinate da sole vuol dire **al massimo 3 errori**. Un errore qui è il caso grave: una spesa sbagliata |
| **Righe abbinate senza chiedere** | **≥ 85%** | quante righe non disturbano la persona |
| **Domande** | **≤ 15%** delle righe | l'altra faccia della riga sopra |
| Quantità e unità giuste | ≥ 97% | su tutte le righe |
| **Errore allergene** | **0**: blocca | un allergene dell'alimento atteso **manca** dagli allergeni calcolati della riga (7.1). Vale per ogni riga, confermata, opzionale o non riconosciuta |
| **q.b. o quantità mancante diventata zero** | **0**: blocca | |

- Il test del corpus gira con `pnpm test`. Stampa i numeri per tipo della parte di sviluppo e
  solo i totali di quella tenuta da parte. Fallisce se un numero peggiora rispetto al punto di
  partenza (`docs/decisions.md`, «Catalogo, passo 5») e, dal passo 6, sotto gli obiettivi che il
  catalogo di oggi permette; precisione e righe senza chiedere bloccano dal passo 7
  (`docs/decisions.md`, «Catalogo, passo 6»).
- Ogni errore trovato in uso diventa una riga nuova del corpus, scritta da noi.
- Sulle ricette salvate (dati veri) si misura solo la **copertura**, cioè quante righe sono
  abbinate e con quale metodo, come numeri aggregati che lancia Bianca (3.3). Non c'è una
  risposta giusta da confrontare, e nessuna riga vera entra nel corpus.

## 10. Migrazione

Ogni passo è una PR con i suoi test. Nessun passo toglie colonne. Ogni migrazione aggiunge solo
colonne vuote o con un valore di default, così il ritorno automatico alla versione precedente
funziona (`docs/deploy.md`).

**L'ordine dei rilasci conta per il ritorno indietro.** Il codice che **legge** stato,
proprietario e rimando di un alimento esce **un rilascio prima** di quello che **scrive**
alimenti uniti, privati o in attesa. Così, se un rilascio torna indietro, la versione precedente
sa già ignorare un alimento privato e seguire un rimando.

| Passo | Cosa | Dove |
|---|---|---|
| 0 | Mettere in fila le tre `0009` (PR #37, #46, #48), rigenerando le migrazioni | — |
| 1 | Colonne nuove sugli alimenti: plurale, genitore, accettato dal genitore, reparto, base, durata, vegetariano, vegano, stato (default approvato), proprietario, rimando, riferimenti esterni. Un vincolo impedisce il rimando a se stessi | `ingredients` |
| 1 | `kind` e `source` sui sinonimi; i sinonimi del file del seed diventano `seed` | `ingredient_aliases` |
| 1 | Tre reparti nuovi nell'enum: `pane_forno`, `bevande`, `spezie_condimenti` (decisione 6). Aggiungere un valore all'enum non rompe la versione precedente finché nessuno lo scrive | enum `department` |
| 1 | La taglia sulle conversioni, dentro la chiave unica. La chiave vecchia resta fino al passo 7, per il ritorno indietro (`docs/decisions.md`, «Catalogo, passo 1») | `unit_conversions` |
| 1 | Metodo e versione dell'abbinatore sulle righe; una tabella per le correzioni personali sulle ricette di altri (3.4) | `recipe_ingredients`, nuova |
| 2 | Il codice **legge** stato, proprietario e rimando (rilascio N) | API, motore |
| 3 | Reparti dal codice al seed; `departmentOf` legge il database, con la mappa come riserva per un rilascio. La mappa resta per la dieta delle stanze finché non ci sono i campi vegetariano e vegano (7.6): fino ad allora ogni carne o pesce nuovo del seed va aggiunto anche lì (`docs/decisions.md`, «Catalogo, passo 3») | seed, `lists/departments.ts` |
| 4 | Catalogo delle unità in `packages/domain/src/units.ts`; il lettore lo usa | codice |
| 5 | Il corpus, con la parte tenuta da parte, prima dell'abbinatore; i numeri di oggi come punto di partenza (`docs/decisions.md`, «Catalogo, passo 5») | test |
| 6 | L'abbinatore puro in `packages/domain`; `resolve.ts` lo chiama (`docs/decisions.md`, «Catalogo, passo 6») | codice |
| 7 | Nello stesso rilascio: catalogo da 126 a circa 400 alimenti, famiglie, plurali, conversioni (uova comprese), sinonimi corretti (4.3), e il seed che cancella i sinonimi `seed` tolti dal file (3.5). Si toglie la chiave unica vecchia di `unit_conversions`, senza taglia, rimasta al passo 1 per il ritorno indietro (`docs/decisions.md`, «Catalogo, passo 1»). Se i campi vegetariano e vegano (7.6) non ci sono ancora, le carni e i pesci nuovi entrano anche nella mappa della dieta (passo 3). Fatto: 461 alimenti, 148 conversioni (`docs/decisions.md`, «Catalogo, passo 7») | seed, migrazione |
| 8 | Il job che rilegge le righe (6.8). Prima un giro di prova che conta soltanto. Fatto: migrazione `catalog-relink`, `CATALOG_RELINK=count` come giro di prova (`docs/decisions.md`, «Catalogo, passo 8») | job |
| 9a | Coda dell'operatrice: nomi non riconosciuti (esempi solo da ricette pubbliche), sinonimi proposti (≥ 2 persone, da approvare o scartare), alimenti nuovi in attesa (approva o tieni privato), correzioni sulle ricette pubbliche altrui, righe curate «da rivedere», più i ganci lato utente (sinonimi privati, proposte alimento, correzioni personali) e `/operatore/catalogo`. Fatto (`docs/decisions.md`, «Catalogo, passo 9a») | API, web, migrazione |
| 9b | Ricerca dei doppioni e unione/annulla unione (§3.6). Quando un alimento proposto viene unito a uno pubblico, lotti, scorte e cose condivise nelle stanze passano all'alimento pubblico: altrimenti se ne vanno con l'account di chi l'ha proposto (`apps/api/src/principals.ts`). Fatto, senza migrazione (`docs/decisions.md`, «Catalogo, passo 9b»); ognuno unisce i suoi in `/alimenti` (`docs/decisions.md`, «I propri alimenti doppi») | API, web |

Le tabelle dei prodotti (`products`, `product_matches`) non cambiano con questi passi; dopo, `products` ha preso
solo la colonna `no_brand`. Come un prodotto caricato trova da solo
il suo alimento è in [prodotti.md](prodotti.md): regole più strette di queste, perché un nome di prodotto non è
una riga di ricetta. Più avanti un prodotto
potrà avere il suo reparto (7.3).

Il seed di produzione aggiorna gli alimenti per `key`, come oggi. Non cancella mai un alimento:
al massimo lo unisce (3.6).

## 11. Cosa cambia per le altre issue

- **#24, allergie e cibi che non mangi (PR #46)**
  - Gli allergeni della riga seguono la regola del 7.1, anche per le righe confermate e
    opzionali.
  - «Non mangio pesce» copre tutta la famiglia.
  - Meno righe non riconosciute vuol dire meno ricette «da controllare».
  - Correzioni su `lattosio` (7.1, decisione 5) e su `olio di arachidi` (4.3).
- **#30, «Da ricomprare»**
  - La soglia «da tenere sempre» si scrive nella dimensione di base dell'alimento (2 teste
    d'aglio, 500 ml d'olio), così si confronta con quello che le ricette consumano in spicchi e
    cucchiai.
  - La durata (7.4) propone la scadenza.
  - Una quantità ignota resta ignota: il promemoria parte quando la segni finita.
- **#33, dispensa**
  - Le basi si ordinano per reparto e per base.
  - L'inserimento guidato cerca tra alimenti, plurali e sinonimi.
  - Il codice a barre porta al prodotto Open Food Facts (attribuzione ODbL). Dal prodotto si
    arriva all'alimento con `product_matches`; la categoria Open Food Facts serve solo a
    proporre l'alimento, e la persona conferma.
  - La quantità netta del prodotto diventa la quantità del lotto; quella sgocciolata, se c'è,
    serve per le ricette.
- **#34, lista guidata**
  - Due righe si sommano se hanno lo stesso alimento (o un genitore che accetta l'altro) e unità
    convertibili. È la regola di Mealie, più le famiglie.
  - Si raggruppa per reparto.
  - I q.b. compaiono come «controlla di avere».
  - Le righe non convertibili restano separate, con il loro testo.
- **#40, dalla settimana alla spesa**
  - Riceve fabbisogni nella dimensione di base, ognuno con la sua catena di conversioni e la
    sua fiducia.
  - Il contratto fra i due documenti è una funzione:
    `toBase(alimento, quantità, unità) → { valore, unità, passaggi, stima } | null`. `valore` è
    un decimale scritto come testo (`"0.2"`), come tutte le quantità del progetto.
  - `null` vuol dire «non so», e `spesa.md` lo tratta come tale.

## 12. Fuori da questo documento

- Valori nutrizionali e calorie.
- Altre lingue oltre all'italiano.
- Un modello di linguaggio per leggere le righe: regole e corpus bastano per l'italiano delle
  ricette di casa, e si possono provare.
- Prezzi e scelta dei prodotti: sono in #40.

## 13. Decisioni

Bianca ha delegato tutte le domande di questo documento il 18/12/2026 («prendi le risolvi tutte
quante e mi apri pr»). Ognuna è **decisa su delega della proprietaria, 18/12/2026, si può
cambiare**. Dove c'era una scelta, si è presa la più prudente.

1. **La lista di base.** La nostra, da 126 a circa 400 alimenti scelti per frequenza. Wikidata e
   USDA servono da aiuto per sinonimi, plurali e pesi. I conteggi sulle ricette salvate li lancia
   Bianca, e agli agenti arrivano solo nomi e numeri. Open Food Facts solo per i prodotti. Il CREA
   per ora no: le sue condizioni non parlano di opere derivate, e Wikidata basta per i nomi.
   *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
2. **Unire i doppioni.** I doppioni pubblici li unisce solo l'operatrice (Bianca); ognuno può
   unire i propri alimenti privati. *Decisa su delega della proprietaria, 18/12/2026, si può
   cambiare.*
3. **Alimenti nuovi dagli utenti.** Chi importa può proporre un alimento nuovo. Resta privato e
   in attesa finché l'operatrice non lo approva, e le righe delle ricette pubbliche non lo usano
   mai (3.4). *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
4. **Ricerca approssimata.** Sempre con una conferma: un tocco, con il candidato già scelto.
   Quando scatta il controllo degli allergeni non si sceglie niente in anticipo (6.5). *Decisa su
   delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Latte e lattosio (PR #46).** L'allergene si chiama «Latte e derivati», e il latte senza
   lattosio conta come latte. L'«Intolleranza al lattosio» è una voce a parte. *Decisa su delega
   della proprietaria, 18/12/2026, si può cambiare.*
6. **Reparti.** Ai reparti di oggi si aggiungono «Pane e forno», «Bevande» e «Spezie e
   condimenti»; «Surgelati» c'era già. Ordinarli come il proprio supermercato verrà dopo, per
   persona. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
7. **Basi.** Sale, pepe, olio extravergine, olio di semi, aceto, zucchero, farina 00, acqua.
   *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
8. **Durate.** Una tabella prudente nostra, che propone soltanto una data da confermare.
   FoodKeeper (USDA FSIS, pubblico dominio negli USA) si può usare come fonte, registrata in
   `docs/sources.md`. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
9. **Le uova.** Uovo medio: circa 50 g senza guscio nei conti; il peso con il guscio solo da
   mostrare. Tuorlo circa 19 g, albume circa 32 g. *Decisa su delega della proprietaria,
   18/12/2026, si può cambiare.*
10. **Ricette già salvate.** Da sola cambia solo una riga non riconosciuta che diventa
    riconosciuta. Una riga confermata non cambia mai, e una riga riconosciuta in automatico non
    passa a un altro alimento senza revisione. Nessuna versione nuova della ricetta per questo.
    *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
11. **Obiettivi di qualità.** 99% di precisione sugli abbinamenti automatici e 85% di righe senza
    domande, misurati anche su una parte del corpus scritta prima delle regole. *Decisa su delega
    della proprietaria, 18/12/2026, si può cambiare.*
12. **Il cucchiaio generico.** Quando un alimento non ha una conversione sua, un cucchiaio vale
    15 ml (la misura standard) e un cucchiaino 5 ml, sempre come stima. È la scelta più prudente
    per la spesa, perché fa comprare abbastanza; le conversioni già scritte per un alimento (olio
    10 ml) restano e vincono. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
13. **Correzioni sulle ricette di altri.** Una correzione sulla ricetta pubblica di un'altra
    persona vale solo per chi la fa, e arriva all'operatrice come proposta. La mappatura pubblica
    non cambia da sola. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
14. **Chi scrive il corpus.** Le almeno 100 righe tenute da parte le scriviamo noi, prima delle
    regole, e non si guardano mentre si scrivono le regole. Bianca può aggiungerne quando vuole.
    *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
