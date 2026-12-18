# Il frigo che si svuota

Progetto per l'issue #41, scritto prima del codice. Serve a «Da ricomprare» (#30) e alla
dispensa (#33), e si appoggia sul catalogo degli alimenti (#38, `alimenti.md`) e sulla casa
condivisa (#43, `condivisione.md`).

Le domande aperte sono state decise il 18/12/2026 su delega della proprietaria: sono nel §12, e si
possono ancora cambiare. `docs/decisions.md` («Il frigo che si svuota») rimanda qui.

Il testo è pensato per essere letto da Bianca. Formule, tabelle e nomi di file stanno in fondo,
nell'appendice «Per chi scrive il codice».

Riferimenti: spec §3.2 (niente notifiche push), §10 (dispense), §16.1 («Ho cucinato»), §21.5
(idempotenza); `alimenti.md` §5 (unità), §7.4 (durata), §7.5 (basi), §11 (cosa serve a #30 e
#33); `condivisione.md` §3.4 (dispensa di casa) e §10.4 («Ho cucinato» su un pasto di casa).

In breve:

1. **Sapere senza pesare.** L'app tiene il conto con quello che fai comunque: la spesa, le ricette
   che cucini, un tocco su «Finito». Non chiede mai di pesare la pasta.
2. **Fatti e stime restano separati.** Un fatto è quello che dici o fai tu. Una stima è un conto
   dell'app: si vede scritto «stima» e non cambia mai la dispensa da sola.
3. **Quello che non si sa resta sconosciuto.** Una scorta segnata «c'è, non so quanto» non diventa
   mai un numero. Quando la stima è troppo incerta l'app chiede, con un tocco: «C'è ancora latte?».
4. **Poche domande.** Al massimo una al giorno, solo dentro l'app, mai una notifica.
5. **Prima «Sta finendo» e «Da ricomprare», con le scadenze nella stessa prima versione**, ma solo
   come date proposte che confermi tu.

## 1. Parole

| Parola | Cosa vuol dire qui |
|---|---|
| **Dispensa** | Tutto quello che hai in una casa: frigo, freezer e armadio insieme. Puoi averne più d'una (spec §10.1). |
| **Lotto** | Una scorta di un alimento in una dispensa: «latte, 1 l, in frigo, scade il 22/12». Dello stesso alimento possono esserci più lotti. |
| **Da tenere sempre** | Un segno che metti tu su un alimento di una dispensa: «l'olio non deve mai mancare». Solo questi alimenti finiscono in «Da ricomprare». |
| **Base** | Un alimento comune del catalogo (sale, olio, farina…), proposto nell'aggiunta rapida (`alimenti.md` §7.5). Non è la stessa cosa di «da tenere sempre»: una base te la proponiamo, «da tenere sempre» lo decidi tu. |
| **Fatto** | Una cosa che hai detto o fatto tu: una spesa, una ricetta cucinata e confermata, «Finito», una correzione, «Buttato», una risposta. |
| **Stima** | Un conto dell'app a partire dai fatti. Ha sempre una fiducia (§7) e non cambia mai la dispensa. |
| **Ritmo** | Quanto se ne va al giorno di un alimento, imparato dalla tua storia. |
| **Ciclo** | Il tempo tra due momenti in cui si sa quanto ne resta: per esempio da quando compri il latte a quando lo segni finito. |
| **Sta finendo** | La stima dice che finirà prima della prossima spesa. |
| **Da ricomprare** | L'elenco delle cose da tenere sempre che sono finite o stanno finendo. La lista successiva le propone. |
| **In scadenza** | Un lotto con una data confermata da oggi a fra tre giorni. |

## 2. Da dove partiamo

Cosa c'è oggi nel codice (`origin/main` a `ddc2f5a`):

| Cosa | Com'è fatto oggi |
|---|---|
| Dispense (`pantries`) | Di una sola persona, solo con account. Una è «in uso per la spesa». |
| Lotti (`pantry_lots`) | Alimento, prodotto facoltativo, quantità e unità, scadenza facoltativa, nota. Quattro stati: quantità nota, «c'è, non so quanto», assente, da verificare per scadenza (spec §10.2). Nessun luogo (frigo, freezer, dispensa) e nessun «aperto il». |
| Eventi (`inventory_events`) | Solo due tipi: **acquisto** e **consumo**. Ognuno ha un `operation_id` unico per dispensa: ripetere la stessa operazione non scala due volte. |
| Acquisto | Somma la quantità a un lotto noto senza scadenza dello stesso alimento, altrimenti crea un lotto nuovo. Non porta né data né luogo. |
| Consumo | Toglie dai lotti noti, prima quello che scade prima. Non va mai sotto zero: un lotto che arriva a zero diventa «assente», e quello che mancava torna indietro come «non scalato». I lotti «c'è, non so quanto» non vengono toccati. |
| «Ho cucinato» | Un'anteprima propone le quantità da scalare per le porzioni cucinate; tu le correggi e confermi. Ricetta cucinata e consumo si salvano insieme, una volta sola. |
| Correggere o togliere un lotto | Cambia o cancella il lotto, ma **non lascia traccia** negli eventi. |
| Motore dei costi | Sottrae i lotti noti, tratta «c'è, non so quanto» come presenza da confermare e **ignora i lotti scaduti** (spec §10.4). |

Cosa manca, e serve qui:

- gli eventi «Finito», «Buttato» e la correzione come fatto registrato;
- «Aggiungi gli acquisti alla dispensa» dalla lista, con le quantità vere (spec §10.5, issue #4);
- il segno «da tenere sempre», con «Da ricomprare»;
- luogo, «aperto il» e una data proposta dal catalogo;
- qualsiasi stima, e le domande.

### Cosa prendiamo da Mealie, e cosa no

Solo idee: Mealie è AGPL e non copiamo codice.

- Mealie ha, per ogni alimento, solo un segno «ce l'ho», che serve a saltarlo nella lista. Niente
  quantità, niente scadenze, niente «cosa cucino con quello che ho». Secondo la issue gli utenti lo
  chiedono da anni (discussioni #2448, #7721 e #8951 del loro repository).
- **Lo prendiamo**: la semplicità. Un tocco deve bastare, e «c'è, non so quanto» resta una risposta
  valida per sempre.
- **Non lo prendiamo**: fermarsi lì. Qui le quantità che conosci si usano, le date si propongono, e
  l'app impara quando le cose finiscono. Senza diventare un magazzino da compilare.

## 3. Cinque regole

1. **Fatti e stime restano separati.** Nella dispensa ci sono solo fatti. Le stime si calcolano
   quando servono, si mostrano con la parola «stima», e non scrivono mai una quantità in un lotto.
2. **Quello che non si sa resta sconosciuto.** Una scorta «c'è, non so quanto» non diventa mai un
   numero, né dopo una ricetta né dopo una stima (spec §10.5). Per queste l'app può dire «di solito
   dura 10 giorni», che è un tempo e non una quantità, e al massimo farti una domanda.
3. **Niente cambia senza di te.** Una stima propone; non toglie, non butta e non segna finito
   niente. Lo stesso vale per le date: una data proposta che non confermi non viene salvata.
4. **Poche domande.** Al massimo una al giorno per persona, solo dentro l'app (§7.2).
5. **Non è un giudizio di sicurezza alimentare** (spec §10.2). Una data proposta è un aiuto per
   ricordare, non dice se un cibo si può ancora mangiare.

## 4. Gli eventi

Ogni cambiamento della dispensa è un **evento**, con chi l'ha fatto e quando. Gli eventi non si
cancellano: sono la storia da cui l'app impara. Ogni evento si applica una volta sola anche se il
telefono lo rimanda (spec §21.5), e nessuno porta una quantità sotto zero.

| Evento | Quando | Cosa cambia nella dispensa | Cosa impara il ritmo (§5) |
|---|---|---|---|
| **Spesa fatta** | Dalla lista, «Aggiungi gli acquisti alla dispensa»; oppure aggiungendo a mano | Aggiunge le quantità vere | Le quantità entrate. Con «Era finito», chiude anche un ciclo |
| **Ricetta cucinata** | «Ho cucinato», dopo la conferma | Toglie le quantità della ricetta, scalate alle porzioni | Quanto se ne va con le ricette |
| **Finito** | Un tocco sul lotto o sull'alimento | Il lotto diventa «assente» | Chiude un ciclo: in quel momento ne restava zero |
| **Correzione** | Cambi a mano quantità o stato | La quantità o lo stato nuovi | Con una quantità, chiude un ciclo: in quel momento ne restava tanto così |
| **Buttato** | Un tocco su «Buttato», con il motivo se vuoi | Toglie il lotto o una parte | **Niente**: buttare non è consumare, e non deve far credere che mangi di più |
| **Risposta** | A una domanda come «C'è ancora latte?» | Solo con «No, è finito»: come «Finito» | Dipende dalla risposta (§7.2) |

### 4.1 Spesa fatta

Dopo la spesa, nella lista c'è **«Aggiungi gli acquisti alla dispensa»**. È un'azione a parte
dalle spunte (spec §10.5).

- Si apre un riepilogo con le righe spuntate e le confezioni comprate: «Latte intero, 2 × 1 l».
  Le quantità vengono dalla confezione scelta nella lista (#40) e si possono correggere.
- Per ogni riga, già compilati e modificabili:
  - il **luogo**, dal reparto e dalla durata del catalogo: il latte fresco va in frigo, la pasta in
    dispensa;
  - la **scadenza proposta** (§6), che si conferma con un tocco o si lascia vuota.
- Per gli alimenti da tenere sempre compare una piccola scelta facoltativa: **«Prima ne avevi?»
  Finito · Ancora un po' · Non so**, con «Non so» già scelto. Non è una domanda che conta nel
  limite giornaliero: è dentro un'azione che hai cominciato tu, e si può ignorare.
- Si può aggiungere anche una spesa fatta senza lista: è lo stesso evento.
- La spesa della lista di un gruppo va nella dispensa dell'host solo dopo la sua conferma, e non
  tocca le dispense degli altri (spec §10.5).

Una spesa con una data confermata crea un **lotto suo**: il latte che scade il 22 e quello che
scade il 29 restano due lotti, e si usa prima quello che scade prima (spec §10.4). Solo una spesa
senza data si somma a un lotto senza data, come oggi.

### 4.2 Ricetta cucinata: chiede solo se non torna

«Ho cucinato» resta com'è oggi: un riepilogo delle quantità da scalare per le porzioni che hai
cucinato, che correggi e confermi. Si aggiunge solo questo:

| Cosa succede | Cosa fa l'app |
|---|---|
| Tutto torna: c'era abbastanza | Scala e basta. Nessuna domanda |
| La ricetta chiede **più di quanto risulta** («servono 200 g di pasta, ne risultano 150») | Una riga sola: «Ne avevi più di quanto risulta?» **Sì, ne resta ancora** (il lotto diventa «c'è, non so quanto») · **No, è finita** (il lotto diventa assente) |
| L'alimento c'è ma con **quantità sconosciuta** | Una scelta facoltativa: «Ne è rimasto?» **Sì** · **Finito**. Se non rispondi, resta com'era |
| Una base da tenere sempre **arriva a zero** | Nessuna domanda: il riepilogo dice già «Finisce: va in Da ricomprare», e confermando lo confermi |
| q.b., ingredienti opzionali, unità che non si convertono («un filo d'olio») | Non si scala niente e non si chiede niente |

Anche queste scelte stanno dentro un'azione tua e non contano nel limite di una domanda al giorno.
Un pasto del calendario di casa si scala una volta sola, anche se lo segnano due persone
(`condivisione.md` §10.4).

### 4.3 Finito, Buttato, Correzione

- **Finito.** Sulla card di un alimento: tutti i suoi lotti di quella dispensa diventano assenti.
  Sul singolo lotto: solo quello. Se l'alimento è da tenere sempre, va in «Da ricomprare».
- **Buttato.** Sul lotto: tutto (di solito) o una parte, con un motivo facoltativo (scaduto,
  andato a male, altro). Se l'alimento è da tenere sempre, va in «Da ricomprare». Il ritmo non lo
  conta come consumo.
- **Correzione.** Quando cambi a mano la quantità o lo stato di un lotto, il cambiamento diventa un
  evento con il prima e il dopo. Una quantità scritta da te è il fatto più preciso che ci sia.
  Cambiare solo la data o il luogo non è una correzione della quantità.

## 5. Quanto ne resta: il ritmo delle cose da tenere sempre

### 5.1 Da tenere sempre

- Lo segni tu, per una dispensa: «olio extravergine, da tenere sempre». Le basi del catalogo
  compaiono come proposta, **spente** (spec §10.3).
- Se vuoi, aggiungi una **soglia**: «avvisami sotto i 500 ml». La soglia si scrive nell'unità di
  base dell'alimento (`alimenti.md` §11), così si confronta con i cucchiai delle ricette.
- Senza soglia, decide la stima: «finirà prima della prossima spesa?».

### 5.2 Due conti

Per sapere quanto olio c'è, l'app tiene due conti:

1. **Quello che risulta**: quanto hai comprato, meno quello che hanno usato le ricette che hai
   segnato. È fatto solo di fatti.
2. **Il ritmo fuori ricetta**: quanto se ne va ogni giorno senza una ricetta segnata. L'olio sulla
   bistecca, il latte nel caffè, la pasta cucinata senza premere «Ho cucinato».

La stima di quanto ne resta è **quello che risulta, meno il ritmo fuori ricetta per i giorni
passati**.

Un esempio. Il 1° dicembre compri 1 l d'olio. Le ricette segnate ne usano 80 ml. Il ritmo fuori
ricetta, imparato nei mesi prima, è di 15 ml al giorno. Il 15 dicembre:

```text
1000 ml − 80 ml − 15 ml × 14 giorni = 710 ml   (stima)
```

Se segni ogni volta che cucini, il ritmo fuori ricetta scende verso zero e la stima diventa quasi un
fatto. Se non segni mai niente, il ritmo fuori ricetta impara tutto il consumo da solo. Funziona in
tutti e due i casi; segnare le ricette lo rende più preciso (§9.3).

### 5.3 Come impara il ritmo

Il ritmo impara dai **cicli**: i tratti di tempo tra due momenti in cui si sa quanto ne resta.
Quei momenti sono:

- «Finito», e la risposta «No, è finito»: ne resta zero;
- «Sta finendo»: ne resta poco (un ottavo dell'ultima confezione comprata);
- una correzione con la quantità: ne resta esattamente quello;
- alla spesa, «Prima ne avevi? Finito»: ne restava zero prima di aggiungere.

Alla fine di ogni ciclo l'app fa il conto: all'inizio ce n'era tanto, si è comprato tanto, le
ricette ne hanno usato tanto, si è buttato tanto, alla fine ne resta tanto. Quello che manca è
andato via fuori ricetta, in quei giorni.

Il ritmo è **una media che dimentica piano**: l'ultimo ciclo conta per il 30%, il resto della
storia per il 70%. Così il ciclo appena finito conta per il 30%, quello prima per il 21%, quello
prima ancora per il 15%, e un ciclo di tre mesi fa conta quasi niente. Se cambi abitudini, in tre o
quattro cicli il ritmo ti ha seguita. Accanto al ritmo l'app ricorda **quanto è regolare**: quanto
i cicli sono diversi l'uno dall'altro. Serve per la fiducia (§7).

**Perché non basta guardare quanto passa tra un acquisto e l'altro.** Sembra il modo più semplice,
e prima che l'app ricordi qualcosa funziona: compri il latte quando è finito. Ma appena l'app dice
«ricompra il latte», tu lo ricompri **prima** che finisca. Il tempo tra due acquisti si accorcia,
l'app crede che tu beva più latte, te lo fa ricomprare ancora prima, e così via. Nella prova
preliminare (§9.3) questo giro fa crescere la scorta senza fermarsi. Per questo:

- **un acquisto che l'app ti ha suggerito non chiude un ciclo**: non sappiamo quanto ne restava. Lo
  chiude solo se rispondi «Era finito»;
- **un acquisto che fai da sola**, di una cosa che l'app non aveva segnato, conta come «probabilmente
  era finito», ma vale metà di un ciclo vero;
- **«Sì, c'è ancora» o «Ancora un po'»**, quando l'app pensava che stesse finendo, dicono che il
  ritmo era troppo veloce: l'app lo rallenta.

**All'inizio non sa niente, e lo dice.** Finché non si è chiuso il primo ciclo non c'è un ritmo: non
inventiamo un consumo medio per alimento. Valgono solo i fatti (quello che risulta e la soglia), e
al massimo una domanda (§7.2).

**Quando sei via.** Se in una dispensa non succede niente per più del doppio del tempo tra due
spese, l'app non sa se sei in vacanza o se hai smesso di segnare: la fiducia scende di un gradino, e
invece di affermare «sta finendo» chiede.

### 5.4 Quando finisce

Dalla stima di quanto ne resta e dal consumo di tutti i giorni (fuori ricetta più quello delle
ricette) viene la **data prevista di fine**. Si mostra solo quando la fiducia basta:

- fiducia alta: «Olio: finisce verso giovedì (stima)»;
- fiducia media: «Olio: finisce tra mercoledì e sabato (stima)»;
- fiducia bassa: nessuna data.

Quando ci sarà il calendario (#29), il consumo delle ricette verrà dai pasti messi in calendario
invece che dalla media: la carbonara di giovedì usa le uova di giovedì.

### 5.5 Quando entra in «Da ricomprare»

**Per un fatto**, sempre:

- l'hai segnato finito, buttato, o hai risposto «No, è finito» o «Sta finendo»;
- quello che risulta, solo dai fatti, è sotto la tua soglia.

**Per una stima**, solo con fiducia almeno media:

- è **probabile che finisca prima della prossima spesa**: almeno una possibilità su tre (35%, il
  valore da cui partire; la simulazione lo regola, §9);
- oppure la stima è sotto la tua soglia.

La **prossima spesa** è la data della lista aperta, se c'è; altrimenti l'app la stima dal ritmo
delle tue spese in quella dispensa (all'inizio, una settimana).

Ogni voce dice perché c'è e quanto è sicura: «Olio — l'hai segnato finito», «Latte — sta finendo
(stima)». E propone **quanto comprare**: abbastanza per arrivare alla spesa dopo la prossima, almeno
una confezione. La lista (#40) la trasforma in confezioni vere.

Una voce esce da «Da ricomprare» quando compri l'alimento, o quando tocchi «Ce l'ho ancora» (che
vale come la risposta «Sì»).

### 5.6 Le scorte con quantità sconosciuta

Per un lotto «c'è, non so quanto» non c'è una quantità da stimare. Resta il tempo: «di solito il
basilico dura 6 giorni, l'hai comprato 7 giorni fa». Questo non entra mai da solo in «Da
ricomprare» (#30: il promemoria parte quando la segni finita). Al massimo diventa la domanda del
giorno: «C'è ancora basilico?».

## 6. Scadenze

### 6.1 Cosa sa un lotto

- **Luogo**: frigo, freezer o dispensa. Proposto dal catalogo, si cambia con un tocco.
- **Aperto il…**: vuoto finché non tocchi «L'ho aperto».
- **Scadenza**, con la sua origine:
  - **scritta da te**, per esempio quella stampata sulla confezione;
  - **proposta e confermata**: l'app l'ha proposta dal catalogo e tu hai detto «Va bene».

Una data proposta e mai confermata non si salva: il lotto resta senza data.

### 6.2 Come si propone una data

Il catalogo dà, per ogni alimento, quanti giorni dura in frigo, in freezer e in dispensa, chiuso e
aperto (`alimenti.md` §7.4). Esempio per la panna da cucina: chiusa in dispensa 3–6 mesi, aperta in
frigo 2–3 giorni.

- **Si propone il numero più prudente**, cioè il più basso: la panna chiusa scade «fra 3 mesi», non
  fra 6.
- **Quando aggiungi un lotto senza data**, la data proposta è già scritta nel campo, in grigio, con
  «Va bene» accanto. Se non la tocchi, il lotto resta senza data.
- **«L'ho aperto»** mette «aperto oggi» e propone una data nuova: la più vicina tra quella che c'era
  e oggi più la durata da aperto. La panna che scadeva a marzo, aperta oggi, propone «fra 2
  giorni». Anche questa si conferma.
- **Spostato in freezer** propone la data del freezer. Tolto dal freezer, quella del frigo da
  aperto.
- **La data stampata vince sempre** su quella del catalogo, finché il prodotto è chiuso.
- **Se il catalogo non sa niente** di un alimento, non si propone niente.

### 6.3 Gli stati

| Stato | Quando | Cosa si vede | Cosa fa l'app |
|---|---|---|---|
| **In scadenza** | Data confermata da oggi a fra tre giorni | «Scade domani» | Le ricette che lo usano salgono nei consigli (§8.1) |
| **Scaduto** | Data confermata passata | «Scaduto ieri: è ancora buono?» **Ancora buono** · **Buttato** | Non lo propone come sicuramente utilizzabile e non lo conta nella spesa (spec §10.2, come oggi). Non lo cancella mai da solo |
| **Senza data** | Nessuna data | Niente | Nessuna stima di scadenza: quello che non si sa resta sconosciuto |

«Ancora buono» è una tua decisione: il lotto torna utilizzabile, e la data resta visibile per
ricordarti che è passata.

## 7. Quanto siamo sicuri, e quando chiediamo

### 7.1 La fiducia

Ogni stima ha una fiducia. Si calcola da tre cose: **quanti cicli** l'app ha visto, **quanto sono
regolari**, e **quanto è passato** dall'ultimo fatto.

| Fiducia | Quando | Cosa si vede |
|---|---|---|
| **Fatto** | Il livello viene da un fatto di oggi (una spesa, una correzione, una risposta) | La quantità, senza la parola «stima» |
| **Alta** | Almeno 3 cicli, regolari, e l'ultimo fatto non è troppo lontano | «Finisce verso giovedì (stima)» |
| **Media** | Almeno 1 ciclo, abbastanza regolari | «Finisce tra mercoledì e sabato (stima)» |
| **Bassa** | Nessun ciclo, cicli molto diversi tra loro, o l'ultimo fatto è lontano | Nessun numero e nessuna data. Se serve, una domanda |

Le soglie esatte sono nell'appendice (A.4).

### 7.2 Le domande

Quando la stima non basta per decidere, l'app chiede:

> **C'è ancora latte?**
> Sì · Sta finendo · No, è finito · Non so

| Risposta | Cosa diventa |
|---|---|
| **Sì** | Un fatto: ce n'è ancora. Se l'app pensava che stesse finendo, il ritmo rallenta |
| **Sta finendo** | Un fatto: ne resta poco. Va in «Da ricomprare» e chiude un ciclo |
| **No, è finito** | Come «Finito»: il lotto diventa assente, va in «Da ricomprare» e chiude un ciclo |
| **Non so** | Niente cambia. La domanda conta comunque come fatta |

Le regole:

- **Al massimo una domanda al giorno per persona**, contando tutte le dispense e le case.
- **Solo dentro l'app**: una card in cima alla Dispensa e quando crei una nuova lista. Mai una
  notifica, una mail o un badge fuori dall'app (spec §3.2).
- **Su cosa si chiede**, in quest'ordine di utilità:
  1. una cosa da tenere sempre per cui la stima è proprio in bilico: tra il 25% e il 75% di
     possibilità che finisca prima della prossima spesa. Lì una risposta cambia cosa comprare;
  2. una cosa da tenere sempre senza ancora un ritmo, comprata almeno una settimana fa;
  3. una cosa con quantità sconosciuta che ha superato la sua durata solita (§5.6).

  A parità, prima quella che serve per la spesa più vicina.
- **Non insiste.** La stessa cosa non si richiede per almeno 3 giorni, e dopo un «Sì» non prima di
  un quarto del suo ciclo solito. Una card ignorata conta come fatta. Se ignori la card tre giorni
  di fila, le domande si fermano per una settimana.
- **Le scelte dentro le tue azioni non contano**: «Prima ne avevi?» alla spesa e «Ne è rimasto?»
  dopo «Ho cucinato» sono facoltative e non consumano la domanda del giorno.
- **In una casa** (§8.3): la stessa cosa non si chiede a due persone nello stesso giorno, e la
  risposta di una vale per tutte. Ognuna ha comunque al massimo una domanda al giorno.

## 8. Collegamenti con gli altri algoritmi

### 8.1 Consigli (#39, `consigli.md`)

Il motore dei consigli riceve, per ogni alimento della dispensa attiva, un segnale **«da usare
presto»**:

- 1 se un lotto con data confermata scade oggi o domani;
- 0,6 se scade fra due o tre giorni;
- 0 altrimenti, e sempre 0 per i lotti senza data o scaduti.

Una ricetta prende il segnale più alto tra i suoi ingredienti, pesato da quanto del lotto usa
(tutto o più di metà: pieno; meno: metà; quantità sconosciute: metà). Proposta di peso: il
punteggio della ricetta si moltiplica per **1 + 0,8 × segnale**, cioè fino a 1,8 volte, come una
preferita. Il peso finale lo fissa `consigli.md`, insieme agli altri.

- La spiegazione dice perché, in una frase: «Usa la panna che scade domani».
- **I filtri rigidi vincono sempre**: una ricetta con un allergene non risale perché usa la panna.
- Le cose che **stanno finendo** non danno bonus: servono per i pasti già previsti, non vanno
  spinte.
- Solo date **confermate**: una data mai confermata non esiste (§6.1).

### 8.2 Spesa (#40, `spesa.md`; lista guidata #34)

- **Quando crei una lista**, «Da ricomprare» compare in cima, con la quantità proposta (§5.5):
  - le voci da un fatto e quelle con fiducia alta sono **già selezionate**;
  - quelle con fiducia media ci sono, ma **da selezionare**: comprare l'olio una settimana prima
    costa poco, ma decidi tu.
- **Si sottrae solo quello che si sa** (spec §10.2, #40): le quantità dei lotti, come oggi. Una
  stima non si sottrae mai.
- Se però la stima dice che ne resta **meno di quanto serve**, la riga diventa **«da controllare»**:
  «Risultano 500 ml d'olio, ma di solito a quest'ora ne resta poco». È lo stesso stato «da
  confermare» che il motore usa già per «c'è, non so quanto».
- I lotti scaduti non coprono niente (come oggi). Con il calendario, un lotto che scade prima del
  giorno del pasto non copre quel pasto.
- **Dopo la spesa**, «Aggiungi gli acquisti alla dispensa» (§4.1) porta in dispensa le confezioni
  intere: se servivano 300 g e hai comprato il pacco da 500, i 200 g in più restano in dispensa.

### 8.3 La casa condivisa (#43, `condivisione.md`)

La dispensa di casa è una dispensa come le altre: tutto questo documento vale uguale.

- **Il ritmo è della dispensa**, non della persona: in Casa Milano il latte finisce al ritmo di
  tutta la casa. I ritmi di dispense diverse non si mescolano mai, come le scorte
  (`condivisione.md` §14, decisione 1).
- **«Da tenere sempre» e le soglie sono della casa**: li cambia chiunque ne faccia parte, come il
  resto delle cose di casa.
- **Ogni evento dice chi l'ha fatto**: «Giulia ha segnato finito il latte».
- **Un pasto di casa si scala una volta sola**, anche se lo segnano due persone (`condivisione.md`
  §10.4).
- **Le domande** seguono le regole del §7.2: una al giorno per persona, la stessa cosa mai a due
  persone lo stesso giorno, una risposta vale per tutti.

### 8.4 Dispensa e codice a barre (#33, #42)

- La card di ogni alimento ha i tocchi **Finito**, **Buttato** e **L'ho aperto**; le cose da tenere
  sempre si mettono in ordine per reparto (`alimenti.md` §11).
- Il codice a barre porta al prodotto e alla sua quantità netta, che diventa la quantità del lotto.
  Open Food Facts non dà la data di scadenza del pezzo che hai in mano: quella resta da scrivere o
  da confermare.

## 9. Come lo proviamo

Prima di mostrare una sola stima, una simulazione deve dire che avvisa in tempo senza troppi falsi
allarmi. Solo dati sintetici: nessuna dispensa vera.

### 9.1 La simulazione

Settimane finte di spesa e cucina, con un seme, così ogni prova si ripete identica.

- **Una casa finta** ha 8–15 cose da tenere sempre. Ognuna ha un consumo vero, che la simulazione
  conosce e l'app no: un ritmo di fondo (da 4 a 40 giorni per confezione), giorni irregolari, e
  ogni tanto un cambio (vacanza di 10 giorni a zero, una settimana con ospiti al doppio, una
  confezione più grande).
- **La spesa** si fa una volta a settimana, con qualche giorno di scarto. Si compra quello che l'app
  mette in «Da ricomprare», più quello che si vede finito.
- **La persona finta** non è perfetta: segna «Finito» solo a volte (60%), risponde alle domande
  solo a volte (70%), usa «Prima ne avevi?» di rado (30%), e segna con «Ho cucinato» una parte del
  consumo (0%, 50% o 90%).
- **Gli scenari**: casa regolare; casa irregolare; vacanza; ospiti; una cosa nuova (all'inizio
  senza storia); confezioni che cambiano; nessuna ricetta segnata; tutte le ricette segnate; una
  casa di tre persone che rispondono a turno; cibi freschi con scadenza.
- **Tre modi a confronto**:
  1. **solo «Finito»**, come Mealie: niente stime, si ricompra dopo averlo visto finire;
  2. **intervalli tra acquisti**: la media che dimentica piano sugli intervalli tra un acquisto e
     l'altro, senza cicli;
  3. **il nostro**, con cicli, domande e fiducia.

### 9.2 Cosa misuriamo

| Misura | Cosa vuol dire | Obiettivo per la prima versione |
|---|---|---|
| **Finiti senza avviso** | Volte in cui una cosa da tenere sempre finisce senza che fosse in «Da ricomprare» alla spesa prima | Al massimo il 30% di quelli del modo «solo Finito», dal terzo ciclo in poi |
| **Falsi allarmi** | Acquisti suggeriti quando ne restava abbastanza per arrivare alla spesa dopo, con un margine del 30% | Al massimo il 30% con le ricette segnate, il 50% senza |
| **Scorta media** | Quante confezioni ci sono in media | Stabile nel tempo: non deve crescere settimana dopo settimana |
| **Errore sulla data di fine** | A metà ciclo, di quanti giorni sbaglia la data prevista, rispetto alla lunghezza del ciclo | Al massimo il 25% con fiducia alta |
| **Fiducia onesta** | Quante volte la fine vera cade nella finestra mostrata | Almeno 8 su 10 con fiducia alta, 6 su 10 con media |
| **Domande** | Quante a settimana, e quante cambiano qualcosa (risposta «Sta finendo» o «No») | Al massimo 3 a settimana per persona in media (7 è il limite); almeno 1 su 5 utile |
| **Avvio** | Quanti cicli servono per arrivare alla fiducia media | Al massimo 2 |
| **Scadenze** | Quante cose con data confermata si usano prima della data, con e senza il segnale «da usare presto» | Meglio che senza; mai peggio in nessuno scenario |

### 9.3 Una prova preliminare

Per scegliere il metodo è stata fatta una prova veloce, fuori dal repository: una casa con 8 cose
da tenere sempre, un anno, 200 semi, una persona finta come nel §9.1, ma con la spesa sempre ogni
7 giorni, cicli da 5 a 40 giorni e niente cibi freschi o scadenze. Il valore di partenza è p* = 0,35
(§5.5). Sono numeri **indicativi**: servono a vedere la direzione, non a
promettere un risultato. La simulazione vera, nel codice, li rifà con tutti gli scenari.

| Modo | Finiti all'anno, per cosa | Falsi allarmi | Scorta media, per cosa | Domande a settimana, per casa |
|---|---|---|---|---|
| Solo «Finito» | 15,9 | — | 0,4 confezioni | 0 |
| Intervalli tra acquisti | 4,2 | 82% | **cresce senza fermarsi** | 0 |
| Il nostro, 90% delle ricette segnate | 3,3 | 31% | 1,4 confezioni | 2,3 |
| Il nostro, ricette segnate in parte (0%, 50% o 90%, a caso per ogni cosa) | 4,6 | 43% | 1,5 confezioni | 2,5 |
| Il nostro, nessuna ricetta segnata | 5,5 | 54% | 1,6 confezioni | 2,7 |

Cosa ci dice:

- **Gli intervalli tra acquisti non bastano**: appena l'app fa comprare prima, crede che si consumi
  di più e fa comprare sempre di più (§5.3). Con i cicli la scorta resta stabile.
- **I finiti calano tra due terzi e quattro quinti** rispetto a «solo Finito», con circa due
  domande e mezza a settimana per tutta la casa.
- **I falsi allarmi sono ancora tanti** quando nessuno segna le ricette. Per questo le voci con
  fiducia media non sono già selezionate nella lista (§8.2), e l'obiettivo è più largo senza
  ricette segnate. Un falso allarme su una cosa da tenere sempre costa poco: compri la pasta una
  settimana prima.
- **Segnare le ricette conta**: da 5,5 a 3,3 finiti all'anno, e i falsi allarmi scendono dal 54%
  al 31%.

### 9.4 Proprietà che i test controllano sempre

- Nessuna quantità sotto zero, dopo qualunque sequenza di eventi.
- Un lotto «c'è, non so quanto» non diventa mai un numero, e non entra mai da solo in «Da
  ricomprare».
- Una stima non scrive mai nei lotti.
- Al massimo una domanda al giorno per persona, anche con due telefoni insieme.
- Lo stesso evento mandato due volte cambia la dispensa una volta.
- Una data proposta non si salva senza conferma.
- Un lotto scaduto non viene mai proposto come utilizzabile e non viene mai cancellato da solo.
- Buttare non accelera il ritmo.
- Stesso seme, stesso risultato.

## 10. Ordine di lavoro proposto

1. **Gli eventi**: Finito, Buttato, Correzione registrata; i tocchi sulla card (#33).
2. **«Aggiungi gli acquisti alla dispensa»** dalla lista, con le quantità vere (#30, #4).
3. **Da tenere sempre e «Da ricomprare» dai fatti**: finito, buttato, sotto soglia. La lista
   successiva li propone (#30).
4. **Luogo, «aperto il», date proposte**: servono le durate del catalogo (`alimenti.md`, #38).
5. **Il ritmo e la simulazione**, insieme. «Sta finendo» per stima si accende solo quando la
   simulazione raggiunge gli obiettivi del §9.2.
6. **Le domande.**
7. **I collegamenti**: il segnale «da usare presto» nei consigli (#39), la riga «da controllare»
   nella spesa (#40).

I passi 1–4 usano solo fatti e si possono consegnare subito. Dal 5 in poi entrano le stime.

## 11. Fuori da questo documento

- Notifiche push, mail o promemoria fuori dall'app (spec §3.2).
- Pesare o contare le cose a mano come abitudine: la correzione esiste, ma non è il modo normale.
- Foto, scontrini e riconoscimento automatico (spec §17.6, R2).
- Giudizi di sicurezza alimentare, valori nutrizionali.
- Cancellare o buttare qualcosa al posto tuo.
- Statistiche sullo spreco («questo mese hai buttato…»).

## 12. Decisioni

Le domande della issue #41, più quelle nate scrivendo. La proprietaria le ha affidate all'agente,
che le ha decise così. Ognuna si può cambiare: basta dirlo, e il documento si aggiorna prima del
codice.

1. **Quanto chiedere?** Al massimo una domanda al giorno per persona, contando tutte le dispense e
   le case, e solo dentro l'app: una card in Dispensa e nella creazione della lista. Niente
   notifiche push (spec §3.2). Le scelte facoltative dentro un'azione tua non contano (§7.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
2. **Scadenze subito o prima «sta finendo»?** Prima «Sta finendo» e «Da ricomprare». Le scadenze
   entrano nella stessa prima versione, ma solo come date proposte che confermi tu: una data non
   confermata non si salva (§6).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
3. **Notifiche fuori dall'app?** No: niente push, mail o badge fuori dall'app. Tutto quello che
   l'app ha da dirti lo trovi quando la apri.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
4. **Da cosa impara il ritmo?** Dai cicli di cui si conosce la fine (finito, risposte, correzioni,
   «Era finito» alla spesa), non dai semplici intervalli tra un acquisto e l'altro, che si
   ingannano da soli appena l'app fa comprare prima (§5.3). Media che dimentica piano: l'ultimo
   ciclo pesa il 30%.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Le stime possono cambiare la dispensa?** No. Una stima propone e basta, e una scorta con
   quantità sconosciuta non entra mai da sola in «Da ricomprare»: al massimo diventa una domanda
   (§3, §5.6).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
6. **Che data proporre?** La più prudente del catalogo (il numero più basso), e la data stampata
   vince sempre finché il prodotto è chiuso (§6.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
7. **Cosa è già selezionato nella lista?** Solo le voci di «Da ricomprare» che vengono da un fatto
   o da una stima con fiducia alta. Quelle con fiducia media si vedono ma le scegli tu (§8.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*

## Appendice: per chi scrive il codice

### A.1 Migrazione: solo aggiunte

Una migrazione, generata con `pnpm db:generate --name pantry-events`. Tutto si aggiunge, niente si
toglie, così la release precedente continua a funzionare se il deploy torna indietro (vedi A.7).

| Cosa | Cambiamento |
|---|---|
| enum `inventory_event_type` | `+ finished`, `+ correction`, `+ discarded`, `+ answer`. `ALTER TYPE … ADD VALUE` va bene dentro la transazione della migrazione (PostgreSQL 18), purché la stessa migrazione non usi i valori nuovi |
| enum nuovo `lot_storage` | `fridge`, `freezer`, `pantry` |
| enum nuovo `lot_expiry_source` | `user`, `suggested` |
| `pantry_lots` | `storage lot_storage NULL`, `opened_on date NULL`, `expiry_source lot_expiry_source NULL`. **Nessun vincolo** che leghi `expires_on` e `expiry_source`: la release precedente scrive `expires_on` senza sapere dell'origine. Una data con origine vuota vale come `user` |
| tabella nuova `pantry_staples` | `id`, `pantry_id` (FK, cascade), `ingredient_id` (FK), `threshold_quantity numeric NULL`, `threshold_unit unit NULL`, `created_by_principal_id` (FK, set null), `version`, `created_at`, `updated_at`. Unico `(pantry_id, ingredient_id)`. Check: soglia e unità tutte e due piene o tutte e due vuote, quantità > 0 |
| tabella nuova `pantry_questions` | `id`, `principal_id` (FK, cascade), `pantry_id` (FK, cascade), `ingredient_id` (FK), `asked_on date` (giorno in `Europe/Rome`), `shown_at`, `answered_at NULL`, `answer pantry_answer NULL` (`yes`, `low`, `no`, `dont_know`), `answered_by_principal_id NULL`, `event_id NULL` (FK `inventory_events`, set null). **Unico `(principal_id, asked_on)`**: il limite di una al giorno lo tiene il database. Indice `(pantry_id, ingredient_id, asked_on)` |
| `pantries.house_id` | Lo aggiunge la migrazione di #43, non questa |

Nessuna tabella per le stime: si ricalcolano dagli eventi (A.4). Per una casa sono poche centinaia
di eventi all'anno per dispensa. Se un giorno servisse, una cache si aggiunge dopo, senza cambiare
il risultato.

### A.2 Gli eventi

`InventoryEventCreate` in `packages/contracts/src/pantry.ts` diventa un'unione discriminata su
`type`. Le quantità sono `Quantity` (decimale come stringa, unità).

```ts
type InventoryEventCreate =
  | { operationId; type: "purchase";
      adjustments: { ingredientId; quantity; expiresOn?: string | null; expirySource?: "user" | "suggested";
                     storage?: Storage | null; before?: "finished" | "some" | null }[] }
  | { operationId; type: "consumption"; adjustments: { ingredientId; quantity }[] }   // come oggi
  | { operationId; type: "finished";  adjustments: { ingredientId; lotId?: string }[] }
  | { operationId; type: "discarded"; adjustments: { lotId; quantity?: Quantity | null; reason?: "expired" | "spoiled" | "other" }[] }
  | { operationId; type: "correction"; adjustments: { lotId; before: LotState; after: LotState }[] }
  | { operationId; type: "answer";    adjustments: { ingredientId; questionId; answer: "yes" | "low" | "no" | "dont_know" }[] };
```

In `applyInventoryEvent` (`apps/api/src/routes/pantries.ts`):

- **purchase**: con `expiresOn` crea sempre un lotto nuovo; senza, si somma come oggi a un lotto
  noto **senza data e con lo stesso luogo**. `before: "finished"` si scrive nell'evento e serve
  solo al ritmo.
- **finished**: senza `lotId`, tutti i lotti dell'alimento (noti e «c'è, non so quanto») diventano
  `absent`; con `lotId`, solo quello.
- **discarded**: come un consumo su un lotto preciso; senza `quantity`, tutto il lotto. Il
  risultato non produce domande.
- **correction**: la scrive `PATCH /pantries/:id/lots/:lotId` nella stessa transazione, solo se
  cambiano quantità o stato. `operationId` = `lot:<lotId>:v<version>`, così un PATCH ripetuto non
  scrive due eventi. Il PATCH resta il modo per cambiare data, luogo e `opened_on`.
- **answer**: `no` si applica come `finished`; `low` e `yes` non toccano i lotti. La riga di
  `pantry_questions` si aggiorna nella stessa transazione.
- Il consumo che porta un lotto a zero lo segna `absent` come oggi. Per il ritmo vale come
  «Finito» solo se l'alimento è da tenere sempre: il riepilogo di «Ho cucinato» l'ha detto
  («Finisce: va in Da ricomprare») e la persona ha confermato.
- `inventory_events.adjustments` di un consumo registra la **quantità chiesta** dalla ricetta;
  `result.notSubtracted` quello che non c'era. Per il ritmo, quanto ha usato la ricetta è la
  quantità chiesta meno quella non scalata.

L'anteprima di «Ho cucinato» (`POST /cooking-records/preview`, `apps/api/src/routes/cooking.ts`)
aggiunge per ogni riga: `shortfall` (richiesta oltre quello che risulta), `unknownPresence` (c'è già:
`presenceUnknown`) e `finishesStaple`. La pagina mostra le scelte del §4.2 solo su queste righe.

### A.3 Le date proposte

Funzione pura in `packages/domain/src/pantry/expiry.ts`:

```ts
suggestExpiry({ shelfLife, storage, opened, purchasedOn, openedOn, currentExpiresOn, printed }): string | null
```

- `shelfLife` è la durata del catalogo (`alimenti.md` §7.4), giorni minimi e massimi per luogo e
  stato. Senza durata per quel luogo e stato: `null`.
- Chiuso: `purchasedOn + min`. Aperto: `min(currentExpiresOn, openedOn + min_aperto)`. Con una data
  stampata e il prodotto chiuso: la data stampata.
- `POST /pantries/:id/expiry-suggestions` riceve `[{ ingredientId, storage, opened }]` e risponde con
  le date. La pagina le mostra in grigio; solo il tocco su «Va bene» le manda con
  `expirySource: "suggested"`.
- «In scadenza»: `0 ≤ expiresOn − oggi ≤ 3` giorni, nel fuso `Europe/Rome` (`zonedDate`). Il
  segnale del §8.1 vale 1 per 0–1 giorni e 0,6 per 2–3.

### A.4 La stima

Funzione pura in `packages/domain/src/pantry/estimate.ts`, senza database né rete. Tutto in
`decimal.js`, nella dimensione di base dell'alimento con `toBase` (`alimenti.md` §11); se una
quantità non si converte, quell'evento non entra nel conto e la fiducia scende a bassa.

```ts
estimateStaple({ events, lots, staple, shopping, now, timeZone }): {
  level: Quantity | null;                 // null = non si sa
  basis: "fact" | "estimate" | null;
  runOut: { from: string; to: string } | null;   // date, solo con fiducia media o alta
  confidence: "fact" | "high" | "medium" | "low";
  restock: { reason: "finished" | "low" | "threshold" | "estimate"; certain: boolean } | null;
  suggestedQuantity: Quantity | null;
  question: { kind: "borderline" | "cold" | "unknown_quantity"; score: number } | null;
}
```

**Punti fermi (pin).** Momenti con livello noto, in ordine di tempo:

| Evento | Livello |
|---|---|
| `finished`, `answer: no`, `purchase` con `before: "finished"` (prima di sommare) | 0 |
| `answer: low` | 1/8 dell'ultima quantità comprata (valore iniziale, lo regola la simulazione) |
| `correction` con quantità | la quantità nuova |

**Un ciclo** va dal pin *a* al pin *b*, con Δt = tempo in giorni (almeno 1; due pin nello stesso
giorno si uniscono):

```text
P = acquisti tra a e b        R = consumi delle ricette tra a e b        W = buttato tra a e b
fuori_obs = max(0, (L_a + P − R − W − L_b) / Δt)
ricette_obs = R / Δt
```

**Media che dimentica piano** (α = 0,3; w = 1 per un ciclo vero, 0,5 per un acquisto fatto da
sola senza «Era finito»):

```text
d = x − m
m ← m + α·w·d
v ← (1 − α·w)·(v + α·w·d²)
n ← min(10, n·(1 − α·w) + w)
```

`m_fuori`, `v_fuori` per il ritmo fuori ricetta; `m_ric` per le ricette. Il primo ciclo
inizializza `m = x` e `v = (x/2)²`.

**Limiti dall'alto** (`answer: yes`, `purchase` con `before: "some"`, «Ce l'ho ancora»): il livello
è almeno ¼ dell'ultima quantità comprata. Se `m_fuori` porterebbe sotto, il ritmo era troppo veloce:

```text
r_max = (L_pin + P − R − W − L_min) / Δt
se 0 < r_max < m_fuori:  m_fuori ← (m_fuori + r_max) / 2
```

e, se la stima del livello era sotto `L_min`, si riparte da un pin morbido a `L_min + 1/10`
dell'ultima confezione, che non produce osservazioni.

**Un acquisto suggerito dall'app** (la voce era in «Da ricomprare» per stima) senza `before` non
chiude il ciclo: `P` cresce e basta. Questo è il punto che nella prova del §9.3 separa il metodo
stabile da quello che cresce senza fine.

**Livello a un istante t**, dall'ultimo pin:

```text
L(t) = L_pin + P − R − W − m_fuori·(t − t_pin)        (mostrato come max(0, L))
```

`basis = "fact"` se il pin è di oggi, altrimenti `"estimate"`. Senza ritmo (`n = 0`) non si
sottrae niente: il livello è quello che risulta dai lotti noti, con `basis = "fact"`, oppure `null`
se non c'è nessun lotto noto.

**Probabilità di finire entro h giorni:**

```text
m_tot = m_fuori + m_ric        (con il calendario, m_ric·h si sostituisce con i pasti previsti)
span  = (t − t_pin) + h
σ     = sqrt( v_fuori·span² + c²·m_tot²·max(span, 1) )      c = 0,7 (irregolarità dei giorni)
p_fine(h) = Φ( (m_tot·h − L(t)) / σ )
```

**Prossima spesa.** `d_next` = giorni fino alla data della lista aperta, se c'è; altrimenti media
che dimentica piano (α = 0,3) dei giorni tra due giornate con un acquisto in quella dispensa, a
partire da 7 finché non ci sono due intervalli. `gap` = la stessa media.

**Fiducia.** Con `cv = sqrt(v_fuori) / m_tot` e `età = (t − t_pin) / ciclo_solito`
(`ciclo_solito` = ultima quantità comprata / `m_tot`):

| Fiducia | Condizioni |
|---|---|
| `high` | `n ≥ 3`, `cv ≤ 0,35`, `età ≤ 2` |
| `medium` | `n ≥ 1`, `cv ≤ 0,7`, `età ≤ 3` |
| `low` | il resto, o nessun ciclo |

Un gradino in meno se nella dispensa non ci sono eventi da più di `2·gap` giorni, o se un evento
del ciclo non si converte.

**«Da ricomprare».**

- `certain: true` se l'ultimo fatto è `finished`, `discarded` (tutto), `answer: no | low`, oppure se
  il livello dai soli fatti (senza `m_fuori`) è sotto la soglia.
- `certain: false` se la fiducia è almeno `medium` e `p_fine(d_next) ≥ p* = 0,35`, oppure se `L(t)`
  è sotto la soglia.
- I lotti `present_unknown` non danno mai `restock` per stima.

**Quantità proposta:** `max(confezione_ultima, m_tot·(d_next + gap) − L(t))`, nella dimensione di
base; la lista (#40) la trasforma in confezioni.

**Finestra di fine** (solo `medium` e `high`): le date in cui `p_fine` passa il 20% e l'80%.

### A.5 Le domande

- `GET /pantry-question`: la domanda di oggi per la persona, o `null`. Al primo accesso del giorno
  sceglie tra le dispense che la persona può vedere (le sue e quelle delle sue case) e fa
  `INSERT … ON CONFLICT (principal_id, asked_on) DO NOTHING`, poi rilegge: due telefoni insieme
  vedono la stessa domanda.
- **Punteggio.** `borderline`: `1 − 2·|p_fine(d_next) − 0,5|`, solo se `p_fine` è tra 0,25 e 0,75.
  `cold` e `unknown_quantity`: 0,5. A parità, `d_next` più piccolo, poi `ingredient_id`.
- **Esclusioni**: la stessa coppia dispensa e alimento chiesta negli ultimi 3 giorni (a chiunque
  della casa) o, dopo un `yes`, negli ultimi `max(3, ciclo_solito/4)` giorni; tre righe di fila con
  `shown_at` pieno e `answered_at` vuoto mettono in pausa le domande della persona per 7 giorni.
- `POST /pantry-questions/:id/answer` `{ operationId, answer }`: scrive l'evento `answer` e chiude,
  nella stessa transazione, le righe aperte di oggi per la stessa dispensa e alimento (per una
  casa). Un id di un'altra persona risponde 404 (AGENTS.md).

### A.6 Le altre rotte e i contratti

| Rotta | Cosa fa |
|---|---|
| `PUT /pantries/:id/staples/:ingredientId` | `{ threshold: Quantity \| null, expectedVersion? }`: segna da tenere sempre, con o senza soglia |
| `DELETE /pantries/:id/staples/:ingredientId` | toglie il segno |
| `GET /pantries/:id/outlook` | `{ restock: [...], runningLow: [...], expiring: [...] }`, ognuno con alimento, motivo, fiducia, quantità proposta e date |
| `POST /pantries/:id/expiry-suggestions` | A.3 |
| `POST /lists/:id/purchases` | «Aggiungi gli acquisti alla dispensa»: dalle righe spuntate costruisce un evento `purchase` sulla dispensa della lista, con `operationId` = `list:<listId>:<operationId del browser>` |

Tutti i tipi stanno in `packages/contracts` (Zod). Le rotte filtrano per la persona della sessione
(e, dopo #43, per le sue case) e rispondono 404 a un id estraneo o malformato.

Il segnale per i consigli (§8.1) è una funzione pura `useSoonSignal(lots, today)` →
`Map<ingredientId, 0 | 0.6 | 1>`, che `packages/domain/src/search/rank.ts` riceve come gli altri
segnali; il peso lo decide `consigli.md`.

### A.7 Il deploy che torna indietro

Ogni push su `main` va in produzione, e se la release nuova non risponde in tempo si torna alla
precedente (`docs/deploy.md`). Le migrazioni partono all'avvio, quindi la release precedente deve
funzionare con lo schema nuovo:

- colonne e tabelle nuove sono facoltative o nuove: la release precedente non le legge;
- i valori nuovi dell'enum compaiono solo in righe nuove di `inventory_events`, che la release
  precedente legge solo per `operation_id` (lo stesso `operation_id` non si riusa tra tipi diversi,
  perché ha prefissi diversi);
- nessun vincolo nuovo su colonne che la release precedente scrive (per questo niente check tra
  `expires_on` ed `expiry_source`, A.1).

La PR della migrazione lo deve dire comunque, come chiede la regola del progetto.

### A.8 La simulazione

- `packages/domain/src/pantry/simulate.ts`: generatore di case finte con un seme (`mulberry32` o
  simile), scenari del §9.1, e le tre strategie del confronto.
- `packages/domain/src/pantry/simulate.test.ts`: per ogni scenario, 50 semi fissi; i test falliscono
  se una misura del §9.2 esce dall'obiettivo. Le proprietà del §9.4 con test a proprietà.
- `pnpm --filter @boh/domain sim:frigo`: stampa la tabella delle misure, per regolare `α`, `p*`, `c`
  e il livello di «Sta finendo». I valori scelti si scrivono in `docs/decisions.md`.
- Solo dati sintetici; niente database, rete o React.
