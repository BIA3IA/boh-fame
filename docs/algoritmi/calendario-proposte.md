# Proposte, voti e ruota per un pasto

Progetto scritto prima del codice, per la richiesta della proprietaria del 21/12/2026 sul calendario
di casa (issue #29). Si aggiunge a `calendario.md` e non decide di nuovo quello che ha già deciso:
posti, voci, «A tavola», commenti, versioni, polling, spesa e «Ho cucinato» restano come sono lì.

La richiesta, con le sue parole:

- nella pianificazione condivisa le persone possono **proporre** cose nei giorni, per i vari pasti;
- c'è una **votazione** quando propongono in più d'una, o quando una persona è indecisa e mette più
  opzioni;
- si può creare una **ruota** per quel giorno e quel pasto;
- si può **commentare** quel pasto («bon, mi piace»);
- le opzioni **scartate** restano, per lo storico, in una tendina chiusa.

Le domande aperte le ha decise l'agente il 21/12/2026 su delega della proprietaria: sono nel §15 e si
possono cambiare. Quelle su cui serve davvero lei sono in fondo al §15. Persone, ricette e date degli
esempi sono inventate. Tabelle, rotte e contratti stanno nell'appendice «Per chi scrive il codice».

In breve:

1. **Un pasto può essere «da decidere».** È una voce del posto come le altre (conta nelle tre del
   posto), ma invece di una ricetta contiene da 0 a 6 **opzioni**: ricette o voci libere.
2. **Quando si decide resta lo stesso pasto**, con lo stesso id: diventa una ricetta o una voce
   libera, e commenti, «A tavola» e ospiti restano dove sono. Le opzioni che perdono vanno in
   «Opzioni scartate», una tendina chiusa sul pasto, con i loro voti.
3. **Il voto è «Mi va»**: un tocco per ogni opzione che ti va bene, quante ne vuoi. Nessun «no».
   Contano i voti di chi è a tavola. In casa i nomi di chi ha votato si vedono.
4. **Si decide in tre modi**: qualcuno preme «Scegli questa»; arriva la scadenza (di default la sera
   prima alle 20); oppure si gira **la ruota**, che decide per tutti. Alla scadenza vince la più
   votata; a parità vince quello che c'era già, altrimenti gira la ruota da sola.
5. **«Proponi un'alternativa»** su un pasto già messo lo trasforma in un pasto da decidere, con
   dentro quello che c'era e la tua proposta. Chi aveva messo il pasto conta come un «Mi va» per il
   suo, e a parità resta il suo: nessuno si trova la cena cambiata di nascosto.
6. **Anche nel calendario personale** si può avere un pasto da decidere, per sé: opzioni e ruota,
   senza voti e senza scadenza.
7. **Un pasto da decidere non entra nella spesa** e non si cucina: «Crea la lista della spesa» lo dice.

## 1. Parole

| Parola | Cosa vuol dire qui |
|---|---|
| **Pasto da decidere** | Una voce del calendario di tipo nuovo, che contiene opzioni invece di una ricetta. Nella pagina si legge «Da decidere». |
| **Opzione** | Una proposta dentro un pasto da decidere: una ricetta o una voce libera, firmata da chi l'ha proposta. |
| **Voto** o **«Mi va»** | Il segno di un membro della casa su un'opzione che gli va bene. Uno per persona e opzione, quante opzioni vuole. |
| **Giro di voto** | Il periodo da quando un pasto diventa da decidere a quando si decide. Un pasto può averne più d'uno, se dopo la decisione qualcuno propone un'alternativa. |
| **Quello che c'era** | Il contenuto del pasto quando qualcuno ha premuto «Proponi un'alternativa»: diventa la prima opzione del giro. |
| **Scadenza** | Il momento in cui il voto si chiude da solo. |
| **Ruota del pasto** | La ruota delle stanze, con le opzioni del pasto come spicchi. Il server estrae una volta e il risultato decide il pasto. |
| **Opzioni scartate** | Le opzioni che non hanno vinto, o che chi le aveva proposte ha ritirato dopo che altri le avevano votate. Restano sul pasto in una tendina chiusa. |

## 2. Da dove partiamo

- **Il calendario** (`calendario.md`): passi 1 e 2 fatti; «A tavola» (passo 3) e i commenti (passo 4)
  si stanno scrivendo. Questo documento parte dal mondo dopo il passo 4: ci sono le assenze, gli
  ospiti, i commenti con le righe del sistema e i contatori «nuovi».
- **Le stanze** (`spec.md` §14, `docs/decisions.md`, «Scelte tecniche di M5») hanno già un voto e una
  ruota:
  - il voto delle stanze è `yes`, `maybe`, `no` per ogni candidato, con gli esiti «Accordo unanime»,
    «Compromesso», «Non condivisa da tutti». Un piatto si sceglie solo quando **hanno votato
    tutti**, e i voti di ognuno sono **privati** (spec §14.5). Va bene per una stanza di 72 ore tra
    persone che magari non si conoscono e sono tutte lì in quel momento;
  - la ruota delle stanze: ogni membro mette un piatto, gira solo l'host, il server estrae **una
    volta** con `pickWheelIndex` e la sorgente casuale del sistema (`crypto.randomInt`), salva le
    voci e l'indice del vincitore, e ogni browser anima la stessa ruota verso lo stesso spicchio
    (`wheelTargetRotation`). `expectedDraws` rende innocui il doppio tocco e i tentativi ripetuti.
    I giri restano visibili a tutti. Il componente è `FortuneWheel`, lo stesso della ruota
    personale (`/ruota`).
- **I job** (`apps/api/src/jobs/`): una coda in Postgres con `run_at` e `dedupe_key`, un worker nel
  processo e uno scheduler che gira ogni 10 minuti. Ci serve per la scadenza.

Cosa prendiamo dalle stanze e cosa no:

| Delle stanze | Qui | Perché |
|---|---|---|
| Il voto è un valore per persona e candidato, ripetibile senza effetti | **Uguale** | Un tocco ripetuto dopo un errore di rete non deve contare due volte |
| Tre valori: sì, forse, no | **No: solo «Mi va»** | §5.1 |
| Si sceglie solo quando hanno votato tutti | **No** | In casa non tutti votano, e il pasto deve essere deciso in tempo per la spesa. C'è la scadenza (§5.5) |
| Voti di ognuno privati | **No: in casa i nomi si vedono** | §5.3 |
| Solo l'host avvia, sceglie e gira | **No: chiunque in casa** | In casa tutti cambiano tutto (`condivisione.md` §6.1) |
| Estrazione della ruota sul server, una volta, salvata; stessa animazione per tutti | **Uguale** | §6 |
| `expectedDraws` contro il doppio giro | **Uguale** | §6 |
| Spicchi uguali, `FortuneWheel`, «I giri» visibili | **Uguale** | §6 |
| La ruota non decide: l'host poi mette in lista | **No: la ruota decide il pasto** | Qui la ruota serve proprio a chiudere la scelta (§6.4) |

## 3. Il modello

### 3.1 Il pasto da decidere

Un pasto da decidere è **una voce del calendario** con un tipo nuovo, `undecided`, accanto a
`recipe`, `free` e `leftovers` (`calendario.md` §3.3).

- **Occupa una delle tre voci del posto.** Un pranzo può essere «Pasta al pesto» e «Da decidere» (il
  secondo). Due pasti da decidere nello stesso posto si possono avere, ma è raro.
- **Contiene da 0 a 6 opzioni aperte.** Zero va bene: «Cosa mangiamo giovedì?» si mette anche prima
  di avere un'idea, e gli altri propongono.
- **Ha le persone**, come una ricetta: in casa seguono chi è a tavola (§3.3 di `calendario.md`), nel
  personale le sceglie la pagina. Servono quando vince una ricetta: il pasto nasce già con il numero
  giusto. Se vince una voce libera, le persone si tolgono (una voce libera non ne ha).
- **Ha la nota, «A tavola», gli ospiti e i commenti** come ogni pasto. È il motivo per cui è un pasto
  e non una cosa a parte: i commenti (§7 di `calendario.md`) ci si attaccano da subito, e «bon, mi
  piace» si scrive lì.
- **Non ha una ricetta.** Il titolo salvato è «Da decidere». Non entra nella spesa e non si cucina
  (§9).

**Perché un tipo nuovo di voce e non una tabella a parte.** L'alternativa era una «votazione» legata al
giorno e al posto, che quando si chiude crea un pasto. Ma i commenti, «A tavola», gli ospiti, gli
spostamenti e «Annulla» sono tutti del pasto: con una tabella a parte andrebbero rifatti, o spostati
dalla votazione al pasto quando si decide. Con lo stesso pasto dall'inizio alla fine, tutto quello
che è già stato deciso in `calendario.md` vale anche qui senza riscriverlo.

### 3.2 Le opzioni

Ogni opzione è una riga a sé, attaccata al pasto, con:

- il **tipo**: ricetta (con il titolo salvato, come una voce) o voce libera (1–80 caratteri);
- **chi l'ha proposta** e quando;
- il **giro di voto** in cui è nata;
- se è **quello che c'era** (§3.4);
- lo **stato**: aperta, scelta, scartata, ritirata.

Un'opzione non ha persone, nota o commenti suoi: quelli sono del pasto.

### 3.3 Gli stati

~~~
                    «Proponi un'alternativa»
     ricetta / libera ───────────────────────────┐
           ▲                                     ▼
           │ «Scegli questa», scadenza, ruota    da decidere ◄── «Aggiungi» > «Da decidere»
           └─────────────────────────────────────┘
                     «Annulla» (10 minuti)
~~~

- **Da decidere**: il pasto ha il tipo `undecided`. Le opzioni sono aperte; si propone e si vota.
- **Deciso**: il pasto torna una ricetta o una voce libera, **con lo stesso id**. L'opzione che ha
  vinto diventa «scelta», le altre aperte «scartate». Il pasto ricorda come è stato deciso («Scelto
  da Bianca», «Deciso col voto», «Ha deciso la ruota», «Deciso alla scadenza») finché qualcuno non ne
  cambia la ricetta o il testo a mano: da lì è un pasto come gli altri.
- **Annulla**: per 10 minuti dopo la decisione (10 secondi di pulsante nella pagina, come le altre
  azioni rapide) chiunque in casa può annullarla, se intanto il pasto non è cambiato. Le opzioni del
  giro tornano aperte, con i loro voti. Dopo, per cambiare idea si propone un'alternativa.
  La decisione salva prima persone, «Segui chi è a tavola» e regola/ora della scadenza. «Annulla»
  ripristina questi dati: se seguivano la tavola si ricalcolano sulle presenze attuali; una scadenza
  ancora futura si ripristina, una passata diventa «Decidiamo a mano».

Non c'è uno stato «chiuso senza decisione». Un voto che arriva alla scadenza senza un vincitore
(§5.5) resta aperto, senza scadenza.

### 3.4 «Proponi un'alternativa»: su un pasto già messo

Su un pasto ricetta o voce libera c'è «Proponi un'alternativa». La domanda era: cambiare il pasto,
aggiungere una voce accanto, o aprire un voto? Deciso: **apre un voto sullo stesso pasto**.

1. Si sceglie l'alternativa (una ricetta o una voce libera).
2. In una volta sola il pasto diventa da decidere, con due opzioni: **quello che c'era** (proposta da
   chi aveva messo il pasto) e **l'alternativa** (proposta da te).
3. Chi aveva messo il pasto **conta come un «Mi va» per quello che c'era**, se è ancora in casa e non
   è chi propone. Chi propone conta come un «Mi va» per la sua (§4.1). Quindi di solito si parte uno a
   uno.
4. **A parità, alla scadenza, resta quello che c'era** (§5.4). Per cambiare la cena di un altro serve
   almeno un voto in più del suo, o che qualcuno la scelga a mano.

Perché così:

- cambiare direttamente la ricetta si può già (in casa tutti cambiano tutto, `condivisione.md` §6.1);
  «Proponi un'alternativa» è il modo gentile, e serve proprio quando non vuoi decidere da sola;
- aggiungere una voce accanto farebbe due cene nello stesso posto, e la spesa le comprerebbe tutte e
  due;
- il «Mi va» di chi aveva messo il pasto, e la parità che lo tiene, evitano la sorpresa peggiore:
  aprire il calendario e trovare la propria cena cambiata da un voto a cui non si è partecipato.

Non si può proporre un'alternativa su un pasto **cucinato** (409, come cambiare ricetta, §4.4 di
`calendario.md`), su un pasto **di un giorno passato** (si decide quello che si mangerà, non quello che
si è mangiato) e sugli **avanzi** (sono legati a un altro pasto: si trasformano prima in voce libera).
Su un pasto saltato sì: torna aperto, perché diventa da decidere.

Se il pasto era già stato deciso con un voto, il nuovo giro parte da zero: quello che c'è ora è la
prima opzione, e le opzioni scartate dei giri prima restano nella tendina. Non tornano da sole (§7);
ognuna ha «Riproponi».

### 3.5 Esempio

Casa Milano: Bianca, Giulia e Anna. Martedì 22 dicembre 2026.

1. Bianca ha messo la carbonara per giovedì 24, cena. Giulia preferirebbe qualcosa di più leggero:
   preme «Proponi un'alternativa» e sceglie la vellutata di zucca. La cena diventa «Da decidere», con
   «Carbonara (c'era già, proposta da Bianca)» e «Vellutata di zucca (proposta da Giulia)». Un voto a
   testa. La scadenza è di default la sera prima: mercoledì 23 alle 20:00. Nei commenti del pasto
   compare la riga «Giulia ha proposto un'alternativa: Vellutata di zucca».
2. Anna è indecisa: aggiunge «Risotto alla zucca» e «pizza fuori» (voce libera). Proporre conta come un
   «Mi va», quindi ora: carbonara 1, vellutata 1, risotto 1, pizza fuori 1. Anna scrive nei commenti
   «bon, mi va tutto tranne la carbonara».
3. Mercoledì Giulia vota anche il risotto. Bianca vota il risotto. Risotto 3, gli altri 1.
4. Alle 20:00 la scadenza chiude il voto: vince il risotto. La cena di giovedì diventa «Risotto alla
   zucca, 3 persone», lo stesso pasto di prima con gli stessi commenti. Nei commenti: «Deciso alla
   scadenza: Risotto alla zucca, 3 voti su 3». Carbonara, vellutata e pizza fuori vanno in «Opzioni
   scartate (3)», ognuna con i suoi voti.
5. Se mercoledì sera fosse finita due a due tra risotto e vellutata, senza «quello che c'era» tra le
   pari, avrebbe girato la ruota da sola tra quelle due, e tutte e tre avrebbero visto lo stesso
   risultato con «Ha deciso la ruota».

## 4. Le opzioni

### 4.1 Chi propone, e quante

- **In casa: ogni membro attivo** propone, come per ogni cosa della casa. Gli ospiti a tavola (senza
  account) no. **Nel personale: tu.**
- **Al massimo 6 opzioni aperte per pasto.** Sei spicchi si leggono, sei righe stanno in un foglio del
  telefono, e oltre sei non si sta decidendo.
- **Al massimo 4 aperte per persona in un pasto di casa**, così una persona indecisa non riempie i sei
  posti da sola e ne restano almeno due per gli altri. Nel personale il limite è 6: ci sei solo tu.
  Questo vale anche per una copia: con cinque o sei opzioni, prima di copiare in casa scegli quali
  quattro conservare. Nessuna opzione viene tolta in silenzio. Nel personale si copiano tutte e sei.
- **Proporre conta come «Mi va»** per l'opzione proposta. Chi propone vuole quella cosa; se non la
  vuole più, toglie il suo voto con un tocco. Una persona indecisa che mette quattro opzioni le vota
  tutte e quattro: sono alla pari, ed è proprio quello che vuol dire «sono indecisa» (§5.4).
- **Si propone fino alla fine del giorno del pasto.** Dopo, il pasto si decide e basta (§5.6).

### 4.2 Che cosa si propone

- **Una ricetta**, con le stesse regole di una voce: nel calendario di casa solo ricette pubbliche o
  pronte condivise con la casa; una propria privata non condivisa risponde 404 anche a chi l'ha
  scritta, e la pagina propone «Condividi con Casa Milano e proponi» (`calendario.md` §3.4,
  `decisions.md`, «Calendario, passo 2»). Nel personale, pubbliche e proprie.
- **Una voce libera** di 1–80 caratteri: «pizza fuori», «sushi da asporto».
- **Non gli avanzi.** «Avanzi del ragù» come idea si scrive come voce libera.
- **Le ricette «da controllare» e quelle che qualcuno a tavola non può mangiare** si possono proporre a
  mano, come si possono mettere a mano in un posto: l'opzione porta gli stessi avvisi di un pasto
  («Da controllare», «Qualcuno a tavola non può mangiarla», con la regola delle due persone di
  `calendario.md` §6), calcolati a ogni lettura e mai salvati. Il motore non le propone mai da solo
  (§9.1).

### 4.3 Ritirare la propria opzione

- **Chi l'ha proposta la ritira**, finché il voto è aperto. «Ritira» ha «Annulla» per qualche secondo.
- Se **nessun altro l'aveva votata**, sparisce: non era una proposta che qualcuno condivideva, e non
  serve allo storico.
- Se **altri l'avevano votata**, la conferma lo dice («Giulia e Anna l'avevano votata») e l'opzione va
  in «Opzioni scartate» come «ritirata da Anna», con i loro voti. Togliere in silenzio una cosa che
  altri volevano non va bene.
  Questo fatto si salva al ritiro: se poi qualcuno cancella l'account e i suoi voti, l'opzione resta
  nello storico, senza quei nomi e voti. La pulizia non ricalcola la decisione di conservarla.
- **Chi gestisce la casa** (gli amministratori o il gestore implicito, `condivisione.md` §3.1) può
  togliere l'opzione di un altro («Togli»), con le stesse regole: finisce tra le scartate come «tolta
  da Bianca». Serve per l'opzione di qualcuno che è uscito dalla casa. Gli altri membri no: come per i
  commenti, ognuno è padrone di quello che propone.
- **Quello che c'era** si ritira come le altre, da chi aveva messo il pasto.

### 4.4 Doppioni

- **La stessa ricetta due volte tra le aperte non si propone.** Se Giulia propone la carbonara che c'è
  già, il server non crea una seconda opzione: aggiunge il suo «Mi va» a quella che c'è, e la pagina
  dice «La carbonara c'era già: l'hai votata». Due spicchi uguali sulla ruota raddoppierebbero le
  probabilità di un piatto senza che nessuno l'abbia deciso.
- **Due voci libere sono uguali** se coincidono senza badare a maiuscole, accenti, spazi e punteggiatura
  ai lati: «Pizza fuori», «pizza  fuori» e «pizza fuori!» sono la stessa.
- **Una ricetta e una voce libera con lo stesso nome** sono diverse: una entra nella spesa, l'altra no.
- **Un'opzione scartata o ritirata** si può proporre di nuovo: è un'opzione nuova, con i voti da zero
  (§7.2). È una scelta esplicita di qualcuno, non un ritorno da solo.

### 4.5 Quando una ricetta proposta non c'è più

Se la ricetta di un'opzione viene eliminata, o smette di essere condivisa con la casa, l'opzione resta
con il titolo salvato e «ricetta non più disponibile» (o «non più condivisa»), come una voce
(`calendario.md` §3.3). Non si può scegliere né mettere sulla ruota, e alla scadenza non può vincere
(§5.5). Si vota ancora, ma la pagina lo sconsiglia («Questa ricetta non si può più scegliere»). Chi
l'ha proposta la ritira; se torna disponibile, torna sceglibile.

## 5. Il voto

### 5.1 Che tipo di voto: «Mi va»

Deciso: **voto di approvazione**. Su ogni opzione c'è «Mi va»; si può dire «Mi va» a quante opzioni si
vuole, e togliere il proprio voto con un altro tocco. Vince l'opzione con più «Mi va».

Perché questo e non il voto delle stanze (sì, forse, no):

- **Il «no» in casa serve a poco e pesa molto.** Le cose che non si possono mangiare sono già vincoli
  («A tavola», allergie, cibi che non mangi) e producono l'avviso sull'opzione. Un «no» per gusto
  diventa un veto tra persone che vivono insieme ogni giorno. Chi proprio non vuole una cosa lo dice
  in un commento, e non la vota.
- **Il voto delle stanze chiede che votino tutti** prima di poter scegliere. In casa le persone
  votano quando passano dal calendario, e il pasto deve essere deciso per la spesa: serve un voto che
  si possa contare in ogni momento, anche con due persone su tre.
- **Un tocco solo** per opzione. Tre valori per sei opzioni sono diciotto bottoni.
- **Si conta in modo semplice e si spiega in una riga**: «3 voti su 3», «Pari: 2 a 2».

Non si fa una classifica (primo, secondo, terzo): spiegare chi vince con le preferenze in ordine è
difficile, e in un pasto di casa la differenza non vale la fatica.

### 5.2 Cambiare il voto

- **Il voto è un valore**, non un «inverti»: la pagina manda «Mi va: sì» o «Mi va: no». Mandarlo due
  volte non fa niente; tra due schede della stessa persona vince l'ultima. Come «Non ci sono»
  (`calendario.md` §6), un voto **non tocca la versione del pasto**: non blocca chi intanto cambia la
  nota o le persone.
- Si vota e si cambia finché il voto è aperto e fino alla fine del giorno del pasto. Dopo la decisione
  i voti del giro restano fermi (sono lo storico).

### 5.3 Chi ha votato si vede

In casa **i nomi si vedono**: sotto ogni opzione «Mi va: Bianca, Giulia».

Nelle stanze i voti sono privati (spec §14.5), e lì va bene: si vota tra persone che magari non si
conoscono. In casa invece, in al massimo sei persone che si conoscono, sapere chi vuole cosa è metà
del valore («Anna vuole il risotto»), i commenti sono firmati, e «Non ci sono» si vede già da tutti. Un
voto non include allergie o altri vincoli: non si deducono né si mostrano le ragioni del voto.

Si vede chi ha votato, non chi **non** ha votato: la pagina non scrive «Giulia non ha ancora votato».
A te dice solo se manca il tuo voto («Da votare», §9.5). Nel personale i voti non ci sono.

### 5.4 Chi conta, e le parità

**Contano i voti dei membri a tavola**: i membri attivi che sono a tavola per quel pasto (`calendario.md`
§6), cioè non quelli che hanno detto «Non ci sono» e non chi non è più in casa. Chi non mangia non
decide cosa mangiano gli altri.

- Chi è fuori dalla tavola può votare lo stesso: il voto si tiene, e conta se torna a tavola. La
  pagina lo scrive accanto al nome, in grigio: «Giulia (non c'è)», «Marco (non è più in casa)».
- Gli ospiti a tavola non votano: non hanno un account.
- Il conto si fa a ogni lettura, mai salvato, come gli avvisi: se Giulia dice «Non ci sono», il suo
  voto smette di contare subito.

**L'ordine delle opzioni** (e quindi chi vince):

1. più «Mi va» che contano;
2. a parità, **quello che c'era** (§3.4);
3. a parità ancora, nessun ordine: sono **pari**, e decide la ruota (§6) o una persona.

L'ordine di proposta serve solo a mettere in fila le righe nella pagina, mai a far vincere un'opzione.

### 5.5 Chi chiude il voto, e quando

**A mano, da chiunque in casa.** Su ogni opzione aperta c'è «Scegli questa». In casa tutti cambiano
tutto (`condivisione.md` §6.1), e chiunque potrebbe già cambiare la ricetta del pasto: limitare la
scelta a chi ha proposto o a chi gestisce la casa non proteggerebbe niente. Si può scegliere anche
un'opzione che non è la più votata, con una conferma: «Il risotto ha 3 voti, la vellutata 1. Scegliere
la vellutata lo stesso?». Nei commenti resta «Bianca ha scelto: Vellutata di zucca», così si vede
chi ha deciso contro il voto. Nel personale «Scegli questa» decide e basta.

**Da solo, alla scadenza.** Ogni pasto da decidere in casa ha una scadenza, da scegliere tra tre:

| Scadenza | Quando | Perché |
|---|---|---|
| **«La sera prima»** (di default) | Alle 20:00 del giorno prima, a Roma | C'è ancora tempo per la spesa e per scongelare |
| **«La mattina stessa»** | Alle 10:00 del giorno del pasto | Per pranzo, merenda, cena e dolce di un giorno in cui si fa la spesa all'ultimo. Non per la colazione |
| **«Decidiamo a mano»** | Mai da sola | Per chi vuole decidere a voce |

- Il giorno non ha ore (`calendario.md` §3.2): queste due sono le sole ore del calendario, e stanno nelle
  costanti.
- Di default «La sera prima»; se è già passata quando il pasto diventa da decidere, «La mattina
  stessa»; se è passata anche quella (o è una colazione), «Decidiamo a mano».
- Chiunque la cambia, dal pannello del pasto. Spostare il pasto in un altro giorno la ricalcola dalla
  regola; se la nuova ora è già passata, diventa «Decidiamo a mano», e la pagina lo dice.

Alla scadenza il server chiude il voto con l'ordine del §5.4, tra le opzioni che si possono scegliere
(non quelle con una ricetta non più disponibile):

- **una sola in testa** con almeno un voto: vince lei. «Deciso alla scadenza: Risotto alla zucca, 3
  voti su 3»;
- **pari in testa**, con almeno un voto: se tra le pari c'è quello che c'era, vince lui; altrimenti la
  ruota gira da sola tra le pari, sul server, con le stesse regole di una ruota girata da una persona
  (§6). «Pari tra 2 opzioni: ha deciso la ruota»;
- **nessun voto che conta** (nessuno ha votato, o chi ha votato non è a tavola), oppure **nessuna
  opzione sceglibile**: non si decide niente. La scadenza diventa «Decidiamo a mano», e nei commenti
  compare «Scadenza passata senza voti: decidete voi». Un pasto deciso senza che nessuno abbia
  espresso niente sarebbe una ruota girata di nascosto; meglio un pasto che resta visibilmente da
  decidere, e fuori dalla spesa.

Nel personale non c'è scadenza: sei tu che decidi, e un pasto da decidere nel tuo calendario ti
riguarda solo quando lo apri.

### 5.6 Dopo il giorno del pasto

Alla fine del giorno del pasto (mezzanotte a Roma) non si propone e non si vota più: si sta decidendo
qualcosa che è già successo. Il pasto resta da decidere, con «Scegli questa» e «Gira la ruota», per
segnare cosa si è mangiato davvero, finché il giorno è dentro la finestra in cui si scrive (14 giorni,
`calendario.md` §11). Nei 7 giorni dopo compare in cima al calendario: «Giovedì cena è rimasta da
decidere», con «Decidi» (§9.3).

### 5.7 Che cosa vuol dire «deciso» per chi non ha votato

Niente di speciale: il pasto deciso è un pasto come gli altri. Chi non ha votato è a tavola come
prima, vede il pasto nuovo, ha «Non ci sono» se non gli va, e trova nei commenti la riga di come è
stato deciso, che accende il contatore «nuovi» (§9.5). Non chiediamo conferme: in una casa la cena
decisa dagli altri si accetta o si commenta, e una conferma per ogni pasto sarebbe un secondo voto.

## 6. La ruota del pasto

### 6.1 Quali opzioni ci vanno

- **In casa, di default:** se in testa ci sono **delle pari** con almeno un voto, solo quelle; altrimenti
  **tutte le opzioni sceglibili**. La ruota serve a sciogliere una parità, o a decidere quando nessuno
  ha votato.
- Prima di girare si vedono gli spicchi, e quando le pari non sono tutte c'è la scelta «Solo le pari (2)
  · Tutte (4)».
- **Nel personale:** tutte le opzioni sceglibili.
- Servono **almeno due opzioni sceglibili**. Con una sola c'è «Scegli questa».
- **Spicchi uguali, non pesati sui voti.** I voti decidono già da soli chi è in testa; la ruota serve
  quando i voti non bastano. Pesarla darebbe a un'opzione con zero voti uno spicchio vuoto, e
  `FortuneWheel` disegna spicchi uguali: tenerlo identico vuol dire una ruota sola in tutto il sito
  (`docs/design.md`, regola 18).

### 6.2 Chi la gira

**Chiunque in casa**, per la stessa ragione di «Scegli questa» (§5.5). Nel personale tu. Alla
scadenza, con le pari, la gira il server da solo (§5.5): nella pagina «Girata alla scadenza».

### 6.3 Lo stesso risultato per tutti

Come nelle stanze:

- **Il server estrae una volta**, con `pickWheelIndex` e la sorgente casuale del sistema, e salva in una
  riga: le opzioni sugli spicchi, in ordine, e l'indice del vincitore. Ogni browser legge quella riga e
  anima la stessa ruota verso lo stesso spicchio con `wheelTargetRotation`. Chi apre la pagina dopo vede
  il risultato fermo, senza animazione.
- **Non usiamo un seme calcolato dai dati** (il pasto, il giorno, le opzioni). Con un seme così chiunque
  potrebbe sapere prima chi vincerà, e aggiungere o ritirare un'opzione finché la ruota non dà quella
  che vuole. La riga salvata fa già quello che serve a un seme: lo stesso risultato per tutti, per
  sempre.
- **Il doppio giro non c'è.** La richiesta porta `expectedDraws`, il numero di giri che chi gira ha
  visto, e una chiave di idempotenza. Se due persone girano nello stesso momento, il server blocca il
  calendario: la prima estrae, la seconda riceve 409 con «La ruota è appena stata girata: ecco il
  risultato», e vede l'animazione del giro della prima. Lo stesso tocco ripetuto dopo un errore di rete
  risponde come la prima volta.

### 6.4 La ruota decide

Il giro **decide il pasto** nella stessa transazione: l'opzione vincitrice diventa il pasto, come con
«Scegli questa». Nei commenti: «Ha deciso la ruota (girata da Bianca): Gricia». Nelle stanze la ruota
mostra un risultato e poi l'host fa altro; qui la proprietaria ha chiesto la ruota proprio per
chiudere la scelta, e un risultato che poi va confermato a mano inviterebbe a rigirare finché non esce
quello che si voleva.

Se il risultato non va bene a nessuno, c'è «Annulla» per qualche secondo (§3.3): il pasto torna da
decidere, e il giro resta nello storico come «annullato». Si può girare di nuovo, ma ogni giro si vede
nello storico («I giri», come nelle stanze), e al massimo 20 per pasto (§10).

### 6.5 L'aspetto

È `FortuneWheel`, la ruota delle stanze e di `/ruota`, con gli stessi colori, la stessa animazione e le
stesse regole: con il movimento ridotto si ferma subito; il vincitore si annuncia in una regione
`aria-live`; l'elenco delle opzioni sugli spicchi si legge anche senza guardare la ruota. Accanto a
ogni spicchio non c'è il nome di chi l'ha proposto (nelle stanze sì, perché lì ogni spicchio è di una
persona): qui un'opzione può essere votata da tutti, e il nome di chi l'ha proposta è già nella riga.

## 7. Lo storico: «Opzioni scartate»

### 7.1 Che cosa contiene

Sul pasto, deciso o da decidere, c'è una tendina **chiusa** «Opzioni scartate (3)», solo se ce n'è
almeno una. Aperta mostra, per ogni giro di voto chiuso (il più recente in alto):

- quando e come si è chiuso: «Deciso alla scadenza, mercoledì 23 alle 20:00»;
- l'opzione scelta: «Scelta: Risotto alla zucca · Mi va: Bianca, Giulia, Anna»;
- ogni opzione scartata: titolo, «proposta da Anna», i voti («Mi va: Giulia» o «Nessun voto»), e il
  motivo quando non ha semplicemente perso: «ritirata da Anna», «tolta da Bianca»;
- i giri della ruota del giro di voto: «Girata da Bianca, tra Gricia e Vellutata: Gricia», «annullato»
  se è stato annullato.

Un'opzione ritirata senza voti di altri non c'è (§4.3).
Le ritirate da conservare del giro ancora aperto compaiono subito nello stesso riquadro, in un
gruppo «Ritirate durante questo voto». Non serve aspettare che si decida il pasto.

### 7.2 Una scartata non torna da sola

Un'opzione scartata **non torna mai aperta da sola**: non la riporta un nuovo giro di voto, né uno
spostamento, né una copia. Torna solo in due modi, tutti e due espliciti:

- **«Annulla» della decisione** (§3.3), nei 10 minuti: riapre il giro che si è appena chiuso;
- **«Riproponi»**, su una scartata nella tendina: se il pasto è da decidere, la aggiunge come opzione
  nuova, proposta da chi preme, con i voti da zero; se è deciso, è «Proponi un'alternativa» con quella
  (§3.4). La scartata resta nella tendina com'era: lo storico non si riscrive.

### 7.3 Quando il pasto si sposta, si copia, si elimina

| Cosa succede al pasto | Opzioni, voti, giri e scartate |
|---|---|
| **Si sposta** in un altro posto o giorno, o **si scambia** | Vanno tutti con il pasto: sono attaccati al suo id. Se cambia la data, le assenze si azzerano (`calendario.md` §4.4): tornano tutti a tavola, e i loro voti tornano a contare. La scadenza si ricalcola (§5.5) |
| **Si copia** | La copia di un pasto da decidere è un pasto da decidere nuovo con le opzioni **aperte** scelte, proposte da chi copia, **senza voti**, senza scartate e senza giri. In casa al massimo quattro: se erano di più, la pagina chiede quali conservare; il server rifiuta una selezione oltre il limite (422). Nel personale fino a sei. La copia di un pasto deciso è un pasto normale, senza storico. Una copia non porta commenti (`calendario.md` §4.4) |
| **Si elimina** | Opzioni, voti, giri e scartate spariscono con il pasto. La conferma lo dice: «C'è un voto aperto con 3 opzioni: sparisce con il pasto» (o «Le opzioni scartate spariscono con il pasto») |
| **Torna con «Annulla»** (entro 10 minuti) | Torna tutto com'era. Se intanto la scadenza è passata, il voto si chiude in quel momento, con le regole del §5.5 |
| **Cambia ricetta o testo a mano** (pasto deciso) | Lo storico resta; il pasto non dice più «Deciso col voto» (§3.3) |
| **Viene cucinato** | Lo storico resta. «Annulla» della decisione non c'è più |
| **Passano 13 mesi** | Se ne va con il pasto, nella pulizia notturna (`calendario.md` §11) |

## 8. Insieme nello stesso momento

Le regole di `calendario.md` §10, più queste:

- **Ogni azione che cambia lo stato del pasto blocca il calendario** (`SELECT … FOR UPDATE`, come le
  altre scritture), poi controlla e scrive: aprire un voto, proporre, ritirare, scegliere, girare,
  chiudere alla scadenza, annullare. Due di queste sullo stesso pasto vanno una dopo l'altra.
- **Scegliere e girare chiedono il giro di voto che si è visto** (`expectedRound`), non la versione
  del pasto. Se Bianca e Giulia scelgono due opzioni nello stesso momento, la prima decide; la seconda
  riceve 409 «Bianca ha appena scelto: Risotto alla zucca» e vede il pasto deciso. Chi intanto cambia
  la nota o le persone non blocca nessuno.
- **«Proponi un'alternativa» chiede la versione del pasto** (`expectedVersion`): cambia il contenuto,
  come cambiare ricetta. Se il pasto è cambiato, 409 con il pasto attuale.
- **Proporre** porta una chiave di idempotenza. I limiti (6 per pasto, 4 a testa, doppioni) si
  controllano sotto il lock: due persone che propongono la sesta opzione nello stesso istante, una
  entra e l'altra legge «Ci sono già 6 opzioni». Due che propongono la stessa ricetta: una la crea,
  l'altra la vota (§4.4).
- **Votare** è un valore (§5.2): nessuna versione, nessun conflitto. Votare su un voto chiuso risponde
  409 «Il voto è chiuso», con il pasto attuale.
- **La scadenza e una persona che sceglie nello stesso momento**: tutte e due bloccano il calendario;
  chi arriva dopo trova il pasto già deciso e non fa niente (il job) o riceve 409 (la persona).
- **Aggiornamenti**: le opzioni aperte, i voti e l'ultimo giro della ruota stanno nella risposta dei
  giorni (`GET /calendars/:id/days`), quindi l'ETag, che è l'impronta della risposta (`calendario.md`
  §10), cambia quando cambiano. Polling a 15 secondi come il resto del calendario di casa. Lo storico
  si legge solo aprendo la tendina. Chi ha la pagina aperta mentre un altro gira la ruota vede il giro
  al polling dopo, con l'animazione (la riga del giro è nuova per lui); chi apre dopo, fermo.
- **Senza rete**: come il resto del calendario, niente coda. «Non salvato: sei senza rete».

## 9. Con il resto del calendario

### 9.1 Le proposte del motore come opzioni

«Proposte per questo posto» (`calendario.md` §4.1, passo 5) vale anche dentro un pasto da decidere:
nel foglio «Aggiungi un'opzione», in cima, ci sono le tre proposte del motore per quel giorno, quel
posto e chi è a tavola, ognuna con «Aggiungi come opzione» (un tocco) e la sua frase del perché.
«Altre tre» ne chiede altre.

- Le opzioni già aperte contano come «già presente» (consigli §4, filtro 8): il motore non propone la
  carbonara che è già un'opzione.
- Il server rifà i filtri rigidi sulla ricetta che arriva dal browser, come per «Metti in calendario»
  (`calendario.md` A.2). Una proposta del motore non ha avvisi, perché il motore non mette mai una
  ricetta che viola i vincoli di chi è a tavola o «da controllare».
- **Riempire un pasto da decidere con tre proposte del motore** in un tocco («Aggiungi tutte e tre») si
  può: è il modo più veloce per una persona indecisa di avere subito una ruota.

### 9.2 Avanzi e «Riempi i giorni vuoti»

- Un pasto da decidere **occupa il posto**: «Riempi i giorni vuoti» non ci scrive (`calendario.md` §4.3)
  e le sue opzioni non contano per la varietà (non sappiamo quale vincerà).
- **Avanzi**: non si possono cucinare avanzi da un pasto da decidere (409, non ha una ricetta). Se si
  propone un'alternativa su un pasto che ha avanzi collegati, gli avanzi restano dove sono con
  «Il pasto d'origine è da decidere» e la spesa non li conta; quando vince una ricetta tornano a contare
  sul pasto, quando vince una voce libera restano senza pasto d'origine, come dice `calendario.md` §5.

### 9.3 «Ho cucinato» e «L'hai cucinato?»

- Su un pasto da decidere **non c'è «Ho cucinato»** (409 `MEAL_UNDECIDED`): non c'è una ricetta da
  scalare. Si decide prima, anche dopo («Scegli questa» c'è fino a 14 giorni dopo).
- La domanda «L'hai cucinato?» in cima al calendario (`calendario.md` §9.3) non vale per i pasti da
  decidere. Per loro, nei 7 giorni dopo il pasto, c'è «Giovedì cena è rimasta da decidere» con
  «Decidi», che apre il pannello. Poi la riga sparisce e il pasto resta da decidere.

### 9.4 La spesa

- **Un pasto da decidere non entra nella spesa.** In «Crea la lista della spesa» il riepilogo lo dice prima di
  creare la lista: «1 pasto da decidere (giovedì cena): non entra nella spesa finché non lo decidete».
  Non c'è un interruttore per metterlo lo stesso: non sappiamo cosa comprare.
- Non prenota la dispensa (spesa §4.4).
- Quello che la lista dice quando il calendario cambia (`calendario.md` §8.3), con due righe nuove:

| Cosa è cambiato | Cosa dice la lista |
|---|---|
| Un pasto della lista **torna da decidere** («Proponi un'alternativa») | «Giovedì cena è di nuovo da decidere: le righe della carbonara restano finché non decidete». Le righe non si toccano |
| Un pasto da decidere **viene deciso** | Se il pasto era nella lista prima di tornare da decidere: come «Ricetta cambiata nel pasto» («Giovedì: Carbonara diventa Risotto alla zucca»), oppure niente se ha vinto quello che c'era. Se non c'era: come un pasto nuovo nei giorni della lista. Se vince una voce libera, come un pasto tolto |

### 9.5 Come si nota che c'è da votare

Niente notifiche (spec §3.2), come per i commenti (`calendario.md` §7.6). Per accorgersene:

- **Sul pasto**: «Da decidere», il numero delle opzioni, l'ora della scadenza, e la pillola **«Da
  votare»** (melanzana) se il voto è aperto, sei a tavola e non hai ancora un «Mi va» su nessuna
  opzione. Proporre conta come votare.
- **In cima al calendario di casa**, con gli altri avvisi: «2 pasti da decidere questa settimana, 1
  aspetta il tuo voto», con «Vedi» che porta al primo da votare. Conta da oggi in poi, in qualunque
  settimana: la cena di lunedì si chiude domenica sera, e chi guarda la settimana prima deve saperlo. Se
  sono altrove lo dice («1 pasto da decidere in un'altra settimana, …»), e «Vedi» ci va. Nella vista Giorno
  compare solo per un pasto di un altro giorno.
- **Nella pagina Casa**, accanto alla casa: «Pasti da decidere nel calendario», che apre quel pasto.
- **Nei commenti** del pasto, le righe del sistema nuove: il voto aperto, ogni opzione aggiunta, la
  decisione e il suo annullamento. Accendono il contatore «nuovi» come le altre righe del sistema
  (`calendario.md` §7.6). I voti non fanno righe: sarebbero troppe, e i nomi sono già sotto le opzioni.

| Riga | Testo |
|---|---|
| Voto aperto da «Proponi un'alternativa» | «Giulia ha proposto un'alternativa: Vellutata di zucca» |
| Pasto nato da decidere | «Bianca ha messo il pasto da decidere» |
| Opzione aggiunta | «Anna ha proposto: Risotto alla zucca» |
| Deciso a mano | «Bianca ha scelto: Risotto alla zucca» |
| Deciso dalla ruota | «Ha deciso la ruota (girata da Bianca): Gricia» o «Pari tra 2 opzioni: ha deciso la ruota alla scadenza: Gricia» |
| Deciso alla scadenza | «Deciso alla scadenza: Risotto alla zucca, 3 voti su 3» |
| Scadenza senza voti | «Scadenza passata senza voti: decidete voi» |
| Decisione annullata | «Bianca ha annullato la scelta: si torna a votare» |

### 9.6 Il calendario personale

**Sì, anche in «Mie»** si può avere un pasto da decidere, per te. Il caso è reale (sei indecisa tra
tre cene per giovedì) e costa poco, perché è lo stesso modello:

- opzioni (fino a 6), «Scegli questa», la ruota, «Opzioni scartate», «Proponi un'alternativa» (che
  qui si chiama **«Aggiungi un'alternativa»**: non proponi a nessuno);
- **niente voti, niente scadenza, niente righe nei commenti** (nel personale i commenti non ci sono).
  L'ordine delle opzioni è quello in cui le hai messe;
- nella vista «Mie», un pasto da decidere **di casa** in cui sei a tavola si vede in sola lettura
  («Da decidere a Casa Milano», con «Da votare» se manca il tuo voto) e «Apri in Casa Milano» porta al
  voto.

### 9.7 Il ponte con le stanze

`calendario.md` §14, «Dopo», prevede «Scegliamo insieme» da un posto del calendario di casa verso una
stanza. Dentro la casa il voto di questo documento lo sostituisce. Il ponte resta per scegliere con
persone che non sono in casa (un'amica a cena), e resta per dopo.

## 10. Limiti

| Cosa | Limite | Perché |
|---|---|---|
| Opzioni aperte per pasto | 6 | Sei spicchi e sei righe si leggono; oltre non si sta decidendo |
| Opzioni aperte per persona in un pasto di casa | 4 (nel personale 6) | Una persona indecisa non occupa tutti i posti |
| Voce libera come opzione | 1–80 caratteri | Come una voce libera |
| Proporre | 30 opzioni ogni 10 minuti per persona, oltre alle 120 scritture al minuto | Basta per una casa vera, ferma uno script |
| Giri della ruota | 20 per pasto, in tutto | Uno serve; venti coprono gli «Annulla» e rigirare |
| Giri di voto | 10 per pasto | Oltre, il pasto è una discussione: «Questo pasto è già stato votato 10 volte» |
| Proporre e votare | Fino alla fine del giorno del pasto | §5.6 |
| Scegliere e girare | Nella finestra in cui si scrive (da 14 giorni fa) | §5.6 |
| «Annulla» della decisione | 10 secondi nella pagina, 10 minuti per il server | Come l'eliminazione (`calendario.md` §4.4) |
| Ore delle scadenze | 20:00 del giorno prima, 10:00 del giorno stesso, a Roma | §5.5 |
| Quanto si tiene | Con il pasto: 13 mesi | `calendario.md` §11 |

I numeri stanno nelle costanti di `CALENDAR_LIMITS` (contratti) e il limite di frequenza in `LIMITS`
(`LIMITS.mealOptions`). Dati fuori dai limiti: 422 con il limite nel messaggio. Stati che possono
cambiare: 409 `OPTIONS_FULL` (6 aperte, o 4 tue), `VOTE_CLOSED`, `MEAL_UNDECIDED`, `WHEEL_LIMIT`,
`ROUND_LIMIT`. Frequenza: 429 con il tempo da aspettare.

## 11. Privacy, esportazione, cancellazione, pulizia

- **Chi vede cosa**: opzioni, voti, giri e storico di un pasto di casa li vedono i membri attivi della
  casa, come il pasto (`condivisione.md` §6.1). Ex membri, persone tolte, estranei: 404. Ospiti: 403
  `ACCOUNT_REQUIRED`. Nel personale solo tu.
- **I voti con i nomi** si vedono solo in casa (§5.3). Non c'è un «non ha votato» di un altro.
- **Le allergie non escono**: gli avvisi sulle opzioni seguono le regole dei pasti (`calendario.md` §6
  e §12): «Qualcuno a tavola non può mangiarla», mai chi né perché. I giri della ruota salvano le
  opzioni e i titoli, mai vincoli.
- **Nei giri non si salvano nomi**: la riga del giro tiene gli id delle opzioni e i titoli; i nomi di chi
  le ha proposte si leggono dalle opzioni. Così, se qualcuno cancella l'account, il suo nome sparisce
  anche dai giri vecchi (nelle stanze il nome sta nella riga, ma lì la stanza intera si cancella dopo
  pochi giorni).
- **I log** non contengono mai il testo delle opzioni libere: solo id e lunghezze.
- **Uscire dalla casa**: le tue opzioni e i tuoi voti restano, con «(non è più in casa)»; i tuoi voti
  smettono di contare (§5.4). La finestra di uscita lo dice insieme ai commenti.
- **Cancellare l'account** (`DELETE /me/data`):
  - **i voti si cancellano**, come le assenze da «A tavola» (`calendario.md` §12): sono un'opinione
    personale legata alla tua presenza in casa, e un voto senza nome non vuol dire niente;
  - **le opzioni restano alla casa senza nome** («proposta da una persona che non è più in casa»), come
    i pasti messi (decisione 8 di `condivisione.md`): sono parte del pasto e dello storico della casa,
    e non dicono niente di te. Anche chi ha girato una ruota o scelto resta senza nome;
  - il calendario personale sparisce con tutto quello che contiene.
- **Esportazione** (`/me/export`): del calendario personale tutto, opzioni e giri compresi; di ogni casa
  le opzioni che hai proposto (giorno, posto, titolo, stato) e i tuoi voti (giorno, posto, titolo
  dell'opzione), come i pasti messi e i commenti (`condivisione.md` §6.4).
  Per un ex membro o un membro rimosso, giorno, posto e contesto attuale del pasto sono `null`, come
  per i commenti. I testi di ricette non più visibili restano quelli salvati nell'opzione: nessuna
  lettura di titoli privati successivi alla revoca della condivisione.
- **Pulizia notturna**: le opzioni ritirate senza voti di altri dopo 24 ore (serve «Annulla»); tutto il
  resto se ne va con il pasto (eliminato da più di 24 ore, o di più di 13 mesi).

## 12. Le pagine

Seguono `docs/design.md` e le pagine di `calendario.md` §13: righe con filetti, non schede uguali; una
sola azione principale in zucca per vista; niente frecce Unicode in pulsanti e link (si usano le
parole); `Select` e `DateField`, mai i controlli di sistema; testi concreti; la tendina è una
*disclosure* (`<details>`), non un menu. Nessuna delle frasi della proprietaria («Non lo so,», «I
mean,») in queste pagine: un posto nuovo si decide con lei (`docs/design.md`), e il pulsante della
ruota è pieno, dove i colori della frase sparirebbero.

### 12.1 Nella settimana

**Telefono (390 px).** La riga di un pasto da decidere, nella lista dei posti del giorno:

- il posto in maiuscoletto («CENA»), poi **«Da decidere»** in corsivo, al posto del titolo;
- sotto, i titoli delle opzioni in una riga che si tronca («Carbonara · Vellutata · Risotto +1»), o
  «Nessuna opzione: proponi qualcosa» se non ce ne sono;
- a destra, i segni: «4 opzioni», l'ora della scadenza («si decide mer 20:00»), la pillola melanzana
  **«Da votare»** se manca il tuo voto, «Pari» quando c'è una parità in testa, l'icona dei commenti con
  il numero e «2 nuovi».

Niente zucca nella riga: è uno stato, non un'azione. Dal 22/12/2026 la riga è una tessera e il bordo
tratteggiato vuol dire proprio «Da decidere», senza corsivo e con «3 opzioni» (`docs/design.md`, «La
settimana»; `decisions.md`, «Calendario: scheda, testata e settimana»).

**Desktop (1440 px).** Nella cella della griglia: «Da decidere» in corsivo, «4 opzioni · mer 20:00» e la
pillola «Da votare». Le opzioni si vedono nel pannello.

Un pasto deciso col voto, nella settimana, è un pasto normale. Nel pannello dice come è stato deciso.

### 12.2 Il pannello di un pasto da decidere

Su telefono è il foglio dal basso (`--radius-l`), su desktop il pannello a destra di 400 px
(`calendario.md` §13.2, §13.3). Dall'alto:

1. **Il titolo** «Da decidere», sotto «Cena · giovedì 24», e «A tavola» con i nomi a pillola e il tuo
   «Non ci sono», come in ogni pasto di casa.
2. **La scadenza**: «Si decide da solo mercoledì 23 alle 20:00», con «Cambia» che apre un `Select`:
   «La sera prima (mercoledì alle 20:00)», «La mattina stessa (giovedì alle 10:00)», «Decidiamo a mano».
   Con «Decidiamo a mano»: «Lo decidete voi: nessuna scadenza». Nel personale questa riga non c'è.
3. **Le opzioni**, titolo «Opzioni (4)», righe con filetti, nell'ordine del §5.4. Ogni riga:
   - il titolo (link alla ricetta, o il testo della voce libera con «Non nella spesa»);
   - i segni: «In testa» o «Pari» (melanzana, solo con almeno un voto), «C'era già» per quello che
     c'era, e gli avvisi di stato: «Qualcuno a tavola non può mangiarla», «Da controllare», «Ricetta non
     più disponibile»;
   - «Proposta da Giulia» in testo secondario;
   - a destra, il pulsante **«Mi va»**, che si accende in melanzana quando l'hai votata (con la spunta
     ✓ e `aria-pressed`), con il numero dei voti; sotto, i nomi: «Bianca, Giulia», con «Giulia (non c'è)»
     in grigio. Etichetta per i lettori di schermo: «Mi va: Carbonara, 2 voti»;
   - in fondo alla riga, link testuali: «Scegli questa»; «Ritira» sulle proprie; «Togli» su quelle degli
     altri per chi gestisce la casa.

   Nel personale la riga ha solo titolo, avvisi, «Scegli questa» e «Ritira».
4. **«Aggiungi un'opzione»**, pulsante a contorno, che apre il foglio di ricerca (§12.4). Con 6 opzioni
   è disabilitato con «Ci sono già 6 opzioni»; con 4 tue, «Hai già proposto 4 opzioni: ritirane una per
   aggiungerne un'altra».
5. **L'azione principale**, ferma in fondo al foglio, in zucca, una sola:
   - con una sola in testa: **«Scegli Risotto alla zucca»**;
   - con una parità in testa, o nessun voto e almeno due opzioni: **«Gira la ruota»**;
   - con una sola opzione: **«Scegli Carbonara»**;
   - senza opzioni: **«Aggiungi un'opzione»** (e il pulsante del punto 4 non c'è);
   - nel personale, con almeno due opzioni: «Gira la ruota»; con una, «Scegli …».

   Quando l'azione principale è «Scegli …», «Gira la ruota» c'è lo stesso, a contorno, accanto.
6. **«Opzioni scartate (3)»**, la tendina chiusa (§12.5), solo se ce ne sono.
7. Le azioni del pasto di sempre: persone (con «Segui chi è a tavola»), ospiti, nota, «Sposta», «Scambia
   con…», «Copia in…», «Elimina il pasto». Non ci sono «Ho cucinato», «Cucina anche per un altro pasto» e
   «Proponi un'alternativa».
8. **I commenti** (`calendario.md` §13.4), con le righe del sistema del §9.5. È lì che si scrive «bon, mi
   piace».

### 12.3 Il pannello di un pasto deciso

È il pannello di sempre, con in più:

- sotto il titolo, come è stato deciso: «Deciso col voto: 3 voti su 3», «Scelto da Bianca», «Ha deciso
  la ruota», «Deciso alla scadenza»;
- per 10 secondi dopo la decisione, il messaggio con «Annulla» (come l'eliminazione);
- sotto il piatto, **«Proponi un altro piatto»** (nel personale «Aggiungi un'alternativa»), che apre lì il
  foglio di ricerca. Fino al 23/12/2026 si chiamava «Proponi un'alternativa», come ancora in queste
  pagine, e stava dentro «Modifica»;
- la tendina chiusa «Opzioni scartate».

### 12.4 Il foglio «Aggiungi un'opzione»

Lo stesso foglio di «Aggiungi» (`calendario.md` §13.2), con in cima:

- **«Proposte per questo posto»**: tre ricette del motore con la loro frase, ognuna con «Aggiungi come
  opzione»; sotto «Altre tre» e «Aggiungi tutte e tre»;
- **«Voce libera»**: un campo di 80 caratteri con «Aggiungi come opzione»;
- poi la ricerca delle ricette, dove ogni risultato ha «Aggiungi come opzione».

Si possono aggiungere più opzioni senza chiudere il foglio: quelle aggiunte si spuntano (✓ «Aggiunta»).
In fondo «Fatto».

Nel foglio «Aggiungi» di un posto, accanto a «Voce libera» e «Avanzi di…», c'è **«Da decidere»**: crea
il pasto da decidere e apre questo foglio, così le prime opzioni si mettono subito (o nessuna).

### 12.5 La tendina «Opzioni scartate»

- Chiusa di default, sempre. Il titolo dice quante: «Opzioni scartate (3)». Si apre con il tocco o con la
  tastiera (`<details>` e `<summary>`).
- Dentro, per ogni giro chiuso, un piccolo titolo («Voto chiuso mercoledì 23 alle 20:00, alla
  scadenza»), la riga «Scelta: Risotto alla zucca · Mi va: Bianca, Giulia, Anna», e le righe delle
  scartate: titolo, «proposta da Anna», «Mi va: Giulia» o «Nessun voto», il motivo se c'è («ritirata
  da Anna»), e **«Riproponi»** (link testuale). Poi «I giri della ruota», se ce ne sono.
- Testo secondario, niente zucca: è storia.

### 12.6 La ruota

«Gira la ruota» apre la ruota: su telefono un foglio a tutta altezza, su desktop dentro il pannello.

- Titolo «La ruota per giovedì cena».
- Se le pari non sono tutte: il selettore a segmenti «Solo le pari (2) · Tutte (4)».
- La ruota (`FortuneWheel`), e sotto l'elenco degli spicchi.
- La riga «Decide la ruota: il risultato vale per tutta la casa.» (nel personale non c'è).
- **«Gira»** in zucca.
- Dopo il giro: il vincitore nel blocco melanzana, come nelle stanze, annunciato in `aria-live`: «Ha
  deciso la ruota: Gricia». Poi «Annulla» per 10 secondi e «Chiudi».

### 12.7 I testi

Pulsanti e link:

| Dove | Testo |
|---|---|
| Foglio «Aggiungi» di un posto | «Da decidere» |
| Pannello di un pasto ricetta o libero | «Proponi un'alternativa» (personale: «Aggiungi un'alternativa») |
| Pannello da decidere | «Aggiungi un'opzione», «Mi va», «Scegli questa», «Ritira», «Togli», «Gira la ruota», «Scegli Risotto alla zucca», «Cambia» |
| Foglio delle opzioni | «Aggiungi come opzione», «Aggiungi tutte e tre», «Altre tre», «Fatto» |
| Ruota | «Solo le pari (2)», «Tutte (4)», «Gira», «Chiudi» |
| Dopo una decisione o un ritiro | «Annulla» |
| Tendina | «Opzioni scartate (3)», «Riproponi» |
| Avvisi in cima al calendario | «Vedi», «Decidi» |

Messaggi:

| Quando | Testo |
|---|---|
| Doppione | «La carbonara c'era già: l'hai votata» |
| 6 opzioni | «Ci sono già 6 opzioni: ritirane una o scegliete» |
| 4 tue | «Hai già proposto 4 opzioni: ritirane una per aggiungerne un'altra» |
| Ritirare un'opzione votata da altri | «Giulia e Anna l'avevano votata. Ritirarla? Resta tra le scartate» |
| Scegliere contro il voto | «Il risotto ha 3 voti, la vellutata 1. Scegliere la vellutata lo stesso?» |
| Un altro ha appena scelto | «Bianca ha appena scelto: Risotto alla zucca» |
| La ruota appena girata da un altro | «La ruota è appena stata girata: ecco il risultato» |
| Voto chiuso | «Il voto è chiuso: il pasto è già deciso» |
| Dopo il giorno del pasto | «Il giorno è passato: non si vota più. Scegliete cosa avete mangiato» |
| Ricetta non più disponibile | «Questa ricetta non si può più scegliere» |
| Ruota con meno di due | «Per la ruota servono almeno due opzioni» |
| 20 giri | «Basta ruota per questo pasto: sceglietene una» |
| 10 giri di voto | «Questo pasto è già stato votato 10 volte: sceglietene una» |
| «Annulla» troppo tardi | «È passato troppo tempo: proponi un'alternativa» |
| «Annulla» dopo un cambio | «Il pasto è cambiato dopo la scelta: proponi un'alternativa» |
| Scadenza già passata dopo uno spostamento | «La scadenza era già passata: lo decidete voi» |
| Cucinare un pasto da decidere | «Prima decidete cosa cucinare» |
| Cambiare ricetta a un pasto da decidere | «Questo pasto è in votazione: scegli un'opzione o aggiungine una» |
| «Crea la lista della spesa» | «1 pasto da decidere (giovedì cena): non entra nella spesa finché non lo decidete» |
| In cima al calendario | «2 pasti da decidere questa settimana, 1 aspetta il tuo voto» |
| In cima, giorno passato | «Giovedì cena è rimasta da decidere» |
| Pagina Casa | «Pasti da decidere nel calendario» |
| Eliminare un pasto da decidere | «C'è un voto aperto con 3 opzioni: sparisce con il pasto» |
| Nessuna opzione | «Nessuna opzione: proponi qualcosa» |

Prima del commit di ogni passo con le pagine: screenshot telefono e desktop, scuro e chiaro (design,
regola 21), con un pasto da decidere con 0, 1, 4 e 6 opzioni, una parità, la tendina aperta e la ruota
dopo il giro.

## 13. Come si prova

- **Dominio** (`packages/domain/src/calendar/vote.ts`, senza React, ORM o HTTP), su dati sintetici:
  - il conto dei voti: solo membri a tavola; un'assenza toglie il voto dal conto e la presenza lo
    rimette; chi è uscito non conta;
  - l'ordine: voti, poi quello che c'era, poi pari; l'ordine di proposta non fa mai vincere;
  - la chiusura alla scadenza: una in testa, pari con quello che c'era, pari senza (ruota), nessun voto,
    nessuna sceglibile;
  - l'insieme della ruota (pari o tutte, solo sceglibili, almeno due);
  - le scadenze a Roma: «la sera prima» e «la mattina stessa» anche nei giorni del cambio dell'ora
    legale (29/03/2026 e 25/10/2026), la colazione senza «la mattina stessa», la regola di default;
  - i doppioni: la chiave della ricetta e del testo normalizzato;
  - i passaggi di stato del §3.3, con quelli vietati.
- **Proprietà** (come `cost/properties.test.ts`, seme fisso, migliaia di sequenze a caso di proposte,
  voti, ritiri, assenze, spostamenti, copie, scelte, giri e scadenze):
  - **un'opzione scartata non torna mai aperta da sola**: l'insieme delle scartate di un giro chiuso
    cambia solo con «Annulla» della decisione entro il tempo; «Riproponi» crea sempre un'opzione nuova;
  - un pasto deciso ha esattamente un'opzione scelta per ogni giro chiuso con una decisione;
  - mai più di 6 opzioni aperte, mai più di 4 aperte della stessa persona in casa, mai due aperte con la
    stessa chiave;
  - il vincitore alla scadenza non ha mai meno voti di un'altra opzione sceglibile; una non sceglibile non
    vince mai;
  - il vincitore di un giro della ruota è sempre uno degli spicchi, e gli spicchi sono sempre opzioni
    aperte e sceglibili del giro;
  - il conto dei voti non contiene mai un voto di chi non è a tavola;
  - un pasto da decidere non entra mai nei fabbisogni della spesa;
  - nessuna risposta contiene vincoli di altri membri o di ospiti scritti da altri.
- **API su Postgres vero** (`pnpm test`):
  - la matrice del §A.6 per ogni rotta nuova, e la tabella che si controlla da sola (`condivisione.md`
    §12) con le rotte nuove;
  - le corse del §8: due «Scegli questa», due giri, scadenza e scelta insieme, la sesta opzione da due
    persone, la stessa ricetta da due persone (una opzione, due voti);
  - idempotenza: lo stesso «Proponi» e lo stesso giro ripetuti con la stessa chiave non creano due
    righe; `expectedDraws` vecchio risponde 409 con il giro che c'è;
  - lo stesso pasto prima e dopo la decisione (stesso id, stessi commenti, stessa tavola);
  - «Annulla» entro 10 minuti, dopo (410), dopo un cambio (409);
  - «Annulla» dopo una scelta libera ripristina persone manuali o tavola seguita e scadenza futura;
    una scadenza passata diventa manuale; i giri precedenti conservano metodo, data e autore;
  - copia di cinque o sei opzioni in casa: selezione esplicita di massimo quattro, mai troncamento;
    ritirata sostenuta da altri resta nello storico anche dopo la cancellazione dei loro account;
  - il job della scadenza: chiude una volta sola anche se gira due volte; non fa niente se il pasto è
    stato deciso, spostato (scadenza nuova) o eliminato; lo scheduler recupera le scadenze passate
    dopo un riavvio;
  - la cancellazione dell'account: voti via, opzioni senza nome, nessun nome nei giri;
  - nessun testo delle opzioni nei log;
  - la versione di prima legge una settimana con un pasto da decidere senza errori (§A.1).
- **Migrazioni**: come gli altri test di migrazione, i dati di prima restano identici.
- **e2e** (`pnpm test:e2e`, dopo `pnpm build`): due persone in due browser: una propone un'alternativa,
  l'altra vota e aggiunge un'opzione, una gira la ruota e tutte e due vedono lo stesso risultato entro il
  polling; la tendina delle scartate; nel personale, tre opzioni e la ruota.

Dati solo sintetici: «Casa Milano», «Bianca», «Giulia», «Anna» sono nomi di esempio.

## 14. Ordine di lavoro

Tre passi nuovi in `calendario.md` §14, dopo il passo 4 (commenti) e prima del passo 5 (le proposte del
motore). Si chiamano **4a, 4b e 4c** per non rinumerare i passi dopo, già citati in `decisions.md`, in
`spesa.md` e nei rami aperti. Ogni passo è una PR, con migrazione di sole aggiunte, test, voce in
`docs/decisions.md` e la tabella del `README.md` aggiornata.

Prima c'è **4a0, la compatibilità**: una PR piccola che prepara il ritorno automatico (§A.1), senza
abilitare i pasti da decidere. Solo dopo che questa versione è stata unita e distribuita può partire
4a; il ritorno di 4a deve puntare ad almeno 4a0. La distribuzione resta una decisione della proprietaria.

- **4a. Il pasto da decidere e le opzioni.** Migrazione: il valore `undecided` di `meal_kind`, i tipi
  nuovi `meal_option_kind`, `meal_option_status`, `meal_decided_how`, le tabelle `meal_options` e
  `meal_option_rounds` (decisioni persistenti e dati per «Annulla»), le
  colonne `vote_round` e `decided_*` di `meals`, i valori nuovi di `meal_comment_kind`. Creare un
  pasto da decidere, proporre e ritirare (con «Annulla»), i doppioni, «Proponi un'alternativa»,
  «Scegli questa», «Annulla» della decisione, «Riproponi», la tendina delle scartate, spostare, copiare,
  eliminare e ripristinare, le righe del sistema nei commenti, «Crea la lista della spesa» che lo salta, nessun «Ho
  cucinato», il personale. Senza voti: in casa l'ordine è quello di proposta e si sceglie a mano.
  Pagine: la riga nella settimana, il pannello, il foglio delle opzioni, la tendina. Test: dominio
  (stati, doppioni), proprietà delle scartate, API (matrice, corse, idempotenza, «Annulla»).
- **4b. I voti e la scadenza.** Migrazione: `meal_option_votes`, il tipo `meal_vote_close_rule` e le
  colonne `close_rule` e `closes_at` di `meal_option_rounds`, con il loro vincolo. «Mi va», il conto con chi è a tavola,
  l'ordine con quello che c'era, i nomi, la scadenza con le tre regole, il job `meal_vote_close` e il
  recupero nello scheduler, la chiusura quando il voto è pari senza quello che c'era resta aperta
  («Pari alla scadenza: decidete voi») finché non arriva il passo 4c, «Da votare», gli avvisi in cima
  e nella pagina Casa, l'esportazione e la cancellazione dei voti. Test: dominio (conto, ordine,
  scadenze con l'ora legale), job (una volta sola), matrice dei voti.
- **4c. La ruota del pasto.** Migrazione: `meal_wheel_draws`. «Gira la ruota» con `FortuneWheel`,
  pari o tutte, la decisione nella stessa transazione, «Annulla», i giri nella tendina, la ruota della
  scadenza sulle pari, il limite di 20 giri. Test: due giri nello stesso istante (uno solo), stesso
  giro per tutti, e2e con due browser.

Il passo 5 (le proposte per un posto) aggiunge «Aggiungi come opzione» e «Aggiungi tutte e tre» nel
foglio delle opzioni (§9.1). Il passo 6 (la spesa) aggiunge le due righe del §9.4.

## 15. Decisioni

Prese dall'agente su delega della proprietaria. Ognuna si può cambiare: basta dirlo, e il documento si
aggiorna prima del codice.

1. **Un pasto da decidere è una voce del calendario di tipo nuovo, che contiene le opzioni, e quando si
   decide diventa una ricetta o una voce libera con lo stesso id** (§3.1, §3.3). Perché: commenti,
   tavola, ospiti, spostamenti e «Annulla» sono già del pasto e restano senza riscriverli.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
2. **«Proponi un'alternativa» apre un voto sullo stesso pasto**, con quello che c'era come prima opzione;
   chi aveva messo il pasto conta come un «Mi va» per il suo, e a parità resta il suo (§3.4). Perché:
   è il modo gentile di cambiare una cena di altri, e nessuno se la trova cambiata di nascosto.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
3. **Opzioni: ricette o voci libere, 6 aperte per pasto, 4 per persona in casa; proporre conta come
   «Mi va»** (§4.1, §4.2). Perché: sei si leggono, e una persona indecisa non occupa tutti i posti.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
4. **Si ritira solo la propria opzione; chi gestisce la casa toglie quelle degli altri; se altri
   l'avevano votata resta tra le scartate** (§4.3). Perché: ognuno è padrone di quello che propone, e
   non si tolgono in silenzio cose che altri volevano.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
5. **La stessa ricetta (o lo stesso testo) non si propone due volte tra le aperte: il secondo che la
   propone la vota** (§4.4). Perché: due spicchi uguali cambierebbero la ruota senza che nessuno l'abbia
   deciso.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
6. **Voto di approvazione, «Mi va», senza «no» e senza classifica** (§5.1). Perché: i vincoli coprono
   già i «no» che contano, un veto pesa tra persone che vivono insieme, e un tocco per opzione basta.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
7. **In casa i nomi di chi ha votato si vedono; non si vede chi non ha votato** (§5.3). Perché: in casa
   ci si conosce, e i commenti e «Non ci sono» sono già firmati. È diverso dalle stanze, dove i voti sono
   privati.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
8. **Contano i voti di chi è a tavola** (§5.4). Perché: chi non mangia non decide cosa mangiano gli
   altri; il voto resta e torna a contare se torna a tavola.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
9. **Pari: vince quello che c'era, altrimenti la ruota** (§5.4, §5.5). Perché: lo stato attuale non si
   cambia senza un voto in più, e tra proposte nuove pari la ruota è giusta per tutti.
   *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
10. **Chiunque in casa sceglie a mano, anche contro il voto, con una conferma e una riga nei commenti**
    (§5.5). Perché: chiunque può già cambiare la ricetta di un pasto; la riga rende visibile chi ha
    deciso.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
11. **Scadenza di default la sera prima alle 20:00, oppure la mattina stessa alle 10:00, oppure a mano**
    (§5.5). Perché: la sera prima c'è tempo per la spesa; due ore fisse si spiegano in una parola.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
12. **Alla scadenza senza voti non si decide niente: il pasto resta da decidere, «a mano»** (§5.5).
    Perché: un pasto deciso senza che nessuno abbia espresso niente sarebbe una ruota girata di nascosto.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
13. **Dopo il giorno del pasto non si propone e non si vota; si sceglie fino a 14 giorni dopo** (§5.6).
    Perché: si vota su quello che si mangerà; dopo serve solo segnare cosa si è mangiato.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
14. **Chi non ha votato non conferma niente: il pasto deciso è un pasto come gli altri** (§5.7). Perché:
    una conferma per ogni pasto sarebbe un secondo voto.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
15. **La ruota: in casa solo le pari se ci sono, altrimenti tutte; spicchi uguali; la gira chiunque**
    (§6.1, §6.2). Perché: i voti decidono già chi è in testa; una ruota sola in tutto il sito.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
16. **La ruota la estrae il server una volta, con la sorgente casuale del sistema, e salva il risultato;
    niente seme calcolato dai dati** (§6.3). Perché: è la regola delle stanze; un seme dai dati
    permetterebbe di sapere prima chi vince e di truccarla.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
17. **La ruota decide il pasto subito, con «Annulla» per 10 secondi** (§6.4). Perché: la ruota serve a
    chiudere la scelta; una conferma dopo inviterebbe a rigirare.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
18. **Le opzioni scartate restano sul pasto in una tendina chiusa, con i voti; non tornano mai da sole:
    solo «Annulla» entro 10 minuti o «Riproponi»** (§7). Perché: è lo storico che ha chiesto la
    proprietaria, e uno storico che si riscrive non è uno storico.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
19. **Spostare porta tutto con il pasto; copiare un pasto da decidere copia le opzioni aperte senza voti;
    eliminare porta via tutto, e «Annulla» lo riporta** (§7.3). Perché: i voti erano per quel giorno e
    quelle persone.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
20. **Un pasto da decidere non entra nella spesa, non prenota la dispensa e non si cucina** (§9.3,
    §9.4). Perché: non sappiamo cosa comprare né cosa scalare.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
21. **Anche il calendario personale ha i pasti da decidere, con opzioni e ruota ma senza voti e senza
    scadenza** (§9.6). Perché: l'indecisione da soli è reale, e il modello è lo stesso.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
22. **Niente notifiche: «Da votare» sul pasto, un avviso in cima, una riga nella pagina Casa, e le righe
    del sistema nei commenti** (§9.5). Perché: è la regola dei commenti, e la spec vieta le notifiche.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
23. **Chi cancella l'account cancella i suoi voti; le sue opzioni restano alla casa senza nome** (§11).
    Perché: un voto è un'opinione personale legata alla presenza, come le assenze; un'opzione è parte del
    pasto, come i pasti messi (decisione 8 di `condivisione.md`).
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*
24. **Tre passi nuovi, 4a, 4b e 4c, tra i commenti e le proposte del motore** (§14). Perché: ogni passo
    si prova da solo, e i numeri dei passi dopo restano quelli già citati.
    *Deciso su delega della proprietaria, 21/12/2026, si può cambiare.*

### Le domande per la proprietaria

Tutte decise sopra, ma queste cambiano come si sente la casa, ed è meglio che le guardi lei:

1. **Il voto senza «no»** (decisione 6). Va bene solo «Mi va», o vuoi anche un «No» come nelle stanze?
2. **I nomi di chi ha votato si vedono** (decisione 7). In casa va bene, o li vuoi privati come nelle
   stanze?
3. **La scadenza di default «la sera prima alle 20»**, e senza voti nessuna decisione (decisioni 11 e
   12). Preferisci un'altra ora, o che senza voti giri la ruota da sola?
4. **La ruota decide subito** (decisione 17), con «Annulla», invece di mostrare il risultato e chiedere
   «Metti nel calendario».

## Appendice: per chi scrive il codice

### A.1 Tabelle

Tipi:

- `meal_kind`: **valore nuovo** `undecided` (`ALTER TYPE meal_kind ADD VALUE 'undecided'`), come hanno
  già fatto la `0017` e la `0022`: la migrazione aggiunge il valore e non lo usa nella stessa
  transazione.
- Tipi **nuovi**: `meal_option_kind` (`recipe`, `free`), `meal_option_status` (`open`, `chosen`,
  `discarded`, `withdrawn`), `meal_vote_close_rule` (`evening_before`, `morning_of`, `manual`; passo 4b),
  `meal_decided_how` (`chosen`, `vote`, `wheel`, `deadline`, `deadline_wheel`). `chosen`: a mano con
  «Scegli questa»; `vote`: a mano scegliendo la sola in testa, così la pagina può dire «Deciso col voto».
- `meal_comment_kind` (passo 4): valori nuovi `vote_opened`, `meal_undecided`, `option_added`,
  `decided`, `vote_unresolved`, `decision_undone`.

**Il ritorno alla versione di prima.** Con la migrazione di sole aggiunte il ritorno automatico funziona
(`docs/deploy.md`) solo se la versione precedente sa trattare i dati nuovi. **La compatibilità non è
ancora verificata:** l'API di oggi copia il tipo del pasto senza opzioni né giro, creando una copia
incompleta dopo un ritorno. Non basta che il titolo si legga nella pagina.

Il passo 4a0 deve leggere `undecided` come voce in sola lettura, con titolo «Da decidere», e rifiutare
ogni modifica, copia, scambio o operazione dipendente che non sa preservare le opzioni (409
`MEAL_UNDECIDED`), comprese le azioni indirette su altri pasti che lo coinvolgono. Le liste lo
escludono esplicitamente; non lo trattano come ricetta o avanzo. Nessuna nuova tabella va letta
prima della migrazione. Si verifica questa versione contro un database sintetico del futuro 4a:
letture, tutte le mutazioni, spesa e ripristino, senza perdita di opzioni né record incompleti.
4a si abilita solo dopo questa prova. Il limite di ritorno (almeno 4a0) va scritto in `docs/deploy.md`.

**`meals`, colonne nuove** (4a)

| Colonna | Tipo | Note |
|---|---|---|
| vote_round | smallint | default 0; i giri di voto aperti su questo pasto, 0–10 |
| decided_at | timestamptz null | l'ultima decisione |
| decided_by_principal_id | uuid null | → `principals` SET NULL; null anche per la scadenza |
| decided_how | meal_decided_how null | |
| decided_version | integer null | `meals.version` subito dopo la decisione: «Annulla» solo se è ancora quella |

Vincoli nuovi: `kind = 'undecided'` ⇒ `recipe_id IS NULL AND title = 'Da decidere' AND decided_at IS NULL
AND leftovers_of_meal_id IS NULL`;
`num_nonnulls(decided_at, decided_how, decided_version) IN (0, 3)`; `vote_round BETWEEN 0 AND 10`;
`cooked_at IS NULL OR kind <> 'undecided'` (dal passo 7). `meals_servings_known` non cambia: un
`undecided` può avere le persone o no.

Queste sono espressioni logiche: nella migrazione che aggiunge il valore all'enum, ogni CHECK nuovo
confronta **`kind::text`**, senza convertire `'undecided'` all'enum appena esteso. Il valore nuovo si
usa nelle scritture solo dopo il commit. Il test di migrazione parte dallo schema precedente ed
esegue l'intera migrazione nella stessa transazione usata da `runMigrations`.

Cambiare a mano `recipe_id` o il testo azzera `decided_*`.

**`meal_options`** (4a)

| Colonna | Tipo | Note |
|---|---|---|
| id | uuid | |
| meal_id | uuid | → `meals` CASCADE |
| round | smallint | il giro di voto, ≥ 1 |
| position | smallint | ordine di proposta nel giro |
| kind | meal_option_kind | |
| recipe_id | uuid null | → `recipes` SET NULL |
| title | text | titolo salvato della ricetta (≤ 200) o testo (1–80) |
| dedupe_key | text | `r:<recipeId>` o `t:<testo normalizzato>` (§4.4) |
| was_meal | boolean | default false: quello che c'era (§3.4); al massimo uno per giro |
| proposed_by_principal_id | uuid null | → `principals` SET NULL |
| from_option_id | uuid null | → `meal_options` SET NULL: «Riproponi» |
| status | meal_option_status | default `open` |
| withdrawn_by_principal_id | uuid null | → `principals` SET NULL: chi ha ritirato o tolto |
| keep_in_history | boolean | default false; al ritiro diventa true se un'altra persona aveva votato; non torna false per cancellazioni successive |
| closed_at | timestamptz null | quando è diventata scelta, scartata o ritirata |
| created_at | timestamptz | |

Vincoli: `kind = 'free'` ⇒ `recipe_id IS NULL AND char_length(title) BETWEEN 1 AND 80`; `kind =
'recipe'` ⇒ `char_length(title) BETWEEN 1 AND 200`; `(status = 'open') = (closed_at IS NULL)`;
`withdrawn_by_principal_id IS NULL OR status = 'withdrawn'`. Unici parziali: `(meal_id, dedupe_key)
WHERE status = 'open'`; `(meal_id, round) WHERE was_meal`. Indici: `(meal_id, round, position)`,
`(proposed_by_principal_id)` per l'esportazione, `(recipe_id)`, `(closed_at) WHERE status =
'withdrawn'` per la pulizia. I limiti (6 aperte, 4 a testa) li conta il codice sotto il lock del
calendario.

La normalizzazione della chiave del testo: `NFKD`, via i segni diacritici, minuscole, spazi multipli in
uno, via spazi e punteggiatura ai lati. Sta nel dominio, e la usano API e test.

**`meal_option_rounds`** (4a): chiave `(meal_id, round)`, FK a `meals` CASCADE. Un giro nasce con
`opened_at`, `opened_by_principal_id` (FK SET NULL), `closed_at`, `decided_how`,
`decided_by_principal_id` (FK SET NULL), `chosen_option_id` (FK SET NULL). Metodo, autore e ora di ogni
giro restano anche quando si apre quello dopo: `meals.decided_*` è solo la proiezione dell'ultima scelta.
La FK composta delle opzioni verso il giro impone che appartengano allo stesso pasto e giro; la
scelta deve riferirsi a un'opzione di quel giro, verificata sotto il lock.

**La scadenza sta sul giro** (4b): `close_rule` (`meal_vote_close_rule` null) e `closes_at` (timestamptz
null; calcolata dalla regola e dalla data, null con `manual`), solo nei calendari di casa. Vincolo:
`(closes_at IS NULL) = (close_rule IS NULL OR close_rule = 'manual')`. Indice `(closes_at) WHERE closed_at
IS NULL AND closes_at IS NOT NULL`, per lo scheduler. Una decisione non le tocca: «Annulla» le ritrova, e
la versione 4a decide e annulla senza conoscerle (§A.9). Un giro senza regola (nato con 4a) si legge
«Decidiamo a mano».

Il giro conserva `decision_snapshot` prima della scelta: `{ servings, servingsFollowTable }`, più
`tally: { votes, members }` dal passo 4b (i numeri di allora). È un oggetto validato, senza nomi né vincoli alimentari. La
decisione e questi metadati si scrivono insieme. `undone_at` conserva il fatto dell'annullamento;
una nuova decisione sullo stesso giro sostituisce la decisione corrente, mentre il giro della ruota
annullato e la riga del sistema restano nello storico. I dati per «Annulla» della scelta corrente
non dipendono dai commenti né dalla loro pulizia.

**`meal_option_votes`** (4b): `option_id` → `meal_options` CASCADE, `house_member_id` → `house_members`
CASCADE, `created_at`. Chiave `(option_id, house_member_id)`, indice `(house_member_id)`. La riga c'è =
«Mi va». Cancellare l'account cancella la riga del membro, e quindi i voti; uscire no.

**`meal_wheel_draws`** (4c)

| Colonna | Tipo | Note |
|---|---|---|
| id | uuid | |
| meal_id | uuid | → `meals` CASCADE |
| round | smallint | |
| seq | integer | 1, 2, … per pasto; unico `(meal_id, seq)` |
| scope | text | `tied` o `all` (CHECK) |
| entries | jsonb | `[{ optionId, kind, title, recipeId }]` nell'ordine degli spicchi, **senza nomi** |
| winner_index | smallint | |
| automatic | boolean | true: girata dalla scadenza |
| drawn_by_principal_id | uuid null | → `principals` SET NULL; null se `automatic` o se l'account non c'è più |
| undone_at | timestamptz null | «Annulla» della decisione |
| created_at | timestamptz | |

Vincoli: `jsonb_array_length(entries) BETWEEN 2 AND 6`; `winner_index >= 0 AND winner_index <
jsonb_array_length(entries)`; `NOT automatic OR drawn_by_principal_id IS NULL`.

L'ordine degli spicchi è l'ordine del §5.4, poi `position`: stabile, così due letture disegnano la stessa
ruota.

### A.2 Accesso

- Ogni rotta nuova passa dal pasto e dal suo calendario, con il filtro di `calendario.md` A.2
  (`requireAccount` prima degli id; il proprio calendario o quello di una casa dove si è membri attivi;
  il resto 404).
- **Voti**: solo pasti di un calendario di casa; su un pasto del personale 404 (la risorsa non esiste).
  Il voto lo scrive solo il membro che lo dà: la rotta usa la sessione, non un id di membro.
- **Ritirare**: chi ha proposto. **Togliere** l'opzione di un altro: il ruolo effettivo di
  `houseAccess` (gestore implicito compreso); un membro riceve 403. Nel personale ritiri tu.
- **Una ricetta in un'opzione**: le regole di una voce (`recipeVisibleInHouse` in casa, pubblica o
  propria nel personale); altrimenti 404. Si ricontrolla quando l'opzione vince (scelta, ruota,
  scadenza): non più visibile → 422 `RECIPE_UNAVAILABLE` per la persona, esclusa per ruota e scadenza.
- Le risposte non portano mai vincoli di altri: gli avvisi sulle opzioni sono quelli di `calendario.md`
  A.5 (`warning`).

### A.3 Rotte

Tutte sotto `/api/v1`. Le creazioni chiedono `Idempotency-Key`.

| Rotta | Cosa fa |
|---|---|
| `POST /calendars/:id/meals` | Anche `kind: "undecided"`, con `options` (0–6, 0–4 in casa) e `closeRule` facoltativa |
| `PATCH /meals/:id` | Anche `closeRule` (solo `undecided` di casa). `recipeId` e `text` su un `undecided`: 409 `MEAL_UNDECIDED` |
| `POST /meals/:id/alternatives` | «Proponi un'alternativa»: `{ expectedVersion, option, closeRule? }`. Il pasto diventa `undecided` |
| `POST /meals/:id/options` | Nuova opzione su un `undecided`: `{ option }`. Un doppione risponde 200 con l'opzione che c'è, votata |
| `DELETE /meals/:id/options/:optionId` | Ritira (chi l'ha proposta) o toglie (chi gestisce), 204; `POST /meals/:id/options/:optionId/restore` per «Annulla», entro 10 minuti, con i controlli di una proposta |
| `PUT /meals/:id/options/:optionId/vote` | `{ approve: boolean }`, per sé (4b) |
| `POST /meals/:id/decision` | «Scegli questa»: `{ optionId, expectedRound }` |
| `DELETE /meals/:id/decision?round=&decidedVersion=` | «Annulla» la decisione: 204; dopo 10 minuti 410 `GONE`; pasto cambiato 409 `VERSION_CONFLICT` |
| `POST /meals/:id/wheel/draws` | Gira: `{ expectedRound, expectedDraws, scope: "tied" \| "all" }` (4c); risponde col giro e il pasto deciso |
| `GET /meals/:id/options/history` | I giri chiusi e le ritirate del giro aperto da conservare: scelte, scartate, giri della ruota |
| `POST /calendars/:id/suggestions` | Come oggi (passo 5); dentro un `undecided`, «già presente» conta anche le opzioni aperte |

`option` è `{ kind: "recipe", recipeId } | { kind: "free", text } | { kind: "again", optionId }`
(«Riproponi»: l'opzione scartata dello stesso pasto, copiata come opzione nuova).

La copia di un `undecided` accetta `optionIds`: sottoinsieme senza duplicati delle sue opzioni aperte,
al massimo quattro se la destinazione è di casa, sei nel personale. Se omesso copia tutte solo se
il limite lo permette; altrimenti 422 e la pagina chiede la selezione.

`GET /calendars/:id/days` porta per ogni `undecided` il blocco `vote` (A.5) e, per i pasti decisi,
`decided` e il numero delle scartate. Gli avvisi in cima prendono `undecidedThisWeek` e
`awaitingMyVote`.

### A.4 Lock, idempotenza, scadenza

- **Ogni scrittura** di questo documento: `SELECT … FROM calendars WHERE id = :id FOR UPDATE` dentro il
  filtro d'accesso, poi il pasto, poi i controlli, poi la scrittura, come `calendario.md` A.4. Prima dei
  controlli, se il pasto è `undecided` con `closes_at <= now()`, una transazione a sé lo chiude
  (la chiusura pigra; a sé, perché resti anche se la scrittura poi è rifiutata): chi vota un secondo dopo la scadenza trova il pasto già deciso.
- **Decidere** (scelta, ruota, scadenza) in una transazione: `UPDATE meals SET kind = :k, recipe_id,
  title, servings (null se libera), decided_at = now(),
  decided_by_principal_id, decided_how, version = version + 1, decided_version = version + 1 WHERE id =
  :meal AND kind = 'undecided' AND vote_round = :expectedRound`. Zero righe: 409 `VOTE_CLOSED` con il
  pasto attuale. Poi l'opzione vincitrice `chosen`, le altre aperte del giro `discarded`, la riga del
  sistema nei commenti.
- **«Annulla» della decisione**: `UPDATE meals … WHERE id = :meal AND decided_version = :expectedDecidedVersion AND decided_version = version AND
  decided_at > now() - interval '10 minutes' AND cooked_at IS NULL`, che rimette `kind = 'undecided'`,
  `recipe_id = NULL`, `title = 'Da decidere'` e `decided_* = NULL`; le opzioni del giro `chosen` e
  `discarded` con `closed_at = decided_at` tornano `open`; il giro della ruota prende `undone_at`; la
  scadenza, se è passata, diventa `manual`. Persone e `servingsFollowTable` tornano dal
  `decision_snapshot` del giro: se seguivano la tavola, si ricalcolano con i presenti attuali. Una
  scadenza futura è ancora sul giro e si accoda il job nella stessa transazione; nel personale resta
  null. Si aggiorna il giro persistente e si conserva l'annullamento della ruota.
- **«Proponi un'alternativa»**: `UPDATE meals SET kind = 'undecided', recipe_id = NULL, title = 'Da
  decidere', vote_round = vote_round + 1, decided_* = NULL, skipped_at = NULL, version = version + 1 …
  WHERE id = :meal AND version = :expected AND cooked_at IS NULL AND kind IN ('recipe', 'free') AND date
  >= :oggi`, poi le due opzioni (`was_meal` per quella che c'era) e, dal passo 4b, i due voti (chi aveva
  messo il pasto, se è ancora un membro attivo e non è chi propone; chi propone).
- **Voti**: `approve: true` → `INSERT … ON CONFLICT DO NOTHING`; `false` → `DELETE`. Non toccano
  `meals.version`. Il controllo «voto aperto» (pasto `undecided`, giorno non passato, scadenza non
  passata) si fa sotto il lock del calendario, così un voto non entra dopo una decisione.
- **Ruota**: `expectedDraws` è il numero dei giri del pasto (`count(*)` di `meal_wheel_draws`); diverso
  → 409 `VERSION_CONFLICT` con il giro che c'è, come le stanze. Poi `pickWheelIndex(entries.length,
  cryptoRandom)`, la riga del giro e la decisione nella stessa transazione.
- **Idempotenza**: spec §21.5 (`idempotency_records`) su creazione, proposta, alternativa, ripristino e
  giro. Accesso prima del replay; lookup, mutazione e salvataggio della risposta sotto lo stesso
  lock del calendario e nella stessa transazione, come per i commenti.
- **La scadenza**: quando un pasto prende una `closes_at` (nasce, cambia regola, si sposta, torna
  con «Annulla»), la stessa transazione mette in coda un job `meal_vote_close` con `run_at =
  closes_at`, `payload = { mealId, round, closesAt }` e `dedupe_key =
  'meal-vote-close:<mealId>:<round>:<closesAt>'`. Il job blocca il calendario e chiude solo se il pasto
  è ancora `undecided`, con lo stesso `vote_round` e `closes_at = closesAt` e `<= now()`; altrimenti
  non fa niente. Un job vecchio dopo uno spostamento trova un'altra `closes_at` e non fa niente.
  Lo scheduler dei 10 minuti mette in coda i job delle scadenze passate e ancora aperte (dopo un
  riavvio, o con il worker spento per un po'). Una lettura non chiude mai: dopo la scadenza e prima del
  job la risposta dice `closing: true` e la pagina mostra «Si sta decidendo…» senza «Mi va».
- **ETag** di `GET /calendars/:id/days`: l'impronta della risposta, come oggi; ci sono dentro le opzioni
  aperte, i voti con i nomi e l'ultimo giro.

### A.5 Contratti (`packages/contracts/src/calendar.ts`)

Schizzo: fa fede il codice (dal passo 4b: `VotePut` si chiama `OptionVotePut`, niente `rank`, e in più
`MealDecision.tally`, `HistoricalOption.voters`, `CalendarDays.leftUndecided`, `CalendarDays.toDecide`, `HouseSummary.mealsToDecide` e
`firstToDecide`, `OptionVoter.proposer`).

~~~ts
export const MealKind = z.enum(["recipe", "free", "leftovers", "undecided"]);
export const VoteCloseRule = z.enum(["evening_before", "morning_of", "manual"]);
export const DecidedHow = z.enum(["chosen", "vote", "wheel", "deadline", "deadline_wheel"]);

export const OptionInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recipe"), recipeId: Id }),
  z.object({ kind: z.literal("free"), text: FreeText }),
  z.object({ kind: z.literal("again"), optionId: Id }), // «Riproponi»
]);

// MealCreate: un ramo in più.
z.object({ kind: z.literal("undecided"), date: IsoDate, slot: MealSlot,
           servings: Servings.nullable(), note: Note.nullable(),
           options: z.array(OptionInput).max(CALENDAR_LIMITS.openOptionsPerMeal).default([]),
           closeRule: VoteCloseRule.optional() }); // assente: il default del §5.5

export const AlternativeCreate = z.object({ expectedVersion: z.int().nonnegative(), option: OptionInput,
                                            closeRule: VoteCloseRule.optional() });
export const OptionCreate = z.object({ option: OptionInput });
export const VotePut = z.object({ approve: z.boolean() });
export const DecisionCreate = z.object({ optionId: Id, expectedRound: z.int().positive() });
export const MealWheelDrawCreate = z.object({ expectedRound: z.int().positive(),
                                              expectedDraws: z.int().nonnegative(),
                                              scope: z.enum(["tied", "all"]) });

export const MealOption = z.object({
  id: Id, kind: z.enum(["recipe", "free"]), title: z.string(),
  recipe: z.object({ id: Id, slug: z.string().nullable(), available: z.boolean() }).nullable(),
  wasMeal: z.boolean(), proposedBy: MemberRef.nullable(), mine: z.boolean(),
  selectable: z.boolean(),                              // ricetta ancora disponibile
  warning: MealWarning.nullable(),                      // lo stesso oggetto privato del passo 3
  votes: z.object({ count: z.int().nonnegative(),       // solo quelli che contano (§5.4)
                    voters: z.array(MemberRef.extend({ counts: z.boolean() })),
                    mine: z.boolean() }).nullable(),     // null nel personale
  rank: z.int().positive(), standing: z.enum(["leading", "tied", "none"]),
  canWithdraw: z.boolean(), canRemove: z.boolean(),
});

export const MealWheelDraw = z.object({
  id: Id, seq: z.int().positive(), round: z.int().positive(), scope: z.enum(["tied", "all"]),
  entries: z.array(z.object({ optionId: Id, kind: z.enum(["recipe", "free"]), title: z.string() })),
  winnerIndex: z.int().nonnegative(), automatic: z.boolean(), drawnBy: MemberRef.nullable(),
  undone: z.boolean(), createdAt: Timestamp,
});

export const MealVote = z.object({
  round: z.int().positive(), closeRule: VoteCloseRule.nullable(), closesAt: Timestamp.nullable(),
  closing: z.boolean(),                                 // scadenza passata, job non ancora passato
  open: z.boolean(),                                    // si propone e si vota (§5.6)
  options: z.array(MealOption),                         // solo le aperte, in ordine
  awaitingMyVote: z.boolean(),
});

// Meal: campi in più.
//   vote: MealVote.nullable()          — solo per «undecided»
//   decided: { how: DecidedHow, at: Timestamp, by: MemberRef.nullable(),
//              undoUntil: Timestamp.nullable(), decidedVersion: z.int().nonnegative() }.nullable()
//   discardedCount: z.int().nonnegative()
//   wheel: { draws: z.int().positive(), last: MealWheelDraw }.nullable()
//                                      — sul pasto e non in MealVote: serve anche quando è deciso (4c)

export const HistoricalOption = MealOption.extend({
  status: z.enum(["chosen", "discarded", "withdrawn"]), closedAt: Timestamp,
  withdrawnBy: MemberRef.nullable(),
});
export const OptionHistory = z.object({
  rounds: z.array(z.object({
    round: z.int().positive(), closedAt: Timestamp, how: DecidedHow,
    decidedBy: MemberRef.nullable(), chosenOptionId: Id.nullable(),
    options: z.array(HistoricalOption), draws: z.array(MealWheelDraw),
  })),
  currentWithdrawn: z.array(HistoricalOption), // subito visibili, prima della decisione
  currentDraws: z.array(MealWheelDraw),        // i giri annullati del voto ancora aperto (4c)
});
~~~

Le righe del sistema aggiungono al contratto dei commenti un payload discriminato per `kind`:
`vote_opened` e `option_added` hanno `{ round, optionId, title }`; `meal_undecided` ha `{ round }`;
`decided` ha `{ round, optionId, title, how, votes, tableMembers, slices }` (`votes` e `tableMembers` sono
null senza voti; `slices`, quanti spicchi, c'è solo per la ruota); `vote_unresolved` ha `{ round, reason: "no_votes" | "unavailable" | "tie" }`;
`decision_undone` ha `{ round }`. L'autore è il riferimento già previsto dal commento, mai un nome
duplicato nel payload. I titoli sono quelli visibili al momento dell'azione, senza leggere modifiche
private successive. I client precedenti alla funzione mostrano una riga di sistema generica per un
tipo nuovo; i dati autorevoli dello storico restano nei giri, non nei commenti.

`CALENDAR_LIMITS` prende `openOptionsPerMeal: 6`, `openOptionsPerPerson: 4`, `wheelDrawsPerMeal: 20`,
`voteRoundsPerMeal: 10`, `decisionUndoMinutes: 10`, `closeEveningBeforeHour: 20`, `closeMorningOfHour:
10`. `LIMITS.mealOptions` è il limite di frequenza (30 ogni 10 minuti).

### A.6 Matrice degli accessi

Si aggiunge a quella di `calendario.md` A.6, con le stesse persone di prova.

| Rotta | Amministratore | Membro | Ex membro, tolto, estraneo | Ospite | Senza sessione |
|---|---|---|---|---|---|
| Pasto da decidere nel calendario di casa: creare, proporre, alternativa, scegliere, girare, annullare, scadenza, storico | 200/201 | 200/201 | 404 | 403 | 401 |
| Votare su un pasto di casa | 200 | 200 | 404 | 403 | 401 |
| Votare su un pasto del personale (anche il proprio) | 404 | 404 | 404 | 403 | 401 |
| Pasto da decidere nel proprio personale: tutto tranne i voti | 200/201 | 200/201 | 200/201 | 403 | 401 |
| Pasto da decidere nel personale di un altro | 404 | 404 | 404 | 403 | 401 |
| Ritirare la propria opzione | 204 | 204 | 404 | 403 | 401 |
| Togliere l'opzione di un altro | 204 | 403 | 404 | 403 | 401 |
| Proporre una ricetta privata non condivisa con la casa | 404 | 404 | 404 | 403 | 401 |
| «Riproponi» un'opzione di un altro pasto | 404 | 404 | 404 | 403 | 401 |

Il gestore implicito si comporta come un amministratore. Un id malformato risponde 404 nel percorso e 422
nel corpo. La tabella che si controlla da sola (`condivisione.md` §12) elenca anche queste rotte.

### A.7 Pulizia notturna (`apps/api/src/jobs/retention.ts`)

- opzioni `withdrawn` con `keep_in_history = false` e `closed_at` più vecchio di 24 ore; il flag
  viene fissato al ritiro, non ricalcolato sui voti rimasti dopo la cancellazione di account;
- tutto il resto va a cascata con i pasti, nelle regole che ci sono già (eliminati da 24 ore, data più
  vecchia di 13 mesi).

### A.8 Proprietà da provare

Quelle del §13, con calendari, case, tavole e voti sintetici a seme fisso. La più importante, scritta per
intero: per ogni sequenza di operazioni che non contiene «Annulla» della decisione, per ogni giro chiuso
di ogni pasto, l'insieme delle opzioni con stato `discarded` o `withdrawn` di quel giro non perde mai un
elemento, e un'opzione `discarded` non diventa mai `open`; con «Annulla» entro il tempo, tornano
`open` solo le opzioni chiuse da quella decisione.


### A.9 Identità della decisione e compatibilità di ogni passo

«Annulla» porta sia il giro sia `decidedVersion`, ricevuta con la decisione. Sotto il lock
si confrontano entrambi con quelli correnti; un retry della vecchia scelta non annulla mai una
nuova scelta nello stesso giro. Caso obbligatorio: decisioneA, annullaA, decisioneB, annullaA
ritardato da un secondo browser:409, B resta scelta.

La prova di ritorno vale **prima di ogni passo**, non solo4a. Prima di4b, la versione precedente
deve preservare o rifiutare in sicurezza i pasti con scadenza, anche per decidere e annullare: i
nuovi CHECK non devono trasformare una vecchia azione in un500 né perdere regola/scadenza. Prima
di4c si provano allo stesso modo decisioni e storico con giri della ruota. Se la versione precedente
non sa trattare lo schema futuro, serve un'altra PR di compatibilità con letture e rifiuti sicuri,
unita e distribuita prima del passo. Nessuna feature nuova si abilita prima della prova; la versione
minima di ritorno va aggiornata in `docs/deploy.md`.

**4b, provato il 22/12/2026** con il codice vero di 4a sulla migrazione di 4b: nessuna release di
compatibilità a parte (`docs/decisions.md`, «Calendario, passo 4b»). La scadenza sul giro resta dov'è
quando 4a decide e annulla; se 4a sposta il pasto, 4b la ricalcola al primo passaggio dello scheduler.

**4c, provato il 22/12/2026** con il codice vero di 4b sulla migrazione di 4c: nessuna release di
compatibilità a parte (`docs/decisions.md`, «Calendario, passo 4c»). Se 4b annulla una decisione della
ruota non scrive `undone_at`: 4c lo deduce dal giro di voto, che non è più deciso dalla ruota.
