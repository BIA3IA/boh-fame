# La giornata: foto e commenti per ogni pasto

Progetto scritto prima del codice, il 21/12/2026, dopo il feedback della proprietaria sulla pagina
del calendario. Si aggiunge a [`calendario.md`](calendario.md): non cambia la settimana, i posti,
le voci, «A tavola», gli ospiti, gli spostamenti, la spesa, il polling e le regole del motore.
Quando questo progetto sarà attuato, la deviazione da `calendario.md` §7.1 (commenti solo di casa)
sarà quella registrata in [`../decisions.md`](../decisions.md), «Vista giornaliera e presenze».
I passi A, B, C e D sono attuati. Il 22/12/2026 la proprietaria ha visto la vista Giorno online e ha
chiesto di rifarne l'aspetto: §3.3, §4.4 e §4.5 valgono al posto di quello che dicono §3.1, §3.2 e §4.3
su badge, pulsanti e colonne.

La richiesta, con le parole della proprietaria:

> questa pagina non si capisce affatto, ci sono non ci sono non c'é sembrano statement non pulsanti
> per cambiare a quello stato sappilo.

> io mi immaginavo una visione si settimanale cosi, ma poi una visione giornialiera con la bbella
> foto per ciascun pasto e una sorta di forum dove le persone commentavano per ciasccun pasto cose.

Ha poi scelto **«Progetto prima»** e **«Anche personali»**: i commenti dovranno esserci anche sui
pasti del calendario personale. Le persone, i piatti e i commenti degli esempi sono inventati.

## 1. In breve

1. **La settimana resta la vista principale.** Si corregge solo l'affordance delle presenze: lo stato
   si legge come stato, l'azione si legge come azione.
2. **Si aggiunge una vista giornaliera** per il calendario personale e per quello di casa: un solo
   giorno, i suoi posti, una foto per pasto e il filo dei commenti sotto ogni pasto.
3. **Il filo di commenti è lo stesso per casa e «Mie».** In casa lo scrivono i membri attivi come
   oggi; in «Mie» lo scrive e lo legge solo chi possiede il calendario. Non è un forum pubblico:
   non ci sono risposte annidate, reazioni, grassetti né immagini nei messaggi.
4. **Le foto vengono solo dalle ricette che le hanno già con diritti validi.** Se non ci sono, la
   scheda è il suo testo (§5.2): mai una foto generata presentata come vera,
   mai una foto di terze parti scaricata e riservata da noi.

## 2. Da dove partiamo

- `calendario.md` §13.2–13.4 descrive la pagina: settimana, righe dei pasti, pannello del pasto,
  sezione «A tavola». `TableSection.tsx` mostra oggi etichette come «Giulia non c'è» e pulsanti
  «Ci sono», «Non ci sono», «C'è», «Non c'è». Sono `<button>` nel DOM, ma nella pagina si leggono
  come frasi: è il problema, non un difetto di markup.
- `calendario.md` §7 e la migrazione `0026_meal-comments` danno i commenti ai pasti di casa: testo
  semplice 1–500 caratteri, al massimo 50 per pasto, fino a 7 giorni dopo, righe del sistema su
  spostamenti e cambi di ricetta, contatori di non letti, modifica/eliminazione/toglimento.
- `Meal.comments` è `null` per i pasti personali e `meal_comments.author_member_id` punta a un
  membro di casa: per portare i commenti in «Mie» servono autore e segno di lettura del *principal*,
  non un nuovo tipo di commento.
- `Meal.recipe` porta id, disponibilità, slug e persone, ma non immagine: la vista giornaliera ha
  bisogno dei campi foto e categorie già presenti in `RecipeSummary` (`recipes.ts`).
- `spec.md` §6.1 e `design.md` regola 13: le foto si usano solo se i diritti lo consentono, sempre
  come link alla fonte; senza foto, una piastrella piatta con un'icona di categoria. `sources.md`
  registra da dove viene ogni fonte abilitata: qui **non si abilita nessuna fonte nuova**.

## 3. Il problema delle presenze

### 3.1 Stato e azione non sono la stessa cosa

Nella riga e nel pannello, lo **stato** resta una frase descrittiva, in un badge neutro con bordo
morbido e nessun ruolo di pulsante. L'**azione** è un controllo con verbo al futuro o verbo
esplicito, bordo visibile, hover e focus; per le due azioni di chi legge è un `Chip`
(`components/ui/Controls.tsx`, `aria-pressed`) con la spunta sullo stato attivo.

| Chi | Stato mostrato (non pulsante) | Azioni (pulsanti) |
|---|---|---|
| Chi legge | «Stato: sei a tavola» / «Stato: non sei a tavola» | `Ci sarò` / `Non ci sarò` |
| Un altro membro | «Giulia: a tavola» / «Giulia: non c'è» | `Segna che Giulia c'è` / `Segna che Giulia non c'è` |
| Chi è uscito dalla casa | «Giulia (non è più in casa)» | nessuna |
| Giorno fuori finestra | lo stato, poi «Questo giorno non si cambia più» | nessuna, o pulsanti disabilitati con quel motivo |

- I due pulsanti di chi legge sono mutuamente esclusivi: sono `Chip` con `aria-pressed`, e quello
  attivo mostra ✓ oltre al colore. Il testo dell'etichetta accessibile include il nome della persona
  quando l'azione riguarda un altro, così due righe uguali non si confondono.
- **Scompaiono come etichette di pulsanti** «Ci sono», «Non ci sono», «C'è», «Non c'è». Restano come
  stato, se già usati altrove, solo con la forma che dice a chi si riferisce: «Giulia: non c'è».
- Nella riga della settimana «Giulia non c'è» resta un **segnaposto di stato**, non un pulsante: il
  comando sta nel pannello del pasto. Se un lettore di schermo lo incontra, lo legge come testo.
- Il pulsante cambia lo stato e basta: non tocca la versione del pasto, come già deciso nel passo 3
  (`decisions.md`, «Calendario, passo 3»). Dopo il click la pagina aggiorna lo stato e il conteggio
  delle persone, senza spostare il fuoco.
- Nei pasti personali non c'è la sezione «A tavola»: non ha senso dire a sé stessi che si è a tavola.
  La vista giornaliera personale mostra solo foto, note e commenti.

### 3.2 Esempio

Cena di casa di giovedì 24, prima e dopo:

~~~
Prima                                Dopo

CENA                                 CENA
Carbonara, 2 persone                 Carbonara, 2 persone
Giulia non c'è                       Giulia: non c'è
[Non ci sono] [Ci sono]              Stato: non sei a tavola
                                     [Ci sarò] [Non ci sarò]
                                     [Segna che Giulia c'è]
~~~

### 3.3 Com'è adesso (22/12/2026)

Stato e azione stanno in un **interruttore** solo (`design.md`, «Controlli che tornano»), dentro la riga
«A tavola» della scheda: una riga per persona con il nome, la parola «A tavola» o «Non c'è» e
l'interruttore (`role="switch"`, nome accessibile «Giulia a tavola»). Spariscono i badge «Stato: …», i
due `Chip` e «Segna che Giulia non c'è».

- L'ordine è fisso, prima chi legge e poi per nome: un cambio non sposta le righe. La pressione si vede
  subito; se il salvataggio non riesce, l'interruttore torna indietro e un avviso dice perché.
- Chi è uscito dalla casa, e tutti in un giorno che non si cambia più, hanno la parola senza interruttore.
- In «Mie», su un pasto di casa, l'interruttore c'è solo per sé.
- Sotto: gli ospiti con «Togli», «Aggiungi un ospite», «Porzioni» con lo stepper e l'interruttore «Come
  chi è a tavola». Nei pasti personali la riga si chiama «Porzioni» e contiene solo lo stepper.

## 4. La vista giornaliera

### 4.1 Dove sta

- In cima alla pagina, accanto al selettore «Mie · Casa …», un selettore a due voci: **Settimana** e
  **Giorno**. `Settimana` è il default: chi arriva su `/calendario` non vede nulla di nuovo.
- Toccare un giorno apre la vista Giorno su quel giorno: sul telefono nella fila dei sette, su
  desktop nelle intestazioni della griglia, senza una seconda fila di giorni sopra. In Giorno, «Settimana»
  torna alla settimana che contiene il giorno aperto; le frecce «Giorno prima» e «Giorno dopo»
  (Lucide, con etichetta per i lettori di schermo) cambiano data restando in Giorno.
- Indirizzo: `/calendario?casa=<id>&vista=giorno&data=2026-12-21`. `casa` resta come è oggi; senza
  `casa` la vista è «Mie». `data` è una data ISO nel fuso di Roma. Una data malformata o fuori
  intervallo riporta alla settimana, senza errore: non è un id, non serve un 404.
- Il link torna-indietro del browser funziona: il cambio vista e il cambio giorno sono voci nella
  cronologia, non sostituzioni.

### 4.2 Cosa mostra

- Un titolo («Giovedì 24 dicembre»), poi i posti visibili del giorno con la stessa regola della
  settimana applicata al giorno (`visibleSlots([day], …)`): pranzo e cena sempre, colazione,
  merenda e dolce se fissati o se quel giorno hanno qualcosa; «Mostra …» apre gli altri (§4.5). I posti
  vuoti restano una riga compatta con «Aggiungi»: non sono schede finte.
- Ogni pasto è una scheda con:
  1. la **foto** (§5), grande abbastanza da essere riconosciuta: sul telefono sopra il testo, su
     desktop a lato, senza riempire la pagina;
  2. il titolo del pasto, il posto, le persone, la nota;
  3. lo **stato e le azioni di presenza** del §3, solo nei pasti di casa;
  4. i campi e i pulsanti già noti del pannello (campi modificabili con «Salva», «Sposta»,
     «Scambia con…», «Copia in…», «Elimina il pasto»), senza duplicare il pannello: la scheda è il pannello
     del pasto, espanso;
  5. in fondo, la **testa del filo commenti** (§6): «Commenti (3)», l'ultima riga scritta e, se ci
     sono, «2 nuovi».
- Se il pasto è «Da decidere» (`calendario-proposte.md`, passo 4a; il voto con 4b), la scheda
  mostra le opzioni e il voto come nel pannello di oggi, senza foto: mai una inventata. Nei pasti
  di casa al suo posto c'è l'icona del voto; sul telefono è una fascia bassa.
- Nessun caricamento nuovo per la vista Giorno: si riuserà `GET /calendars/:id/days` con
  `from = to`, la stessa risposta con ETag e gli stessi intervalli della settimana: 15 secondi
  nel calendario di casa, 60 secondi in «Mie» (solo se l'account è in almeno una casa, com'è
  oggi). I commenti si leggono con `GET /meals/:id/comments` quando si apre il filo, non per tutti
  i pasti in una volta.

### 4.3 Telefono e desktop

- **Telefono (390 px)**: una colonna; la foto occupa tutta la larghezza della scheda con rapporto
  16:9, il testo sotto. I commenti non aprono un overlay che copre il pasto: aprono il filo sotto
  la scheda, con il box di scrittura in fondo e il tasto «Invia» a portata di pollice.
- **Desktop**: schede una sotto l'altra con la foto a sinistra e testo a destra, larghezza di
  lettura limitata; i fili dei commenti restano sotto ogni scheda, non in una colonna separata,
  così «questo commento è di quel pasto» è evidente.
- Chiaro e scuro con gli stessi token di prima. Niente sfumature decorative, nessuna azione
  principale zucca in più d'una per vista: il pulsante pieno resta «Invia» quando il filo è aperto,
  e le azioni di presenza sono contornate.
- Se i commenti sono 50, il filo si apre con i 10 più recenti e «Mostra tutti i commenti (50)»;
  i più vecchi si aprono senza cambiare pagina. Nel personale, dove non ci sono non letti, il filo
  si può aprire direttamente con tutti i commenti senza contatore «nuovi».

### 4.4 La scheda di un pasto (22/12/2026)

La stessa nel giorno e nel pannello della settimana (`MealPanel`). Dal 24/12/2026 la foto c'è
anche nel pannello, sopra il titolo e bassa, con sotto «Apri la ricetta». Dal 24/12/2026 il pannello ha un
ordine suo (`decisions.md`, «La settimana come un'agenda»): quello che segue vale per il giorno.

- **Sempre in vista**: foto, titolo (è il link alla ricetta), «2 a tavola, 5 porzioni», la nota, chi l'ha
  messo, gli avvisi su allergie e ricette non disponibili, «In lista: …». Per un pasto da decidere anche
  le opzioni: sono il contenuto. Una voce libera non ha foto. Dal 23/12/2026 anche «Proponi un altro
  piatto» (nel personale «Aggiungi un'alternativa»), sotto il titolo: il modulo si apre al suo posto.
- **La conversazione** (§6): nel pannello della settimana è sempre in vista, tra il piatto e le righe
  (23/12/2026). Nelle schede del giorno è la prima riga, chiusa.
- **Sotto, righe richiudibili**, tutte chiuse all'inizio, con un riassunto: «Commenti» (solo nel
  giorno: «1 nuovo» e l'ultimo commento), «A tavola» (chi c'è), «Modifica» (nota e azioni). Si aprono in modo indipendente.
- **«Modifica»**: la nota (e il testo di una voce libera), poi le azioni come parole con un filetto:
  «Cambia ricetta», «Sposta», «Scambia con un altro pasto», «Copia in un altro
  giorno», «Prima» e «Dopo» se il posto ha più pasti, «Elimina il pasto» (solo nelle schede del giorno). Il
  modulo di ognuna si apre lì sotto, uno alla volta.
- Nel pannello, in fondo, «Aggiungi un altro pasto a cena» nello stesso posto, se ce n'è ancora (tre al massimo) e
  il giorno non è passato. Nel giorno c'è già «Aggiungi» sotto le schede.
- Nel pannello, ultimo di tutto dopo un filetto, «Elimina il pasto» (rosso a contorno), per chi può modificare il
  pasto: si vede senza aprire «Modifica». Senza commenti né opzioni il pasto se ne va subito e la pagina offre
  «Annulla»; altrimenti la domanda prende il posto del pulsante. (Dal 24/12/2026, `decisions.md`, «Eliminare un
  pasto dal pannello».)
- Quello che si sta scrivendo resta se la riga si chiude e se il polling rilegge il pasto. Commento, modifica
  di un proprio commento, nota e voce libera restano, pasto per pasto, anche quando il pannello si chiude o
  si cambia giorno, settimana o vista: riaprendo, la riga chiusa dice «da salvare». Vivono nella pagina
  (`kept-drafts.ts`), non nel browser: uscendo dal calendario o ricaricando si perdono. Un ospite, uno
  spostamento e un numero di porzioni non salvati si perdono invece con il pannello.
- Un pasto in sola lettura non ha «Modifica» e rimanda al calendario di casa per i commenti.

### 4.5 L'impaginazione (22/12/2026)

Il giorno è largo come la pagina, una colonna sola nell'ordine della giornata: da 600 px la foto a sinistra
(al massimo 320 per 240 px) e il resto della scheda a destra, sul telefono la foto sopra. Gli altri posti
stanno dietro «Mostra colazione, merenda e dolce», che dice i nomi di quelli nascosti; nella settimana del
telefono si scelgono nel modulo di «Aggiungi». (Nella griglia della settimana, dal 24/12/2026, ogni posto è una
riga che si apre e si chiude dal suo nome: `decisions.md`, «La settimana: pasti chiudibili».)
L'ordine nel DOM è quello che si vede.

## 5. Le foto

### 5.1 Da dove vengono

- Solo da `imageUrl` della ricetta del pasto, se la ricetta è ancora disponibile e leggibile dove
  si guarda il calendario **e** lo stesso controllo dei diritti di `toSummary` e di
  `lists/service.ts` lo permette: ricetta propria (`isOwn`) oppure fonte con
  `publishImagesAllowed`. Se la fonte non lo permette, `imageUrl` e `imageAlt` sono `null` anche se
  nel database c'è un'immagine. Qui non si scarica, non si copia, non si genera nulla.
- L'immagine è caricata dal browser direttamente dall'indirizzo della fonte, con `loading="lazy"`
  e `referrerPolicy="no-referrer"`, come fa già `RecipeCard.tsx`. Il titolo del pasto resta testo
  accanto: l'immagine non deve portare da sola il nome del piatto.
- `imageAlt` della ricetta, se presente; altrimenti `alt=""` perché il titolo basta. Mai testi
  generati al posto del titolo.
- Se la ricetta non è più disponibile («non più disponibile» o «non più condivisa», `calendario.md`
  §3.3), non si mostra la foto vecchia: resta il titolo salvato nel pasto.

### 5.2 Quando non ci sono

| Pasto | Immagine |
|---|---|
| Ricetta con foto utilizzabile | Foto dalla fonte |
| Ricetta senza foto, non più leggibile o con diritti che non la permettono | Nessuna: la scheda è il suo testo |
| Voce libera («pizza fuori») | Nessuna |
| Avanzi | Nessuna: la foto è già sul pasto d'origine |
| Pasto da decidere | Nessuna, anche se tra le opzioni c'è una ricetta con la foto; nei pasti di casa, al posto della foto, l'icona del voto (4b) |

Fino al 22/12/2026 qui c'era `RecipeArt` come segnaposto: largo quanto una foto era la cosa più grande
della pagina e non diceva niente (`decisions.md`, «Calendario: scheda, testata e settimana»). Non si
scrive «Foto non disponibile»: la pagina non deve scusarsi per una foto che non c'era.

## 6. Il filo dei commenti

### 6.1 Come si legge

- Dal 23/12/2026 il filo è una **conversazione**: i messaggi degli altri a sinistra con iniziale, nome e
  ora, i miei a destra («Tu»), le righe del sistema al centro. Miei sono quelli con `author.me`. Nel
  pannello di un pasto è sempre aperta: si carica con il pannello e si segna letta quando l'ultimo
  messaggio è sullo schermo. «Vai ai commenti (3 nuovi)», sotto il titolo, porta a «Nuovi da qui».
- Nella vista Giorno, sotto ogni pasto, la riga «Commenti (3)» apre il filo. Chiuso, mostra l'ultima riga scritta,
  per esempio «Giulia: compro io il pesce»; aperto, mostra i commenti in ordine dal più vecchio al
  più recente, come il pannello di oggi.
- Ogni riga ha autore, ora e testo. Le righe del sistema («Giulia ha spostato il pasto…», «Hai
  cambiato la ricetta: da X a Y») stanno nel filo come oggi, ma non si possono modificare né togliere.
- L'ultima riga scritta arriva con il pasto (`Meal.comments.last`, A.1), tagliata a 80 caratteri: non si
  chiede il filo di ogni pasto per riempire una riga chiusa. Mai una riga del sistema, né un commento
  eliminato o tolto; e solo a chi può leggere il filo. In una riga stretta con «1 nuovo» non si mostra.
- «Nuovi da qui» segna il primo commento arrivato dopo l'ultima apertura, come il contatore «2
  nuovi». Aprire il filo segna letti i commenti mostrati, con `lastCommentId` come oggi: uno
  arrivato mentre la pagina è aperta resta nuovo e arriva col polling.
- Aprire la vista Giorno **non** segna tutto come letto: si segna solo il filo che si apre (o il pasto aperto nel pannello). Chi ha
  «3 commenti nuovi» in cima può ancora trovare da dove partire.
- In cima al calendario di casa restano gli avvisi di oggi, con «Vedi» che porta al primo pasto con
  commenti nuovi, in settimana o in giorno. In «Mie» non c'è il contatore «nuovi»: ci sono solo i
  commenti che uno ha scritto a sé stesso.

### 6.2 Come si scrive

- In fondo al filo, «Scrivi un commento» con contatore dei caratteri (500) e «Invia» accanto; nel
  pannello il campo resta in basso mentre i messaggi scorrono. «Annulla»
  vale finché non si invia; dopo l'invio la riga appare subito e si può ancora modificare o
  eliminare secondo §7 di `calendario.md`.
- I commenti restano testo semplice: si va a capo, gli indirizzi web non diventano link, niente
  grassetti, immagini o emoji come comandi. Non esistono «Rispondi a questo commento», reazioni o
  menzioni: il filo è una conversazione per pasto, non un social.
- Il massimo resta 50 commenti con testo per pasto e 7 giorni per scriverne; da 8 giorni in poi il
  box si chiude e dice «Questo pasto non si commenta più», ma i commenti vecchi si leggono sempre.

### 6.3 I commenti nei pasti personali

La proprietaria ha scelto **«Anche personali»**. È una deviazione da `calendario.md` §7.1, che diceva
che in «Mie» i commenti non ci sono perché li leggerebbe solo una persona. La ragione della
richiesta è che il filo serve anche come appunto datato: «ho comprato il pesce ieri», «la prossima
volta meno pepe». Quindi:

- il filo c'è su **ogni pasto personale**, nella vista Giorno e nel pannello della Settimana;
- lo vede e lo scrive **solo il principal che possiede il calendario**. Un altro account, un ospite
  o un id straniero ricevono 404, come per ogni altra lettura privata;
- l'autore è mostrato come **«Tu»**. Non si inventa un nome pubblico, non si legge l'email
  dell'account e non si crea un profilo globale: il calendario è di una persona sola;
- `unread` è sempre `false`, «Togli» non esiste (non c'è un gestore di casa), e non c'è il contatore
  in cima: non può arrivare un commento da altri;
- le righe del sistema su spostamenti e cambi di ricetta ci sono anche qui, firmate «Tu»: solo il
  proprietario può farli e chi legge è sempre lui;
- eliminare il proprio commento si può anche dopo i 7 giorni, come nella casa; cancellare
  l'account cancella i commenti personali con i pasti.

## 7. Regole comuni dei commenti

Quello che vale oggi per la casa vale anche per «Mie», senza duplicare il motore:

| Regola | Casa | «Mie» |
|---|---|---|
| Testo 1–500 caratteri, newlines normalizzate, link come testo | Sì | Sì |
| 50 commenti per pasto, 20 ogni 10 minuti per persona | Sì | Sì, contati per principal |
| Finestra di scrittura fino a 7 giorni dopo il pasto | Sì | Sì |
| Modifica del proprio; eliminazione con «Annulla» in pagina per 10 secondi, ripristino lato server per 24 ore | Sì | Sì |
| «Togli» di un altro commento, solo chi gestisce la casa | Sì | No |
| Righe del sistema su spostamento e cambio ricetta | Sì | Sì, firmate «Tu» |
| Segno di letto | per membro di casa | per principal |
| Esportazione | commenti propri, con i dettagli del pasto finché si è in casa | commenti propri, con giorno, posto e titolo del pasto |
| Pulizia notturna | testo tolto/eliminato dopo un giorno | testo eliminato dopo un giorno |
| Log | solo id e codici, mai il testo | solo id e codici, mai il testo |

Le case, le stanze, le ricette e le liste non prendono commenti nuovi: il filo è attaccato al pasto,
non alle persone. I gruppi restano come sono.

## 8. Come si prova

- **Presenze**: test componente che «Stato: non sei a tavola» non ha ruolo bottone, che `Ci sarò` e
  `Non ci sarò` sono `button` con `aria-pressed` opposti, che la spunta cambia con lo stato, che il
  fuoco resta sul pulsante dopo il click e che un giorno fuori finestra non offre azioni.
- **Vista Giorno**: link da un giorno della settimana, avanti/indietro, ritorno alla settimana,
  indirizzo con `casa` e `data`, variante «Mie», pasti vuoti, polling con ETag.
- **Foto**: un pasto con foto di fonte abilitata, uno senza foto, una ricetta diventata
  non leggibile, una voce libera e un pasto da decidere. Un test controlla che non esista una copia
  locale dell'immagine e che non sia generata una foto simile a quella della ricetta.
- **Commenti**: casa e personale, apertura del filo, segno di letto con `lastCommentId`, 50 e 500
  limiti, 7 giorni, modifica/eliminazione/«Annulla», righe del sistema, 404 su id straniero,
  esportazione e pulizia. Un test verifica che nei log non finisca il testo.
- **Aspetto**: screenshot telefono e desktop, scuro e chiaro, prima di ogni commit che cambia la
  pagina (`AGENTS.md`), con confronto sulle regole di `design.md`.
- Nessuna verifica va fatta contro l'app in produzione: solo `compose.dev.yml` con dati sintetici.

## 9. Ordine di lavoro

Quando la proprietaria approva questo progetto:

1. **Passo A — presenze** (attuato il 21/12/2026): etichette di stato separate dai pulsanti, test e
   screenshot. PR piccola, nessuna migrazione.
2. **Passo B — vista Giorno** (attuato il 21/12/2026; build, e2e e screenshot verificati su Drago Bianco): selettore, indirizzo, schede con foto e segnaposti, senza commenti
   nuovi. Nessuna migrazione.
3. **Passo C — commenti personali** (attuato il 21/12/2026; verifica browser su Drago Bianco pendente): migrazione con autore e segno di lettura per principal,
   contratti, rotte, test API e pannello della settimana. Aggiornare §7.1 di `calendario.md` solo
   qui, dicendo che i commenti ci sono anche in «Mie».
4. **Passo D — filo nella vista Giorno** (attuato il 22/12/2026, insieme al nuovo aspetto; build, e2e e
   screenshot su Drago Bianco): collegare i commenti alle schede, «2 nuovi», box di
   scrittura, screenshot finali.

Una PR per passo contro `main`, come sempre. Le PR #109, #110 e #111 aperte al 21/12/2026 restano
indipendenti: questa serie non le tocca e non le unisce.

## 10. Decisioni del progetto

Scelte su delega della proprietaria, 21/12/2026, **si possono cambiare**:

- **La settimana non viene sostituita**: la vista Giorno è un secondo modo di leggere lo stesso
  giorno, non la pagina principale. Non si toccano le quattro mete della barra del telefono (tolta il 28/12/2026).
- **La foto è della ricetta, non del pasto**: non si memorizza un'immagine nel pasto e non si copia
  quella della fonte. Se la ricetta non è più leggibile, la foto sparisce; il titolo salvato resta.
- **Un solo filo per pasto, non un forum per giorno**: commentare la cena non mette un commento
  nella foto del pranzo, e non apre una discussione generale sulla giornata.
- **Il filo resta chiuso finché non lo si apre**: altrimenti la vista Giorno segnerebbe come letti
  tutti i commenti solo perché qualcuno ha cambiato vista.
- **I commenti personali sono privati e firmati «Tu»**: nessun nome pubblico, nessuna email, nessun
  contatore di non letti. È una deviazione esplicita da `calendario.md` §7.1, registrata in
  `decisions.md`.
- **Nessuna fonte nuova di immagini o prezzi**, nessun invio a modelli AI, nessuna foto generata
  presentata come foto vera. `docs/sources.md` non cambia.

## Appendice: per chi scrive il codice

### A.1 Contratti (`packages/contracts/src/calendar.ts`)

Estendere `Meal.recipe` con i campi già usati da `RecipeSummary`:

~~~ts
recipe: {
  id, available, unavailable, slug, yieldInServings,
  imageUrl: string | null,
  imageAlt: string | null,
  categories: Category[],
} | null
~~~

`imageUrl` e `imageAlt` sono `null` se la ricetta non è disponibile, non è leggibile in quel
calendario o il controllo dei diritti (`isOwn || publishImagesAllowed`, come `toSummary` e
`lists/service.ts`) non lo permette, anche se nel database c'è una foto. `categories` è la lista
della ricetta solo se è leggibile; altrimenti `[]`, per non
rivelare le categorie di una ricetta non più condivisa. `Meal.comments` cessa di essere `null` per i
pasti personali e usa lo stesso oggetto `{ count, unread, open }` di oggi, con `unread: 0`.

Dal passo D `Meal.comments` ha anche `last: { author: MealCommentAuthor, body } | null`, facoltativo:
l'ultimo commento scritto e ancora leggibile, con gli spazi e gli a capo ridotti a uno e tagliato a
`CALENDAR_LIMITS.commentPreview` (80) caratteri. Nessuna migrazione.

Sostituire l'autore dei commenti con un tipo che copra i due mondi senza esporre identità globali:

~~~ts
MealCommentAuthor = {
  name: string | null;     // nome in casa, o "Tu" nel personale
  me: boolean;             // è chi legge
  inHouse: boolean | null; // casa: true/false; personale: null
}
MealComment.author: MealCommentAuthor | null
~~~

`author` non è mai `null` per le righe del sistema. Nella casa l'attore resta `actor_member_id`
come oggi: se l'account è stato cancellato, `{ name: null, me: false, inHouse: false }`, cioè «Una
persona che non è più in casa». Nel personale le righe del sistema sono sempre
`{ name: "Tu", me: true, inHouse: null }`, perché solo il principal proprietario può spostare o
cambiare un pasto personale. `MealCommentList`, `MealCommentCreate`, `MealCommentUpdate`,
`MealCommentsRead` e `normalizeCommentBody` restano come sono. `canRemove` è sempre `false` nel
personale; `canEdit`/`canDelete` seguono la regola attuale (modifica entro 7 giorni, eliminazione
anche dopo).

### A.2 Tabelle (migrazione solo aggiuntiva, nuovo numero dopo le aperte)

- `meal_comments`: aggiungere `author_principal_id uuid null` con FK a `principals(id)` `ON DELETE
  CASCADE`, e un indice. `author_member_id` diventa nullable. I vincoli diventano: per `kind='text'`
  esattamente uno dei due autori è presente; per le righe del sistema `author_member_id` e
  `author_principal_id` restano entrambi nulli e `body` è nullo. `actor_member_id` resta l'attore
  della casa; per le righe personali del sistema è nullo (l'API le firma «Tu», A.1).
  `removed_by_member_id` resta riservato alla casa. Nessun retrofill: le righe esistenti hanno già
  l'autore di casa.
- `meal_comment_reads`: aggiungere `principal_id uuid null` con FK a `principals(id)` `ON DELETE
  CASCADE`; `house_member_id` diventa nullable; sostituire la primary key con due indici unici
  non parziali su `(meal_id, house_member_id)` e `(meal_id, principal_id)` (i NULL sono distinti;
  compatibili con gli upsert della release precedente senza predicato WHERE), più il vincolo che esattamente uno dei due sia
  presente. `seen_at` resta come è. Le righe di casa non cambiano.
- Nessuna colonna nuova su `meals` o `calendars`: il contesto (casa o personale) si legge dal
  calendario del pasto. La foto si legge dalla ricetta collegata al momento della risposta.

### A.3 Rotte e accesso

Le rotte esistenti `/meals/:id/comments`, `/meal-comments/:id` e `/meals/:id/comments/read` valgono
per entrambi i casi; cambia solo il controllo d'accesso, che parte dal pasto:

| Pasto | Autore | Lettura/scrittura | 404 |
|---|---|---|---|
| Casa | `house_members` attivo | come `calendario.md` §7 | id straniero, membro uscito, id malformato |
| Personale | `principal_id` del calendario | solo quel principal | qualunque altro account, id malformato (senza account 401 o 403, prima di guardare l'id) |

- Il limite 20/10 minuti si conta per persona nelle case e per principal in «Mie», dopo il controllo
  d'accesso, escludendo le ripetizioni con la stessa `Idempotency-Key`.
- Il passo C aggiorna le righe del sistema quando un pasto personale si sposta o cambia ricetta, con
  `author_member_id`, `author_principal_id` e `actor_member_id` nulli e lo stesso `payload` di
  oggi; la risposta le firma «Tu» (A.1).
- `PUT .../comments/read` con `lastCommentId` funziona uguale: scrive `seen_at` sulla riga
  dell'autore giusto (membro o principal). Non cambia la versione del pasto.
- L'esportazione include i commenti personali con giorno, posto e titolo, senza email; dopo
  l'uscita dalla casa valgono le regole di `calendario.md` per i commenti di casa.

### A.4 Interfaccia

- Nuovo componente `DaySection.tsx` accanto a `TableSection.tsx`; `CalendarPage.tsx` legge
  `vista` e `data` dalla query e passa il giorno selezionato a una sola delle due viste.
- I controlli di presenza usano `Chip` (`components/ui/Controls.tsx`) con `aria-pressed` e spunta
  per le due azioni di chi legge; quelle sugli altri sono un `Button` secondario con verbo esplicito.
  I badge di stato usano lo stile dei badge esistenti, non `button`, non `role="button"`.
- `RecipeCard.tsx` è il riferimento per le foto: non si scrive un altro caricatore di
  immagini. `referrerPolicy="no-referrer"` resta.
- Il filo commenti riusa il componente del pannello di oggi, spostato in un componente condiviso
  tra pannello della settimana e scheda del giorno. Niente `dangerouslySetInnerHTML`: il testo del
  commento è testo, come oggi.

### A.5 Compatibilità

- Le PR #109 (proposte), #110 (rollback 4a0) e #111 (coda operatrice) possono essere unite in
  qualunque ordine prima di questo lavoro: i passi A–D non toccano le loro tabelle.
- Se il passo 4a0 non è ancora unito quando arriva il passo C, i pasti «Da decidere» non esistono
  e non serve altro.
- Ogni passo lascia typecheck, test e build verdi; screenshot telefono/desktop chiaro/scuro prima
  del commit quando cambia una pagina. Nessun deploy dalla branch: lo fa la proprietaria.
