# Il calendario: più giorni, la casa e i commenti

Progetto per l'issue #29, scritto prima del codice. Riprende anche il punto 1 di #4 («Pianifica
più giorni, una spesa sola»). È un anticipo di R2, «Collaborazione persistente tra account» (spec
§3 e §17.1), come le case.

Si appoggia su quattro documenti che hanno già deciso molto, e che qui non si decide di nuovo:

- `condivisione.md`: ogni persona ha un calendario personale e ogni casa ne ha uno condiviso (§4).
  Dice chi lo legge e chi lo cambia (§6.1, §8), cos'è «A tavola» (§7.1), come funzionano gli ospiti a
  tavola (§7.3), le versioni dei pasti e «Ho cucinato» (§10.4), il polling (§10.2) e la matrice
  degli accessi (§12). Gli inviti sono quelli della casa (§5): il calendario non ne ha di suoi;
- `consigli.md`: il motore unico che propone le ricette, con il contesto del calendario (§5.4,
  §7, §9, A.3);
- `spesa.md`: dai pasti alla lista (§3, §4), il ricalcolo (§8) e l'ordine di lavoro (§11);
- `frigo.md`: cosa succede alla dispensa quando si cucina (§4.2, §8).

Le domande aperte sono state decise il 20/12/2026 su delega della proprietaria: sono nel §17 e si
possono ancora cambiare. `docs/decisions.md` («Il calendario: più giorni, la casa e i commenti»)
rimanda qui.

Il testo è pensato per essere letto da Bianca. Tabelle, rotte e contratti stanno in fondo,
nell'appendice «Per chi scrive il codice». Persone, ricette e date degli esempi sono inventate.

In breve:

1. **Ogni giorno ha cinque posti**: colazione, pranzo, merenda, cena e dolce. In un posto ci sono
   fino a tre voci: una ricetta con le sue persone, una voce libera («pizza fuori») o gli avanzi di
   un altro pasto.
2. **Si riempie a mano o con il motore dei consigli.** Da una ricetta, dalle proposte per un
   posto, o con «Riempi i giorni vuoti», che propone tutta la settimana in una volta e non salva
   niente finché non confermi.
3. **Il calendario di casa è di tutti i membri**, come deciso in `condivisione.md`. Ognuno può
   segnare `Non ci sarò` a un pasto con un tocco: cambiano le persone, i vincoli e la spesa.
4. **Sui pasti di casa si lasciano commenti brevi** («compro io il pesce»), solo tra chi è in casa.
   Niente notifiche: un contatore sul pasto e in cima al calendario dice cosa c'è di nuovo.
5. **Dai giorni scelti nasce una lista**, con l'algoritmo di `spesa.md`. Se poi il calendario
   cambia, la lista lo dice e propone le differenze; non cambia da sola.
6. **«Ho cucinato» parte dal pasto** e scala la dispensa una volta sola, anche se lo premono in due.

## 1. Parole

| Parola | Cosa vuol dire qui |
|---|---|
| **Calendario** | I pasti di una persona (personale) o di una casa (di casa). Ha un solo padrone (`condivisione.md` §3.4). |
| **Giorno** | Una data del calendario, a Roma. Non ha ore. |
| **Posto** | Uno dei cinque momenti del giorno: colazione, pranzo, merenda, cena, dolce. |
| **Pasto** o **voce** | Una cosa messa in un posto: una ricetta con le persone, una voce libera o gli avanzi. |
| **Voce libera** | Un testo breve che non è una ricetta: «pizza fuori», «da mamma», «avanzi del frigo». Non entra nella spesa. |
| **Avanzi** | Un pasto che mangia quello che un altro pasto ha cucinato in più: «Avanzi del ragù di lunedì». |
| **A tavola** | Chi mangia un pasto di casa (`condivisione.md` §7.1). |
| **Commento** | Un messaggio breve, firmato, attaccato a un pasto di casa. |
| **Riempi i giorni vuoti** | La proposta del motore per i posti vuoti di più giorni. |

## 2. Da dove partiamo

- **Il calendario non c'è.** Nessuna tabella e nessuna pagina. Le liste nascono da ricette scelte a
  mano (spec §15.1) o da una stanza.
- **Le case ci sono** (PR #56, #63): membri, inviti, dispense e liste di casa, il filtro d'accesso
  comune, il polling con ETag. Mancano due cose che `condivisione.md` lega al calendario:
  `house_recipe_shares` (le ricette private condivise con la casa) e gli ospiti a tavola
  (`docs/decisions.md`, «Case condivise: prima versione»). Arrivano con questo lavoro (§14).
- **Il motore dei consigli** è in `packages/domain/src/recommend/` (consigli §11, passi 1 e 2) e
  sa già scegliere il pasto e il tempo (§5.4). Il calendario è il suo passo 6.
- **«Ho cucinato»** c'è (`apps/api/src/routes/cooking.ts`): anteprima, consumo, storico personale.
  L'identità dell'operazione oggi nasce nel browser (`condivisione.md` §1).
- **Le esigenze alimentari** (#24) ci sono: il filtro unico delle allergie (`dietary/gate.ts`).

### Cosa prendiamo da Mealie, e cosa no

Solo idee: Mealie è AGPL e non copiamo codice.

- **Lo prendiamo**: la settimana come vista principale; le voci che non sono ricette (le «note» del
  piano); la lista della spesa da un giorno o da tutto il piano; le regole per giorno e pasto, che
  per noi sono filtri rigidi del motore (consigli §4, filtro 7).
- **Non lo prendiamo**: l'estrazione uniforme a caso (da noi decide il motore con i pesi); il
  feed iCal del piano (un link segreto che chiunque può leggere, e in casa ci sono dati di più
  persone); il tipo «contorno» come posto a sé (da noi un contorno è una seconda voce nel posto).

## 3. Il modello

### 3.1 Due calendari, le stesse regole

Come deciso in `condivisione.md` §4: ogni persona con account ha **un calendario personale**, ogni
casa ha **un calendario di casa**.

- **Serve un account**, come per dispense e case. Un ospite che apre il calendario vede il
  pannello d'accesso, come in Dispensa.
- **I calendari nascono da soli.** Il personale con l'account, quello di casa con la casa; la
  migrazione li crea per gli account e le case che esistono già. Nessuno deve «creare un
  calendario», e nessuna lettura scrive nel database.
- **Il personale è privato.** Nessuno lo vede, nemmeno chi vive con te.
- **Quello di casa lo leggono e lo cambiano tutti i membri attivi** (`condivisione.md` §6.1,
  decisione 2 di quel documento). Chi entra vede anche i giorni passati (§5.3 di quel documento).
- **Nel personale si vedono anche i pasti di casa** in cui sei a tavola, col nome della casa, in
  sola lettura (`condivisione.md` §3.3). Si cambiano dal calendario di casa: il pasto ha «Apri in
  Casa Milano». Un pasto di casa da cui ti sei tolta (`Non ci sarò`) non compare nel tuo.
- **Il selettore in alto** è quello di Dispensa e Lista: «Mie · Casa Milano · Casa di mamma». «Mie»
  è il calendario personale, con dentro i pasti di casa.

Se nello stesso posto c'è un pasto tuo e uno di casa, si vedono tutti e due. Nella vista «Mie» il
pasto di casa porta l'avviso «Hai anche una cena tua giovedì: ci sei alla cena di casa?», con `Non ci sarò`
lì accanto. È solo un suggerimento nella tua pagina: la casa non vede mai il tuo
calendario.

### 3.2 Giorni e posti

Ogni giorno ha cinque posti, nell'ordine: **colazione, pranzo, merenda, cena, dolce**. Li ha chiesti
la proprietaria.

- **Pranzo e cena si vedono sempre** (nella settimana sono aperti finché non li si chiude). Colazione, merenda e dolce si vedono quando hanno qualcosa;
  nella settimana su schermo largo ogni posto è una riga che si apre e si chiude dal suo nome (chiusa mostra le foto
  piccole dei piatti e senza «+»: per aggiungere si apre, o ci si trascina sopra un pasto); la scelta resta su quel dispositivo. (Fino al
  24/12/2026 c'era «Mostra colazione, merenda e dolce», una volta per la settimana: `decisions.md`, «La settimana:
  pasti chiudibili».) Nelle impostazioni del calendario si possono
  fissare («Mostra sempre: colazione»). Sette giorni per cinque posti su un telefono sono
  trentacinque righe: quasi tutte vuote.
- **Il dolce è un posto a sé**, dopo la cena, non legato a un pasto: la torta della domenica è il
  dolce della domenica. Il motore ci propone solo ricette della categoria «dolci» (spec §7.3): è una
  regola fissa del posto (consigli §4, filtro 7).
- **Fino a tre voci per posto**, quindi al massimo quindici in un giorno. Un pranzo può essere «primo
  e secondo» o «pasta e insalata». Le voci di un posto hanno un ordine, che si cambia.
- **Il giorno è una data a Roma**, senza ore, come in tutto il resto (consigli §9).

### 3.3 Le voci

Una voce è di uno di tre tipi.

| Tipo | Cosa contiene | Nella spesa | «Ho cucinato» |
|---|---|---|---|
| **Ricetta** | La ricetta, le persone, una nota facoltativa | Sì | Sì |
| **Voce libera** | Un testo di 1–80 caratteri («pizza fuori») | No: «Non nella spesa» (spesa §3.1) | No |
| **Avanzi** | Il pasto da cui vengono, le persone | No: il pasto d'origine compra anche per loro (§5) | «Mangiati», senza dispensa né storico |

**La ricetta.** La voce ricorda la ricetta e ne salva il titolo. Finché il pasto non è cucinato
segue **l'ultima versione** della ricetta: chi corregge una dose lo vede nella spesa. Quando si
cucina, lo storico ricorda la versione usata (come oggi). Se la ricetta sparisce o smette di
essere condivisa con la casa, resta il titolo con «ricetta non più disponibile» o «ricetta non più
condivisa» (`condivisione.md` §4), e la voce esce dalla spesa con quella riga in «Non nella spesa».

**Le persone.** Ogni ricetta ha le sue persone (1–50), come ogni pasto di `spesa.md` §3.2.

- Nel **calendario di casa** di default **seguono chi è a tavola**: membri presenti più ospiti. Se
  Giulia segna `Non ci sarò`, la cena passa da 3 a 2 persone. Chi cambia le persone a mano le
  stacca da «A tavola»; la voce lo dice («3 persone, a tavola siete in 2») e propone «Segui chi è a
  tavola». Una voce nuova senza numero segue la tavola; con un numero scelto a mano no. Se a tavola
  non resta nessuno (tutti assenti, nessun ospite) le persone restano quelle di prima, e il
  pasto dice «Nessuno a tavola»: una ricetta ha sempre le sue persone, e rimettere qualcuno a tavola
  ridà il conto.
- **Il numero è salvato nel pasto**, e il server lo aggiorna a ogni cambio della sua tavola («Non ci
  sono», un ospite, uno spostamento), anche per un pasto passato ancora nei giorni in cui si scrive:
  chi corregge la cena di ieri vuole il numero giusto. Chi entra o esce dalla casa, invece, cambia
  solo i pasti **aperti** (data da oggi in avanti, non cucinati, non saltati): non riscrive le
  persone di una cena già mangiata (§6).
- Nel **personale** di default sono le persone che usi di solito (quelle del contesto della
  ricerca, spec §4.2), e si cambiano a mano. La pagina le manda; se una richiesta arriva senza, il
  server usa la resa della ricetta quando è in persone, altrimenti 2.
- Una ricetta con la resa non in persone (pezzi, teglie) resta con l'avviso «Non dice un numero
  preciso di persone: dosi della ricetta», come oggi (consigli §4).

**La nota.** Ogni voce, anche nel personale, può avere una nota di 200 caratteri: «scongela il
pesce la sera prima», «con l'insalata». Fa parte del pasto: chi può cambiare il pasto la cambia, e
non ha firma. Nel calendario di casa, per parlarne c'è invece il commento (§7).

### 3.4 Esempio: una settimana di Casa Milano

Casa Milano: Bianca e Giulia. Domenica 20 dicembre 2026 Bianca mette i pasti della settimana. Sono
gli stessi pasti dell'esempio di `spesa.md` §3.5, così la spesa del §8 torna con quei numeri.

| Giorno | Pranzo | Cena | Altri posti |
|---|---|---|---|
| Lunedì 21 | — | Carbonara, 2 persone | — |
| Martedì 22 | — | — | — |
| Mercoledì 23 | — | Amatriciana, 4 persone (vengono Marco e Sara) | — |
| Giovedì 24 | «da mamma» (voce libera) | — | — |
| Venerdì 25 | Frittata di cipolle, 2 persone | — | — |
| Sabato 26 | — | «pizza fuori» (voce libera) | — |
| Domenica 27 | — | — | Dolce: Panettone farcito |

- Mercoledì Marco e Sara non hanno un account: Bianca li aggiunge come ospiti a tavola
  (`condivisione.md` §7.3), e le persone passano da sole a 4.
- Il panettone farcito è una ricetta privata di Giulia. Per metterlo nel calendario di casa Giulia
  lo condivide con la casa (`condivisione.md` §4); finché non lo fa, il calendario di casa non lo
  accetta (404, `condivisione.md` §8.6), e la pagina le propone «Condividi con Casa Milano e metti
  in calendario».

## 4. Riempire il calendario

### 4.1 Quattro modi

1. **A mano dal calendario.** «Aggiungi» su un posto apre la ricerca delle ricette, con in cima
   «Voce libera» e «Avanzi di…». Si sceglie, si correggono le persone, fatto.
2. **Dalla pagina di una ricetta.** «In calendario» apre «Metti in calendario»: quale calendario («Mie», «Casa Milano»),
   il giorno (`DateField`), il posto, le persone. Per una ricetta privata in un calendario di casa
   vale la condivisione del §3.4.
3. **«Proposte per questo posto».** Su un posto vuoto, o con «Cambia» su una voce, il motore
   propone tre ricette per quel giorno, quel posto e chi è a tavola. Si sceglie una, oppure «Altre
   tre». È Sorprendimi («Boh, scegli tu») con il contesto del calendario (consigli §3). L'etichetta
   non usa «Non lo so,»: un posto nuovo per le frasi della proprietaria si decide con lei
   (`docs/design.md`), e «Non lo so, sceglilo tu» è la prima proposta da farle.
4. **«Riempi i giorni vuoti»** (§4.3): tutti i posti vuoti di più giorni in una volta.

### 4.2 Cosa usa il motore

Il calendario non ha una formula sua: passa al motore il contesto (consigli §3) e prende quello
che esce.

| Cosa | Da dove | Dove è deciso |
|---|---|---|
| Visibilità | Pubbliche e proprie; in casa le pubbliche e quelle condivise con la casa, mai le private non condivise di chi chiede | consigli §4, filtro 1; `condivisione.md` §4 |
| Solo pronte | Niente bozze o ricette da rivedere | consigli §4, filtro 2 |
| Chi è a tavola | Nel personale tu; in casa chi è «A tavola» nel pasto, ospiti compresi | consigli §6, `condivisione.md` §7.1 |
| Allergie e cibi che non mangi | L'unione dei vincoli di chi è a tavola: filtro rigido | consigli §4, filtro 3 |
| «Da controllare» | Mai messe da sole in un posto; si scelgono a mano, con l'avviso | consigli §4, decisione 4 |
| Gusti | «Non dispiace a nessuno» tra chi è a tavola | consigli §6 |
| Il pasto | Quello del posto. Il dolce: solo «dolci» (§3.2), con il fattore del pasto ×1 | consigli §5.4 (il dolce è un'aggiunta di questo documento) |
| Feriale o festivo | Il tempo pesa nei pranzi dei giorni feriali, con la definizione del motore: da lunedì a venerdì tranne le feste nazionali | consigli §5.4; `docs/decisions.md`, «Pasto e ora» |
| Dispensa e scadenze | La dispensa del calendario (§9.2) | consigli §5.5, `frigo.md` §8.1 |
| Costo | Il negozio scelto, solo con «Risparmio» | consigli §5.6 |
| Varietà | La settimana si estrae tutta insieme; con più di una settimana, settimana per settimana (lunedì–domenica) | consigli §7 |
| Appena cucinata | Anche quello che è già nel calendario per domani o dopodomani | consigli §5.1 |
| Già presente | Le ricette già nello stesso giorno | consigli §4, filtro 8 |
| Seme | Il padrone del calendario e la settimana | consigli §9, A.4 |

Due cose sono del calendario, perché il motore da solo non può saperle:

- **Le scadenze si contano dal giorno del pasto, non da oggi.** Lo spinacio che scade martedì vale
  «scade oggi o domani» per un pasto di lunedì o martedì, e niente per giovedì: giovedì sarà già
  scaduto, e un lotto che scade prima del pasto non lo copre (`frigo.md` §8.2).
- **Una scadenza spinge un pasto solo.** Quando «Riempi» mette in un pasto una ricetta che usa lo
  spinacio in scadenza, per i pasti dopo lo spinacio non spinge più: tre ricette con gli spinaci
  nella stessa settimana non servono a nessuno.

**Tempo nei giorni feriali.** Il motore pesa già il tempo dei pranzi feriali (consigli §5.4). In più,
nelle impostazioni del calendario si può scrivere «Nei giorni feriali, al massimo 30 minuti». È
spento di default. Se lo accendi, vale come filtro rigido del tempo (consigli §4, filtro 5) per
pranzo e cena dei giorni feriali, con la stessa definizione del motore (`docs/decisions.md`, «Pasto
e ora»: da lunedì a venerdì, tranne le feste nazionali, quindi non a Natale né a Santo Stefano). Una
ricetta con il tempo sconosciuto resta fuori, come oggi.

### 4.3 «Riempi i giorni vuoti»

1. **Si sceglie cosa riempire.** I giorni (di default da oggi a domenica, al massimo 14), i posti (di
   default pranzo e cena; colazione, merenda e dolce si aggiungono a mano) e, in casa, chi è a
   tavola di default (tutti).
2. **Il motore propone**, giorno dopo giorno e posto dopo posto, con le regole della varietà di
   consigli §7: in una settimana una ricetta esce al massimo una volta, la stessa categoria non va in
   due pasti principali di seguito, e almeno 5 proposte su 14 sono ricette mai provate. **I pasti
   già messi contano**: se lunedì c'è la carbonara, il motore non la ripropone e tiene conto della
   sua categoria. Con più di una settimana le regole e la quota valgono per ogni settimana di
   calendario (lunedì–domenica), ognuna con il suo seme (consigli A.4).
   A pranzo e a cena non propone una ricetta che da sola non fa un pasto: solo dolce, colazione,
   antipasto, aperitivo o contorno. Una regola che chiede quella categoria la riammette (passo 10).
   **Nel personale** i posti in cui sei a tavola in un pasto di casa si saltano di default (non ti
   proponiamo una cena tua il giovedì della cena di casa), e quei pasti contano per la varietà e per
   «appena cucinata».
3. **Si vede tutto prima di salvare.** Una pagina di anteprima, giorno per giorno, con la frase del
   perché di ogni proposta (consigli §8). Su ogni proposta: «Rigenera» (solo quel posto, consigli
   A.3), «Togli». In fondo, «Metti nel calendario (8 pasti)».
4. **Si salva solo quello che è ancora vuoto.** Se nel frattempo Giulia ha messo qualcosa in uno dei
   posti, quel posto si salta, e la pagina lo dice: «Giovedì cena l'ha già messa Giulia». Mai
   sovrascrivere. **Il server ricontrolla ogni ricetta** prima di salvarla (visibilità, pronta,
   allergie e cibi che non mangi di chi è a tavola adesso, «da controllare»): non si fida degli id
   che manda il browser (spec §21.6). Una ricetta che nel frattempo non va più si salta: «Martedì
   cena: non va più bene per chi è a tavola».

Il seme è quello di consigli A.4 (il padrone e la settimana, e dentro la settimana il posto): riaprire l'anteprima
dà le stesse proposte. Niente si salva finché non premi «Metti nel calendario», e il motore non
ricorda le proposte che non hai preso (consigli, decisione 12).

**Se un posto resta senza ricette** (filtri troppo stretti, una regola del pasto), l'anteprima
lascia il posto vuoto e lo dice: «Nessuna ricetta per venerdì a colazione con queste regole».
Propone di allargare la regola o il tempo, mai allergie o «non rifarei» (consigli §4, decisione 11).

**Regole dei pasti.** «Regole dei pasti», nelle impostazioni del calendario (l'ingranaggio accanto a
Settimana | Giorno, dal 24/12/2026; prima una riga chiusa sotto i giorni), dice per un pasto, ogni
giorno o in un giorno della settimana, che cosa proporre: «Venerdì a cena: pesce». La regola di un
giorno prende il posto di quella di ogni giorno. Valgono per le proposte e per «Riempi»; a mano si
mette quello che si vuole, e i pasti già messi non cambiano.

**Esempio.** Lunedì 21, in Casa Milano, Bianca preme «Riempi i giorni vuoti» per martedì–domenica,
pranzo e cena. Ci sono già amatriciana, frittata e le due voci libere: restano 8 posti.
In dispensa ci sono gli spinaci che scadono mercoledì (data confermata). Il motore comincia da
martedì pranzo: le tagliatelle agli spinaci («Usa gli spinaci che scadono domani»); da lì in poi gli
spinaci non spingono più. Per mercoledì pranzo, giorno feriale, una ricetta sotto i 30 minuti
(«Veloce per un pranzo in settimana»); per sabato pranzo il risotto alla zucca («Piace a tutte e
due»). Venerdì 25 è Natale, festa nazionale: il tempo non pesa. Tutta la settimana è nella finestra di
Natale (1/12–6/1), che vale ×3 (consigli §5.3): le ricette di Natale escono più spesso. Nessuna
ricetta con le arachidi, perché Giulia è allergica, e Bianca vede solo «Esclusa per le esigenze di
chi è a tavola», mai il perché. Bianca toglie la proposta di domenica pranzo e salva 7 pasti.

### 4.4 Spostare, scambiare, copiare, eliminare

- **Spostare**: un altro giorno, un altro posto, un altro ordine nel posto. Su desktop si trascina;
  ovunque c'è «Sposta», che chiede giorno e posto (trascinare non è l'unico modo: tastiera e lettori
  di schermo devono poterlo fare). Un posto pieno (tre voci) non accetta: «Il posto è pieno».
- **Scambiare**: «Scambia con…» su una voce, poi l'altra. Le due voci si scambiano di posto in una
  volta sola: o tutte e due, o nessuna.
- **Copiare**: «Copia in…» crea una voce uguale in un altro giorno (senza commenti, senza
  «cucinato», senza avanzi).
- **Eliminare**: si annulla per qualche secondo con «Annulla», come deciso in `condivisione.md`
  §6.1. Se la voce ha commenti la conferma lo dice: «Ci sono 3 commenti: spariscono con il pasto».
  Se ha avanzi collegati, anche: «Gli avanzi di martedì restano senza pasto d'origine» (§5). La
  pagina offre «Annulla» per 10 secondi; il server accetta il ripristino per 10 minuti (una rete
  lenta non deve perderlo), con gli stessi controlli di un'aggiunta: se intanto il posto si è
  riempito, «Il posto è pieno» e la voce resta eliminata. Torna in fondo al posto.

**Cosa va con una voce spostata.** La nota, i commenti e gli avanzi collegati vanno sempre con lei.
Chi è a tavola è un fatto del giorno: se cambia **la data**, le assenze si azzerano (tutti tornano a
tavola) e la pagina lo dice: «Spostata a giovedì: a tavola tornano tutti, controlla chi c'è». Gli
ospiti restano, con la domanda «Marco e Sara vengono anche giovedì?» e «Toglili» («Togli l'ospite»
se è uno). Se cambia solo il
posto nello stesso giorno, la tavola resta com'era.

**Un pasto cucinato** non si sposta e non cambia ricetta (409): prima si fa «Segna come non
cucinato» (§9.1). La nota e i commenti sì.

## 5. Avanzi: cucinare per domani

Cucinare il doppio oggi per mangiarlo domani è il caso più comune (#4 parla degli avanzi previsti).

- Su una voce ricetta c'è «Cucina anche per un altro pasto». Si sceglie il giorno e il posto (di
  default il pranzo del giorno dopo) e quante persone: nasce lì una voce **Avanzi** («Avanzi della
  carbonara di lunedì»).
- **Gli avanzi non comprano niente.** Il pasto d'origine compra e cucina per le sue persone **più**
  quelle degli avanzi. Nella spesa la carbonara di lunedì per 2, con gli avanzi per 2 martedì, conta
  come carbonara per 4 (spesa §3.2), e la riga lo dice: «Carbonara (lunedì, 2 + 2 per martedì)».
- **«Ho cucinato»** sul pasto d'origine propone di scalare le dosi per tutte e 4 le persone
  (`frigo.md` §4.2). Sugli avanzi c'è «Mangiati», che chiude il pasto senza toccare la dispensa e
  senza storico (e «Non li abbiamo mangiati» lo riapre).
- **Quando**: dopo il pasto d'origine (lo stesso giorno in un posto dopo, o nei giorni seguenti),
  al massimo 7 giorni dopo, nello stesso calendario. Non diciamo quanto durano gli avanzi: la spec
  vieta di attribuire scadenze che non conosciamo (spec §17.4).
- **Se il pasto d'origine si sposta** dopo gli avanzi, o si elimina, gli avanzi restano dove sono
  con l'avviso «Il pasto d'origine non c'è più» (o «è dopo gli avanzi»), e la spesa non li conta più.
  Lo stesso se l'origine finisce più di 7 giorni prima, torna da decidere o è segnata come saltata.
  Si possono collegare a un altro pasto o trasformare in voce libera.
- **Se il pasto d'origine è già cucinato** gli avanzi si mettono lo stesso («Avanzi per un altro pasto»),
  ma la spesa e la dispensa non cambiano: le dosi restano quelle cucinate.
- **Gli avanzi del frigo** («avanzi» senza un pasto d'origine) sono una voce libera.

Le scelte prese costruendolo sono in `decisions.md`, «Calendario, passo 9».

Quello che resta di una **confezione** (compri 500 g, ne usi 300) non è un avanzo del calendario: va
in dispensa con «Aggiungi gli acquisti» (spesa §5.5, `frigo.md` §8.2).

## 6. A tavola e le presenze

«A tavola» è deciso in `condivisione.md` §7.1: di default tutti i membri, e chiunque in casa può
togliere gli altri o rimetterli. Qui si aggiungono due cose.

**Presenza con un tocco.** Su ogni pasto di casa lo stato si legge come stato, in un badge neutro
non pulsante: «Stato: sei a tavola» / «Stato: non sei a tavola» per chi legge, «Giulia: a tavola» /
«Giulia: non c'è» per gli altri. Le azioni sono pulsanti con verbo esplicito: `Ci sarò` / `Non ci
sarò` per sé (due `Chip` con `aria-pressed` opposti e la spunta su quello attivo), `Segna che
Giulia c'è` / `Segna che Giulia non c'è` per gli altri. Scompaiono le etichette ambigue «Ci sono»,
«Non ci sono», «C'è», «Non c'è» come pulsanti; nella riga della settimana resta il segnaposto di
stato «Giulia non c'è» (`calendario-giornaliero.md` §3). È la risposta strutturata alla domanda più
comune in una casa, e fa tre cose che un commento («io quel giorno torno tardi») non può fare:

- le persone del pasto scendono, se seguono chi è a tavola (§3.3);
- i vincoli di chi non c'è non contano più nei consigli per quel pasto (consigli §6);
- la spesa compra per una persona in meno, alla prossima lista o al prossimo ricalcolo (§8).

Come le spunte della lista (`condivisione.md` §10.1) è un valore, non un «inverti»: mandare due
volte la stessa presenza non fa niente, e tra due persone che cambiano lo stesso nome vince l'ultima. Non
tocca la versione del pasto, così non blocca chi intanto cambia la ricetta.

**Chi entra e chi esce.** Chi entra in casa è a tavola nei pasti dal giorno in cui entra, come
tutti; nei pasti di prima no. Chi esce non è a tavola nei pasti dal giorno dopo la sua uscita; in
quelli di prima resta, con «(non è più in casa)». Le persone di un pasto chiuso non cambiano (§3.3).
Segnare assente chi quel giorno non era in casa risponde 422: non era a tavola.

**Ospiti a tavola**: come `condivisione.md` §7.3, senza cambiare niente (nome facoltativo, esigenze
dall'elenco di #24, le vede solo chi le scrive, si cancellano 7 giorni dopo il pasto). Contano nelle
persone. Le esigenze sono le stesse delle Impostazioni: i quattordici allergeni e gli alimenti del
catalogo. Un ospite non si modifica: si toglie e si rimette. «Copia in…» non copia ospiti né assenze:
sono fatti di quel giorno, e la copia parte con tutti a tavola.

**L'avviso «Qualcuno a tavola non può mangiarla»** compare quando si mette a mano una ricetta che
viola un vincolo, con la regola delle «almeno altre due persone a tavola oltre a chi guarda»
(`condivisione.md` §7.1). Le due persone si contano tra quelle **di cui chi guarda non vede le
esigenze**: gli altri membri e gli ospiti scritti da altri. Un ospite che ho scritto io non conta,
perché le sue esigenze le conosco già: in una casa di due con un mio ospite, l'avviso indicherebbe
l'altra persona. È la regola di `condivisione.md` §7.1 resa precisa, non una regola nuova. L'avviso
vale anche quando qualcuno torna a tavola dopo che la ricetta era già lì: si calcola ogni volta che
si legge il pasto, mai salvato. Chi guarda vede sempre il suo («Non puoi mangiarla: contiene uova»)
e i suoi ospiti («Luca (ospite) non può mangiarla»); degli altri solo «Qualcuno». Conta solo una
ricetta che non si può mangiare, non una «da controllare».

**Le reazioni no.** Niente «mi piace», cuori o emoji sui pasti e sui commenti. `Non ci sarò` copre il
caso utile; il resto avvicinerebbe il calendario ai feed e alle chat che la spec esclude (§3.2), e le
emoji come icone le esclude `docs/design.md`.

## 7. I commenti

Richiesta della proprietaria del 20/12/2026: chi condivide il calendario può lasciare commenti su un
pasto («io quel giorno torno tardi», «compro io il pesce»).

### 7.1 Dove, e chi

- **Sui pasti di casa e personali.** In «Mie» li legge e scrive solo il proprietario del calendario,
  firmati «Tu», senza non letti e senza «Togli» (`calendario-giornaliero.md` §6.3).
- **Li leggono e li scrivono i membri attivi della casa.** Chi esce o viene tolto non li vede più,
  come il resto della casa (404, `condivisione.md` §6.2). Ospiti senza account: mai.
- **Niente commenti sui gruppi (stanze)** in questa versione, né sulle ricette o sulle liste.
- **Ogni commento è firmato** con il nome che la persona usa in casa, e l'ora.

### 7.2 Cosa si può scrivere

- **Testo semplice, da 1 a 500 caratteri.** Niente grassetti né immagini. Gli indirizzi web restano
  testo, non diventano link: in una casa basta copiarli, e un link cliccabile è il primo strumento
  di chi vuole ingannare. Si va a capo; più righe vuote di seguito diventano una.
- **Al massimo 50 commenti per pasto.** Una cena non ha bisogno di più; oltre, il campo dice «Questo
  pasto ha già 50 commenti».
- **Al massimo 20 commenti ogni 10 minuti per persona**, oltre al limite di tutte le scritture
  (120 al minuto). Basta per una conversazione vera e ferma uno script.
- **Si commenta fino a 7 giorni dopo la data del pasto.** Poi i commenti si leggono e basta. Servono
  a organizzarsi, e una settimana dopo copre anche «buonissima, rifacciamola».
- **Le esigenze alimentari non vanno nei commenti.** Sotto il campo c'è una riga fissa: «Allergie e
  cibi che non mangi mettili in "A tavola": lì restano privati». Non possiamo impedire di scrivere
  «Luca è celiaco» in un commento, ma possiamo indicare il posto giusto (`condivisione.md` §7.3).
  Finché «A tavola» non c'è (passo 3) la riga rimanda alle proprie esigenze alimentari: «Allergie e
  cibi che non mangi non scriverli qui: mettili nelle tue esigenze alimentari, dove restano privati».

### 7.3 Modificare ed eliminare

- **Modificare**: solo chi l'ha scritto, quante volte vuole, finché si può commentare il pasto
  (§7.2). Il commento porta «modificato». Non teniamo la versione di prima: sono messaggi di casa,
  non atti.
- **Eliminare il proprio**: per gli altri sparisce subito, senza traccia; chi l'ha eliminato ha
  «Annulla» per qualche secondo, come gli altri tocchi rapidi. La riga si cancella davvero dopo 24
  ore (A.7).
- **Togliere quello di un altro**: solo chi gestisce la casa (gli amministratori, o il gestore
  implicito di `condivisione.md` §3.1). Resta una riga «Commento tolto da Bianca», senza il testo:
  togliere la parola a qualcuno in silenzio non va bene, anche in una casa. La pagina chiede conferma
  prima di togliere, e «Togli» non ha «Annulla».
- Nessun altro tocca i commenti degli altri, nemmeno chi ha messo il pasto. Le righe del sistema non
  le toglie nessuno (403).
- **Eliminare il proprio** si può anche dopo i 7 giorni: chi esce dalla casa deve poter ripulire i
  suoi commenti vecchi. Un «Annulla» che arriva quando il pasto ha di nuovo 50 commenti risponde
  `COMMENTS_FULL`.

### 7.4 Quando il pasto cambia

- **Si sposta o si scambia**: i commenti vanno con il pasto. Se il pasto ha commenti, nella
  conversazione si aggiunge una riga del sistema: «Giulia ha spostato il pasto da giovedì 24 a
  venerdì 25». Così «io quel giorno torno tardi» non resta attaccato al giorno sbagliato senza che
  nessuno lo capisca.
- **Cambia la ricetta** (non le persone o la nota): «Bianca ha cambiato la ricetta: prima era
  Carbonara». Anche questa riga, come quella dello spostamento, solo se il pasto ha commenti: senza
  commenti non c'è una conversazione da tenere in ordine. Cambiare solo l'ordine dentro il posto non è
  uno spostamento e non scrive niente.
- **Si elimina**: i commenti spariscono con lui. «Annulla» li riporta. Dopo un giorno se ne vanno per
  sempre.
- **Cambia la data**: le assenze si azzerano (§4.4), e la riga del sistema lo dice: «A tavola tornano
  tutti». `tableReset` è vero quando cambia il giorno e le assenze si azzerano.
- **Viene cucinato**: i commenti restano.

### 7.5 Quando una persona se ne va

- **Esce o viene tolta**: i suoi commenti restano alla casa, con «Giulia (non è più in casa)», come i
  pasti che aveva messo (`condivisione.md` §6.2). La finestra di uscita lo dice prima: «I tuoi
  commenti sui pasti restano: se vuoi, eliminali prima di uscire». Dopo non può più farlo.
- **Cancella l'account** (`DELETE /me/data`): i suoi commenti **si cancellano**. Per i pasti e le
  righe `condivisione.md` (decisione 8) li lascia alla casa senza nome, perché la casa ne ha
  bisogno. Un commento invece è un messaggio personale, spesso su di sé («torno tardi»), e la casa
  non dipende da lui. Restano le righe del sistema senza nome («Una persona che non è più in casa ha
  spostato il pasto»). La pagina Privacy lo dice. **È un'eccezione alla decisione 8 di
  `condivisione.md`**, solo per i commenti: questa PR la scrive anche lì (§6.4 e §12 di quel
  documento) e in `docs/decisions.md`.
- **L'esportazione** (`/me/export`) contiene i propri commenti, con giorno, posto e titolo del pasto
  (`condivisione.md` §6.4). Dopo l'uscita o la rimozione dalla casa, questi tre campi sono `null`:
  si esportano ancora le proprie parole, senza leggere modifiche successive del pasto.

### 7.6 Come si nota un commento nuovo

Niente notifiche push (spec §3.2), niente email. Il calendario di casa si aggiorna ogni 15 secondi a
pagina aperta (§10). Per accorgersi di quello che è successo mentre eri altrove:

- **Sul pasto**: un'icona con il numero dei commenti e, se ce ne sono di nuovi per te, «2 nuovi».
- **In cima al calendario di casa**: «3 commenti nuovi questa settimana», con «Vedi» che porta al
  primo pasto con commenti nuovi. Se i nuovi sono in un'altra settimana: «1 commento nuovo in
  un'altra settimana» (in vista Giorno: «in un altro giorno»), e «Vedi» porta lì, nella stessa vista,
  sui commenti di quel pasto. Se tra i nuovi ci sono righe del sistema si
  dice «3 novità» (anche sul pasto: «2 novità»), perché il numero dei commenti conta solo quelli
  scritti. Letti i commenti, la riga dice «Hai letto tutte le novità» e resta fino al cambio di
  settimana, così i giorni sotto non saltano.
- **Nella pagina Casa**, accanto alla casa nell'elenco delle case: «Novità nel calendario»,
  che porta al calendario della casa.
- **In «Mie»** i pasti di casa portano il numero dei commenti e «2 nuovi», ma i commenti si leggono e
  si scrivono nel calendario della casa, dove il pasto si apre con «Apri in Casa Milano».

«Nuovo» vuol dire: scritto da un altro dopo l'ultima volta che hai aperto i commenti di quel pasto
(per i pasti di prima del tuo ingresso, dopo il tuo ingresso). Aprire i commenti di un pasto li segna
letti per te, fino all'ultimo commento che la pagina ha mostrato: uno arrivato un attimo dopo resta
nuovo. Le modifiche non rendono nuovo un commento; le righe del sistema sì. Contano solo i
pasti da 7 giorni fa in avanti: un pasto vecchio non tiene acceso il contatore per sempre.

Chi ha letto cosa resta tuo: gli altri non vedono «letto da Giulia». Non è una chat.

### 7.7 Uno scostamento dalla spec

La spec §3.2 esclude «chat tra utenti». I commenti ci si avvicinano, e li facciamo perché li ha
chiesti la proprietaria. Restano lontani da una chat: sono attaccati a un pasto, solo tra persone con
account nella stessa casa (al massimo 6), senza tempo reale, senza notifiche, senza conversazioni
nuove fuori da un pasto. Lo scostamento va in `docs/decisions.md`.

### 7.8 Esempio

Mercoledì 23, cena, amatriciana per 4 (Bianca, Giulia, Marco e Sara ospiti).

1. Lunedì Giulia scrive: «Compro io il guanciale in macelleria, non mettetelo nella lista».
2. Bianca apre il calendario martedì: sul pasto vede «1 nuovo», in cima «1 commento nuovo questa
   settimana». Lo legge, e il contatore si spegne per lei.
3. Martedì sera Giulia scopre che mercoledì lavora fino a tardi: segna «Non ci sarò». Le persone
   passano a 3, e la lista di casa dice «Il calendario è cambiato» (§8.3). Non serve un commento.
4. Mercoledì mattina Bianca sposta la cena a giovedì 24, così può esserci anche Giulia. Nella
   conversazione compare «Bianca ha spostato il pasto da mercoledì 23 a giovedì 24. A tavola tornano
   tutti»; Giulia è di nuovo a tavola e le persone tornano a 4 (§4.4). Bianca conferma che Marco e
   Sara vengono anche giovedì. Il commento di Giulia sul guanciale resta lì, ed è ancora vero. La
   lista dice solo «Amatriciana: da 3 a 4 persone»: giovedì è dentro i suoi giorni (§8.3).
5. A febbraio Giulia trasloca ed esce dalla casa: il suo commento resta, firmato «Giulia (non è più
   in casa)».

## 8. Dal calendario alla lista

Il percorso dai pasti alla lista è tutto in `spesa.md`: fabbisogni (§3), dispensa (§4), prodotti
(§5), costo (§6), dove comprare (§7), ricalcolo (§8). Qui c'è solo quello che fa il calendario.

### 8.1 «Crea la lista della spesa»

Nel calendario c'è «Crea la lista della spesa», che chiede:

- **i giorni**: di default da oggi a domenica, al massimo 14 giorni. Una lista nasce da più giorni
  del calendario (spesa §3.1);
- **la lista**: una nuova («Spesa di sabato») o una lista aperta dello stesso padrone a cui
  aggiungere i pasti;
- e mostra un riepilogo prima di creare: «Aggiungo 4 pasti. Altri 11 sono già in «Spesa di
  giovedì».» Quando ci sono già tutti: «I 15 pasti di questi giorni sono già in «Spesa di giovedì».»,
  con «Apri la lista» e «Fanne un'altra lo stesso»;
- **i pasti**, solo se vuoi: «Scegli i pasti», riga chiusa, con i piatti divisi per giorno. Un pasto
  tolto a mano resta fuori anche dopo (`excludeMealIds`): la lista non lo prende da sola.

Quali pasti entrano:

- le **voci ricetta non ancora cucinate** dei giorni scelti, ognuna con le sue persone più quelle dei
  suoi avanzi (§5). La stessa ricetta due volte sono due pasti (spesa §3.2);
- le **voci libere** e le ricette non più disponibili o non più condivise vanno in «Non nella spesa:
  sabato, pizza fuori» (spesa §3.1);
- gli **avanzi** non aggiungono niente (§5);
- un pasto **già in un'altra lista aperta** dello stesso padrone resta fuori di default, e lo
  dice il riepilogo, una volta per lista e non per pasto; in «Scegli i pasti» si può mettere lo stesso.
  Senza, due liste comprerebbero due volte la stessa cena;
- se una lista aperta prende già da sola i pasti nuovi dei suoi giorni (il ricalcolo all'apertura), il
  dialogo lo dice (`auto`): «I 4 pasti nuovi entrano da soli in «Spesa di giovedì» quando la apri».

La lista ricorda **i giorni scelti** (non un intervallo: aggiungere a una lista aperta altri giorni
li somma), **i pasti presi**, con versione e persone, e **i pasti lasciati fuori** apposta. Così il
confronto del §8.3 sa cosa è nuovo davvero. Si aggiunge solo a una lista dello stesso calendario, o a
una lista che non viene da un calendario.

Di chi è la lista: **del padrone del calendario.** Dal calendario di casa nasce una lista di casa, che
tutti spuntano insieme (`condivisione.md` §10.1); dal personale una lista personale. Nella vista
«Mie» i pasti di casa non entrano nella tua lista personale: la pagina lo dice («I pasti di Casa
Milano vanno nella spesa di casa»).

La dispensa: quella del calendario (§9.2). Una lista di casa usa solo dispense di quella casa
(`condivisione.md` §7.4).

### 8.2 Esempio, continua

Domenica 20 Bianca preme «Crea la lista della spesa» in Casa Milano, da lunedì 21 a sabato 26. Entrano la
carbonara di lunedì (2), l'amatriciana di mercoledì (4) e la frittata di venerdì (2). Il panettone
farcito è domenica, fuori dai giorni scelti. «da mamma» e «pizza fuori» vanno in «Non nella spesa». Da qui in poi è
l'esempio di `spesa.md` §3.5 e §4.5: 600 g di spaghetti meno i 500 g in dispensa, le uova da
chiedere, e così via.

### 8.3 Quando il calendario cambia dopo la lista

La lista ricorda quali pasti ha preso e in che stato (versione del pasto, persone). Quando la si apre,
confronta con il calendario:

| Cosa è cambiato | Cosa dice la lista |
|---|---|
| Un pasto nuovo nei giorni della lista | «Il calendario è cambiato: 1 pasto nuovo (giovedì cena)» |
| Un pasto tolto, o spostato fuori dai giorni | «… 1 pasto tolto» |
| Un pasto lasciato fuori apposta (§8.1) | Niente: la lista sa che l'hai escluso |
| Un pasto cucinato o saltato | Niente: cucinare dopo la spesa è il caso normale. Un pasto saltato prima della spesa si toglie a mano |
| La ricetta non è più disponibile o non è più condivisa | Niente: le righe restano com'erano, senza errori (`condivisione.md` §6.2). Le liste nuove la mettono in «Non nella spesa» |
| Persone cambiate (a mano, una presenza, un ospite) | «Mercoledì cena, Amatriciana: da 4 a 3 persone» |
| Ricetta cambiata nel pasto | «Mercoledì cena: Amatriciana diventa Gricia» |
| Un pasto di un giorno già passato | Niente: resta nella lista come storia e non conta più nei fabbisogni (`decisions.md`, «Calendario, passo 6») |
| Una versione vecchia ha riscritto la lista e non si capisce per quale pasto è una ricetta | «Segna i pasti che la lista ha già»: chiede, e fino alla risposta non aggiunge niente |
| Lo stesso, ma nessun pasto usa più quella ricetta | «Carbonara resta in lista, ma nessun pasto la usa più», una volta sola |
| Un pasto spostato **dentro** i giorni della lista | Niente: la spesa è la stessa |
| Una nota, un commento | Niente |

Con l'avviso c'è «Aggiorna la lista», che fa il ricalcolo di `spesa.md` §8: una proposta di
differenze che applichi tu, le righe a mano restano, le spunte non si perdono, una riga già comprata
che non serve più va in «già acquistato, non più necessario». **La lista non cambia mai da sola**, e
dalla prima spunta in poi nemmeno la proposta cambia struttura senza «Ricalcola» (spesa §8, A.9).

Nel calendario ogni pasto in una lista porta una riga piccola: «In lista: Spesa di sabato».

**Le prenotazioni della dispensa** dei pasti non ancora cucinati sono decise in spesa §4.4 (decisione 8
di quel documento): il calendario dà a `spesa.md` i pasti da oggi al giorno prima della lista. Quali
calendari, quando una dispensa di casa la usano anche i calendari personali (§9.2):

- una **lista personale** prenota i pasti del tuo calendario personale e quelli del calendario della
  casa a cui la dispensa appartiene: li vedi tutti e due;
- una **lista di casa** prenota solo i pasti del calendario di casa. I pasti personali di un membro
  che usa la dispensa di casa non prenotano niente nelle liste di casa: altrimenti la lista direbbe a
  Giulia «400 g servono già a mercoledì» per una cena privata di Bianca. Meglio una prenotazione in
  meno che un calendario personale che si legge dalla lista di casa. È un limite voluto, e la
  domanda «Prima di fare i conti» di `spesa.md` §4.3 resta il riparo.

## 9. «Ho cucinato» dal calendario

### 9.1 Il percorso

Su una voce ricetta di oggi, di domani o dei 7 giorni passati c'è «Ho cucinato». Apre il riepilogo di
oggi (`frigo.md` §4.2) con le persone del pasto più quelle dei suoi avanzi, e le scelte del frigo
(«Ne avevi più di quanto risulta?»). Confermando:

- il pasto diventa **cucinato**, con chi e quando. In casa tutti vedono «Cucinato da Giulia»
  (`condivisione.md` §7.2); giudizio e note restano di chi li scrive;
- la **dispensa del calendario** scala le quantità **una volta sola**. L'evento di dispensa prende
  l'identità del pasto, come deciso per la casa in `condivisione.md` §10.4 e A.5. La usiamo anche
  nel personale: due schede aperte sullo stesso pasto non scalano due volte. La voce dello storico
  invece tiene l'identità del browser, come oggi (`condivisione.md` A.5);
- nasce la voce dello **storico personale** di chi ha premuto, con la versione della ricetta e il
  collegamento al pasto. Se in casa lo preme anche Bianca, il pasto è già cucinato: niente dispensa,
  solo il suo storico, e la pagina le dice «Giulia l'ha già segnato: la dispensa è già aggiornata».

Un pasto di domani si può segnare (si cucina la sera prima); più avanti no. Fuori dal calendario «Ho
cucinato» resta com'è.

**«Segna come non cucinato»**, per chi ha sbagliato pasto: toglie lo stato, ma la dispensa non torna
indietro da sola. La pagina lo dice e porta alla Dispensa per correggere (`frigo.md` §4.3). Lo storico
personale si cancella dallo Storico, come oggi. Se poi il pasto si cucina davvero, è una cottura
nuova: il pasto conta le sue cotture, e l'evento di dispensa ha un'identità nuova
(`meal:<id>:<n>`, A.4). Senza il contatore, il secondo evento avrebbe la stessa identità del primo e
verrebbe rifiutato (spec §21.5).

### 9.2 Quale dispensa

- **Calendario personale**: la dispensa scelta nelle impostazioni del calendario (di default la tua
  unica dispensa, se ne hai una sola). Può essere anche quella di una tua casa, come per le liste
  personali (`condivisione.md` §7.4). Quando esci da quella casa, il codice di uscita toglie la
  dispensa dal tuo calendario nella stessa transazione, come fa con le tue liste (`condivisione.md`
  §6.2), e il calendario dice «Scegli una dispensa: quella che usavi era di una casa da cui sei
  uscita».
- **Calendario di casa**: una dispensa della casa (di default l'unica). Mai la dispensa personale di
  qualcuno.
- Le impostazioni del calendario sono la finestra dell'ingranaggio (§13.3); la dispensa c'è solo se ce n'è più di una.
- Si cambia nel riepilogo di «Ho cucinato», per quella volta, o «Non scalare niente».

### 9.3 I pasti passati non segnati

Un pasto dei 7 giorni passati, ricetta, non cucinato e non segnato come saltato, compare in cima al
calendario: «Lunedì: carbonara. L'hai cucinato?» con «Sì» (apre «Ho cucinato») e «No» (il pasto
diventa **saltato**). È la riga che `spesa.md` §4.4 chiede al calendario. Un pasto saltato non prenota
dispensa, non conta come appena cucinato e non chiede più; «Non era saltato» lo riapre. Dopo 7 giorni
la domanda sparisce: il pasto resta com'è, né cucinato né saltato.

### 9.4 Storico e consigli

- Lo storico resta personale (`condivisione.md` §4). Ogni voce cucinata dal calendario ricorda il
  pasto, così lo Storico può dire «dal calendario di Casa Milano».
- «Appena cucinata» per il motore viene dallo storico, come oggi, più i pasti già nel calendario per
  domani e dopodomani (consigli §5.1).
- Il ritmo di consumo del frigo userà i pasti in calendario al posto della media (`frigo.md` §5.4).
  Il calendario dà i pasti futuri di una dispensa; il conto è di `frigo.md`.

## 10. Insieme nello stesso momento

- **Versioni per pasto** (`condivisione.md` §10.4): due persone che cambiano pasti diversi non si
  disturbano; sullo stesso pasto la seconda riceve 409 e vede cosa ha messo l'altra («Giulia ha
  appena cambiato questo pasto»).
- **Un posto, tre voci.** Due persone che aggiungono la terza voce allo stesso posto nello stesso
  istante: una entra, l'altra legge «Il posto è pieno». I controlli si fanno bloccando il
  calendario, poi contando.
- **Spostare in un posto pieno**, scambiare con una voce che intanto è cambiata: 409, e non cambia
  niente.
- **Le presenze** (`Ci sarò` / `Non ci sarò`), ospiti e lettura dei commenti non toccano la versione
  del pasto (§6).
- **Creazioni ripetute**: aggiungere una voce, un commento o salvare «Riempi» portano una chiave di
  idempotenza (spec §21.5). Lo stesso tocco ripetuto dopo un errore di rete non crea due voci.
- **«Ho cucinato» due volte**: §9.1.
- **Aggiornamenti** (`condivisione.md` §10.2, decisione 12): polling, non SSE. Il calendario di casa
  aperto chiede ogni 15 secondi, con ETag: se non è cambiato niente la risposta è un 304. L'ETag è
  l'impronta della risposta stessa, non un contatore: la risposta dipende da molte cose che non sono
  pasti (chi è in casa, le ricette condivise, le liste, le esigenze di chi è a tavola, la data di
  oggi), e un contatore ne dimenticherebbe qualcuna. Solo a
  scheda visibile, subito al ritorno, più lento dopo gli errori. Il personale chiede ogni 60 secondi
  solo se sei in almeno una casa (dentro ci sono i pasti di casa); altrimenti non chiede.
- **Senza rete**: le modifiche al calendario non si mettono in coda come le spunte. Se manca la
  rete, il tocco fallisce e la pagina lo dice («Non salvato: sei senza rete»). Una coda per spostare
  pasti, con i conflitti che porterebbe, non vale il costo: il calendario non si usa in cantina.

## 11. Limiti

| Cosa | Limite | Perché |
|---|---|---|
| Voci per posto | 3 (quindi 15 al giorno) | Primo, secondo, contorno |
| Giorni in cui si scrive | Da 14 giorni fa a 180 giorni avanti | Il passato recente si sistema, quello lontano è memoria |
| Giorni letti in una richiesta | 42 (sei settimane) | Una vista mese, non di più |
| «Riempi i giorni vuoti» | 14 giorni; 30 anteprime e 30 salvataggi ogni 10 minuti per persona | Il motore lavora per ogni posto |
| «Crea la lista della spesa» | 14 giorni | Una lista oltre due settimane non è una spesa |
| Voce libera | 1–80 caratteri | «pizza fuori», non un diario |
| Nota del pasto | 200 caratteri | |
| Persone | 1–50 | Come le stanze e le liste |
| Ospiti a tavola | 6 per pasto | Come una casa |
| Avanzi | Fino a 7 giorni dopo il pasto d'origine | |
| Commento | 1–500 caratteri; 50 per pasto; 20 ogni 10 minuti per persona | §7.2 |
| Commentare | Fino a 7 giorni dopo la data del pasto | §7.2 |
| Quanto si tiene | Pasti e commenti 13 mesi dopo la loro data, poi la pulizia notturna li cancella | Un anno di memoria della casa basta |

Un dato fuori dai limiti (lunghezze, giorni, persone) risponde 422 con un messaggio che dice il limite.
Un posto pieno, un pasto con già 6 ospiti o con già 50 commenti sono uno stato che può cambiare: 409
(`SLOT_FULL`, `GUESTS_FULL`, `COMMENTS_FULL`). I limiti di frequenza rispondono 429 con il tempo da aspettare (spec §20.1, §23.6).
I numeri stanno nelle costanti, come `LIMITS` e `HOUSE_MAX_MEMBERS`.

## 12. Privacy

- **Il personale lo vede solo chi lo possiede.** Un id di un calendario o di un pasto altrui risponde
  404, come un id che non esiste (AGENTS.md, `condivisione.md` §8).
- **Quello di casa lo vedono i membri attivi**, anche il passato. Ex membri, persone tolte, estranei:
  404. Ospiti: 403 `ACCOUNT_REQUIRED`.
- **Le allergie non escono mai**: le risposte del calendario, dei consigli e di «Riempi» non contengono
  i vincoli degli altri né quelli degli ospiti scritti da altri (`condivisione.md` §7.1, §7.3). Solo
  «Esclusa per le esigenze di chi è a tavola» e l'avviso con la regola delle due persone.
- **I commenti** li leggono solo i membri attivi; chi ha letto cosa non lo vede nessuno; si cancellano
  con l'account (§7.5).
- **I log** non contengono mai testo di commenti, note o voci libere: solo id e lunghezze.
- **Cancellare l'account**: il calendario personale sparisce con tutto quello che contiene. In casa
  restano i pasti messi (senza nome, decisione 8 di `condivisione.md`) e spariscono i commenti
  (§7.5), le sue assenze da «A tavola» e i suoi segni di lettura. Le esigenze degli ospiti che aveva
  scritto non le vede più nessuno: si cancellano quella notte, senza aspettare i 7 giorni (A.7).
- **Esportazione**: il calendario personale intero; della casa solo i pasti che ha messo e i suoi
  commenti (`condivisione.md` §6.4).
- **Nessun link pubblico** al calendario, nessun feed iCal (§2).

## 13. Le pagine

Seguono `docs/design.md`: righe di una lista con filetti, non muri di schede (regola 5); una sola
azione principale in zucca (regola 7); niente frecce Unicode nei pulsanti e nei link (si usano le
parole, o le icone Lucide con l'etichetta); `DateField` e `Select`, mai i controlli di sistema
(regola 12); testi concreti (regola 14). Testi in italiano.

### 13.1 Dove sta

Nella sezione **Cucina** della barra in alto (dal 23/12/2026 in **Calendario**), una voce nuova: «Boh, calendario», con la riga «Cosa
mangiate nei prossimi giorni». Indirizzo `/calendario`, e `/calendario?casa=<id>` per una casa. La
barra in basso del telefono non cambia: le sue quattro mete le ha scelte la proprietaria, e il
calendario si raggiunge dal menu e dalla home. Se lo userà ogni giorno, è la prima cosa da proporle.
(Dal 28/12/2026 la barra in basso non c'è più, per scelta sua: `decisions.md`, «Via la barra in basso dal telefono».)

> **Dal 22/12/2026** l'aspetto della settimana, della testata e del pannello è quello di
> `docs/design.md` («La barra del calendario», «La settimana», «Controlli che tornano») e di
> [`calendario-giornaliero.md`](calendario-giornaliero.md) §3.3 e §4.4, su richiesta della proprietaria
> (`decisions.md`, «Calendario: scheda, testata e settimana»). In §13.2, §13.3 e §13.4 restano validi il
> comportamento e i contenuti; dove descrivono righe, «Aggiungi», «Altri posti», badge e pulsanti
> dell'«A tavola» o la posizione dei selettori, vale il nuovo aspetto.
>
> **Dal 24/12/2026** la settimana è un'agenda, una riga per giorno, a ogni larghezza, e il pannello di un
> pasto ha un ordine nuovo (`decisions.md`, «La settimana come un'agenda»). §13.2 e §13.3 dicono com'è adesso.

### 13.2 Telefono (390 px)

- **In alto**: il titolo «Boh, calendario», il selettore «Mie · Casa Milano», la settimana («21–27
  dicembre») con «Settimana prima» e «Settimana dopo» (icone Lucide con l'etichetta per i lettori di
  schermo). (Fino al 24/12/2026 sotto c'era una fila di sette giorni da toccare per saltare: con le righe
  basse dell'agenda la settimana si scorre in fretta.)
- **Gli avvisi**, uno sotto l'altro, solo se ci sono: «Lunedì: carbonara. L'hai cucinato?»; «3
  commenti nuovi questa settimana».
- **I giorni**, uno sotto l'altro. Ogni giorno è un titolo («Lunedì 21») con le righe dei posti. Una
  riga: il posto in maiuscoletto piccolo («CENA»), il titolo della ricetta, «2 persone», e i segni che
  servono: «Cucinata», «Avanzi della carbonara di lunedì», «Non nella spesa», «Giulia non c'è»,
  l'icona dei commenti con il numero e «2 nuovi» (pillola melanzana). Un posto vuoto è una riga
  «Aggiungi» in testo melanzana. Pranzo e cena sempre; gli altri posti con «Altri posti».
  (Dal 22/12/2026: i posti vuoti non si vedono, e ogni giorno ha un solo «Aggiungi» accanto al titolo. Dal
  24/12/2026 «2 persone», «Non nella spesa» e il numero dei commenti sono solo nel pannello: §13.3.)
- **Toccando una voce** si apre un foglio dal basso (`--radius-l`): ricetta (con «Apri la ricetta»),
  persone (con «Segui chi è a tavola»), «A tavola» con stato in badge e azioni `Ci sarò` / `Non ci
  sarò` e `Segna che …`, ospiti, nota; poi «Sposta», «Scambia con…», «Copia in…», «Cucina anche per un altro pasto», «Ho
  cucinato» (quando si può) ed «Elimina»; sotto, i commenti (§13.4). (Dal 24/12/2026 porzioni e azioni
  stanno in alto, prima di «A tavola», con «Elimina il pasto» in vista e le più rare in «Altro»:
  `decisions.md`, «La settimana come un'agenda».)
- **Toccando «Aggiungi»**: un foglio con il posto da scegliere (già sul primo vuoto), la ricerca delle ricette, e in cima «Proposte per questo posto» (tre
  proposte con la loro frase), «Voce libera», «Avanzi di…».
- **Accanto al titolo della pagina**: l'azione principale, «Crea la lista» con il carrello (il nome accessibile è
  intero: «Crea la lista della spesa»). (Fino al 28/12/2026 stava ferma in fondo allo schermo, e copriva un pasto.) (Fino al 24/12/2026 accanto c'era «Riempi i giorni vuoti», ora un'icona accanto all'ingranaggio.)

### 13.3 Desktop (1440 px)

- Larghezza `--page-wide`. **Un'agenda**: una riga per giorno, con solo i posti che hanno qualcosa e le loro
  voci, ognuna con la sua foto. Il nome di un posto lo chiude in tutta la settimana: chiuso resta una
  foto piccola per piatto, e ci si può ancora lasciare sopra un pasto trascinato. All'inizio sono
  aperti pranzo, cena e i posti che hanno qualcosa o sono fissati; poi vale la scelta fatta su quel
  dispositivo. Ogni giorno ha un solo «Aggiungi», che chiede il posto. (Fino al 24/12/2026 era una griglia:
  sette colonne e una riga per ognuno dei cinque posti.)
- **Selezionando una voce** si apre un cassetto a destra (400 px, modale, con un velo leggero), con lo
  stesso contenuto del foglio del telefono e i commenti. Sta sopra la settimana, che non cambia; Esc,
  «Chiudi» o un clic fuori lo chiudono, e un commento o una nota a metà restano per quando si riapre. (Fino al 22/12/2026 non era modale e stringeva la griglia.)
- **Trascinare** una voce su un altro giorno la sposta, con le regole di «Sposta» (§4.4): resta nel suo posto,
  dopo le altre, o va in quello su cui si lascia, prima o dopo le altre dove dice una riga; nel suo posto
  cambia l'ordine. I posti liberi di un giorno, tra quelli che la settimana usa, compaiono mentre si
  trascina. Non scambia mai: per quello c'è «Scambia». Un avviso con «Annulla» rimette tutto com'era. «Sposta» resta
  nel pannello per tastiera e lettori di schermo. (Fino al 24/12/2026 qui c'era scritto che su una voce la scambiava, con una conferma.)
- **In alto a destra**, sulla riga di Settimana | Giorno, dopo l'ingranaggio, «Riempi i giorni vuoti» come icona con la
  stessa cornice (il nome sta nel suggerimento al passaggio e al fuoco) e «Crea la lista della spesa» (zucca, con il
  carrello). (Fino al 24/12/2026 «Riempi i giorni vuoti» era scritto e l'altro si chiamava «Fai la spesa»:
  `decisions.md`, «La barra del calendario: icona e lista della spesa».)
- **L'ingranaggio**, accanto a Settimana | Giorno anche sul telefono, apre le impostazioni del calendario:
  «Regole dei pasti» (§4.3), la dispensa (§9.2) e, per una casa, «Gestisci la casa».

### 13.4 I commenti

> Dal 23/12/2026 sono una conversazione con i messaggi a sinistra e a destra, sempre in vista nel
> pannello (`calendario-giornaliero.md` §6.1, `decisions.md` «Il pannello di un pasto è una
> conversazione»). Il resto di questo paragrafo vale ancora.

- Sotto il titolo «Commenti (3)» (i commenti con il loro testo: non i tolti né le righe del sistema),
  in ordine dal più vecchio. Ogni commento: nome in casa, ora
  («oggi 18:42», «ieri», «lun 21»), testo, «modificato» se serve. Sui propri: «Modifica», «Elimina».
  Per chi gestisce la casa, su quelli degli altri: «Togli». Le righe del sistema in corsivo, senza
  nome in grassetto.
- I commenti nuovi hanno un filetto melanzana a sinistra, finché non chiudi il foglio.
- Il campo: un'area di testo con l'etichetta «Scrivi un commento», il contatore da 400 caratteri in
  su, la riga sulle esigenze alimentari (§7.2) e «Invia» (pulsante a contorno: l'azione principale del
  foglio resta la sua).
- Chiuso alla scrittura (7 giorni dopo il pasto): al posto del campo «Non si commenta più: il pasto
  è di più di una settimana fa».

### 13.5 «Riempi i giorni vuoti» e «Crea la lista della spesa»

- **Riempi**: un dialogo (`--radius-l`). Dal giorno al giorno (`DateField`), i posti (caselle: Pranzo
  e Cena già scelte), «Proponi». L'anteprima è una pagina di righe per giorno, con la frase del perché
  sotto ogni ricetta, «Rigenera» e «Togli» su ogni riga, e in fondo «Metti nel calendario (8 pasti)»
  (zucca).
- **Crea la lista della spesa**: un dialogo, «Lista della spesa dai pasti». La prima riga dice subito cosa succede
  («Gli ingredienti dei pasti da lunedì 21 a domenica 27 vanno in una nuova lista.»), poi i giorni, «Nuova lista»
  o una lista aperta (`Select`), il riepilogo (§8.1), «Scegli i pasti» chiuso. In fondo, sempre in vista, «Crea lista con 4 pasti» (zucca); con
  zero pasti è spento. Poi si va alla lista.

### 13.6 Stati

- **Settimana vuota**: una riga, «Nessun pasto in questa settimana», che nomina «Riempi i giorni vuoti», sopra i
  sette giorni con il loro «Aggiungi». (Fino al 24/12/2026 c'era il disegno della pagina vuota, che resta
  per un giorno vuoto.)
- **Ospite**: il pannello d'accesso, come Dispensa.
- **Uscita dalla casa a pagina aperta**: la richiesta successiva risponde 404, la pagina dice «Non sei
  più in Casa Milano» e torna a «Mie» (`condivisione.md` §3.3).
- **Errore di rete**: «Non salvato: sei senza rete. Riprova».
- **Conflitto**: «Giulia ha appena cambiato questo pasto», il pasto si ricarica.

Prima del commit di ogni passo con le pagine: screenshot telefono e desktop, scuro e chiaro
(design, regola 21), e a 1280, 1440, 1920 e 2560 px per la settimana.

## 14. Ordine di lavoro

Ogni passo è una PR, con la sua migrazione (solo aggiunte, così il ritorno automatico alla versione
precedente funziona, `docs/deploy.md`), i suoi test, la voce in `docs/decisions.md` con gli
scostamenti dal documento e la tabella del `README.md` aggiornata. Il numero di migrazione si prende
al momento, dopo quelle già in `main` (oggi l'ultima è la `0024`).

1. **Il calendario personale.** **Fatto** (migrazione `0018_calendar-personal`, `decisions.md`,
   «Calendario, passo 1»). Migrazione `calendars` e `meals` (tipi nuovi `meal_slot`,
   `meal_kind`), voci ricetta e libere, persone, nota, spostare, scambiare, copiare, eliminare con
   «Annulla». La migrazione crea un calendario per ogni account e ogni casa che esistono (si può
   ripetere senza effetti); da lì in poi nascono con l'account e con la casa. Contratti in
   `packages/contracts/src/calendar.ts`. La pagina `/calendario` per «Mie», telefono e desktop, e la
   voce «Boh, calendario» nella tendina Cucina (dal 23/12/2026 in Calendario), scritta anche in `docs/design.md` («Barra in alto a
   sezioni»). Test: dominio (posti, finestra dei giorni, tre voci), API (id altrui 404, versioni,
   idempotenza, posto pieno in concorrenza, ripristino in un posto pieno), migrazione, e2e (una
   settimana a mano).
2. **Il calendario di casa.** **Fatto** (migrazione `0021_calendar-house`, `decisions.md`,
   «Calendario, passo 2»). Il filtro d'accesso di `condivisione.md` A.1 sui calendari, il selettore,
   i pasti di casa nella vista «Mie», il polling con ETag (15 s e 60 s). Migrazione
   `house_recipe_shares` e «Condividi con la casa» (`condivisione.md` §3.4, rimandata da
   «Case condivise: prima versione»): l'interruttore nella pagina della ricetta e «Condividi con Casa
   Milano e metti in calendario» quando si aggiunge. Test: le righe del calendario nella matrice di
   `condivisione.md` §12 e la tabella che si controlla da sola, più un e2e con due persone nella
   stessa casa. Fino al passo 3 chi era a tavola era chi è in casa quel giorno, e «Segui la tavola»
   rispondeva 422.
3. **A tavola, ospiti e presenze.** **Fatto** (migrazione `0024_meal-table`, `decisions.md`,
   «Calendario, passo 3»). Migrazione `meal_absences` e `meal_guests`; persone che
   seguono la tavola; l'avviso «Qualcuno a tavola non può mangiarla»; la pulizia delle esigenze degli
   ospiti dopo 7 giorni; in «Mie» l'avviso «Hai anche una cena tua» con `Non ci sarò`. Test: privacy
   (nessun vincolo altrui nel JSON), regola delle due persone, la presenza idempotente e senza
   conflitti di versione, le rotte nuove nella tabella che si controlla da sola. Le etichette delle
   presenze sono poi state chiarite col passo A di `calendario-giornaliero.md` (stato in badge, azioni
   `Ci sarò` / `Non ci sarò` e `Segna che …`).
4. **I commenti.** **Fatto** (migrazione `0026_meal-comments`, `decisions.md`, «Calendario, passo 4»).
   Migrazione `meal_comments` e `meal_comment_reads`; scrivere, modificare, eliminare
   con «Annulla», togliere da chi gestisce, righe del sistema su spostamenti e ricette, contatori
   «nuovi», `LIMITS.mealComments`, esportazione, cancellazione con l'account, pulizia. Test: matrice
   (§A.6), limite di frequenza, 50 per pasto, finestra dei 7 giorni, nessun testo nei log, e2e con due
   persone in due browser.
5. **Metti in calendario e le proposte per un posto.** **Fatto** (nessuna migrazione,
   `decisions.md`, «Calendario, passo 5»). Il motore con il contesto del calendario
   (`packages/domain/src/recommend/calendar.ts`): il posto del dolce, «già presente», appena
   cucinata per domani e dopodomani (consigli A.3), `weekdayMaxMinutes` sui giorni feriali,
   scadenze della dispensa contate dalla data del pasto, i posti dove sei a tavola in casa; rotta
   `POST /calendars/:id/suggestions` (anche con `mealId` per «Cambia»), «Metti in calendario» sulla
   pagina della ricetta (con «Condividi con <Casa> e metti in calendario») e «Proposte per questo
   posto» con «Altre tre». Test: fotografie del motore invariate fuori dal calendario.
6. **La spesa della settimana.** **Fatto** (migrazione `week-shopping`, `decisions.md`, «Calendario,
   passo 6»). È il passo 1 di spesa §11, visto dal calendario. Migrazione:
   `shopping_lists.calendar_id`, `plan_days`, `excluded_meal_ids`, `free_entries` e `list_recipe_selections.meal_id`,
   `meal_version`, `meal_servings`.
   «Crea la lista della spesa», i pasti già in un'altra lista, «Non nella spesa», l'avviso «Il calendario è
   cambiato» con il ricalcolo di spesa §8; il ricalcolo di una lista con una ricetta non più
   condivisa tiene le sue righe invece di rispondere 404 (`decisions.md`, «Calendario, passo 2»).
   Poi spesa §11 passo 2 (prenotazioni) parte da qui. Test:
   S1 e S2 di spesa §9.1 partendo dal calendario, e ogni riga della tabella del §8.3.
7. **«Ho cucinato» dal calendario.** **Fatto** (migrazione `meal-cooked`, `decisions.md`, «Calendario,
   passo 7»). Migrazione `meals.cooked_at`, `cooked_by_principal_id`,
   `cooked_recipe_version_id`, `cook_count`, `skipped_at`, `calendars.pantry_id`,
   `calendars.notice`, `cooking_records.meal_id`. L'evento `meal:<id>:<n>`, la dispensa del calendario (e la sua pulizia
   quando si esce da una casa), «Segna come non cucinato», «L'hai cucinato?». Test: due «Ho cucinato»
   sullo stesso pasto da due persone e da due schede (la dispensa scala una volta); cucinato, non
   cucinato, cucinato di nuovo (due eventi, nessun 409).
8. **«Riempi i giorni vuoti».** **Fatto** (`decisions.md`, «Calendario, passo 8»). Nessuna migrazione (le impostazioni stanno in `calendars.settings`).
   Estrazione della settimana di consigli A.3 punto 7, scadenze dal giorno del pasto, una scadenza per
   un pasto, tempo nei giorni feriali, anteprima e salvataggio che salta i posti occupati,
   `LIMITS.planFill`. Test: proprietà (§A.8) e la simulazione di consigli §10.1 con un calendario.
9. **Avanzi.** **Fatto** (migrazione `meal-leftovers`, `decisions.md`, «Calendario, passo 9»). Migrazione
   `meals.leftovers_of_meal_id` e `cooked_servings`. «Cucina anche per un altro pasto», le persone
   sommate nella spesa e in «Ho cucinato», «Mangiati», gli avanzi orfani. Test: carbonara 2 + 2 conta
   4 nella spesa e nel consumo; spostare o eliminare l'origine.
10. **Regole del pasto** (consigli, decisione 11). **Fatto** (migrazione `calendar-rules`,
    `decisions.md`, «Calendario, passo 10»). Tabella `calendar_rules`: «a colazione solo
    colazioni e dolci», «il venerdì a cena pesce», come filtri rigidi nelle proposte e in «Riempi».

Dopo: il ponte dalla stanza alla casa (`condivisione.md` §3.2, decisione 13): da un posto vuoto del
calendario di casa, «Scegliamo insieme» apre una stanza, e il piatto scelto va in quel posto se lo
conferma l'host.

## 15. Come si prova

- **Dominio** (`packages/domain/src/calendar/`, senza React, ORM o HTTP): ordine dei posti, finestra
  dei giorni a Roma (anche al cambio dell'ora legale), tre voci per posto, persone che seguono la
  tavola, avanzi (persone sommate, origine dopo, orfani), pasti → richieste di `spesa.md` (A.2 di
  quel documento), differenze tra la lista e il calendario (§8.3), conteggio dei commenti nuovi.
- **Motore**: l'estrazione della settimana con fixture sintetiche e seme fisso; le proprietà del §A.8.
- **API su Postgres vero** (`pnpm test`): la matrice degli accessi del §A.6 per ogni rotta, gli id
  malformati (404), le corse del §10, idempotenza, limiti, privacy (nessun vincolo altrui e nessun
  testo di commenti nei log), la cancellazione dell'account (calendario personale via, commenti via,
  pasti di casa senza nome), la pulizia dei 13 mesi.
- **Migrazioni**: come `apps/api/test/migration-public.test.ts`, un test per ogni migrazione che
  controlla che i dati di prima restino identici.
- **e2e** (`pnpm test:e2e`, dopo `pnpm build`): una settimana a mano; «Riempi» con anteprima; «Fai la
  spesa» fino alla lista; due persone in due browser che si vedono i pasti e i commenti entro il
  polling; «Ho cucinato» da due browser.
- **Screenshot** telefono e desktop, scuro e chiaro, per ogni passo con le pagine.

Dati solo sintetici, come sempre: «Casa Milano», «Bianca», «Giulia» sono nomi di esempio.

## 16. Fuori da questo documento

- Notifiche push o email (spec §3.2), feed iCal, link pubblici al calendario.
- Reazioni ai commenti o ai pasti, menzioni con «@», commenti su stanze, ricette e liste.
- Chi cucina come campo del pasto («cucina Giulia»): per ora lo si scrive in un commento. Se serve
  spesso, è un campo da aggiungere dopo.
- «Ripeti la settimana scorsa» e i menu che si ripetono ogni settimana.
- Il menu completo con budget (FR-26) e i tempi di più ricette insieme (spec §17.3).
- Gli avanzi delle confezioni come proposta per un pasto dopo (FR-27): li propone il motore quando la
  dispensa li conosce (spesa §5.5, consigli §5.5).
- La coda senza rete per il calendario (§10).

## 17. Decisioni

Le 29 domande aperte di questo documento. La proprietaria le ha affidate all'agente, che le ha decise
così. Ognuna si può cambiare: basta dirlo, e il documento si aggiorna prima del codice.

1. **Cinque posti, fino a tre voci per posto.** Colazione, pranzo, merenda, cena, dolce; pranzo e cena
   sempre visibili, gli altri quando servono (§3.2). Perché: è la richiesta della proprietaria, e
   trentacinque righe quasi vuote su un telefono non si leggono.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
2. **Il dolce è un posto a sé**, e il motore ci propone solo dolci, con il fattore del pasto ×1 (§3.2,
   §4.2). È un'aggiunta alla tabella di consigli §5.4, che ha solo colazione, pranzo o cena e
   merenda. Perché: la torta della domenica non è di un pasto, e un dolce proposto a cena andrebbe
   contro il fattore del pasto.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
3. **Il calendario serve un account e nasce da solo**, con l'account o con la casa (§3.1). Perché: è
   come dispense e case, nessuno deve creare qualcosa per cominciare, e nessuna lettura scrive.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
4. **Nel personale, i pasti di casa dove sei a tavola, in sola lettura** (§3.1). Perché:
   `condivisione.md` §3.3 li mostra; senza quelli da cui ti sei tolta la vista resta vera.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
5. **La ricetta segue l'ultima versione finché non è cucinata** (§3.3). Perché: chi corregge una dose
   vuole vederla nella spesa, come per le ricette condivise con la casa.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
6. **In casa le persone seguono chi è a tavola**, finché non le cambi a mano (§3.3). Perché: «Non ci
   sono» deve cambiare la spesa senza un secondo passaggio.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
7. **Ogni pasto ha una nota di 200 caratteri**, anche nel personale (§3.3). Perché: nel personale non
   ci sono commenti, e «scongela il pesce» deve stare da qualche parte.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
8. **«Riempi i giorni vuoti» propone e non salva** finché non confermi; di default pranzo e cena; salta
   i posti riempiti nel frattempo (§4.3). Perché: nessuno vuole trovarsi una settimana decisa da altri,
   e mai si sovrascrive il lavoro di un'altra persona.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
9. **Le scadenze contano dal giorno del pasto, e spingono un pasto solo** (§4.2). Perché: lo spinacio di
   martedì non serve giovedì, e tre ricette con gli spinaci non servono mai.
   *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
10. **Tempo nei giorni feriali: un'impostazione facoltativa, spenta** (§4.2). Perché: il motore pesa già
    il tempo dei pranzi feriali; un limite rigido lo sceglie chi lo vuole.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
11. **Avanzi: un pasto «Avanzi di…» entro 7 giorni**, le cui persone si sommano al pasto d'origine nella
    spesa e in «Ho cucinato» (§5). Perché: si compra e si cucina una volta, e non indoviniamo quanto
    durano.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
12. **`Ci sarò` / `Non ci sarò` sì, con un tocco, per sé** (§6). Perché: è il commento più comune, e
    così cambia persone, vincoli e spesa invece di restare testo.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
13. **Reazioni no** (§6). Perché: le presenze coprono il caso utile; il resto avvicina il calendario ai
    feed e alle chat che la spec esclude.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
14. **Commenti di casa tra membri attivi e personali solo al proprietario; niente sulle stanze** (§7.1).
    Aggiornato su richiesta «Anche personali», 21/12/2026.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
15. **Commenti: 1–500 caratteri di testo semplice, senza link cliccabili, 50 per pasto, 20 ogni 10
    minuti, fino a 7 giorni dopo il pasto** (§7.2). Perché: bastano per organizzarsi e fermano uno
    script o un link ingannevole.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
16. **Modifica solo l'autore, finché si commenta, con «modificato»; elimina l'autore; toglie chi gestisce la casa,
    lasciando «Commento tolto da…»** (§7.3). Perché: ognuno è padrone di quello che scrive, e la
    moderazione si vede.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
17. **I commenti seguono il pasto, con una riga del sistema quando si sposta o cambia ricetta;
    spariscono con il pasto** (§7.4). Perché: «torno tardi» non deve restare sul giorno sbagliato senza
    che si capisca.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
18. **Chi esce lascia i commenti con «(non è più in casa)»; chi cancella l'account li cancella** (§7.5).
    È un'eccezione, solo per i commenti, alla decisione 8 di `condivisione.md`, scritta anche lì.
    Perché: uscire è come per i pasti (`condivisione.md` §6.2); un commento però è un messaggio
    personale, e la casa non ne ha bisogno per funzionare.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
19. **Commenti nuovi: un contatore sul pasto, in cima al calendario e nella pagina Casa; nessuna
    notifica e nessun «letto da»** (§7.6). Perché: la spec vieta le notifiche push, e «letto da»
    trasforma i commenti in una chat.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
20. **I commenti sono uno scostamento dalla spec §3.2** («chat tra utenti»), tenuto stretto (§7.7).
    Perché: li ha chiesti la proprietaria, e così restano note su un pasto.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
21. **La lista è del padrone del calendario; un pasto già in un'altra lista aperta resta fuori di
    default** (§8.1). Perché: la lista di casa la spuntano tutti, e due liste non devono comprare la
    stessa cena.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
22. **Se il calendario cambia, la lista lo dice e propone; non cambia da sola** (§8.3). Perché: è la
    regola del ricalcolo di `spesa.md` §8, e in corsia niente deve sparire.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
23. **«Ho cucinato» con l'identità del pasto anche nel personale, con un contatore delle cotture; si
    segna fino a domani; «Segna come non cucinato» non restituisce la dispensa** (§9.1). Perché: due
    schede non devono scalare due volte, una cottura vera dopo un errore deve poter scalare, e un
    evento di dispensa non si riscrive (`frigo.md` §3).
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
24. **«L'hai cucinato?» per 7 giorni, con «No» che segna il pasto saltato** (§9.3). Perché: `spesa.md`
    §4.4 lo chiede, e un pasto saltato non deve prenotare dispensa.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
25. **Polling 15 s per la casa, 60 s per il personale solo se sei in una casa; niente coda senza rete**
    (§10). Perché: è il polling di `condivisione.md` §10.2, e il calendario non si usa senza rete.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
26. **Limiti**: scrittura da 14 giorni fa a 180 avanti, 42 giorni per lettura, 14 per «Riempi» e per la
    spesa, 6 ospiti per pasto, pasti e commenti tenuti 13 mesi (§11). Perché: bastano per una casa vera
    e tengono pochi dati.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
27. **Il calendario sta in Cucina, «Boh, calendario»; la barra in basso non cambia** (§13.1). Perché: la
    barra in basso l'ha scelta la proprietaria; se il calendario diventa quotidiano, glielo proponiamo.
    (Dal 28/12/2026 la barra in basso non c'è più, per scelta sua.)
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
28. **Spostare un pasto in un altro giorno azzera le assenze; gli ospiti restano con una domanda; un
    pasto chiuso non cambia più le sue persone** (§3.3, §4.4, §6). Perché: chi c'è è un fatto del
    giorno, e una cena già mangiata non deve cambiare perché qualcuno è entrato o uscito dalla casa.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*
29. **Le liste di casa non prenotano la dispensa per i pasti personali dei membri** (§8.3). Perché: la
    lista di casa altrimenti rivelerebbe il calendario personale di qualcuno; meglio una prenotazione
    in meno, con la domanda «Prima di fare i conti» come riparo.
    *Deciso su delega della proprietaria, 20/12/2026, si può cambiare.*

## Appendice: per chi scrive il codice

### A.1 Tabelle

Tipi nuovi: `meal_slot` (`breakfast`, `lunch`, `snack`, `dinner`, `dessert`, in quest'ordine),
`meal_kind` (`recipe`, `free`, `leftovers`), `meal_comment_kind` (`text`, `moved`, `recipe_changed`).
Tipi nuovi, quindi niente `ALTER TYPE … ADD VALUE` (`condivisione.md` §9.1).

**`calendars`** (passo 1)

| Colonna | Tipo | Note |
|---|---|---|
| id | uuid | |
| owner_principal_id | uuid null | → `principals` CASCADE |
| house_id | uuid null | → `houses` CASCADE |
| settings | jsonb | `{ pinnedSlots: MealSlot[], weekdayMaxMinutes: number \| null }`, default `{"pinnedSlots":[],"weekdayMaxMinutes":null}` |
| pantry_id | uuid null | → `pantries` SET NULL (passo 7). Dello stesso padrone o, per il personale, di una propria casa: lo controlla il codice |
| version | integer | per le impostazioni |
| created_at, updated_at | timestamptz | |

Vincoli: `CHECK (num_nonnulls(owner_principal_id, house_id) = 1)`; unico parziale su
`owner_principal_id` e su `house_id`. Nasce con l'account e con la casa: due trigger del database
(`principals_calendar`, su un principal che è o diventa `account`, e `houses_calendar`) fanno `INSERT …
ON CONFLICT DO NOTHING` nella stessa transazione della riga; la migrazione del passo 1 lo crea per
quelli che esistono, e si può ripetere senza effetti (`decisions.md`, «Calendario, passo 1»). Un
ospite che diventa account riceve il suo dal trigger; nella fusione (`mergePrincipalInto`) l'account
tiene il suo.

**`meals`** (passo 1, colonne del passo 7 e 9 dopo)

| Colonna | Tipo | Note |
|---|---|---|
| id | uuid | |
| calendar_id | uuid | → `calendars` CASCADE |
| date | date | giorno a Roma |
| slot | meal_slot | |
| position | smallint | 0–2, ordine nel posto |
| kind | meal_kind | |
| recipe_id | uuid null | → `recipes` SET NULL |
| title | text | titolo salvato (ricetta), testo (libera) o «Avanzi di …» |
| servings | integer null | 1–50; pieno per `recipe` e `leftovers`, vuoto per `free` |
| servings_follow_table | boolean | default false; il codice la mette a true creando una voce di un calendario di casa |
| note | text null | ≤ 200 |
| leftovers_of_meal_id | uuid null | → `meals` SET NULL (passo 9), a fine transazione; si legge solo per gli avanzi |
| cooked_servings | integer null | ≥ 1 (passo 9): per quante persone si è cucinato, avanzi compresi, fissato da «Ho cucinato» |
| created_by_principal_id, updated_by_principal_id | uuid null | → `principals` SET NULL |
| cooked_at, skipped_at | timestamptz null | passo 7; mai tutti e due. Per gli avanzi, `cooked_at` vuol dire «Mangiati» |
| cooked_by_principal_id | uuid null | → `principals` SET NULL (passo 7) |
| cooked_recipe_version_id | uuid null | → `recipe_versions` SET NULL (passo 7): la versione cucinata, che resta anche se lo storico di chi ha cucinato sparisce |
| cook_count | integer | default 0 (passo 7): +1 a ogni «Ho cucinato», anche senza scalare; dà l'identità dell'evento di dispensa (A.4) |
| deleted_at, deleted_by_principal_id | null | eliminazione con «Annulla»: ripristino per 10 minuti, la pulizia cancella dopo 24 h |
| version | integer | per le modifiche del pasto (§10) |
| created_at, updated_at | timestamptz | |

Vincoli: `char_length(title) BETWEEN 1 AND 200` (i titoli delle ricette arrivano a 160,
`recipe_versions_title_len`, e «Avanzi di …» ci aggiunge un prefisso); `kind = 'free'` ⇒
`char_length(title) <= 80 AND servings IS NULL AND recipe_id IS NULL`; `kind IN ('recipe',
'leftovers')` ⇒ `servings IS NOT NULL` (le persone non sono mai sconosciute: c'è sempre un default,
§3.3); `servings BETWEEN 1 AND 50`; `kind = 'leftovers'` ⇒ `recipe_id IS NULL`; `kind <> 'leftovers'`
⇒ `leftovers_of_meal_id IS NULL` (questo lo tiene il codice, non il database: vedi `decisions.md`,
«Calendario, passo 9»); `position BETWEEN 0 AND 2`; `num_nonnulls(cooked_at, skipped_at) <=
1`; `cook_count >= 0`. Le tre voci per posto le conta il codice sotto il lock del
calendario (A.4), perché le voci eliminate con «Annulla» non contano.

Indici: `(calendar_id, date) WHERE deleted_at IS NULL`; `(leftovers_of_meal_id)`; `(deleted_at)` e
`(date)` per la pulizia; `(created_by_principal_id)` per l'esportazione.

Quando le persone seguono la tavola, il codice ricalcola `servings` nella stessa transazione di ogni
cambio di tavola o di ospiti, per il pasto cambiato, qualunque sia la sua data (§3.3). Entrare,
uscire o essere tolti dalla casa lo fa per i pasti aperti di quel calendario (data da oggi, né
cucinati né saltati), e così la pulizia di ogni notte. Chi esce perde le sue presenze segnate assenti
dei giorni dopo l'uscita: se rientra, rientra come nuovo.

**`meal_absences`** (passo 3): `meal_id` → `meals` CASCADE, `house_member_id` → `house_members`
CASCADE, `set_by_principal_id` → `principals` SET NULL, `created_at`. Chiave `(meal_id,
house_member_id)`. A tavola = i membri entrati entro il giorno del pasto (`joined_at` a Roma) e non
usciti o tolti prima di quel giorno (`left_at`, `removed_at`), meno le assenze. Indice
`(house_member_id)`. Cambiare la data di un pasto cancella le sue assenze (§4.4).

**`meal_guests`** (passo 3), da `condivisione.md` §7.3: id, `meal_id` CASCADE, `name` ≤ 40 null,
`needs` jsonb null (`{ allergens, avoidedIngredients: [{ id, name }] }`, dall'elenco di #24),
`written_by_principal_id` SET NULL, `needs_cleared_at`, `created_at`. Al massimo 6 per pasto, contati
dal codice sotto il lock del calendario. Indici `(meal_id)` e `(written_by_principal_id)`.

**`meal_comments`** (passo 4)

| Colonna | Tipo | Note |
|---|---|---|
| id | uuid | |
| meal_id | uuid | → `meals` CASCADE |
| author_member_id | uuid null | Solo per `text`: → `house_members` **CASCADE**. Cancellare l'account cancella i suoi commenti (§7.5); uscire non cancella la riga del membro, quindi non li tocca |
| author_principal_id | uuid null | Solo `text` personale: → `principals` CASCADE; esattamente uno dei due autori |
| actor_member_id | uuid null | Solo per le righe del sistema: chi ha spostato o cambiato. → `house_members` SET NULL: se l'account sparisce, la riga resta senza nome |
| kind | meal_comment_kind | |
| body | text null | 1–500 per `text`; vuoto per le righe del sistema |
| payload | jsonb null | `moved`: `{ from: {date, slot}, to: {date, slot}, tableReset: boolean }`; `recipe_changed`: `{ previousTitle }` |
| edited_at | timestamptz null | |
| deleted_at | timestamptz null | eliminato dall'autore: «Annulla» per 24 h, poi la riga si cancella |
| removed_at, removed_by_member_id | null | tolto da chi gestisce (→ `house_members` SET NULL); dopo 24 h `body` diventa NULL |
| version | integer | |
| created_at | timestamptz | |

Vincoli: `kind = 'text'` ⇒ `num_nonnulls(author_member_id, author_principal_id) = 1 AND actor_member_id IS NULL AND
(body IS NOT NULL OR removed_at IS NOT NULL)`; `kind <> 'text'` ⇒ `author_member_id IS NULL AND author_principal_id IS NULL AND body
IS NULL`; `body IS NULL OR char_length(body) BETWEEN 1 AND 500`. Due colonne perché una chiave sola
non può cancellare a cascata i messaggi e lasciare senza nome le righe del sistema. Il conteggio dei 50
per pasto conta solo le righe `text` non eliminate.

Indici: `(meal_id, created_at)`; `(author_member_id)`; `(actor_member_id)`; `(removed_by_member_id)`;
`(deleted_at)` e `(removed_at)` per la pulizia.

**`meal_comment_reads`** (passo 4, esteso dal passo C): `principal_id` CASCADE nullable,
`house_member_id` nullable; esattamente uno dei due. Indici unici non parziali su
`(meal_id, house_member_id)` e `(meal_id, principal_id)` per mantenere gli upsert dopo rollback.
Campi originali: `meal_id` CASCADE, `house_member_id` CASCADE, `seen_at`. Chiave
`(meal_id, house_member_id)`, indice `(house_member_id)`. Aprire i commenti fa `INSERT … ON CONFLICT
DO UPDATE SET seen_at = greatest(seen_at, :now)`.

**Altre colonne**

| Colonna | Passo | Riferisce | Se sparisce il riferito |
|---|---|---|---|
| `cooking_records.meal_id` (indice) | 7 | `meals` | SET NULL |
| `shopping_lists.calendar_id` (indice), `plan_days` (`date[]`, al massimo 28), `excluded_meal_ids` (`uuid[]`), `free_entries` (jsonb, spesa A.11) | 6 | `calendars` | SET NULL |
| `list_recipe_selections.meal_id` (indice), `meal_version`, `meal_servings`, `by_hand` (vero se aggiunta a mano; vuoto senza pasto: legame perso) | 6 | `meals` | SET NULL |
| `house_recipe_shares` (tabella di `condivisione.md` §3.4) | 2 | `houses`, `recipes`, `house_members` | CASCADE |
| `calendar_rules` (tabella: `slot`, `weekday` da 0, lunedì, a 6, o vuoto per ogni giorno, `foods`; una per calendario, pasto e giorno) | 10 | `calendars` | CASCADE |

### A.2 Accesso

- Il filtro di `condivisione.md` A.1, senza `room_id`, su `calendars`: `owner_principal_id = :me OR
  house_id IN (case attive di :me)`. Un pasto si raggiunge sempre passando dal suo calendario.
- `requireAccount` su tutte le rotte (401, 403 `ACCOUNT_REQUIRED`), prima di guardare gli id;
  eccezione: le rotte commenti rispondono 404 anche senza account, per la privacy personale.
- Una ricetta in un pasto: visibile a chi scrive (pubblica, propria) e, in casa, condivisa con la casa
  (`condivisione.md` §8.6). Altrimenti 404.
- Avanzi: il pasto d'origine deve essere nello stesso calendario; altrimenti 404. Un'origine da decidere è
  409 `MEAL_UNDECIDED`; una che non è una ricetta, o un posto prima o più di 7 giorni dopo, 422.
- «Riempi», proposte e «Metti in calendario»: il server rifà i filtri rigidi del motore su ogni
  ricetta che arriva dal browser (visibilità, pronta, vincoli di chi è a tavola, «da controllare» mai
  messa da sola), e non si fida del risultato dell'anteprima (spec §21.6).
- Uscire da una casa: oltre a quello di `condivisione.md` A.3, il codice di uscita mette a NULL
  `calendars.pantry_id` dei calendari personali di chi esce che puntano a una dispensa di quella casa.
- Commenti personali: solo il principal proprietario; altri account e ospiti ricevono 404.
  Commenti di casa: membri attivi. «Togli» chiede il ruolo effettivo di `houseAccess` (gestore implicito
  compreso): un membro riceve 403.
- I pasti di casa nella vista «Mie» si leggono con il filtro di casa e la condizione «non ci sono
  assenze mie».

### A.3 Rotte

Tutte sotto `/api/v1`. Le creazioni chiedono `Idempotency-Key`; le modifiche `expectedVersion`.

| Rotta | Cosa fa |
|---|---|
| `GET /calendars` | I calendari che vedo: il personale e quelli delle mie case, con impostazioni |
| `PATCH /calendars/:id` | Impostazioni e dispensa (`expectedVersion`) |
| `PUT /calendars/:id/rules` | Scrive la regola di un pasto e di un giorno: `{ slot, weekday, foods }`; se c'è già la sostituisce. Risponde con tutte le regole |
| `DELETE /calendars/:id/rules/:ruleId` | Toglie una regola e risponde con le altre; già tolta: 404 |
| `GET /calendars/:id/days?from&to` | Giorni con voci, tavola, segni, contatori dei commenti, avvisi; nella vista personale anche i pasti di casa (`readOnly: true`). ETag; ≤ 42 giorni |
| `POST /calendars/:id/meals` | Nuova voce |
| `PATCH /meals/:id` | Giorno, posto, posizione, ricetta, persone, «segui la tavola», testo, nota; per gli avanzi anche il pasto d'origine, o `kind: "free"` per farne una voce libera |
| `POST /meals/swap` | Scambia due voci dello stesso calendario: `{ first: {id, expectedVersion}, second: {…} }` |
| `POST /meals/:id/copy` | Copia in un giorno e posto; una ricetta che non si vede più: 422 |
| `DELETE /meals/:id?expectedVersion=` | Elimina (la versione nella query), 204; `POST /meals/:id/restore` per «Annulla», entro 10 minuti (dopo: 410 `GONE`), con i controlli di un'aggiunta |
| `PUT /meals/:id/table/:memberId` | `{ present: boolean }`; `me` per sé |
| `POST /meals/:id/guests`, `DELETE /meals/:id/guests/:guestId` | Ospiti a tavola |
| `POST /meals/:id/skip`, `DELETE /meals/:id/skip` | Saltato; non più saltato |
| `POST /meals/:id/eaten`, `DELETE /meals/:id/cooked` | «Mangiati» (avanzi); non cucinato o non mangiati |
| `POST /cooking-records/preview`, `POST /cooking-records` | Come oggi, con `mealId` facoltativo |
| `POST /calendars/:id/suggestions` | Proposte per un posto: `{ date, slot, draw }` |
| `POST /calendars/:id/fill/preview` | Anteprima di «Riempi»: `{ from, to, slots, regenerate? }` |
| `POST /calendars/:id/fill` | Salva le proposte scelte: `{ items: [{ date, slot, recipeId, servings }] }`; risponde con le voci create e quelle saltate |
| `GET /calendars/:id/shopping-list/preview?from&to&listId?` | Il riepilogo del §8.1: quanti pasti, «Non nella spesa», quelli già in un'altra lista, le liste aperte a cui aggiungere, ognuna con `auto` se prende da sola i pasti nuovi: i suoi giorni e i pasti che prenderà |
| `POST /calendars/:id/shopping-list` | «Crea la lista della spesa»: `{ from, to, listId?, expectedVersion?, name?, includeListedMealIds, excludeMealIds, pantryId, salesContextId, loyaltyEligibility, restock }`; `listId` solo di una lista dello stesso calendario o senza calendario, con la sua `expectedVersion` |
| `POST /shopping-lists/:id/recalculate-from-calendar` | `{ listedMealIds? }`, la risposta sui pasti `unclear`. L'anteprima di «Aggiorna la lista» (§8.3); si applica con `apply-recalculation`, come ogni ricalcolo |
| `GET /meals/:id/comments` | I commenti, dal più vecchio |
| `POST /meals/:id/comments` | Nuovo commento |
| `PATCH /meal-comments/:id` | Modifica (solo l'autore) |
| `DELETE /meal-comments/:id` | Elimina (autore) o toglie (chi gestisce), 204; `POST /meal-comments/:id/restore` per «Annulla» |
| `PUT /meals/:id/comments/read` | Segna letti, 200: `{ lastCommentId? }`, l'ultimo commento mostrato (senza, tutto fino a ora). Il segno non torna mai indietro |

La lista risponde come oggi, più `calendar: { id, days, changes }` (le righe del §8.3) quando nasce da un
calendario, `freeEntries` («Non nella spesa») e, su ogni ricetta, il pasto da cui viene.

### A.4 Versioni, lock, idempotenza

- Ogni scrittura su un calendario: `SELECT … FROM calendars WHERE id = :id FOR UPDATE` (dentro il filtro
  d'accesso), poi i controlli (tre voci, finestra dei giorni, avanzi), poi la scrittura. Il ripristino di
  una voce eliminata passa dagli stessi controlli. Lo scambio blocca il calendario una volta sola, e le
  due voci per id crescente.
- `PATCH`: `UPDATE meals SET …, version = version + 1 WHERE id = :id AND version = :expected AND
  <accesso>`. Zero righe: si rilegge con il filtro; c'è → 409 `VERSION_CONFLICT` con il pasto attuale,
  non c'è → 404 (spec §21.4).
- Posto pieno: 409 `SLOT_FULL`; 50 commenti: 409 `COMMENTS_FULL`; commentare o modificare più di 7
  giorni dopo il pasto: 422 `COMMENTS_CLOSED`; pasto cucinato che si sposta o cambia
  ricetta: 409 `MEAL_COOKED`. Fuori dalla finestra dei giorni: 422 `DATE_OUT_OF_RANGE`.
- Tavola, ospiti e letture dei commenti non toccano `meals.version`.
- Idempotenza come spec §21.5 (`idempotency_records`): stessa chiave e stesso corpo, stessa risposta.
  Per i commenti, controllo della chiave, scrittura e risposta salvata sono nella transazione
  che blocca il calendario; l'accesso si controlla anche prima di ripetere una risposta salvata.
- ETag di `GET /calendars/:id/days`: l'impronta del corpo della risposta, calcolata dopo averla
  costruita (come fa già la lista di casa). Costa una query a ogni richiesta, ma non può dimenticare
  niente: membri, ricette condivise, liste, esigenze, data di oggi a Roma, segni di lettura di chi
  legge. `Cache-Control: private, no-cache`, come la lista di casa.
- «Ho cucinato»: `condivisione.md` A.5, per tutti i calendari, con due differenze. L'evento di
  dispensa ha `operation_id = 'meal:<mealId>:<n>'`, dove `n` è `cook_count + 1`; la stessa
  transazione fa `UPDATE meals SET cooked_at = now(), cooked_by_principal_id = :me,
  cooked_recipe_version_id = :v, cook_count = cook_count + 1 WHERE id = :meal AND cooked_at IS NULL`, e
  se non aggiorna niente non scrive l'evento. La voce di `cooking_records` tiene l'`operation_id` del
  browser, come oggi, più `meal_id`. «Segna come non cucinato» mette a NULL `cooked_at` e lascia
  `cook_count`: la cottura dopo avrà un'identità nuova.

### A.5 Contratti (`packages/contracts/src/calendar.ts`)

Schizzo. Il file vero è `packages/contracts/src/calendar.ts`: il passo 1 ci ha messo solo i campi che
riempie (`Meal` senza tavola, avanzi, cucinato, liste e commenti; `MealCreate` senza avanzi), e ogni
passo dopo aggiunge i suoi (`decisions.md`, «Calendario, passo 1»).

~~~ts
export const MealSlot = z.enum(["breakfast", "lunch", "snack", "dinner", "dessert"]);
export const MealKind = z.enum(["recipe", "free", "leftovers"]);
// Una data vera (niente 2026-02-30), controllata anche con un refine sul calendario.
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const MealCreate = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recipe"), date: IsoDate, slot: MealSlot, recipeId: z.string().uuid(),
             servings: z.number().int().min(1).max(50).nullable(), // null: segui la tavola o il default
             note: z.string().trim().max(200).nullable() }),
  z.object({ kind: z.literal("free"), date: IsoDate, slot: MealSlot,
             text: z.string().trim().min(1).max(80), note: z.string().trim().max(200).nullable() }),
  z.object({ kind: z.literal("leftovers"), date: IsoDate, slot: MealSlot,
             leftoversOfMealId: z.string().uuid(), servings: z.number().int().min(1).max(50),
             note: z.string().trim().max(200).nullable() }),
]);

export const MealUpdate = z.object({
  expectedVersion: z.number().int().nonnegative(),
  date: IsoDate.optional(), slot: MealSlot.optional(), position: z.number().int().min(0).max(2).optional(),
  recipeId: z.string().uuid().optional(), servings: z.number().int().min(1).max(50).optional(),
  followTable: z.boolean().optional(), text: z.string().trim().min(1).max(80).optional(),
  note: z.string().trim().max(200).nullable().optional(),
});

export const Meal = z.object({
  id: z.string().uuid(), calendarId: z.string().uuid(), date: IsoDate, slot: MealSlot,
  position: z.number().int(), kind: MealKind, title: z.string(),
  recipe: z.object({ id: z.string().uuid(), available: z.boolean() }).nullable(),
  servings: z.number().int().nullable(), followTable: z.boolean(), note: z.string().nullable(),
  leftoversOf: z.object({ id: z.string().uuid(), date: IsoDate, slot: MealSlot, title: z.string(),
                          cooked: z.boolean(), available: z.boolean() }).nullable(),
  // Il passo 9: perché la spesa non li conta più (null se li conta), e sul pasto d'origine i suoi avanzi
  // e per quante persone si cucina.
  leftoversProblem: z.enum(["gone", "after", "too_far", "undecided", "skipped"]).nullable(),
  leftovers: z.array(z.object({ id: z.string().uuid(), date: IsoDate, slot: MealSlot, servings: z.number().int() })),
  cookFor: z.number().int().nullable(),
  // Il passo 3: chi è a tavola con l'id del membro (per `Segna che …`), gli ospiti con le esigenze solo
  // per chi le ha scritte, e un avviso che può dire più cose insieme (`decisions.md`, «Calendario, passo 3»).
  table: z.object({ present: z.array(TablePerson), absent: z.array(TablePerson),
                    guests: z.array(z.object({ id: z.string().uuid(), name: z.string().nullable(),
                                               mine: z.boolean(), needs: GuestNeeds.nullable() })),
                    size: z.number().int() }).nullable(),
  warning: z.object({ you: z.array(z.string()).nullable(), // il proprio dettaglio
                      yourGuests: z.array(z.string().uuid()), // i propri ospiti
                      someone: z.boolean() }).nullable(), // mai chi né cosa, con la regola delle due persone
  cooked: z.object({ at: z.string().datetime(), by: MemberRef.nullable() }).nullable(),
  skipped: z.boolean(),
  inLists: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
  comments: z.object({ count: z.number().int(), unread: z.number().int(), open: z.boolean() }).nullable(),
  createdBy: MemberRef.nullable(), readOnly: z.boolean(), houseName: z.string().nullable(),
  version: z.number().int(),
});

export const CommentCreate = z.object({ body: z.string().trim().min(1).max(500) });
export const MealComment = z.object({
  id: z.string().uuid(), kind: z.enum(["text", "moved", "recipe_changed"]),
  author: MemberRef.nullable(), // { name, inHouse: boolean } come in condivisione §6.2
  body: z.string().nullable(), payload: z.unknown().nullable(),
  removedBy: MemberRef.nullable(), edited: z.boolean(), createdAt: z.string().datetime(),
  unread: z.boolean(), canEdit: z.boolean(), canDelete: z.boolean(), version: z.number().int(),
});
~~~

Il file vero ha i commenti un po' diversi dallo schizzo: `MealComment` porta `moved` e `previousTitle`
al posto di `payload`, `removed: { by }` al posto di `removedBy`, e `canRemove` per chi gestisce;
`GET /meals/:id/comments` risponde `MealCommentList` (`items`, `count`, `open`, `full`); la settimana ha
`unreadComments` (quanti nuovi in tutto e il primo pasto che li ha); `HouseSummary` ha
`newCalendarComments` (`decisions.md`, «Calendario, passo 4»).

`MemberRef` è quello delle case (nome in casa, «non è più in casa»). Gli importi della spesa restano in
centesimi interi e le quantità stringhe decimali (`spesa.md`); il calendario non ne ha di suoi.

### A.6 Matrice degli accessi

Si aggiunge alla tabella di `condivisione.md` §12, con le stesse persone di prova.

| Rotta | Amministratore | Membro | Ex membro, tolto, estraneo | Ospite | Senza sessione |
|---|---|---|---|---|---|
| Calendario personale proprio: leggere e cambiare (vale per qualunque account, in casa o no) | 200 | 200 | 200 | 403 | 401 |
| Calendario personale di un altro, i suoi pasti | 404 | 404 | 404 | 403 | 401 |
| Calendario di casa: leggere, voci, tavola, ospiti, «Ho cucinato», «Riempi», spesa | 200 | 200 | 404 | 403 | 401 |
| Commenti di un pasto di casa: leggere, scrivere, segnare letti | 200/201 | 200/201 | 404 | 404 | 404 |
| Commenti personali propri: leggere, scrivere, segnare letti (qualsiasi account) | 200/201 | 200/201 | 200/201 | 404 | 404 |
| Commenti personali altrui: tutte le operazioni | 404 | 404 | 404 | 404 | 404 |
| Modificare un proprio commento | 200 | 200 | 404 | 404 | 404 |
| Modificare il commento di un altro | 403 | 403 | 404 | 404 | 404 |
| Eliminare un proprio commento | 204 | 204 | 404 | 404 | 404 |
| Togliere il commento di un altro | 204 | 403 | 404 | 404 | 404 |
| Mettere una ricetta privata non condivisa con la casa | 404 | 404 | 404 | 403 | 401 |
| Avanzi di un pasto di un altro calendario | 404 | 404 | 404 | 403 | 401 |

Il gestore implicito si comporta come un amministratore. Un id malformato risponde 404 nel percorso e
422 nel corpo, come nelle case. La tabella che si controlla da sola (`condivisione.md` §12) elenca anche
le rotte di calendario, pasti e commenti.

### A.7 Pulizia notturna (`apps/api/src/jobs/retention.ts`)

- pasti con `deleted_at` più vecchio di 24 h (con commenti, assenze, ospiti a cascata);
- commenti con `deleted_at` più vecchio di 24 h; `body = NULL` sui commenti tolti da più di 24 h;
- esigenze degli ospiti 7 giorni dopo il pasto (`condivisione.md` §9.3), e subito quelle con
  `written_by_principal_id` NULL (chi le ha scritte ha cancellato l'account: nessuno le vede più) o
  di un pasto eliminato da più dei 10 minuti di «Annulla»;
- le persone dei pasti aperti che seguono la tavola, ricontate in ogni calendario di casa;
- pasti con data più vecchia di 13 mesi, con tutto il resto a cascata. `cooking_records.meal_id` diventa
  NULL: lo storico personale resta.

### A.8 Proprietà da provare

Con calendari e cataloghi sintetici, a seme fisso, come `cost/properties.test.ts`:

- «Riempi» non mette mai una ricetta che viola un vincolo di chi è a tavola, né una «da controllare»;
- in una settimana una ricetta esce al massimo una volta, contando i pasti già messi;
- «Riempi» non scrive mai in un posto occupato, nemmeno se occupato tra anteprima e salvataggio;
- stesso seme e stessi dati, stessa anteprima; «Rigenera» cambia solo quel posto;
- la spesa di un pasto con avanzi è uguale a quella dello stesso pasto con le persone sommate;
- spostare un pasto dentro i giorni di una lista non cambia i fabbisogni;
- nessuna risposta contiene gli id degli ingredienti esclusi da un altro membro o da un ospite scritto da
  un altro;
- il numero dei commenti nuovi non conta mai i propri, né quelli di prima dell'ingresso in casa.
