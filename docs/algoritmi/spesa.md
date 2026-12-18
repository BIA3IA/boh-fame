# La spesa: dai pasti al conto

Progetto, non codice. Risponde alla issue #40: dai pasti scelti (per esempio una settimana del
calendario, #29) si arriva a **cosa comprare, dove e quanto costa**. Il codice parte dopo questo
documento e dopo quello sugli alimenti (#38, `docs/algoritmi/alimenti.md`).

Le scelte che la issue chiedeva alla proprietaria le abbiamo prese noi, **su sua delega**: sono
nel §13 e si possono cambiare. `docs/decisions.md` («La spesa: dai pasti al conto») rimanda qui.

Il testo è scritto per Bianca. Tabelle, nomi di funzioni e migrazioni stanno in fondo,
nell'appendice «Per chi scrive il codice».

Riferimenti: spec §9 (ingredienti), §10 (dispensa), §11 (negozi e prezzi), §12 (motore dei
costi), §15 (liste), §17.2 (confronto negozi), §25 (fixture); `docs/sources.md`; PR #48 (prezzi
delle catene).

In breve:

1. **Si somma prima, si toglie la dispensa dopo, si contano le confezioni alla fine.** Due ricette
   con 200 g di pasta fanno 400 g, e si compra una confezione sola.
2. **Quello che non si sa resta non saputo.** Una quantità in dispensa che non conosciamo non è
   zero e non è «basta»: si chiede. Un prezzo che manca non è zero: la riga resta senza prezzo e il
   totale lo dice.
3. **Il prodotto più economico che va bene, ma la tua scelta vince.** Se scegli una marca, la
   ricordiamo.
4. **Un negozio solo.** Proponiamo di dividere la spesa in due solo se si risparmiano almeno 5 € e
   il secondo negozio è vicino al primo.
5. **Solo prezzi di fonti accese.** Oggi vuol dire i prezzi che scrivi tu (e la demo, etichettata
   come tale). Le catene arrivano una alla volta, dopo il controllo della spec §11.8.

## 1. Parole

| Parola | Cosa vuol dire qui |
|---|---|
| **Pasto** | Una casella del calendario: giorno, momento (pranzo, cena…), una ricetta e quante persone. Oppure una voce libera («pizza fuori»). |
| **Fabbisogno** | Quanto serve di un alimento per tutti i pasti scelti: «spaghetti, 600 g». |
| **Alimento** | Una cosa da mangiare senza marca («guanciale»). Vedi `alimenti.md`. |
| **Prodotto** | Una confezione vera: «Guanciale a fette 150 g» di una marca. |
| **Negozio** | Un supermercato vero (via, città, catena), oppure un negozio online. |
| **Fonte** | Da dove viene un prezzo: tu, la demo, Open Prices, il sito di una catena. Ogni fonte ha uno stato in `docs/sources.md`. |
| **Offerta** | Un prezzo più basso per un periodo, a volte solo con la carta fedeltà. |
| **Copertura** | Quante righe della lista hanno un prezzo: «9 righe su 11». |
| **Freschezza** | Quanto è recente un prezzo. Un prezzo vecchio si vede, ma non prova un budget. |
| **Avanzo** | Quello che resta di una confezione dopo i pasti: compri 500 g, ne usi 100 g, restano 400 g. |

## 2. Cosa c'è già

Il documento parte da `main` (`ddc2f5a`). Molto del lavoro esiste già.

- **Il motore dei costi** (`packages/domain/src/cost/engine.ts`) fa quasi tutto il percorso,
  **per un negozio alla volta**:
  - somma le righe dello stesso alimento, toglie la dispensa una volta sola, prima i fabbisogni
    più precisi («latte intero» prima di «latte»);
  - sceglie per ogni alimento **un formato** di prodotto, quello che costa meno per la quantità
    che serve (non quello che costa meno al chilo);
  - unisce gli alimenti che usano lo stesso prodotto (uova e tuorli) e arrotonda alle confezioni
    una volta sola;
  - calcola tre conti: «Valore degli ingredienti usati», «Spesa partendo da zero», «Da spendere»,
    ognuno con copertura e freschezza;
  - applica le offerte con date note e i prezzi con la carta, se dici di averla;
  - un prezzo a peso variabile vale come stima e non prova il budget.
- **La lista** (`apps/api/src/lists/service.ts`, `packages/domain/src/lists/`) nasce da un solo
  calcolo su tutte le ricette e ne salva una copia immutabile (il «preventivo»). Le righe sono
  divise per reparto. Ricalcolare propone le differenze: le righe scritte a mano restano, le spunte
  non si perdono, una riga già comprata e non più necessaria finisce in «già acquistato, non più
  necessario».
- **Cosa manca**, e questo documento lo progetta:
  - si calcola un negozio alla volta: **nessun confronto** tra negozi e nessuna spesa divisa;
  - si può scegliere un altro prodotto per una riga, ma **la scelta non si ricorda**;
  - la carta fedeltà è **un interruttore solo** nel browser, uguale per tutte le catene;
  - l'avanzo di ogni confezione si calcola, ma **non va da nessuna parte**;
  - i negozi non hanno coordinate (arrivano con #27): non si sa quanto sono lontani;
  - le fonti di prezzi accese sono due: i prezzi tuoi e la demo. Open Prices ed Esselunga sono in
    valutazione (`docs/sources.md`, PR #48).

**Da Mealie** (solo idee: è AGPL e non copiamo codice):

- la lista nasce da una ricetta, da un giorno o da tutto il piano, scalata alle porzioni di ogni
  pasto. **Lo prendiamo**;
- due righe si uniscono se hanno lo stesso alimento, unità convertibili e non sono spuntate. **Lo
  prendiamo**, con le famiglie di `alimenti.md` (§3.2 di quel documento);
- le etichette fanno da reparto. Da noi il reparto c'è già, ed è un dato dell'alimento
  (`alimenti.md` §7.3);
- Mealie non ha prezzi. Quello che segue (prodotti, costi, negozi) è tutto nostro.

## 3. Dai pasti ai fabbisogni

### 3.1 Da dove parte una lista

Una lista nasce da:

- **una ricetta** («Aggiungi alla lista», come oggi);
- **un giorno** o **più giorni del calendario** (#29): «Fai la spesa da lunedì a venerdì»;
- **una scelta di gruppo** (stanza), come oggi.

Ogni pasto porta la sua ricetta, le sue persone e le sue scelte (alternative, opzionali). Le voci
libere («pizza fuori», «avanzi») non entrano nella spesa: la lista le elenca in fondo, «Non nella
spesa: sabato, pizza fuori», così si vede che non le abbiamo dimenticate.

### 3.2 Scalare ogni pasto

Ogni pasto si scala da solo: persone del pasto ÷ porzioni della ricetta (spec §7.4). Se la stessa
ricetta compare due volte nella settimana, sono **due pasti**, e i fabbisogni si sommano.

Gli intervalli («200–250 g») contano con il massimo, e la riga lo dice (spec §9.4).

### 3.3 Sommare

Due righe si sommano se:

1. sono **lo stesso alimento**, oppure una riga sul genitore accetta l'altra («latte» accetta
   «latte intero», `alimenti.md` §3.2);
2. le loro unità **si convertono** nella dimensione di base dell'alimento, con le conversioni
   registrate (`alimenti.md` §5.2). «2 spicchi d'aglio» e «aglio 10 g» diventano entrambi teste
   d'aglio, e si sommano.

Se una conversione manca, le righe restano separate, ognuna con la sua unità («1 filo d'olio»), e
la riga dice «unità non convertibile». Non indoviniamo.

Una riga **già spuntata** non si somma con le nuove: quello che hai già comprato resta com'è (vedi
§8).

### 3.4 Quello che non ha una quantità

- **«Sale q.b.»** non vale zero. In lista diventa «controlla di avere: sale». Per comprarlo serve
  dire «una confezione basta» (spec §9.4).
- **Nessuna quantità** («olio per friggere»): la riga c'è, senza numero, e chiede la stessa cosa.
- **Gli opzionali** contano solo se li attivi nel pasto.

### 3.5 Esempio: una settimana

Ricette e prezzi di questo esempio sono **inventati per spiegare**. Valgono anche per i test (§9).

| Pasto | Ricetta (porzioni) | Persone | Scala |
|---|---|---:|---:|
| Lunedì cena | Carbonara (2) | 2 | 1 |
| Mercoledì cena | Amatriciana (2) | 4 | 2 |
| Venerdì pranzo | Frittata di cipolle (4) | 2 | 0,5 |
| Sabato cena | «pizza fuori» | — | — |

| Alimento | Carbonara | Amatriciana ×2 | Frittata ×0,5 | **Fabbisogno** |
|---|---:|---:|---:|---:|
| spaghetti | 200 g | 2 × 200 g | — | **600 g** |
| guanciale | 150 g | 2 × 100 g | — | **350 g** |
| uova | 2 | — | 0,5 × 8 | **6 pezzi** |
| pecorino | 60 g | 2 × 40 g | 0,5 × 60 g | **170 g** |
| pomodori pelati | — | 2 × 400 g | — | **800 g** |
| cipolle | — | — | 0,5 × 300 g | **150 g** |
| pepe nero | q.b. | — | — | **q.b.** |
| sale fino | — | — | q.b. | **q.b.** |

«Pizza fuori» compare in fondo alla lista, fuori dalla spesa.

## 4. Meno la dispensa

### 4.1 Quale dispensa

- Una lista usa **una dispensa sola**: la tua, oppure quella di una tua casa.
- Una lista di casa usa solo le dispense di quella casa (`condivisione.md` §7.4).
- Dispense diverse **non si sommano mai**: il latte a Milano non è il latte dai tuoi.

### 4.2 Si toglie solo quello che si sa

| In dispensa | Cosa facciamo |
|---|---|
| **Quantità nota** («spaghetti 500 g») | Si toglie, fino al fabbisogno. |
| **C'è, quantità ignota** («uova: ci sono») | **Si chiede.** Non si toglie niente finché non rispondi. |
| **«Basta per questa spesa»**, già confermato | Si toglie tutto il fabbisogno, ma solo quello confermato: se poi aumentano persone o pasti, si chiede di nuovo (spec §10.2). |
| **Finito** o assente | Niente da togliere. |
| **Scaduto** secondo la data che hai scritto | Non conta, e la riga dice «scaduto il 12/12: controlla». Non lo buttiamo noi. |

Prima i fabbisogni più precisi: il latte intero in dispensa copre prima «latte intero» e poi
«latte» (spec §10.4, fixture E).

### 4.3 Le domande

Quando una quantità non si sa, la lista non indovina. Prima di contare le confezioni mostra una
card sola, «Prima di fare i conti», con una domanda per riga:

> **Uova** — ne servono 6. In dispensa ci sono, ma non sappiamo quante.
> [Bastano] [Ne ho ___] [Comprale tutte]

Regole:

- si chiede **solo dove la risposta cambia la spesa**. Se un alimento non serve, la sua quantità
  ignota non disturba;
- «Ne ho ___» scrive la quantità anche nella dispensa, così la prossima volta non si chiede;
- **saltare è permesso**. La riga resta «da controllare», **senza prezzo**, e il totale lo dice
  («2 righe da controllare»). Non contiamo la riga come comprata, e nemmeno come già in casa;
- per sale, pepe e simili («q.b.»): [Ne ho abbastanza] [Compra una confezione].

### 4.4 Pasti già in calendario

Quando fai la spesa per venerdì e sabato, in dispensa c'è anche quello che serve **a mercoledì**,
che non hai ancora cucinato. Senza attenzione la lista di venerdì lo conterebbe due volte.

Per questo, quando una lista nasce dal calendario, i pasti **non ancora cucinati** dello stesso
calendario, che vengono **prima** dei giorni della lista e usano la stessa dispensa, prenotano la
loro parte. La lista lo mostra: «Spaghetti: 500 g in dispensa, 200 g servono già a mercoledì».
Puoi togliere la prenotazione con un tocco. Fuori dal calendario resta la regola della spec: due
liste aperte possono contare sulle stesse scorte, e la lista lo dice (spec §10.4).

### 4.5 Esempio, continua

In dispensa: spaghetti 500 g; uova «ci sono»; pomodori pelati 400 g; sale «c'è».

- spaghetti: 600 − 500 = **100 g** da comprare;
- uova: si chiede. Rispondi «Ne ho 2»: **4** da comprare;
- pelati: 800 − 400 = **400 g**;
- sale: «Ne ho abbastanza». Pepe: «Compra una confezione»;
- guanciale, pecorino, cipolle: tutto da comprare.

## 5. Dall'alimento al prodotto

### 5.1 Quali prodotti vanno bene

Per ogni alimento si guardano i prodotti **abbinati e approvati** (spec §9.6): quelli del catalogo
più quelli che hai abbinato tu. Un prodotto va bene se:

- è l'alimento giusto, o un figlio accettato (`alimenti.md` §3.2);
- ha le caratteristiche richieste dalla ricetta («fresco», «bio» se è obbligatorio);
- non è segnato **non disponibile** in quel negozio. «Disponibilità non nota» va bene, e lo diciamo;
- ha una quantità utilizzabile che si confronta con il fabbisogno (un barattolo di ceci da 400 g ne
  dà 240 sgocciolati, spec §9.3).

Un nome simile non basta: «panna da montare» non è «panna da cucina».

### 5.2 Quale prodotto

**Di default, quello che costa meno per la quantità che serve** (spec §12.3), tra quelli che vanno
bene. A parità: la marca che preferisci, poi meno avanzo, poi il prezzo più recente.

**La tua scelta vince** (decisione 2). Nella riga della lista, «Cambia prodotto» mostra le
alternative con prezzo, prezzo al chilo e avanzo. Quando ne scegli una:

- la ricordiamo **per quell'alimento e quella catena**: la prossima volta da Esselunga il
  guanciale è di nuovo quello;
- se quel prodotto nel negozio scelto non c'è, o non ha un prezzo, cerchiamo **la stessa marca**
  in un altro formato; se non c'è nemmeno quella, torniamo al più economico e la riga lo dice:
  «La tua marca qui non c'è»;
- la riga mostra la differenza: «La tua scelta: +0,40 € rispetto al più economico»;
- «Torna al più economico» cancella la scelta.

La preferenza non vince mai su un allergene, su una caratteristica obbligatoria o su un prodotto
non disponibile.

Di chi è la scelta: in una lista personale è tua; in una lista di casa è **della casa**, la cambia
chiunque ci viva, e la riga dice chi l'ha scelta (decisione 6).

### 5.3 Confezioni

Si compra a confezioni intere: **servono 300 g, si compra il pacco da 500 g**.

- Per ogni alimento si sceglie **un formato** e se ne prendono quante servono. Non cerchiamo
  combinazioni di formati diversi (1 kg + 500 g): la UI dice «la più conveniente tra quelle
  confrontate», non «il minimo assoluto» (spec §12.4, fixture B).
- Se due alimenti usano lo stesso prodotto (uova per la frittata e tuorli per la carbonara), si
  sommano **prima** di arrotondare.
- **A peso variabile** («circa 500 g»): il prezzo è una stima, la riga dice «circa», e il totale non
  può dire «entro il budget» (spec §12.5).
- **Sfuso**, con un passo minimo: si arrotonda al passo (100 g in 100 g).

### 5.4 Esempio, continua

Prodotti del **Negozio A** (inventato):

| Alimento | Serve | Formati | Scelta | Spesa | Avanzo |
|---|---:|---|---|---:|---:|
| spaghetti | 100 g | 500 g a 0,89 € (1,78 €/kg); 1 kg a 1,59 € (1,59 €/kg) | 1 × 500 g | 0,89 € | 400 g |
| guanciale | 350 g | 150 g a 2,49 €; 250 g a 3,79 € | 3 × 150 g | 7,47 € | 100 g |
| uova | 4 | 6 a 1,99 €; 10 a 2,99 € | 1 × 6 | 1,99 € | 2 uova |
| pecorino | 170 g | 200 g a 3,60 € | 1 × 200 g | 3,60 € | 30 g |
| pelati | 400 g | 400 g a 0,79 € | 1 × 400 g | 0,79 € | — |
| cipolle | 150 g | rete 1 kg a 1,49 € | 1 rete | 1,49 € | 850 g |
| pepe nero | una confezione | 50 g a 1,29 € | 1 × 50 g | 1,29 € | non si sa |
| **Da spendere** | | | | **17,52 €** | |

Tre cose da notare:

- gli spaghetti da 1 kg costano meno al chilo, ma per 100 g si spende meno con il pacco da 500 g;
- per il guanciale, 150 g + 250 g (400 g a 6,28 €) costerebbe meno di 3 × 150 g: è una
  combinazione di formati, e non la cerchiamo (§5.3);
- l'avanzo del pepe «non si sa»: non sappiamo quanto ne userai. Non è zero.

### 5.5 Gli avanzi vanno in dispensa

Ogni riga mostra l'avanzo previsto: «ne restano circa 400 g». Finché non fai la spesa è solo una
previsione, non una scorta (spec §17.4).

Dopo la spesa, «Aggiungi gli acquisti alla dispensa» (spec §10.5):

- propone un lotto per ogni riga spuntata, con **quello che hai comprato** (1 pacco da 500 g), non
  solo l'avanzo. Le quantità si correggono prima di confermare;
- la scadenza è proposta dalla durata dell'alimento (`alimenti.md` §7.4), e la confermi tu;
- poi «Ho cucinato» su ogni pasto toglie quello che il pasto usa. Alla fine della settimana in
  dispensa resta proprio l'avanzo;
- i pasti della settimana prenotano la loro parte (§4.4), così la lista della settimana dopo non
  conta come libero quello che serve ancora.

Il resto (quanto dura, quando ricomprare, cosa cucinare con quello che sta per scadere) è il
documento del frigo, #41.

## 6. Il costo in un negozio

### 6.1 Quali prezzi ha un negozio

Un negozio vero (da #27: catena, indirizzo, posizione) può avere prezzi da più parti:

1. **del negozio stesso**: quelli che hai scritto tu lì, o una fonte che dà i prezzi di quel punto
   vendita (Open Prices per negozio, Aldi per punto vendita);
2. **della catena**, uguali per più negozi: Esselunga online, le offerte nazionali di Penny.

Si usano prima i prezzi del negozio, poi quelli della catena, e la riga dice sempre da dove viene
il prezzo («Inserito da te, 14/12», «Esselunga online, oggi»).

Un prezzo del sito online usato per un negozio fisico (Esselunga) è **indicativo**: in negozio può
essere diverso (le condizioni di Esselunga dicono che la vendita online ha prezzi suoi). Vale come
stima, e non prova il budget (decisione 9).

### 6.2 Tutta la lista, in ogni negozio

Si calcola **la stessa lista** in ogni negozio: stessi fabbisogni, stessa dispensa, stesse scelte
(spec §17.2). Il conto della lista è «Da spendere», quello che manca dopo la dispensa.

### 6.3 Copertura

«**9 righe su 11 con un prezzo**». Conta le righe, non i soldi: non diciamo «80% del costo»
(spec §12.8). Per ogni riga senza prezzo si dice perché:

| Motivo | Cosa vedi | Cosa puoi fare |
|---|---|---|
| Nessun prodotto abbinato | «Qui non sappiamo cosa comprare» | Scegli un prodotto |
| Prodotto senza prezzo | «Prezzo mancante» | Scrivi il prezzo |
| Non disponibile | «Non disponibile qui» | Scegli un altro prodotto, o compralo altrove |
| Quantità da controllare | «Da controllare» | Rispondi alla domanda (§4.3) |

Il totale si legge così: «**17,52 €**» se tutte le righe hanno un prezzo; «**15,20 € + 2 righe senza
prezzo**» altrimenti. Mai un totale «completo» con buchi dentro.

### 6.4 Freschezza

Ogni fonte dice per quanto un prezzo è fresco (`docs/sources.md`): i prezzi tuoi 7 giorni, le
fonti automatiche 24 ore, la demo un anno. Un prezzo più vecchio:

- **si vede**, con la sua data: «3,60 €, del 2/12»;
- **non prova il budget**: con un prezzo vecchio il budget non dice mai «entro». Al massimo
  «oltre», se i soli prezzi freschi lo superano già; altrimenti «non sappiamo» (spec §12.7);
- si rinfresca con un tocco: «L'ho visto oggi a 3,60 €» crea un prezzo nuovo tuo.

### 6.5 Offerte e carte fedeltà

Come nel motore di oggi e nell'adapter Esselunga (PR #48):

| Offerta | Si applica? |
|---|---|
| Sconto per tutti, con date note | Sì, se è valida **il giorno della spesa** |
| Prezzo con la carta (Fìdaty, PENNYCard, Lidl Plus…) | Solo se hai detto di avere **quella** carta |
| «Quantità limitata», «max 1 pezzo» | No: si mostra, non si applica |
| Senza date, o con un codice che non conosciamo | No: si mostra, non si applica |
| 3×2, coupon, soglie di spesa | No, finché non c'è una regola provata (spec §12.6) |
| Scaduta | No: torna il prezzo pieno |

Due cose nuove:

- **Le carte sono per catena** (decisione 7). Oggi c'è un interruttore solo, «ho la carta», nel
  browser. Diventa una lista nel tuo account: «Ho la Fìdaty», «Ho la PENNYCard». Mai il numero
  della carta.
- **Il giorno della spesa.** Se scrivi quando fai la spesa («sabato»), le offerte si guardano a
  quel giorno: un'offerta che finisce giovedì non abbassa la spesa di sabato, e la riga lo dice:
  «In offerta fino a giovedì». Senza un giorno, vale oggi.

Le offerte non si sommano tra loro: vale il prezzo più basso che si può applicare.

### 6.6 Le fonti di sole offerte

Penny, Lidl ed Eurospin, per ora, danno quasi solo i prezzi in offerta della settimana (PR #48). Un
prezzo in offerta da solo non basta a fare la spesa: tra una settimana non c'è più, e non sappiamo
quanto costa il resto. Quindi (decisione 3):

- un'offerta di queste fonti **si applica sopra un prezzo pieno** dello stesso prodotto nello
  stesso negozio, che venga da un'altra fonte (i prezzi tuoi, Open Prices, una fonte completa);
- **senza prezzo pieno non conta**: non entra nel totale e non dà copertura. Si vede come
  suggerimento: «Da Penny il guanciale è in offerta a 1,99 € fino a domenica, ma non conosciamo i
  suoi prezzi normali»;
- il **prezzo barrato** di un volantino non è un prezzo pieno: è il prezzo più basso dei 30 giorni
  prima dell'offerta, non quello che pagherai dopo.

### 6.7 Prezzo al chilo

Il prezzo al chilo (o al litro, o al pezzo) si mostra **per confrontare** accanto a ogni prodotto
in «Cambia prodotto»: «1,59 €/kg». **Non** decide quale prodotto comprare: decide la spesa per la
quantità che serve (§5.4, spaghetti).

Si calcola dalla quantità utilizzabile (i ceci sgocciolati, non il barattolo). Per un prodotto a
peso variabile è quello che dice la fonte, con «circa».

## 7. Dove comprare

### 7.1 Un negozio solo

Di default si compra **in un negozio solo** (decisione 1). Si confrontano i negozi che hai scelto e
quelli vicini (#27) che hanno almeno un prezzo, in quest'ordine:

1. **prima chi ha tutte le righe con un prezzo**. Un negozio con un buco non vince solo perché il
   suo subtotale è più basso (spec §17.2);
2. poi il totale più basso;
3. poi i prezzi più freschi;
4. poi il più vicino.

La pagina mostra il primo, e sotto «Altri negozi» con totale, copertura, data dei prezzi e
distanza. Se nessun negozio ha tutto, si mostra quello con più righe, e per ogni riga che manca si
dice chi ce l'ha (§7.3).

### 7.2 Due negozi, solo se conviene

Si propone di dividere la spesa in due solo se **tutte e due** le condizioni valgono (decisione 1):

- si risparmiano **almeno 5 €** rispetto al miglior negozio singolo;
- il secondo negozio è **entro 1 km dal primo**, in linea d'aria.

Perché così: un secondo negozio costa tempo, strada e fatica, che non sappiamo misurare per
tutti. Invece di inventare un costo del tragitto, usiamo una soglia chiara. Le due soglie si
cambiano nelle impostazioni («Vale un secondo negozio se risparmio almeno ___ €, entro ___ km»);
con 0 € la proposta si spegne.

Come si calcola:

- si prova ogni coppia di negozi vicini con prezzi; ogni riga va nel negozio dove costa meno;
- conta solo una coppia che copre **tutta** la lista, con prezzi freschi e non stimati: un
  risparmio su prezzi vecchi non è un risparmio;
- mai più di due negozi;
- i negozi online non entrano nella coppia: consegna e minimo d'ordine cambiano il conto, e non li
  conosciamo (spec §12.9).

La proposta dice cosa comprare dove: «Dividi in due e risparmi 6,50 €: guanciale, pecorino e
spaghetti da B (600 m da A), il resto da A».

### 7.3 Quando un negozio non ha un prodotto

La riga resta nella lista, senza prezzo, e dice cosa fare (§6.3). Se un negozio vicino ce l'ha, lo
dice: «Da B: 2,49 €». È un'informazione, non una proposta di dividere la spesa: la proposta
segue solo le regole del §7.2.

### 7.4 Esempio, continua

Negozio B (inventato), a 600 m da A:

| Alimento | A | B | Più conveniente |
|---|---:|---:|---|
| spaghetti | 0,89 € | 0,79 € | B (−0,10) |
| guanciale | 7,47 € | 5,67 € | B (−1,80) |
| uova | 1,99 € | 2,19 € | A |
| pecorino | 3,60 € | 2,90 € | B (−0,70) |
| pelati | 0,79 € | 0,85 € | A |
| cipolle | 1,49 € | 1,69 € | A |
| pepe nero | 1,29 € | — | solo A |
| **Totale** | **17,52 €**, 7 su 7 | **14,09 € + 1 riga senza prezzo** | |

- **Vince A.** B ha un subtotale più basso, ma non sappiamo quanto costa il pepe da B.
- **Dividere?** Da B spaghetti, guanciale e pecorino (9,36 €), da A il resto (5,56 €): 14,92 €.
  Si risparmiano 2,60 €, sotto i 5 €: **nessuna proposta**. In «Altri negozi» si legge «Da B
  risparmieresti 2,60 € su 3 prodotti».
- Una spesa più grande, con lo stesso B: A 58,40 €, coppia A + B 51,90 €. Risparmio 6,50 € e B a
  600 m: **la proposta compare**. Se B fosse a 2 km, no.

## 8. Quando si ricalcola

Un preventivo salvato non cambia mai (spec §12.11). Ricalcolare vuol dire farne uno nuovo e
**proporre le differenze**, che applichi tu (spec §15.3). Le righe scritte a mano restano sempre, e
una spunta non si perde mai.

| Cosa cambia | Cosa si aggiorna | Cosa ti diciamo |
|---|---|---|
| **Pasti** (aggiungi o togli un pasto, cambi le persone) | Fabbisogni, confezioni, prezzi | La proposta: «+1 confezione di guanciale, −pelati». Una riga già comprata che non serve più va in «già acquistato, non più necessario»; se serve di più, «da integrare: 100 g» |
| **Dispensa** (nuovi lotti, «Ho cucinato», una risposta alle domande) | Quanto manca | Se la lista è aperta: «La dispensa è cambiata: ricalcolo?» |
| **Prezzi** (aggiornamento di una fonte, un prezzo scritto da te) | Solo i prezzi delle righe non spuntate | Aprendo la lista, se il preventivo ha più di 15 minuti: si ricalcola in silenzio e, se il totale cambia, «I prezzi sono cambiati: +1,20 €» con [Aggiorna] |
| **Un'offerta che scade** prima del giorno della spesa | Il prezzo di quella riga | «L'offerta sul guanciale finisce domani» |
| **Negozio** | Prodotti, prezzi, scelte di marca ripescate per quella catena | Un preventivo nuovo, subito |
| **Scelta di marca** | Quella riga | Subito |
| **Catalogo** (una conversione nuova, un abbinamento approvato) | Al prossimo ricalcolo | Niente, salvo che il totale cambi |
| **Una fonte spenta o in errore** | I suoi prezzi non sono più freschi | «Prezzi Esselunga non aggiornati da ieri» |

**Durante la spesa**, dalla prima spunta in poi, la lista non cambia struttura da sola: niente
righe che appaiono o spariscono mentre sei in corsia. I prezzi delle righe spuntate restano quelli
di quando le hai spuntate. Per cambiare c'è [Ricalcola], a mano.

Niente notifiche push (spec §3.2): gli avvisi si vedono nell'app, nella lista.

## 9. Come si prova

### 9.1 Liste di prova

Tutti i casi usano **dati sintetici**: negozi «Negozio A», «Negozio B», «Negozio C», prodotti e
prezzi inventati. Nessun prezzo vero di una catena, nessun dato personale. I casi che usano la demo
restano etichettati `demo`.

| Caso | Situazione | Risultato atteso |
|---|---|---|
| **S1** Settimana | L'esempio del §3.5 | Fabbisogni della tabella del §3.5; «pizza fuori» in «Non nella spesa» |
| **S2** Stessa ricetta due volte | Carbonara lunedì per 2 e giovedì per 3 | Un fabbisogno solo, scala 1 + 1,5: spaghetti 500 g, una riga |
| **S3** Dispensa | Spaghetti 500 g noti, uova «ci sono» | Spaghetti 100 g; uova: una domanda. Domanda saltata: riga «da controllare», senza prezzo, totale non completo |
| **S4** Confezioni | Fixture B della spec: 300 g, 750 g, 1.100 g | 1 × 500 g a 1,20 €; 1 × 1 kg a 2,00 €; 3 × 500 g a 3,60 € (non 1 kg + 500 g) |
| **S5** Marca | Scelta «Marca X» per il guanciale da A | Da A: Marca X anche se costa di più, con la differenza. Da B, dove Marca X non c'è: il più economico e «La tua marca qui non c'è» |
| **S6** Copertura | A: 17,52 € completo; B: 14,09 € + 1 riga senza prezzo | Vince A |
| **S7** Due negozi | Risparmio 6,50 €, B a 600 m / 4,40 € a 600 m / 6,50 € a 2 km / 6,50 € con un prezzo vecchio | Proposta / no / no / no |
| **S8** Offerte | Sconto con date; prezzo con carta senza e con la carta di quella catena; carta di un'altra catena; «max 1 pezzo»; offerta che finisce giovedì e spesa sabato | Applicato; pieno, poi carta; pieno; pieno, mostrata; pieno, «fino a giovedì» |
| **S9** Sole offerte | Offerta su un prodotto senza prezzo pieno; poi con un prezzo pieno tuo nello stesso negozio | Non conta, suggerimento; poi offerta applicata |
| **S10** Freschezza | Budget 20 €, prezzi completi 17,52 € ma uno di 10 giorni fa (fonte manuale, 7 giorni) | Budget «non sappiamo», mai «entro» |
| **S11** Avanzi | Spaghetti: 100 g serviti, 500 g comprati | Avanzo previsto 400 g; «Aggiungi gli acquisti» propone un lotto da 500 g; dopo «Ho cucinato» ne restano 400 g |
| **S12** Calendario | Lista per venerdì, mercoledì non cucinato usa 200 g di spaghetti dalla stessa dispensa | 200 g prenotati e mostrati; tolta la prenotazione, la lista cambia |
| **S13** Durante la spesa | Una riga spuntata, poi cambia un prezzo | La riga spuntata tiene il suo prezzo; nessuna riga cambia da sola |
| **S14** Demo | Negozio demo con `DEMO_MODE=true`; negozio vero | Preventivo etichettato `demo`; nessun prezzo demo in un negozio vero |
| **S15** Peso variabile | Cipolle sfuse «circa 1 kg» | Riga «circa», totale stimato, budget mai «entro» |

### 9.2 Proprietà da verificare sempre

Oltre ai casi, test che provano regole generali con molte liste generate a caso (come
`properties.test.ts` di oggi):

- **niente zeri inventati**: una quantità o un prezzo sconosciuti non diventano mai 0;
- **sommare prima non raddoppia**: con lo stesso prodotto, la lista di più pasti non compra mai
  più confezioni della somma delle liste dei singoli pasti (fixture C della spec);
- **dividere non peggiora**: una coppia proposta costa sempre almeno la soglia in meno del miglior
  negozio singolo;
- **un buco non vince**: un negozio incompleto non è mai primo davanti a uno completo;
- **le soglie sono monotone**: alzare la soglia dei soldi o abbassare quella dei km non fa mai
  comparire una proposta che prima non c'era;
- **stesso input, stesso risultato**: totali e scelte non dipendono dall'ordine dei pasti o dei
  negozi.

### 9.3 Prezzi veri

I prezzi veri entrano solo da fonti accese in `docs/sources.md`. Un test non chiama mai il sito di
una catena. Il controllo di una fonte vera (spec §11.8: almeno 20 prodotti confrontati a mano) lo
fa una persona, e lo annota in `docs/sources.md` con data e prodotti.

## 10. Le fonti dei prezzi, oggi

| Fonte | Stato | Cosa dà alla spesa |
|---|---|---|
| **demo** | accesa, solo con `DEMO_MODE=true` | Due negozi inventati, per provare. Sempre etichettata «demo» |
| **I prezzi tuoi** (`manual`) | accesa | Il prezzo di un prodotto in un negozio, privato. Fresco 7 giorni |
| **Open Prices** | in valutazione | Niente finché non passa il controllo (in Langa oggi zero negozi) |
| **Esselunga** online | in valutazione, adapter spento (PR #48) | Niente finché la proprietaria non fa il confronto (decisione 4) |
| **Aldi** | prossima candidata, nessun adapter | Prezzi per punto vendita, quando ci sarà |
| **Penny, Lidl** | dopo Aldi, solo offerte | Offerte sopra un prezzo pieno (§6.6) |
| **Eurospin** | solo offerte, non in programma | Come sopra |
| Coop, Conad, Carrefour, Pam | non fattibili oggi (PR #48) | — |

Una fonte in valutazione **non compare mai** nel sito. Quando una fonte si accende, chi lo fa
scrive data, campione e motivo in `docs/sources.md`.

## 11. Ordine di lavoro

Ogni passo è una PR con i suoi test, e ogni migrazione aggiunge senza togliere (così il ritorno
automatico alla versione precedente funziona, `docs/deploy.md`).

1. **Fabbisogni dal calendario** (dopo #29): pasti → lista, voci libere in «Non nella spesa», la
   stessa ricetta più volte (S1, S2). Correzioni del motore elencate in A.10.
2. **Domande sulla dispensa** e prenotazioni del calendario (S3, S12).
3. **Scelte di marca ricordate** (S5).
4. **Carte per catena e giorno della spesa** (S8).
5. **Confronto tra negozi** e proposta dei due negozi, dopo #27 per le distanze (S6, S7).
6. **Avanzi in dispensa** con «Aggiungi gli acquisti», insieme al frigo (#41) (S11).
7. **Ricalcolo** con i nuovi inneschi e il blocco durante la spesa (S13).
8. **Fonti di sole offerte**, quando arriva Penny o Lidl (S9).

## 12. Fuori da questo documento

- Ordinare online, costi di consegna, minimo d'ordine: la spesa riguarda gli ingredienti
  (spec §12.9).
- Combinazioni di formati (1 kg + 500 g), 3×2, coupon, soglie di carrello: R2 (spec §12.4, §12.6).
- Più di due negozi, percorsi, costo del carburante o del tempo.
- Quanto dura un alimento, quando ricomprare, cosa cucinare con gli avanzi: #41 e #30.
- Leggere gli scontrini (spec §17.6).

## 13. Decisioni

La proprietaria ha affidato a noi le scelte di questo documento. Le abbiamo prese così. Ognuna si
può cambiare: basta dirlo, e il documento si aggiorna prima del codice.

1. **Un negozio o due?** Un negozio solo di default. Proponiamo di dividere la spesa in due solo se
   si risparmiano **almeno 5 €** rispetto al miglior negozio singolo e il secondo negozio è **entro
   1 km dal primo**. Mai più di due negozi; le soglie si cambiano nelle impostazioni (§7.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
2. **Marche.** Di default il prodotto **più economico tra quelli che vanno bene**. Quando scegli
   un prodotto, lo ricordiamo per quell'alimento e quella catena; se lì non c'è, la stessa marca in
   un altro formato, poi di nuovo il più economico (§5.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
3. **Le catene dopo Esselunga.** Prima **Aldi**, poi **Penny** e **Lidl**. Le fonti di sole offerte
   (Penny, Lidl, Eurospin) si usano solo come offerte **sopra un prezzo pieno** di un'altra fonte,
   mai come unico prezzo (§6.6).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
4. **Esselunga.** Usiamo l'API del sito, come la proprietaria aveva già deciso («per me possiamo
   anche usare le API del sito», `docs/decisions.md`). La fonte resta **`evaluating`** finché la
   proprietaria **stessa** non fa il confronto della spec §11.8: verifica il suo indirizzo sul
   sito e confronta almeno 20 prodotti con quello che vede per il suo negozio. Gli agenti non
   possono farlo: serve il suo indirizzo, e il sito chiede un reCAPTCHA che non aggiriamo.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Quantità ignote in dispensa.** Si chiede, con una card sola e solo dove la risposta cambia la
   spesa. Una domanda saltata lascia la riga «da controllare», senza prezzo: né comprata né in casa
   (§4.3).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
6. **Di chi sono le scelte di marca.** Di chi possiede la lista: tue nelle liste personali, della
   casa nelle liste di casa, con il nome di chi ha scelto (§5.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
7. **Carte fedeltà.** Una per catena, nel tuo account («Ho la Fìdaty»), al posto dell'interruttore
   unico nel browser. Mai il numero della carta (§6.5).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
8. **Pasti già in calendario.** I pasti non ancora cucinati che vengono prima della lista e usano
   la stessa dispensa prenotano la loro parte, e lo si vede; la prenotazione si toglie con un tocco
   (§4.4).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
9. **Prezzi online in un negozio fisico.** Un prezzo del sito online usato per un negozio fisico
   della stessa catena è indicativo: si vede, ma non prova il budget (§6.1).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*

## Appendice: per chi scrive il codice

### A.1 Dove va il codice

- Tutto il calcolo resta **puro** in `packages/domain` (niente React, ORM o HTTP): una cartella
  nuova `packages/domain/src/shopping/` per pasti → ricette del motore, domande sulla dispensa,
  prenotazioni del calendario, confronto tra negozi e proposta dei due negozi.
- Il motore (`cost/engine.ts`) si **estende**, non si riscrive: un negozio per chiamata come oggi.
  Il confronto chiama `computeQuote` una volta per negozio.
- Contratti prima (`packages/contracts`, Zod): `StoreComparison`, `SplitSuggestion`,
  `PantryQuestion`, `ProductPreference`, `LoyaltyCard`, `OfferHint`, e il campo `shoppingDate`
  nelle richieste di lista.
- L'API carica, controlla l'accesso (ogni query filtra per il principal della sessione, o per la
  casa con il filtro di `condivisione.md` A.1) e chiama il dominio.

### A.2 Pasti → motore

- Ogni pasto diventa un `EngineRecipe` con la sua `scale` (`scaleFactor` di oggi, persone del
  pasto / porzioni della ricetta).
- La stessa revisione può comparire in più pasti. Oggi `buildRequirements` somma `req.scale` una
  sola volta per `recipeVersionId` (`recipesSeen`): con due pasti uguali la scala delle conferme
  «basta per questa spesa» sarebbe metà del vero. Si conta per **pasto** (indice nell'array), non
  per revisione.
- Le voci libere non arrivano al motore; la lista le salva in una sezione a parte.
- Il calendario passa anche i pasti precedenti non cucinati sulla stessa dispensa (A.6).

### A.3 Sommare nella dimensione dell'alimento

Oggi il gruppo è `ing:<accettati>:<dimensione della riga>`: «aglio 10 g» (massa) e «2 spicchi»
(conteggio) fanno due requisiti. Con un negozio si uniscono comunque sul prodotto (stesso SKU, un
solo arrotondamento), senza negozio restano due righe. Con `toBase` di `alimenti.md` §11 ogni riga
va nella **dimensione di base dell'alimento** prima di raggruppare; se `toBase` dà `null` la riga
resta un requisito a sé con `unit_not_convertible`. Le conversioni stimate marcano il requisito,
e il budget le tratta come stime (`alimenti.md` §5.2).

### A.4 Preferenze di prodotto

- Tabella nuova `product_preferences`: `owner_principal_id` **oppure** `household_id` (check: uno
  solo, come i padroni di `condivisione.md`), `ingredient_id`, `retailer_id` (nullable = ogni
  catena), `product_id` (nullable), `brand` (nullable), `chosen_by`, `updated_at`. Unica su
  (padrone, alimento, catena).
- Nel motore: `EngineInput.preferences: Record<requirementId, { productId?: string; brand?: string }>`.
  In `Selector.select`, dopo i filtri di disponibilità: prima il prodotto preferito se è tra i
  candidati con prezzo; poi i candidati di quella marca; poi tutti. Il risultato dice quale dei
  tre casi è successo, per la riga «La tua marca qui non c'è».
- Lo spareggio della spec (§12.3: «preferenza esplicita di marca se presente», poi avanzo, poi
  recenza, poi id) oggi non ha la marca: va aggiunta tra `exactCost` e `leftover`.
- `productOverrides` per richiesta resta, per «prova questo prodotto» senza salvarlo.

### A.5 Carte per catena, giorno della spesa, fonti di sole offerte

- **Carte**: tabella `loyalty_cards (principal_id, retailer_id)`, nessun numero. `loyaltyEligibility:
  boolean` diventa `loyaltyRetailerIds: string[]`; l'osservazione porta il `retailerId` del suo
  contesto. Il preferito del browser `loyalty` resta per un rilascio come riserva, poi sparisce.
- **Catena del contesto**: `sales_contexts` oggi ha `store_id` o `area`. I contesti di catena
  (Esselunga online, Penny nazionale) non hanno un negozio: colonna nuova, nullable,
  `sales_contexts.retailer_id`.
- **Giorno della spesa**: `EngineInput.shoppingAt` (default `now`). `applyPromotion` usa
  `shoppingAt` per le date dell'offerta; `isFresh` resta su `now` (l'età di un prezzo si misura
  da oggi). `recheckAfter` tiene conto delle offerte che finiscono prima di `shoppingAt`.
- **Sole offerte**: nella `policy` del provider (jsonb, nessuna migrazione) `priceRole: "full" |
  "offers_only"`. In `loadMarket`, le osservazioni `offers_only` non sono mai prezzi base: si
  uniscono come `promotion` all'osservazione base dello stesso prodotto in un contesto della
  stessa catena, se esiste ed è ammissibile; altrimenti finiscono in `offerHints` per la UI. Oggi
  `latestObservations` prende l'ultima osservazione qualunque sia la fonte: con queste fonti va
  filtrata. Il prodotto è lo stesso se coincide la riga di `products` (codice della catena in
  `provider_product_mappings.external_code`, PR #48): un prezzo pieno scritto a mano per un
  prodotto Penny si attacca a quella riga, scelta dalla lista delle offerte.
- **Prezzi di catena in un negozio fisico** (decisione 9): quando un negozio usa un contesto di
  catena con canale `online`, le celle di quel contesto sono `indicative` (come il peso
  variabile): entrano in `estimatedTotalCents`, non in `totalCents`.

### A.6 Dispensa: domande e prenotazioni

- **Domande**: dai requisiti con `status: "to_confirm"` si costruiscono le `PantryQuestion`, solo
  per quelli che cambiano il conto «Da spendere» (cioè con `missing === null` per
  `pantry_quantity_unknown`, e i `quantity_unknown` di q.b.). Le risposte sono le
  `SufficiencyConfirmation` di oggi (`sufficient`, `not_enough`, `one_package`) più «Ne ho ___»,
  che scrive il lotto con un `inventory_events` di correzione e poi ricalcola.
- **Prenotazioni**: funzione pura `commitPantry(lots, earlierMeals, conversions)`. Esegue
  l'allocazione del motore per i pasti precedenti non cucinati sulla stessa dispensa e restituisce
  le capacità residue dei lotti, più l'elenco «prenotato da» per la UI. La lista passa al motore i
  lotti ridotti. Con la prenotazione tolta, i lotti interi.

### A.7 Confronto e due negozi

- `compareStores(baseInput, contexts[])`: un `computeQuote` per contesto, con gli stessi
  fabbisogni, dispensa, conferme e preferenze. Ordine: `coverage === "complete"` prima, poi
  `missingPurchase.totalCents` (null dopo i numeri), poi freschezza (`fresh` > `mixed` > `stale`),
  poi distanza, poi id del contesto.
- `suggestSplit(results, distances, policy)`, puro. `policy` di default
  `{ minSavingCents: 500, maxDistanceMeters: 1000, maxStores: 2 }`, dalle impostazioni della
  persona.
  - Per ogni coppia (A, B) di contesti **fisici**, entro `maxDistanceMeters`, si assegna ogni
    gruppo di acquisto al negozio con la cella `missing_purchase` più bassa. Contano solo celle
    `priced`, non `indicative`, `fresh`. Un gruppo è l'insieme dei requisiti che in **almeno uno**
    dei due negozi condividono un prodotto (uova + tuorlo): si assegna intero, sommando le sue
    celle in ciascun negozio.
  - Il costo di un gruppo dipende solo dal suo negozio (le confezioni si arrotondano per prodotto
    e per negozio), quindi l'assegnazione riga per riga è ottima per la coppia.
  - La coppia vale se copre tutti i gruppi e se `miglioreSingolo.totalCents − coppia ≥
    minSavingCents`, con `miglioreSingolo` completo e fresco. Se nessun negozio singolo è completo,
    non si propone niente: si mostrano gli «altri negozi» per riga (§7.3).
  - Coppie da provare: al massimo 8 negozi con prezzi, quindi 28 coppie. Spareggio: risparmio
    maggiore, poi distanza minore, poi id.
- Distanze: coordinate dei negozi da #27 (OpenStreetMap), in linea d'aria (formula di haversine), in
  metri. Un negozio senza coordinate non entra nella coppia.
- Un negozio vero si lega ai suoi contesti così: contesti con `store_id` di quel negozio (prezzi
  tuoi, Open Prices per `osm_id`, Aldi per `servicePoint`), poi contesti con `retailer_id` della
  sua catena. Il collegamento OSM → `servicePoint` di Aldi è un dato rivisto, non indovinato.

### A.8 Avanzi e «Aggiungi gli acquisti»

- La `PurchaseLine` ha già `purchased` e `leftover`. Correzione: con «una confezione basta»
  (`need === null`) `packagesFor` oggi dà `leftover` 0; deve dare `null` («non si sa»). Il
  contratto `PurchaseLine.leftover` diventa nullable.
- «Aggiungi gli acquisti alla dispensa» usa la rotta di oggi (`POST` acquisto in
  `apps/api/src/routes/pantries.ts`, `type: "purchase"`), con `operationId` = id della lista +
  id della riga + `check_version` (`condivisione.md` §10.1), così ripetere non aggiunge due volte.
  Quantità proposta: `packages × usable` del prodotto, o `paidCents`/quantità comprata se la riga
  li ha. Scadenza proposta da `alimenti.md` §7.4.

### A.9 Ricalcolo

- Si riusa `planRecalculation` di `lists/diff.ts` (operazioni `add`, `update`, `keep_checked`,
  `not_needed`, `remove`) e il `recalculationId` di 15 minuti della spec §15.3.
- Nuovo: una lista con almeno una spunta è «in spesa» (calcolato dalle righe, nessuna colonna).
  In spesa, un ricalcolo automatico (prezzi, offerte) produce solo `update` di prezzo sulle righe
  non spuntate; le operazioni di struttura (`add`, `remove`, `not_needed`) solo con [Ricalcola].
- Ricalcolo all'apertura: se `now > recheckAfter` del preventivo della lista, si calcola in
  background un preventivo nuovo; se `missingPurchase.totalCents` o la copertura cambiano, la
  pagina mostra l'avviso con la differenza.

### A.10 Cose da correggere nel codice di oggi

Trovate leggendo il codice per questo documento:

1. `recipesSeen` per revisione invece che per pasto (A.2).
2. Il gruppo per dimensione della riga invece che dell'alimento (A.3).
3. Lo spareggio per marca della spec §12.3 manca (A.4).
4. Una carta sola per tutte le catene (A.5).
5. `leftover` 0 invece di `null` con «una confezione basta» (A.8).
6. `latestObservations` non distingue i tipi di fonte: va bene oggi, non con le fonti di sole
   offerte (A.5).

### A.11 Migrazioni

Tutte additive, con colonne nullable o tabelle nuove: `product_preferences`, `loyalty_cards`,
`sales_contexts.retailer_id`. Le coordinate dei negozi arrivano con #27. `priceRole` sta nella
`policy` jsonb dei provider. Il numero della migrazione si prende dopo quelle in coda (`0009` di
PR #37, #46, #48: `alimenti.md` §10, passo 0). Nessuna cambia il significato di una colonna
esistente, quindi la versione precedente gira sul database migrato.

### A.12 Test

- Casi del §9.1 in `packages/domain/src/shopping/*.test.ts`, con fixture sintetiche accanto
  (come `cost/fixtures.ts`). S14 (demo) è un test dell'API, accanto a `demo-mode.test.ts`.
- Proprietà del §9.2 con scenari casuali a seme fisso, come `cost/properties.test.ts`.
- Un limite da non nascondere nei test: con un formato solo per alimento, la lista unita può
  costare **più** di due liste separate. Esempio: 100 g + 1 kg dello stesso alimento, formati
  100 g a 0,30 € e 1 kg a 1,50 €; separate 1,80 €, unite (1,1 kg) 3,00 €. È il limite R1 del §5.3,
  come la fixture B; lo risolve solo la ricerca di combinazioni di R2.
- Test d'integrazione dell'API su Postgres vero (`TEST_DATABASE_URL`) per preferenze, carte e
  «Aggiungi gli acquisti»: un id di un'altra persona o di un'altra casa risponde 404.
