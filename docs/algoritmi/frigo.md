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
`alimenti.md`, `condivisione.md`, `consigli.md` e `spesa.md` sono ancora in PR (#47, #45, #51, #52):
i collegamenti funzionano quando entrano anche loro.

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
| **Ciclo** | Il tempo tra due momenti in cui si sa quanto ne resta: per esempio da quando segni finito il latte a quando lo segni finito di nuovo. |
| **Sta finendo** | La stima dice che, se non lo compri alla prossima spesa, resti senza. |
| **Da ricomprare** | L'elenco delle cose da tenere sempre che sono finite o stanno finendo. La lista successiva le propone. |
| **In scadenza** | Un lotto con una data confermata da oggi a fra tre giorni. |

## 2. Da dove partiamo

Cosa c'è oggi nel codice (`origin/main` a `ddc2f5a`):

| Cosa | Com'è fatto oggi |
|---|---|
| Dispense (`pantries`) | Di una sola persona, solo con account. Quella «in uso per la spesa» è una preferenza salvata nel browser. |
| Lotti (`pantry_lots`) | Alimento, prodotto facoltativo, quantità e unità, scadenza facoltativa, nota. Quattro stati: quantità nota, «c'è, non so quanto», assente, da verificare per scadenza (spec §10.2). Nessun luogo (frigo, freezer, dispensa) e nessun «aperto il». |
| Eventi (`inventory_events`) | Solo due tipi: **acquisto** e **consumo**. Ognuno ha un `operation_id` unico per dispensa: ripetere la stessa operazione non scala due volte. |
| Acquisto | Somma la quantità a un lotto noto senza scadenza dello stesso alimento, altrimenti crea un lotto nuovo. Non porta né data né luogo. |
| Consumo | Toglie dai lotti noti, prima quello che scade prima, **saltando quelli già scaduti**, come l’anteprima. Non va mai sotto zero: un lotto che arriva a zero diventa «assente», e quello che mancava torna indietro come «non scalato». I lotti «c'è, non so quanto» non vengono toccati. |
| «Ho cucinato» | Un'anteprima propone le quantità da scalare per le porzioni cucinate; tu le correggi e confermi. Ricetta cucinata e consumo si salvano insieme, una volta sola. |
| Aggiungere, correggere o togliere un lotto a mano | Crea, cambia o cancella il lotto, ma **non lascia traccia** negli eventi. Una dispensa ha al massimo 300 lotti, contando anche quelli assenti. |
| Motore dei costi | Sottrae i lotti noti, tratta «c'è, non so quanto» come presenza da confermare e **ignora i lotti scaduti** (spec §10.2 e §10.4). |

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
4. **Poche domande.** Al massimo una al giorno per persona, solo dentro l'app (§7.2). Lo spec
   esclude le notifiche push (§3.2); qui escludiamo anche mail e badge fuori dall'app.
5. **Non è un giudizio di sicurezza alimentare** (spec §10.2). Una data proposta è un aiuto per
   ricordare, non dice se un cibo si può ancora mangiare.

## 4. Gli eventi

Ogni cambiamento della dispensa è un **evento**, con chi l'ha fatto e quando. Gli eventi non si
cancellano: sono la storia da cui l'app impara. Ogni evento si applica una volta sola anche se il
telefono lo rimanda (spec §21.5), e nessuno porta una quantità sotto zero.

| Evento | Quando | Cosa cambia nella dispensa | Cosa impara il ritmo (§5) |
|---|---|---|---|
| **Spesa fatta** | Dalla lista, «Aggiungi gli acquisti alla dispensa»; oppure aggiungendo un lotto a mano | Aggiunge le quantità vere | Le quantità entrate. Con «Era finito», chiude anche un ciclo |
| **Ricetta cucinata** | «Ho cucinato», dopo la conferma | Toglie le quantità della ricetta, scalate alle porzioni | Quanto se ne va con le ricette |
| **Finito** | Un tocco sul lotto o sull'alimento | Il lotto diventa «assente» | Se era l'ultimo lotto, chiude un ciclo: in quel momento ne restava zero |
| **Correzione** | Cambi a mano quantità o stato, o togli un lotto | La quantità o lo stato nuovi | Con una quantità, chiude un ciclo: in quel momento ne restava tanto così |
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
senza data si somma a un lotto senza data, come oggi. Il lotto ricorda anche **quanto è grande una
confezione** (1 l), così «L'ho aperto» su «2 × 1 l» apre una bottiglia sola (§6.2).

Una lista di casa si aggiunge alla dispensa **una volta sola**: ogni riga ricorda che è già
entrata, e se Giulia preme «Aggiungi gli acquisti» dopo Bianca, quelle righe non entrano due volte.

I lotti assenti non contano nel limite di 300 lotti per dispensa, e una spesa senza data riusa il
lotto assente dello stesso alimento invece di crearne uno nuovo. La storia resta negli eventi.

### 4.2 Ricetta cucinata: chiede solo se non torna

«Ho cucinato» resta com'è oggi: un riepilogo delle quantità da scalare per le porzioni che hai
cucinato, che correggi e confermi. Si aggiunge solo questo:

| Cosa succede | Cosa fa l'app |
|---|---|
| Tutto torna: c'era abbastanza | Scala e basta. Nessuna domanda |
| La ricetta chiede **più di quanto risulta** («servono 200 g di pasta, ne risultano 150») | Una riga sola: «Ne avevi più di quanto risulta?» **Sì, ne resta ancora** (il lotto diventa «c'è, non so quanto») · **No, è finita** (il lotto diventa assente) |
| L'alimento c'è ma con **quantità sconosciuta** | Una scelta facoltativa: «Ne è rimasto?» **Sì** · **Finito**. Se non rispondi, resta com'era |
| Una cosa da tenere sempre **arriva a zero** | Nessuna domanda: il riepilogo dice già «Finisce: va in Da ricomprare», e confermando lo confermi |
| q.b., ingredienti opzionali, unità che non si convertono («un filo d'olio») | Non si scala niente e non si chiede niente |

Anche queste scelte stanno dentro un'azione tua e non contano nel limite di una domanda al giorno.
Il riepilogo e il consumo vero usano gli stessi lotti: un lotto scaduto non si scala (§6.3), a meno
che tu non abbia detto «Ancora buono».
Un pasto del calendario di casa si scala una volta sola, anche se lo segnano due persone
(`condivisione.md` §10.4).

### 4.3 Finito, Buttato, Correzione

- **Finito.** Sulla card di un alimento: tutti i suoi lotti di quella dispensa diventano assenti.
  Sul singolo lotto: solo quello.
- **Buttato.** Sul lotto: tutto (di solito) o una parte, con un motivo facoltativo (scaduto,
  andato a male, altro). Il ritmo non lo conta come consumo.
- **Correzione.** Quando cambi a mano la quantità o lo stato di un lotto, o lo togli, il
  cambiamento diventa un evento con il prima e il dopo. Una quantità scritta da te è il fatto più
  preciso che ci sia. Cambiare solo la data o il luogo non è una correzione della quantità.

**Più lotti dello stesso alimento.** Conta sempre l'alimento intero in quella dispensa. Un alimento
da tenere sempre va in «Da ricomprare» per un fatto solo quando **tutti** i suoi lotti sono assenti:
se butti il latte scaduto ma c'è un'altra bottiglia, non va da ricomprare. E se anche un solo lotto
è «c'è, non so quanto», la quantità dell'alimento è sconosciuta (§5.6).

## 5. Quanto ne resta: il ritmo delle cose da tenere sempre

### 5.1 Da tenere sempre

- Lo segni tu, per una dispensa: «olio extravergine, da tenere sempre». Le basi del catalogo
  compaiono come proposta, **spente** (spec §10.3).
- Se vuoi, aggiungi una **soglia**: «avvisami sotto i 500 ml». La soglia si scrive nell'unità di
  base dell'alimento (`alimenti.md` §11), così si confronta con i cucchiai delle ricette.
- Senza soglia, decide la stima: «se non lo compro alla prossima spesa, resto senza?».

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

Nella card restano le quantità dei lotti, come oggi («risulta: 1 l»). La stima sta su una riga a
parte, con la parola «stima» e la sua fiducia: «ne restano circa 700 ml (stima)».

Se segni ogni volta che cucini, il ritmo fuori ricetta scende verso zero e la stima diventa quasi un
fatto. Se non segni mai niente, il ritmo fuori ricetta impara tutto il consumo da solo. Funziona in
tutti e due i casi; segnare le ricette lo rende più preciso (§9.3).

### 5.3 Come impara il ritmo

*Riscritto il 25/12/2026: `docs/decisions.md`, «Frigo, passo 5 bis». Prima il ritmo era una media dei
cicli.*

L'app non tiene un ritmo solo: ne segue **tanti insieme**, da «una confezione in tre giorni» a «una
in un anno». Per ognuno sa quanto dovrebbe restarne oggi, e quanto quel ritmo è credibile. Ogni fatto
sposta la credibilità:

- **«Finito»**: sono più credibili i ritmi che finivano proprio adesso;
- **«Sta finendo»**: quelli per cui ne resta poco;
- **«Sì, c'è ancora»**: quelli lenti. Per questo non serve richiederlo subito;
- **una correzione con la quantità**: quelli che arrivano a quel numero;
- **alla spesa, «Prima ne avevi?»**: finito, oppure ce n'era ancora;
- **una ricetta segnata**: quello che ha preso c'era, quindi non era già finito;
- **una spesa in cui non l'hai comprato**: probabilmente ne avevi ancora;
- **nessun «Finito» da un po'**: vuol dire poco, perché ci si dimentica di segnarlo.

Il ritmo è in grammi, millilitri o pezzi al giorno, non in confezioni: se cambi formato resta giusto.
Dopo ogni ciclo un po' di credibilità passa ai ritmi vicini, così se cambi abitudini l'app ti segue.

**Perché non basta guardare quanto passa tra un acquisto e l'altro.** Sembra il modo più semplice,
e prima che l'app ricordi qualcosa funziona: compri il latte quando è finito. Ma appena l'app dice
«ricompra il latte», tu lo ricompri **prima** che finisca. Il tempo tra due acquisti si accorcia,
l'app crede che tu beva più latte, te lo fa ricomprare ancora prima, e così via. Nella simulazione
questo giro fa crescere la scorta senza fermarsi. Per questo:

- **un acquisto che l'app ti ha suggerito non dice niente** su quanto ne restava, a meno che tu
  risponda «Era finito»;
- **un acquisto che fai tu**, di una cosa che l'app non aveva segnato, conta come «probabilmente era
  finito», e meno se secondo la stima ne avevi ancora parecchio;
- **l'evento della spesa ricorda se l'acquisto veniva da «Da ricomprare»**, e perché: non lo
  ricalcoliamo dopo, così cambiare un parametro non riscrive il passato.

**All'inizio non sa niente, e lo dice.** Tutti i ritmi sono possibili; sono solo un po' meno credibili
quelli strani (una confezione in due giorni o in sei mesi, o un cibo fresco che durerebbe il triplo
della sua scadenza). Non inventiamo un consumo medio per alimento. Finché i ritmi credibili sono
troppo diversi tra loro la fiducia è bassa e valgono solo i fatti.

**Quando un conto non torna** (una quantità sconosciuta, un'unità che non si converte), il livello
resta sconosciuto fino al prossimo fatto che lo dice.

**Quando sei via.** Dopo nove giorni senza una spesa, una ricetta o una risposta, l'app conta metà del
consumo: forse non c'è nessuno. Dopo quattro settimane senza niente in tutta la dispensa non stima più.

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

- l'hai segnato finito o buttato (tutti i lotti), o hai risposto «No, è finito» o «Sta finendo»;
- quello che risulta, solo dai fatti, è sotto la tua soglia.

**Per una stima**, solo con fiducia almeno media:

- è **probabile che non basti fino alla spesa dopo la prossima**, con un margine del 30%: se non la
  compri alla prossima, rischi di restare senza. «Probabile» vuol dire almeno il 60% se quasi tutto il
  consumo è nelle ricette segnate, almeno il 45% altrimenti, perché se ne sa di meno;
- oppure tutto quello che c'è scade prima di quella spesa;
- oppure la stima è sotto la tua soglia.

Le spese l'app le conosce dal loro ritmo in quella dispensa: quanti giorni passano di solito tra
una spesa e l'altra (all'inizio, una settimana). Mentre crei una lista, la prossima spesa è quella.

Ogni voce dice perché c'è e quanto è sicura: «Olio — l'hai segnato finito», «Latte — sta finendo
(stima)». E propone **quanto comprare**: circa due settimane, almeno una confezione e **mai più di
quanto se ne mangia prima della scadenza**. La lista (#40) la trasforma in confezioni vere.

Una voce esce da «Da ricomprare» quando compri l'alimento, o quando tocchi «Ce l'ho ancora» (che
vale come la risposta «Sì»).

### 5.6 Le scorte con quantità sconosciuta

Per un alimento con un lotto «c'è, non so quanto» non c'è una quantità da stimare. Resta il
tempo: «di solito il basilico dura 6 giorni, l'hai comprato 7 giorni fa». Questo non entra mai da solo in «Da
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
- **Spostato in freezer** propone oggi più la durata in freezer, al posto della data di prima.
  Tolto dal freezer, oggi più la durata in frigo da aperto.
- **La data scritta da te** (di solito quella stampata) **vince sempre** su quella del catalogo,
  finché il prodotto è chiuso e resta dov'era.
- **«L'ho aperto» su più confezioni** («2 × 1 l») apre una confezione sola: diventa un lotto a sé,
  con la sua data nuova, e il resto resta chiuso.
- **Se il catalogo non sa niente** di un alimento, non si propone niente.

### 6.3 Gli stati

| Stato | Quando | Cosa si vede | Cosa fa l'app |
|---|---|---|---|
| **In scadenza** | Data confermata da oggi a fra tre giorni | «Scade domani» | Le ricette che lo usano salgono nei consigli (§8.1) |
| **Scaduto** | Data confermata passata | «Scaduto ieri: è ancora buono?» **Ancora buono** · **Buttato** | Non lo propone come sicuramente utilizzabile, non lo conta nella spesa (spec §10.2, come oggi) e non lo scala dopo una ricetta. Non lo cancella mai da solo |
| **Senza data** | Nessuna data | Niente | Nessuna stima di scadenza: quello che non si sa resta sconosciuto |

«Ancora buono» è una tua decisione: ti chiede fino a quando, con una data nuova scritta da te (di
solito fra un paio di giorni). Il lotto torna utilizzabile fino a quella data; quella vecchia resta
nella storia degli eventi.

## 7. Quanto siamo sicuri, e quando chiediamo

### 7.1 La fiducia

Ogni stima ha una fiducia. Dipende da **quanto si somigliano i ritmi ancora credibili** (§5.3) e da
**quanto è precisa la data di fine** che danno. *(Dal 25/12/2026; prima contava i cicli.)*

| Fiducia | Quando | Cosa si vede |
|---|---|---|
| **Fatto** | Oggi hai scritto la quantità a mano, o l'hai segnato finito | La quantità (o «finito»), senza la parola «stima» |
| **Alta** | Almeno 3 cicli, e la data sbaglia in media al massimo di un quinto del ciclo | «Finisce verso giovedì (stima)» |
| **Media** | I ritmi credibili si somigliano, e c'è almeno un ciclo chiuso o una settimana di uso | «Finisce tra mercoledì e sabato (stima)» |
| **Bassa** | Tutto il resto, o quattro settimane senza niente nella dispensa | Nessuna stima, né numero né data. Restano le quantità dei lotti come oggi («risulta»). Se serve, una domanda |

La fiducia riguarda la stima, non i lotti: «risulta 1 l» si vede sempre, perché è la somma di
quello che hai segnato. Una risposta come «Sta finendo» o «Sì» non diventa mai una quantità
mostrata.

Le soglie esatte sono nell'appendice (A.4).

### 7.2 Le domande

Quando la stima non basta per decidere, l'app chiede:

> **C'è ancora latte?**
> Sì · Sta finendo · No, è finito · Non so

| Risposta | Cosa diventa |
|---|---|
| **Sì** | Un fatto: ce n'è ancora. I lotti non cambiano; se l'app pensava che stesse finendo, il ritmo rallenta. Non si chiede mai di una cosa già segnata finita |
| **Sta finendo** | Un fatto: ne resta poco. Va in «Da ricomprare» e chiude un ciclo |
| **No, è finito** | Come «Finito» sull'alimento: tutti i lotti diventano assenti, va in «Da ricomprare» e chiude un ciclo |
| **Non so** | Niente cambia. La domanda conta comunque come fatta |

Le regole:

- **Al massimo una domanda al giorno per persona**, contando tutte le dispense e le case.
- **Solo dentro l'app**: una card in cima alla Dispensa e quando crei una nuova lista. Mai una
  notifica, una mail o un badge fuori dall'app (lo spec esclude le notifiche push, §3.2; il resto lo
  escludiamo noi).
- **Su cosa si chiede**, in quest'ordine di utilità:
  1. una cosa da tenere sempre per cui **la risposta può cambiare cosa comprare**. Solo da due giorni
     prima della spesa prevista, o mentre crei la lista, e solo se «Sta finendo» o «No» sono
     probabili almeno al 30%: di una cosa che quasi di sicuro c'è non si chiede;
  2. una cosa con quantità sconosciuta che ha superato la sua durata solita (§5.6).
- **Non insiste.** La stessa cosa non si richiede per almeno 3 giorni, e dopo un «Sì» non prima di
  un quarto del suo ciclo solito. Una card ignorata conta come fatta. Se ignori la card tre giorni
  di fila, le domande si fermano per una settimana.
- **Le scelte dentro le tue azioni non contano**: «Prima ne avevi?» alla spesa e «Ne è rimasto?»
  dopo «Ho cucinato» sono facoltative e non consumano la domanda del giorno.
- **Se nel frattempo lo dici da te** (segni il latte finito, o lo compri), la domanda sul latte
  sparisce.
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
(tutto o più di metà: pieno; meno: metà; quantità sconosciute: metà). Proposta di peso: una ricetta
che usa una cosa in scadenza oggi vale **fino a 1,8 volte** tanto, come una preferita (formula
nell'appendice, A.6). Il peso finale lo fissa `consigli.md`, insieme agli altri.

- La spiegazione dice perché, in una frase: «Usa la panna che scade domani».
- **I filtri rigidi vincono sempre**: una ricetta con un allergene non risale perché usa la panna.
- Le cose che **stanno finendo** non danno bonus: servono per i pasti già previsti, non vanno
  spinte.
- Solo date **confermate**: una data mai confermata non esiste (§6.1).

*Nel codice dal 22/12/2026, in calendario, home, Sorprendimi e ruota. Quanto del lotto usa la ricetta
non conta ancora: `docs/decisions.md`, «Frigo, passo 7».*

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
- Senza stime (oggi), la riga è «da controllare» quando la quantità non si sa, o quando un lotto
  senza data, che basterebbe, è lì da più della durata solita del suo alimento (`spesa.md` §4.3).
- I lotti scaduti non coprono niente (come oggi). Con il calendario, un lotto che scade prima del
  giorno del pasto non copre quel pasto.
- **Dopo la spesa**, «Aggiungi gli acquisti alla dispensa» (§4.1) porta in dispensa le confezioni
  intere: se servivano 300 g e hai comprato il pacco da 500, entrano 500 g. Quando cucini, la
  ricetta ne usa 300 e ne restano 200.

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

Settimane finte di spesa e cucina, generate in modo che ogni prova si possa ripetere identica.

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
| **Finiti senza avviso** | Volte in cui una cosa da tenere sempre finisce senza che fosse in «Da ricomprare» alla spesa prima, contate dal terzo ciclo in poi, in tutti e due i modi | Al massimo il 30% di quelli del modo «solo Finito» |
| **Falsi allarmi** | Acquisti suggeriti quando ne restava abbastanza per arrivare alla spesa dopo, con un margine del 30% | Al massimo il 30% con le ricette segnate, il 50% senza |
| **Scorta media** | Quante confezioni ci sono in media | Stabile nel tempo: non deve crescere settimana dopo settimana |
| **Errore sulla data di fine** | A metà ciclo, di quanti giorni sbaglia la data mostrata con fiducia alta (il giorno in cui la possibilità di averlo finito arriva al 50%), rispetto alla lunghezza del ciclo | Al massimo il 25% |
| **Fiducia onesta** | Quante volte la fine vera cade nella finestra calcolata: dal 10% al 90% di possibilità con fiducia alta, dal 20% all'80% con media | Almeno 8 su 10 con fiducia alta, 6 su 10 con media |
| **Domande** | Quante a settimana, e quante cambiano qualcosa (risposta «Sta finendo» o «No») | Al massimo 3 a settimana per persona in media (7 è il limite); almeno 1 su 5 utile |
| **Avvio** | Quanti cicli servono per arrivare alla fiducia media | Al massimo 2 |
| **Scadenze** | Quante cose con data confermata si usano prima della data, con e senza il segnale «da usare presto» | Meglio che senza; mai peggio in nessuno scenario |

Se dopo le regolazioni la simulazione non arriva agli obiettivi, le stime restano spente: le parti
fatte solo di fatti (§10, passi 1–4) funzionano lo stesso, e il documento torna a Bianca con i numeri.

### 9.3 Una prova preliminare

*La simulazione vera è in `docs/decisions.md`: «Frigo, passo 5» (22/12/2026, il primo metodo) e
«Frigo, passo 5 bis» (25/12/2026, il metodo di oggi, con gli obiettivi raggiunti e quelli no).
La riga «Intervalli tra acquisti» qui sotto ha un errore di formula, spiegato lì.*

Per scegliere il metodo è stata fatta una prova veloce: una casa con 8 cose da tenere sempre, un
anno, ripetuto 200 volte, una persona finta come nel §9.1, ma con la spesa sempre ogni 7 giorni,
cicli da 5 a 40 giorni e niente cibi freschi o scadenze. La soglia era quella di allora: almeno il
35% di possibilità di finire. Lo script è [`prove/frigo_prova.py`](prove/frigo_prova.py): non fa parte dell'app, si lancia
con `python3 docs/algoritmi/prove/frigo_prova.py` e stampa questa tabella. Sono numeri **indicativi**: servono a vedere la direzione, non a
promettere un risultato. La simulazione vera, nel codice, li rifà con tutti gli scenari.

| Modo | Finiti all'anno, per cosa | Falsi allarmi | Scorta media, per cosa | Domande a settimana, per casa |
|---|---|---|---|---|
| Solo «Finito» | 16,0 | — | 0,4 confezioni | 0 |
| Intervalli tra acquisti | 2,6 | 94% | **cresce senza fermarsi** | 0 |
| Il nostro, 90% delle ricette segnate | 3,3 | 31% | 1,4 confezioni | 2,3 |
| Il nostro, ricette segnate in parte (0%, 50% o 90%, a caso per ogni cosa) | 4,6 | 43% | 1,5 confezioni | 2,5 |
| Il nostro, nessuna ricetta segnata | 5,5 | 54% | 1,6 confezioni | 2,7 |

Cosa ci dice:

- **Gli intervalli tra acquisti non bastano**: finisce poco perché si compra troppo. Appena l'app fa
  comprare prima, crede che si consumi di più e fa comprare sempre di più (§5.3); quasi tutti gli
  avvisi sono falsi allarmi. Con i cicli la scorta resta stabile.
- **I finiti calano tra due terzi e quattro quinti** rispetto a «solo Finito», con circa due
  domande e mezza a settimana per tutta la casa.
- **Non siamo ancora agli obiettivi del §9.2**: senza ricette segnate i finiti sono il 34% di
  «solo Finito» (obiettivo 30%) e i falsi allarmi il 54% (obiettivo 50%); con le ricette segnate i
  falsi allarmi sono il 31% (obiettivo 30%). La prova usa l'orizzonte e i valori di partenza senza
  regolarli: è il lavoro della simulazione vera.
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
- Stessi dati di partenza, stesso risultato.

## 10. Ordine di lavoro proposto

1. **Gli eventi**: Finito, Buttato, Correzione registrata; i tocchi sulla card (#33).
   *Fatto il 19/12/2026 (PR #88): `docs/decisions.md`, «Frigo, passo 1».*
2. **«Aggiungi gli acquisti alla dispensa»** dalla lista, con le quantità vere (#30, #4).
   *Fatto il 20/12/2026: `docs/decisions.md`, «Frigo, passo 2». Luogo, date proposte e «Prima ne
   avevi?» arrivano con i passi 3 e 4.*
3. **Da tenere sempre e «Da ricomprare» dai fatti**: finito, buttato, sotto soglia. La lista
   successiva li propone (#30).
   *Fatto il 20/12/2026: `docs/decisions.md`, «Frigo, passo 3». «Prima ne avevi?» arriva con
   le stime (passo 5), «Ce l'ho ancora» con il 6.*
4. **Luogo, «aperto il», date proposte**: servono le durate del catalogo (`alimenti.md`, #38).
   *Fatto il 21/12/2026: `docs/decisions.md`, «Frigo, passo 4: luogo, «aperto il» e date
   proposte».*
5. **Il ritmo e la simulazione**, insieme. «Sta finendo» per stima e le domande «in bilico»
   (§7.2, il primo caso) si accendono solo quando la simulazione raggiunge gli obiettivi del §9.2.
   *Fatto il 22/12/2026: `docs/decisions.md`, «Frigo, passo 5: il ritmo e la simulazione». La
   simulazione **non** raggiunge gli obiettivi: le stime restano spente e nell'app non cambia
   niente. Anche «Prima ne avevi?» (§4.1) aspetta: torna insieme alle stime, chiesta una volta per
   alimento.*
   *Rifatto il 25/12/2026 con un altro metodo: `docs/decisions.md`, «Frigo, passo 5 bis». Manca un
   obiettivo solo, la crescita della scorta quando cambiano le confezioni: le stime restano spente.*
6. **Le domande.** *Non si costruisce, per ora: le stime sono spente (passo 5), e una risposta che
   serve a imparare il ritmo non cambierebbe niente di visibile. Il caso utile, una cosa con
   quantità sconosciuta o più vecchia del solito, si chiede nella lista quando serve davvero
   (passo 7): `docs/decisions.md`, «Frigo, passo 7».*
7. **I collegamenti**: il segnale «da usare presto» nei consigli (#39), la riga «da controllare»
   nella spesa (#40).
   *Fatto il 22/12/2026: `docs/decisions.md`, «Frigo, passo 7: i collegamenti».*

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
   Dal 25/12/2026 la media è sostituita da tanti ritmi seguiti insieme (§5.3), che imparano anche da
   quello che succede dentro un ciclo. Gli intervalli tra acquisti da soli restano esclusi.
   *Deciso su delega della proprietaria, 25/12/2026, si può cambiare.*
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

Una migrazione, generata con `pnpm db:generate --name pantry-events` **dopo** che sono entrate le
migrazioni delle PR precedenti (per esempio `0009_houses` di #56): il migratore di Drizzle salta una
migrazione più vecchia dell'ultima applicata, quindi va rigenerata dopo ogni rebase. Tutto si
aggiunge, niente si toglie, così la release precedente continua a funzionare se il deploy torna
indietro (A.7).

| Cosa | Cambiamento |
|---|---|
| enum `inventory_event_type` | `+ finished`, `+ correction`, `+ discarded`, `+ answer`. Il migratore applica tutte le migrazioni in sospeso in una transazione sola, e un database nuovo (test, sviluppo) le applica tutte: quindi **nessuna migrazione, né questa né una successiva, usa i valori nuovi nel suo SQL**. Li usa solo il codice |
| enum nuovi | `lot_storage` (`fridge`, `freezer`, `pantry`), `lot_expiry_source` (`user`, `suggested`), `pantry_answer` (`yes`, `low`, `no`, `dont_know`) |
| `pantry_lots` | `storage lot_storage NULL`, `opened_on date NULL`, `expiry_source lot_expiry_source NULL`, `package_quantity numeric NULL` (la confezione, nell'unità del lotto). **Nessun vincolo** che leghi `expires_on` e `expiry_source`: la release precedente scrive `expires_on` senza sapere dell'origine. Una data con origine vuota vale come `user` |
| `shopping_items` | `added_to_pantry_at timestamptz NULL`, `added_to_pantry_event_id uuid NULL` (FK `inventory_events`, set null): una riga entra in dispensa una volta sola (A.6) |
| tabella nuova `pantry_staples` | `id`, `pantry_id` (FK, cascade), `ingredient_id` (FK), `threshold_quantity numeric NULL`, `threshold_unit unit NULL`, `created_by_principal_id` (FK, set null), `version`, `created_at`, `updated_at`. Unico `(pantry_id, ingredient_id)`. Check: soglia e unità tutte e due piene o tutte e due vuote, quantità > 0 |
| tabella nuova `pantry_questions` | `id`, `principal_id` (FK, cascade), `pantry_id` (FK, cascade), `ingredient_id` (FK), `asked_on date` (giorno in `Europe/Rome`), `shown_at NULL`, `answered_at NULL`, `answer pantry_answer NULL`, `answered_by_principal_id NULL` (FK, set null), `closed_reason NULL` (`answered`, `answered_by_other`, `fact`), `event_id NULL` (FK `inventory_events`, set null). **Unico `(principal_id, asked_on)`**: una al giorno per persona. **Unico `(pantry_id, ingredient_id, asked_on)`**: la stessa cosa a una persona sola per giorno |
| `pantries.house_id` | Lo aggiunge la migrazione di #43, non questa |

Il limite di 300 lotti per dispensa (`POST /pantries/:id/lots`) conta solo i lotti non `absent`.

Nessuna tabella per le stime: si ricalcolano dagli eventi (A.4). Per una casa sono poche centinaia
di eventi all'anno per dispensa. Se un giorno servisse, una cache si aggiunge dopo, senza cambiare
il risultato, perché tutto quello che dipende da una decisione dell'app (per esempio se un acquisto
era suggerito) è scritto nell'evento.

Quando il catalogo unisce due alimenti (`alimenti.md` §3.6), `pantry_staples`, `pantry_questions` e
gli `ingredientId` dentro gli eventi seguono il rimando: la stima legge gli eventi risolvendo prima
l'alimento unito.

### A.2 Gli eventi

`InventoryEventCreate` in `packages/contracts/src/pantry.ts` diventa un'unione discriminata su
`type`. Le quantità sono `Quantity` (decimale come stringa, unità).

```ts
type InventoryEventCreate =
  | { operationId; type: "purchase";
      adjustments: { ingredientId; quantity; packageQuantity?: Quantity | null;
                     expiresOn?: string | null; expirySource?: "user" | "suggested"; storage?: Storage | null;
                     before?: "finished" | "some" | null;
                     fromRestock?: "fact" | "estimate" | null }[] }       // scritto alla creazione, mai ricalcolato
  | { operationId; type: "consumption"; adjustments: { ingredientId; quantity }[] }   // come oggi
  | { operationId; type: "finished";  adjustments: { ingredientId; lotId?: string }[] }
  | { operationId; type: "discarded"; adjustments: { lotId; quantity?: Quantity | null; reason?: "expired" | "spoiled" | "other" }[] }
  | { operationId; type: "correction"; adjustments: { lotId; before: LotState | null; after: LotState | null }[] }
  | { operationId; type: "answer";    adjustments: { ingredientId; questionId; answer: "yes" | "low" | "no" | "dont_know" }[] };
```

Gli `operationId` scritti dal server hanno un prefisso con i due punti (`cook:`, `lot:`, `list:`,
`meal:`). Quelli che arrivano dal browser sono UUID (`apps/web/src/lib/operation.ts`): il contratto
li rifiuta se contengono `:`, così un client non può occupare l'id di un'operazione del server.

In `applyInventoryEvent` (`apps/api/src/routes/pantries.ts`):

- **purchase**: con `expiresOn` crea sempre un lotto nuovo; senza, si somma come oggi a un lotto
  noto **ancora chiuso, senza data e con lo stesso luogo**, oppure riusa un lotto `absent` dello stesso alimento.
  `before` e `fromRestock` si scrivono nell'evento e servono solo al ritmo.
- **consumption**: salta i lotti scaduti (`expires_on < oggi`), come fa l'anteprima, con la stessa regola condivisa.
- **finished**: senza `lotId`, tutti i lotti dell'alimento (noti e «c'è, non so quanto») diventano
  `absent`; con `lotId`, solo quello.
- **discarded**: come un consumo su un lotto preciso, anche scaduto; senza `quantity`, tutto il
  lotto. Il risultato non produce domande.
- **correction**: la scrivono, nella stessa transazione, `PATCH /pantries/:id/lots/:lotId` quando
  cambiano quantità o stato, `DELETE /pantries/:id/lots/:lotId` (`after: null`) e
  `POST /pantries/:id/lots` (`before: null`; un lotto aggiunto a mano con una quantità nota si
  registra invece come `purchase`). `operationId` = `lot:<lotId>:v<version>`, così una richiesta
  ripetuta non scrive due eventi. Il PATCH resta il modo per cambiare data, luogo e `opened_on`.
  «Ancora buono» è un PATCH della data con `expirySource: "user"`.
- **«L'ho aperto»** su un lotto con `quantity > package_quantity`: nella stessa transazione toglie
  una confezione dal lotto e crea un lotto nuovo di una confezione, con `opened_on` e la data
  confermata. Non è un evento di quantità (il totale dell'alimento non cambia).
- **answer**: `no` si applica come `finished`; `low` e `yes` non toccano i lotti. La riga di
  `pantry_questions` si aggiorna nella stessa transazione.
- Il consumo che porta un lotto a zero lo segna `absent` come oggi. Per il ritmo vale come
  «Finito» solo se l'alimento è da tenere sempre e **tutti** i suoi lotti sono assenti: il
  riepilogo di «Ho cucinato» l'ha detto («Finisce: va in Da ricomprare») e la persona ha
  confermato.
- `inventory_events.adjustments` di un consumo registra la **quantità chiesta** dalla ricetta;
  `result.notSubtracted` quello che non c'era. Per il ritmo, quanto ha usato la ricetta è la
  quantità chiesta meno quella non scalata.
- Dopo qualunque evento su un alimento, la domanda aperta di oggi su quella dispensa e quell'alimento
  si chiude con `closed_reason = 'fact'`.

L'anteprima di «Ho cucinato» (`POST /cooking-records/preview`, `apps/api/src/routes/cooking.ts`)
aggiunge per ogni riga `shortfall` (richiesta oltre quello che risulta) e `finishesStaple`, accanto
al `presenceUnknown` che c'è già. La pagina mostra le scelte del §4.2 solo su queste righe.
`CookingRecordCreate.consumption` aggiunge `resolutions: { ingredientId; choice: "has_more" |
"finished" }[]`: nella stessa transazione, `has_more` porta i lotti dell'alimento a «c'è, non so
quanto» con un evento `correction`, `finished` scrive un evento `finished`. Gli `operationId` sono
`cook:<id>:has_more:<ingredientId>` e `cook:<id>:finished:<ingredientId>`.

### A.3 Le date proposte

Funzione pura in `packages/domain/src/pantry/expiry.ts`:

```ts
suggestExpiry({ shelfLife, action, storage, today, purchasedOn, currentExpiresOn, currentSource }): string | null
// action: "add" | "open" | "to_freezer" | "from_freezer"
```

- `shelfLife` è la durata del catalogo (`alimenti.md` §7.4), giorni minimi e massimi per luogo e
  stato. Senza durata per quel luogo e stato: `null`.
- `add`: con `currentSource = "user"` (data scritta da te) quella; altrimenti `purchasedOn + min`
  chiuso, nel luogo.
- `open`: `today + min` aperto nel luogo; se c'è una data attuale, la più vicina tra le due.
- `to_freezer`: `today + min` in freezer, al posto della data attuale.
- `from_freezer`: `today + min` aperto in frigo.
- `POST /pantries/:id/expiry-suggestions` riceve `[{ ingredientId, lotId?, action, storage }]` e
  risponde con le date. La pagina le mostra in grigio; solo il tocco su «Va bene» le manda con
  `expirySource: "suggested"`.
- «In scadenza»: `0 ≤ expiresOn − oggi ≤ 3` giorni, nel fuso `Europe/Rome` (`zonedDate`). Il
  segnale del §8.1 vale 1 per 0–1 giorni e 0,6 per 2–3.

### A.4 La stima

Funzioni pure in `packages/domain/src/pantry/`, senza database né rete: `estimate.ts` legge i fatti e
prepara la risposta, `level.ts` (`StapleLevel`) è il filtro. Le quantità registrate sono in
`decimal.js`, nella dimensione di base dell'alimento con `toBase` (`alimenti.md` §11); il filtro usa
numeri normali, perché sono statistiche. Lavora sull'**alimento intero** in una dispensa, sommando i
suoi lotti.

```ts
estimateStaple({ events, lots, staple, shoppingDays, lastActivity, now, timeZone, makingList }): {
  recorded: Quantity | null;              // «risulta»: somma dei lotti noti; null se un lotto è present_unknown
  estimate: Quantity | null;              // stima del livello; null con fiducia bassa
  runOut: { date: string; from: string; to: string } | null;   // solo con fiducia media o alta
  confidence: "fact" | "high" | "medium" | "low";
  restock: { reason: "finished" | "low" | "threshold" | "estimate"; certain: boolean } | null;
  suggestedQuantity: Quantity | null;
  question: { kind: "borderline" | "cold" | "unknown_quantity"; score: number } | null;
}
```

Se un lotto dell'alimento è `present_unknown`, `recorded` ed `estimate` sono `null`, non c'è
`restock` per stima, e l'unica cosa possibile è la domanda `unknown_quantity` (§5.6).

**Confezione di riferimento** `Q`: il `packageQuantity` dell'ultimo acquisto, o la sua quantità se
manca. Gli eventi `purchase` portano anche `useBy`, l'ultimo giorno in cui si può mangiare: una data
«da consumarsi entro», non un «preferibilmente entro».

**Il filtro** (*dal 25/12/2026*). Una griglia di ipotesi: il consumo fuori ricetta `r`, da `Q/400` a
`Q/2,5` al giorno con passo 1,4, per due irregolarità dei giorni `c² ∈ {0,6; 2,5}`. `Q` è la
confezione del primo acquisto. All'inizio pesano 1, tranne una confezione che dura meno di 3 giorni
(0,2), più di 60 (0,35) o più di 3 volte la scadenza (0,2). Per ogni ipotesi il filtro tiene la
distribuzione di quanto è andato via senza essere segnato, in passi di `Q/14`, più la probabilità che
sia finito.

Il consumo fuori ricetta di `g` giorni è una gamma di media `r·g` e scala `c²·(r + ricette)`, dove
`ricette` è la media giornaliera delle ricette segnate. Dopo 9 giorni senza un segno di presenza (una
spesa, una ricetta, una risposta) i giorni valgono metà. Quando un lotto passa la sua data, esce dal
conto; si usa prima il lotto più vecchio.

Ogni fatto moltiplica le ipotesi per quanto lo spiegano, e poi si normalizza:

| Fatto | Verosimiglianza |
|---|---|
| è finito e nessuno lo segna | 0,45 (si segna circa il 55% delle volte) |
| `finished` | probabilità che finisse quel giorno; 0,1 se era già finito prima |
| `finishesStaple` in un consumo | 1 se restava al massimo un passo; 0,02 altrimenti |
| `answer: yes` | 1 da `Q/4` in su; 0,15 sopra `Q/8`; 0,02 sotto |
| `answer: low` | 1 tra 0 e `Q/4`; 0,02 altrimenti |
| `answer: no`, `before: "finished"`, acquisto fatto da sola (`fromRestock = null`) | 1 a zero; 0,3 sotto `Q/20`; 0,01 sopra |
| `before: "some"` | 1 sopra `Q/20`; 0,02 sotto |
| acquisto suggerito (`fromRestock` pieno) senza `before` | niente: il livello sale e basta |
| spesa in cui non è stato comprato | 1 se ce n'era; 0,05 se era finito |
| `correction` con quantità | 1 entro un passo; 0,0001 altrimenti. Poi il livello è quello |
| consumo o «buttato» più grande di quello che restava | 0,3 se il livello stimato non bastava; 0,05 se era già finito |
| `discarded` | il conto scende; non dice altro sul ritmo |

Alla fine di un ciclo l'1% di ogni ipotesi passa a ciascuna delle due vicine. Una quantità
sconosciuta, un'unità che non si converte o fatti incompatibili tra loro rendono il livello
sconosciuto fino al prossimo fatto che lo dice. Il secondo acquisto dello stesso giorno non chiude un
altro ciclo.

**Spese.** `gap` = media di 5 intervalli finti da 7 giorni e degli ultimi 12 veri, senza quelli da 14
giorni in su (eravate via). `d_next = max(0, ultima_spesa + gap − oggi)`, 0 mentre si crea una lista.
L'orizzonte di decisione è **`H = d_next + gap`**.

**Fiducia.**

| Fiducia | Condizioni |
|---|---|
| `medium` | deviazione standard del consumo giornaliero ≤ 0,75 volte la sua media, e almeno un ciclo chiuso o 7 giorni con qualcosa in casa |
| `high` | in più, almeno 3 cicli ed errore atteso sulla data ≤ 0,2 cicli |
| `low` | il resto, o nessun evento nella dispensa da più di 28 giorni |

`fact` solo se oggi c'è una correzione con quantità o un livello 0.

**«Da ricomprare».**

- `certain: true` se tutti i lotti dell'alimento sono assenti, se l'ultima risposta è `low`, oppure
  se `recorded` è sotto la soglia.
- `certain: false` se la fiducia è almeno `medium` e: `P(livello ≥ 1,3 · consumo di H) ≤ p`, con
  `p = 0,4` quando almeno il 70% del consumo è nelle ricette segnate e `p = 0,55` altrimenti; oppure
  il livello atteso è sotto la soglia. Anche se tutto quello che c'è scade prima di `H`.
- Mai per stima se un lotto è `present_unknown`.

**Quantità proposta:** `max(Q, m·min(14, k) − livello atteso)`, dove `m` è il consumo giornaliero e
`k` i giorni in cui il cibo resta buono; per un cibo con scadenza al massimo `⌊m·k/Q⌋` confezioni, e
almeno una. La lista (#40) la trasforma in confezioni.

**Data e finestra di fine** (solo `medium` e `high`): `date` = il giorno in cui la probabilità di
averlo finito arriva al 50%. Finestra: dal 7% al 93% con `high` (un po' più larga dell'80% promesso),
dal 20% all'80% con `medium`. La pagina mostra `date` con `high` e la finestra con `medium`.

### A.5 Le domande

- `GET /pantry-question`: la domanda di oggi per la persona, o `null`. La prima volta nel giorno
  sceglie tra le dispense che la persona può vedere (le sue e quelle delle sue case), dal punteggio
  più alto, e prova `INSERT … ON CONFLICT DO NOTHING`. Se l'inserimento non passa per
  `(principal_id, asked_on)`, un altro telefono ha già scelto: rilegge quella. Se non passa per
  `(pantry_id, ingredient_id, asked_on)`, quella cosa è già stata chiesta a qualcun altro della
  casa: prova il candidato successivo.
- `POST /pantry-questions/:id/shown`: la pagina lo chiama quando la card è davvero sullo schermo, e
  imposta `shown_at`. Un `GET` di precaricamento non conta come domanda ignorata.
- **Punteggio** (*dal 25/12/2026*). Solo se `d_next ≤ 2` o si sta creando la lista, e solo se
  `P(low o no) ≥ 0,3`: `valore della risposta + (P(low o no) − 0,3)/2`. Il valore è quanto la
  risposta migliora in media la scelta di comprare o no. `borderline` con fiducia almeno media,
  `cold` senza. `unknown_quantity`: 0,5. A parità, `d_next` più piccolo, poi `ingredient_id`. Mai su
  un alimento con tutti i lotti assenti, né nel giorno in cui è stato comprato.
- **Esclusioni**: la stessa coppia dispensa e alimento chiesta negli ultimi 3 giorni (a chiunque
  della casa) o, dopo un `yes`, negli ultimi `max(3, ciclo_solito/4)` giorni; tre righe di fila con
  `shown_at` pieno e `answered_at` vuoto mettono in pausa le domande della persona per 7 giorni.
- `POST /pantry-questions/:id/answer` `{ operationId, answer }`: ricontrolla che la persona veda
  ancora quella dispensa (può essere uscita dalla casa in giornata), scrive l'evento `answer` e
  chiude, nella stessa transazione, le altre righe aperte di oggi per la stessa dispensa e alimento
  (`closed_reason = 'answered_by_other'`). Un id di un'altra persona risponde 404 (AGENTS.md).

### A.6 Le altre rotte e i contratti

| Rotta | Cosa fa |
|---|---|
| `PUT /pantries/:id/staples/:ingredientId` | `{ threshold?: Quantity \| null, expectedVersion? }`: segna da tenere sempre, con o senza soglia; senza `threshold` segna e basta, e una soglia che c'è resta. Fatto al passo 3, risponde con l'outlook |
| `DELETE /pantries/:id/staples/:ingredientId` | toglie il segno (idempotente, 204). Fatto al passo 3 |
| `GET /pantries/:id/outlook` | `{ restock: [...], runningLow: [...], expiring: [...] }`, ognuno con alimento, motivo, fiducia, quantità proposta e date. Al passo 3 risponde `{ pantryId, staples, restock }`, solo dai fatti; `runningLow` ed `expiring` arrivano con i passi 4 e 5 |
| `POST /pantries/:id/expiry-suggestions` | A.3 |
| `POST /shopping-lists/:id/purchases` | «Aggiungi gli acquisti alla dispensa». Blocca la lista (`FOR UPDATE`), prende le righe scelte con `added_to_pantry_at` vuoto (di default quelle spuntate), scrive un evento `purchase` sulla dispensa scelta (una che la lista può usare) e segna le righe nella stessa transazione. `operationId` = `list:<listId>:<operationId del browser>`. Due persone che premono insieme: la seconda trova le righe già segnate e non aggiunge niente. Fatto al passo 2 |

Tutti i tipi stanno in `packages/contracts` (Zod). Le rotte filtrano per la persona della sessione
(e, dopo #43, per le sue case) e rispondono 404 a un id estraneo o malformato.

Il segnale per i consigli (§8.1) è `expiryIndex` in `packages/domain/src/recommend/expiry.ts`, che il
motore dei consigli riceve come gli altri segnali: vale 1, 0,6 o 0 per alimento, e il peso di una
ricetta è `× (1 + 0,8·segnale)`. La quota del lotto che la ricetta usa (1 se almeno metà, 0,5
altrimenti o con quantità sconosciute) non è ancora nel codice.

### A.7 Il deploy che torna indietro

Ogni release va in produzione appena è su `main`, e se la release nuova non risponde in tempo si torna alla
precedente (`docs/deploy.md`). Le migrazioni partono all'avvio, quindi la release precedente deve
funzionare con lo schema nuovo:

- colonne e tabelle nuove sono facoltative o nuove: la release precedente non le legge;
- i valori nuovi dell'enum compaiono solo in righe nuove di `inventory_events`, che la release
  precedente legge solo per `operation_id`; gli id del server hanno prefissi diversi e quelli del
  browser non hanno `:` (A.2), quindi non si scontrano;
- nessun vincolo nuovo su colonne che la release precedente scrive (per questo niente check tra
  `expires_on` ed `expiry_source`, A.1).

Mentre gira la release precedente, però:

- aggiunte, modifiche e cancellazioni di lotti a mano non scrivono eventi: la stima tratta un
  cambiamento senza evento come un buco, e se il conto non torna scarta il ciclo (A.4);
- una data cambiata può restare con `expiry_source = 'suggested'`: vale comunque come data
  confermata, perché l'ha scritta una persona;
- gli acquisti si sommano senza guardare `storage`: un lotto può avere un luogo sbagliato, che si
  corregge a mano.

La PR della migrazione lo deve dire comunque, come chiede la regola del progetto.

### A.8 La simulazione

- `packages/domain/src/pantry/simulate.ts`: generatore di case finte con un seme (`mulberry32` o
  simile), scenari del §9.1, e le tre strategie del confronto. La prova preliminare
  (`docs/algoritmi/prove/frigo_prova.py`) è il punto di partenza, da riscrivere in TypeScript.
- `packages/domain/src/pantry/simulate.test.ts`: per ogni scenario, 50 semi fissi; i test falliscono
  se una misura del §9.2 esce dall'obiettivo. Le proprietà del §9.4 con test a proprietà.
- `pnpm --filter @boh/domain sim:frigo`: stampa la tabella delle misure. Per provare altri valori si
  usano altri semi (`--seeds 2001-2030 --cover 42 --needless 0.35`), mai quelli della verifica
  (1–50) né il terzo gruppo (5001–5050). I valori scelti si scrivono in `docs/decisions.md`.
- Solo dati sintetici; niente database, rete o React.
