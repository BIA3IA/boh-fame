# La spesa: dai pasti al conto

Progetto, non codice. Risponde alla issue #40: dai pasti scelti (per esempio una settimana del
calendario, #29) si arriva a **cosa comprare, dove e quanto costa**. Il codice parte dopo questo
documento e dopo quello sugli alimenti (#38, `docs/algoritmi/alimenti.md`).

Le scelte che la issue chiedeva alla proprietaria le abbiamo prese noi, **su sua delega**: sono
nel §13 e si possono cambiare. `docs/decisions.md` («La spesa: dai pasti al conto») rimanda qui.

Il testo è scritto per Bianca. Tabelle, nomi di funzioni e migrazioni stanno in fondo,
nell'appendice «Per chi scrive il codice».

«R1» e «R2» sono i due rilasci della spec: R1 è quello che stiamo costruendo, R2 quello dopo
(spec §3).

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
  - applica gli sconti che una fonte segna come applicabili e i prezzi con la carta, se dici di
    averla (le offerte senza date le scarta già l'adapter di Esselunga, PR #48);
  - un prezzo a peso variabile vale come stima e non prova il budget.
- **La lista** (`apps/api/src/lists/service.ts`, `packages/domain/src/lists/`) nasce da un solo
  calcolo su tutte le ricette e ne salva una copia immutabile (il «preventivo»). Le righe sono
  divise per reparto. Ricalcolare propone le differenze: le righe scritte a mano restano, le spunte
  non si perdono, una riga già comprata e non più necessaria finisce in «già acquistato, non più
  necessario».
- **Cosa manca**, e questo documento lo progetta:
  - si calcola un negozio alla volta: **nessun confronto** tra negozi e nessuna spesa divisa;
  - l'API accetta un prodotto diverso per una richiesta, ma **nessuna schermata lo usa** e la
    scelta **non si ricorda**;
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
- le etichette fanno da reparto. Da noi il reparto c'è già: è sull'alimento, scritto dal seed
  (`alimenti.md` §7.3, passo 3 del §10), con la vecchia mappa del codice come riserva;
- Mealie non ha prezzi. Quello che segue (prodotti, costi, negozi) è tutto nostro.

## 3. Dai pasti ai fabbisogni

### 3.1 Da dove parte una lista

Una lista nasce da:

- **una ricetta** («Aggiungi alla lista», come oggi);
- **un giorno** o **più giorni del calendario** (#29): «Fai la spesa da lunedì a venerdì»;
- **una scelta di gruppo** (stanza), come oggi;
- **«Fai una lista»** in «Boh, lista», che mette insieme calendario, «Da ricomprare» e righe scritte a mano (§3.6).

Ogni pasto porta la sua ricetta, le sue persone e le sue scelte (alternative, opzionali). Le voci
libere («pizza fuori», «avanzi») non entrano nella spesa: la lista le elenca in fondo, «Non nella
spesa: sabato, pizza fuori», così si vede che non le abbiamo dimenticate. Gli avanzi collegati a un pasto
sono già nella riga di quel pasto, se la lista lo compra (`calendario.md` §5): altrimenti stanno lì anche loro.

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
la riga dice «non sappiamo quanto pesa». Non indoviniamo. Fanno eccezione le confezioni: «2
rotoli» sono due confezioni del prodotto, a prezzo stimato (`docs/decisions.md`, «Un rotolo è una
confezione»).

Una riga **già spuntata** non si somma con le nuove: quello che hai già comprato resta com'è (vedi
§8).

### 3.4 Quello che non ha una quantità

- **«Sale q.b.»** non vale zero. In lista diventa «controlla di avere: sale». Per comprarlo serve
  dire «una confezione basta» (spec §9.4).
- **Nessuna quantità** («olio per friggere») o **unità non convertibile** («1 filo d'olio»): la
  riga c'è, con il suo testo, e chiede la stessa cosa: «ne ho abbastanza» o «compra una
  confezione».
- **Le confezioni si contano** («1 rotolo», «2 barattoli»), quando l'alimento non ha un peso
  registrato per quella parola: la riga compra quel numero di confezioni, con un prezzo stimato
  (`docs/decisions.md`, «Un rotolo è una confezione»). Se ne hai comprata una e ora ne servono tre,
  la riga spuntata dice «controlla se basta», una volta sola.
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

### 3.6 Fare una lista da zero: la lista guidata (#34)

**Oggi.** Una lista nasce in tre posti diversi: «In lista» sulla pagina di una ricetta, «Fai la
spesa» nel calendario, una stanza. «Boh, lista» non ha un bottone per farne una: da vuota manda a
cercare una ricetta, da piena elenca le liste. Chi vuole solo «la spesa di questa settimana, più il
latte finito» deve sapere dove andare. Poi, dentro la lista, prima di quello che si compra vengono
totali, sei bottoni e il pannello delle ricette: la lista vera arriva dopo.

**Il nuovo giro.** «Boh, lista» ha un'azione sola, **«Fai una lista»**, anche quando non ce n'è
nessuna. Apre una pagina sola, `/liste/nuova`, senza passi:

1. **Di chi è** (solo per chi ha una casa): «Mia» o «Casa Milano», come la lista che stai guardando.
2. **Da dove prende le cose**: un riquadro per fonte, e solo per le fonti che hanno qualcosa.
3. **Nella lista**: l'elenco di quello che entrerà, che cambia mentre scegli.
4. **«Crea la lista»**: un tocco, e si apre la lista. Prima di quel tocco non si scrive niente.

**Le fonti.**

| Fonte | Già scelta? | Se è vuota |
|---|---|---|
| **Le ricette del calendario**, da oggi a domenica (calendario.md §8); di domenica, il giorno della spesa grande, fino alla domenica dopo. Il calendario è quello di chi avrà la lista. I giorni si cambiano in una riga chiusa, e lasciati stare seguono il giorno di oggi | Sì | Resta solo la riga chiusa «Ricette dal calendario», per scegliere altri giorni. Un pasto già (o forse già) in un'altra lista aperta resta fuori, e lo si dice: per comprarlo lo stesso c'è «Fai la spesa» nel calendario |
| **Da ricomprare** della dispensa della lista (frigo.md §8.2): solo fatti, finito, buttato, sotto la soglia di «Da tenere sempre». Le stime restano spente | Sì, una casella per riga | Il riquadro non c'è |
| **Altro da comprare**: righe scritte da te, una per riga | (Vuoto) | C'è sempre: senza calendario e senza dispensa è tutta la pagina, e una lista si fa in dieci secondi |
| **Una ricetta** | No | Non sta qui: si aggiunge dopo, dalla ricetta con «In lista» o da «Ricette, negozio e dispensa» nella lista |

**Dispensa e negozio.** Quelli che usi già (`useResolvedPlaces`). Per una lista di casa la
dispensa è una di quella casa (condivisione.md §7.4). Se entrano le ricette del calendario, la
dispensa è quella del calendario, come in «Fai la spesa»; se era di una casa lasciata, nessuna, e lo
si dice. Senza le sue ricette e senza una dispensa in uso, è ancora quella del calendario, così
«Da ricomprare» non sparisce. Si vedono in una riga chiusa e lì si cambiano. Senza negozio, la
lista ha le quantità ma non i prezzi, come oggi.

**Prima di creare.** «Crea la lista» resta spento finché quello che si vede non è la risposta di
adesso: i pasti dei giorni appena cambiati, «Da ricomprare» della dispensa scelta. Se una delle due
non arriva, lo si dice con «Riprova»: una lista senza i suoi pasti non parte in silenzio.

**Mia o di casa.** La lista è di chi si sceglie in cima. Il calendario è quello dello stesso padrone
(il mio per una lista mia, quello della casa per una lista di casa). Anche la dispensa è sua, quindi
cambiando padrone le fonti si rileggono. Le righe scritte e il negozio restano.

**Le righe restano tue.** La lista guidata è una lista come le altre:

- le ricette del calendario sono le sue ricette;
- «Da ricomprare» e le righe scritte da te sono righe che il ricalcolo non tocca (§8);
- le spunte non si perdono;
- si può togliere anche l'ultima ricetta: le righe a mano e da ricomprare restano.

**Una cosa da due fonti.**

- se una ricetta usa un alimento anche da ricomprare, restano tutte e due le righe, come in «In
  lista» e «Fai la spesa»: sono due bisogni (la ricetta di questa settimana, la scorta che è finita).
  Unirle ne farebbe perdere uno: togliendo la ricetta sparirebbe la scorta, e la quantità sarebbe
  solo una delle due;
- una riga scritta da te con lo stesso nome di un'altra riga (maiuscole e spazi a parte) non entra
  due volte. Lo stesso per due righe uguali scritte da te.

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
- per sale, pepe e simili («q.b.»), e per le righe con un'unità che non si converte («1 filo
  d'olio»): [Ne ho abbastanza] [Compra una confezione].

**Com'è nel codice dal 22/12/2026** (`docs/decisions.md`, «Frigo, passo 7»): niente card prima dei
conti. La domanda sta sulla riga della lista, con due risposte, [C'è] e [Da comprare], e si può
saltare. Si chiede anche per un lotto senza data più vecchio della durata solita del suo alimento, ma
solo se la sua quantità basterebbe: altrimenti conta per quello che è, e si compra il resto.
«Ne ho ___» non c'è: la quantità si corregge nella dispensa.

### 4.4 Pasti già in calendario

Quando fai la spesa per venerdì e sabato, in dispensa c'è anche quello che serve **a mercoledì**,
che non hai ancora cucinato. Senza attenzione la lista di venerdì lo conterebbe due volte.

Per questo, quando una lista nasce dal calendario, i pasti **non ancora cucinati** dello stesso
calendario, da **oggi** fino al giorno prima della lista, che usano la stessa dispensa, prenotano
la loro parte. La lista lo mostra: «Spaghetti: 400 g in dispensa già per mercoledì 23 a cena». Un pasto della settimana scorsa mai segnato «Ho cucinato» non prenota niente: la
pagina del calendario lo segnala a parte («Lunedì scorso: l'hai cucinato?»).
Puoi togliere la prenotazione, pasto per pasto, in «Ricette, negozio e dispensa». Fuori dal calendario resta la regola della spec: due
liste aperte possono contare sulle stesse scorte, e la lista lo dice (spec §10.4). È uno
scostamento dalla spec, che in R1 non prenota mai: lo registriamo in `docs/decisions.md`.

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

**Prima di dire «non c'è»**, nell'ordine:

1. i prodotti dell'alimento e dei suoi figli accettati; per tuorli e albumi anche le uova (`alimenti.md` §5.4);
2. se nessuno si può comprare (mancano, non hanno un prezzo o non sono disponibili), quelli che lo
   sostituiscono (§5.6). Non se il negozio ce l'ha ma la quantità non si confronta: lì manca un peso, non il
   prodotto. E non per le quantità in confezioni («1 rotolo»), che non dicono quanto sostituto serve.

Il motivo di una riga aperta è quello dell'alimento: «non sappiamo quanto pesa» se il negozio ce l'ha ma non si
confronta, «nessun prodotto» solo se non ce l'ha.

### 5.2 Quale prodotto

**Di default, quello che costa meno per la quantità che serve** (spec §12.3), tra quelli che vanno
bene. A parità: meno avanzo, poi il prezzo più recente.

**La tua scelta vince** (decisione 2). Nella riga della lista, «Cambia prodotto» mostra le
alternative con prezzo, prezzo al chilo e avanzo. Quando ne scegli una:

- la ricordiamo **per quell'alimento e quella catena**: la prossima volta da Esselunga il
  guanciale è di nuovo quello. Un negozio aggiunto a mano senza catena fa da catena a sé;
- ricordiamo anche **la marca**, per quell'alimento e basta;
- se il prodotto scelto nel negozio non c'è, o non ha un prezzo (o sei in un'altra catena),
  cerchiamo **la stessa marca**, in qualunque formato; se non c'è nemmeno quella, torniamo al più
  economico e la riga lo dice: «La tua marca qui non c'è»;
- la riga mostra la differenza: «La tua scelta: +0,40 € rispetto al più economico»;
- «Torna al più economico» cancella la scelta.

Allo stesso modo si può dire **«preferisco bio»** (o un'altra caratteristica facoltativa) per un
alimento: tra i prodotti che vanno bene si guardano prima quelli bio, poi gli altri, e la riga dice
quale caso è successo. Se la ricetta chiede bio come obbligatorio, invece, un prodotto non bio non
va bene affatto (§5.1).

La preferenza non vince mai su un allergene, su una caratteristica obbligatoria o su un prodotto
non disponibile. Una scelta tua viene **prima** del costo: è l'ordine della spec §9.6
(preferenze, poi esborso); la spec §12.3 la mette solo come spareggio, e lo scostamento va in
`docs/decisions.md`.

Di chi è la scelta: in una lista personale è tua; in una lista di casa è **della casa**, la cambia
chiunque ci viva, e la riga dice chi l'ha scelta (decisione 6).

### 5.3 Confezioni

Si compra a confezioni intere: **servono 300 g, si compra il pacco da 500 g**.

- Per ogni alimento si sceglie **un formato** e se ne prendono quante servono. Non cerchiamo
  combinazioni di formati diversi (1 kg + 500 g): la UI dice «la più conveniente tra quelle
  confrontate», non «il minimo assoluto» (spec §12.4, fixture B).
- Se due alimenti usano lo stesso prodotto (uova per la frittata e tuorli per una crema), si
  sommano **prima** di arrotondare.
- **Grammi e confezioni insieme** («431 g e 3 rotoli»): i rotoli valgono il peso della confezione del
  negozio, si somma e si arrotonda. Il prezzo resta una stima e l'avanzo non si dice. Con qualcosa in dispensa
  la riga resta da confermare.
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
| pelati | 400 g | 400 g a 0,79 € | 1 × 400 g | 0,79 € | 0 g |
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
- se una riga serve a più alimenti (le uova per uova e tuorli), si sceglie quale va in dispensa, solo
  tra quelli della riga. È già scelto l'alimento con cui quel prodotto «si compra» (`alimenti.md`
  §5.4: tuorli e albumi si comprano come uova); se non si sa, o se quell'alimento non è nella riga, il
  primo in ordine alfabetico. Se il prodotto è un altro alimento (le uova per i soli tuorli, un sostituto: §5.6)
  va in dispensa come quello che è, senza scelta. La quantità non si converte. Se non sappiamo più quali alimenti copre, la
  riga resta visibile e dice di aggiungerli a mano (`docs/decisions.md`, «Un acquisto che vale per più
  ingredienti»);
- la scadenza è proposta dalla durata dell'alimento (`alimenti.md` §7.4), e la confermi tu;
- poi «Ho cucinato» su ogni pasto toglie quello che il pasto usa. Alla fine della settimana in
  dispensa resta proprio l'avanzo;
- i pasti della settimana prenotano la loro parte (§4.4), così la lista della settimana dopo non
  conta come libero quello che serve ancora.

Il resto (quanto dura, quando ricomprare, cosa cucinare con quello che sta per scadere) è il
documento del frigo, #41.

### 5.6 Quando il negozio non ha l'alimento

Alcuni alimenti hanno nel catalogo chi li sostituisce (`alimenti.md` §5.5): macinato → hamburger.

- **Solo se manca**: basta un prodotto giusto che si possa comprare, anche più caro, e il sostituto non si vede.
- **Si dice sempre**, nella lista e nel dettaglio dei costi: «non lo troviamo qui: al suo posto hamburger di
  manzo, controlla l'etichetta». «Cambia prodotto» offre i sostituti con lo stesso avviso.
- **La quantità è la sua**: 12,5 g di peperoncino fresco sono 1,6 g di secco. Senza il peso di partenza la riga
  resta aperta.
- **In dispensa va come quello che è**: hamburger, non macinato. Così gli allergeni e «Ho cucinato» restano veri.
- **Quello che hai in dispensa non sostituisce da solo**: hamburger in frigo non coprono il macinato, perché
  potrebbero servire ad altro. Per lo stesso motivo, dopo averli messi in dispensa un ricalcolo dice
  «controlla» sulla riga, senza aggiungerne un'altra.
- Il codice a barre del sostituto spunta la riga che lo dice.
- **Il sostituto scelto a mano si ricorda solo per quando manca**: se il macinato torna, né gli hamburger scelti né
  la loro marca contano più.

### 5.7 Perché una riga non ha il prezzo

Una riga senza prodotto dice sempre perché (`uncertainty`). Un prezzo sbagliato non riempie mai un buco.

| Codice | Vuol dire | Cosa si può fare |
|---|---|---|
| `ingredient_unresolved` | non sappiamo quale alimento è («pane tostato», «1 peperoncino») | dirlo nella ricetta |
| `no_product` | nessun prodotto abbinato a questo alimento, in nessun negozio, o l'abbinamento è in dubbio | sceglierlo a mano; chi gestisce il sito guarda i dubbi |
| `not_in_store` | altri negozi hanno un prodotto abbinato, il listino di questa catena non l'ha mai avuto | comprarlo altrove |
| `missing_price` | questo negozio l'aveva, ma il prezzo è scaduto, ritirato, o era solo un'offerta finita; o del negozio non abbiamo il listino della catena, e pochi prezzi sparsi non dicono cosa manca | aspettare la prossima lettura |
| `unavailable` | c'è, ma il negozio dice che è finito | |
| `unit_not_convertible` | la dose non diventa grammi, millilitri o pezzi del prodotto | una conversione nel catalogo |
| `quantity_unknown`, `pantry_quantity_unknown` | manca la dose, o quanto ce n'è in dispensa | dirlo |
| `no_store` | nessun negozio scelto | sceglierlo |

Una riga q.b. mostra comunque la confezione che si comprerebbe, anche se è venduta a pezzi («Basilico in vaso»): è un
suggerimento e non entra nei totali.

`no_product` non distingue «mai visto» da «in dubbio»: lo dice la coda di chi gestisce il catalogo.

**La prova** (`fifteen-recipes.test.ts`): quindici ricette comuni e lo scaffale di un discount, scritti a mano, dal
testo fino alle righe. Nata da una lista vera con 23 righe senza prezzo su 81. Prima 19 su 90, ora 6 su 88: quattro
alimenti che quello scaffale non ha e due che la ricetta non dice.

**Sul sito**: `ops coverage --unpriced` confronta le ricette pubbliche con il listino di ogni catena, conta le righe
senza prezzo per causa e nomina gli alimenti del catalogo. Non legge liste, case, negozi o ricette private.

## 6. Il costo in un negozio

### 6.1 Quali prezzi ha un negozio

Un negozio vero (da #27: catena, indirizzo, posizione) può avere prezzi da più parti:

1. **del negozio stesso**: quelli che hai scritto tu lì, o una fonte che dà i prezzi di quel punto
   vendita (Open Prices per negozio, Aldi per punto vendita);
2. **della catena**, uguali per tutti i suoi negozi: il listino della catena (`decisions.md`, «Un listino per catena»).

Per ogni prodotto si sceglie **un prezzo solo**: il più recente, del negozio o della catena. Nello stesso giorno vince
quello che hai scritto tu. Se è vecchio, è segnato come vecchio.

La riga dice sempre da dove viene il prezzo («Inserito da te, 14/12», «sito o volantino della catena»). Così un negozio con i tuoi prezzi e quelli della sua catena è **un negozio solo** nel
confronto, non due.

Il listino di una catena **vale in ogni suo negozio** ed è un prezzo come gli altri: prova il budget ed entra nella
proposta dei due negozi (decisione della proprietaria del 23/12/2026, al posto della 9).

Un prezzo della fonte «Esselunga Spesa Online», che è un negozio a sé, resta **indicativo**: in negozio può
essere diverso (le condizioni di Esselunga dicono che la vendita online ha prezzi suoi). Vale come
stima, non prova il budget e non entra nella proposta dei due negozi (decisione 9). Dal 23/12/2026 lo dice la
fonte stessa (`policy.indicative`): ogni costo fatto con i suoi prezzi è stimato, e il budget resta «non si sa».

I **negozi online** (Esselunga Spesa Online) si mostrano in un riquadro a parte, «Online», con il
loro totale degli ingredienti e «consegna e minimo d'ordine non noti». Non si mescolano con i
negozi fisici nella classifica, perché senza quei costi il confronto non è alla pari (spec §12.9,
§17.2).

### 6.2 Tutta la lista, in ogni negozio

Si calcola **la stessa lista** in ogni negozio: stessi fabbisogni, stessa dispensa, stesse scelte
(spec §17.2). Il conto della lista è «Da spendere», quello che manca dopo la dispensa.

### 6.3 Copertura

«**9 righe su 11 con un prezzo**». Contano le righe **da comprare**: quelle già coperte dalla
dispensa non sono nel conto. Conta le righe, non i soldi: non diciamo «80% del costo»
(spec §12.8). Per ogni riga senza prezzo si dice perché:

| Motivo | Cosa vedi | Cosa puoi fare |
|---|---|---|
| Nessun prodotto abbinato | «non è nel listino» | Scrivi il prezzo (scegliere un prodotto: non ancora) |
| Il listino della catena non l'ha mai avuto | «questo negozio non risulta averlo» | Scrivi il prezzo, o compralo altrove |
| Prodotto senza prezzo | «il negozio non dice il prezzo» | Scrivi il prezzo |
| Non disponibile | «esaurito» | Scrivi il prezzo, o compralo altrove |
| Ingrediente non riconosciuto | «non riconosciamo questo ingrediente» | Scrivi il prezzo |
| Peso di un pezzo ignoto | «non sappiamo quanto pesa: decidi tu quanto prenderne» | Scrivi il prezzo |
| Quantità in dispensa da controllare | «C'è» o «Da comprare» | Rispondi alla domanda (§4.3) |

Il totale si legge così: «**17,52 €**» se tutte le righe hanno un prezzo; «**almeno 15,20 €**», e sotto «**2 prodotti senza
prezzo**», altrimenti. Mai un totale «completo» con buchi dentro, e mai un «?» al posto di un prezzo.

Con uno o più prezzi indicativi (peso variabile, o una fonte che non è il tuo negozio) la cifra ha davanti «**circa**»:
«circa 18 €» (i centesimi solo sotto i 10 €), e sotto quanti non hanno un prezzo. «Senza prezzo» sono solo le righe che non hanno nemmeno un prezzo indicativo. Se
nessuna riga ha un prezzo non c'è una cifra: mai «0,00 €». Il budget guarda sempre e solo i prezzi certi (spec §12.7).

### 6.4 Freschezza

Ogni fonte dice per quanto un prezzo è fresco (`docs/sources.md`): i prezzi tuoi 7 giorni, le
fonti automatiche 24 ore, i listini delle catene 9 giorni (si leggono ogni settimana), la demo un anno. Un prezzo più vecchio:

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
| Senza date, o con un codice che non conosciamo | No: si mostra, non si applica. Nei listini delle catene invece vale fino alla lettura dopo |
| 3×2, coupon, soglie di spesa | No, finché non c'è una regola provata (spec §12.6) |
| Scaduta | No: torna il prezzo pieno |

Due cose nuove:

- **Le carte sono per catena** (decisione 7). Oggi c'è un interruttore solo, «ho la carta», nel
  browser. Diventa una lista nel tuo account: «Ho la Fìdaty», «Ho la PENNYCard». Mai il numero
  della carta.
- **Il giorno della spesa.** Se scrivi quando fai la spesa («sabato»), le offerte si guardano a
  quel giorno: un'offerta che finisce giovedì non abbassa la spesa di sabato, e la riga lo dice:
  «In offerta solo fino a giovedì 24». Senza un giorno, vale oggi.

Le offerte non si sommano tra loro: vale il prezzo più basso che si può applicare.

### 6.6 Le fonti di sole offerte

**Cambiato il 23/12/2026** (`decisions.md`, «Un listino per catena»): nei listini delle catene un'offerta senza prezzo
pieno **è il prezzo, finché dura**. Entra nel totale e nella copertura, e la riga dice «In offerta a 1,99 € fino al 31
dicembre». Dal giorno dopo vale l'ultimo prezzo pieno, se c'è, altrimenti il prodotto è di nuovo senza prezzo. Quello che segue è la regola di prima, che il codice non
ha mai usato.

Penny, Lidl ed Eurospin, per ora, danno quasi solo i prezzi in offerta della settimana (PR #48).
Lidl mostra anche una piccola vetrina di prodotti a prezzo normale: quelli valgono come prezzi
pieni, le offerte no. Un prezzo in offerta da solo non basta a fare la spesa: tra una settimana non c'è più, e non sappiamo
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
   suo subtotale è più basso (spec §17.2). Tra quelli con buchi, prima chi ne ha meno;
2. poi il totale più basso. Se un totale contiene stime (peso variabile, prezzi online in un
   negozio fisico), si confronta la stima e si scrive «circa»;
3. poi i prezzi più freschi;
4. poi il più vicino.

La pagina mostra il primo, e sotto «Altri negozi» con totale, copertura, data dei prezzi e
distanza. Se nessun negozio ha tutto, si mostra quello con più righe, e per ogni riga che manca si
dice chi ce l'ha (§7.3).

### 7.2 Due negozi, solo se conviene

Si propone di dividere la spesa in due solo se **tutte e due** le condizioni valgono (decisione 1):

- si risparmiano **almeno 5 €** rispetto al miglior negozio singolo;
- i due negozi distano **al massimo 1 km** tra loro, in linea d'aria.

La coppia non deve per forza contenere il miglior negozio singolo: si provano tutte le coppie
vicine, e il risparmio si misura sempre contro il miglior negozio singolo.

Perché così: un secondo negozio costa tempo, strada e fatica, che non sappiamo misurare per
tutti. Invece di inventare un costo del tragitto, usiamo una soglia chiara. Le due soglie si
cambiano nelle impostazioni («Vale un secondo negozio se risparmio almeno ___ €, entro ___ km»);
0 € vuol dire «qualunque risparmio». Un interruttore a parte, «Proponimi due negozi», spegne la
proposta.

È uno scostamento dalla spec, che per la spesa divisa chiede un costo degli spostamenti esplicito
(spec §17.2): la soglia fa da costo dello spostamento, uguale per tutti. Lo registriamo in
`docs/decisions.md`.

Come si calcola:

- si prova ogni coppia di negozi vicini con prezzi; ogni riga va nel negozio dove costa meno;
- conta solo una coppia che copre **tutta** la lista, con prezzi freschi e non stimati: un
  risparmio su prezzi vecchi o su stime non è un risparmio sicuro;
- mai più di due negozi;
- i negozi online non entrano nella coppia: consegna e minimo d'ordine cambiano il conto, e non li
  conosciamo (spec §12.9).

La proposta dice cosa comprare dove: «Dividi in due e risparmi 6,50 €: guanciale, pecorino e
spaghetti da B (600 m da A), il resto da A». Il miglior negozio singolo resta la scelta di
partenza: la proposta è un'aggiunta che puoi ignorare.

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
| **Totale** | **17,52 €**, 7 su 7 | **almeno 14,09 €**, 1 riga senza prezzo | |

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
| **Dispensa** (nuovi lotti, «Ho cucinato», una risposta alle domande) | Quanto manca | Aprendo la lista: «La dispensa è cambiata», quante righe non tornano più e [Vedi cosa cambia]. Non dice niente se nessuna riga cambia (`decisions.md`, «La spesa: la dispensa che cambia») |
| **Prezzi** (aggiornamento di una fonte, un prezzo scritto da te) | Solo i prezzi delle righe non spuntate | Aprendo la lista, se il preventivo va ricontrollato (dopo 15 minuti, o prima se nel frattempo scade un'offerta): si ricalcola in silenzio e, se il totale cambia, «I prezzi sono cambiati: +1,20 €» con [Aggiorna] |
| **Un'offerta che scade** prima del giorno della spesa | Il prezzo di quella riga | «L'offerta sul guanciale finisce domani» |
| **Negozio** | Prodotti, prezzi, scelte di marca ripescate per quella catena | Un preventivo nuovo, subito |
| **Scelta di marca** | Quella riga | Subito |
| **Catalogo** (una conversione nuova, un abbinamento approvato) | Al prossimo ricalcolo | Niente, salvo che il totale cambi |
| **Una fonte spenta o in errore** | I suoi prezzi non sono più freschi | «Prezzi Esselunga non aggiornati da ieri» |

**Durante la spesa**, dalla prima spunta in poi, la lista non cambia struttura da sola: niente
righe che appaiono o spariscono mentre sei in corsia. I prezzi delle righe spuntate restano quelli
di quando le hai spuntate. Per cambiare c'è [Ricalcola], a mano.

Niente notifiche push (spec §3.2): gli avvisi si vedono nell'app, nella lista.

### 8.1 Quanto manca di una riga già comprata

Vale per ogni riga di cui si sanno le quantità, a ogni ricalcolo:

> **da comprare = fabbisogno − dispensa della lista adesso − comprato che non è mai entrato in quella
> dispensa**

e non è mai più di «fabbisogno dei pasti da oggi − dispensa adesso». Il fabbisogno conta i pasti in due
modi, secondo dove è finito il comprato:

| Il comprato | Quanto se ne toglie | Pasti che contano |
|---|---|---|
| Mai messo in dispensa | Quello che la lista chiedeva quando l'hai spuntato | Anche quelli già passati: l'hanno mangiato loro, e nessuno l'ha scalato |
| Tutto nella dispensa della lista | Niente: è già nella dispensa di adesso | Solo da oggi: la dispensa è già scalata |
| In un'altra dispensa, anche più di una | La somma registrata da «Aggiungi gli acquisti» | Anche quelli già passati |
| Un po' nella dispensa della lista, un po' altrove | La parte altrove | Anche quelli già passati; se è proprio questo a decidere tra «basta» e «manca», «controlla» |

- **I passati si contano dal giorno in cui la riga è stata calcolata** (`countedFrom`): un pasto di prima
  non c'entra con quello che si è comprato dopo. Conta anche un pasto passato prima di entrare in lista.
- **Mai troppo poco in silenzio.** Dove l'app non può sapere chi ha mangiato cosa, chiede di più o dice
  «controlla se bastano». Una quantità sconosciuta è sempre «controlla»: né zero né un numero. Vale anche
  per un pasto nuovo senza quantità («spaghetti», «q.b.») su una riga comprata a peso.
  Se una parte manca di sicuro, la riga dice tutte e due le cose: quanto integrare e di controllare.
- **Due alimenti uniti nel catalogo** (`alimenti.md` §3.6) sono un fabbisogno solo: le righe comprate di
  tutti e due contano insieme, e quello che manca si chiede una volta sola. Se si misurano in modo diverso le
  quantità si convertono; senza conversione la riga dice «controlla» (`docs/decisions.md`, «Catalogo, passo 9b»).
- **Una riga per più alimenti messa in dispensa come uno solo** (la confezione per uova e tuorli, entrata come
  tuorli, o senza sapere quante): gli altri alimenti risultano ancora scoperti, ma li copre la stessa confezione.
  La riga dice «controlla», e non se ne chiede una seconda. Le uova in numero noto contano anche per tuorli e
  albumi (`alimenti.md` §5.4): se bastano non c'è niente da controllare. Vale anche se il ricalcolo separa gli alimenti in più righe
  (senza negozio, o con una quantità che nessuno sa): la riga comprata risponde per tutti insieme. Se manca un
  numero sicuro (un uovo in dispensa, ne servono sei) la riga dice «da integrare» con quel numero.
- **«Controlla» resta scritto sulla riga** (`shopping_items.to_check`), perché aggiungendo giorni a una
  lista aperta non c'è un'anteprima che lo dica. Se ne va con «Basta così», toccando la spunta, mettendo
  l'acquisto in dispensa o quando il ricalcolo dopo sa la risposta. La riga ricorda per quanto l'ha chiesto
  (`checked_for`, pasti passati compresi) e lo richiede solo se c'è più da cucinare di allora, o se nella
  dispensa della lista ce n'è meno (un lotto tolto, un'altra dispensa). Per saperlo ricorda quanto del
  fabbisogno restava scoperto e se lì c'era qualcosa (`gaps`): `missing` non basta, perché con un «q.b.»
  accanto è sempre sconosciuto. Può richiederlo anche perché un
  pasto cucinato oggi l'ha usata. Limite: se manca un numero sicuro e in più c'è un pasto senza quantità,
  con parte del comprato altrove, la riga può dire solo «controlla», senza il numero.
- **Un pasto passato ha mangiato quello che dice il calendario adesso**, persone e ricetta, anche se la
  lista era stata fatta per altri numeri. Nella lista resta com'era, come storia.
- **«Da integrare» si rifà ogni volta**: quando non manca più niente se ne va, e l'anteprima lo dice.

Lo controlla `packages/domain/src/lists/bought-once.test.ts`: 600 storie casuali con seme fisso (pasti
aggiunti e tolti, giorni che passano, spunte, acquisti nella dispensa della lista o in un'altra, pasti
cucinati, ricalcoli) contro un libro dei conti che sa dov'è ogni grammo.

## 9. Come si prova

### 9.1 Liste di prova

Tutti i casi usano **dati sintetici**: negozi «Negozio A», «Negozio B», «Negozio C», prodotti e
prezzi inventati. Nessun prezzo vero di una catena, nessun dato personale. I casi che usano la demo
restano etichettati `demo`.

| Caso | Situazione | Risultato atteso |
|---|---|---|
| **S1** Settimana | L'esempio del §3.5 | Fabbisogni della tabella del §3.5; «pizza fuori» in «Non nella spesa» |
| **S2** Stessa ricetta due volte | Carbonara lunedì per 2 e giovedì per 3; «pepe: ne ho abbastanza» confermato prima, quando c'era solo lunedì | Spaghetti 500 g in una riga; scala del requisito 2,5 (non 1); la conferma sul pepe, data per scala 1, non vale più e si richiede |
| **S3** Dispensa | Spaghetti 500 g noti, uova «ci sono» | Spaghetti 100 g; uova: una domanda. Domanda saltata: riga «da controllare», senza prezzo, totale non completo. «C'è»: la riga va in «Ci sono già». «Da comprare»: 6 uova, con il loro prezzo |
| **S4** Confezioni | Fixture B della spec: 300 g, 750 g, 1.100 g | 1 × 500 g a 1,20 €; 1 × 1 kg a 2,00 €; 3 × 500 g a 3,60 € (non 1 kg + 500 g) |
| **S5** Marca | Scelta «Guanciale Marca X 150 g» da A (catena 1). C è della catena 1 e lo vende; D è della catena 1 e vende solo Marca X 250 g; B è della catena 2 e non ha Marca X | Da A e C: quel prodotto anche se costa di più, con la differenza. Da D: Marca X 250 g. Da B: il più economico e «La tua marca qui non c'è» |
| **S6** Copertura | A: 17,52 € completo; B: almeno 14,09 €, 1 riga senza prezzo | Vince A |
| **S7** Due negozi | Risparmio 6,50 €, B a 600 m / 4,40 € a 600 m / 6,50 € a 2 km / 6,50 € con un prezzo vecchio | Proposta / no / no / no |
| **S8** Offerte | Sconto con date; prezzo con carta senza e con la carta di quella catena; carta di un'altra catena; «max 1 pezzo»; offerta che finisce giovedì e spesa sabato | Applicato; pieno, poi carta; pieno; pieno, mostrata; pieno, «fino a giovedì» |
| **S9** Sole offerte | Offerta su un prodotto senza prezzo pieno; poi con un prezzo pieno tuo nello stesso negozio | È il prezzo finché dura, poi il prodotto è senza prezzo; con il prezzo pieno, finita l'offerta torna quello (§6.6) |
| **S10** Freschezza | Budget 20 €, prezzi completi 17,52 € ma uno di 10 giorni fa (fonte manuale, 7 giorni) | Budget «non sappiamo», mai «entro» |
| **S11** Avanzi | Spaghetti: 100 g serviti, 500 g comprati | Avanzo previsto 400 g; «Aggiungi gli acquisti» propone un lotto da 500 g; dopo «Ho cucinato» ne restano 400 g |
| **S12** Calendario | Oggi è martedì. Lista per venerdì; mercoledì, non cucinato, usa 400 g di spaghetti dalla stessa dispensa; anche il lunedì della settimana prima non è stato cucinato | 400 g prenotati e mostrati, il lunedì vecchio no; tolta la prenotazione, la lista cambia |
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
| **Esselunga** online | accesa dal 23/12/2026, legge solo con `PROVIDER_REFRESH_ENABLED=true` | Prezzi indicativi, solo a chi ha un account, senza confronto a mano: la proprietaria ci ha rinunciato il 23/12/2026 (decisione 4) |
| **Listini delle catene** (`chain-lists`) | accesa dal 23/12/2026 | Prezzi e offerte di una catena, validi in ogni suo negozio, solo a chi ha un account. Freschi 9 giorni |
| **Aldi** | non fatta: alla proprietaria non interessa (23/12/2026) | — |
| **Lidl**, **Eurospin** letti da qui | misurate il 23/12/2026, non fatte | Arrivano con i listini delle catene |
| **Penny** | non in programma, solo offerte | Offerte, finché durano (§6.6) |
| Coop, Conad, Carrefour, Pam | non fattibili oggi (PR #48) | — |

Una fonte letta dal sito di una catena ha `accountOnly` nel registro: negozi e prezzi li vede solo chi
ha un account, e in una stanza non si usano mai (`decisions.md`, «I prezzi letti dai siti delle catene
solo a chi ha un account»).

Una fonte in valutazione **non compare mai** nel sito. Quando una fonte si accende, chi lo fa
scrive data, campione e motivo in `docs/sources.md`.

## 11. Ordine di lavoro

Ogni passo è una PR con i suoi test, e ogni migrazione aggiunge senza togliere (così il ritorno
automatico alla versione precedente funziona, `docs/deploy.md`).

1. **Fabbisogni dal calendario** (dopo #29): **Fatto** (`decisions.md`, «Calendario, passo 6»). Pasti →
   lista, voci libere in «Non nella spesa», la stessa ricetta più volte (S1, S2). Correzioni del
   codice elencate in A.10.
2. **Domande sulla dispensa** (S3): **fatto** (`decisions.md`). Anche le prenotazioni del calendario (§4.4, S12): **fatto**, 23/12/2026.
3. **Scelte di marca ricordate** (S5). **Fatto** (`decisions.md`, «La spesa: prodotti ricordati»).
4. **Carte per catena e giorno della spesa** (S8). **Fatto** (`decisions.md`, «La spesa: carte per
   catena» e «La spesa: il giorno della spesa»).
5. **Confronto tra negozi** e proposta dei due negozi, dopo #27 per le distanze (S6, S7). **Fatto**
   (`decisions.md`, «La spesa: il confronto tra negozi» e «La spesa: due negozi»).
6. **Avanzi in dispensa** con «Aggiungi gli acquisti», insieme al frigo (#41) (S11). **Fatto** (`decisions.md`,
   «Frigo, passo 2»).
7. **Ricalcolo** con i nuovi inneschi e il blocco durante la spesa (S13). **Fatto** (`decisions.md`,
   «La spesa: i prezzi che cambiano» e «La spesa: la dispensa che cambia»).
8. **Fonti di sole offerte** (S9). **Fatto** con la regola nuova del §6.6; Penny e Lidl non hanno un adattatore.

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
   si risparmiano **almeno 5 €** rispetto al miglior negozio singolo e i due negozi distano **al
   massimo 1 km** tra loro. Mai più di due negozi; le soglie si cambiano nelle impostazioni, e la
   proposta si spegne con un interruttore (§7.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
2. **Marche.** Di default il prodotto **più economico tra quelli che vanno bene**. Quando scegli
   un prodotto, lo ricordiamo per quell'alimento e quella catena, e ricordiamo la sua marca per
   quell'alimento; se il prodotto non c'è, la stessa marca in un altro formato, poi di nuovo il più
   economico (§5.2). Lo stesso vale per «preferisco bio».
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
3. **Le catene dopo Esselunga.** Prima **Aldi**, poi **Penny** e **Lidl**. Le fonti di sole offerte
   (Penny, Lidl, Eurospin) si usano solo come offerte **sopra un prezzo pieno** di un'altra fonte,
   mai come unico prezzo; i pochi prezzi normali della vetrina Lidl valgono come prezzi pieni
   (§6.6).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.* Il 23/12/2026 la proprietaria
   ha tolto Aldi, e Lidl è stata misurata e non fatta (§10). La regola sulle offerte è superata
   dai listini delle catene (§6.6).
4. **Esselunga.** *Superata il 23/12/2026: la proprietaria ha rinunciato al confronto («non la confronto, mi fido
   di te»). È una rinuncia, il confronto non è stato fatto (`docs/decisions.md`, «Esselunga senza confronto a
   mano»). Il testo qui sotto resta come storia.* Usiamo l'API del sito, come la proprietaria aveva già deciso («per me possiamo
   anche usare le API del sito», `docs/decisions.md`). La fonte resta **`evaluating`** finché la
   proprietaria **stessa** non fa il confronto della spec §11.8: verifica il suo indirizzo sul
   sito e confronta almeno 20 prodotti con quello che vede per il suo negozio. Gli agenti non
   possono farlo: serve il suo indirizzo, e il sito chiede un reCAPTCHA che non aggiriamo.
   Attenzione: l'adapter legge i prezzi di un negozio predefinito che il sito non nomina (`SULT`,
   PR #48), mentre lei vedrà quelli del suo. Non è «lo stesso contesto» che chiede la spec §11.8.
   Il confronto vale così: se i 20 prezzi **coincidono**, i prezzi online sono con ogni probabilità
   uguali in tutta l'area, e la fonte si accende come «Esselunga online» (scostamento dalla spec,
   da scrivere in `docs/decisions.md` e `docs/sources.md`). Se **non coincidono**, la fonte resta
   spenta: l'adapter non sa leggere i prezzi del suo negozio senza aggirare il reCAPTCHA.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Quantità ignote in dispensa.** Si chiede, con una card sola e solo dove la risposta cambia la
   spesa (anche per q.b. e unità che non si convertono). Una domanda saltata lascia la riga «da
   controllare», senza prezzo: né comprata né in casa (§4.3).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
6. **Di chi sono le scelte di marca.** Di chi possiede la lista: tue nelle liste personali, della
   casa nelle liste di casa, con il nome di chi ha scelto (§5.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
7. **Carte fedeltà.** Una per catena, nel tuo account («Ho la Fìdaty»), al posto dell'interruttore
   unico nel browser. Mai il numero della carta (§6.5).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
8. **Pasti già in calendario.** I pasti non ancora cucinati da oggi fino alla lista, che usano la
   stessa dispensa, prenotano la loro parte, e lo si vede; la prenotazione si toglie con un tocco
   (§4.4).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
9. **Prezzi online in un negozio fisico.** Un prezzo del sito online usato per un negozio fisico
   della stessa catena è indicativo: si vede, ma non prova il budget e non entra nella proposta dei
   due negozi (§6.1). I negozi online stanno in un riquadro a parte.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.* Il 23/12/2026 la proprietaria
   ha deciso che il listino di una catena vale in ogni suo negozio, come un prezzo certo (§6.1).

10. **La lista guidata.** Una pagina sola, non dei passi. Fonti già scelte: le ricette del
   calendario da oggi a domenica e tutto «Da ricomprare»; le righe scritte a mano sempre possibili.
   Una ricetta si aggiunge dopo. Ricetta e «Da ricomprare» dello stesso alimento restano due righe. Una
   lista può restare senza ricette (§3.6).
   *Deciso su delega della proprietaria, 22/12/2026, si può cambiare.*

## Appendice: per chi scrive il codice

### A.1 Dove va il codice

- Tutto il calcolo resta **puro** in `packages/domain` (niente React, ORM o HTTP): una cartella
  nuova `packages/domain/src/shopping/` per pasti → ricette del motore, domande sulla dispensa,
  prenotazioni del calendario, confronto tra negozi e proposta dei due negozi.
- Il motore (`cost/engine.ts`) si **estende**, non si riscrive: un negozio per chiamata come oggi.
  Il confronto chiama `computeQuote` una volta per negozio.
- Contratti prima (`packages/contracts`, Zod): `StoreComparison`, `SplitSuggestion`,
  `PantryQuestion`, `ProductPreference`, `LoyaltyCard`, `OfferHint`, il campo `shoppingDate`
  nelle richieste di lista, `PurchaseLine.leftover` nullable (A.8).
- L'API carica, controlla l'accesso (ogni query filtra per il principal della sessione, o per la
  casa con il filtro di `condivisione.md` A.1) e chiama il dominio.

### A.2 Pasti → motore

- Ogni pasto diventa un `EngineRecipe` con la sua `scale` (`scaleFactor` di oggi, persone del
  pasto / porzioni della ricetta).
- La stessa revisione può comparire in più pasti. Oggi `buildRequirements` somma `req.scale` una
  sola volta per `recipeVersionId` (`recipesSeen`). Le quantità note si sommano già bene (per
  riga); sbaglia solo `Requirement.scale`, che conta per le conferme dei requisiti con una parte
  ignota (q.b., unità non convertibile, `validConfirmation`): una conferma «ne ho abbastanza» data
  per un pasto resta valida anche quando la stessa ricetta si aggiunge un'altra volta. Si conta per
  **pasto** (indice nell'array), non per revisione.
- Le voci libere non arrivano al motore; la lista le salva in una colonna jsonb nuova,
  `shopping_lists.free_entries` (A.11).
- Il calendario passa anche i pasti precedenti non cucinati sulla stessa dispensa (A.6).

### A.3 Sommare nella dimensione dell'alimento

Oggi il gruppo è `ing:<accettati>:<dimensione della riga>`: «aglio 10 g» (massa) e «2 spicchi»
(conteggio, con la conversione di testo «spicchio») fanno due requisiti. Con un negozio si unirebbero
sul prodotto solo se il prodotto si convertisse in tutte e due le dimensioni; per l'aglio no:
`convertBase` salta le conversioni di testo (`if (!c.fromUnit) continue`), quindi «aglio 10 g»
non trova prodotti e resta `no_product` anche con un negozio. Con la funzione di `alimenti.md` §11
(lì si chiama `toBase`; qui `toFoodBase`, per non confonderla con `toBase` di
`packages/domain/src/quantity.ts`) ogni riga va nella **dimensione di base dell'alimento** prima di
raggruppare; se dà `null` la riga resta un requisito a sé con `unit_not_convertible`. Le conversioni stimate marcano il requisito,
e il budget le tratta come stime (`alimenti.md` §5.2).

### A.4 Preferenze di prodotto

- Tabella nuova `product_preferences`: `owner_principal_id` **oppure** `house_id` (check
  `num_nonnulls(owner_principal_id, house_id) = 1`, come in `condivisione.md` A.3),
  `ingredient_id`, `retailer_id` **oppure** `store_id` (la «catena» di un negozio a mano senza
  catena), `product_id`, `chosen_by`, `updated_at`. Unica su (padrone, alimento, catena o
  negozio), con `NULLS NOT DISTINCT`.
- La marca è quella dell'ultima scelta fatta per quell'alimento, in qualunque catena: non ha una
  tabella sua, né una preferenza per «bio» (`decisions.md`, «La spesa: prodotti ricordati»).
- Nel motore: `EngineInput.preferences: Record<ingredientId, { productId, brand }>`. In
  `Selector.pick`, dopo i filtri di disponibilità e prima del costo (spec §9.6, punti 5 e 6): prima
  il prodotto scelto se è tra i candidati con prezzo; poi i candidati di quella marca; poi tutti. Il
  risultato (`PurchaseLine.choice`) dice quale caso è successo e quanto costa in più. Con questo
  filtro lo spareggio per marca della spec §12.3 non serve più.
- `productOverrides` per richiesta resta, per «prova questo prodotto» senza salvarlo.

### A.5 Carte per catena, giorno della spesa, fonti di sole offerte

- **Carte** (**fatto**, `decisions.md`, «La spesa: carte per catena»): tabella `loyalty_cards
  (principal_id, retailer_id)`, nessun numero. Un calcolo è di un negozio solo, quindi il motore
  tiene `loyaltyEligibility: boolean` e lo decide il server, dalla carta di chi calcola per la
  catena di quel negozio. `shopping_lists.loyalty_eligibility` e il
  preferito del browser `loyalty` non contano più per chi ha un account.
- **Catena del contesto**: `sales_contexts` oggi ha `store_id` o `area`. I contesti di catena
  non hanno un negozio: colonna nullable `sales_contexts.retailer_id` (**fatta**: uno solo per catena).
- **Giorno della spesa** (**fatto**, `decisions.md`, «La spesa: il giorno della spesa»): `EngineInput.shoppingAt` (default `now`). `applyPromotion` usa
  `shoppingAt` per le date dell'offerta; `isFresh` resta su `now` (l'età di un prezzo si misura
  da oggi). `recheckAfter` tiene conto delle offerte che finiscono prima di `shoppingAt`.
- **Sole offerte** (**fatto**, in modo diverso: un `offer_only` di un listino di catena vale come prezzo finché l'offerta
  dura, `pricePayable`; niente `offerHints`). Il progetto era: ogni osservazione dice se è un prezzo pieno o solo un'offerta, nella sua
  `provenance` (jsonb) come `priceRole: "full" | "offer_only" | "withdrawn"`, scritto dall'adapter; `withdrawn`
  (23/12/2026) lo scrive l'aggiornamento, quando il prodotto non è più quello approvato. Penny ed
  Eurospin scrivono sempre `offer_only`; Lidl scrive `full` per i prodotti in vetrina a prezzo
  normale e `offer_only` per le offerte. Le osservazioni `offer_only` non sono mai prezzi base: si
  uniscono come `promotion` all'osservazione base dello stesso prodotto nei contesti dello stesso
  negozio o della sua catena (A.7), se esiste ed è ammissibile; altrimenti finiscono in
  `offerHints` per la UI. Oggi `latestObservations` prende l'ultima osservazione qualunque sia il
  tipo: con queste fonti va filtrata. Il prodotto è lo stesso se coincide la riga di `products` (codice della catena in
  `provider_product_mappings.external_code`, PR #48): un prezzo pieno scritto a mano per un
  prodotto Penny si attacca a quella riga, scelta dalla lista delle offerte.
- **Prezzi di catena in un negozio fisico** (decisione 9, **superata** dai listini di catena, che non sono indicativi): quando un negozio usa un contesto di
  catena con canale `online`, le celle di quel contesto sono `indicative` (come il peso
  variabile): entrano in `estimatedTotalCents`, non in `totalCents`.

### A.6 Dispensa: domande e prenotazioni

- **Domande**: dai requisiti con `status: "to_confirm"` si costruiscono le `PantryQuestion`, solo
  per quelli che cambiano il conto «Da spendere»: `pantry_quantity_unknown`, `quantity_unknown`
  (q.b., nessuna quantità) e `unit_not_convertible`. Le risposte sono le `SufficiencyConfirmation`
  di oggi (`sufficient`, `not_enough`, `one_package`) più «Ne ho ___», che aggiorna il lotto con la
  rotta che esiste già (`PATCH /pantries/:id/lots/:lotId`: quantità nota) e poi ricalcola. Nessun
  tipo nuovo di `inventory_events`.
- **Prenotazioni**: funzione pura `commitPantry` (`packages/domain/src/cost/engine.ts`; i pasti li sceglie `apps/api/src/lists/reserved.ts`). `earlierMeals`
  sono i pasti non cucinati sulla stessa dispensa da oggi (fuso di Roma) al giorno prima della
  lista. Esegue l'allocazione del motore per quei pasti e restituisce le capacità residue dei
  lotti, più l'elenco «prenotato da» per la UI. La lista passa al motore i lotti ridotti. Le
  prenotazioni tolte si salvano sulla lista (`shopping_lists.released_meal_ids`, A.11).

### A.7 Confronto e due negozi

- **Un negozio, più contesti** (**fatto** per i listini di catena: `priceSources` in `apps/api/src/pricing/visibility.ts`).
  Il progetto: oggi `loadMarket` e `latestObservations` leggono un solo
  `contextId`. Serve `loadStoreMarket(store)`: legge i contesti del negozio (`store_id`) e della sua
  catena (`retailer_id`) e per ogni prodotto sceglie **un'osservazione** con l'ordine del §6.1
  (fresca del negozio, fresca della catena, poi la più recente). Il motore resta com'è: riceve al
  massimo un'osservazione per prodotto. Il preventivo salvato ricorda il negozio e i contesti usati.
- `compareStores(baseInput, stores[])`: un `computeQuote` per negozio **fisico**, con gli stessi
  fabbisogni, dispensa, conferme e preferenze. Ordine: `coverage === "complete"` prima; poi
  `coveredGroups` decrescente; poi `missingPurchase.estimatedTotalCents` (null dopo i numeri; il
  risultato dice se è una stima); poi freschezza (`fresh` > `mixed` > `stale`); poi distanza; poi
  id. Non `totalCents`, che è null sia con un buco sia con una sola stima. I contesti online si
  calcolano a parte, per il riquadro «Online».
- `suggestSplit(results, distances, policy)`, puro. `policy` di default
  `{ enabled: true, minSavingCents: 500, maxDistanceMeters: 1000, maxStores: 2 }`, dalle
  impostazioni della persona (`account_settings` o la tabella delle preferenze dell'account che
  esisterà; A.11). `minSavingCents: 0` vuol dire qualunque risparmio maggiore di zero.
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
  Le celle di un contesto di catena con canale `online` in un negozio fisico sono `indicative`
  (decisione 9): quindi quel negozio non entra mai in una coppia.

### A.8 Avanzi e «Aggiungi gli acquisti»

- La `PurchaseLine` ha già `purchased` e `leftover`. Correzione: con «una confezione basta»
  (`need === null`) `packagesFor` oggi dà `leftover` 0; deve dare `null` («non si sa»). Lo stesso
  in `purchaseMetric`: in un gruppo con un «una confezione» e altri fabbisogni, oggi la confezione
  intera conta come fabbisogno, l'avanzo risulta più piccolo e si può comprare una confezione in
  più. Il contratto `PurchaseLine.leftover` diventa nullable.
- «Aggiungi gli acquisti alla dispensa» usa la rotta di oggi (`POST /pantries/:id/inventory-events`,
  `type: "purchase"`), con `operationId` = id della lista + id della riga: togliere e rimettere la
  spunta non cambia l'id, quindi ripetere non aggiunge due volte. La riga ricorda
  `added_to_pantry_at` per la UI.
- La rotta va estesa: oggi ogni `adjustment` ha solo `ingredientId` e `quantity`, e l'acquisto si
  somma a un lotto noto senza scadenza. Serve `expiresOn` facoltativo, e un acquisto con una
  scadenza diversa crea un lotto nuovo invece di sommarsi.
- Quantità proposta: la quantità comprata della riga, se l'hai scritta
  (`shopping_items.purchased_quantity`, colonna nuova), altrimenti `packages × usable` del
  prodotto. Scadenza proposta da `alimenti.md` §7.4. Alimento del lotto per una riga con più
  alimenti: quello scelto dalla persona (`ingredientId` nella richiesta), proposto da «si compra
  come» di `alimenti.md` §5.4. Il server accetta solo un alimento della riga, altrimenti 422.

### A.9 Ricalcolo

- Si riusa `planRecalculation` di `lists/diff.ts` (operazioni `add`, `update`, `keep_checked`,
  `not_needed`, `remove`) e il `recalculationId` di 15 minuti della spec §15.3.
- Nuovo: una lista con almeno una spunta è «in spesa» (calcolato dalle righe, nessuna colonna).
  In spesa, un ricalcolo automatico (prezzi, offerte) produce solo `update` di prezzo sulle righe
  non spuntate; le operazioni di struttura (`add`, `remove`, `not_needed`) solo con [Ricalcola].
- Ricalcolo all'apertura: se `now > recheckAfter` del preventivo della lista (15 minuti, o prima
  se scade un'offerta), si calcola in background un preventivo nuovo; se `missingPurchase.totalCents` o la copertura cambiano, la
  pagina mostra l'avviso con la differenza. Fatto senza `recheckAfter`: il server ricalcola quando la
  pagina lo chiede, e la pagina non lo richiede prima di 15 minuti (`decisions.md`, «La spesa: i prezzi
  che cambiano»).

### A.10 Cose da correggere nel codice di oggi

Trovate leggendo il codice per questo documento:

1. `recipesSeen` per revisione invece che per pasto: la scala delle conferme sui requisiti con una
   parte ignota resta quella di un pasto solo (A.2).
2. Il gruppo per dimensione della riga invece che dell'alimento; con le conversioni di testo
   «aglio 10 g» non trova prodotti nemmeno con un negozio (A.3).
3. Nessuna preferenza di marca o di prodotto, né come filtro (spec §9.6) né come spareggio (spec
   §12.3) (A.4).
4. Una carta sola per tutte le catene, nel browser (A.5).
5. `leftover` 0 invece di `null` con «una confezione basta», e la confezione intera contata come
   fabbisogno in un gruppo misto (A.8).
6. `latestObservations` non distingue i prezzi pieni dalle offerte: va bene oggi, non con le fonti
   di sole offerte (A.5).
7. Nessuna lettura dei prezzi controlla lo stato della fonte: `loadMarket`, `latestObservations` e
   `contextVisible` non guardano `price_providers.status`, solo l'aggiornamento lo fa
   (`providers/refresh.ts`). Oggi una fonte in valutazione non scrive osservazioni, quindi non si
   vede; ma la regola «una fonte in valutazione non compare mai» (§10) va controllata anche in
   lettura, con un test.

Stato (19/12/2026): corretti 1, 2, 5, 6 e 7, con un test ciascuno; scelte e scostamenti in
`docs/decisions.md`, «La spesa: correzioni del motore». Il 3 e il 4 arrivano con le preferenze
(A.4) e le carte (A.5).

### A.11 Migrazioni

Tutte additive, con colonne nullable (o con un default) e tabelle nuove:

- tabelle `product_preferences`, `loyalty_cards`;
- `sales_contexts.retailer_id`;
- su `shopping_lists`: `shopping_date` (giorno della spesa), `free_entries` (jsonb, «Non nella
  spesa»; c'è dal passo 1), `released_meal_ids` (prenotazioni tolte);
- su `shopping_items`: `purchased_quantity` e `purchased_unit`, `added_to_pantry_at`;
- le soglie dei due negozi: nelle impostazioni dell'account (una tabella per persona, se quando
  si scrive il codice non esiste ancora).

Le coordinate dei negozi arrivano con #27. `priceRole` sta nella `provenance` jsonb delle
osservazioni. Il numero della migrazione si prende dopo quelle in coda (`0009` di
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
